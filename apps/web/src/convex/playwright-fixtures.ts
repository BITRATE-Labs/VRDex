import type { PublicProfile } from "@/app/_components/profile-public-page";
import type { PublicActiveWorld } from "@/app/_components/home-active-worlds";
import type { PublicDiscoveryData, PublicSearchResult } from "@/app/_components/discovery-public-page";
import type { PublicEvent } from "@/app/_components/event-public-page";
import type { PublicWorld } from "@/app/_components/world-public-page";
import type { PublicProfileMediaDetails } from "@vrdex/api-contracts";
import { playwrightGuestEventSlugs } from "@/convex/playwright-event-access";
import {
  personSlug,
  basicBitSlug,
  communitySlug,
  worldSlug,
  sparseWorldSlug,
  distinctWorldReferenceSlug,
  referenceOnlyWorldSlug,
  eventSlug,
  eventShortLinkCode,
  eventWatchSlug,
  eventStartAt,
  eventEndAt,
  eventPreview,
} from "./playwright-fixture-catalog";
import {
  auroraProfileImage,
  auroraPrimaryLogo,
  auroraAdditionalLogo,
  auroraUncreditedMedia,
  personProfile,
  sparseImportedProfile,
  personProfiles,
  toPublicFixturePersonProfile,
} from "./playwright-fixture-profiles";
import {
  watchEventStartAt,
  watchEventEndAt,
  publicEvent,
  profileScheduleEventFixtures,
  sparseDateEvent,
  artlessEventCardVariants,
  publicWatchEvent,
  seriesId,
  emptySeriesId,
  seriesNights,
  seriesNightFixture,
  ellisSets,
  recentClubEventFixture,
} from "./playwright-fixture-events";
import { communityProfileFixture } from "./playwright-fixture-community";
import {
  worldProfile,
  activeWorlds,
  discoveryResults,
  discoveryData,
  type PlaywrightDiscoverySearchFixture,
  type PlaywrightProfileLookupFixture,
  toProfileLookupFixture,
  lookupFixtureSourceLabel,
  profileGenreSearchTerms,
} from "./playwright-fixture-discovery";

export { isPlaywrightGuestEventFixture } from "@/convex/playwright-event-access";

function fixturesEnabled() {
  return process.env.NODE_ENV !== "production" && process.env.VRDEX_ENABLE_PLAYWRIGHT_FIXTURES === "true";
}

type PlaywrightPublicShortLinkFixture = {
  code: string;
  targetType: "profile" | "world" | "event";
  path: string;
};

export function getPlaywrightPublicProfileFixture(
  slug: string,
  profileType: "person" | "community",
  statisticsRange?: { startAt: number; endAt: number },
): PublicProfile | null {
  if (!fixturesEnabled()) {
    return null;
  }

  if (profileType === "person") return personProfileFixture(slug);
  return profileType === "community" ? communityProfileFixture(slug, statisticsRange) : null;
}

function personProfileFixture(slug: string): PublicProfile | null {
  if (slug === "playwright-ellis" || slug === "playwright-ellis-upcoming") {
    return {
      slug, displayName: "Ellis", profileType: "person", person: { roleTags: ["DJ"] },
      trustLabel: "claimed_verified", aliases: [], tags: [], genres: [], outboundLinks: [],
      worldCredits: [], hostedEvents: [],
      recentSets: ellisSets.map(set => ({ ...set, appearanceConfirmed: slug === "playwright-ellis" })),
      upcomingEvents: slug === "playwright-ellis" ? [] : [
        {
          ...eventPreview,
          source: { ...eventPreview.source, sourceType: "community" },
          appearanceConfirmed: false,
        },
        { ...sparseDateEvent, appearanceConfirmed: true },
      ],
    };
  }
  if (slug === "playwright-person-open-end-event") {
    return { ...toPublicFixturePersonProfile(personProfile), slug, upcomingEvents: profileScheduleEventFixtures.slice(2) };
  }
  if (slug === "playwright-person-current-events") {
    return { ...toPublicFixturePersonProfile(personProfile), slug, upcomingEvents: profileScheduleEventFixtures };
  }
  if (slug === "playwright-event-only-profile") {
    const event = getPlaywrightPublicEventFixture(playwrightGuestEventSlugs.sparseDate);
    return event && {
      ...toPublicFixturePersonProfile(sparseImportedProfile),
      slug,
      displayName: "Sparse Profile with Event",
      upcomingEvents: [event],
    };
  }
  if (slug === "playwright-event-card-variants") {
    return {
      ...toPublicFixturePersonProfile(sparseImportedProfile),
      slug,
      displayName: "Event Card Variants",
      upcomingEvents: artlessEventCardVariants,
    };
  }
  const profile = personProfiles.find((entry) => entry.slug === slug);

  return profile ? toPublicFixturePersonProfile(profile) : null;
}

export function getPlaywrightDiscoveryFixture(): PublicDiscoveryData | null {
  if (!fixturesEnabled()) {
    return null;
  }

  return discoveryData;
}

export function searchPlaywrightDiscoveryFixture(query: string): PlaywrightDiscoverySearchFixture {
  if (!fixturesEnabled()) {
    return { kind: "disabled" };
  }

  const normalized = query.trim().toLowerCase();

  if (normalized === "afterglow event schedule") {
    const now = Date.now();
    const hour = 60 * 60 * 1000;
    const ended: PublicSearchResult = {
      entityType: "event",
      slug: eventSlug,
      routePath: `/${communitySlug}/events/${eventSlug}`,
      title: eventPreview.title,
      subtitle: eventPreview.communityName,
      summary: eventPreview.summary,
      imageUrl: eventPreview.thumbnailImageUrl,
      startsAt: eventStartAt,
      endAt: eventEndAt,
      score: 260,
    };
    const event = (slug: string, title: string): PublicSearchResult => ({
      entityType: "event",
      slug,
      title,
      routePath: `/${communitySlug}/events/${slug}`,
      subtitle: eventPreview.communityName,
      score: 250,
    });
    return { kind: "handled", results: [
      { ...event("playwright-afterglow-summer-signal", "Afterglow Summer Signal"), summary: "A night of melodic house and trance in Neon Harbor.", startsAt: now + 24 * hour, endAt: now + 27 * hour, score: 280 },
      ended,
      { ...event(eventWatchSlug, "Afterglow Watch Room"), startsAt: watchEventStartAt, endAt: watchEventEndAt },
      { ...event("playwright-afterglow-live-session", "Afterglow Live Session"), startsAt: now - hour, endAt: now + hour },
      { ...event("playwright-afterglow-late-shift", "Afterglow Late Shift"), startsAt: now - 72 * hour },
      { ...event("playwright-date-only-event", "Afterglow Open Decks"), scheduleKind: "date_only", eventDate: "2026-07-04" },
      { ...event("playwright-afterglow-studio-session", "Afterglow Studio Session"), startsAt: now - hour, endAt: now - 2 * hour },
      ...discoveryResults.filter((result) => result.slug === communitySlug),
    ] };
  }

  if (normalized === "playwright-search-unavailable") {
    return { kind: "error" };
  }

  if (!normalized) {
    return { kind: "handled", results: [] };
  }

  const matches = discoveryResults.filter((result) =>
    [
      result.title,
      result.subtitle,
      result.summary,
      result.source?.label,
      result.person?.displayName,
      ...(result.person?.roleTags ?? []),
      ...(result.person?.tags ?? []),
      ...(result.person?.genres.map((genre) => `${genre.displayName} ${genre.displayLabel ?? ""}`) ?? []),
      ...(result.person?.outboundLinks.map((link) => link.label) ?? []),
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase()
      .includes(normalized),
  );

  if (matches.length > 0) {
    return {
      kind: "handled",
      results: matches.map((result) =>
        result.slug === personSlug
          ? { ...result, person: toProfileLookupFixture(personProfile)! }
          : result,
      ),
    };
  }

  if (process.env.VRDEX_ALLOW_PLAYWRIGHT_FIXTURE_SEARCH_FALLTHROUGH === "true") {
    return { kind: "fallthrough" };
  }

  return { kind: "handled", results: [] };
}

export function getPlaywrightProfileLookupFixture(query: string): PlaywrightProfileLookupFixture {
  if (!fixturesEnabled()) {
    return { kind: "disabled" };
  }

  const normalized = query.trim().toLowerCase();

  if (!normalized) {
    return { kind: "handled", results: [] };
  }

  if (normalized === "nwinn" || normalized === "dj northstar") {
    const sourceObservedAt = Date.UTC(2025, 10, 2);
    const lastCheckedAt = Date.UTC(2026, 6, 8);
    const reviewedAt = Date.UTC(2026, 6, 9);
    const sharedFieldMetadata = {
      confidence: "high",
      lastCheckedAt,
      reviewState: "accepted",
      reviewedAt,
      sourceLabel: "NWinn",
      sourceObservedAt,
      visibility: "private",
    } as const;

    return {
      kind: "handled",
      privateResults: [
        {
          id: "playwright-nwinn-dj-northstar",
          displayName: "DJ Northstar",
          proposedSlug: "dj-northstar",
          publicationState: "draft_private",
          reviewState: "accepted",
          reviewedAt,
          source: { name: "NWinn", observedAt: sourceObservedAt },
          fields: [
            {
              ...sharedFieldMetadata,
              fieldKey: "aliases",
              id: "playwright-nwinn-aliases",
              value: ["Northstar"],
            },
            {
              ...sharedFieldMetadata,
              fieldKey: "genres",
              id: "playwright-nwinn-genres",
              value: ["Drum and Bass", "UK Garage"],
            },
            {
              ...sharedFieldMetadata,
              fieldKey: "outboundLinks",
              id: "playwright-nwinn-links",
              value: [
                {
                  handle: "dj-northstar",
                  label: "Twitch",
                  presentation: "icon",
                  type: "twitch",
                  url: "https://www.twitch.tv/dj-northstar",
                },
                {
                  label: "VRChat profile",
                  presentation: "icon",
                  type: "vrchat_profile",
                  url: "https://vrchat.com/home/user/usr_11111111-1111-4111-8111-111111111111",
                },
              ],
            },
          ],
        },
      ],
      results: [],
      viewerAccess: { allowed: true, source: "super_admin" },
    };
  }

  const results = personProfiles.flatMap((profile) => {
    const searchableText = [
      profile.displayName,
      profile.slug,
      ...profile.aliases,
      ...(profile.searchAliases ?? []),
      ...profile.tags,
      ...profileGenreSearchTerms(profile),
      ...profile.person.roleTags,
      profile.headline,
      profile.bio,
      ...profile.outboundLinks.map((link) => `${link.label} ${link.handle ?? ""}`),
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    const result = toProfileLookupFixture(profile, lookupFixtureSourceLabel(profile));

    return result !== null && searchableText.includes(normalized) ? [result] : [];
  });

  if (results.some((profile) => profile.slug === basicBitSlug)) {
    return {
      kind: "handled",
      privateResults: [
        {
          id: "playwright-nwinn-basicbit",
          displayName: "BASICBIT",
          publicationState: "draft_private",
          reviewState: "unreviewed",
          source: { name: "NWinn" },
          fields: [
            {
              confidence: "medium",
              fieldKey: "outboundLinks",
              id: "playwright-nwinn-basicbit-links",
              reviewState: "unreviewed",
              sourceLabel: "NWinn",
              value: [
                {
                  label: "Twitch",
                  type: "twitch",
                  url: "https://www.twitch.tv/basic_bit/",
                },
              ],
              visibility: "private",
            },
          ],
        },
      ],
      results,
      viewerAccess: { allowed: true, source: "super_admin" },
    };
  }

  if (results.length > 0) {
    return { kind: "handled", results };
  }

  if (process.env.VRDEX_ALLOW_PLAYWRIGHT_FIXTURE_SEARCH_FALLTHROUGH === "true") {
    return { kind: "fallthrough" };
  }

  return { kind: "handled", results: [] };
}

export function getPlaywrightPublicWorldFixture(slug: string): PublicWorld | null {
  if (!fixturesEnabled()) {
    return null;
  }

  if (slug === worldSlug) {
    return worldProfile;
  }

  if (slug === sparseWorldSlug) {
    return {
      slug,
      displayName: "Lantern Cove",
      visibilityStatus: "public",
      tags: [],
      platformCompatibility: [],
      media: [],
      creatorAttributions: [],
      outboundLinks: [],
      eventContext: { upcoming: [], recent: [] },
    };
  }

  if (slug === distinctWorldReferenceSlug || slug === referenceOnlyWorldSlug) {
    return {
      ...worldProfile,
      slug,
      sourceUrl: "https://example.invalid/neon-harbor-notes",
      eventContext: { upcoming: worldProfile.eventContext.upcoming, recent: [] },
      ...(slug === referenceOnlyWorldSlug ? { canonicalVrchatWorldUrl: undefined, vrchatWorldId: undefined } : {}),
    };
  }

  return null;
}

export function getPlaywrightPublicEventSeriesFixture(id: string) {
  if (
    !fixturesEnabled() ||
    (id !== seriesId && id !== emptySeriesId)
  ) {
    return null;
  }

  return {
    id,
    title: eventPreview.title,
    summary: eventPreview.summary,
    communitySlug,
    communityName: eventPreview.communityName,
    nights: id === emptySeriesId ? [] : seriesNights,
  };
}

export function getPlaywrightPublicEventFixture(slug: string): PublicEvent | null {
  if (!fixturesEnabled()) {
    return null;
  }

  const recent = recentClubEventFixture(slug);
  if (recent) return recent;

  if (slug === "playwright-event-host-view") {
    const performer = { slug: personSlug, displayName: "DJ Aurora", trustLabel: "community_submitted" as const,
      outboundLinks: personProfile.outboundLinks };
    const now = Date.now();
    return { ...publicEvent, slug, title: "Afterglow Host Room",
      lineup: [
        { key: "host-first", position: 0, displayLabel: "DJ Aurora", performer, startAt: now - 30_000, endAt: now + 30_000 },
        { key: "host-repeat", position: 1, displayLabel: "DJ Aurora", performer, startAt: now + 30_000, endAt: now + 3_600_000 },
        { key: "host-guest", position: 2, displayLabel: "Guest set" },
      ], slots: [{ ...publicEvent.slots[0], playbackKey: "host-first", stream: { streamId: "dj-aurora", pcUrl: "rtspt://stream.vrcdn.live/live/dj-aurora", questUrl: "https://stream.vrcdn.live/live/dj-aurora.live.ts" } }],
    };
  }

  const seriesNight = seriesNightFixture(slug);
  if (seriesNight) return seriesNight;

  if (slug === "playwright-date-only-event") {
    return { ...publicEvent, slug, title: "July Fourth Sessions", scheduleKind: "date_only", eventDate: "2026-07-04",
      startAt: undefined, doorsOpenAt: undefined, endAt: undefined, slots: [], nextSlots: [], watchSurfaceEnabled: false };
  }

  if (slug === eventSlug) {
    return publicEvent;
  }

  if (slug === playwrightGuestEventSlugs.listed) {
    return { ...publicEvent, id: "event-" + slug, slug };
  }

  if (slug === eventWatchSlug) {
    return publicWatchEvent;
  }

  if (slug === playwrightGuestEventSlugs.watch || slug === playwrightGuestEventSlugs.watchWithoutPoster) {
    return {
      ...publicWatchEvent,
      id: "event-" + slug,
      slug,
      posterImageUrl: slug === playwrightGuestEventSlugs.watch ? publicWatchEvent.posterImageUrl : undefined,
    };
  }

  if (slug === playwrightGuestEventSlugs.sparseDate) {
    return sparseDateEvent;
  }

  return profileScheduleEventFixtures.find((event) => event.slug === slug)
    ?? artlessEventCardVariants.find((event) => event.slug === slug)
    ?? null;
}

export function getPlaywrightPublicShortLinkFixture(
  code: string,
): PlaywrightPublicShortLinkFixture | null {
  if (!fixturesEnabled()) {
    return null;
  }

  const normalized = code.trim().toLowerCase();

  if (normalized === eventShortLinkCode) {
    return {
      code: normalized,
      targetType: "event",
      path: `/${communitySlug}/events/${eventSlug}`,
    };
  }

  return null;
}

export function getPlaywrightActiveWorldFixtures(): PublicActiveWorld[] | null {
  if (!fixturesEnabled()) {
    return null;
  }

  return activeWorlds;
}

export const playwrightPublicProfilePaths = {
  personPath: `/${personSlug}`,
  communityPath: `/${communitySlug}`,
  worldPath: `/${worldSlug}`,
  eventPath: `/${communitySlug}/events/${eventSlug}`,
  eventWatchPath: `/${communitySlug}/events/${eventWatchSlug}`,
};


/** Synthetic preview provenance only; never returned for a hosted production page. */
export function getPlaywrightPublicMediaDetailsFixture(slug: string, assetId: string): PublicProfileMediaDetails | null {
  if (!fixturesEnabled() || slug !== personSlug) return null;
  const asset = [auroraProfileImage, auroraPrimaryLogo, auroraAdditionalLogo, auroraUncreditedMedia].find(asset => asset.assetId === assetId);
  if (!asset) return null;
  const uploader = { displayName: "Afterglow Social", profileSlug: communitySlug, profileUrl: `/${communitySlug}` };
  const publisher = { displayName: "DJ Aurora", profileSlug: personSlug, profileUrl: `/${personSlug}` };
  return {
    profileSlug: slug, asset,
    referenceUrl: "creditUrl" in asset && typeof asset.creditUrl === "string" ? asset.creditUrl : null,
    credit: "credit" in asset && typeof asset.credit === "string" ? asset.credit : null,
    uploadedBy: uploader,
    history: [
      { kind: "uploaded", at: Date.UTC(2026, 9, 1, 12, 30), actor: uploader },
      { kind: "approved", at: Date.UTC(2026, 9, 2, 14), actor: publisher },
      { kind: "published", at: Date.UTC(2026, 9, 2, 14, 15), actor: publisher },
    ],
  };
}
