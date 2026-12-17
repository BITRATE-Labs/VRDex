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
  pendingDiscoveryReturn = readDiscoveryReturn(event.state);
  // A cached return can mount Discovery before this listener receives popstate.
  if (pendingDiscoveryReturn) restoreMountedDiscovery?.();
}

function readDiscoveryReturn(state: Record<string, unknown> | null): DiscoveryReturn | undefined {
  const position = eventEditorHistoryPosition(state);
  if (position === undefined) return;
  const saved = categoryPositions.get(position);
  const href = location.href;
  const scroll: unknown = state?.[scrollKey] ?? (saved?.href === href ? saved.scroll : undefined);
  const result: unknown = state?.[historyKey];
  if (typeof scroll !== "number" && typeof result !== "string") return;

  const input = new AbortController();
  const cancelOnInput = (interaction: Event) => {
    if (interaction.isTrusted) input.abort();
  };
  for (const type of ["pointerdown", "wheel", "keydown"]) {
    window.addEventListener(type, cancelOnInput, { capture: true, passive: true, signal: input.signal });
  }
  return {
    href, position, input,
    scroll: typeof scroll === "number" ? scroll : undefined,
    result: typeof result === "string" ? result : undefined,
  };
}

function updateHistoryEntry(state: Record<string, unknown>) {
  try {
    history.replaceState(state, "");
  } catch {
    // Focus restoration is optional if the browser rejects the history update.
  }
}

function matchesEntry(entry: DiscoveryReturn) {
  return entry.href === location.href && entry.position === eventEditorHistoryPosition(history.state);
}

function restoreOffset(entry: DiscoveryReturn) {
  const { input, scroll } = entry;
  const align = () => {
    if (input.signal.aborted) return;
    if (scroll !== undefined && matchesEntry(entry)) {
      window.scrollTo({ top: scroll, behavior: "instant" });
      if (scroll > window.scrollY + 1) return;
    }
    input.abort();
  };
  align();
  if (input.signal.aborted) return;

  // The last row can be visible before the page is tall enough to reach its saved offset.
  const observer = new ResizeObserver(align);
  observer.observe(document.body, { box: "border-box" });
  const timeout = window.setTimeout(() => input.abort(), 1000);
  input.signal.addEventListener("abort", () => {
    observer.disconnect();
    window.clearTimeout(timeout);
  }, { once: true });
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
    let settling: AbortController | undefined;
    let pending: MutationObserver | undefined;
    const restore = () => {
      if (container.querySelector("[data-discovery-pending]")) {
        // A full document return loses the popstate capture. Save the entry
        // before a router refresh can replace it while favorites hydrate.
        pendingDiscoveryReturn ??= readDiscoveryReturn(history.state);
        pending ??= new MutationObserver(restore);
        pending.observe(container, { childList: true, subtree: true });
        return;
      }
      pending?.disconnect();
      const state = { ...history.state };
      const captured = pendingDiscoveryReturn && matchesEntry(pendingDiscoveryReturn) ? pendingDiscoveryReturn : undefined;
      const scroll: unknown = captured?.scroll ?? state[scrollKey];
      const key: unknown = captured?.result ?? state[historyKey];
      // Preserve category offsets across repeat visits. Other offsets belong to this return only.
      const savedScroll = location.hash ? scroll : undefined;
      const updateScroll = savedScroll !== state[scrollKey];
      if (typeof savedScroll === "number") state[scrollKey] = savedScroll;
      else delete state[scrollKey];
      if (typeof key === "string") delete state[historyKey];
      if (updateScroll || typeof key === "string") updateHistoryEntry(state);
      const focusResult = () => {
        if (typeof key !== "string" || captured?.input.signal.aborted) return;
        const active = document.activeElement;
        const atCategory = active?.matches("h2[id]") && container.contains(active) && location.hash === `#${active.id}`;
        if (active !== document.body && !atCategory) return;
        const link = Array.from(container.querySelectorAll<HTMLAnchorElement>(resultSelector))
          .find((candidate) => candidate.dataset.discoveryResult === key);
        link?.focus({ preventScroll: true });
      };
      if (!captured) {
        if (typeof scroll === "number") window.scrollTo({ top: scroll, behavior: "instant" });
        focusResult();
        return;
      }

      cancelAnimationFrame(scrollFrame);
      // The browser can focus the fragment heading and scroll to it just after mount.
      scrollFrame = requestAnimationFrame(() => {
        scrollFrame = requestAnimationFrame(() => {
          if (pendingDiscoveryReturn !== captured) return;
          pendingDiscoveryReturn = undefined;
          if (captured.input.signal.aborted) return;
          if (matchesEntry(captured)) focusResult();
          settling?.abort();
          settling = captured.input;
          restoreOffset(captured);
        });
      });
    };

    restoreMountedDiscovery = restore;
    restore();
    container.addEventListener("click", save, true);
    window.addEventListener("pageshow", restore);
    return () => {
      if (restoreMountedDiscovery === restore) restoreMountedDiscovery = undefined;
      pending?.disconnect();
      cancelAnimationFrame(scrollFrame);
      settling?.abort();
      container.removeEventListener("click", save, true);
      window.removeEventListener("pageshow", restore);
    };
  }, []);

  return null;
}
