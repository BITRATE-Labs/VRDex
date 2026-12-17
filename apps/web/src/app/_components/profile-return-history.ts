import type { RefObject } from "react";

import { eventEditorHistoryPosition } from "@/lib/event-editor-history";
import { clickedLocalLink } from "./navigation-links";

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
  top: number;
  width: number;
  keyboard: boolean;
};

type PendingVisit = { visit: SectionVisit; position: number; input: AbortController };

function focusSection(
  main: HTMLElement,
  section: ProfileReturnSection,
  visit: SectionVisit,
  link: HTMLAnchorElement,
) {
  const { headingId } = profileSections[section];
  const focused = document.activeElement;
  const needsFocus = focused === document.body || focused?.id === "main-content" || focused?.id === headingId;
  if (section === "events") {
    if (needsFocus) focusEvent(main, headingId, visit, link);
  } else {
    if (visit.keyboard && needsFocus) link.focus({ preventScroll: true });
    visit.keyboard = false;
  }
}

function focusEvent(main: HTMLElement, headingId: string, visit: SectionVisit, link: HTMLAnchorElement) {
  const heading = main.querySelector<HTMLElement>("#" + headingId);
  const headingBounds = heading?.getBoundingClientRect();
  const header = document.querySelector('[aria-label="Primary navigation"]')?.closest("header");
  const headerBottom = header?.getBoundingClientRect().bottom ?? 0;
  const headingVisible =
    headingBounds && headingBounds.top >= Math.max(0, headerBottom) && headingBounds.bottom <= innerHeight;
  const target = visit.keyboard || !headingVisible ? link : heading;
  target?.focus({ preventScroll: true });
}

// The standalone world list and the profile sections keep separate traversal history.
export function createProfileReturnHistory() {
  const visits = new Map<number, SectionVisit>();
  let leavingSection: SectionVisit | undefined;
  let pending: PendingVisit | undefined;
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

  function matchesProfileEntry({ visit, position }: PendingVisit) {
    return (
      visit.profile === location.href &&
      position === eventEditorHistoryPosition(history.state) &&
      visit.width === innerWidth
    );
  }

  function restoreVisit(
    returned: PendingVisit,
    main: HTMLElement,
    section: ProfileReturnSection,
    nav: RefObject<HTMLElement | null>,
    waitForNavigation: boolean,
  ) {
    if (pending !== returned) return;
    const { visit, input } = returned;
    const canceled = input.signal.aborted;
    const consume = () => {
      pending = undefined;
      input.abort();
    };
    if (!waitForNavigation) consume();
    if (canceled || (!waitForNavigation && !main.isConnected) || !matchesProfileEntry(returned)) {
      if (waitForNavigation) consume();
      return;
    }

    // The cached transition can run before the previous navigation has been replaced.
    if (waitForNavigation && !nav.current?.isConnected) return;
    const link = Array.from(
      main.querySelectorAll<HTMLAnchorElement>(profileSections[section].linkSelector),
    ).find((candidate) => candidate.href === visit.destination);
    if (!link) return;
    if (waitForNavigation) consume();
    const shift = link.getBoundingClientRect().top - visit.top;
    if (Math.abs(shift) >= 2) window.scrollBy({ top: shift, behavior: "instant" });
    focusSection(main, section, visit, link);
  }

  return (nav: RefObject<HTMLElement | null>, section: ProfileReturnSection, waitForNavigation: boolean) => {
    const main = nav.current?.closest("main");
    if (!main) return;
    const { headingId, linkSelector } = profileSections[section];
    const hash = "#" + headingId;
    let frame = 0;

    const remember = (event: MouseEvent) => {
      if (!event.isTrusted) return;
      const link = clickedLocalLink(event, "a[href]", main);
      if (!link) return;
      const position = eventEditorHistoryPosition(history.state);
      if (nav.current?.contains(link) && link.hash === hash && location.hash !== hash) {
        visits.delete((position ?? 0) + 1);
      }
      if (position === undefined || location.hash !== hash || !link.matches(linkSelector)) return;

      const visit = {
        profile: location.href,
        destination: link.href,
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
          restoreVisit(returned, main, section, nav, waitForNavigation);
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
  };
}
