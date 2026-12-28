import type { PublicProfile } from "@/app/_components/profile-public-page";
import { buildGroupPopulationSeries } from "../../../../convex/_groupPopulationSeries";
import { PublicCommunityTelemetrySchema } from "@vrdex/api-contracts";
import { communitySlug, eventPreview } from "./playwright-fixture-catalog";
import { communityProfile } from "./playwright-fixture-profiles";
import { profileScheduleEventFixtures } from "./playwright-fixture-events";

export function communityProfileFixture(slug: string, statisticsRange?: { startAt: number; endAt: number }): PublicProfile | null {
  if (slug === "playwright-community-current-events") {
    return { ...communityProfile, slug, hostedEvents: profileScheduleEventFixtures };
  }

  if (slug === communitySlug) {
    return communityProfile;
  }
  if (slug === "playwright-afterglow-social-group") {
    return {
      ...communityProfile,
      outboundLinks: [{
        type: "vrchat_profile",
        label: "VRChat group",
        labelMode: "automatic",
        url: "https://vrchat.com/home/group/grp_12345678-1234-1234-1234-123456789abc",
        source: "owner_authored",
      }],
    };
  }
  if ((slug === "playwright-afterglow-group-alias" || slug === "playwright-afterglow-group-ambiguous")) {
    const groupId = "grp_12345678-1234-1234-1234-123456789abc";
    const aliasLink = {
      type: "vrchat_profile",
      label: "Afterglow meetup",
      url: "https://vrc.group/TEST.1234",
      source: "owner_authored",
      destination: { kind: "vrchat_group", status: "resolved", targetKey: "vrchat_group:TEST.1234", entityId: groupId },
    } as const;
    return {
      ...communityProfile,
      outboundLinks: [
        ...communityProfile.outboundLinks,
        aliasLink,
        ...(slug === "playwright-afterglow-group-ambiguous" ? [{
          type: "vrchat_profile",
          label: "Afterglow partner group",
          url: "https://vrchat.com/home/group/grp_87654321-1234-1234-1234-123456789abc",
          source: "owner_authored",
        } as const] : []),
      ],
      verifiedConnections: [{
        assetType: "vrchat_group", assetExternalId: groupId, url: `https://vrchat.com/home/group/${groupId}`,
        displayName: "Afterglow Social", verifiedAt: Date.UTC(2026, 7, 26), linkRole: "primary",
      }],
    };
  }
  return communityLinkFixture(slug) ?? populationFixture(slug, statisticsRange);
}

function communityLinkFixture(slug: string): PublicProfile | null {
  if (slug === "playwright-website-destinations") {
    return {
      ...communityProfile,
      slug,
      displayName: "Afterglow Social",
      outboundLinks: [
        { type: "website", label: "Website", url: "https://temple.example.invalid/face", source: "owner_authored" },
        { type: "website", label: " Website ", url: "https://temple.example.invalid/donate?campaign=fixture#form", source: "owner_authored" },
        { type: "website", label: "Homepage", url: "https://temple.example.invalid/", source: "owner_authored" },
        { type: "website", label: "Notes", url: "https://example.invalid/notes?view=1", source: "owner_authored" },
        { type: "website", label: "Notes", url: "https://example.invalid/notes?view=2", source: "owner_authored" },
        { type: "website", label: "Archive", url: "https://archive.example.invalid/", source: "owner_authored" },
        { type: "website", label: "Archive", url: `https://archive.example.invalid/${"collection".repeat(20)}`, source: "owner_authored" },
      ],
    };
  }
  if (slug === "playwright-sparse-community" || slug === "playwright-sparse-community-custom") {
    const customLabel = slug.endsWith("-custom");
    return {
      profileType: "community",
      displayName: "Sparse Community",
      slug,
      trustLabel: "unclaimed",
      aliases: [],
      tags: [],
      genres: [],
      community: { categoryTags: [] },
      outboundLinks: [{
        type: "vrchat_profile",
        label: customLabel ? "Official meetup group" : "VRChat group",
        labelMode: customLabel ? "custom" : "automatic",
        url: "https://vrchat.com/home/group/grp_12345678-1234-1234-1234-123456789abc",
        source: "community_submitted",
      }],
      worldCredits: [],
      upcomingEvents: [],
      hostedEvents: [],
    };
  }
  return null;
}

function populationFixture(slug: string, statisticsRange?: { startAt: number; endAt: number }): PublicProfile | null {
  if (!/^playwright-group-population(?:-empty|-stale|-managed-disabled|-managed|-dense|-membership|-events|-multiple-events)?$/.test(slug)) return null;
  const now = Date.now();
  const stale = slug.endsWith("-stale");
  const count = slug.endsWith("-dense") ? 720 : 181;
  const base = Math.floor(now / 60_000) * 60_000 - ((count - 1) * 120_000 + (stale ? 3_600_000 : 60_000)) + 17_000;
  const privateFixture = {
    providerInstanceId: "PRIVATE_LOCATION_TASK7_SENTINEL~private(usr_private_task7)",
    vrchatWorldId: "wrld_private_task7",
    users: ["usr_private_task7"],
    observations: Array.from({ length: count }, (_, index) => ({
      observedAt: base + index * 120_000, totalPopulation: index === 0 ? 12 : index === count - 1 ? 0 : Math.round(25 + 20 * Math.sin(index / 30)), activeInstanceCount: index === count - 1 ? 0 : 2,
      coverageState: "observed" as const,
      providerInstanceId: "PRIVATE_LOCATION_TASK7_SENTINEL", userId: "usr_private_task7",
    })),
  };
  const bounds = statisticsRange ?? { startAt: now - 86_400_000, endAt: now };
  const populationSeries = buildGroupPopulationSeries({ ...bounds,
    observations: slug.endsWith("-empty") ? [] : privateFixture.observations,
    coverageWindows: [{ startedAt: base + 89 * 120_000 + 30_000, endedAt: base + 90 * 120_000 - 30_000, state: "degraded" }],
  });
  const managed = slug.endsWith("-managed-disabled") || slug.endsWith("-managed");
  return populationProfile(slug, now, PublicCommunityTelemetrySchema.parse({
    schemaVersion: 1, publicationPolicy: managed ? "managed_categories" : "automatic_aggregate",
    rollupVersion: "fixture-1", freshness: stale || slug.endsWith("-empty") ? "stale" : "current", definitions: {},
    ...(!slug.endsWith("-managed-disabled") ? { populationSeries } : {}),
    ...(!stale && !slug.endsWith("-empty") ? { currentPopulation: { value: 0, activeInstanceCount: 0, observedAt: base + (count - 1) * 120_000, coverage: "observed" } } : {}),
    groupMemberCount: { value: 100, observedAt: now },
    ...(slug.endsWith("-managed") ? {
      instanceHistory: [{ world: null, openedAt: base, lastObservedAt: now }],
      eventRecaps: [{ event: { slug: "fixture-night", title: "Afterglow night" }, startAt: base, endAt: now,
        durationMinutes: 360, activeInstanceCount: 2, peakConcurrency: 45, playerHours: 123, coverageRatio: 0.9, worldDistribution: [] }],
    } : {}),
  }));
}

function populationProfile(slug: string, now: number, telemetry: ReturnType<typeof PublicCommunityTelemetrySchema.parse>): PublicProfile {
  const memberObservation = { value: 125, observedAt: now };
  const withEvents = slug.endsWith("-events");
  return {
    ...communityProfile,
    profileType: "community",
    community: { categoryTags: [] },
    id: `fixture-${slug}`,
    slug,
    displayName: "Afterglow Social",
    hostedEvents: withEvents ? [
      eventPreview,
      ...(slug.endsWith("-multiple-events") ? [{
        ...eventPreview,
        slug: "playwright-date-only-event",
        title: "July Fourth Sessions",
        scheduleKind: "date_only" as const,
        eventDate: "2026-07-04",
        startAt: undefined,
        doorsOpenAt: undefined,
        endAt: undefined,
      }] : []),
    ] : [],
    ...(withEvents ? {
      outboundLinks: [
        {
          type: "vrchat_profile",
          label: "VRChat group",
          url: "https://vrchat.com/home/group/grp_12345678-1234-1234-1234-123456789abc",
          source: "owner_authored" as const,
        },
        ...communityProfile.outboundLinks,
        {
          type: "website",
          label: "Bluesky",
          url: "https://bsky.app/profile/afterglow.example.invalid",
          source: "owner_authored" as const,
        },
        {
          type: "twitch",
          label: "Twitch",
          url: "https://www.twitch.tv/afterglow",
          source: "owner_authored" as const,
        },
      ],
      appearance: { sectionOrder: ["worlds", "events", "media_kit", "links", "about", "details"] },
    } : { worldCredits: [] }),
    telemetry,
    ...(withEvents || slug.endsWith("-membership") ? {
      groupMembership: {
        latest: memberObservation,
        points: [{ value: 120, observedAt: now - 86_400_000 }, memberObservation],
      },
    } : {}),
  };
}
