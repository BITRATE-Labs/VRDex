import type { Page } from "@playwright/test";

export function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

type QueryObserver = {
  observeQuery(modification: unknown): void;
  failureFor(queryId: number): string | undefined;
};

/** Forward real timeline messages, replacing only the chosen query updates with failures. */
export function interceptTimelineQueries(page: Page, setup: () => QueryObserver) {
  return page.routeWebSocket("**/api/**/sync", (socket) => {
    const server = socket.connectToServer();
    const { observeQuery, failureFor } = setup();
    socket.onMessage((message) => {
      const payload: unknown = JSON.parse(String(message));
      if (record(payload) && payload.type === "ModifyQuerySet" && Array.isArray(payload.modifications)) {
        for (const modification of payload.modifications) observeQuery(modification);
      }
      server.send(message);
    });
    server.onMessage((message) => {
      const payload: unknown = JSON.parse(String(message));
      if (record(payload) && payload.type === "Transition" && Array.isArray(payload.modifications)) {
        payload.modifications = payload.modifications.map((modification: unknown) => {
          if (
            !record(modification) ||
            modification.type !== "QueryUpdated" ||
            typeof modification.queryId !== "number"
          )
            return modification;
          const errorMessage = failureFor(modification.queryId);
          if (!errorMessage) return modification;
          return {
            type: "QueryFailed",
            queryId: modification.queryId,
            errorMessage,
            errorData: null,
            logLines: [],
            journal: modification.journal,
          };
        });
        socket.send(JSON.stringify(payload));
      } else socket.send(message);
    });
  });
}

export async function bufferTimelineUpdates(page: Page) {
  let hold = false;
  const buffered: (() => void)[] = [];
  await page.routeWebSocket("**/api/**/sync", (socket) => {
    const server = socket.connectToServer();
    server.onMessage((message) => {
      if (hold) buffered.push(() => socket.send(message));
      else socket.send(message);
    });
  });
  return {
    hold() {
      hold = true;
    },
    pending: () => buffered.length,
    release() {
      hold = false;
      for (const send of buffered.splice(0)) send();
    },
  };
}
