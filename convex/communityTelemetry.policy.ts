import { requireActiveBrowserSessionSubject } from "./_browserSessionAuthority";
import {
  analyticsContextFromAttempt,
  claimAnalyticsMethodForAttempt,
  enqueueClaimAnalyticsEvent,
  timeToFirstCheckBucket,
} from "./_claimAnalytics";
import type { ProofCheckOutcome } from "./_claimObservability";
import { subjectHasCommunityCapability, toAuthSubject } from "./_communityAuthority";
import { redactProviderText } from "./_communityTelemetry";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { readCollectionSubject, readLegacyRollupMapping } from "./_groupObservationPolicy";
import { userOwnsProfile } from "./_profileOwnership";
import { v } from "convex/values";

export const publicMetricValidator = v.union(
  v.literal("currentPopulation"),
  v.literal("populationHistory"),
  v.literal("groupMemberCount"),
  v.literal("groupMemberGrowth"),
  v.literal("eventRecaps"),
);

export const aggregateInstanceValidator = v.object({
  providerInstanceId: v.string(),
  providerLocation: v.string(),
  vrchatWorldId: v.string(),
  population: v.number(),
  userCount: v.optional(v.union(v.number(), v.null())),
  queueSize: v.optional(v.union(v.number(), v.null())),
  platforms: v.optional(v.union(v.record(v.string(), v.number()), v.null())),
  closedAt: v.optional(v.number()),
});

export const WORKER_HEARTBEAT_FRESHNESS_MS = 2 * 60_000;

export const PROOF_POLL_HEARTBEAT_WRITE_MS = 30_000;

const COLLECTOR_RELEASE_SHA_PATTERN = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;

export function boundedWorkerId(value: string) {
  const workerId = value.trim();
  if (workerId.length === 0 || workerId.length > 120) {
    throw new Error("Collector worker id is invalid.");
  }
  return workerId;
}

export function normalizedReleaseSha(value: string) {
  const releaseSha = value.trim().toLowerCase();
  if (!COLLECTOR_RELEASE_SHA_PATTERN.test(releaseSha)) {
    throw new Error("Collector release SHA is invalid.");
  }
  return releaseSha;
}

export function normalizedOptionalReleaseSha(value: string | undefined) {
  return value === undefined ? undefined : normalizedReleaseSha(value);
}

export function boundedWorkerVersion(value: string) {
  const version = value.trim();
  if (version.length === 0 || version.length > 80) {
    throw new Error("Collector version is invalid.");
  }
  return version;
}

export async function recordProviderCheck(
  ctx: MutationCtx,
  input: {
    attempt: Doc<"profileVerificationAttempts">;
    accountId: Id<"collectorAccounts">;
    outcome: ProofCheckOutcome;
    now: number;
    workerReleaseSha?: string;
  },
) {
  if (input.attempt.lastCheckedByCollectorAccountId !== input.accountId) return false;

  await ctx.db.patch(input.attempt._id, {
    firstCheckAt: input.attempt.firstCheckAt ?? input.now,
    lastCheckAt: input.now,
    checkCount: (input.attempt.checkCount ?? 0) + 1,
    lastCheckOutcome: input.outcome,
    updatedAt: input.now,
  });
  if (input.attempt.firstCheckAt === undefined) {
    const analytics = analyticsContextFromAttempt(input.attempt);
    const profile = await ctx.db.get(input.attempt.profileId);
    if (analytics !== null && profile !== null) {
      await enqueueClaimAnalyticsEvent(ctx, analytics, {
        event: "claim_verification_started",
        profileType: profile.profileType,
        method: claimAnalyticsMethodForAttempt(input.attempt),
        timeToFirstCheckBucket: timeToFirstCheckBucket(input.now - input.attempt.createdAt),
        occurredAt: input.now,
      });
    }
  }
  return true;
}

export async function requireSubject(ctx: MutationCtx | QueryCtx) {
  return (await requireActiveBrowserSessionSubject(ctx)).subject;
}

export async function requireCommunityCapability(ctx: MutationCtx | QueryCtx, communityProfileId: Id<"profiles">) {
  const subject = await requireSubject(ctx);
  const delegatedAllowed = await subjectHasCommunityCapability(
    ctx.db,
    communityProfileId,
    subject,
    "manage_integrations",
  );
  if (delegatedAllowed) return subject;
  const { userId } = await requireActiveBrowserSessionSubject(ctx);
  if (await userOwnsProfile(ctx.db, communityProfileId, userId)) return subject;
  throw new Error("You do not have permission to manage this community integration.");
}

export function validateExternalId(value: string, prefix: "grp_" | "usr_", label: string) {
  const normalized = value.trim();
  if (!normalized.startsWith(prefix) || normalized.length > 80) {
    throw new Error(`${label} is invalid.`);
  }
  return normalized;
}

export async function rollupForIntegration(
  ctx: MutationCtx,
  integration: Doc<"communityVrchatIntegrations">,
  input: { eventId?: Id<"events">; grain: Doc<"communityTelemetryRollups">["grain"]; bucketStartAt: number },
) {
  const scoped = input.eventId
    ? await ctx.db
        .query("communityTelemetryRollups")
        .withIndex("by_integrationId_eventId_rollupVersion", (q) =>
          q.eq("integrationId", integration._id).eq("eventId", input.eventId),
        )
        .unique()
    : await ctx.db
        .query("communityTelemetryRollups")
        .withIndex("by_integrationId_grain_bucketStartAt", (q) =>
          q.eq("integrationId", integration._id).eq("grain", input.grain).eq("bucketStartAt", input.bucketStartAt),
        )
        .unique();
  if (scoped) return scoped;
  const subject = readCollectionSubject(integration);
  if (
    subject.kind !== "managed" ||
    input.bucketStartAt < (integration.telemetryEpochStartedAt ?? integration.createdAt)
  )
    return null;
  const mapping = await readLegacyRollupMapping(ctx.db, subject.communityProfileId);
  if (mapping.kind !== "resolved" || mapping.integration._id !== integration._id) return null;
  const legacy = input.eventId
    ? await ctx.db
        .query("communityTelemetryRollups")
        .withIndex("by_eventId_rollupVersion", (q) => q.eq("eventId", input.eventId))
        .unique()
    : await ctx.db
        .query("communityTelemetryRollups")
        .withIndex("by_communityProfileId_grain_bucketStartAt", (q) =>
          q
            .eq("communityProfileId", subject.communityProfileId)
            .eq("grain", input.grain)
            .eq("bucketStartAt", input.bucketStartAt),
        )
        .unique();
  return legacy && !legacy.integrationId && legacy.communityProfileId === subject.communityProfileId ? legacy : null;
}

export async function chooseCollectorAccount(ctx: MutationCtx, excludedAccountId?: Id<"collectorAccounts">) {
  const now = Date.now();
  const accounts = await ctx.db
    .query("collectorAccounts")
    .withIndex("by_state_assignedGroupCount", (q) => q.eq("state", "ready"))
    .collect();
  return accounts
    .filter(
      (account) =>
        account._id !== excludedAccountId &&
        !account.killSwitchEnabled &&
        (account.cooldownUntil ?? 0) <= now &&
        account.assignedGroupCount < account.capacity - account.reservedHeadroom,
    )
    .sort(
      (left, right) =>
        left.assignedGroupCount - right.assignedGroupCount || left.accountAlias.localeCompare(right.accountAlias),
    )[0];
}

export async function activeLeaseForIntegration(ctx: MutationCtx, integrationId: Id<"communityVrchatIntegrations">) {
  return ctx.db
    .query("collectorAccountLeases")
    .withIndex("by_integrationId_state", (q) => q.eq("integrationId", integrationId).eq("state", "active"))
    .first();
}

export async function assertLease(
  ctx: MutationCtx,
  integrationId: Id<"communityVrchatIntegrations">,
  collectorAccountId: Id<"collectorAccounts">,
  workerId: string,
  fencingToken: number,
  now: number,
) {
  const lease = await activeLeaseForIntegration(ctx, integrationId);
  const integration = await ctx.db.get(integrationId);
  if (
    !integration ||
    integration.assignedCollectorAccountId !== collectorAccountId ||
    integration.leaseGeneration !== fencingToken ||
    lease === null ||
    lease.collectorAccountId !== collectorAccountId ||
    lease.workerId !== workerId ||
    lease.fencingToken !== fencingToken ||
    lease.expiresAt <= now
  ) {
    throw new Error("Collector lease is stale or unavailable.");
  }
  if (readCollectionSubject(integration).kind === "automatic") {
    const policy = await ctx.db
      .query("vrchatGroupObservationPolicies")
      .withIndex("by_vrchatGroupId", (q) => q.eq("vrchatGroupId", integration.vrchatGroupId))
      .unique();
    if (
      policy?.integrationId !== integration._id ||
      (policy.decision.kind !== "enabled" && integration.state !== "disconnecting")
    )
      throw new Error("Collector lease is stale or unavailable.");
  }
  return lease;
}

export async function audit(
  ctx: MutationCtx,
  input: {
    communityProfileId?: Id<"profiles">;
    integrationId?: Id<"communityVrchatIntegrations">;
    collectorAccountId?: Id<"collectorAccounts">;
    actor?: ReturnType<typeof toAuthSubject>;
    workerId?: string;
    action: string;
    result: string;
    detail?: string;
    now: number;
  },
) {
  await ctx.db.insert("communityTelemetryAuditEvents", {
    action: input.action,
    result: input.result,
    createdAt: input.now,
    ...(input.communityProfileId ? { communityProfileId: input.communityProfileId } : {}),
    ...(input.integrationId ? { integrationId: input.integrationId } : {}),
    ...(input.collectorAccountId ? { collectorAccountId: input.collectorAccountId } : {}),
    ...(input.actor ? { actor: input.actor } : {}),
    ...(input.workerId ? { workerId: input.workerId.slice(0, 120) } : {}),
    ...(input.detail ? { detail: redactProviderText(input.detail) } : {}),
  });
}

export function inspectionOnlyAdmissionMatches(
  integration: Doc<"communityVrchatIntegrations">,
  admissionAt: number,
  accountId: Id<"collectorAccounts">,
): boolean {
  const grant = integration.statisticsAdmission;
  return (
    grant !== undefined &&
    grant.authorizedAt === admissionAt &&
    grant.revokedAt === undefined &&
    (grant.phase === "paused" || grant.phase === "ended") &&
    grant.collectorAccountId === accountId &&
    integration.assignedCollectorAccountId === accountId &&
    grant.epochStartedAt === (integration.telemetryEpochStartedAt ?? integration.createdAt)
  );
}

export function cleanupAdmissionMatches(
  integration: Doc<"communityVrchatIntegrations">,
  admissionAt: number,
  accountId: Id<"collectorAccounts">,
): boolean {
  const grant = integration.statisticsAdmission;
  return (
    grant !== undefined &&
    grant.authorizedAt === admissionAt &&
    grant.revokedAt !== undefined &&
    grant.phase === "cleanup_pending" &&
    grant.collectorAccountId === accountId &&
    integration.assignedCollectorAccountId === accountId &&
    grant.epochStartedAt === (integration.telemetryEpochStartedAt ?? integration.createdAt)
  );
}

export async function explicitWorkerCapable(
  ctx: MutationCtx,
  collectorAccountId: Id<"collectorAccounts">,
  workerId: string,
  now: number,
) {
  const heartbeat = await ctx.db
    .query("collectorWorkerHeartbeats")
    .withIndex("by_collectorAccountId_workerId", (q) =>
      q.eq("collectorAccountId", collectorAccountId).eq("workerId", workerId),
    )
    .unique();
  return (
    heartbeat !== null &&
    heartbeat.heartbeatAt <= now &&
    heartbeat.heartbeatAt >= now - WORKER_HEARTBEAT_FRESHNESS_MS &&
    heartbeat.capabilities.includes("automatic_group_aggregates_v2") &&
    heartbeat.capabilities.includes("explicit_group_statistics_admission_v1")
  );
}

/**
 * Reserve provider requests for a proof read against the shared budget.
 *
 * Proof checks are not lease-scoped, so `reserveRequestBudget` does not apply,
 * but a process-local counter is not a budget: two tasks on one service
 * account, or a task that restarts mid-window, each start from zero and can
 * collectively exceed the account's configured rate. This reserves centrally
 * against the same counters the telemetry path uses, and re-checks the stop
 * switches so a kill switch halts proof reads too.
 */
/**
 * How much of a per-minute window proof reads may take.
 *
 * Half, but never so much that a telemetry poll cannot fit: one poll reserves
 * two requests atomically, and proofs run first, so a share that left one
 * request behind spent it and deferred that poll every window. At the supported
 * 2-RPM minimum this is zero — a budget that small serves one workload, and the
 * one with leases and live integrations wins. Proofs resume as soon as the
 * account's limit is raised.
 */
export function proofShareOf(requestsPerMinute: number): number {
  return Math.max(0, Math.min(Math.floor(requestsPerMinute / 2), requestsPerMinute - 2));
}

export const PROOF_CHECK_COOLDOWN_MS = 5 * 60_000;

export const PROOF_CHECK_SCAN_LIMIT = 100;
