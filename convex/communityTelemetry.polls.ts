import { transitionCoverage } from "./_collectionCoverage";
import {
  MAX_INTERPOLATION_GAP_MS,
  coverageStateValidator,
  redactProviderText,
  telemetrySourceValidator,
  vrchatGroupJoinPolicyValidator,
  vrchatGroupVisibilityValidator,
} from "./_communityTelemetry";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, type MutationCtx } from "./_generated/server";
import { admissionMatches } from "./_groupAdmission";
import { recordGroupMemberObservation } from "./_groupMemberSnapshots";
import { readCollectionSubject } from "./_groupObservationPolicy";
import { applyCollectorAccountState } from "./communityTelemetry.accounts";
import { stopAutomaticCollection } from "./communityTelemetry.assignments";
import { aggregateInstanceValidator, assertLease, audit, explicitWorkerCapable } from "./communityTelemetry.policy";
import { v, type ObjectType } from "convex/values";

const pollArgs = {
  integrationId: v.id("communityVrchatIntegrations"),
  collectorAccountId: v.id("collectorAccounts"),
  workerId: v.string(),
  fencingToken: v.number(),
  pollId: v.string(),
  observedAt: v.number(),
  collectorVersion: v.string(),
  source: telemetrySourceValidator,
  groupMemberCount: v.number(),
  groupVisibility: v.optional(vrchatGroupVisibilityValidator),
  joinPolicy: v.optional(vrchatGroupJoinPolicyValidator),
  groupCreatedAt: v.optional(v.number()),
  instances: v.array(aggregateInstanceValidator),
  nextPollAt: v.number(),
  now: v.optional(v.number()),
};
type Poll = ObjectType<typeof pollArgs>;
type Instance = Poll["instances"][number];
type Integration = Doc<"communityVrchatIntegrations">;
type Subject = ReturnType<typeof readCollectionSubject>;
type ObservedPoll = {
  integration: Integration;
  args: Poll;
  coverageWindowId: Awaited<ReturnType<typeof transitionCoverage>>;
};

async function authorizeAggregatePoll(ctx: MutationCtx, args: Poll, integration: Integration, now: number) {
  if (
    integration.statisticsAdmission &&
    readCollectionSubject(integration).kind === "automatic" &&
    (!admissionMatches(integration, integration.statisticsAdmission.authorizedAt, args.collectorAccountId) ||
      integration.statisticsAdmission.phase !== "active" ||
      args.groupVisibility !== "public" ||
      args.joinPolicy !== integration.statisticsAdmission.joinPolicy ||
      !(await explicitWorkerCapable(ctx, args.collectorAccountId, args.workerId, now)))
  )
    throw new Error("Explicit admission is stale or unavailable.");
  if (readCollectionSubject(integration).kind === "automatic" && !["active", "degraded"].includes(integration.state))
    throw new Error("Automatic collection is stale or unavailable.");
  if (integration.enabledFeatures && !integration.enabledFeatures.includes("analytics")) {
    throw new Error("Analytics collection is disabled.");
  }
  const observationPolicy = await ctx.db
    .query("vrchatGroupObservationPolicies")
    .withIndex("by_vrchatGroupId", (q) => q.eq("vrchatGroupId", integration.vrchatGroupId))
    .unique();
  if (observationPolicy?.decision.kind === "stopped") throw new Error("Group observation is stopped.");
}

function validInstanceCounts(item: Instance, args: Poll) {
  return !(
    !Number.isSafeInteger(item.population) ||
    item.population < 0 ||
    [item.userCount, item.queueSize].some((value) => value != null && (!Number.isSafeInteger(value) || value < 0)) ||
    (item.platforms != null &&
      (Object.keys(item.platforms).length > 16 ||
        Object.entries(item.platforms).some(
          ([key, value]) =>
            !/^(?!usr_)[A-Za-z][A-Za-z0-9_-]{0,63}$/i.test(key) || !Number.isSafeInteger(value) || value < 0,
        ))) ||
    (item.closedAt !== undefined &&
      (!Number.isSafeInteger(item.closedAt) || item.closedAt < 0 || item.closedAt > args.observedAt))
  );
}

function validInstanceLocation(item: Instance) {
  return !(
    item.providerInstanceId.length < 1 ||
    item.providerInstanceId.length > 500 ||
    /[\u0000-\u001f\u007f]/.test(item.providerInstanceId) ||
    item.providerLocation.length < 1 ||
    item.providerLocation.length > 500 ||
    !item.vrchatWorldId.startsWith("wrld_") ||
    item.vrchatWorldId.length > 100 ||
    /[\u0000-\u001f\u007f]/.test(item.vrchatWorldId) ||
    item.providerLocation !== `${item.vrchatWorldId}:${item.providerInstanceId}`
  );
}

function validInstanceScope(item: Instance, integration: Integration) {
  return !(
    /usr_[A-Za-z0-9-]+/i.test(item.providerInstanceId) ||
    /usr_[A-Za-z0-9-]+/i.test(item.providerLocation) ||
    /~(?:hidden|private)\((?!subject-redacted\))[^)]*\)/i.test(item.providerInstanceId) ||
    /~(?:hidden|private)\((?!subject-redacted\))[^)]*\)/i.test(item.providerLocation) ||
    [...item.providerLocation.matchAll(/group\((grp_[A-Za-z0-9-]+)\)/g)].some(
      (match) => match[1] !== integration.vrchatGroupId,
    )
  );
}

function validatePoll(args: Poll, integration: Integration, now: number) {
  if (
    !Number.isSafeInteger(args.observedAt) ||
    args.observedAt < now - 15 * 60_000 ||
    args.observedAt > now + 5 * 60_000 ||
    !Number.isSafeInteger(args.groupMemberCount) ||
    args.groupMemberCount < 0 ||
    (args.groupCreatedAt !== undefined &&
      (!Number.isSafeInteger(args.groupCreatedAt) ||
        args.groupCreatedAt < 0 ||
        args.groupCreatedAt > args.observedAt)) ||
    args.instances.length > 200
  ) {
    throw new Error("Aggregate poll counts are malformed.");
  }
  validateInstances(args, integration);
}

function validateInstances(args: Poll, integration: Integration) {
  const providerLocations = new Set<string>();
  for (const item of args.instances) {
    if (
      !validInstanceCounts(item, args) ||
      !validInstanceLocation(item) ||
      !validInstanceScope(item, integration) ||
      providerLocations.has(item.providerLocation)
    )
      throw new Error("Aggregate instance data is malformed.");
    providerLocations.add(item.providerLocation);
  }
}

async function recordCommunityPopulation(ctx: MutationCtx, { args, integration, coverageWindowId }: ObservedPoll) {
  const aggregateOnly = !!integration.statisticsAdmission && readCollectionSubject(integration).kind === "automatic";
  const detailedInstances = aggregateOnly ? [] : args.instances;
  const worlds = new Map<string, { population: number; instanceCount: number }>();
  for (const item of detailedInstances) {
    const current = worlds.get(item.vrchatWorldId) ?? { population: 0, instanceCount: 0 };
    current.population += Math.max(0, Math.floor(item.population));
    current.instanceCount += item.closedAt === undefined ? 1 : 0;
    worlds.set(item.vrchatWorldId, current);
  }
  await ctx.db.insert("communityPopulationObservations", {
    integrationId: integration._id,
    idempotencyKey: args.pollId,
    totalPopulation: args.instances.reduce((total, item) => total + Math.max(0, Math.floor(item.population)), 0),
    activeInstanceCount: args.instances.filter((item) => item.closedAt === undefined).length,
    worldDistribution: [...worlds.entries()].map(([vrchatWorldId, value]) => ({ vrchatWorldId, ...value })),
    observedAt: args.observedAt,
    source: args.source,
    collectorVersion: args.collectorVersion,
    coverageState: "observed",
    coverageWindowId,
    fencingToken: args.fencingToken,
  });
  return detailedInstances;
}

async function recordMemberCounts(ctx: MutationCtx, { args, integration, coverageWindowId }: ObservedPoll) {
  const memberPrevious = await ctx.db
    .query("communityMemberCountObservations")
    .withIndex("by_integrationId_observedAt", (q) => q.eq("integrationId", integration._id))
    .order("desc")
    .first();
  const subject = readCollectionSubject(integration);
  if (
    subject.kind === "managed" &&
    (!memberPrevious ||
      memberPrevious.memberCount !== args.groupMemberCount ||
      args.observedAt - memberPrevious.observedAt >= 6 * 60 * 60_000)
  ) {
    await ctx.db.insert("communityMemberCountObservations", {
      integrationId: integration._id,
      communityProfileId: subject.communityProfileId,
      idempotencyKey: `${args.pollId}:members`,
      vrchatGroupId: integration.vrchatGroupId,
      memberCount: Math.max(0, Math.floor(args.groupMemberCount)),
      observedAt: args.observedAt,
      source: args.source,
      collectorVersion: args.collectorVersion,
      coverageState: "observed",
      coverageWindowId,
      fencingToken: args.fencingToken,
    });
  }
  await recordGroupMemberObservation(ctx.db, {
    vrchatGroupId: integration.vrchatGroupId,
    memberCount: args.groupMemberCount,
    observedAt: args.observedAt,
    ...(args.groupCreatedAt === undefined ? {} : { groupCreatedAt: args.groupCreatedAt }),
  });
  return subject;
}

async function findInstanceSession(ctx: MutationCtx, integration: Integration, item: Instance, epochStartedAt: number) {
  let session = await ctx.db
    .query("instanceSessions")
    .withIndex("by_integration_location_canonical_state_openedAt", (q) =>
      q
        .eq("integrationId", integration._id)
        .eq("providerLocation", item.providerLocation)
        .eq("mergedIntoSessionId", undefined)
        .eq("state", "open")
        .gte("openedAt", epochStartedAt),
    )
    .first();
  if (!session && item.closedAt !== undefined) {
    session = await ctx.db
      .query("instanceSessions")
      .withIndex("by_integration_location_canonical_state_openedAt", (q) =>
        q
          .eq("integrationId", integration._id)
          .eq("providerLocation", item.providerLocation)
          .eq("mergedIntoSessionId", undefined)
          .eq("state", "closed")
          .gte("openedAt", epochStartedAt),
      )
      .order("desc")
      .first();
  }
  return session;
}

async function observeInstanceSession(
  ctx: MutationCtx,
  { args, integration }: ObservedPoll,
  item: Instance,
  subject: Subject,
  epochStartedAt: number,
) {
  let session = await findInstanceSession(ctx, integration, item, epochStartedAt);
  const world = await ctx.db
    .query("worlds")
    .withIndex("by_vrchatWorldId", (q) => q.eq("vrchatWorldId", item.vrchatWorldId))
    .first();
  if (!session) {
    const sessionId = await ctx.db.insert("instanceSessions", {
      integrationId: integration._id,
      ...(subject.kind === "managed" ? { communityProfileId: subject.communityProfileId } : {}),
      providerInstanceId: item.providerInstanceId,
      providerLocation: item.providerLocation.slice(0, 500),
      vrchatWorldId: item.vrchatWorldId.slice(0, 100),
      ...(world ? { worldId: world._id } : {}),
      source: args.source,
      state: item.closedAt === undefined ? "open" : "closed",
      openedAt: args.observedAt,
      ...(item.closedAt === undefined ? {} : { closedAt: args.observedAt }),
      lastObservedAt: args.observedAt,
      consecutiveMisses: 0,
      updatedAt: args.observedAt,
    });
    session = await ctx.db.get(sessionId);
  } else {
    await ctx.db.patch(session._id, {
      ...(item.closedAt === undefined
        ? {}
        : {
            state: "closed" as const,
            closedAt: Math.min(session.closedAt ?? Infinity, Math.max(session.openedAt, item.closedAt)),
          }),
      providerLocation: item.providerLocation.slice(0, 500),
      ...(!session.worldId && world ? { worldId: world._id } : {}),
      lastObservedAt: args.observedAt,
      consecutiveMisses: 0,
      updatedAt: args.observedAt,
    });
  }
  return session;
}

async function recordInstancePopulation(
  ctx: MutationCtx,
  poll: ObservedPoll,
  detailedInstances: Instance[],
  subject: Subject,
) {
  const { args, integration, coverageWindowId } = poll;
  const observedSessionIds: Id<"instanceSessions">[] = [];
  const epochStartedAt = integration.telemetryEpochStartedAt ?? integration.createdAt;
  for (const item of detailedInstances) {
    const session = await observeInstanceSession(ctx, poll, item, subject, epochStartedAt);
    if (!session) continue;
    observedSessionIds.push(session._id);
    await ctx.db.insert("instancePopulationObservations", {
      integrationId: integration._id,
      sessionId: session._id,
      idempotencyKey: `${args.pollId}:${item.providerLocation}`,
      providerInstanceId: item.providerInstanceId,
      vrchatWorldId: item.vrchatWorldId,
      population: item.population,
      ...(item.userCount != null ? { userCount: item.userCount } : {}),
      ...(item.queueSize != null ? { queueSize: item.queueSize } : {}),
      ...(item.platforms != null ? { platforms: item.platforms } : {}),
      observedAt: args.observedAt,
      source: args.source,
      collectorVersion: args.collectorVersion,
      coverageState: "observed",
      coverageWindowId,
      fencingToken: args.fencingToken,
    });
  }
  return observedSessionIds;
}

async function observedEvents(
  ctx: MutationCtx,
  integration: Integration,
  communityProfileId: Id<"profiles">,
  observedSessionIds: Id<"instanceSessions">[],
  now: number,
) {
  const events = new Set<Id<"events">>();
  for (const sessionId of observedSessionIds) {
    const aliases = await ctx.db
      .query("instanceSessions")
      .withIndex("by_mergedIntoSessionId", (q) => q.eq("mergedIntoSessionId", sessionId))
      .take(1001);
    if (aliases.length > 1000) {
      await audit(ctx, {
        integrationId: integration._id,
        communityProfileId,
        action: "recap.refresh",
        result: "alias_limit",
        now,
      });
      continue;
    }
    for (const id of [sessionId, ...aliases.map((alias) => alias._id)]) {
      const associations = await ctx.db
        .query("eventInstanceAssociations")
        .withIndex("by_sessionId_state", (q) => q.eq("sessionId", id).eq("state", "confirmed"))
        .take(2);
      for (const association of associations) events.add(association.eventId);
    }
  }
  return events;
}

async function scheduleObservedRecaps(
  ctx: MutationCtx,
  { args, integration }: ObservedPoll,
  subject: Subject,
  observedSessionIds: Id<"instanceSessions">[],
  now: number,
) {
  if (subject.kind !== "managed") return;
  const events = await observedEvents(ctx, integration, subject.communityProfileId, observedSessionIds, now);
  for (const eventId of events) {
    const event = await ctx.db.get(eventId);
    if (
      !event ||
      event.communityProfileId !== subject.communityProfileId ||
      event.startAt === undefined ||
      event.scheduleKind === "date_only"
    )
      continue;
    if (
      event.recapEndAt !== undefined &&
      (args.observedAt < event.startAt - MAX_INTERPOLATION_GAP_MS ||
        args.observedAt > event.recapEndAt + MAX_INTERPOLATION_GAP_MS)
    )
      continue;
    await ctx.scheduler.runAfter(0, internal.communityTelemetry.recomputeRollup, {
      integrationId: integration._id,
      eventId,
      grain: "event",
      bucketStartAt: event.startAt,
      bucketEndAt: event.endAt ?? event.startAt + 6 * 3600_000,
    });
  }
}

async function markObservationSuccessful(ctx: MutationCtx, { args, integration }: ObservedPoll) {
  readCollectionSubject(integration);
  await ctx.db.patch(integration._id, {
    state: "active",
    lastSuccessfulObservationAt: Math.max(args.observedAt, integration.lastSuccessfulObservationAt ?? 0),
    ...(args.observedAt >= Math.max(integration.lastSuccessfulObservationAt ?? 0, integration.lastAttemptAt ?? 0)
      ? {
          groupVisibility:
            args.groupVisibility ??
            (integration.publicationPolicy === "automatic_aggregate" ? "unknown" : integration.groupVisibility),
          joinPolicy:
            args.joinPolicy ??
            (integration.publicationPolicy === "automatic_aggregate" ? "unknown" : integration.joinPolicy),
        }
      : {}),
    lastAttemptAt: Math.max(args.observedAt, integration.lastAttemptAt ?? 0),
    nextPollAt: args.nextPollAt,
    consecutiveFailures: 0,
    backoffUntil: undefined,
    updatedAt: args.observedAt,
  });
}

export const ingestAggregatePoll = internalMutation({
  args: pollArgs,
  handler: async (ctx, args) => {
    const now = args.now ?? Date.now();
    await assertLease(ctx, args.integrationId, args.collectorAccountId, args.workerId, args.fencingToken, now);
    const integration = await ctx.db.get(args.integrationId);
    if (!integration) throw new Error("Integration was not found.");
    await authorizeAggregatePoll(ctx, args, integration, now);
    validatePoll(args, integration, now);
    const duplicatePoll = await ctx.db
      .query("communityPopulationObservations")
      .withIndex("by_idempotencyKey", (q) => q.eq("idempotencyKey", args.pollId))
      .first();
    if (
      duplicatePoll ||
      args.observedAt < (integration.telemetryEpochStartedAt ?? integration.createdAt) ||
      args.observedAt < (integration.lastSuccessfulObservationAt ?? 0)
    ) {
      await ctx.db.patch(integration._id, { nextPollAt: args.nextPollAt });
      return { duplicate: true };
    }
    const coverageWindowId = await transitionCoverage(
      ctx,
      integration._id,
      "observed",
      args.observedAt,
      args.source,
      args.collectorVersion,
    );
    const poll = { args, integration, coverageWindowId };
    const detailedInstances = await recordCommunityPopulation(ctx, poll);
    const subject = await recordMemberCounts(ctx, poll);
    const observedSessionIds = await recordInstancePopulation(ctx, poll, detailedInstances, subject);
    // List absence is not closure evidence; session freshness expires independently.
    await scheduleObservedRecaps(ctx, poll, subject, observedSessionIds, now);
    await markObservationSuccessful(ctx, poll);
    return { duplicate: false };
  },
});

const failureArgs = {
  integrationId: v.id("communityVrchatIntegrations"),
  collectorAccountId: v.id("collectorAccounts"),
  workerId: v.string(),
  fencingToken: v.number(),
  statusClass: v.string(),
  telemetryOnly: v.optional(v.boolean()),
  coverageState: coverageStateValidator,
  nextPollAt: v.number(),
  backoffUntil: v.optional(v.number()),
  detail: v.optional(v.string()),
  collectorVersion: v.string(),
  now: v.optional(v.number()),
};
type PollFailure = ObjectType<typeof failureArgs>;

async function handleAutomaticMembershipFailure(ctx: MutationCtx, integration: Integration, now: number) {
  if (integration.statisticsAdmission?.revokedAt !== undefined) {
    await ctx.db.patch(integration._id, { state: "disconnecting", nextPollAt: now + 180_000, updatedAt: now });
  } else if (integration.statisticsAdmission) {
    await ctx.db.patch(integration._id, {
      statisticsAdmission: { ...integration.statisticsAdmission, phase: "paused" },
      state: "degraded",
      nextPollAt: undefined,
      leaseGeneration: integration.leaseGeneration + 1,
      updatedAt: now,
    });
  } else await stopAutomaticCollection(ctx, integration, now);
}

function failureDisposition(integration: Integration, args: PollFailure, failures: number) {
  // Aggregate/history failures affect coverage, not independently enabled management.
  // Authentication, throttling and membership failures retain lifecycle/backoff semantics.
  const telemetryOnly =
    args.telemetryOnly === true &&
    integration.state === "active" &&
    integration.enabledFeatures?.some((feature) => feature !== "analytics") === true &&
    !["401", "429", "authentication", "rate_limit", "membership"].includes(args.statusClass) &&
    !["authentication", "rate_limit", "membership"].includes(args.detail ?? "");
  const state: Integration["state"] =
    integration.state === "disconnecting"
      ? "disconnecting"
      : telemetryOnly
        ? integration.state
        : args.statusClass === "401"
          ? "auth_required"
          : failures >= 3
            ? "degraded"
            : integration.state;
  return { state, telemetryOnly };
}

export const recordPollFailure = internalMutation({
  args: failureArgs,
  handler: async (ctx, args) => {
    const now = args.now ?? Date.now();
    await assertLease(ctx, args.integrationId, args.collectorAccountId, args.workerId, args.fencingToken, now);
    const integration = await ctx.db.get(args.integrationId);
    if (!integration) throw new Error("Integration was not found.");
    if (
      readCollectionSubject(integration).kind === "automatic" &&
      (args.detail === "membership" || args.statusClass === "membership")
    ) {
      await handleAutomaticMembershipFailure(ctx, integration, now);
      return;
    }
    const failures = integration.consecutiveFailures + 1;
    const { state, telemetryOnly } = failureDisposition(integration, args, failures);
    readCollectionSubject(integration);
    await ctx.db.patch(integration._id, {
      state,
      ...(integration.publicationPolicy === "automatic_aggregate"
        ? { groupVisibility: "unknown", joinPolicy: "unknown" }
        : {}),
      lastAttemptAt: now,
      nextPollAt: telemetryOnly ? Math.min(args.nextPollAt, now + 60_000) : args.nextPollAt,
      consecutiveFailures: failures,
      ...(!telemetryOnly && args.backoffUntil ? { backoffUntil: args.backoffUntil } : {}),
      updatedAt: now,
    });
    await transitionCoverage(
      ctx,
      integration._id,
      args.coverageState,
      now,
      "first_party",
      args.collectorVersion,
      args.detail ? redactProviderText(args.detail) : `provider_${args.statusClass}`,
      args.statusClass,
    );
    if (args.statusClass === "401" && integration.assignedCollectorAccountId) {
      const account = await ctx.db.get(integration.assignedCollectorAccountId);
      if (account) await applyCollectorAccountState(ctx, account, "auth_required", now, "provider_401");
    }
  },
});
