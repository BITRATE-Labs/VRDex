import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { Doc } from "../../convex/_generated/dataModel";
import type { QueryCtx } from "../../convex/_generated/server";
import { projectPublicSearchResult, searchPublicDocuments } from "../../convex/_publicSearch";
import { sortSearchResults, toPublicSearchResult } from "../../convex/_searchDocuments";
import { indexedPerson } from "./_searchDocumentFixture";

function suppressedPerson(_id: string, slug: string, displayName: string) {
  return {
    _id,
    slug,
    displayName,
    aliases: [],
    tags: [],
    genres: [],
    claimState: "unclaimed",
    creationSource: "import",
    publicationState: "published",
    publicSurfacingState: "suppressed",
    profileType: "person",
    person: { roleTags: [] },
    updatedAt: 2,
  } as unknown as Doc<"profiles">;
}

function indexedEvent(
  event: Doc<"events">,
  community: Doc<"profiles">,
  route: { slug: string; routePath: string; subtitle?: string },
) {
  const document = {
    entityType: "event",
    eventId: event._id,
    ...route,
    title: "Harbor Sessions",
    searchText: "Harbor Sessions",
    exactTokens: ["harbor sessions"],
    vocabularyKeys: [],
    trustRank: 10,
    featuredRank: 20,
    publicState: "public",
    updatedAt: 1,
  } as unknown as Doc<"searchDocuments">;
  const ctx = {
    db: {
      get: async (id: string) => id === event._id ? event : community,
    },
  } as unknown as QueryCtx;
  return { ctx, document };
}

describe("search document projection", () => {
  it("reranks exact and event results above weaker matches", () => {
    const weak = {
      entityType: "profile",
      slug: "random-profile",
      routePath: "/random-profile",
      title: "Random Profile",
      searchText: "House",
      exactTokens: ["random profile"],
      vocabularyKeys: ["profile_tag:house"],
      trustRank: 10,
      featuredRank: 0,
      publicState: "public",
      updatedAt: 1,
    } as unknown as Doc<"searchDocuments">;
    const strong = {
      ...weak,
      entityType: "event",
      slug: "house-night",
      routePath: "/afterglow/events/house-night",
      title: "House Night",
      exactTokens: ["house"],
      trustRank: 30,
      featuredRank: 40,
      startsAt: Date.now() + 3_600_000,
    } as unknown as Doc<"searchDocuments">;

    const results = sortSearchResults([
      toPublicSearchResult(weak, "House"),
      toPublicSearchResult(strong, "House"),
    ]);

    assert.equal(results[0]?.slug, "house-night");
    assert.equal(results[0]?.routePath, "/afterglow/events/house-night");
  });

  it("matches BASICBIT exact aliases without case-sensitive ranking drift", () => {
    const document = {
      entityType: "profile",
      profileType: "person",
      slug: "basicbit",
      routePath: "/basicbit",
      title: "BASICBIT",
      searchText: "BASICBIT BASIC basic_bit",
      exactTokens: ["basic", "basic bit", "basicbit"],
      vocabularyKeys: ["person_role:vrdj"],
      trustRank: 40,
      featuredRank: 0,
      publicState: "public",
      updatedAt: 1,
    } as unknown as Doc<"searchDocuments">;

    const upper = toPublicSearchResult(document, "BASICBIT");
    const lower = toPublicSearchResult(document, "basicbit");
    const underscoredAlias = toPublicSearchResult(document, "basic_bit");

    assert.equal(upper.score, lower.score);
    assert.equal(underscoredAlias.score, upper.score);
    assert.equal(upper.slug, "basicbit");
  });

  it("drops a profile that became non-public after its search document was indexed", async () => {
    const profile = suppressedPerson("profile123", "hidden-basicbit", "Hidden BASICBIT");
    const document = indexedPerson(profile, { exactTokens: ["hidden basicbit"], trustRank: 8 });
    const ctx = {
      db: {
        get: async () => profile,
      },
    } as unknown as QueryCtx;

    assert.equal(await projectPublicSearchResult(ctx, document, "BASICBIT"), null);
  });

  it("drops an event when its community became non-public after indexing", async () => {
    const event = {
      _id: "event123",
      communityProfileId: "community123",
      slug: "h4rb0r2",
    } as unknown as Doc<"events">;
    const community = {
      _id: "community123",
      profileType: "community",
      publicationState: "published",
      publicSurfacingState: "suppressed",
    } as unknown as Doc<"profiles">;
    const { document, ctx } = indexedEvent(event, community, {
      slug: "harbor-sessions",
      routePath: "/afterglow/events/harbor-sessions",
    });

    assert.equal(await projectPublicSearchResult(ctx, document, "Harbor"), null);
  });

  it("rebuilds event result routes from the live community slug", async () => {
    const event = {
      _id: "event123",
      communityProfileId: "community123",
      slug: "h4rb0r2",
      startAt: Date.UTC(2026, 6, 4, 22),
    } as unknown as Doc<"events">;
    const community = {
      _id: "community123",
      slug: "afterglow-renamed",
      displayName: "Afterglow Renamed",
      profileType: "community",
      publicationState: "published",
      publicSurfacingState: "public",
    } as unknown as Doc<"profiles">;
    const { document, ctx } = indexedEvent(event, community, {
      slug: event.slug,
      routePath: "/afterglow/events/h4rb0r2",
      subtitle: "Afterglow",
    });

    const result = await projectPublicSearchResult(ctx, document, "Harbor");

    assert.equal(result?.routePath, "/afterglow-renamed/events/h4rb0r2");
    assert.equal(result?.subtitle, "Afterglow Renamed");
    assert.equal(result?.startsAt, event.startAt);
    assert.equal(result?.endAt, undefined);
  });

  it("applies the result limit after dropping stale search documents", async () => {
    const hiddenProfiles = Array.from({ length: 3 }, (_, index) =>
      suppressedPerson(`hiddenProfile${index}`, `hidden-house-${index}`, `House ${index}`),
    );
    const hiddenDocuments = hiddenProfiles.map((profile) =>
      indexedPerson(profile, { searchText: "House", exactTokens: ["house"], trustRank: 40 }),
    );
    const visibleDocument = {
      entityType: "event",
      slug: "visible-house-night",
      routePath: "/visible-house-night",
      title: "Visible House Night",
      searchText: "House",
      exactTokens: [],
      vocabularyKeys: ["event_tag:house"],
      trustRank: 10,
      featuredRank: 0,
      publicState: "public",
      updatedAt: 1,
    } as unknown as Doc<"searchDocuments">;
    const searchBuilder = {
      search: () => searchBuilder,
      eq: () => searchBuilder,
    };
    const queryBuilder = {
      withSearchIndex: (_index: string, configure: (builder: typeof searchBuilder) => unknown) => {
        configure(searchBuilder);
        return queryBuilder;
      },
      take: async (count: number) => [...hiddenDocuments, visibleDocument].slice(0, count),
    };
    const ctx = {
      db: {
        get: async (id: string) => hiddenProfiles.find((profile) => profile._id === id) ?? null,
        query: () => queryBuilder,
      },
    } as unknown as QueryCtx;

    const results = await searchPublicDocuments(
      ctx,
      { query: "House", limit: 1 },
      { defaultLimit: 10, maxLimit: 20 },
    );

    assert.deepEqual(results.map((result) => result.slug), ["visible-house-night"]);
  });

  it("hydrates only the ranked window needed to fill the result limit", async () => {
    const profiles = ["first-house", "second-house"].map((slug, index) => ({
      _id: `profile-${index}`,
      slug,
      displayName: index === 0 ? "First House" : "Second House",
      aliases: [],
      tags: [],
      genres: [],
      claimState: "claimed_verified",
      creationSource: "self",
      publicationState: "published",
      publicSurfacingState: "public",
      profileType: "person",
      person: { roleTags: [] },
      updatedAt: 2,
    })) as unknown as Doc<"profiles">[];
    const documents = profiles.map((profile, index) =>
      indexedPerson(profile, {
        searchText: "House",
        exactTokens: index === 0 ? ["house"] : [],
        trustRank: 20 - index,
      }),
    );
    const searchBuilder = {
      search: () => searchBuilder,
      eq: () => searchBuilder,
    };
    const searchQuery = {
      withSearchIndex: (_index: string, configure: (builder: typeof searchBuilder) => unknown) => {
        configure(searchBuilder);
        return searchQuery;
      },
      take: async () => documents,
    };
    const emptyIndexQuery = {
      withIndex: () => emptyIndexQuery,
      collect: async () => [],
      unique: async () => null,
    };
    let profileReads = 0;
    const ctx = {
      db: {
        get: async (id: string) => {
          profileReads += 1;
          return profiles.find((profile) => profile._id === id) ?? null;
        },
        query: (table: string) => table === "searchDocuments" ? searchQuery : emptyIndexQuery,
      },
    } as unknown as QueryCtx;

    const results = await searchPublicDocuments(
      ctx,
      { query: "House", limit: 1, profileType: "person" },
      { defaultLimit: 10, maxLimit: 20 },
    );

    assert.equal(results.length, 1);
    assert.equal(profileReads, 1);
  });

  it("caps stale event featured rank after an event has passed", context => {
    const now = Date.UTC(2026, 9, 13, 12);
    context.mock.method(Date, "now", () => now);
    const pastEvent = {
      entityType: "event",
      slug: "past-house-night",
      routePath: "/afterglow/events/past-house-night",
      title: "Past House Night",
      searchText: "House",
      exactTokens: ["house"],
      vocabularyKeys: ["event_tag:house"],
      trustRank: 30,
      featuredRank: 42,
      startsAt: now - 6 * 3_600_000 - 1,
      publicState: "public",
      updatedAt: 1,
    } as unknown as Doc<"searchDocuments">;
    const upcomingEvent = {
      ...pastEvent,
      slug: "upcoming-house-night",
      routePath: "/afterglow/events/upcoming-house-night",
      title: "Upcoming House Night",
      startsAt: now + 3_600_000,
    } as unknown as Doc<"searchDocuments">;

    const results = sortSearchResults([
      toPublicSearchResult(pastEvent, "House"),
      toPublicSearchResult(upcomingEvent, "House"),
    ]);

    assert.equal(results[0]?.slug, "upcoming-house-night");
    const activeScore = toPublicSearchResult(upcomingEvent, "House").score;
    const expiredScore = toPublicSearchResult(pastEvent, "House").score;
    assert.ok(expiredScore < activeScore);
    assert.equal(toPublicSearchResult({ ...pastEvent, startsAt: now - 3_600_000 }, "House").score, activeScore);
    assert.equal(toPublicSearchResult({ ...pastEvent, startsAt: now - 6 * 3_600_000 }, "House").score, activeScore);
    // A known end keeps its exact boundary even beyond the fallback window.
    assert.equal(toPublicSearchResult({ ...pastEvent, endAt: now }, "House").score, activeScore);
    assert.equal(toPublicSearchResult({ ...pastEvent, endAt: now - 1 }, "House").score, expiredScore);
  });
});
