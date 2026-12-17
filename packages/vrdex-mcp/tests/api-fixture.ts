import { eventPreview, requestBody, servePublicCatalog, writeJson } from "./fixture-http";
export const publicMediaDetails = {
  profileSlug: "target", asset: { assetId: "asset" }, referenceUrl: null, credit: null,
  uploadedBy: { displayName: "Uploader A", profileSlug: "a", profileUrl: "/a" },
  history: [
    { kind: "uploaded", at: 10, actor: { displayName: "Uploader A", profileSlug: "a", profileUrl: "/a" } },
    { kind: "published", at: 20, actor: { displayName: "Publisher B", profileSlug: "b", profileUrl: "/b" } },
  ],
};
export const lineupRoster = {
  watchMode: "performer_sequence",
  participants: [{ slug: "performer", displayName: "Performer", trustLabel: "unclaimed", roleLabel: "DJ",
    outboundLinks: [{ label: "Stream", url: "vrcdn:alpha" }], source: { label: "VRDex", sourceType: "manual" } }],
  slots: [{ playbackKey: "slot_alpha", position: 0, startAt: 1798761600000, displayLabel: "Set", roleLabel: "DJ",
    discord: { shortTime: "t", longTime: "T", shortDate: "d", longDate: "D", shortDateTime: "f", longDateTime: "F", relative: "R" },
    performer: { slug: "performer", displayName: "Performer", trustLabel: "unclaimed", outboundLinks: [{ label: "Stream", url: "vrcdn:alpha" }] },
    stream: { streamId: "alpha", pcUrl: "rtspt://stream.vrcdn.live/live/alpha", questUrl: "https://stream.vrcdn.live/live/alpha.live.ts" },
    source: { label: "VRDex", sourceType: "manual" } }],
};

import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

export type VrdexMcpApiFixtureRequest = {
  authorization: string | undefined;
  body: unknown;
  method: string | undefined;
  pathname: string;
  searchParams: URLSearchParams;
};

function failAfterMutation(response: ServerResponse) {
  writeJson(response, 500, {
    status: 500,
    title: "Response failed after mutation",
    type: "about:blank",
  });
}

function writeFixtureEvent(response: ServerResponse, eventId: string, slug: string) {
  writeJson(response, 200, { eventId, eventPath: `/events/${slug}`, slug });
}

function createFixtureEvent(body: unknown, response: ServerResponse) {
  const title = body !== null && typeof body === "object" && "title" in body ? body.title : undefined;
  switch (title) {
    case "Indeterminate Create":
      response.destroy();
      return;
    case "Server Error After Create":
      return failAfterMutation(response);
    case "Readback Failure":
      return writeFixtureEvent(response, "event_missing_readback", "missing-readback");
    case "Thrown Readback":
      return writeFixtureEvent(response, "event_invalid_readback", "invalid-readback");
    default:
      return writeFixtureEvent(response, "event_created", "created-club-night");
  }
}

function updateFixtureEvent(body: unknown, response: ServerResponse) {
  const summary = body !== null && typeof body === "object" && "summary" in body ? body.summary : undefined;
  switch (summary) {
    case "Indeterminate Update":
      response.destroy();
      return;
    case "Server Error After Update":
      return failAfterMutation(response);
    default:
      return writeFixtureEvent(response, "event_1", "club-night");
  }
}

function readPublicFixture(url: URL, response: ServerResponse) {
  if (url.pathname.endsWith("/api/v0/communities/basic-bit")) {
    writeJson(response, 200, {
      displayName: "BASIC BIT",
      id: "profile_basic_bit",
      profileType: "community",
      slug: "basic-bit",
      telemetry: {
        schemaVersion: 1,
        rollupVersion: "community-telemetry-v1",
        freshness: "current",
        observedAt: 1798761600000,
        definitions: { currentPopulation: { unit: "people", grain: "latest_poll", gapPolicy: "omitted_when_stale" } },
        currentPopulation: { value: 42, activeInstanceCount: 2, observedAt: 1798761600000, coverage: "observed" },
      },
      trustLabel: "claimed_verified",
      updatedAt: 1798761600000,
    });

    return;
  }

  if (url.pathname.endsWith("/api/v0/events/invalid-readback")) {
    writeJson(response, 200, {});

    return;
  }

  if (url.pathname.endsWith("/api/v0/events/created-club-night")) {
    writeJson(response, 200, {
      ...eventPreview("created-club-night"),
      id: "event_created",
      watchSurfaceEnabled: false,
      ...lineupRoster,
    });

    return;
  }

  if (url.pathname.endsWith("/api/v0/events/club-night")) {
    writeJson(response, 200, {
      ...eventPreview(),
      id: "event_1",
      watchSurfaceEnabled: false,
      ...lineupRoster,
    });

    return;
  }

  servePublicCatalog(url, response);
}

function respondToFixture(request: IncomingMessage, response: ServerResponse, url: URL, body: unknown) {
  if (url.pathname === "/api/v0/profiles/target/assets/asset") {
    assert.equal(request.headers.authorization, undefined);
    writeJson(response, 200, publicMediaDetails);
    return;
  }
  if (url.pathname === "/api/v0/profiles/target/assets/hidden") {
    writeJson(response, 404, { title: "Not found", status: 404 });
    return;
  }
  if (url.pathname === "/api/v0/event-intake" && request.method === "POST") {
    assert.equal(request.headers.authorization, "Bearer vrdx_stdio_token");
    writeJson(response, 200, { draftId: "intake-fixture", version: 1 });
    return;
  }
  if (url.pathname === "/api/v0/event-intake/intake-fixture") {
    assert.equal(request.headers.authorization, "Bearer vrdx_stdio_token");
    writeJson(response, 200, { draftId: "intake-fixture", version: 1, fields: { title: "Night" } });
    return;
  }
  if (url.pathname === "/api/v0/event-intake/intake-fixture/publish") {
    assert.equal(request.headers.authorization, "Bearer vrdx_stdio_token");
    assert.deepEqual(body, { expectedVersion: 1, idempotencyKey: "fixture-key" });
    writeJson(response, 200, { eventId: "event-fixture", eventPath: "/events/fixture", receiptId: "receipt-fixture" });
    return;
  }
  if (url.pathname.endsWith("/api/v0/events") && request.method === "POST") {
    return createFixtureEvent(body, response);
  }
  if (url.pathname.endsWith("/api/v0/events/club-night") && request.method === "PATCH") {
    return updateFixtureEvent(body, response);
  }
  return readPublicFixture(url, response);
}

async function handleFixtureRequest(
  request: IncomingMessage,
  response: ServerResponse,
  captured: VrdexMcpApiFixtureRequest[],
) {
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  const body = await requestBody(request);

  captured.push({
    authorization: request.headers.authorization,
    body,
    method: request.method,
    pathname: url.pathname,
    searchParams: url.searchParams,
  });

  respondToFixture(request, response, url, body);
}

export async function startVrdexMcpApiFixture() {
  const captured: VrdexMcpApiFixtureRequest[] = [];
  const server = createServer((request, response) => {
    void handleFixtureRequest(request, response, captured).catch((error: unknown) => {
      writeJson(response, 500, {
        detail: error instanceof Error ? error.message : "Fixture request failed.",
        status: 500,
        title: "Fixture error",
      });
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });

  const address = server.address();
  assert(address !== null && typeof address === "object");

  return {
    captured,
    close: () => new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))),
    origin: `http://127.0.0.1:${address.port}`,
  };
}
