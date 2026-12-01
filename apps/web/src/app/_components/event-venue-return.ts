"use client";

import { useLayoutEffect, type MouseEvent, type RefObject } from "react";

const historyKey = "vrdexEventVenueReturn";
type VenueReturn = { eventUrl: string; venueUrl: string; timeOrigin: number };

function updateVenueReturn(visit?: VenueReturn) {
  const state = { ...history.state };
  if (visit) state[historyKey] = visit;
  else delete state[historyKey];
  try {
    history.replaceState(state, "");
  } catch {
    // Native navigation still works if the browser declines the history update.
  }
}

export function rememberEventVenue(event: MouseEvent<HTMLAnchorElement>) {
  if (!event.isTrusted || event.defaultPrevented || event.button !== 0
    || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  if (event.detail === 0) {
    updateVenueReturn({
      eventUrl: location.href,
      venueUrl: event.currentTarget.href,
      timeOrigin: performance.timeOrigin,
    });
  } else if (history.state?.[historyKey]) updateVenueReturn();
}

export function useEventVenueReturn(scope: RefObject<HTMLDivElement | null>, eventPath: string) {
  useLayoutEffect(() => {
    const event = scope.current;
    if (!event) return;
    let frame = 0;
    let pending: AbortController | undefined;
    const stop = () => {
      cancelAnimationFrame(frame);
      pending?.abort();
    };

    const restore = () => {
      const visit: VenueReturn | undefined = history.state?.[historyKey];
      if (!visit || visit.eventUrl !== location.href) return;
      const navigation = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
      if (navigation?.type === "reload" && visit.timeOrigin !== performance.timeOrigin) {
        updateVenueReturn();
        return;
      }

      stop();
      const input = new AbortController();
      pending = input;
      const cancelOnInput = (interaction: Event) => {
        if (!interaction.isTrusted) return;
        if (location.href === visit.eventUrl) updateVenueReturn();
        stop();
      };
      for (const type of ["keydown", "pointerdown", "wheel", "touchstart"]) {
        window.addEventListener(type, cancelOnInput, { capture: true, passive: true, signal: input.signal });
      }

      // Let the browser restore its own scroll position before marking the venue.
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => {
          input.abort();
          if (!event.isConnected || location.href !== visit.eventUrl) return;
          updateVenueReturn();
          const focused = document.activeElement;
          if (focused !== document.body && focused?.id !== "main-content") return;
          const venue = Array.from(event.querySelectorAll<HTMLAnchorElement>("a[data-event-venue]"))
            .find((link) => link.href === visit.venueUrl);
          venue?.focus({ preventScroll: true });
        });
      });
    };
    const fromCache = (page: PageTransitionEvent) => {
      if (page.persisted) restore();
    };
    restore();
    window.addEventListener("pageshow", fromCache);
    return () => {
      stop();
      window.removeEventListener("pageshow", fromCache);
    };
  }, [eventPath, scope]);
}
