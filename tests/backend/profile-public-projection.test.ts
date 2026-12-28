import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { PublicProfileSchema } from "../../packages/api-contracts/src/schemas";
import type { Doc, Id } from "../../convex/_generated/dataModel";
import {
  normalizeProfilePublicSectionOrder,
  toPublicProfileAppearance,
} from "../../convex/_profileAppearance";
import { getPublicProfileMediaKit } from "../../convex/_profileAssets";
import { isProfileFieldVisible } from "../../convex/_profileFieldVisibility";
import { toProfileLookupResult } from "../../convex/_profileLookup";
import { toPublicProfile } from "../../convex/_profilePublic";
import { toPublicProfileShareCard } from "../../convex/_profileShareCard";
import { createPublicProfileWorldCredits } from "../../convex/_profileWorldCredits";

function shareCardAppearance() {
  return {
    additionalLogos: [],
    logos: [],
    assets: [],
    galleryAssets: [],
    compactDisplay: "profile_image",
    avatarAppearance: {
      borderEnabled: true,
      borderColor: "#ffffff",
      borderWidthPx: 3,
      borderSoftnessPx: 0,
      radiusPercent: 18,
    },
  };
}

describe("public profile projection", () => {
  it("uses only discovery-visible profile fields in share cards", () => {
    const profile = {
      profileType: "person",
      slug: "dj-card",
      displayName: "DJ Card",
      sortName: "dj card",
      aliases: [],
      tags: [],
      headline: "Unlisted headline",
      bio: "Public bio",
      avatarImageUrl: "https://legacy.example.invalid/avatar.png",
      bannerImageUrl: "https://legacy.example.invalid/banner.png",
      outboundLinks: [],
      claimState: "claimed_unverified",
      publicationState: "published",
      publicSurfacingState: "public",
      creationSource: "self",
      publishedAt: 1,
      updatedAt: 1,
      fieldVisibility: {
        headline: "unlisted",
        avatarImageUrl: "private",
        bannerImageUrl: "unlisted",
      },
      person: { roleTags: [] },
    } as Doc<"profiles">;
    const mediaKit = {
      profileImage: { imageUrl: "/api/profile-image", mimeType: "image/png" },
      banner: { imageUrl: "/api/banner-image", mimeType: "image/png" },
      primaryLogo: { imageUrl: "/api/primary-logo", mimeType: "image/png" },
      ...shareCardAppearance(),
    } as unknown as Awaited<ReturnType<typeof getPublicProfileMediaKit>>;

    assert.deepEqual(toPublicProfileShareCard(profile, mediaKit), {
      profileType: "person",
      slug: "dj-card",
      displayName: "DJ Card",
      trustLabel: "claimed_unverified",
      summary: "Public bio",
      avatarImageUrl: "/api/primary-logo",
      avatarImageKind: "logo",
    });
  });

  it("prefers public managed profile media and headline in share cards", () => {
    const profile = {
      profileType: "community",
      slug: "night-shift",
      displayName: "Night Shift",
      sortName: "night shift",
      aliases: [],
      tags: [],
      headline: "Late-night VRChat events.",
      bio: "Longer profile biography.",
      outboundLinks: [],
      claimState: "claimed_verified",
      publicationState: "published",
      publicSurfacingState: "public",
      creationSource: "self",
      publishedAt: 1,
      updatedAt: 1,
      community: { categoryTags: [] },
    } as Doc<"profiles">;
    const mediaKit = {
      profileImage: { imageUrl: "/api/profile-image", mimeType: "image/png" },
      banner: { imageUrl: "/api/banner-image", mimeType: "image/png" },
      ...shareCardAppearance(),
    } as unknown as Awaited<ReturnType<typeof getPublicProfileMediaKit>>;

    assert.deepEqual(toPublicProfileShareCard(profile, mediaKit), {
      profileType: "community",
      slug: "night-shift",
      displayName: "Night Shift",
      trustLabel: "claimed_verified",
      summary: "Late-night VRChat events.",
      avatarImageUrl: "/api/profile-image",
      avatarImageKind: "profile",
      bannerImageUrl: "/api/banner-image",
    });
  });

  it("keeps a raster avatar fallback when the preferred managed asset is SVG", () => {
    const profile = {
      profileType: "person",
      slug: "legacy-avatar",
      displayName: "Legacy Avatar",
      sortName: "legacy avatar",
      aliases: [],
      tags: [],
      avatarImageUrl: "https://images.example.invalid/avatar.png",
      outboundLinks: [],
      claimState: "claimed_unverified",
      publicationState: "published",
      publicSurfacingState: "public",
      creationSource: "self",
      publishedAt: 1,
      updatedAt: 1,
      person: { roleTags: [] },
    } as Doc<"profiles">;
    const mediaKit = {
      profileImage: { imageUrl: "/api/profile-image.svg", mimeType: "image/svg+xml" },
      primaryLogo: { imageUrl: "/api/primary-logo", mimeType: "image/png" },
      additionalLogos: [],
      logos: [],
      assets: [],
      galleryAssets: [],
      compactDisplay: "profile_image",
    } as unknown as Awaited<ReturnType<typeof getPublicProfileMediaKit>>;

    assert.deepEqual(toPublicProfileShareCard(profile, mediaKit), {
      profileType: "person",
      slug: "legacy-avatar",
      displayName: "Legacy Avatar",
      trustLabel: "claimed_unverified",
      avatarImageUrl: "/api/primary-logo",
      avatarImageKind: "logo",
    });

    const logoPreferredMediaKit = {
      ...mediaKit,
      profileImage: { imageUrl: "/api/profile-image", mimeType: "image/webp" },
      primaryLogo: { imageUrl: "/api/primary-logo.svg", mimeType: "image/svg+xml" },
      compactDisplay: "logo",
    } as unknown as Awaited<ReturnType<typeof getPublicProfileMediaKit>>;

    assert.deepEqual(toPublicProfileShareCard(profile, logoPreferredMediaKit), {
      profileType: "person",
      slug: "legacy-avatar",
      displayName: "Legacy Avatar",
      trustLabel: "claimed_unverified",
      avatarImageUrl: "/api/profile-image",
      avatarImageKind: "profile",
    });
  });

  it("omits source attribution identifiers from public profile results", () => {
    const profile = {
      profileType: "person",
      slug: "dj-celine",
      displayName: "DJ Celine",
      sortName: "dj celine",
      aliases: [],
      searchAliases: ["dj_celine"],
      tags: ["House"],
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
          externalIds: {
            musicBrainzGenreId: "462f9321-6103-49c9-b6db-96219bce6f62",
            wikidataQid: "Q188994",
          },
        },
      ],
      outboundLinks: [
        {
          type: "kofi",
          label: "DJ Celine Ko-fi",
          url: "https://example.invalid/dj-celine-kofi",
          source: "owner_authored",
        },
        {
          type: "other",
          label: "Unsafe link",
          url: "http://example.invalid/unsafe",
          source: "reviewed",
        },
      ],
      claimState: "unclaimed",
      publicationState: "published",
      publicSurfacingState: "public",
      creationSource: "community",
      publishedAt: 1,
      updatedAt: 1,
      sourceAttribution: {
        submittedAt: 1,
        submitter: {
          tokenIdentifier: "issuer|subject",
          issuer: "issuer",
          subject: "subject",
          displayName: "Submitter",
        },
      },
      person: {
        roleTags: ["DJ"],
      },
    } as Doc<"profiles">;

    const publicProfile = toPublicProfile(profile);

    assert.equal("sourceAttribution" in publicProfile, false);
    assert.equal("creationSource" in publicProfile, false);
    assert.equal("searchAliases" in publicProfile, false);
    assert.equal(publicProfile.source?.label, "Community submitted");
    assert.equal(publicProfile.trustLabel, "community_submitted");
    assert.deepEqual(publicProfile.genres, [
      {
        slug: "drum-and-bass",
        displayName: "Drum and Bass",
        displayLabel: "DnB",
        featured: true,
      },
    ]);
    assert.equal(publicProfile.outboundLinks.length, 1);
    assert.equal(publicProfile.outboundLinks[0]?.url, "https://example.invalid/dj-celine-kofi");
  });

  it("satisfies the public contract the write tools read it back through", () => {
    const profile = {
      _id: "profile_abc" as Id<"profiles">,
      profileType: "person",
      slug: "dj-readback",
      displayName: "DJ Readback",
      sortName: "dj readback",
      aliases: [],
      tags: [],
      outboundLinks: [],
      claimState: "unclaimed",
      publicationState: "published",
      publicSurfacingState: "public",
      creationSource: "community",
      person: { roleTags: ["DJ"] },
      publishedAt: 1,
      updatedAt: 7,
    } as unknown as Doc<"profiles">;

    // Parsed through the contract, not spot-checked against it. `PublicProfile`
    // is passthrough, so a field the schema declares and the projection forgets
    // reads as `undefined` at every call site rather than failing to compile --
    // which is how `id` came to be compared against `write.profileId` on a
    // response that never carried it, turning every readback of a publicly
    // viewable profile write into a warning.
    const parsed = PublicProfileSchema.parse(toPublicProfile(profile));

    assert.equal(parsed.id, "profile_abc");
    assert.equal(parsed.updatedAt, 7);
  });

  it("projects DJ lookup rows with public links in operator priority order", () => {
    const profile = {
      profileType: "person",
      slug: "dj-celine",
      displayName: "DJ Celine",
      sortName: "dj celine",
      aliases: ["Celine"],
      tags: ["House"],
      genres: [
        {
          slug: "house",
          displayName: "House",
          source: "owner_selected",
          confidence: "high",
          explicit: true,
        },
      ],
      outboundLinks: [
        {
          type: "soundcloud",
          label: "SoundCloud",
          url: "https://soundcloud.com/dj-celine",
          source: "owner_authored",
        },
        {
          type: "twitch",
          label: "Twitch",
          presentation: "copy",
          url: "https://www.twitch.tv/dj_celine",
          source: "owner_authored",
        },
        {
          type: "vrchat_profile",
          label: "VRChat profile",
          url: "https://vrchat.com/home/user/usr_00000000-0000-4000-8000-000000000001",
          source: "reviewed",
        },
        {
          type: "discord",
          label: "Discord: djceline",
          url: "https://discord.com/users/100000000000000001",
          source: "owner_authored",
        },
      ],
      claimState: "unclaimed",
      publicationState: "published",
      publicSurfacingState: "public",
      creationSource: "community",
      publishedAt: 1,
      updatedAt: 1,
      person: {
        roleTags: ["DJ"],
      },
    } as Doc<"profiles">;

    const lookup = toProfileLookupResult(profile);

    assert.equal(lookup?.profilePath, "/dj-celine");
    assert.deepEqual(lookup?.roleTags, ["DJ"]);
    assert.deepEqual(lookup?.genres, [{ slug: "house", displayName: "House" }]);
    assert.deepEqual(
      lookup?.outboundLinks.map((link) => link.type),
      ["vrchat_profile", "discord", "soundcloud", "twitch"],
    );
    assert.equal(lookup?.outboundLinks.at(-1)?.presentation, "copy");
  });

  it("keeps unlisted fields out of lookup rows", () => {
    const profile = {
      profileType: "person",
      slug: "dj-celine",
      displayName: "DJ Celine",
      sortName: "dj celine",
      aliases: ["Unlisted Alias"],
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
      headline: "Unlisted headline",
      bio: "Unlisted bio",
      avatarImageUrl: "https://example.invalid/avatar.png",
      outboundLinks: [
        {
          type: "website",
          label: "Website",
          url: "https://example.invalid",
          source: "owner_authored",
        },
      ],
      claimState: "claimed_verified",
      publicationState: "published",
      publicSurfacingState: "public",
      creationSource: "self",
      publishedAt: 1,
      updatedAt: 1,
      fieldVisibility: {
        aliases: "unlisted",
        tags: "unlisted",
        genres: "unlisted",
        headline: "unlisted",
        bio: "unlisted",
        avatarImageUrl: "unlisted",
        outboundLinks: "unlisted",
        personRoleTags: "unlisted",
      },
      person: {
        roleTags: ["Unlisted Role"],
      },
    } as Doc<"profiles">;

    const lookup = toProfileLookupResult(profile);

    assert.equal(lookup?.displayName, "DJ Celine");
    assert.deepEqual(lookup?.aliases, []);
    assert.deepEqual(lookup?.tags, []);
    assert.deepEqual(lookup?.genres, []);
    assert.deepEqual(lookup?.roleTags, []);
    assert.equal(lookup?.headline, undefined);
    assert.equal(lookup?.bio, undefined);
    assert.equal(lookup?.avatarImageUrl, undefined);
    assert.deepEqual(lookup?.outboundLinks, []);
  });

  it("keeps unlisted fields on direct profiles and hides private fields", () => {
    const profile = {
      profileType: "person",
      slug: "dj-celine",
      displayName: "DJ Celine",
      sortName: "dj celine",
      aliases: ["Celine"],
      tags: ["House"],
      genres: [
        {
          slug: "private-genre",
          displayName: "Private Genre",
          source: "owner_selected",
          confidence: "high",
          explicit: true,
        },
      ],
      headline: "Private headline",
      bio: "Unlisted bio",
      avatarImageUrl: "https://example.invalid/private-avatar.png",
      bannerImageUrl: "https://example.invalid/banner.png",
      outboundLinks: [
        {
          type: "website",
          label: "Website",
          url: "https://example.invalid",
          source: "owner_authored",
        },
      ],
      claimState: "claimed_unverified",
      publicationState: "published",
      publicSurfacingState: "public",
      creationSource: "self",
      publishedAt: 1,
      updatedAt: 1,
      fieldVisibility: {
        aliases: "private",
        tags: "unlisted",
        genres: "private",
        headline: "private",
        bio: "unlisted",
        avatarImageUrl: "private",
        bannerImageUrl: "public",
        outboundLinks: "private",
        personRoleTags: "private",
      },
      person: {
        roleTags: ["DJ"],
      },
    } as Doc<"profiles">;

    const publicProfile = toPublicProfile(profile);

    assert.equal(isProfileFieldVisible(profile, "tags", "profile_page"), true);
    assert.equal(isProfileFieldVisible(profile, "tags", "discovery"), false);
    assert.deepEqual(publicProfile.aliases, []);
    assert.deepEqual(publicProfile.tags, ["House"]);
    assert.deepEqual(publicProfile.genres, []);
    assert.equal(publicProfile.headline, undefined);
    assert.equal(publicProfile.bio, "Unlisted bio");
    assert.equal(publicProfile.avatarImageUrl, undefined);
    assert.equal(publicProfile.bannerImageUrl, "https://example.invalid/banner.png");
    assert.deepEqual(publicProfile.outboundLinks, []);
    assert.deepEqual(publicProfile.person.roleTags, []);
  });

  it("normalizes public profile section ordering preferences", () => {
    assert.deepEqual(
      normalizeProfilePublicSectionOrder(["links", "about", "links", "worlds"]),
      ["links", "about", "worlds", "events", "media_kit", "details"],
    );
    assert.deepEqual(
      normalizeProfilePublicSectionOrder(["unknown", "events"]),
      ["events", "about", "links", "media_kit", "worlds", "details"],
    );
    assert.deepEqual(
      toPublicProfileAppearance({
        sectionOrder: ["media_kit", "links"],
      } as Pick<Doc<"profileAssetDisplayPreferences">, "sectionOrder" | "showMemberCount" | "showMemberHistory">),
      {
        sectionOrder: ["media_kit", "links", "about", "events", "worlds", "details"],
        showMemberCount: true,
        showMemberHistory: true,
      },
    );
    assert.deepEqual(toPublicProfileAppearance(null), {
      sectionOrder: ["about", "events", "links", "media_kit", "worlds", "details"],
      showMemberCount: true,
      showMemberHistory: true,
    });
    for (const showMemberCount of [false, true]) {
      for (const showMemberHistory of [false, true]) {
        const appearance = toPublicProfileAppearance({
          showMemberCount,
          showMemberHistory,
        });
        assert.equal(appearance.showMemberCount, showMemberCount);
        assert.equal(appearance.showMemberHistory, showMemberHistory);
      }
    }
  });
});

describe("public profile world credits", () => {
  it("derives reciprocal credits from indexed published-world attribution records", () => {
    const publishedWorld = {
      slug: "neon-harbor",
      displayName: "Neon Harbor",
      sortName: "neon harbor",
      tags: ["Club world"],
      summary: "A VRChat venue.",
      visibilityStatus: "public",
      platformCompatibility: ["pc"],
      media: [],
      creatorAttributions: [],
      outboundLinks: [],
      publicationState: "published",
      publicSurfacingState: "public",
      creationSource: "self",
      updatedAt: 1,
    } as Doc<"worlds">;
    const draftWorld = {
      ...publishedWorld,
      slug: "draft-world",
      displayName: "Draft World",
      publicationState: "draft_private",
      publicSurfacingState: "public",
    } as Doc<"worlds">;
    const worldAuthorCredit = {
      worldId: "world123",
      profileSlug: "afterglow-social",
      profileType: "community",
      role: "world_author",
      sourceLabel: "Reviewed attribution",
      updatedAt: 1,
    } as unknown as Doc<"worldProfileCredits">;
    const storefrontCredit = {
      ...worldAuthorCredit,
      role: "storefront_owner",
    } as unknown as Doc<"worldProfileCredits">;

    const credits = createPublicProfileWorldCredits(
      [
        { credit: worldAuthorCredit, world: draftWorld },
        { credit: worldAuthorCredit, world: { ...publishedWorld, heroImageUrl: "https://example.invalid/world.jpg" } },
        { credit: storefrontCredit, world: publishedWorld },
      ],
    );

    assert.equal(credits.length, 1);
    assert.equal(credits[0]?.slug, "neon-harbor");
    assert.deepEqual(credits[0]?.roles, ["world_author", "storefront_owner"]);
    assert.equal(credits[0]?.sourceLabel, "Reviewed attribution");
    assert.equal(credits[0]?.heroImageUrl, "https://example.invalid/world.jpg");
    assert.equal(createPublicProfileWorldCredits([{ credit: worldAuthorCredit, world: { ...publishedWorld, heroImageUrl: "javascript:alert(1)" } }])[0]?.heroImageUrl, undefined);
  });
});
