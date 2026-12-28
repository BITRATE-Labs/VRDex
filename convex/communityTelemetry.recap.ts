import { integratePopulationPair } from "./_clubAnalyticsMath";
import { populationPairHasGap } from "./_collectionCoverage";
import { MAX_INTERPOLATION_GAP_MS, TELEMETRY_ROLLUP_VERSION, computePopulationMetrics } from "./_communityTelemetry";
import { resolveEventRecapWindow, validateRecapRange } from "./_eventRecapWindow";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, type MutationCtx, type QueryCtx } from "./_generated/server";
import { readCollectionSubject, readManagedIntegration } from "./_groupObservationPolicy";
import { rollupForIntegration } from "./communityTelemetry.policy";
import { v, type ObjectType } from "convex/values";

const EVENT_RECAP_PAGE_SIZE = 100;

export async function invalidateEventRecapJob(ctx: MutationCtx, eventId: Id<"events">) {
  const job = await ctx.db
    .query("communityTelemetryEventRecapJobs")
    .withIndex("by_eventId", (q) => q.eq("eventId", eventId))
    .first();
  if (job) await ctx.db.delete(job._id);
}

type RecapJob = Doc<"communityTelemetryEventRecapJobs">;
type Integration = Doc<"communityVrchatIntegrations">;
type RecapWindow = NonNullable<Awaited<ReturnType<typeof resolveEventRecapWindow>>>;

async function currentRecapTarget(ctx: MutationCtx, job: RecapJob) {
  const [event, integration, currentIntegration] = await Promise.all([
    ctx.db.get(job.eventId),
    ctx.db.get(job.integrationId),
    readManagedIntegration(ctx.db, job.communityProfileId),
  ]);
  if (
    !event ||
    event.communityProfileId !== job.communityProfileId ||
    event.startAt !== job.bucketStartAt ||
    !integration ||
    readCollectionSubject(integration).kind !== "managed" ||
    currentIntegration?._id !== job.integrationId
  ) {
    await ctx.db.delete(job._id);
    return null;
  }

  const window = await resolveEventRecapWindow(ctx.db, event, integration);
  if (window) validateRecapRange(window.startAt, window.endAt);
  if (!window || !matchesRecapWindow(job, event, window)) {
    await ctx.db.delete(job._id);
    return null;
  }
  return { integration, window };
}

function matchesRecapWindow(job: RecapJob, event: Doc<"events">, window: RecapWindow) {
  const currentEnd =
    event.recapEndAt !== undefined ? window.endAt === job.bucketEndAt : window.endAt >= job.bucketEndAt;
  return currentEnd && (job.windowSignature === undefined || window.signature === job.windowSignature);
}

async function advanceEventRecapJob(
  ctx: MutationCtx,
  job: Doc<"communityTelemetryEventRecapJobs">,
): Promise<Id<"communityTelemetryRollups"> | null> {
  const target = await currentRecapTarget(ctx, job);
  if (!target) return null;
  const { integration, window } = target;
  if (job.calculationVersion !== TELEMETRY_ROLLUP_VERSION || job.windowSignature === undefined) {
    await ctx.db.patch(job._id, {
      calculationVersion: TELEMETRY_ROLLUP_VERSION,
      windowSignature: window.signature,
      cursor: undefined,
      pendingAt: undefined,
      pendingTotal: 0,
      pendingHasValid: false,
      pendingSessions: [],
      previousAt: undefined,
      previousTotal: undefined,
      currentPopulation: undefined,
      peakConcurrency: 0,
      playerMinutes: 0,
      measuredMs: 0,
      activeInstanceCount: 0,
      worldDistribution: [],
      computedAt: Date.now(),
    });
    const restarted = await ctx.db.get(job._id);
    return restarted ? advanceEventRecapJob(ctx, restarted) : null;
  }
  const page = await ctx.db
    .query("instancePopulationObservations")
    .withIndex("by_integrationId_observedAt", (q) =>
      q
        .eq("integrationId", job.integrationId)
        .gte(
          "observedAt",
          Math.max(
            integration.telemetryEpochStartedAt ?? integration.createdAt,
            job.bucketStartAt - MAX_INTERPOLATION_GAP_MS,
          ),
        )
        .lte("observedAt", job.bucketEndAt + MAX_INTERPOLATION_GAP_MS),
    )
    .paginate({ cursor: job.cursor ?? null, numItems: EVENT_RECAP_PAGE_SIZE });
  const summary = await accumulateRecapPage(ctx, job, integration, window, page);
  if (!summary) return null;
  return storeRecap(ctx, job, integration, window, summary);
}

async function accumulateRecapPage(
  ctx: MutationCtx,
  job: RecapJob,
  integration: Integration,
  window: RecapWindow,
  page: { page: Doc<"instancePopulationObservations">[]; isDone: boolean; continueCursor: string },
) {
  const associatedSessions = new Set(window.sessionIds);
  const worldDistribution = new Map(job.worldDistribution.map((row) => [row.vrchatWorldId, row.samples]));
  let pendingAt = job.pendingAt;
  let pendingTotal = job.pendingTotal;
  let pendingHasValid = job.pendingHasValid;
  let pendingSessions = new Set(job.pendingSessions);
  let previousAt = job.previousAt;
  let previousTotal = job.previousTotal;
  let currentPopulation = job.currentPopulation;
  let peakConcurrency = job.peakConcurrency;
  let playerMinutes = job.playerMinutes;
  let measuredMs = job.measuredMs;
  let activeInstanceCount = job.activeInstanceCount;

  const finishTimestamp = async () => {
    if (pendingAt === undefined) return;
    if (pendingAt >= job.bucketStartAt && pendingAt < job.bucketEndAt)
      activeInstanceCount = Math.max(activeInstanceCount, pendingSessions.size);
    if (pendingHasValid) {
      if (pendingAt >= job.bucketStartAt && pendingAt < job.bucketEndAt) {
        peakConcurrency = Math.max(peakConcurrency, pendingTotal);
        currentPopulation = pendingTotal;
      }
      if (previousAt !== undefined && previousTotal !== undefined) {
        const interval = integratePopulationPair({
          from: { at: previousAt, value: previousTotal, eligible: true },
          to: { at: pendingAt, value: pendingTotal, eligible: true, breakBefore: false },
          startAt: job.bucketStartAt,
          endAt: job.bucketEndAt,
        });
        if (
          interval &&
          !(await populationPairHasGap(ctx, {
            integrationId: integration._id,
            epochStartedAt: integration.telemetryEpochStartedAt ?? integration.createdAt,
            startAt: previousAt,
            endAt: pendingAt,
          }))
        ) {
          playerMinutes += interval.area / 60_000;
          measuredMs += interval.duration;
        }
      }
      previousAt = pendingAt;
      previousTotal = pendingTotal;
    } else {
      previousAt = undefined;
      previousTotal = undefined;
    }
    pendingAt = undefined;
    pendingTotal = 0;
    pendingHasValid = false;
    pendingSessions = new Set<Id<"instanceSessions">>();
  };

  for (const point of page.page) {
    if (pendingAt !== undefined && point.observedAt !== pendingAt) await finishTimestamp();
    // Index order keeps the earliest retained row when a session repeats a timestamp.
    if (!associatedSessions.has(point.sessionId) || pendingSessions.has(point.sessionId)) continue;
    pendingAt = point.observedAt;
    pendingSessions.add(point.sessionId);
    if (point.coverageState === "observed" || point.coverageState === "estimated") {
      pendingTotal += point.population;
      pendingHasValid = true;
    }
    if (point.observedAt >= job.bucketStartAt && point.observedAt < job.bucketEndAt)
      worldDistribution.set(point.vrchatWorldId, (worldDistribution.get(point.vrchatWorldId) ?? 0) + 1);
  }

  if (!page.isDone) {
    await ctx.db.patch(job._id, {
      cursor: page.continueCursor,
      pendingAt,
      pendingTotal,
      pendingHasValid,
      pendingSessions: [...pendingSessions],
      previousAt,
      previousTotal,
      currentPopulation,
      peakConcurrency,
      playerMinutes,
      measuredMs,
      activeInstanceCount,
      worldDistribution: [...worldDistribution].map(([vrchatWorldId, samples]) => ({ vrchatWorldId, samples })),
    });
    await ctx.scheduler.runAfter(0, internal.communityTelemetry.continueEventRecapJob, { jobId: job._id });
    return null;
  }

  await finishTimestamp();
  return { currentPopulation, activeInstanceCount, peakConcurrency, playerMinutes, measuredMs, worldDistribution };
}

async function storeRecap(
  ctx: MutationCtx,
  job: RecapJob,
  integration: Integration,
  window: RecapWindow,
  summary: NonNullable<Awaited<ReturnType<typeof accumulateRecapPage>>>,
) {
  const { currentPopulation, activeInstanceCount, peakConcurrency, playerMinutes, measuredMs, worldDistribution } =
    summary;
  const existing = await rollupForIntegration(ctx, integration, {
    eventId: job.eventId,
    grain: "event",
    bucketStartAt: job.bucketStartAt,
  });
  if (!window.sessionIds.length) {
    if (existing?.communityProfileId === job.communityProfileId) await ctx.db.delete(existing._id);
    await ctx.db.delete(job._id);
    return null;
  }
  const memberWindow = () =>
    ctx.db
      .query("communityMemberCountObservations")
      .withIndex("by_integrationId_observedAt", (q) =>
        q.eq("integrationId", job.integrationId).gte("observedAt", job.bucketStartAt).lt("observedAt", job.bucketEndAt),
      );
  const [firstMember, lastMember] = await Promise.all([memberWindow().first(), memberWindow().order("desc").first()]);
  const values = {
    integrationId: job.integrationId,
    communityProfileId: job.communityProfileId,
    eventId: job.eventId,
    grain: "event" as const,
    bucketStartAt: job.bucketStartAt,
    bucketEndAt: job.bucketEndAt,
    rollupVersion: TELEMETRY_ROLLUP_VERSION,
    currentPopulation,
    activeInstanceCount,
    peakConcurrency,
    playerMinutes,
    coverageRatio: Math.min(1, measuredMs / (job.bucketEndAt - job.bucketStartAt)),
    groupMemberCount: lastMember?.memberCount,
    groupMemberGrowth:
      firstMember && lastMember && firstMember._id !== lastMember._id
        ? lastMember.memberCount - firstMember.memberCount
        : undefined,
    worldDistribution: [...worldDistribution]
      .map(([vrchatWorldId, samples]) => ({ vrchatWorldId, samples }))
      .sort((left, right) => right.samples - left.samples || left.vrchatWorldId.localeCompare(right.vrchatWorldId)),
    computedAt: job.computedAt,
  };
  const rollupId = existing ? existing._id : await ctx.db.insert("communityTelemetryRollups", values);
  if (existing) await ctx.db.patch(existing._id, values);
  await ctx.db.delete(job._id);
  if (job.refreshRequested || window.endAt > job.bucketEndAt) {
    await ctx.scheduler.runAfter(0, internal.communityTelemetry.recomputeRollup, {
      integrationId: job.integrationId,
      communityProfileId: job.communityProfileId,
      eventId: job.eventId,
      grain: "event",
      bucketStartAt: window.startAt,
      bucketEndAt: window.endAt,
    });
  }
  return rollupId;
}

export const advanceEventRecapPage = internalMutation({
  args: { jobId: v.id("communityTelemetryEventRecapJobs") },
  returns: v.union(v.null(), v.id("communityTelemetryRollups")),
  handler: async (ctx, args) => {
    let job = await ctx.db.get(args.jobId);
    if (job?.failure) {
      await ctx.db.patch(job._id, { failure: undefined, calculationVersion: undefined });
      job = await ctx.db.get(job._id);
    }
    return job ? advanceEventRecapJob(ctx, job) : null;
  },
});

export const continueEventRecapJob = internalMutation({
  args: { jobId: v.id("communityTelemetryEventRecapJobs"), retryAttempt: v.optional(v.number()) },
  returns: v.union(v.null(), v.id("communityTelemetryRollups")),
  handler: async (ctx, args): Promise<Id<"communityTelemetryRollups"> | null> => {
    try {
      return await ctx.runMutation(internal.communityTelemetry.advanceEventRecapPage, { jobId: args.jobId });
    } catch (error) {
      if (await ctx.db.get(args.jobId)) {
        await ctx.db.patch(args.jobId, {
          failure: error instanceof Error ? error.message.slice(0, 500) : "Recap continuation failed",
        });
        const attempt = args.retryAttempt ?? 0;
        if (attempt < 3)
          await ctx.scheduler.runAfter(60_000 * 2 ** attempt, internal.communityTelemetry.continueEventRecapJob, {
            jobId: args.jobId,
            retryAttempt: attempt + 1,
          });
      }
      return null;
    }
  },
});

const rollupArgs = {
  communityProfileId: v.optional(v.id("profiles")),
  integrationId: v.optional(v.id("communityVrchatIntegrations")),
  eventId: v.optional(v.id("events")),
  grain: v.union(v.literal("hour"), v.literal("day"), v.literal("event")),
  bucketStartAt: v.number(),
  bucketEndAt: v.number(),
  now: v.optional(v.number()),
};
type RollupArgs = ObjectType<typeof rollupArgs>;

async function rollupScope(ctx: MutationCtx, args: RollupArgs) {
  const integration = args.integrationId
    ? await ctx.db.get(args.integrationId)
    : args.communityProfileId
      ? await readManagedIntegration(ctx.db, args.communityProfileId)
      : null;
  if (!integration) throw new Error("Community telemetry is not connected.");
  const subject = readCollectionSubject(integration);
  const communityProfileId = subject.kind === "managed" ? subject.communityProfileId : undefined;
  if (args.communityProfileId && args.communityProfileId !== communityProfileId)
    throw new Error("Rollup collection scope does not match its community.");
  if ((args.eventId || args.grain === "event") && (!communityProfileId || !args.eventId))
    throw new Error("Event rollups require a managed event.");
  return { integration, communityProfileId };
}

async function currentRollupWindow(
  ctx: MutationCtx,
  args: RollupArgs,
  { integration, communityProfileId }: Awaited<ReturnType<typeof rollupScope>>,
) {
  // Event jobs can wait behind a newer event edit. Use the event's current
  // boundaries so an older queued job cannot restore a stale recap window.
  const event = args.eventId ? await ctx.db.get(args.eventId) : null;
  const currentEvent =
    event &&
    event.communityProfileId === communityProfileId &&
    event.startAt !== undefined &&
    event.scheduleKind !== "date_only"
      ? event
      : null;
  const window = currentEvent ? await resolveEventRecapWindow(ctx.db, currentEvent, integration) : null;
  if (window) validateRecapRange(window.startAt, window.endAt);
  const bucketStartAt = window?.startAt ?? args.bucketStartAt;
  const bucketEndAt = window?.endAt ?? args.bucketEndAt;
  if (bucketEndAt <= bucketStartAt) throw new Error("Rollup window is invalid.");
  return { currentEvent, window, bucketStartAt, bucketEndAt };
}

function canRefreshActiveRecap(
  active: RecapJob,
  window: RecapWindow | null,
  integration: Integration,
  currentEvent: Doc<"events"> | null,
) {
  return (
    !active.failure &&
    window?.sessionIds.length &&
    active.integrationId === integration._id &&
    active.bucketStartAt === window.startAt &&
    active.windowSignature === window.signature &&
    (currentEvent?.recapEndAt === undefined ? active.bucketEndAt <= window.endAt : active.bucketEndAt === window.endAt)
  );
}

async function queueEventRollup(
  ctx: MutationCtx,
  args: RollupArgs & { eventId: Id<"events"> },
  { integration, communityProfileId }: Awaited<ReturnType<typeof rollupScope>>,
  { currentEvent, window, bucketStartAt, bucketEndAt }: Awaited<ReturnType<typeof currentRollupWindow>>,
  existing: Awaited<ReturnType<typeof rollupForIntegration>>,
) {
  if (!communityProfileId) throw new Error("Event rollups require a managed event.");
  const active = await ctx.db
    .query("communityTelemetryEventRecapJobs")
    .withIndex("by_eventId", (q) => q.eq("eventId", args.eventId!))
    .first();
  if (active && canRefreshActiveRecap(active, window, integration, currentEvent)) {
    // Finish this bounded generation, then catch up even for late in-window samples.
    await ctx.db.patch(active._id, { refreshRequested: true });
    return null;
  }
  await invalidateEventRecapJob(ctx, args.eventId);
  if (!window?.sessionIds.length) {
    if (existing) await ctx.db.delete(existing._id);
    return null;
  }
  const jobId = await ctx.db.insert("communityTelemetryEventRecapJobs", {
    eventId: args.eventId,
    communityProfileId,
    integrationId: integration._id,
    bucketStartAt,
    bucketEndAt,
    windowSignature: window.signature,
    pendingTotal: 0,
    pendingHasValid: false,
    pendingSessions: [],
    peakConcurrency: 0,
    playerMinutes: 0,
    measuredMs: 0,
    activeInstanceCount: 0,
    worldDistribution: [],
    computedAt: args.now ?? Date.now(),
    calculationVersion: TELEMETRY_ROLLUP_VERSION,
  });
  return advanceEventRecapJob(ctx, (await ctx.db.get(jobId))!);
}

export const recomputeRollup = internalMutation({
  returns: v.union(v.null(), v.id("communityTelemetryRollups")),
  args: rollupArgs,
  handler: async (ctx, args) => {
    const scope = await rollupScope(ctx, args);
    const { integration, communityProfileId } = scope;
    const bounds = await currentRollupWindow(ctx, args, scope);
    const { currentEvent, bucketStartAt, bucketEndAt } = bounds;
    let existing = args.eventId
      ? await ctx.db
          .query("communityTelemetryRollups")
          .withIndex("by_eventId_rollupVersion", (q) => q.eq("eventId", args.eventId!))
          .first()
      : null;
    if (args.eventId && !currentEvent) {
      await invalidateEventRecapJob(ctx, args.eventId);
      if (existing && existing.communityProfileId === communityProfileId) await ctx.db.delete(existing._id);
      return null;
    }
    existing = await rollupForIntegration(ctx, integration, {
      eventId: args.eventId,
      grain: args.grain,
      bucketStartAt,
    });
    if (args.eventId) {
      return queueEventRollup(ctx, { ...args, eventId: args.eventId }, scope, bounds, existing);
    }
    if (args.grain === "event") throw new Error("Event rollups require an event.");
    const values = await populationRollupValues(ctx, integration, {
      grain: args.grain,
      bucketStartAt,
      bucketEndAt,
      now: args.now,
    });
    if (existing) {
      await ctx.db.patch(existing._id, values);
      return existing._id;
    }
    return ctx.db.insert("communityTelemetryRollups", values);
  },
});

export async function populationRollupValues(
  ctx: QueryCtx | MutationCtx,
  integration: Doc<"communityVrchatIntegrations">,
  args: { grain: "hour" | "day"; bucketStartAt: number; bucketEndAt: number; now?: number },
) {
  const epoch = integration.telemetryEpochStartedAt ?? integration.createdAt;
  const communityProfileId =
    readCollectionSubject(integration).kind === "managed" ? integration.communityProfileId : undefined;
  const { bucketStartAt, bucketEndAt } = args;
  const population = await ctx.db
    .query("communityPopulationObservations")
    .withIndex("by_integrationId_observedAt", (q) =>
      q
        .eq("integrationId", integration._id)
        .gte("observedAt", Math.max(epoch, bucketStartAt))
        .lt("observedAt", bucketEndAt),
    )
    .take(5001);
  const memberCounts = await ctx.db
    .query("communityMemberCountObservations")
    .withIndex("by_integrationId_observedAt", (q) =>
      q
        .eq("integrationId", integration._id)
        .gte("observedAt", Math.max(epoch, bucketStartAt))
        .lt("observedAt", bucketEndAt),
    )
    .take(5001);
  if (population.length > 5000 || memberCounts.length > 5000)
    throw new Error("STATISTICS_RANGE_LIMIT: rollup input exceeds the read limit.");
  const before = await ctx.db
    .query("communityPopulationObservations")
    .withIndex("by_integrationId_observedAt", (q) =>
      q
        .eq("integrationId", integration._id)
        .gte("observedAt", Math.max(epoch, bucketStartAt - MAX_INTERPOLATION_GAP_MS))
        .lt("observedAt", bucketStartAt),
    )
    .order("desc")
    .first();
  const after = await ctx.db
    .query("communityPopulationObservations")
    .withIndex("by_integrationId_observedAt", (q) =>
      q
        .eq("integrationId", integration._id)
        .gte("observedAt", bucketEndAt)
        .lte("observedAt", bucketEndAt + MAX_INTERPOLATION_GAP_MS),
    )
    .first();
  const observed = [...(before ? [before] : []), ...population, ...(after ? [after] : [])];
  const breaks = await populationBreaks(ctx, integration, observed, epoch);
  const points = observed.map((point) => ({
    breakBefore: breaks.has(point.observedAt),
    observedAt: point.observedAt,
    population: point.totalPopulation,
    coverageState: point.coverageState,
    instanceKey: "aggregate",
    worldId: "aggregate",
  }));
  const metrics = computePopulationMetrics(points, bucketStartAt, bucketEndAt);
  const worldDistribution = new Map<string, number>();
  for (const point of population) {
    for (const world of point.worldDistribution) {
      worldDistribution.set(
        world.vrchatWorldId,
        (worldDistribution.get(world.vrchatWorldId) ?? 0) + world.instanceCount,
      );
    }
  }
  const activeInstanceCount = Math.max(0, ...population.map((point) => point.activeInstanceCount));
  const sortedMembers = memberCounts.sort((left, right) => left.observedAt - right.observedAt);
  return {
    integrationId: integration._id,
    communityProfileId,
    grain: args.grain,
    bucketStartAt,
    bucketEndAt,
    rollupVersion: TELEMETRY_ROLLUP_VERSION,
    currentPopulation: metrics.currentPopulation,
    activeInstanceCount,
    peakConcurrency: metrics.peakConcurrency,
    playerMinutes: metrics.playerMinutes,
    coverageRatio: metrics.coverageRatio,
    ...(sortedMembers.length > 0 ? { groupMemberCount: sortedMembers[sortedMembers.length - 1]!.memberCount } : {}),
    ...(sortedMembers.length > 1
      ? { groupMemberGrowth: sortedMembers[sortedMembers.length - 1]!.memberCount - sortedMembers[0]!.memberCount }
      : {}),
    worldDistribution: [...worldDistribution.entries()]
      .map(([vrchatWorldId, samples]) => ({ vrchatWorldId, samples }))
      .sort((left, right) => right.samples - left.samples || left.vrchatWorldId.localeCompare(right.vrchatWorldId)),
    computedAt: args.now ?? Date.now(),
  };
}

async function populationBreaks(
  ctx: MutationCtx | QueryCtx,
  integration: Integration,
  observed: Doc<"communityPopulationObservations">[],
  epoch: number,
) {
  const breaks = new Set<number>();
  for (let n = 1; n < observed.length; n++) {
    const a = observed[n - 1]!,
      b = observed[n]!;
    if (
      b.observedAt > a.observedAt &&
      b.observedAt - a.observedAt <= MAX_INTERPOLATION_GAP_MS &&
      (await populationPairHasGap(ctx, {
        integrationId: integration._id,
        epochStartedAt: epoch,
        startAt: a.observedAt,
        endAt: b.observedAt,
      }))
    )
      breaks.add(b.observedAt);
  }
  return breaks;
}
