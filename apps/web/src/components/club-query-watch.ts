import type { Watch } from "convex/react";

export function clubQueryWatch<Value>(
  listeners: Set<() => void>,
  localQueryResult: Watch<Value>["localQueryResult"],
): Watch<Value> {
  return {
    onUpdate: (callback) => {
      listeners.add(callback);
      return () => listeners.delete(callback);
    },

    localQueryResult,
    journal: () => undefined,
  };
}
