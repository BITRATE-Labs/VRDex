import type { Watch } from "convex/react";

export function fixtureWatch<Value>(
  listeners: Set<() => void>,
  localQueryResult: Watch<Value>["localQueryResult"],
): Watch<Value> {
  return {
    localQueryResult,
    onUpdate(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    journal: () => undefined,
  };
}
