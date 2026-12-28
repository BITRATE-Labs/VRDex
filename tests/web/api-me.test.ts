import { describe, it } from "node:test";

import {
  type ApiRoute,
  type QueryCredential,
  assertBearerRequired,
  assertQueryTokenRejected,
} from "./_apiRouteProbe";

const event = { title: "Club Night", communitySlug: "club-name", startAt: 1770000000000 };
const artist = { slug: "artist-name" };

const callerRoutes: Array<ApiRoute & { label: string; query: QueryCredential }> = [
  { label: "", method: "GET", route: "me", query: "token" },
  ...["me/profiles", "me/communities", "me/events"].map((route) => ({
    label: `/api/v0/${route}`, method: "GET" as const, route, query: "access_token" as const,
  })),
  {
    label: "event creation",
    method: "POST",
    route: "events",
    body: event,
    query: "token",
  },
  {
    label: "event updates",
    method: "PATCH",
    route: "events/[slug]",
    params: { slug: "club-night" },
    body: event,
    query: "api_token",
  },
  {
    label: "profile updates",
    method: "PATCH",
    route: "profiles/[slug]",
    params: artist,
    body: { headline: "Updated profile" },
    query: "token",
  },
  {
    label: "profile asset upload intents",
    method: "POST",
    route: "profiles/[slug]/assets/upload-intent",
    params: artist,
    body: {
      originalFileName: "logo.png",
      mimeType: "image/png",
      byteSize: 1024,
      placements: ["primary_logo"],
    },
    query: "access_token",
  },
];

describe("current API caller route", () => {
  for (const route of callerRoutes) {
    const suffix = route.label ? ` for ${route.label}` : "";
    it(`requires a bearer credential${suffix}`, () => {
      assertBearerRequired(route);
    });

    it(`rejects bearer-token query parameters${suffix}`, () => {
      assertQueryTokenRejected(route, route.query);
    });
  }
});
