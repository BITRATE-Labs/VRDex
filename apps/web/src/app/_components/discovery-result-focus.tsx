"use client";

import { useLayoutEffect } from "react";
import { eventEditorHistoryPosition } from "@/lib/event-editor-history";

const historyKey = "vrdexDiscoveryResultFocus";
const scrollKey = "vrdexDiscoveryResultScroll";
const resultSelector = "a[data-discovery-result]";
const categorySelector = "a[data-discovery-category]";
const categoryPositions = new Map<number, { href: string; scroll: number }>();

type DiscoveryReturn = {
  href: string;
  position: number;
  scroll?: number;
  result?: string;
  input: AbortController;
};

let pendingDiscoveryReturn: DiscoveryReturn | undefined;
let restoreMountedDiscovery: (() => void) | undefined;

function captureDiscoveryReturn(event: PopStateEvent) {
  pendingDiscoveryReturn?.input.abort();
  pendingDiscoveryReturn = undefined;
  const position = eventEditorHistoryPosition(event.state);
  if (position === undefined) return;
  const saved = categoryPositions.get(position);
  const href = location.href;
  const scroll: unknown = event.state?.[scrollKey] ?? (saved?.href === href ? saved.scroll : undefined);
  const result: unknown = event.state?.[historyKey];
  if (typeof scroll !== "number" && typeof result !== "string") return;

  const input = new AbortController();
  const cancelOnInput = (interaction: Event) => {
    if (interaction.isTrusted) input.abort();
  };
  for (const type of ["pointerdown", "wheel", "keydown"]) {
    window.addEventListener(type, cancelOnInput, { capture: true, passive: true, signal: input.signal });
  }
  pendingDiscoveryReturn = {
    href, position, input,
    scroll: typeof scroll === "number" ? scroll : undefined,
    result: typeof result === "string" ? result : undefined,
  };
  // A cached return can mount Discovery before this listener receives popstate.
  restoreMountedDiscovery?.();
}

function updateHistoryEntry(state: Record<string, unknown>) {
  try {
    history.replaceState(state, "");
  } catch {
    // Focus restoration is optional if the browser rejects the history update.
  }
}

export function DiscoveryResultFocus() {
  useLayoutEffect(() => {
    const container = document.querySelector<HTMLElement>("[data-discovery-results]");
    if (!container) return;

    const save = (event: MouseEvent) => {
      if (!event.isTrusted || event.button !== 0 || event.defaultPrevented
        || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = event.target instanceof Element
        ? event.target.closest<HTMLAnchorElement>(`${resultSelector}, ${categorySelector}`)
        : null;
      if (!link || !container.contains(link) || link.origin !== location.origin
        || (link.target && link.target !== "_self") || link.hasAttribute("download")) return;

      const position = eventEditorHistoryPosition(history.state);
      if (link.matches(categorySelector)) {
        // A new fragment push may reuse the next history position after Back.
        if (link.hash !== location.hash) categoryPositions.delete((position ?? 0) + 1);
        return;
      }

      const keyboard = event.detail === 0;
      const heading = document.getElementById(location.hash.slice(1));
      const fromCategory = heading?.matches("h2") && container.contains(heading);
      if (!keyboard && !fromCategory) return;

      // WebKit can restore keyboard focus while leaving the result below the viewport.
      const scroll = window.scrollY;
      const state = { ...history.state, [scrollKey]: scroll };
      if (keyboard) state[historyKey] = link.dataset.discoveryResult;
      else delete state[historyKey];
      // A router refresh can replace custom state even after Discovery has remounted.
      if (fromCategory && position !== undefined) categoryPositions.set(position, { href: location.href, scroll });
      // A route refresh can drop the focus key before the returning results mount.
      window.addEventListener("popstate", captureDiscoveryReturn, true);
      updateHistoryEntry(state);
    };

    let scrollFrame = 0;
    const restore = () => {
      const state = { ...history.state };
      const captured = pendingDiscoveryReturn?.href === location.href
        && pendingDiscoveryReturn.position === eventEditorHistoryPosition(state) ? pendingDiscoveryReturn : undefined;
      const scroll: unknown = captured?.scroll ?? state[scrollKey];
      const key: unknown = captured?.result ?? state[historyKey];
      // Preserve category offsets across repeat visits. Other offsets belong to this return only.
      const savedScroll = location.hash ? scroll : undefined;
      const updateScroll = savedScroll !== state[scrollKey];
      if (typeof savedScroll === "number") state[scrollKey] = savedScroll;
      else delete state[scrollKey];
      if (typeof key === "string") delete state[historyKey];
      if (updateScroll || typeof key === "string") updateHistoryEntry(state);
      if (captured) {
        cancelAnimationFrame(scrollFrame);
        // The browser can snap back to the fragment just after this route mounts.
        scrollFrame = requestAnimationFrame(() => {
          scrollFrame = requestAnimationFrame(() => {
            if (pendingDiscoveryReturn !== captured) return;
            pendingDiscoveryReturn = undefined;
            if (captured.scroll !== undefined && !captured.input.signal.aborted && captured.href === location.href
              && captured.position === eventEditorHistoryPosition(history.state)) {
              window.scrollTo({ top: captured.scroll, behavior: "instant" });
            }
            captured.input.abort();
          });
        });
      } else if (typeof scroll === "number") window.scrollTo({ top: scroll, behavior: "instant" });

      if (typeof key !== "string" || captured?.input.signal.aborted) return;

      if (document.activeElement !== document.body) return;
      const link = Array.from(container.querySelectorAll<HTMLAnchorElement>(resultSelector))
        .find((candidate) => candidate.dataset.discoveryResult === key);
      link?.focus({ preventScroll: true });
    };

    restoreMountedDiscovery = restore;
    restore();
    container.addEventListener("click", save, true);
    window.addEventListener("pageshow", restore);
    return () => {
      if (restoreMountedDiscovery === restore) restoreMountedDiscovery = undefined;
      cancelAnimationFrame(scrollFrame);
      container.removeEventListener("click", save, true);
      window.removeEventListener("pageshow", restore);
    };
  }, []);

  return null;
}
