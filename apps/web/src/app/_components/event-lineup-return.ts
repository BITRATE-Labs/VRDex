"use client";

import { useEffect, useRef, type MouseEvent as ReactMouseEvent } from "react";
import { eventEditorHistoryPosition } from "@/lib/event-editor-history";
import { isPlainNavigation, updateHistoryEntry } from "./navigation-links";

const historyKey = "vrdexEventLineupReturn";
const inputEvents = ["keydown", "wheel", "pointerdown", "touchstart"] as const;
const scrollKeys = new Set(["ArrowDown", "ArrowUp", "PageDown", "PageUp", "Home", "End", " "]);

type LineupReturn = {
  performerHref?: string;
  href: string;
  rowKey: string;
  top: number;
  posterHeight: number;
  posterUrl?: string;
  keyboard: boolean;
  viewportWidth: number;
  timeOrigin: number;
};

type PerformerVisit = {
  position: number;
  destination: string;
  entry: LineupReturn;
};

const performerVisits = new Map<number, PerformerVisit>();
let awaitingReturn: PerformerVisit | undefined;
let pendingReturn: { visit: PerformerVisit; input: AbortController } | undefined;
let restoreMountedLineup: (() => void) | undefined;

function capturePerformerReturn(event: PopStateEvent) {
  pendingReturn?.input.abort();
  pendingReturn = undefined;
  const previousVisit = awaitingReturn;
  awaitingReturn = undefined;
  const position = eventEditorHistoryPosition(event.state);
  if (position === undefined) return;

  // Forward to the exact performer makes a subsequent Back a return to its lineup row.
  const forwardVisit = performerVisits.get(position - 1);
  if (forwardVisit?.destination === location.href) awaitingReturn = forwardVisit;

  if (
    !previousVisit ||
    performerVisits.get(position) !== previousVisit ||
    previousVisit.entry.href !== location.href
  )
    return;
  const input = new AbortController();
  const cancelOnInput = (interaction: Event) => {
    if (!interaction.isTrusted) return;
    performerVisits.delete(position);
    input.abort();
  };
  for (const type of inputEvents) {
    window.addEventListener(type, cancelOnInput, { capture: true, passive: true, signal: input.signal });
  }
  pendingReturn = { visit: previousVisit, input };
  // A cached route can mount before its later popstate listeners run.
  restoreMountedLineup?.();
}

function isPlainClick(event: MouseEvent | ReactMouseEvent<HTMLAnchorElement>) {
  return event.isTrusted && isPlainNavigation(event);
}

function lineupRow(list: HTMLOListElement | null, key: string) {
  return list?.querySelector<HTMLLIElement>(`li[data-lineup-row="${CSS.escape(key)}"]`);
}

function revealLineupFocus(target: HTMLElement) {
  const viewport = window.visualViewport;
  const offset = viewport?.offsetTop ?? 0;
  const header = document.querySelector('[aria-label="Primary navigation"]')?.closest("header");
  const top = Math.max(offset, header?.getBoundingClientRect().bottom ?? 0);
  const bottom = offset + (viewport?.height ?? innerHeight);
  const bounds = target.getBoundingClientRect();
  if (bounds.top >= top && bounds.bottom <= bottom) return;
  // A very long label or fallback row can already fill the visible area.
  if (bounds.top <= top && bounds.bottom >= bottom) return;
  // Keep a hidden credit in the same readable spot across poster layout changes.
  const targetTop = top + Math.max(0, (bottom - top - bounds.height) / 2);
  window.scrollBy({ top: bounds.top - targetTop, behavior: "instant" });
}

function updateLineupReturn(entry?: LineupReturn) {
  const nextState = { ...history.state };
  if (entry) nextState[historyKey] = entry;
  else delete nextState[historyKey];

  updateHistoryEntry(nextState);
}

function capturedReturn() {
  return pendingReturn?.visit.entry.href === location.href &&
    pendingReturn.visit.position === eventEditorHistoryPosition(history.state)
    ? pendingReturn
    : undefined;
}

function readReturnEntry(posterUrl: string | undefined, fromCache: boolean) {
  const fromLineup = location.hash === "#event-lineup";

  const captured = capturedReturn();

  const entry = captured?.visit.entry ?? (history.state?.[historyKey] as LineupReturn | undefined);
  if (
    !entry ||
    entry.href !== location.href ||
    entry.posterUrl !== posterUrl ||
    (fromLineup && !captured && !fromCache)
  )
    return;
  // A full reload should not reuse an old click, but a subsequent client Back
  // in that same document still uses the new click's history entry.
  const navigation = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
  if (navigation?.type === "reload" && entry.timeOrigin !== performance.timeOrigin) {
    updateLineupReturn();
    return;
  }
  return { fromLineup, captured, entry };
}

function finishCreditFocus(row: HTMLLIElement, target: HTMLElement, selected: HTMLAnchorElement | undefined) {
  // WebKit can omit :focus-visible after a keyboard trip through a profile.
  if (document.activeElement !== target) {
    if (!selected) row.removeAttribute("tabindex");
    return;
  }
  if (!selected || !target.matches(":focus-visible")) {
    target.setAttribute("data-lineup-return", "");
    const clearReturnFocus = () => {
      // Switching windows can blur the row without moving focus in this document.
      if (document.activeElement === target) return;
      target.removeEventListener("blur", clearReturnFocus);
      target.removeAttribute("data-lineup-return");
      if (!selected) row.removeAttribute("tabindex");
    };
    target.addEventListener("blur", clearReturnFocus);
  }
  revealLineupFocus(target);
}

function focusPerformer(row: HTMLLIElement, entry: LineupReturn) {
  const links = Array.from(row.querySelectorAll("a"));
  const selected = entry.performerHref ? links.find((link) => link.href === entry.performerHref) : links[0];
  // The organizer may have changed the credits. Keep the visitor on the same set.
  const target = selected ?? row;
  const focused = document.activeElement;
  // A late poster can move the credit that received focus on the first pass.
  if (focused === target) return revealLineupFocus(target);
  if (focused !== document.body && focused?.id !== "event-lineup" && focused?.id !== "main-content") return;
  if (!selected) row.tabIndex = -1;
  target.focus({ preventScroll: true });
  finishCreditFocus(row, target, selected);
}

function alignRow(
  row: HTMLLIElement,
  entry: LineupReturn,
  poster: HTMLImageElement | null,
  initialHeight: number,
  requested: boolean,
) {
  const height = poster?.getBoundingClientRect().height ?? 0;
  const bounds = row.getBoundingClientRect();
  const viewportHeight = window.visualViewport?.height ?? innerHeight;
  const canAlignRow =
    entry.top < viewportHeight && entry.top + bounds.height > 0 && bounds.height <= viewportHeight;
  const posterChanged = Math.abs(height - entry.posterHeight) >= 2 || Math.abs(height - initialHeight) >= 2;
  // The browser can clamp the scroll against the shorter profile or land on the heading.
  const shift = bounds.top - entry.top;
  if (canAlignRow && (requested || posterChanged) && Math.abs(shift) >= 2) {
    window.scrollBy({ top: shift, behavior: "instant" });
  }
}

function isCurrentReturn(captured: typeof pendingReturn) {
  return (
    !captured ||
    (pendingReturn === captured &&
      !captured.input.signal.aborted &&
      captured.visit.position === eventEditorHistoryPosition(history.state))
  );
}

export function useEventLineupReturn(eventSlug: string, posterUrl: string | undefined) {
  const listRef = useRef<HTMLOListElement>(null);
  const posterRef = useRef<HTMLImageElement>(null);

  useEffect(() => {
    const poster = posterRef.current;
    let stopListening: (() => void) | undefined;

    const restoreAfterPoster = (fromCache = false) => {
      stopListening?.();

      const restored = readReturnEntry(posterUrl, fromCache);
      if (!restored) return;
      const { fromLineup, captured, entry } = restored;

      const row = lineupRow(listRef.current, entry.rowKey);
      // Keyboard visitors can tab straight to a credit without the Lineup shortcut.
      const restoreFocus = entry.keyboard && (Boolean(captured) || fromCache);
      if (!row || (!poster && !fromLineup && !restoreFocus)) return;

      const removeListeners = new AbortController();
      const { signal } = removeListeners;
      let frame = 0;
      const stop = () => {
        cancelAnimationFrame(frame);
        removeListeners.abort();
      };
      stopListening = stop;

      const finish = () => {
        stop();
        if (captured && pendingReturn === captured) {
          pendingReturn = undefined;
          captured.input.abort();
        }
        if (location.href === entry.href) updateLineupReturn();
      };
      const cancelOnInput = (interaction: Event) => {
        if (!interaction.isTrusted) return;
        if (captured) performerVisits.delete(captured.visit.position);
        finish();
      };
      // A new visit or gesture should use the browser's normal scroll position.
      for (const type of inputEvents) window.addEventListener(type, cancelOnInput, { signal, passive: true });
      if (captured?.input.signal.aborted) {
        finish();
        return;
      }

      // The profile link can regain keyboard focus before the poster finishes loading.
      const focusCredit = () => {
        if (!restoreFocus) return;
        if (captured) captured.visit.entry = { ...entry, keyboard: false };

        focusPerformer(row, entry);
      };
      const initialHeight = poster?.getBoundingClientRect().height ?? 0;
      const settle = () => {
        frame = requestAnimationFrame(() => {
          frame = requestAnimationFrame(() => {
            const canRestore = isCurrentReturn(captured);

            finish();
            if (
              !canRestore ||
              !row.isConnected ||
              (poster && !poster.isConnected) ||
              location.href !== entry.href ||
              innerWidth !== entry.viewportWidth
            )
              return;
            if (!fromLineup && !restoreFocus && poster?.naturalWidth === 0) return;

            alignRow(row, entry, poster, initialHeight, fromLineup || restoreFocus);

            focusCredit();
          });
        });
      };

      const waitForPoster = () => {
        if (!poster || poster.complete) settle();
        else {
          // Restore the row at its current height before the cold poster arrives.
          if (captured) {
            frame = requestAnimationFrame(() => {
              if (
                signal.aborted ||
                pendingReturn !== captured ||
                captured.input.signal.aborted ||
                !row.isConnected ||
                captured.visit.position !== eventEditorHistoryPosition(history.state) ||
                location.href !== entry.href ||
                innerWidth !== entry.viewportWidth
              )
                return;
              const shift = row.getBoundingClientRect().top - entry.top;
              if (Math.abs(shift) >= 2) window.scrollBy({ top: shift, behavior: "instant" });
              focusCredit();
            });
          }
          poster.addEventListener("load", settle, { once: true, signal });
          poster.addEventListener("error", fromLineup || restoreFocus ? settle : finish, {
            once: true,
            signal,
          });
        }
      };
      waitForPoster();
    };

    const restore = () => restoreAfterPoster();
    restoreMountedLineup = restore;
    restore();
    const forgetReplacedEntry = (event: MouseEvent) => {
      if (!isPlainClick(event) || location.hash === "#event-lineup" || !(event.target instanceof Element))
        return;
      const shortcut = event.target.closest('a[data-managed-fragment][href="#event-lineup"]');
      if (!shortcut || shortcut.closest("main") !== listRef.current?.closest("main")) return;
      const position = eventEditorHistoryPosition(history.state);
      if (position !== undefined) performerVisits.delete(position + 1);
    };
    const forgetAfterScroll = (event: Event) => {
      if (!event.isTrusted || (event instanceof KeyboardEvent && !scrollKeys.has(event.key))) return;
      const position = eventEditorHistoryPosition(history.state);
      if (position !== undefined && performerVisits.get(position)?.entry.href === location.href) {
        performerVisits.delete(position);
      }
    };
    // A browser BFCache return does not remount this React component.
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) restoreAfterPoster(true);
    };
    document.addEventListener("click", forgetReplacedEntry, true);
    window.addEventListener("pageshow", onPageShow);
    for (const type of ["wheel", "touchmove", "keydown"]) {
      window.addEventListener(type, forgetAfterScroll, { passive: true });
    }
    return () => {
      if (restoreMountedLineup === restore) restoreMountedLineup = undefined;
      stopListening?.();
      document.removeEventListener("click", forgetReplacedEntry, true);
      window.removeEventListener("pageshow", onPageShow);
      for (const type of ["wheel", "touchmove", "keydown"]) window.removeEventListener(type, forgetAfterScroll);
    };
  }, [eventSlug, posterUrl]);

  function rememberLineupRow(rowKey: string, event: ReactMouseEvent<HTMLAnchorElement>) {
    if (!isPlainClick(event)) return;
    const row = lineupRow(listRef.current, rowKey);
    const poster = posterRef.current;
    const keyboard = event.detail === 0;
    if (!row || (!poster && location.hash !== "#event-lineup" && !keyboard)) return;
    const entry: LineupReturn = {
      href: location.href,
      performerHref: event.currentTarget.href,
      rowKey,
      top: row.getBoundingClientRect().top,
      posterHeight: poster?.getBoundingClientRect().height ?? 0,
      posterUrl,
      keyboard,
      viewportWidth: innerWidth,
      timeOrigin: performance.timeOrigin,
    };
    updateLineupReturn(entry);
    const position = eventEditorHistoryPosition(history.state);
    if (position !== undefined) {
      const visit = { position, destination: event.currentTarget.href, entry };
      performerVisits.set(position, visit);
      awaitingReturn = visit;
      window.addEventListener("popstate", capturePerformerReturn, true);
    }
  }

  return { listRef, posterRef, rememberLineupRow };
}
