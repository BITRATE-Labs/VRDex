import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { Doc } from "../../convex/_generated/dataModel";
import {
  createEventSearchDocument,
  createProfileSearchDocument,
  createWorldSearchDocument,
  toPublicSearchResult,
} from "../../convex/_searchDocuments";
import {
  createVocabularyKey,
  collectVocabularyKeys,
  recordVocabularyTerms,
  releaseVocabularyTerms,
  SEEDED_VOCABULARY_TERMS,
} from "../../convex/_vocabulary";

function createVocabularyDb(rows: Array<Record<string, unknown>>) {
  const db = {
    query(table: string) {
      assert.equal(table, "vocabularyTerms");

      return {
        withIndex(_index: string, builder: (query: unknown) => unknown) {
          const values: Record<string, unknown> = {};
          const query = {
            eq(field: string, value: unknown) {
              values[field] = value;
              return query;
            },
          };

          builder(query);

          return {
            async unique() {
              return (
                rows.find((row) =>
                  Object.entries(values).every(([field, value]) => row[field] === value),
                ) ?? null
              );
            },
          };
        },
      };
    },
    async patch(id: string, patch: Record<string, unknown>) {
      Object.assign(rows.find((row) => row._id === id) as Record<string, unknown>, patch);
    },
    async insert(_table: string, row: Record<string, unknown>) {
      rows.push({ ...row, _id: `term${rows.length}` });
    },
  };

  return { db, rows };
}

describe("vocabulary usage counts", () => {
  // Distinct labels can canonicalize to one key, but the search document stores that
  // key once. Counting per label would inflate the term, and a later release of the
  // same profile would then erase another profile's contribution.
  const colliding = [
    { scope: "profile_tag" as const, label: "Drum & Bass" },
    { scope: "profile_tag" as const, label: "Drum and Bass" },
  ];

  it("counts colliding labels once when recording", async () => {
    const store = createVocabularyDb([]);

    await recordVocabularyTerms(store.db as never, colliding, 5);

    assert.equal(store.rows.length, 1);
    assert.equal(store.rows[0].key, createVocabularyKey("Drum & Bass"));
    assert.equal(store.rows[0].usageCount, 1);
  });

  it("refreshes a retained term's label without counting it again", async () => {
    // The two spellings share a key, so a profile correcting one contributes
    // nothing new to count -- but the label is what discovery shows, and
    // skipping the candidate left it reading the old wording even where this
    // profile was the only contributor.
    const store = createVocabularyDb([
      {
        _id: "term0",
        scope: "profile_tag",
        key: createVocabularyKey("Drum & Bass"),
        label: "Drum & Bass",
        aliases: [],
        source: "user_created",
        usageCount: 1,
        rank: 10,
      },
    ]);

    await recordVocabularyTerms(
      store.db as never,
      [{ scope: "profile_tag" as const, label: "Drum and Bass" }],
      7,
      { incrementUsage: false },
    );

    assert.equal(store.rows.length, 1);
    assert.equal(store.rows[0].label, "Drum and Bass");
    assert.equal(store.rows[0].usageCount, 1);
  });

  it("leaves a shared term's label to the profiles sharing it", async () => {
    // Two public profiles spelling one key differently. Reconciling on every
    // reindex meant an edit to either profile's bio re-asserted that profile's
    // spelling as the discovery label, so the last save won a fight neither
    // profile had picked.
    const store = createVocabularyDb([
      {
        _id: "term0",
        scope: "profile_tag",
        key: createVocabularyKey("Drum & Bass"),
        label: "Drum & Bass",
        aliases: [],
        source: "user_created",
        usageCount: 2,
        rank: 10,
      },
    ]);

    await recordVocabularyTerms(
      store.db as never,
      [{ scope: "profile_tag" as const, label: "Drum and Bass" }],
      7,
      { incrementUsage: false },
    );

    assert.equal(store.rows[0].label, "Drum & Bass");
    assert.equal(store.rows[0].usageCount, 2);
    // Not touched at all, so an unrelated edit does not even restamp the row.
    assert.equal(store.rows[0].updatedAt, undefined);
  });

  it("does not invent a term for a retained key with no row", async () => {
    // A retained key whose row went missing is a lost record, not a new
    // contribution. Inserting one would put a count on the books that no later
    // release accounts for.
    const store = createVocabularyDb([]);

    await recordVocabularyTerms(
      store.db as never,
      [{ scope: "profile_tag" as const, label: "Drum and Bass" }],
      7,
      { incrementUsage: false },
    );

    assert.deepEqual(store.rows, []);
  });

  it("releases colliding labels once", async () => {
    const store = createVocabularyDb([
      {
        _id: "term0",
        scope: "profile_tag",
        key: createVocabularyKey("Drum & Bass"),
        usageCount: 2,
      },
    ]);

    await releaseVocabularyTerms(store.db as never, colliding, 5);

    assert.equal(store.rows[0].usageCount, 1);
  });
});

describe("vocabulary normalization", () => {
  it("normalizes obvious duplicate terms into stable keys", () => {
    assert.equal(createVocabularyKey("  Melodic   House  "), "melodic_house");
    assert.equal(createVocabularyKey("DJs"), "djs");
    assert.deepEqual(
      collectVocabularyKeys([
        { scope: "profile_tag", label: "House" },
        { scope: "profile_tag", label: " house " },
        { scope: "person_role", label: "DJ" },
      ]),
      ["person_role:dj", "profile_tag:house"],
    );
  });

  it("keeps legacy event role labels as aliases", () => {
    const djSet = SEEDED_VOCABULARY_TERMS.find(
      (term) => term.scope === "event_participant_role" && term.label === "DJ set",
    );
    const host = SEEDED_VOCABULARY_TERMS.find(
      (term) => term.scope === "event_participant_role" && term.label === "Host",
    );

    assert.ok(djSet?.aliases?.includes("Headliner"));
    assert.ok(host?.aliases?.includes("Opener"));
  });
});

describe("search document projection", () => {
  it("builds weighted profile documents and hides suppressed profiles", () => {
    const profile = {
      _id: "profile123",
      slug: "dj-aurora",
      displayName: "DJ Aurora",
      sortName: "dj aurora",
      aliases: ["Auralight"],
      searchAliases: ["dj_aurora"],
      tags: ["Melodic House"],
      genres: [
        {
          slug: "drum-and-bass",
          displayName: "Drum and Bass",
          displayLabel: "DnB",
          aliases: ["D&B", "drum & bass"],
          featured: true,
          source: "owner_selected",
          confidence: "high",
          explicit: true,
        },
      ],
      headline: "Late-night VRChat floors.",
      claimState: "claimed_verified",
      publicationState: "published",
      publicSurfacingState: "suppressed",
      creationSource: "community",
      updatedAt: 1,
      profileType: "person",
      person: {
        roleTags: ["DJ"],
      },
    } as unknown as Doc<"profiles">;

    const document = createProfileSearchDocument(profile);

    assert.equal(document.publicState, "hidden");
    assert.equal(document.routePath, "/dj-aurora");
    assert.equal(document.trustRank, 40);
    assert.ok(document.searchText.includes("DJ Aurora"));
    assert.ok(document.searchText.includes("dj_aurora"));
    assert.ok(document.searchText.includes("D&B"));
    assert.deepEqual(document.vocabularyKeys, [
      "person_role:dj",
      "profile_genre:drum_and_bass",
      "profile_tag:melodic_house",
    ]);
  });

  it("omits unlisted and private profile fields from discovery documents", () => {
    const profile = {
      _id: "profile123",
      slug: "dj-aurora",
      displayName: "DJ Aurora",
      sortName: "dj aurora",
      aliases: ["Private Alias"],
      searchAliases: ["search-only-alias"],
      tags: ["Unlisted Tag"],
      genres: [
        {
          slug: "unlisted-genre",
          displayName: "Unlisted Genre",
          source: "owner_selected",
          confidence: "high",
          explicit: true,
        },
      ],
      headline: "Private headline",
      bio: "Public bio",
      avatarImageUrl: "https://example.invalid/private-avatar.png",
      bannerImageUrl: "https://example.invalid/public-banner.png",
      claimState: "claimed_verified",
      publicationState: "published",
      publicSurfacingState: "public",
      creationSource: "self",
      updatedAt: 1,
      fieldVisibility: {
        aliases: "private",
        tags: "unlisted",
        genres: "unlisted",
        headline: "private",
        bio: "public",
        avatarImageUrl: "private",
        bannerImageUrl: "public",
        personRoleTags: "unlisted",
      },
      profileType: "person",
      person: {
        roleTags: ["Unlisted Role"],
      },
    } as unknown as Doc<"profiles">;

    const document = createProfileSearchDocument(profile);

    assert.equal(document.summary, "Public bio");
    assert.equal(document.imageUrl, "https://example.invalid/public-banner.png");
    assert.equal(document.searchText.includes("Private Alias"), false);
    assert.equal(document.searchText.includes("search-only-alias"), true);
    assert.equal(document.searchText.includes("Unlisted Tag"), false);
    assert.equal(document.searchText.includes("Unlisted Genre"), false);
    assert.equal(document.searchText.includes("Private headline"), false);
    assert.equal(document.searchText.includes("Unlisted Role"), false);
    assert.deepEqual(document.vocabularyKeys, []);
    assert.deepEqual(document.exactTokens, ["dj aurora", "search only alias"]);
  });

  it("builds world and event documents for universal search", () => {
    const world = {
      _id: "world123",
      slug: "neon-harbor",
      displayName: "Neon Harbor",
      sortName: "neon harbor",
      tags: ["Club world"],
      summary: "A VRChat venue.",
      visibilityStatus: "public",
      platformCompatibility: ["pc"],
      media: [],
      creatorAttributions: [
        {
          role: "world_author",
          displayName: "Afterglow Social",
          profileSlug: "afterglow-social",
          profileType: "community",
        },
      ],
      outboundLinks: [],
      publicationState: "published",
      creationSource: "self",
      updatedAt: 1,
    } as unknown as Doc<"worlds">;
    const event = {
      _id: "event123",
      slug: "afterglow-harbor-sessions",
      title: "Afterglow Harbor Sessions",
      sortTitle: "afterglow harbor sessions",
      startAt: Date.now() + 86_400_000,
      communityName: "Afterglow Social",
      summary: "A poster-forward fixture event.",
      notes: "private-manager-token",
      sourceType: "manual",
      sourceLabel: "Fixture event listing",
      eventStatus: "scheduled",
      publicationState: "published",
      updatedAt: 1,
    } as unknown as Doc<"events">;
    const community = {
      slug: "afterglow",
      displayName: "Afterglow Social",
      profileType: "community",
      publicationState: "published",
      publicSurfacingState: "public",
    } as unknown as Doc<"profiles">;

    const worldDocument = createWorldSearchDocument(world);
    const eventDocument = createEventSearchDocument(event, { community, world, roleLabels: ["House"] });

    assert.equal(worldDocument.entityType, "world");
    assert.ok(worldDocument.searchText.includes("Afterglow Social"));
    assert.equal(eventDocument.entityType, "event");
    assert.equal(eventDocument.publicState, "public");
    assert.equal(eventDocument.routePath, "/afterglow/events/afterglow-harbor-sessions");
    assert.ok(eventDocument.searchText.includes("Neon Harbor"));
    assert.equal(eventDocument.searchText.includes("private-manager-token"), false);
    assert.deepEqual(eventDocument.vocabularyKeys, [
      "event_participant_role:house",
      "event_tag:afterglow_social",
      "event_tag:upcoming",
    ]);

    const hiddenCommunityDocument = createEventSearchDocument(event, {
      community: {
        ...community,
        publicSurfacingState: "suppressed",
      } as Doc<"profiles">,
    });

    assert.equal(hiddenCommunityDocument.publicState, "public");
    assert.equal(
      hiddenCommunityDocument.routePath,
      "/afterglow/events/afterglow-harbor-sessions",
    );
  });

  it("omits hidden linked profile attribution names from world search documents", () => {
    const world = {
      _id: "world123",
      slug: "neon-harbor",
      displayName: "Neon Harbor",
      sortName: "neon harbor",
      tags: ["Club world"],
      summary: "A VRChat venue.",
      visibilityStatus: "public",
      platformCompatibility: ["pc"],
      media: [],
      creatorAttributions: [
        {
          role: "world_author",
          displayName: "Suppressed Creator",
          profileSlug: "suppressed-creator",
          profileType: "person",
        },
        {
          role: "builder",
          displayName: "Unlinked Builder",
        },
      ],
      outboundLinks: [],
      publicationState: "published",
      creationSource: "self",
      updatedAt: 1,
    } as unknown as Doc<"worlds">;

    const document = createWorldSearchDocument(world, {
      hiddenProfileKeys: new Set(["person:suppressed-creator"]),
    });

    assert.equal(document.searchText.includes("Suppressed Creator"), false);
    assert.equal(document.exactTokens.includes("suppressed creator"), false);
    assert.ok(document.searchText.includes("Unlinked Builder"));
  });

  it("returns a root route path even for a row indexed under the retired prefixes", () => {
    // `routePath` is persisted at index time, so every row written before profiles
    // moved to the site root still holds `/p/...`. Reading it back verbatim sent
    // searchers to a deleted route until that entity happened to be reindexed, so
    // the path is derived from the slug instead of stored.
    const stale = {
      entityType: "profile",
      profileType: "person",
      slug: "dj-aurora",
      routePath: "/p/dj-aurora",
      title: "DJ Aurora",
      searchText: "House",
      exactTokens: ["dj aurora"],
      vocabularyKeys: [],
      trustRank: 10,
      featuredRank: 0,
      publicState: "public",
      updatedAt: 1,
    } as unknown as Doc<"searchDocuments">;

    assert.equal(toPublicSearchResult(stale, "House").routePath, "/dj-aurora");
    assert.equal(
      toPublicSearchResult(
        { ...stale, entityType: "world", slug: "neon-harbor", routePath: "/w/neon-harbor" } as unknown as Doc<"searchDocuments">,
        "House",
      ).routePath,
      "/neon-harbor",
    );
  });
});
