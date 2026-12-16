import { useConvex, useQueries, type ConvexReactClient } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useMemo, useSyncExternalStore } from "react";
import { api } from "@convex-generated-api";

type Observation = FunctionReturnType<typeof api.eventSets.publicOnAir>;

// A subscription can retain its last value through a disconnect. Invalidate that
// observation permanently, even if the socket reopens before the server deadline.
function observationLifetime(client: ConvexReactClient, observation: Observation) {
  let lost = false;
  function snapshot() {
    if (!observation || lost || !client.connectionState().isWebSocketConnected) return null;
    const now = Date.now();
    return observation.observedAt <= now && now < observation.expiresAt ? observation.setId : null;
  }
  function subscribe(refresh: () => void) {
    if (!observation) return () => {};
    function clear() {
      lost = true;
      refresh();
    }
    const unsubscribe = client.subscribeToConnectionState(state => {
      if (!state.isWebSocketConnected) clear();
    });
    if (!snapshot()) clear();
    const timeout = window.setTimeout(clear, Math.max(0, observation.expiresAt - Date.now()));
    window.addEventListener("offline", clear);
    window.addEventListener("pageshow", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      unsubscribe();
      window.clearTimeout(timeout);
      window.removeEventListener("offline", clear);
      window.removeEventListener("pageshow", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }
  return { subscribe, snapshot };
}

export function useEventOnAir(eventId: string, slug: string | undefined) {
  const client = useConvex();
  // A failed observation should never take down the ordinary lineup.
  const queries = useMemo((): Parameters<typeof useQueries>[0] => slug
    ? { live: { query: api.eventSets.publicOnAir, args: { slug } } }
    : {}, [slug]);
  const { live } = useQueries(queries) as { live?: Observation | Error };
  const observation = live && !(live instanceof Error) && live.eventId === eventId ? live : null;
  const lifetime = useMemo(() => observationLifetime(client, observation), [client, observation]);
  return useSyncExternalStore(lifetime.subscribe, lifetime.snapshot, () => null);
}
