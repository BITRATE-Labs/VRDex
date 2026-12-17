import type { PublicProfile } from "@/app/_components/profile-public-page";
import type { PublicSearchPerson } from "@/lib/public-search";
import type {
  PrivateSeedLookupResult,
  PublicProfileLookupResult,
  SeedLookupViewerAccess,
} from "@/app/_components/profile-lookup-page";
import type { PublicActiveWorld } from "@/app/_components/home-active-worlds";
import type { PublicDiscoveryData, PublicSearchResult } from "@/app/_components/discovery-public-page";
import type { PublicWorld } from "@/app/_components/world-public-page";
import {
  personSlug,
  basicBitSlug,
  communitySlug,
  worldSlug,
  eventSlug,
  eventTimezone,
  eventDoorsOpenAt,
  eventStartAt,
  eventEndAt,
  auroraAvatarAppearance,
  discoveryScheduleEvent,
} from "./playwright-fixture-catalog";
import { generatedFixtureProfiles } from "./playwright-generated-people";
import {
  auroraProfileImage,
  auroraPrimaryLogo,
  basicBitProfile,
  communityProfile,
  personProfile,
  sparseImportedProfile,
} from "./playwright-fixture-profiles";

export const worldProfile: PublicWorld = {
  heroImageUrl: "/api/e2e/fixture-assets/fixture-neon-harbor-world-image",
  slug: worldSlug,
  displayName: "Neon Harbor",
  tags: ["Club world", "Cyberpunk", "Dance floor"],
  summary: "Cyberpunk harbor club world with layered dance floors and quiet balcony corners.",
  description:
    "Neon Harbor mixes warm booth lighting, open-water skyline views, and a compact floor built for smaller music nights.",
  vrchatWorldId: "wrld_00000000-0000-4000-8000-000000000001",
  canonicalVrchatWorldUrl:
    "https://vrchat.com/home/world/wrld_00000000-0000-4000-8000-000000000001",
  sourceUrl: "https://vrchat.com/home/world/wrld_00000000-0000-4000-8000-000000000001",
  visibilityStatus: "public",
  platformCompatibility: ["pc", "android"],
  creatorAttributions: [
    {
      role: "world_author",
      displayName: "Afterglow Social",
      profileSlug: communitySlug,
      profileType: "community",
      sourceLabel: "Community credit",
    },
    {
      role: "media_credit",
      displayName: "DJ Aurora",
      profileSlug: personSlug,
      profileType: "person",
      sourceLabel: "Community credit",
    },
  ],
  media: [],
  outboundLinks: [
    {
      type: "gumroad",
      label: "Example prefab pack",
      url: "https://example.invalid/neon-harbor-prefab",
      source: "owner_authored",
    },
    {
      type: "commissions",
      label: "World commissions",
      url: "https://example.invalid/world-commissions",
      source: "reviewed",
    },
  ],
  source: {
    sourceType: "owner",
    label: "Neon Harbor creator notes",
    confirmedAt: Date.UTC(2025, 0, 1, 12, 0, 0),
  },
  eventContext: {
    upcoming: [
      {
        slug: eventSlug,
        communitySlug,
        title: "Afterglow Harbor Sessions",
        startAt: eventStartAt,
        doorsOpenAt: eventDoorsOpenAt,
        endAt: eventEndAt,
        timezone: eventTimezone,
        communityName: "Afterglow Social",
        summary: "Late-night harbor club session with house, trance, and warm social energy.",
        posterImageUrl: "https://example.invalid/events/afterglow-harbor-poster.png",
        bannerImageUrl: "https://example.invalid/events/afterglow-harbor-banner.png",
        thumbnailImageUrl: "https://example.invalid/events/afterglow-harbor-card.png",
        mediaLinks: [
          {
            type: "watch",
            label: "Afterglow watch link",
            url: "https://example.invalid/events/afterglow-watch",
            presentation: "open",
          },
        ],
        source: {
          sourceType: "manual",
          label: "Afterglow event listing",
          url: "https://example.invalid/events/afterglow-harbor-sessions",
        },
        worldAssociation: {
          sourceType: "manual",
          confirmationState: "confirmed",
          confirmedAt: Date.UTC(2026, 4, 1, 12, 0, 0),
        },
      },
    ],
    recent: [
      {
        title: "Neon Harbor Opening Night",
        startAt: Date.UTC(2026, 3, 18, 23, 0, 0),
        timezone: "UTC",
        communityName: "Afterglow Social",
        summary: "Opening night set with early arrivals, world tours, and a compact DJ lineup.",
        mediaLinks: [],
        source: {
          sourceType: "community",
          label: "Community-submitted event",
        },
        worldAssociation: {
          sourceType: "community",
          confirmationState: "confirmed",
          confirmedAt: Date.UTC(2026, 3, 1, 12, 0, 0),
        },
      },
    ],
  },
};

export const activeWorlds: PublicActiveWorld[] = [
  {
    slug: worldSlug,
    displayName: "Neon Harbor",
    tags: ["Club world", "Cyberpunk", "Dance floor"],
    summary: "Cyberpunk harbor club world with layered dance floors and quiet balcony corners.",
    upcomingEventCount: 2,
    activityLabel: "Hosting upcoming events",
    nextEvent: {
      slug: eventSlug,
      communitySlug,
      title: "Afterglow Harbor Sessions",
      startAt: eventStartAt,
      doorsOpenAt: eventDoorsOpenAt,
      timezone: eventTimezone,
      communityName: "Afterglow Social",
      source: {
        sourceType: "manual",
        label: "Afterglow event listing",
        url: "https://example.invalid/events/afterglow-harbor-sessions",
      },
    },
  },
];

export const discoveryResults: PublicSearchResult[] = [
  {
    entityType: "event",
    slug: eventSlug,
    routePath: `/${communitySlug}/events/${eventSlug}`,
    title: "Afterglow Harbor Sessions",
    subtitle: "Afterglow Social",
    summary: "Late-night harbor club session with house, trance, and warm social energy.",
    imageUrl: "https://example.invalid/events/afterglow-harbor-poster.png",
    startsAt: eventStartAt,
    source: {
      sourceType: "manual",
      label: "Afterglow event listing",
    },
    score: 280,
  },
  {
    entityType: "profile",
    profileType: "person",
    slug: personSlug,
    routePath: `/${personSlug}`,
    title: "DJ Aurora",
    subtitle: "Person profile",
    summary: "Melodic house sets for late-night VRChat floors.",
    imageUrl: auroraProfileImage.imageUrl,
    profileImageUrl: auroraProfileImage.imageUrl,
    logoImageUrl: auroraPrimaryLogo.imageUrl,
    avatarAppearance: auroraAvatarAppearance,
    trustLabel: "community_submitted",
    source: {
      sourceType: "community",
      label: "Community submitted",
    },
    score: 170,
  },
  {
    entityType: "profile",
    profileType: "person",
    slug: basicBitSlug,
    routePath: `/${basicBitSlug}`,
    title: "BASICBIT",
    subtitle: "Person profile",
    summary: "Software Dev | 3D Designer | VRDJ",
    imageUrl: "/seed/fixture-avatar-velvet-circuit.svg",
    avatarAppearance: basicBitProfile.mediaKit!.avatarAppearance,
    trustLabel: "claimed_verified",
    person: toProfileLookupFixture(basicBitProfile)!,
    source: {
      sourceType: "owner",
      label: "Owner-authored",
    },
    score: 168,
  },
  {
    entityType: "profile",
    profileType: "person",
    slug: generatedFixtureProfiles[0]!.slug,
    routePath: `/${generatedFixtureProfiles[0]!.slug}`,
    title: generatedFixtureProfiles[0]!.displayName,
    subtitle: "Person profile",
    summary: generatedFixtureProfiles[0]!.headline,
    trustLabel: generatedFixtureProfiles[0]!.trustLabel,
    person: toProfileLookupFixture(generatedFixtureProfiles[0]!)!,
    source: {
      sourceType: "community",
      label: "Community submitted",
    },
    claimEligible: true,
    score: 164,
  },
  {
    entityType: "profile",
    profileType: "community",
    slug: communitySlug,
    routePath: `/${communitySlug}`,
    title: "Afterglow Social",
    subtitle: "Community profile",
    summary: "A warm VRChat club night for music-first communities.",
    trustLabel: "community_submitted",
    source: {
      sourceType: "community",
      label: "Community submitted",
    },
    score: 160,
  },
  {
    entityType: "world",
    slug: worldSlug,
    routePath: `/${worldSlug}`,
    title: "Neon Harbor",
    subtitle: "World",
    summary: "Cyberpunk harbor club world with layered dance floors and quiet balcony corners.",
    source: {
      sourceType: "owner",
      label: "Neon Harbor creator notes",
    },
    score: 150,
  },
  {
    entityType: "profile",
    profileType: "person",
    slug: sparseImportedProfile.slug,
    routePath: `/${sparseImportedProfile.slug}`,
    title: sparseImportedProfile.displayName,
    subtitle: "Person profile",
    trustLabel: sparseImportedProfile.trustLabel,
    person: toProfileLookupFixture(sparseImportedProfile, "Imported profile seed")!,
    source: {
      sourceType: "import",
      label: "Imported profile seed",
    },
    claimEligible: true,
    score: 120,
  },
];

export const discoveryData: PublicDiscoveryData = {
  featured: [discoveryResults[0]!, discoveryResults[5]!],
  upcomingEvents: [discoveryResults[0]!],
  eventSchedule: [{ ...discoveryScheduleEvent, discoveryProfileIds: [communityProfile.id!, personProfile.id!] }],
  people: [discoveryResults[1]!, discoveryResults[2]!, discoveryResults[3]!],
  communities: [discoveryResults[4]!],
  worlds: [discoveryResults[5]!],
  terms: [
    { scope: "profile_tag", key: "melodic_house", label: "Melodic House", usageCount: 2 },
    { scope: "profile_genre", key: "drum_and_bass", label: "Drum and Bass", usageCount: 1 },
    { scope: "event_tag", key: "tonight", label: "Tonight", usageCount: 1 },
    { scope: "world_tag", key: "club_world", label: "Club world", usageCount: 1 },
    { scope: "community_subtype", key: "club", label: "Club", usageCount: 1 },
  ],
};

export type PlaywrightDiscoverySearchFixture =
  | { kind: "disabled" }
  | { kind: "fallthrough" }
  | { kind: "error" }
  | { kind: "handled"; results: PublicSearchResult[] };
export type PlaywrightProfileLookupFixture =
  | { kind: "disabled" }
  | { kind: "fallthrough" }
  | {
      kind: "handled";
      privateResults?: PrivateSeedLookupResult[];
      results: PublicProfileLookupResult[];
      viewerAccess?: SeedLookupViewerAccess;
    };

function lookupColors(profile: PublicProfile) {
  const accentColor = "accentColor" in profile && typeof profile.accentColor === "string" ? profile.accentColor : undefined;
  const secondaryColor = "secondaryColor" in profile && typeof profile.secondaryColor === "string" ? profile.secondaryColor : undefined;
  return {
    ...(accentColor === undefined ? {} : { accentColor }),
    ...(secondaryColor === undefined ? {} : { secondaryColor }),
  };
}

export function toProfileLookupFixture(
  profile: PublicProfile,
  sourceLabel?: string,
): (PublicSearchPerson & Pick<PublicProfileLookupResult, "accentColor" | "secondaryColor">) | null {
  if (profile.profileType !== "person") {
    return null;
  }

  return {
    slug: profile.slug,
    displayName: profile.displayName,
    profilePath: `/${profile.slug}`,
    aliases: profile.aliases,
    tags: profile.tags,
    genres: profile.genres.map((genre) => ({
      ...genre,
      displayLabel: genre.displayLabel ?? undefined,
    })),
    roleTags: profile.person.roleTags,
    trustLabel: profile.trustLabel,
    ...(sourceLabel === undefined ? {} : { sourceLabel }),
    ...(profile.headline == null ? {} : { headline: profile.headline }),
    ...(profile.bio == null ? {} : { bio: profile.bio }),
    ...(profile.avatarImageUrl == null ? {} : { avatarImageUrl: profile.avatarImageUrl }),
    ...("mediaKit" in profile && profile.mediaKit?.avatarAppearance
      ? { avatarAppearance: profile.mediaKit.avatarAppearance }
      : {}),
    ...lookupColors(profile),
    ...(profile.region == null ? {} : { region: profile.region }),
    ...(profile.timezone == null ? {} : { timezone: profile.timezone }),
    outboundLinks: profile.outboundLinks,
  };
}

export function lookupFixtureSourceLabel(profile: PublicProfile): string {
  if (profile.slug === sparseImportedProfile.slug) {
    return "Imported profile seed";
  }

  if (profile.source?.label) {
    return profile.source.label;
  }

  return profile.trustLabel === "claimed_verified" ? "Owner-authored" : "Community submitted";
}

export function profileGenreSearchTerms(profile: PublicProfile): string[] {
  return profile.genres.flatMap((genre) => [
    genre.displayName,
    genre.displayLabel,
    ...(genre.slug === "drum-and-bass" ? ["D&B", "dnb", "drum & bass"] : []),
  ]).filter((value): value is string => Boolean(value));
}
