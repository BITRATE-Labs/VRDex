"use client";

import { useLayoutEffect, type RefObject } from "react";
import { eventEditorHistoryPosition } from "@/lib/event-editor-history";

const profileSections = {
  worlds: { headingId: "profile-worlds", linkSelector: "a[data-profile-world]" },
  events: { headingId: "profile-events", linkSelector: "a[data-profile-event]" },
};
export type ProfileReturnSection = keyof typeof profileSections;
const cancelEvents = ["pointerdown", "touchstart", "keydown", "wheel"] as const;
const scrollEvents = ["wheel", "touchmove", "keydown"] as const;
const scrollKeys = new Set(["ArrowDown", "ArrowUp", "PageDown", "PageUp", "Home", "End", " "]);

type SectionVisit = {
  profile: string;
  destination: string;
  setLink: boolean;
  top: number;
  width: number;
  keyboard: boolean;
};

const visits = new Map<number, SectionVisit>();
let leavingSection: SectionVisit | undefined;
let pending: { visit: SectionVisit; position: number; input: AbortController } | undefined;
let applyOnProfile: (() => void) | undefined;

function onTraversal(event: PopStateEvent) {
  pending?.input.abort();
  pending = undefined;
  const departed = leavingSection;
  leavingSection = undefined;
  const position = eventEditorHistoryPosition(event.state);
  if (position === undefined) return;

  // An actual Forward to the destination can be followed by another Back to the same list.
  const forward = visits.get(position - 1);
  if (forward?.destination === location.href) leavingSection = forward;
  if (!departed || visits.get(position) !== departed || departed.profile !== location.href) return;

  const input = new AbortController();
  const cancel = (interaction: Event) => {
    if (!interaction.isTrusted) return;
    visits.delete(position);
    input.abort();
  };
  for (const type of cancelEvents) {
    window.addEventListener(type, cancel, { capture: true, passive: true, signal: input.signal });
  }
  pending = { visit: departed, position, input };
  // On a cached return the profile can commit before this popstate listener runs.
  applyOnProfile?.();
}

export function useProfileSectionReturn(nav: RefObject<HTMLElement | null>, section: ProfileReturnSection) {
  useLayoutEffect(() => {
    const main = nav.current?.closest("main");
    if (!main) return;
    const { headingId, linkSelector } = profileSections[section];
    const hash = "#" + headingId;
    let frame = 0;

    const remember = (event: MouseEvent) => {
      if (!event.isTrusted || event.defaultPrevented || event.button !== 0
        || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !(event.target instanceof Element)) return;
      const link = event.target.closest<HTMLAnchorElement>("a[href]");
      if (!link || !main.contains(link) || link.origin !== location.origin
        || (link.target && link.target !== "_self") || link.hasAttribute("download")) return;
      const position = eventEditorHistoryPosition(history.state);
      if (nav.current?.contains(link) && link.hash === hash && location.hash !== hash) {
        visits.delete((position ?? 0) + 1);
      }
      // A recording visitor may open the set directly without taking the section shortcut.
      const setLink = link.hasAttribute("data-profile-set");
      if (position === undefined || (!setLink && (location.hash !== hash || !link.matches(linkSelector)))) return;

      const visit = {
        profile: location.href,
        destination: link.href,
        setLink,
        top: link.getBoundingClientRect().top,
        width: innerWidth,
        keyboard: event.detail === 0,
      };
      visits.set(position, visit);
      leavingSection = visit;
      window.addEventListener("popstate", onTraversal, true);
    };

    const restore = () => {
      const returned = pending;
      if (!returned || returned.visit.profile !== location.href) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => {
          if (pending !== returned) return;
          const canceled = returned.input.signal.aborted;
          const { visit, position } = returned;
          if (canceled || visit.profile !== location.href
            || position !== eventEditorHistoryPosition(history.state) || visit.width !== innerWidth) {
            pending = undefined;
            returned.input.abort();
            return;
          }

          const link = nav.current?.isConnected
            ? Array.from(main.querySelectorAll<HTMLAnchorElement>(visit.setLink ? "a[data-profile-set]" : linkSelector))
              .find((candidate) => candidate.href === visit.destination)
            : undefined;
          // A cached transition can run the previous callback before this profile mounts.
          if (!link) return;
          pending = undefined;
          returned.input.abort();
          const shift = link.getBoundingClientRect().top - visit.top;
          if (Math.abs(shift) >= 2) window.scrollBy({ top: shift, behavior: "instant" });

          const focused = document.activeElement;
          const needsFocus = focused === document.body || focused?.id === "main-content";
          if (visit.setLink) {
            if (visit.keyboard && (needsFocus || focused?.id === "profile-events")) link.focus({ preventScroll: true });
          } else if (section === "events" && (needsFocus || focused?.id === headingId)) {
            const heading = main.querySelector<HTMLElement>("#" + headingId);
            const headingBounds = heading?.getBoundingClientRect();
            const header = document.querySelector('[aria-label="Primary navigation"]')?.closest("header");
            const headerBottom = header?.getBoundingClientRect().bottom ?? 0;
            const headingVisible = headingBounds && headingBounds.top >= Math.max(0, headerBottom) && headingBounds.bottom <= innerHeight;
            const target = visit.keyboard || !headingVisible ? link : heading;
            target?.focus({ preventScroll: true });
          } else if (section === "worlds") {
            if (visit.keyboard && (needsFocus || focused?.id === headingId)) {
              link.focus({ preventScroll: true });
            }
            visit.keyboard = false;
          }
        });
      });
    };

    const forgetAfterScroll = (event: Event) => {
      if (!event.isTrusted || (event instanceof KeyboardEvent && !scrollKeys.has(event.key))) return;
      const position = eventEditorHistoryPosition(history.state);
      if (position !== undefined && visits.get(position)?.profile === location.href) visits.delete(position);
    };

    applyOnProfile = restore;
    restore();
    document.addEventListener("click", remember, true);
    for (const type of scrollEvents) window.addEventListener(type, forgetAfterScroll, { passive: true });
    return () => {
      if (applyOnProfile === restore) applyOnProfile = undefined;
      cancelAnimationFrame(frame);
      document.removeEventListener("click", remember, true);
      for (const type of scrollEvents) window.removeEventListener(type, forgetAfterScroll);
    };
  }, [nav, section]);
}
