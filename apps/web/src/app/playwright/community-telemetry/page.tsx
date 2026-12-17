import { notFound } from "next/navigation";

import {
  CommunityTelemetryAccessNotice,
  CommunityTelemetryDashboard,
  type TelemetryDashboardData,
} from "../../account/communities/[slug]/telemetry/community-telemetry-dashboard";
import { PageContainer, PageShell } from "@/components/ui/page-shell";
import { CommunityPopulationHistory } from "../../_components/public-group-population-chart";
import { ProfilePublicPage } from "../../_components/profile-public-page";
import { playwrightGuestEventSlugs } from "@/convex/playwright-event-access";
import { getPlaywrightPublicEventFixture, getPlaywrightPublicProfileFixture } from "@/convex/playwright-fixtures";

export const dynamic = "force-dynamic";

const now = Date.parse("2026-07-21T20:00:00.000Z");
const population = Array.from({ length: 721 }, (_, index) => index)
  .filter((index) => index < 300 || index > 330)
  .map((index) => ({
    observedAt: now - (720 - index) * 2 * 60_000,
    totalPopulation: Math.max(0, Math.round(22 + Math.sin(index / 75) * 18 + (index > 450 ? 20 : 0))),
    activeInstanceCount: index > 450 ? 3 : 2,
    coverageState: index >= 420 && index <= 450 ? "estimated" as const : "observed" as const,
  }));
const fixture: TelemetryDashboardData = {
  community: { slug: "the-faceless", displayName: "The Faceless" },
  integration: {
    state: "active", groupVisibility: "private", joinPolicy: "request",
    vrchatGroupId: "grp_faceless", lastSuccessfulObservationAt: now, freshness: "current",
    publicMetrics: { currentPopulation: true, populationHistory: false, groupMemberCount: true, groupMemberGrowth: false, eventRecaps: false },
    collector: { accountAlias: "collector-east-1", vrchatUserId: "usr_service_account", state: "ready" },
  },
  summary: { currentPopulation: 54, activeInstanceCount: 3, peakConcurrency: 76, playerHours: 412.6, coverageRatio: 0.963, groupMemberCount: 1842, groupMemberGrowth: 67, worlds: [{ worldId: "wrld_faceless", samples: 3, population: 54 }] },
  population,
  instancePopulation: population.filter((point) => point.observedAt >= now - 5 * 60 * 60_000).map((point) => ({ sessionId: "session_1", observedAt: point.observedAt, population: Math.max(0, Math.round(point.totalPopulation * 0.7)), vrchatWorldId: "wrld_faceless", coverageState: point.coverageState })),
  memberCounts: Array.from({ length: 13 }, (_, index) => ({ observedAt: now - (12 - index) * 2 * 60 * 60_000, memberCount: 1775 + index * 6 })),
  rollups: [
    ...Array.from({ length: 168 }, (_, index) => ({ grain: "hour" as const, bucketStartAt: now - (167 - index) * 60 * 60_000, bucketEndAt: now - (166 - index) * 60 * 60_000, currentPopulation: 34 + (index % 11), activeInstanceCount: 2 + (index % 2), peakConcurrency: 52 + (index % 15), playerMinutes: 80, coverageRatio: 0.96, groupMemberCount: 1775 + Math.floor(index / 6), groupMemberGrowth: 1, worldDistribution: [{ vrchatWorldId: "wrld_faceless", samples: 2 }] })),
    ...Array.from({ length: 30 }, (_, index) => ({ grain: "day" as const, bucketStartAt: now - (29 - index) * 24 * 60 * 60_000, bucketEndAt: now - (28 - index) * 24 * 60 * 60_000, currentPopulation: 30 + (index % 9), activeInstanceCount: 2, peakConcurrency: 48 + (index % 12), playerMinutes: 1800, coverageRatio: 0.95, groupMemberCount: 1700 + index * 5, groupMemberGrowth: 5, worldDistribution: [{ vrchatWorldId: "wrld_faceless", samples: 2 }] })),
    { eventId: "event_1", grain: "event", bucketStartAt: now - 5 * 60 * 60_000, bucketEndAt: now - 60 * 60_000, currentPopulation: 54, activeInstanceCount: 3, peakConcurrency: 76, playerMinutes: 640, coverageRatio: 0.98, groupMemberCount: 1842, groupMemberGrowth: 8, worldDistribution: [{ vrchatWorldId: "wrld_faceless", samples: 3 }] },
  ],
  coverage: [
    { startedAt: now - 24 * 60 * 60_000, endedAt: now - 14 * 60 * 60_000, state: "observed" },
    { startedAt: now - 14 * 60 * 60_000, endedAt: now - 13 * 60 * 60_000, state: "degraded", reason: "Provider backoff" },
    { startedAt: now - 13 * 60 * 60_000, endedAt: now - 10 * 60 * 60_000, state: "observed" },
    { startedAt: now - 10 * 60 * 60_000, endedAt: now - 9 * 60 * 60_000, state: "estimated", reason: "Bounded interpolation" },
    { startedAt: now - 9 * 60 * 60_000, state: "observed" },
  ],
  sessions: [{ _id: "session_1", providerInstanceId: "12345~group(grp_faceless)", vrchatWorldId: "wrld_faceless", state: "open", openedAt: now - 5 * 60 * 60_000, lastObservedAt: now }],
  associations: [{ _id: "association_1", eventId: "event_1", sessionId: "session_1", state: "suggested", confidence: 0.75 }],
  events: [{ _id: "event_1", slug: "faceless-friday", title: "Faceless Friday", startAt: now - 5 * 60 * 60_000 }],
};

function clubExample() {
  const profile = getPlaywrightPublicProfileFixture("playwright-group-population-managed", "community");
  if (profile?.profileType !== "community" || !profile.telemetry) notFound();

  const now = profile.telemetry.groupMemberCount?.observedAt ?? 0;
  const previousEvent = {
    title: "Afterglow night", slug: "fixture-night", communitySlug: profile.slug,
    startAt: now - 86_400_000, endAt: now - 80_000_000,
    source: { sourceType: "manual" as const, label: "Afterglow" },
    worlds: [], participantCount: 0, slotCount: 0, nextSlots: [],
  };
  return { profile, telemetry: profile.telemetry, now, previousEvent };
}

function lineupExample(state: string, { profile, telemetry, now, previousEvent }: ReturnType<typeof clubExample>) {
  const first = getPlaywrightPublicEventFixture("playwright-afterglow-harbor-sessions-guest");
  const second = getPlaywrightPublicEventFixture(playwrightGuestEventSlugs.clubNight);
  if (!first || !second || first.startAt === undefined) notFound();
  return <ProfilePublicPage yearReferenceAt={now} mediaKitGalleryEnabled={false} profile={{
    ...profile,
    trustLabel: state === "club-claimed" ? "claimed_verified" : "unclaimed",
    hostedEvents: [],
    recentEvents: [
      { ...first, nextSlots: first.slots },
      { ...second, nextSlots: second.slots.slice(0, 3).map((slot, index) => index === 2 ? {
        ...slot, displayLabel: "Lyric b2b Aurora b2b PSIBO",
        performers: [
          { label: "Lyric" },
          { label: "Aurora", personSlug: "playwright-dj-aurora" },
          { label: "PSIBO", personSlug: "playwright-princess-starlight-interstellar-bassline" },
        ],
      } : slot) },
      { ...previousEvent, title: "Open Decks", slug: undefined, startAt: undefined, endAt: undefined,
        scheduleKind: "date_only", eventDate: "2024-09-20" },
    ],
    telemetry: {
      ...telemetry,
      publicationPolicy: "managed_categories",
      eventRecaps: [{
        event: { slug: first.slug, title: first.title }, startAt: first.startAt,
        currentPopulation: 45, peakConcurrency: 45, playerHours: 0, durationMinutes: 90, coverageRatio: 0,
      }, {
        event: { slug: second.slug, title: second.title }, startAt: second.startAt ?? now,
        currentPopulation: 0, peakConcurrency: 0, playerHours: 0, durationMinutes: 90, coverageRatio: 0,
      }],
    },
  }} />;
}

function clubBanner(state: string) {
  if (state === "club-owner") return "/test-media/profile-image.png";
  if (state === "club-group") return process.env.VRDEX_PLAYWRIGHT_CLUB_BANNER ?? "/test-media/event-poster.png";
}

function clubPreview(state: string) {
  const example = clubExample();
  if (state === "club-lineup" || state === "club-claimed") return lineupExample(state, example);
  const { profile, telemetry, now, previousEvent } = example;
  const current = state === "club-group" || state === "club-automatic";
  return <ProfilePublicPage yearReferenceAt={now} mediaKitGalleryEnabled={false} profile={{
    ...profile,
    trustLabel: state === "club-owner" ? "community_submitted" : "unclaimed",
    bannerImageUrl: clubBanner(state),
    hostedEvents: state === "club-sparse" ? [] : [{
      ...previousEvent, title: "Afterglow Harbor Sessions", slug: "upcoming",
      startAt: now + 86_400_000, endAt: now + 90_000_000,
    }],
    recentEvents: state === "club-sparse" ? [] : [
      previousEvent,
      { ...previousEvent, title: "Open Decks", slug: "open-decks", startAt: now - 2 * 86_400_000 },
      { ...previousEvent, title: "Late Night", slug: "no-coverage", startAt: now - 3 * 86_400_000 },
    ],
    telemetry: {
      ...telemetry,
      freshness: current ? "current" : "stale",
      publicationPolicy: state === "club-automatic" ? "automatic_aggregate" : "managed_categories",
      currentPopulation: { value: 48, activeInstanceCount: 2, observedAt: now },
      eventRecaps: [...(telemetry.eventRecaps ?? []).map(recap => ({ ...recap, currentPopulation: 12 })), {
        event: { slug: "no-coverage", title: "Late Night" }, startAt: now - 3 * 86_400_000,
        peakConcurrency: 0, playerHours: 1, durationMinutes: 2, coverageRatio: 1,
      }],
    },
    groupMembership: {
      latest: { value: 125, observedAt: now },
      points: [{ value: 120, observedAt: now - 2 * 86_400_000 }, { value: 125, observedAt: now }],
      recentGrowth: { value: 5, startAt: now - 2 * 86_400_000, endAt: now, days: 2 },
    },
  }} />;
}

function publicPreview(state: string) {
  const profile = getPlaywrightPublicProfileFixture(`playwright-group-population${state.slice("public".length)}`, "community");
  if (!profile) notFound();
  if (profile.profileType !== "community") notFound();
  return <PageShell><PageContainer>
    <CommunityPopulationHistory slug={profile.slug} initialActivity={{
      telemetry: profile.telemetry,
      groupMembership: profile.groupMembership,
      showCount: true,
      showHistory: true,
    }} now={profile.telemetry?.populationSeries?.endAt ?? 0} />
  </PageContainer></PageShell>;
}

export default async function CommunityTelemetryPreviewPage({
  searchParams,
}: {
  searchParams: Promise<{ state?: string }>;
}) {
  if (process.env.VRDEX_ENABLE_PLAYWRIGHT_FIXTURES !== "true") notFound();
  const { state } = await searchParams;
  if (state?.startsWith("club-")) return clubPreview(state);
  if (state?.startsWith("public")) return publicPreview(state);
  if (state === "forbidden" || state === "signed-out") {
    return (
      <PageShell>
        <PageContainer max="6xl">
          <CommunityTelemetryAccessNotice kind={state} />
        </PageContainer>
      </PageShell>
    );
  }
  const previewFixture = state === "disconnected"
    ? { ...fixture, integration: { ...fixture.integration, state: "disconnected" } }
    : state === "recap-only" || state === "integration-only"
    ? {
        ...fixture,
        readableCategories: ["event_recaps"],
        integration: state === "integration-only" ? fixture.integration : {
          state: fixture.integration.state,
          freshness: fixture.integration.freshness,
          lastSuccessfulObservationAt: now,
        },
        associations: [], sessions: [], population: [], instancePopulation: [],
        memberCounts: [], coverage: [], summary: {},
        rollups: fixture.rollups.filter(rollup => rollup.grain === "event").map(rollup => ({
          eventId: rollup.eventId, grain: rollup.grain, bucketStartAt: rollup.bucketStartAt,
          bucketEndAt: rollup.bucketEndAt, currentPopulation: rollup.currentPopulation,
          activeInstanceCount: rollup.activeInstanceCount, peakConcurrency: rollup.peakConcurrency,
          playerMinutes: rollup.playerMinutes, coverageRatio: rollup.coverageRatio,
          worldDistribution: rollup.worldDistribution,
        })),
      }
    : fixture;
  return <PageShell><PageContainer max="6xl"><CommunityTelemetryDashboard communitySlug="the-faceless" fixtureData={previewFixture} canManageIntegrations={state !== "event-manager" && state !== "recap-only"} canManageEvents={state !== "recap-only" && state !== "integration-only"} /></PageContainer></PageShell>;
}
