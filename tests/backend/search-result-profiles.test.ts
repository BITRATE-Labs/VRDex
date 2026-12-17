import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { borderedAvatar } from "./_profileRecords";

import type { Doc } from "../../convex/_generated/dataModel";
import type { QueryCtx } from "../../convex/_generated/server";
import {
  projectPublicSearchResult,
  publicSearchLookupAvatarUrl,
  publicSearchLookupUsesLogo,
} from "../../convex/_publicSearch";
import { toProfileLookupResult } from "../../convex/_profileLookup";
import { firstSafePublicImageUrl } from "../../convex/_publicFields";
import { createProfileSearchDocument, toPublicSearchResult } from "../../convex/_searchDocuments";
import { indexedPerson } from "./_searchDocumentFixture";

function verifiedDj() {
  return {
    slug: "basicbit",
    displayName: "BASICBIT",
    aliases: [],
    tags: [],
    genres: [],
    claimState: "claimed_verified",
    creationSource: "self",
    profileType: "person",
    person: { roleTags: ["VRDJ"] },
    outboundLinks: [],
  } as unknown as Doc<"profiles">;
}

describe("search document projection", () => {
  it("projects profile verification without exposing it as provenance copy", async () => {
    const profile = {
      _id: "profile123",
      slug: "basicbit",
      displayName: "BASICBIT",
      aliases: [],
      tags: [],
      genres: [],
      outboundLinks: [],
      claimState: "claimed_verified",
      creationSource: "self",
      publicationState: "published",
      publicSurfacingState: "public",
      profileType: "person",
      person: { roleTags: [] },
      updatedAt: 2,
    } as unknown as Doc<"profiles">;
    const document = indexedPerson(profile, { exactTokens: ["basicbit"], trustRank: 40 });
    const queryBuilder = {
      withIndex: () => queryBuilder,
      collect: async () => [],
      unique: async () => null,
    };
    const ctx = {
      db: {
        get: async () => profile,
        query: () => queryBuilder,
      },
    } as unknown as QueryCtx;

    const result = await projectPublicSearchResult(ctx, document, "BASICBIT");

    assert.equal(result?.trustLabel, "claimed_verified");
    assert.equal(result?.source, undefined);
  });

  it("preserves public genre and destination details while excluding private profile data", async () => {
    const profile = {
      _id: "profile123",
      slug: "public-dj",
      displayName: "Public DJ",
      aliases: ["Private alias"],
      tags: ["Unlisted tag"],
      genres: [{ slug: "techno", displayName: "Techno", displayLabel: "Hard techno", featured: true }],
      outboundLinks: [
        { type: "discord", label: "Discord", url: "https://discord.gg/public-club", source: "owner_authored" },
        { type: "twitch", label: "Live sets", labelMode: "custom", url: "https://www.twitch.tv/publicdj", handle: "publicdj", presentation: "copy", source: "reviewed" },
        { type: "website", label: "Unsafe", url: "javascript:alert(1)", source: "owner_authored" },
      ],
      bio: "Private bio",
      headline: "Unlisted headline",
      fieldVisibility: { aliases: "private", tags: "unlisted", bio: "private", headline: "unlisted" },
      claimState: "unclaimed",
      creationSource: "community",
      publicationState: "published",
      publicSurfacingState: "public",
      profileType: "person",
      person: { roleTags: ["DJ"] },
      updatedAt: 2,
    } as unknown as Doc<"profiles">;
    const document = {
      ...createProfileSearchDocument(profile),
      _id: "document123",
      _creationTime: 1,
    } as Doc<"searchDocuments">;
    const destinationReads: string[] = [];
    const ctx = {
      db: {
        get: async () => profile,
        query: (table: string) => {
          const builder = {
            withIndex: (_index: string, query: (q: unknown) => unknown) => {
              if (table === "profileLinkDestinations") {
                query({ eq: (_field: string, value: string) => { destinationReads.push(value); } });
              }
              return builder;
            },
            collect: async () => [],
            unique: async () => table === "profileLinkDestinations" ? {
              status: "resolved", entityId: "guild123", name: "Public club",
              kind: "discord_guild", artworkSourceUrl: "https://cdn.discordapp.com/icons/guild123/guild-art.png",
              observedAt: 42,
            } : null,
          };
          return builder;
        },
      },
    } as unknown as QueryCtx;

    const result = await projectPublicSearchResult(ctx, document, "Public DJ");
    const person = result?.person;
    assert.ok(person);
    assert.deepEqual(person.genres, [
      { slug: "techno", displayName: "Techno", displayLabel: "Hard techno", featured: true },
    ]);
    assert.deepEqual(person.outboundLinks, [{
      type: "discord", label: "Discord", url: "https://discord.gg/public-club", source: "owner_authored",
      destination: {
        targetKey: "discord_guild:public-club", kind: "discord_guild", status: "resolved",
        entityId: "guild123", name: "Public club", observedAt: 42,
        artworkUrl: "/api/profile-link-artwork/discord_guild%3Apublic-club?v=42&profile=profile123",
      },
    }, {
      type: "twitch", label: "Live sets", labelMode: "custom", url: "https://www.twitch.tv/publicdj",
      handle: "publicdj", presentation: "copy", source: "reviewed",
    }]);
    assert.deepEqual(person.aliases, []);
    assert.deepEqual(person.tags, []);
    assert.equal(person.bio, undefined);
    assert.equal(person.headline, undefined);
    assert.equal(result?.claimEligible, true);
    assert.deepEqual(destinationReads, ["discord_guild:public-club"]);

    for (const visibility of ["private", "unlisted"] as const) {
      profile.fieldVisibility = { ...profile.fieldVisibility, outboundLinks: visibility, genres: visibility };
      const filtered = await projectPublicSearchResult(ctx, document, "Public DJ");
      const filteredPerson = filtered?.person;
      assert.ok(filteredPerson);
      assert.deepEqual(filteredPerson.outboundLinks, []);
      assert.deepEqual(filteredPerson.genres, []);
    }
    assert.deepEqual(destinationReads, ["discord_guild:public-club"]);
    for (const publicSurfacingState of ["suppressed", "opted_out", "archived"] as const) {
      profile.publicSurfacingState = publicSurfacingState;
      assert.equal(await projectPublicSearchResult(ctx, document, "Public DJ"), null);
    }
  });

  it("uses the first safe public avatar candidate, including local media routes", () => {
    const profile = verifiedDj();
    const avatarImageUrl = firstSafePublicImageUrl(
      "javascript:alert(1)",
      "/api/profile-assets/basicbit",
      "https://example.invalid/fallback.png",
    );
    const result = toProfileLookupResult(profile, { avatarImageUrl });

    assert.equal(avatarImageUrl, "/api/profile-assets/basicbit");
    assert.equal(result?.avatarImageUrl, "/api/profile-assets/basicbit");
  });

  it("preserves avatar appearance through public search and lookup projections", () => {
    const avatarAppearance = borderedAvatar();
    const profile = verifiedDj();
    const document = {
      entityType: "profile",
      profileType: "person",
      slug: "basicbit",
      routePath: "/basicbit",
      title: "BASICBIT",
      searchText: "BASICBIT",
      exactTokens: ["basicbit"],
      vocabularyKeys: [],
      trustRank: 40,
      featuredRank: 40,
      publicState: "public",
      updatedAt: 1,
    } as unknown as Doc<"searchDocuments">;
    const mediaKit = {
      additionalLogos: [],
      assets: [],
      avatarAppearance,
      compactDisplay: "profile_image" as const,
      galleryAssets: [],
      logos: [],
    };

    assert.deepEqual(toPublicSearchResult(document, "", mediaKit).avatarAppearance, avatarAppearance);
    assert.deepEqual(
      toProfileLookupResult(profile, { avatarAppearance })?.avatarAppearance,
      avatarAppearance,
    );
    assert.equal(
      toProfileLookupResult(profile, { avatarImageKind: "profile" })?.avatarImageKind,
      "profile",
    );
  });

  it("keeps the configured compact-display image ahead of the profile-image fallback", () => {
    const compactLogoResult = {
      imageUrl: "/api/v0/profiles/basicbit/assets/compact-logo/file",
      logoImageUrl: "/api/v0/profiles/basicbit/assets/compact-logo/file",
      profileImageUrl: "/api/v0/profiles/basicbit/assets/profile-image/file",
    };

    assert.equal(
      publicSearchLookupAvatarUrl(compactLogoResult),
      "/api/v0/profiles/basicbit/assets/compact-logo/file",
    );
    assert.equal(publicSearchLookupUsesLogo(compactLogoResult), true);
    assert.equal(
      publicSearchLookupUsesLogo({
        ...compactLogoResult,
        imageUrl: compactLogoResult.profileImageUrl,
      }),
      false,
    );
  });
});
