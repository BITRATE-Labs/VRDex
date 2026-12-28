import { collectorRuntimeCapabilityValidator, type CollectorRuntimeCapability } from "./_claimObservability";
import { canReadCategory, readClubVisibility, resolveClubActor } from "./_clubAccess";
import { markPopulationBreaks } from "./_clubAnalyticsMath";
import { CLUB_CATEGORIES, clubCategory } from "./_clubModel";
import { readPopulationGaps } from "./_collectionCoverage";
import {
  CURRENT_FRESHNESS_MS,
  collectorAccountStateValidator,
  computePopulationMetrics,
  eventInstanceAssociationStateValidator,
  publicTelemetrySettingsValidator,
  telemetryIntegrationStateValidator,
  vrchatGroupJoinPolicyValidator,
  vrchatGroupVisibilityValidator,
} from "./_communityTelemetry";
import { getPublicCommunityTelemetry } from "./_communityTelemetryPublic";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, query, type QueryCtx } from "./_generated/server";
import { isManagedIntegrationSession, readIntegrationRollups, readManagedIntegration } from "./_groupObservationPolicy";
import { canReadProfile } from "./_profilePermissions";
import {
  WORKER_HEARTBEAT_FRESHNESS_MS,
  boundedWorkerId,
  boundedWorkerVersion,
  normalizedReleaseSha,
  proofShareOf,
} from "./communityTelemetry.policy";
import { hasAutomaticEnrollmentBacklog, statisticsAdmissionDiagnostics } from "./groupObservations";
import schema from "./schema";
import { v } from "convex/values";

export { proofShareOf } from "./communityTelemetry.policy";
export {
  registerCollectorAccount,
  configureFleet,
  setCollectorAccountState,
  setIntegrationKillSwitch,
  reassignIntegration,
} from "./communityTelemetry.accounts";
export {
  connectGroup,
  disconnectGroup,
  setPublicMetric,
  recordMembershipResult,
} from "./communityTelemetry.connections";
export {
  claimDueAssignments,
  assertWorkerTargetOperation,
  recordAutomaticAdmissionRequired,
  recordStatisticsAdmissionInspection,
  recordStatisticsAdmissionCleanup,
  deferAssignment,
  releaseLease,
} from "./communityTelemetry.assignments";
export {
  reserveRequestBudget,
  recordProofRateLimit,
  recordProofAuthFailure,
  releaseProofChecks,
  reserveProofRequestBudget,
} from "./communityTelemetry.budgets";
export { ingestAggregatePoll, recordPollFailure } from "./communityTelemetry.polls";
export {
  advanceEventRecapPage,
  continueEventRecapJob,
  recomputeRollup,
  populationRollupValues,
} from "./communityTelemetry.recap";
export {
  setEventRecapEnd,
  getInstanceEventAssociation,
  associateEventInstance,
  reviewAssociationSuggestion,
  scheduleTelemetryRollups,
  scheduleTelemetryEventWorkForCommunity,
  suggestEventAssociations,
} from "./communityTelemetry.associations";
export { claimPendingProofChecks, recordProofCheckResult, recordProofCheckOutcome } from "./communityTelemetry.proofs";

async function telemetryDashboardData(ctx: QueryCtx, profile: Doc<"profiles">, now: number) {
  const integration = await readManagedIntegration(ctx.db, profile._id);
  if (!integration) return null;
  const epochStartedAt = integration.telemetryEpochStartedAt ?? integration.createdAt;
  const [
    account,
    sessions,
    population,
    instancePopulation,
    memberCounts,
    coverage,
    hourlyRollups,
    dailyRollups,
    eventRollups,
    associations,
    events,
  ] = await Promise.all([
    integration.assignedCollectorAccountId ? ctx.db.get(integration.assignedCollectorAccountId) : null,
    ctx.db
      .query("instanceSessions")
      .withIndex("by_integration_canonical_openedAt", (q) =>
        q.eq("integrationId", integration._id).eq("mergedIntoSessionId", undefined).gte("openedAt", epochStartedAt),
      )
      .order("desc")
      .take(100),
    ctx.db
      .query("communityPopulationObservations")
      .withIndex("by_integrationId_observedAt", (q) =>
        q.eq("integrationId", integration._id).gte("observedAt", epochStartedAt).lte("observedAt", now),
      )
      .order("desc")
      .take(2500),
    ctx.db
      .query("instancePopulationObservations")
      .withIndex("by_integrationId_observedAt", (q) =>
        q.eq("integrationId", integration._id).gte("observedAt", epochStartedAt),
      )
      .order("desc")
      .take(2500),
    ctx.db
      .query("communityMemberCountObservations")
      .withIndex("by_integrationId_observedAt", (q) =>
        q.eq("integrationId", integration._id).gte("observedAt", epochStartedAt),
      )
      .order("desc")
      .take(500),
    ctx.db
      .query("collectionCoverageWindows")
      .withIndex("by_integrationId_startedAt", (q) =>
        q.eq("integrationId", integration._id).gte("startedAt", epochStartedAt),
      )
      .order("desc")
      .take(200),
    readIntegrationRollups(ctx.db, integration, { grain: "hour", startAt: epochStartedAt, limit: 400 }),
    readIntegrationRollups(ctx.db, integration, { grain: "day", startAt: epochStartedAt, limit: 400 }),
    readIntegrationRollups(ctx.db, integration, { grain: "event", startAt: epochStartedAt, limit: 200 }),
    ctx.db
      .query("eventInstanceAssociations")
      .withIndex("by_communityProfileId_createdAt", (q) =>
        q.eq("communityProfileId", profile._id).gte("createdAt", epochStartedAt),
      )
      .order("desc")
      .take(200),
    ctx.db
      .query("events")
      .withIndex("by_communityProfileId_startAt", (q) => q.eq("communityProfileId", profile._id).gte("startAt", 0))
      .order("desc")
      .take(100),
  ]);
  const rollups = [...hourlyRollups, ...dailyRollups, ...eventRollups].sort(
    (left, right) => left.bucketStartAt - right.bucketStartAt,
  );
  const points = population.map((point) => ({
    observedAt: point.observedAt,
    population: point.totalPopulation,
    coverageState: point.coverageState,
    instanceKey: "aggregate",
    worldId: "aggregate",
  }));
  const rangeStart = Math.min(...points.map((point) => point.observedAt), now);
  const coverageInput = await readPopulationGaps(ctx, {
    integrationId: integration._id,
    epochStartedAt,
    startAt: rangeStart,
    endAt: now,
  });
  if (!coverageInput.complete) throw new Error("STATISTICS_RANGE_LIMIT: population coverage exceeds the read limit.");
  const marked = markPopulationBreaks(
    points.map((p) => ({ at: p.observedAt, value: p.population, coverage: p.coverageState })),
    coverageInput.gaps,
  );
  const breaks = new Set(marked.filter((p) => p.breakBefore).map((p) => p.at));
  const metrics = computePopulationMetrics(
    points.map((p) => ({ ...p, breakBefore: breaks.has(p.observedAt) })),
    rangeStart,
    now,
  );
  const ownedSessions = sessions.filter((session) => isManagedIntegrationSession(integration, profile._id, session));
  const openSessions = ownedSessions.filter((session) => session.state === "open");
  const current = dashboardFresh(integration, population[0], now);
  return {
    community: { slug: profile.slug, displayName: profile.displayName },
    integration: {
      state: integration.state,
      groupVisibility: integration.groupVisibility,
      joinPolicy: integration.joinPolicy,
      vrchatGroupId: integration.vrchatGroupId,
      lastSuccessfulObservationAt: integration.lastSuccessfulObservationAt,
      freshness: current ? ("current" as const) : ("stale" as const),
      publicMetrics: integration.publicMetrics,
      collector: account
        ? { accountAlias: account.accountAlias, vrchatUserId: account.vrchatUserId, state: account.state }
        : null,
    },
    summary: dashboardSummary(current, population, openSessions, metrics, memberCounts),
    sessions: ownedSessions,
    population: population.reverse(),
    instancePopulation: instancePopulation
      .reverse()
      .map(({ userCount, queueSize, platforms, ...observation }) => observation),
    memberCounts: memberCounts.reverse(),
    coverage: coverage.reverse(),
    rollups,
    associations,
    events: events.filter(
      (event): event is typeof event & { startAt: number } =>
        event.startAt !== undefined && event.scheduleKind !== "date_only",
    ),
  };
}

export const getPrivateDashboard = query({
  args: { communitySlug: v.string(), now: v.optional(v.number()) },
  returns: v.union(
    v.null(),
    v.object({
      readableCategories: v.array(clubCategory),
      community: v.object({ slug: v.string(), displayName: v.string() }),
      integration: v.object({
        state: telemetryIntegrationStateValidator,
        groupVisibility: v.optional(vrchatGroupVisibilityValidator),
        joinPolicy: v.optional(vrchatGroupJoinPolicyValidator),
        vrchatGroupId: v.optional(v.string()),
        lastSuccessfulObservationAt: v.optional(v.number()),
        freshness: v.union(v.literal("current"), v.literal("stale")),
        publicMetrics: v.optional(publicTelemetrySettingsValidator),
        collector: v.optional(
          v.union(
            v.null(),
            v.object({
              accountAlias: v.string(),
              vrchatUserId: v.string(),
              state: collectorAccountStateValidator,
            }),
          ),
        ),
      }),
      summary: v.object({
        currentPopulation: v.optional(v.number()),
        activeInstanceCount: v.optional(v.number()),
        peakConcurrency: v.optional(v.number()),
        playerHours: v.optional(v.number()),
        coverageRatio: v.optional(v.number()),
        groupMemberCount: v.optional(v.number()),
        groupMemberGrowth: v.optional(v.number()),
        worlds: v.optional(v.array(v.object({ worldId: v.string(), samples: v.number(), population: v.number() }))),
      }),
      sessions: v.array(
        v.object({
          ...schema.tables.instanceSessions.validator.fields,
          _id: v.id("instanceSessions"),
          _creationTime: v.number(),
        }),
      ),
      population: v.array(
        v.object({
          ...schema.tables.communityPopulationObservations.validator.fields,
          _id: v.id("communityPopulationObservations"),
          _creationTime: v.number(),
        }),
      ),
      instancePopulation: v.array(
        v.object({
          ...schema.tables.instancePopulationObservations.validator.fields,
          _id: v.id("instancePopulationObservations"),
          _creationTime: v.number(),
        }),
      ),
      memberCounts: v.array(
        v.object({
          ...schema.tables.communityMemberCountObservations.validator.fields,
          _id: v.id("communityMemberCountObservations"),
          _creationTime: v.number(),
        }),
      ),
      coverage: v.array(
        v.object({
          ...schema.tables.collectionCoverageWindows.validator.fields,
          _id: v.id("collectionCoverageWindows"),
          _creationTime: v.number(),
        }),
      ),
      rollups: v.array(
        v.object({
          ...schema.tables.communityTelemetryRollups.validator.fields,
          _id: v.id("communityTelemetryRollups"),
          _creationTime: v.number(),
          activeInstanceCount: v.optional(v.number()),
          peakConcurrency: v.optional(v.number()),
          playerMinutes: v.optional(v.number()),
          coverageRatio: v.optional(v.number()),
          worldDistribution: v.optional(schema.tables.communityTelemetryRollups.validator.fields.worldDistribution),
        }),
      ),
      associations: v.array(
        v.object({
          _id: v.id("eventInstanceAssociations"),
          eventId: v.id("events"),
          sessionId: v.id("instanceSessions"),
          state: eventInstanceAssociationStateValidator,
          confidence: v.number(),
        }),
      ),
      events: v.array(
        v.object({
          _id: v.id("events"),
          slug: v.optional(v.string()),
          title: v.string(),
          startAt: v.number(),
          endAt: v.optional(v.number()),
        }),
      ),
    }),
  ),
  handler: async (ctx, args) => {
    const profile = await ctx.db
      .query("profiles")
      .withIndex("by_slug", (q) => q.eq("slug", args.communitySlug.trim().toLowerCase()))
      .first();
    if (!profile || profile.profileType !== "community") return null;
    const actor = await resolveClubActor(ctx, profile._id);
    if (actor.kind === "none") throw new Error("You do not have access to this page.");
    const visibility = await readClubVisibility(ctx.db, profile._id);
    const readableCategories = CLUB_CATEGORIES.filter((category) => canReadCategory(actor, visibility, category));
    const allowed = (category: (typeof CLUB_CATEGORIES)[number]) => readableCategories.includes(category);
    const data = await telemetryDashboardData(ctx, profile, args.now ?? Date.now());
    if (!data) return null;
    const integrationsAllowed = actor.kind === "owner" || actor.permissions.includes("manage_integrations");
    const associationsAllowed =
      allowed("event_recaps") && (actor.kind === "owner" || actor.permissions.includes("manage_events"));
    // Resolve canonical recap events independently of the bounded event picker and
    // association history. Rollup generation already requires confirmed sessions.
    const recapEventIds = [
      ...new Set(
        data.rollups.flatMap((rollup) => (rollup.grain === "event" && rollup.eventId ? [rollup.eventId] : [])),
      ),
    ];
    const recapEvents =
      allowed("event_recaps") && !associationsAllowed
        ? (await Promise.all(recapEventIds.map((id) => ctx.db.get(id)))).filter(
            (event): event is Doc<"events"> & { startAt: number } =>
              event !== null &&
              event.communityProfileId === profile._id &&
              event.publicationState === "published" &&
              event.startAt !== undefined &&
              event.scheduleKind !== "date_only",
          )
        : [];
    const visibleRecapIds = new Set(recapEvents.map((event) => event._id));
    const { groupVisibility, joinPolicy, vrchatGroupId, publicMetrics, collector, ...safeIntegration } =
      data.integration;
    return {
      ...data,
      readableCategories,
      integration: {
        ...safeIntegration,
        ...(integrationsAllowed ? { groupVisibility, joinPolicy, vrchatGroupId, publicMetrics, collector } : {}),
      },
      ...readableDashboardData(data, allowed, associationsAllowed, visibleRecapIds),
      associations: associationsAllowed
        ? data.associations.map(({ _id, eventId, sessionId, state, confidence }) => ({
            _id,
            eventId,
            sessionId,
            state,
            confidence,
          }))
        : [],
      events: (associationsAllowed ? data.events : recapEvents).map(({ _id, slug, title, startAt, endAt }) => ({
        _id,
        slug,
        title,
        startAt,
        endAt,
      })),
    };
  },
});

export const getPublicForCommunity = query({
  args: { communitySlug: v.string(), now: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const profile = await ctx.db
      .query("profiles")
      .withIndex("by_slug", (q) => q.eq("slug", args.communitySlug.trim().toLowerCase()))
      .first();
    if (!profile || profile.profileType !== "community" || !canReadProfile("public", profile)) return null;
    return getPublicCommunityTelemetry(ctx.db, profile._id, args.now ?? Date.now());
  },
});

export const fleetHealth = internalQuery({
  args: {},
  handler: async (ctx) => {
    const [settings, accounts, integrations, leases] = await Promise.all([
      ctx.db.query("collectorFleetSettings").collect(),
      ctx.db.query("collectorAccounts").collect(),
      ctx.db.query("communityVrchatIntegrations").collect(),
      ctx.db.query("collectorAccountLeases").collect(),
    ]);
    return {
      settings,
      accounts: accounts.map(({ secretRef: _secretRef, workerKeyHash: _workerKeyHash, ...account }) => account),
      integrationCounts: integrations.reduce<Record<string, number>>((counts, integration) => {
        counts[integration.state] = (counts[integration.state] ?? 0) + 1;
        return counts;
      }, {}),
      activeLeaseCount: leases.filter((lease) => lease.state === "active").length,
    };
  },
});

/**
 * Record process liveness and immutable release metadata without weakening the
 * proof-path readiness signal. `lastProofPollAt` is stamped separately, only
 * after a worker reaches every fleet/account proof gate.
 */
export const recordCollectorHeartbeat = internalMutation({
  args: {
    collectorAccountId: v.string(),
    workerId: v.string(),
    releaseSha: v.string(),
    collectorVersion: v.string(),
    capabilities: v.array(collectorRuntimeCapabilityValidator),
    consecutiveControlFailures: v.number(),
    workerKeyHash: v.string(),
    now: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const now = args.now ?? Date.now();
    const accountId = ctx.db.normalizeId("collectorAccounts", args.collectorAccountId);
    if (!accountId) return { recorded: false };
    const account = await ctx.db.get(accountId);
    if (!account || account.workerKeyHash !== args.workerKeyHash) {
      return { recorded: false };
    }

    const workerId = boundedWorkerId(args.workerId);
    const releaseSha = normalizedReleaseSha(args.releaseSha);
    const collectorVersion = boundedWorkerVersion(args.collectorVersion);
    const capabilities = [...new Set(args.capabilities)] as CollectorRuntimeCapability[];
    const failures = Math.floor(args.consecutiveControlFailures);
    if (!Number.isFinite(args.consecutiveControlFailures) || failures < 0 || failures > 1000) {
      throw new Error("Collector failure count is invalid.");
    }

    const prior = await ctx.db
      .query("collectorWorkerHeartbeats")
      .withIndex("by_collectorAccountId_workerId", (q) =>
        q.eq("collectorAccountId", accountId).eq("workerId", workerId),
      )
      .unique();
    const heartbeat = {
      collectorAccountId: accountId,
      workerId,
      releaseSha,
      collectorVersion,
      capabilities,
      consecutiveControlFailures: failures,
      heartbeatAt: now,
      updatedAt: now,
    };
    if (prior) await ctx.db.patch(prior._id, heartbeat);
    else await ctx.db.insert("collectorWorkerHeartbeats", heartbeat);
    await ctx.db.patch(accountId, {
      lastWorkerHeartbeatAt: now,
      lastWorkerId: workerId,
      lastWorkerReleaseSha: releaseSha,
      lastWorkerVersion: collectorVersion,
      lastWorkerCapabilities: capabilities,
      consecutiveControlFailures: failures,
      updatedAt: now,
    });
    const diagnostics = await statisticsAdmissionDiagnostics(ctx.db, now);
    return {
      recorded: true,
      automaticEnrollmentBacklog:
        ("monitoringIncomplete" in diagnostics && diagnostics.monitoringIncomplete === true) ||
        diagnostics.processingBacklog > 0 ||
        (await hasAutomaticEnrollmentBacklog(ctx.db, now)),
      statisticsAdmissionDiagnostics: diagnostics,
    };
  },
});

/** Backward-compatible proof availability used by the claimant action. */
export const collectorProofAvailable = internalQuery({
  args: { now: v.number() },
  handler: async (ctx, args) => {
    const fleet = await ctx.db
      .query("collectorFleetSettings")
      .withIndex("by_key", (q) => q.eq("key", "global"))
      .first();
    if (fleet?.killSwitchEnabled) return false;
    if (proofShareOf(fleet?.globalRequestsPerMinute ?? 30) < 1) return false;

    const accounts = await ctx.db
      .query("collectorAccounts")
      .withIndex("by_state_assignedGroupCount", (q) => q.eq("state", "ready"))
      .collect();
    return accounts.some(
      (account) =>
        !account.killSwitchEnabled &&
        proofShareOf(account.requestsPerMinute) > 0 &&
        (account.cooldownUntil ?? 0) <= args.now &&
        (account.lastProofPollAt ?? 0) >= args.now - WORKER_HEARTBEAT_FRESHNESS_MS,
    );
  },
});

/**
 * Stable post-deploy gate with an aggregate-only result, scoped to the
 * configured collector account by its authenticated deployment input.
 */
export const collectorDeploymentReadiness = internalQuery({
  args: {
    collectorAccountId: v.string(),
    expectedReleaseSha: v.string(),
    requiredCapabilities: v.array(collectorRuntimeCapabilityValidator),
    maxHeartbeatAgeMs: v.number(),
    now: v.number(),
  },
  handler: async (ctx, args) => {
    const collectorAccountId = ctx.db.normalizeId("collectorAccounts", args.collectorAccountId);
    const expectedReleaseSha = normalizedReleaseSha(args.expectedReleaseSha);
    const maxHeartbeatAgeMs = validatedHeartbeatAge(args.maxHeartbeatAgeMs);
    const requiredCapabilities = [...new Set(args.requiredCapabilities)];
    const proofPathRequired = requiredCapabilities.includes("vrchat_proof_v1");
    const maxProofPollAgeMs = Math.min(maxHeartbeatAgeMs, WORKER_HEARTBEAT_FRESHNESS_MS);
    const [fleet, accounts] = await Promise.all([
      ctx.db
        .query("collectorFleetSettings")
        .withIndex("by_key", (q) => q.eq("key", "global"))
        .first(),
      ctx.db.query("collectorAccounts").collect(),
    ]);
    const configuredAccount =
      collectorAccountId === null ? null : (accounts.find((account) => account._id === collectorAccountId) ?? null);
    const eligible = accounts.filter((account) => account.state === "ready" && !account.killSwitchEnabled);
    const fresh = eligible.filter((account) => (account.lastWorkerHeartbeatAt ?? 0) >= args.now - maxHeartbeatAgeMs);
    const fleetProofEnabled = proofShareOf(fleet?.globalRequestsPerMinute ?? 30) >= 1;
    const configuredProofReady = proofReady(configuredAccount, args.now, maxProofPollAgeMs, expectedReleaseSha);
    const matching = fresh.filter(
      (account) =>
        account._id === collectorAccountId &&
        account.lastWorkerReleaseSha === expectedReleaseSha &&
        requiredCapabilities.every((capability) => account.lastWorkerCapabilities?.includes(capability)) &&
        (!proofPathRequired || (fleetProofEnabled && configuredProofReady)),
    );
    const issues: string[] = [];
    if (fleet?.killSwitchEnabled) issues.push("fleet_kill_switch_enabled");
    const issue = collectorIssue(configuredAccount, eligible, fresh, expectedReleaseSha, requiredCapabilities);
    if (issue) issues.push(issue);
    else if (proofPathRequired && configuredAccount) {
      const problem = proofIssue(configuredAccount, fleetProofEnabled, args.now, maxProofPollAgeMs, expectedReleaseSha);
      if (problem) issues.push(problem);
    }

    return {
      healthy: !fleet?.killSwitchEnabled && matching.length > 0,
      issues,
      freshCollectorCount: fresh.length,
      matchingReleaseCount: matching.length,
      authRequiredCount: accounts.filter((account) => account.state === "auth_required").length,
    };
  },
});

export const collectorWorkerAuthorization = internalQuery({
  args: { collectorAccountId: v.string() },
  handler: async (ctx, args) => {
    const accountId = ctx.db.normalizeId("collectorAccounts", args.collectorAccountId);
    if (!accountId) return null;
    const account = await ctx.db.get(accountId);
    if (!account) return null;
    return {
      workerKeyHash: account.workerKeyHash,
      // Not a secret — it is the account this collector is registered as, and
      // the worker compares it against the identity recorded in its own secret.
      // Without that comparison, pairing one collector id with another
      // account's secret ARN starts a task that reads as A while every result
      // is filed under B.
      vrchatUserId: account.vrchatUserId,
      enabled: account.state === "ready" && !account.killSwitchEnabled,
    };
  },
});

function dashboardFresh(
  integration: Doc<"communityVrchatIntegrations">,
  latest: Doc<"communityPopulationObservations"> | undefined,
  now: number,
) {
  return (
    (!integration.enabledFeatures || integration.enabledFeatures.includes("analytics")) &&
    integration.lastSuccessfulObservationAt !== undefined &&
    now - integration.lastSuccessfulObservationAt <= CURRENT_FRESHNESS_MS &&
    latest !== undefined &&
    now - latest.observedAt <= CURRENT_FRESHNESS_MS
  );
}

function dashboardSummary(
  current: boolean,
  population: Doc<"communityPopulationObservations">[],
  openSessions: Doc<"instanceSessions">[],
  metrics: ReturnType<typeof computePopulationMetrics>,
  memberCounts: Doc<"communityMemberCountObservations">[],
) {
  return {
    currentPopulation: current ? population[0]?.totalPopulation : undefined,
    activeInstanceCount: current ? (population[0]?.activeInstanceCount ?? openSessions.length) : undefined,
    peakConcurrency: metrics.peakConcurrency,
    playerHours: metrics.playerHours,
    coverageRatio: metrics.coverageRatio,
    groupMemberCount: memberCounts[0]?.memberCount,
    groupMemberGrowth:
      memberCounts.length > 1 ? memberCounts[0]!.memberCount - memberCounts[memberCounts.length - 1]!.memberCount : 0,
    worlds: (current ? (population[0]?.worldDistribution ?? []) : []).map((world) => ({
      worldId: world.vrchatWorldId,
      samples: world.instanceCount,
      population: world.population,
    })),
  };
}

function readableDashboardData(
  data: NonNullable<Awaited<ReturnType<typeof telemetryDashboardData>>>,
  allowed: (category: (typeof CLUB_CATEGORIES)[number]) => boolean,
  associationsAllowed: boolean,
  visibleRecapIds: Set<Id<"events">>,
) {
  return {
    summary: {
      ...(allowed("current_population")
        ? {
            currentPopulation: data.summary.currentPopulation,
            activeInstanceCount: data.summary.activeInstanceCount,
            worlds: data.summary.worlds,
          }
        : {}),
      ...(allowed("population_history")
        ? {
            peakConcurrency: data.summary.peakConcurrency,
            playerHours: data.summary.playerHours,
            coverageRatio: data.summary.coverageRatio,
          }
        : {}),
      ...(allowed("group_size") ? { groupMemberCount: data.summary.groupMemberCount } : {}),
      ...(allowed("membership_movement") ? { groupMemberGrowth: data.summary.groupMemberGrowth } : {}),
    },
    sessions: allowed("instance_history") ? data.sessions : [],
    population: allowed("population_history") ? data.population : [],
    instancePopulation: allowed("instance_history") ? data.instancePopulation : [],
    memberCounts: allowed("group_size") ? data.memberCounts : [],
    coverage: allowed("population_history") || allowed("instance_history") ? data.coverage : [],
    rollups: data.rollups
      .filter((rollup) =>
        rollup.grain === "event"
          ? allowed("event_recaps") &&
            (associationsAllowed || (rollup.eventId !== undefined && visibleRecapIds.has(rollup.eventId)))
          : allowed("population_history") || allowed("group_size") || allowed("membership_movement"),
      )
      .map((rollup) => {
        const {
          currentPopulation,
          activeInstanceCount,
          peakConcurrency,
          playerMinutes,
          coverageRatio,
          worldDistribution,
          groupMemberCount,
          groupMemberGrowth,
          ...metadata
        } = rollup;
        return {
          ...metadata,
          ...(rollup.grain === "event" || allowed("population_history")
            ? {
                currentPopulation,
                activeInstanceCount,
                peakConcurrency,
                playerMinutes,
                coverageRatio,
                worldDistribution,
              }
            : {}),
          ...(allowed("group_size") ? { groupMemberCount } : {}),
          ...(allowed("membership_movement") ? { groupMemberGrowth } : {}),
        };
      }),
  };
}

type Collector = Doc<"collectorAccounts">;

function proofReady(
  configuredAccount: Collector | null,
  now: number,
  maxProofPollAgeMs: number,
  expectedReleaseSha: string,
) {
  return (
    configuredAccount !== null &&
    proofShareOf(configuredAccount.requestsPerMinute) > 0 &&
    (configuredAccount.cooldownUntil ?? 0) <= now &&
    (configuredAccount.lastProofPollAt ?? 0) >= now - maxProofPollAgeMs &&
    configuredAccount.lastProofPollReleaseSha === expectedReleaseSha
  );
}

function collectorIssue(
  configuredAccount: Collector | null,
  eligible: Collector[],
  fresh: Collector[],
  expectedReleaseSha: string,
  requiredCapabilities: CollectorRuntimeCapability[],
) {
  const configuredEligible = configuredAccount !== null && eligible.includes(configuredAccount);
  const configuredFresh = configuredAccount !== null && fresh.includes(configuredAccount);
  if (configuredAccount === null) return "configured_collector_not_found";
  else if (!configuredEligible) return "configured_collector_ineligible";
  else if (!configuredFresh) return "configured_collector_heartbeat_stale";
  else if (
    configuredAccount.lastWorkerReleaseSha !== expectedReleaseSha ||
    !requiredCapabilities.every((capability) => configuredAccount.lastWorkerCapabilities?.includes(capability))
  )
    return "release_or_capability_mismatch";
}

function proofIssue(
  configuredAccount: Collector,
  fleetProofEnabled: boolean,
  now: number,
  maxProofPollAgeMs: number,
  expectedReleaseSha: string,
) {
  if (!fleetProofEnabled) return "fleet_proof_budget_disabled";
  else if (proofShareOf(configuredAccount.requestsPerMinute) === 0) {
    return "configured_collector_proof_budget_disabled";
  } else if ((configuredAccount.cooldownUntil ?? 0) > now) {
    return "configured_collector_cooldown_active";
  } else if (configuredAccount.lastProofPollReleaseSha !== expectedReleaseSha) {
    return "configured_collector_proof_release_mismatch";
  } else if ((configuredAccount.lastProofPollAt ?? 0) < now - maxProofPollAgeMs)
    return "configured_collector_proof_poll_stale";
}

function validatedHeartbeatAge(input: number) {
  const age = Math.floor(input);
  if (!Number.isFinite(input) || age < 1_000 || age > 60 * 60_000) {
    throw new Error("Collector heartbeat age is invalid.");
  }
  return age;
}
