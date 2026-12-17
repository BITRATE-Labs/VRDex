import { ConvexError } from "convex/values";
import { PublicStatisticsRangeInputSchema } from "../packages/api-contracts/src/schemas";
import { buildGroupPopulationSeries } from "./_groupPopulationSeries";
import { readIntegrationRollups, readPublicGroupId, resolveGroupObservationPolicy } from "./_groupObservationPolicy";
import { MEMBERSHIP_POLL_GAP_MS } from "./_collectionCoverage";
import { readClubVisibility } from "./_clubAccess";
import type { Doc, Id } from "./_generated/dataModel";
import type { DatabaseReader } from "./_generated/server";
import { MAX_INTERPOLATION_GAP_MS, CURRENT_FRESHNESS_MS, TELEMETRY_ROLLUP_VERSION } from "./_communityTelemetry";

export const PUBLIC_TELEMETRY_DEFINITIONS = {
  currentPopulation: { unit: "people", grain: "latest_poll", gapPolicy: "omitted_when_stale" },
  populationHistory: { unit: "people", grain: "hour", gapPolicy: "gaps_are_not_zero" },
  groupMemberCount: { unit: "members", grain: "latest_observation", gapPolicy: "last_observation_is_timestamped" },
  groupMemberGrowth: {
    unit: "members",
    grain: "founding_or_retained_observation_range",
    gapPolicy: "known_founding_or_observed_start",
  },
  instanceHistory: { unit: "instances", grain: "session", gapPolicy: "first_and_last_observation" },
  eventRecaps: { unit: "mixed", grain: "confirmed_event", gapPolicy: "coverage_ratio_is_explicit" },
} as const;

type Integration = Doc<"communityVrchatIntegrations">;
async function membershipSources(
  db: DatabaseReader,
  groupId: string,
  integration: Integration | null,
  historyStartAt: number,
) {
  const groupQuery = () =>
    db
      .query("vrchatGroupMemberSnapshots")
      .withIndex("by_vrchatGroupId_observedAt", (q) =>
        q.eq("vrchatGroupId", groupId).gte("observedAt", historyStartAt),
      );
  const connected = integration?.vrchatGroupId === groupId ? integration : null;
  const epochStart = Math.max(
    historyStartAt,
    connected ? (connected.telemetryEpochStartedAt ?? connected.createdAt) : 0,
  );
  const [groupRecent, groupFirst, connectedRecent, connectedFirst, groupMetadata] = await Promise.all([
    groupQuery().order("desc").take(500),
    groupQuery().order("asc").first(),
    connected
      ? db
          .query("communityMemberCountObservations")
          .withIndex("by_integrationId_observedAt", (q) =>
            q.eq("integrationId", connected._id).gte("observedAt", epochStart),
          )
          .order("desc")
          .take(500)
      : Promise.resolve([]),
    connected
      ? db
          .query("communityMemberCountObservations")
          .withIndex("by_integrationId_observedAt", (q) =>
            q.eq("integrationId", connected._id).gte("observedAt", epochStart),
          )
          .order("asc")
          .first()
      : Promise.resolve(null),
    db
      .query("vrchatGroupMemberMetadata")
      .withIndex("by_vrchatGroupId", (q) => q.eq("vrchatGroupId", groupId))
      .unique(),
  ]);
  return { groupId, connected, epochStart, groupRecent, groupFirst, connectedRecent, connectedFirst, groupMetadata };
}
type Sources = Awaited<ReturnType<typeof membershipSources>>;
function needsHistoricalSample(recent: { observedAt: number }[], first: { observedAt: number } | null) {
  return recent.length === 500 && first?.observedAt !== recent[499]?.observedAt;
}
function observedRange(sources: Sources) {
  const { groupFirst, groupRecent, connectedRecent, connectedFirst } = sources;
  const firstAt = Math.min(groupFirst?.observedAt ?? Infinity, connectedFirst?.observedAt ?? Infinity);
  const lastAt = Math.max(groupRecent[0]?.observedAt ?? -Infinity, connectedRecent[0]?.observedAt ?? -Infinity);
  if (!Number.isFinite(firstAt) || !Number.isFinite(lastAt)) return null;
  const sampleGroup = needsHistoricalSample(groupRecent, groupFirst);
  const sampleConnected = needsHistoricalSample(connectedRecent, connectedFirst);
  return { firstAt, lastAt, sampleGroup, sampleConnected };
}
type ObservedRange = NonNullable<ReturnType<typeof observedRange>>;
async function historyWindows(db: DatabaseReader, sources: Sources, range: ObservedRange) {
  const { groupId, connected, epochStart } = sources;
  const { firstAt, lastAt, sampleGroup, sampleConnected } = range;
  // Eight windows per saturated source keep long views useful without a read per day.
  const historicalWindows = 8;
  const width = Math.max(1, Math.ceil((lastAt - firstAt + 1) / historicalWindows));
  const historical = await Promise.all(
    Array.from({ length: sampleGroup || sampleConnected ? historicalWindows : 0 }, async (_, i) => {
      const start = firstAt + i * width;
      const end = Math.min(lastAt + 1, start + width);
      if (start >= end) return { group: null, member: null };
      const [group, member] = await Promise.all([
        sampleGroup
          ? db
              .query("vrchatGroupMemberSnapshots")
              .withIndex("by_vrchatGroupId_observedAt", (q) =>
                q.eq("vrchatGroupId", groupId).gte("observedAt", start).lt("observedAt", end),
              )
              .first()
          : Promise.resolve(null),
        sampleConnected && connected && end > epochStart
          ? db
              .query("communityMemberCountObservations")
              .withIndex("by_integrationId_observedAt", (q) =>
                q
                  .eq("integrationId", connected._id)
                  .gte("observedAt", Math.max(start, epochStart))
                  .lt("observedAt", end),
              )
              .first()
          : Promise.resolve(null),
      ]);
      return { group, member };
    }),
  );
  return historical;
}
type History = Awaited<ReturnType<typeof historyWindows>>;
function observationsByTime(sources: Sources, historical: History) {
  const { groupId, groupFirst, groupRecent, connectedRecent, connectedFirst } = sources;
  const observations = new Map<number, number>();
  for (const row of [
    ...connectedRecent,
    ...(connectedFirst ? [connectedFirst] : []),
    ...historical.flatMap((sample) => (sample.member ? [sample.member] : [])),
  ]) {
    if (row.vrchatGroupId === groupId) observations.set(row.observedAt, row.memberCount);
  }
  for (const row of [
    ...groupRecent,
    ...(groupFirst ? [groupFirst] : []),
    ...historical.flatMap((sample) => (sample.group ? [sample.group] : [])),
  ]) {
    observations.set(row.observedAt, row.memberCount);
  }
  const allPoints = [...observations].sort(([a], [b]) => a - b).map(([observedAt, value]) => ({ observedAt, value }));
  return allPoints;
}
type Observations = ReturnType<typeof observationsByTime>;
function selectHistory(groupId: string, allPoints: Observations, historical: History) {
  const historicalTimes = new Set(
    historical.flatMap(({ group, member }) =>
      [group?.observedAt, member?.vrchatGroupId === groupId ? member.observedAt : undefined].filter(
        (at): at is number => at !== undefined,
      ),
    ),
  );
  historicalTimes.add(allPoints[0]!.observedAt);
  historicalTimes.add(allPoints[allPoints.length - 1]!.observedAt);
  const required = allPoints.filter((point) => historicalTimes.has(point.observedAt));
  const optional = allPoints.filter((point) => !historicalTimes.has(point.observedAt));
  const remaining = Math.max(0, 500 - required.length);
  const sampled =
    optional.length <= remaining
      ? optional
      : Array.from(
          { length: remaining },
          (_, i) => optional[Math.floor((i * (optional.length - 1)) / Math.max(1, remaining - 1))]!,
        );
  return [...required, ...sampled].sort((a, b) => a.observedAt - b.observedAt);
}
async function markSampling(
  db: DatabaseReader,
  sources: Sources,
  range: ObservedRange,
  allPoints: Observations,
  historical: History,
) {
  const { groupId, connected, epochStart, groupFirst, groupRecent, connectedFirst, connectedRecent } = sources;
  const { sampleGroup, sampleConnected } = range;
  let selected = selectHistory(groupId, allPoints, historical);
  const indexByTime = new Map(allPoints.map((point, index) => [point.observedAt, index]));
  type Probe = { index: number; source: "group" | "connected"; start: number; end: number };
  const probesFor = (points: typeof allPoints) => {
    const probes: Probe[] = [];
    for (let index = 1; index < points.length; index++) {
      const previous = points[index - 1]!;
      const point = points[index]!;
      if (
        Math.floor(point.observedAt / 86_400_000) - Math.floor(previous.observedAt / 86_400_000) <= 1 ||
        indexByTime.get(point.observedAt)! - indexByTime.get(previous.observedAt)! > 1
      )
        continue;
      if (sampleGroup) {
        const start = Math.max(previous.observedAt + 1, groupFirst!.observedAt + 1);
        const end = Math.min(point.observedAt, groupRecent[499]!.observedAt);
        if (start < end) probes.push({ index, source: "group", start, end });
      }
      if (sampleConnected) {
        const start = Math.max(previous.observedAt + 1, connectedFirst!.observedAt + 1, epochStart);
        const end = Math.min(point.observedAt, connectedRecent[499]!.observedAt);
        if (start < end) probes.push({ index, source: "connected", start, end });
      }
    }
    return probes;
  };
  let probes = probesFor(selected);
  if (probes.length > 32) {
    // ponytail: cap pathological mixed-source reads with a coarse 17-point view; daily rollups can replace this later.
    selected = Array.from({ length: 17 }, (_, i) => selected[Math.floor((i * (selected.length - 1)) / 16)]!);
    probes = probesFor(selected);
  }
  const sampledIndices = new Set(
    (
      await Promise.all(
        probes.map(async (probe) => {
          const row =
            probe.source === "group"
              ? await db
                  .query("vrchatGroupMemberSnapshots")
                  .withIndex("by_vrchatGroupId_observedAt", (q) =>
                    q.eq("vrchatGroupId", groupId).gte("observedAt", probe.start).lt("observedAt", probe.end),
                  )
                  .first()
              : await db
                  .query("communityMemberCountObservations")
                  .withIndex("by_integrationId_observedAt", (q) =>
                    q.eq("integrationId", connected!._id).gte("observedAt", probe.start).lt("observedAt", probe.end),
                  )
                  .first();
          return row && row.vrchatGroupId === groupId ? probe.index : null;
        }),
      )
    ).filter((index): index is number => index !== null),
  );
  const points = selected.map((point, index) => {
    const previous = selected[index - 1];
    if (!previous) return point;
    const omittedKnownPoint = indexByTime.get(point.observedAt)! - indexByTime.get(previous.observedAt)! > 1;
    return omittedKnownPoint || sampledIndices.has(index) ? { ...point, sampledBefore: true as const } : point;
  });
  return points;
}
type GroupPolicy = Awaited<ReturnType<typeof resolveGroupObservationPolicy>>;

async function canShowRecentGrowth(db: DatabaseReader, profileId: Id<"profiles">, policy: GroupPolicy) {
  if (policy.kind === "automatic_aggregate") return true;
  return policy.kind === "managed" &&
    policy.categories.membership_movement.audience === "public" &&
    (await readClubVisibility(db, profileId)).membership_movement.audience === "public";
}

function recentMemberGrowth(
  points: Array<{ observedAt: number; value: number }>,
  lastObservedAt: number | undefined,
  now: number,
) {
  const latest = points[points.length - 1]!;
  const dayMs = 86_400_000;
  // An unchanged membership count still advances the observation timestamp.
  const endAt = Math.max(latest.observedAt, lastObservedAt ?? 0);
  if (endAt > now || now - endAt > MEMBERSHIP_POLL_GAP_MS) return {};
  const start = points.find((point) => point.observedAt >= now - 30 * dayMs);
  if (!start) return {};
  const days = Math.floor((endAt - start.observedAt) / dayMs);
  if (days <= 0) return {};
  return { recentGrowth: { value: latest.value - start.value, startAt: start.observedAt, endAt, days } };
}

function groupCreationTime({ groupMetadata, groupRecent, groupFirst }: Sources) {
  return groupMetadata?.groupCreatedAt ??
    groupRecent.find((row) => row.groupCreatedAt !== undefined)?.groupCreatedAt ??
    groupFirst?.groupCreatedAt;
}

/** Group counts are shared; the profile's own Group size setting grants access. */
export async function getPublicGroupMembership(
  db: DatabaseReader,
  communityProfileId: Id<"profiles">,
  includeRecentGrowth = false,
  now = Date.now(),
) {
  const groupId = await readPublicGroupId(db, communityProfileId);
  if (!groupId) return null;
  const policy = await resolveGroupObservationPolicy(db, {
    vrchatGroupId: groupId,
    profileId: communityProfileId,
    now,
  });
  if (policy.kind === "hidden" || (policy.kind === "managed" && policy.categories.group_size.audience !== "public"))
    return null;
  if (
    policy.kind !== "automatic_aggregate" &&
    (await readClubVisibility(db, communityProfileId)).group_size.audience !== "public"
  )
    return null;
  const showGrowth = includeRecentGrowth && (await canShowRecentGrowth(db, communityProfileId, policy));
  const sources = await membershipSources(db, groupId, policy.integration, policy.historyStartAt);
  const range = observedRange(sources);
  if (!range) return null;
  const historical = await historyWindows(db, sources, range);
  const allPoints = observationsByTime(sources, historical);
  if (allPoints.length === 0) return null;
  const points = await markSampling(db, sources, range, allPoints, historical);
  const latest = allPoints[allPoints.length - 1]!;
  const groupCreatedAt = groupCreationTime(sources);
  return {
    ...(groupCreatedAt === undefined ? {} : { groupCreatedAt }),
    latest,
    ...(showGrowth ? recentMemberGrowth(allPoints, sources.groupMetadata?.lastObservedAt, now) : {}),
    points,
  };
}

type PopulationBucket = {
  bucketStartAt: number;
  bucketEndAt: number;
  currentPopulation?: number;
  activeInstanceCount: number;
  peakConcurrency: number;
  playerMinutes: number;
  coverageRatio: number;
};
function publicPopulationBucket(rollup: PopulationBucket) {
  return {
    startAt: rollup.bucketStartAt,
    endAt: rollup.bucketEndAt,
    durationMinutes: Math.max(0, (rollup.bucketEndAt - rollup.bucketStartAt) / 60_000),
    ...(rollup.currentPopulation === undefined ? {} : { currentPopulation: rollup.currentPopulation }),
    activeInstanceCount: rollup.activeInstanceCount,
    peakConcurrency: rollup.peakConcurrency,
    playerHours: rollup.playerMinutes / 60,
    coverageRatio: rollup.coverageRatio,
  };
}
function publicRollup(
  rollup: PopulationBucket & {
    groupMemberCount?: number;
    groupMemberGrowth?: number;
    worldDistribution: Array<{ vrchatWorldId: string; samples: number }>;
  },
  visibility: {
    groupMemberCount: boolean;
    groupMemberGrowth: boolean;
  },
) {
  return {
    ...publicPopulationBucket(rollup),
    ...(!visibility.groupMemberCount || rollup.groupMemberCount === undefined
      ? {}
      : { groupMemberCount: rollup.groupMemberCount }),
    ...(!visibility.groupMemberGrowth || rollup.groupMemberGrowth === undefined
      ? {}
      : { groupMemberGrowth: rollup.groupMemberGrowth }),
    worldDistribution: rollup.worldDistribution,
  };
}

export function publicStatisticsRange(now: number, input?: { startAt: number; endAt: number }) {
  if (!input) return { startAt: Math.max(0, now - 86_400_000), endAt: now };
  const result = PublicStatisticsRangeInputSchema.safeParse({
    statisticsStartAt: input.startAt,
    statisticsEndAt: input.endAt,
  });
  if (!result.success || input.endAt > now)
    throw new ConvexError({ code: "STATISTICS_RANGE_INVALID", message: "Invalid statistics range." });
  return input;
}

async function readPopulationSeries(
  db: DatabaseReader,
  integrationId: Id<"communityVrchatIntegrations">,
  historyStartAt: number,
  now: number,
  range: { startAt: number; endAt: number },
) {
  const floor = Math.max(historyStartAt, range.startAt - MAX_INTERPOLATION_GAP_MS);
  const ceiling = Math.min(now, range.endAt + MAX_INTERPOLATION_GAP_MS);
  // One bounded page also carries the adjacent samples needed for clipped integration.
  const observations = await db
    .query("communityPopulationObservations")
    .withIndex("by_integrationId_observedAt", (q) =>
      q.eq("integrationId", integrationId).gte("observedAt", floor).lte("observedAt", Math.max(floor, ceiling)),
    )
    .paginate({ cursor: null, numItems: 5000 });
  if (!observations.isDone)
    throw new ConvexError({
      code: "STATISTICS_RANGE_LIMIT",
      message: "Statistics range exceeds the 5000 observation read limit.",
    });
  const [priorWindow, windows] = await Promise.all([
    db
      .query("collectionCoverageWindows")
      .withIndex("by_integrationId_startedAt", (q) => q.eq("integrationId", integrationId).lt("startedAt", floor))
      .order("desc")
      .first(),
    db
      .query("collectionCoverageWindows")
      .withIndex("by_integrationId_startedAt", (q) =>
        q.eq("integrationId", integrationId).gte("startedAt", floor).lte("startedAt", Math.max(floor, ceiling)),
      )
      .take(5001),
  ]);
  if (windows.length > 5000)
    throw new ConvexError({
      code: "STATISTICS_RANGE_LIMIT",
      message: "Statistics range exceeds the 5000 coverage read limit.",
    });
  return buildGroupPopulationSeries({
    ...range,
    observations: observations.page,
    coverageWindows: [...(priorWindow ? [priorWindow] : []), ...windows],
  });
}

async function getAutomaticGroupTelemetry(
  db: DatabaseReader,
  profileId: Id<"profiles">,
  integration: Doc<"communityVrchatIntegrations">,
  historyStartAt: number,
  now: number,
  range: { startAt: number; endAt: number },
  summaryOnly: boolean,
) {
  historyStartAt = Math.max(historyStartAt, integration.telemetryEpochStartedAt ?? integration.createdAt);
  const populationSeries = summaryOnly
    ? undefined
    : await readPopulationSeries(db, integration._id, historyStartAt, now, range);
  const [latestPopulation, membership, hourlyRollups] = await Promise.all([
    db
      .query("communityPopulationObservations")
      .withIndex("by_integrationId_observedAt", (q) =>
        q.eq("integrationId", integration._id).gte("observedAt", historyStartAt).lte("observedAt", now),
      )
      .order("desc")
      .first(),
    summaryOnly ? null : getPublicGroupMembership(db, profileId),
    summaryOnly ? [] : readIntegrationRollups(db, integration, { grain: "hour", startAt: historyStartAt, endAt: now + 1, limit: 168 }),
  ]);
  const latest = membership?.latest;
  const first = membership?.points[0];
  return {
    schemaVersion: 1 as const,
    publicationPolicy: "automatic_aggregate" as const,
    populationSeries,
    rollupVersion: TELEMETRY_ROLLUP_VERSION,
    ...currentPopulation(latestPopulation, now, true),
    ...(latestPopulation ? { observedAt: latestPopulation.observedAt } : {}),
    definitions: {
      currentPopulation: PUBLIC_TELEMETRY_DEFINITIONS.currentPopulation,
      populationHistory: PUBLIC_TELEMETRY_DEFINITIONS.populationHistory,
      groupMemberCount: PUBLIC_TELEMETRY_DEFINITIONS.groupMemberCount,
      groupMemberGrowth: { unit: "members", grain: "retained_observation_range", gapPolicy: "observed_start" },
    },
    populationHistory: hourlyRollups.reverse().map(publicPopulationBucket),
    ...(latest ? { groupMemberCount: { value: latest.value, observedAt: latest.observedAt } } : {}),
    ...(latest && first
      ? {
          groupMemberGrowth: {
            value: latest.value - first.value,
            startAt: first.observedAt,
            endAt: latest.observedAt,
          },
        }
      : {}),
  };
}

type ManagedPolicy = Extract<Awaited<ReturnType<typeof resolveGroupObservationPolicy>>, { kind: "managed" }>;
async function managedMetrics(db: DatabaseReader, communityProfileId: Id<"profiles">, policy: ManagedPolicy) {
  const visibility = policy.categories;
  const profileVisibility = await readClubVisibility(db, communityProfileId);
  const allowed = (category: keyof typeof visibility) =>
    visibility[category].audience === "public" && profileVisibility[category].audience === "public";
  const publicMetrics = {
    currentPopulation: allowed("current_population"),
    populationHistory: allowed("population_history"),
    groupMemberCount: allowed("group_size"),
    groupMemberGrowth: allowed("membership_movement"),
    instanceHistory: allowed("instance_history"),
    eventRecaps: allowed("event_recaps"),
  };
  return publicMetrics;
}
type PublicMetrics = Awaited<ReturnType<typeof managedMetrics>>;
async function foundingTime(
  db: DatabaseReader,
  policy: ManagedPolicy,
  publicMetrics: PublicMetrics,
  latestMember: Doc<"communityMemberCountObservations"> | undefined,
) {
  const { integration } = policy;
  const groupMetadata =
    publicMetrics.groupMemberGrowth && publicMetrics.groupMemberCount && latestMember
      ? await db
          .query("vrchatGroupMemberMetadata")
          .withIndex("by_vrchatGroupId", (query) => query.eq("vrchatGroupId", integration.vrchatGroupId))
          .unique()
      : null;
  return groupMetadata?.groupCreatedAt !== undefined &&
    latestMember &&
    groupMetadata.groupCreatedAt >= policy.historyStartAt &&
    groupMetadata.groupCreatedAt <= latestMember.observedAt
    ? groupMetadata.groupCreatedAt
    : undefined;
}
async function membershipMetrics(
  db: DatabaseReader,
  policy: ManagedPolicy,
  publicMetrics: PublicMetrics,
  memberCounts: Doc<"communityMemberCountObservations">[],
) {
  const latestMember = memberCounts[0];
  const earliestMember = memberCounts[memberCounts.length - 1];
  const foundingAt = await foundingTime(db, policy, publicMetrics, latestMember);
  return {
    ...(publicMetrics.groupMemberCount && latestMember
      ? { groupMemberCount: { value: latestMember.memberCount, observedAt: latestMember.observedAt } }
      : {}),
    ...(publicMetrics.groupMemberGrowth && latestMember && earliestMember
      ? {
          groupMemberGrowth: {
            value: latestMember.memberCount - (foundingAt === undefined ? earliestMember.memberCount : 1),
            startAt: foundingAt ?? earliestMember.observedAt,
            endAt: latestMember.observedAt,
          },
        }
      : {}),
  };
}
async function visibleInstanceHistory(
  db: DatabaseReader,
  publicMetrics: PublicMetrics,
  integration: Integration,
  epochStartedAt: number,
) {
  const sessions = publicMetrics.instanceHistory
    ? await db
        .query("instanceSessions")
        .withIndex("by_integration_canonical_openedAt", (query) =>
          query
            .eq("integrationId", integration._id)
            .eq("mergedIntoSessionId", undefined)
            .gte("openedAt", epochStartedAt),
        )
        .order("desc")
        .take(20)
    : [];
  const instanceHistory = await Promise.all(
    sessions.map(async (session) => {
      const world = session.worldId ? await db.get(session.worldId) : null;
      return {
        world: world?.publicationState === "published" ? { slug: world.slug, displayName: world.displayName } : null,
        openedAt: session.openedAt,
        lastObservedAt: session.lastObservedAt,
        ...(session.closedAt === undefined ? {} : { closedAt: session.closedAt }),
      };
    }),
  );
  return instanceHistory;
}

function currentPopulation(
  latest: Doc<"communityPopulationObservations"> | null,
  now: number,
  visible: boolean,
) {
  const freshness = latest && now - latest.observedAt <= CURRENT_FRESHNESS_MS ? "current" as const : "stale" as const;
  if (!visible || freshness !== "current" || !latest) return { freshness };
  return {
    freshness,
    currentPopulation: {
      value: latest.totalPopulation,
      activeInstanceCount: latest.activeInstanceCount,
      observedAt: latest.observedAt,
      coverage: latest.coverageState,
    },
  };
}

async function managedTelemetry(
  db: DatabaseReader,
  communityProfileId: Id<"profiles">,
  policy: ManagedPolicy,
  now: number,
  bounds: ReturnType<typeof publicStatisticsRange>,
  summaryOnly: boolean,
) {
  const integration = policy.integration;
  const publicMetrics = await managedMetrics(db, communityProfileId, policy);
  if (!Object.values(publicMetrics).some(Boolean)) return null;
  const epochStartedAt = Math.max(policy.historyStartAt, integration.telemetryEpochStartedAt ?? integration.createdAt);

  const populationSeries = !summaryOnly && publicMetrics.populationHistory
    ? await readPopulationSeries(db, integration._id, epochStartedAt, now, bounds)
    : undefined;
  const [latestPopulation, memberCounts, hourlyRollups, eventRollups] = await Promise.all([
    db
      .query("communityPopulationObservations")
      .withIndex("by_integrationId_observedAt", (query) =>
        query.eq("integrationId", integration._id).gte("observedAt", epochStartedAt).lte("observedAt", now),
      )
      .order("desc")
      .first(),
    db
      .query("communityMemberCountObservations")
      .withIndex("by_integrationId_observedAt", (query) =>
        query.eq("integrationId", integration._id).gte("observedAt", epochStartedAt),
      )
      .order("desc")
      .take(500),
    summaryOnly ? [] : readIntegrationRollups(db, integration, { grain: "hour", startAt: epochStartedAt, limit: 168 }),
    publicMetrics.eventRecaps
      ? readIntegrationRollups(db, integration, { grain: "event", startAt: epochStartedAt, limit: 20 })
      : [],
  ]);
  const members = await membershipMetrics(db, policy, publicMetrics, memberCounts);
  const instanceHistory = summaryOnly ? [] : await visibleInstanceHistory(db, publicMetrics, integration, epochStartedAt);
  const eventRecaps = (
    await Promise.all(
      eventRollups.map(async (rollup) => {
        const event = rollup.eventId ? await db.get(rollup.eventId) : null;
        if (
          !event ||
          event.publicationState !== "published" ||
          !event.slug ||
          event.communityProfileId !== communityProfileId
        )
          return null;
        return {
          event: { slug: event.slug, title: event.title },
          ...publicRollup(rollup, publicMetrics),
        };
      }),
    )
  ).filter((recap) => recap !== null);
  return {
    schemaVersion: 1 as const,
    rollupVersion: TELEMETRY_ROLLUP_VERSION,
    ...currentPopulation(latestPopulation, now, publicMetrics.currentPopulation),
    observedAt: integration.lastSuccessfulObservationAt,
    definitions: PUBLIC_TELEMETRY_DEFINITIONS,
    ...(populationSeries ? { populationSeries } : {}),
    ...(publicMetrics.populationHistory
      ? { populationHistory: hourlyRollups.reverse().map((rollup) => publicRollup(rollup, publicMetrics)) }
      : {}),
    ...members,
    ...(publicMetrics.instanceHistory ? { instanceHistory } : {}),
    ...(publicMetrics.eventRecaps ? { eventRecaps } : {}),
  };
}
export async function getPublicCommunityTelemetry(
  db: DatabaseReader,
  communityProfileId: Id<"profiles">,
  now: number,
  range?: { startAt: number; endAt: number },
  summaryOnly = false,
) {
  const bounds = publicStatisticsRange(now, range);
  const groupId = await readPublicGroupId(db, communityProfileId);
  if (!groupId) return null;
  const policy = await resolveGroupObservationPolicy(db, {
    vrchatGroupId: groupId,
    profileId: communityProfileId,
    now,
  });
  if (policy.kind === "hidden" || policy.kind === "member_metadata") return null;
  if (policy.kind === "automatic_aggregate")
    return getAutomaticGroupTelemetry(db, communityProfileId, policy.integration, policy.historyStartAt, now, bounds, summaryOnly);
  return managedTelemetry(db, communityProfileId, policy, now, bounds, summaryOnly);
}
