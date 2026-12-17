import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

export async function listenOnLoopback(server: Server) {
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });

  const address = server.address();
  assert(address !== null && typeof address === "object");
  return {
    port: address.port,
    close: () => new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))),
  };
}

export async function startFixtureHttpServer(
  respond: (request: IncomingMessage, response: ServerResponse, url: URL, body: unknown) => void,
) {
  async function dispatch(request: IncomingMessage, response: ServerResponse) {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const body = await requestBody(request);
    respond(request, response, url, body);
  }

  const server = createServer((request, response) => {
    void dispatch(request, response).catch((error: unknown) => {
      writeJson(response, 500, {
        detail: error instanceof Error ? error.message : "Fixture request failed.",
        status: 500,
        title: "Fixture error",
      });
    });
  });
  const { port, close } = await listenOnLoopback(server);
  return { close, origin: `http://127.0.0.1:${port}` };
}

export function writeJson(response: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  response.writeHead(status, { "content-type": "application/json", ...headers });
  response.end(JSON.stringify(body));
}

export function eventPreview(slug = "club-night") {
  return {
    slug,
    source: { label: "VRDex", sourceType: "manual" },
    startAt: 1_798_761_600_000,
    title: "Club Night",
  };
}

export async function requestBody(request: IncomingMessage) {
  const chunks: Buffer[] = [];

  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }

  const text = Buffer.concat(chunks).toString("utf8");

  return text ? (JSON.parse(text) as unknown) : undefined;
}

export function communityProfile(details: { verifiedConnections?: unknown[] } = {}) {
  return {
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
    ...details,
    updatedAt: 1798761600000,
  };
}

export function writeFixtureEvent(response: ServerResponse, eventId: string, slug: string) {
  writeJson(response, 200, { eventId, eventPath: `/events/${slug}`, slug });
}

export function servePublicCatalog(
  url: URL,
  response: ServerResponse,
  eventDetails: { watchMode?: string; slots?: unknown[]; participants?: unknown[] } = {},
) {
  const created = url.pathname.endsWith("/api/v0/events/created-club-night");
  if (created || url.pathname.endsWith("/api/v0/events/club-night")) {
    writeJson(response, 200, {
      ...eventPreview(created ? "created-club-night" : "club-night"),
      id: created ? "event_created" : "event_1",
      watchSurfaceEnabled: false,
      ...eventDetails,
    });
    return;
  }

  if (url.pathname.endsWith("/api/v0/search")) {
    writeJson(response, 200, {
      query: url.searchParams.get("q") ?? "",
      type: url.searchParams.get("type") ?? "all",
      results: [
        {
          entityType: "event",
          routePath: "/events/club-night",
          score: 1,
          slug: "club-night",
          title: "Club Night",
        },
      ],
    });

    return;
  }

  if (url.pathname.endsWith("/api/v0/events/upcoming")) {
    writeJson(response, 200, { events: [eventPreview()] });

    return;
  }

  if (url.pathname.endsWith("/api/v0/worlds/club-world")) {
    writeJson(response, 200, {
      creatorAttributions: [],
      displayName: "Club World",
      media: [],
      outboundLinks: [],
      platformCompatibility: [],
      slug: "club-world",
      tags: [],
      visibilityStatus: "public",
    });

    return;
  }

  if (url.pathname.endsWith("/api/v0/worlds/active")) {
    writeJson(response, 200, {
      worlds: [
        {
          activityLabel: "Hosting upcoming events",
          displayName: "Club World",
          nextEvent: eventPreview(),
          slug: "club-world",
          tags: [],
          upcomingEventCount: 1,
        },
      ],
    });

    return;
  }

  writeJson(response, 404, {
    status: 404,
    title: "Not found",
    type: "about:blank",
  });
}
