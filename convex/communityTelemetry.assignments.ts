import { availableCollector } from "./communityTelemetry.accounts";
import { collectorRuntimeCapabilityValidator } from "./_claimObservability";
import { transitionCoverage } from "./_collectionCoverage";
import {
  assertAutomaticOperationAllowed,
  vrchatGroupJoinPolicyValidator,
  vrchatGroupVisibilityValidator,
} from "./_communityTelemetry";
import type { Doc } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx } from "./_generated/server";
import { admissionMatches, type StatisticsAdmission } from "./_groupAdmission";
import { authorizedCollector, collectorContext } from "./communityTelemetry.collectors";
import { automaticAdmissionEnabled, groupRegistry, readCollectionSubject } from "./_groupObservationPolicy";
import {
  WORKER_HEARTBEAT_FRESHNESS_MS,
  activeLeaseForIntegration,
  assertLease,
  audit,
  cleanupAdmissionMatches,
  explicitWorkerCapable,
  inspectionOnlyAdmissionMatches,
} from "./communityTelemetry.policy";
import { applyAdmissionRequired } from "./groupObservations";
import { v, type ObjectType } from "convex/values";

const assignmentArgs = {
  collectorAccountId: v.id("collectorAccounts"),
  workerId: v.string(),
  capabilities: v.optional(v.array(collectorRuntimeCapabilityValidator)),
  limit: v.optional(v.number()),
  leaseMs: v.optional(v.number()),
  now: v.optional(v.number()),
};
type AssignmentArgs = ObjectType<typeof assignmentArgs>;
type Account = Doc<"collectorAccounts">;
type Fleet = Doc<"collectorFleetSettings"> | null;
type Integration = Doc<"communityVrchatIntegrations">;
type Policy = Doc<"vrchatGroupObservationPolicies"> | null;
type ClaimContext = { account: Account; fleet: Fleet; now: number; args: AssignmentArgs };

async function dueIntegrations(ctx: MutationCtx, { account, now, args }: ClaimContext) {
  const heartbeat = await ctx.db
    .query("collectorWorkerHeartbeats")
    .withIndex("by_collectorAccountId_workerId", (q) =>
      q.eq("collectorAccountId", account._id).eq("workerId", args.workerId),
    )
    .unique();
  const automaticCapable =
    args.capabilities?.includes("automatic_group_aggregates_v2") === true &&
    heartbeat !== null &&
    heartbeat.heartbeatAt <= now &&
    heartbeat.heartbeatAt >= now - WORKER_HEARTBEAT_FRESHNESS_MS &&
    heartbeat.capabilities.includes("automatic_group_aggregates_v2");
  const explicitCapable =
    automaticCapable &&
    args.capabilities?.includes("explicit_group_statistics_admission_v1") === true &&
    heartbeat?.capabilities.includes("explicit_group_statistics_admission_v1") === true;
  const candidates = await ctx.db
    .query("communityVrchatIntegrations")
    .withIndex("by_assignedCollectorAccountId_state", (q) =>
      q.eq("assignedCollectorAccountId", account._id).eq("state", "active"),
    )
    .collect();
  const transitional = (
    await Promise.all(
      (["connecting", "awaiting_approval", "awaiting_invite", "degraded", "disconnecting"] as const).map((state) =>
        ctx.db
          .query("communityVrchatIntegrations")
          .withIndex("by_assignedCollectorAccountId_state", (q) =>
            q.eq("assignedCollectorAccountId", account._id).eq("state", state),
          )
          .collect(),
      ),
    )
  ).flat();
  return (
    [...candidates, ...transitional]
      .filter(
        (integration) =>
          ((readCollectionSubject(integration).kind === "managed" &&
            integration.namedMembershipCollectionEnabled !== false) ||
            automaticCapable) &&
          (readCollectionSubject(integration).kind !== "automatic" ||
            !integration.statisticsAdmission ||
            explicitCapable) &&
          !integration.killSwitchEnabled &&
          (integration.nextPollAt ?? 0) <= now &&
          (integration.backoffUntil ?? 0) <= now,
      )
      // Eligibility still comes from nextPollAt. Among due groups, serve the
      // least recently claimed first so a hot management queue cannot hold the
      // first slot forever when the worker claims one lease at a time.
      .sort(
        (left, right) =>
          Number(readCollectionSubject(left).kind === "automatic") -
            Number(readCollectionSubject(right).kind === "automatic") ||
          (left.lastClaimedAt ?? 0) - (right.lastClaimedAt ?? 0) ||
          (left.nextPollAt ?? 0) - (right.nextPollAt ?? 0) ||
          left._id.localeCompare(right._id),
      )
  );
}

function automaticAssignmentAllowed(
  integration: Integration,
  observationPolicy: Policy,
  { account, fleet }: ClaimContext,
) {
  if (
    observationPolicy?.integrationId !== integration._id ||
    (observationPolicy.decision.kind !== "enabled" && integration.state !== "disconnecting")
  )
    return false;
  if (integration.automaticAdmissionAttempt && integration.automaticAdmissionAttempt.collectorAccountId !== account._id)
    return false;
  if (
    integration.statisticsAdmission &&
    !admissionMatches(integration, integration.statisticsAdmission.authorizedAt, account._id) &&
    !cleanupAdmissionMatches(integration, integration.statisticsAdmission.authorizedAt, account._id) &&
    !inspectionOnlyAdmissionMatches(integration, integration.statisticsAdmission.authorizedAt, account._id)
  )
    return false;
  if (
    !integration.statisticsAdmission &&
    integration.state === "connecting" &&
    !integration.automaticAdmissionAttempt &&
    !automaticAdmissionEnabled(fleet, integration.vrchatGroupId)
  )
    return false;
  return true;
}

async function claimIntegration(ctx: MutationCtx, integration: Integration, claim: ClaimContext) {
  const { args, now } = claim;
  const subject = readCollectionSubject(integration);
  if (
    subject.kind === "managed" &&
    integration.statisticsAdmission?.revokedAt !== undefined &&
    integration.statisticsAdmission.phase === "cleanup_pending"
  ) {
    await ctx.db.patch(integration._id, {
      statisticsAdmission: {
        ...integration.statisticsAdmission,
        revokedAt: integration.statisticsAdmission.revokedAt,
        phase: "cancelled",
      },
    });
  }
  const observationPolicy = await ctx.db
    .query("vrchatGroupObservationPolicies")
    .withIndex("by_vrchatGroupId", (q) => q.eq("vrchatGroupId", integration.vrchatGroupId))
    .unique();
  if (subject.kind === "automatic" && !automaticAssignmentAllowed(integration, observationPolicy, claim)) return null;
  const state =
    subject.kind === "automatic" && integration.state === "connecting" && integration.automaticAdmissionAttempt
      ? ("degraded" as const)
      : integration.state;
  const existing = await activeLeaseForIntegration(ctx, integration._id);
  if (existing && existing.expiresAt > now && existing.workerId !== args.workerId) return null;
  const fencingToken = integration.leaseGeneration + 1;
  readCollectionSubject(integration);
  await ctx.db.patch(integration._id, {
    state,
    leaseGeneration: fencingToken,
    lastClaimedAt: now,
    updatedAt: now,
  });
  await writeAssignmentLease(ctx, claim, integration, existing, fencingToken);
  return claimedAssignment(claim, integration, subject, observationPolicy, fencingToken, state);
}

async function writeAssignmentLease(
  ctx: MutationCtx,
  { account, args, now }: ClaimContext,
  integration: Integration,
  existing: Awaited<ReturnType<typeof activeLeaseForIntegration>>,
  fencingToken: number,
) {
  if (existing) {
    await ctx.db.patch(existing._id, {
      workerId: args.workerId,
      fencingToken,
      expiresAt: now + Math.max(30_000, args.leaseMs ?? 5 * 60_000),
      claimedAt: now,
      updatedAt: now,
    });
  } else {
    await ctx.db.insert("collectorAccountLeases", {
      integrationId: integration._id,
      collectorAccountId: account._id,
      workerId: args.workerId,
      fencingToken,
      state: "active",
      claimedAt: now,
      expiresAt: now + Math.max(30_000, args.leaseMs ?? 5 * 60_000),
      updatedAt: now,
    });
  }
}

function claimedAssignment(
  { account, fleet }: ClaimContext,
  integration: Integration,
  subject: ReturnType<typeof readCollectionSubject>,
  observationPolicy: Policy,
  fencingToken: number,
  state: Integration["state"],
) {
  return {
    integrationId: integration._id,
    epochStartedAt: integration.telemetryEpochStartedAt ?? integration.createdAt,
    collectionMode: subject.kind,
    publicationPolicy: integration.publicationPolicy ?? "managed_categories",
    ...(integration.statisticsAdmission && subject.kind === "automatic"
      ? {
          statisticsAdmission: {
            admissionAt: integration.statisticsAdmission.authorizedAt,
            joinPolicy: integration.statisticsAdmission.joinPolicy,
            revoked: integration.statisticsAdmission.revokedAt !== undefined,
          },
        }
      : {}),
    ...(subject.kind === "managed"
      ? {
          namedMembershipCollectionEnabled: integration.namedMembershipCollectionEnabled ?? true,
          enabledFeatures: (integration.enabledFeatures ?? ["analytics"]).filter(
            (feature) => feature !== "analytics" || observationPolicy?.decision.kind !== "stopped",
          ),
        }
      : {}),
    vrchatGroupId: integration.vrchatGroupId,
    joinPolicy: integration.joinPolicy,
    groupVisibility: integration.groupVisibility,
    state,
    fencingToken,
    requestsPerMinute: Math.min(
      integration.requestsPerMinute,
      account.requestsPerMinute,
      fleet?.globalRequestsPerMinute ?? Number.POSITIVE_INFINITY,
    ),
  };
}

export const claimDueAssignments = internalMutation({
  args: assignmentArgs,
  handler: async (ctx, args) => {
    const now = args.now ?? Date.now();
    const available = await availableCollector(ctx, args.collectorAccountId, now);
    if (!available) return { assignments: [], destinationWorkDueAt: null };
    const { account, fleet } = available;
    const claim = { account, fleet, args, now };
    const limit = Math.max(1, Math.min(args.limit ?? 10, 50));
    const due = await dueIntegrations(ctx, claim);
    const claimed = [];
    for (const integration of due) {
      if (claimed.length >= limit) break;
      const assignment = await claimIntegration(ctx, integration, claim);
      if (assignment) claimed.push(assignment);
    }
    return { assignments: claimed, destinationWorkDueAt: fleet?.destinationWorkDueAt ?? null };
  },
});

export const assertWorkerTargetOperation = internalQuery({
  args: { integrationId: v.id("communityVrchatIntegrations"), operation: v.string() },
  handler: async (ctx, args) => {
    const integration = await ctx.db.get(args.integrationId);
    if (!integration) throw new Error("Integration unavailable.");
    assertAutomaticOperationAllowed({
      collectionMode: readCollectionSubject(integration).kind,
      operation: args.operation,
    });
    return null;
  },
});

export const recordAutomaticAdmissionRequired = internalMutation({
  args: {
    integrationId: v.id("communityVrchatIntegrations"),
    collectorAccountId: v.id("collectorAccounts"),
    workerId: v.string(),
    workerKeyHash: v.string(),
    fencingToken: v.number(),
    epochStartedAt: v.number(),
    reason: v.union(v.literal("request"), v.literal("invite"), v.literal("private"), v.literal("invalid")),
    now: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const now = args.now ?? Date.now();
    if (!(await authorizedCollector(ctx.db, args))) throw new Error("Unauthorized automatic admission worker.");
    await assertLease(ctx, args.integrationId, args.collectorAccountId, args.workerId, args.fencingToken, now);
    const integration = await ctx.db.get(args.integrationId);
    if (
      !integration ||
      readCollectionSubject(integration).kind !== "automatic" ||
      integration.killSwitchEnabled ||
      args.epochStartedAt !== (integration.telemetryEpochStartedAt ?? integration.createdAt)
    )
      throw new Error("Automatic admission is stale or unavailable.");
    return applyAdmissionRequired(ctx, { integrationId: args.integrationId, reason: args.reason, now });
  },
});

export async function stopAutomaticCollection(
  ctx: MutationCtx,
  integration: Doc<"communityVrchatIntegrations">,
  now: number,
) {
  const policy = await groupRegistry(ctx.db, integration.vrchatGroupId);
  if (policy?.integrationId !== integration._id) throw new Error("Automatic collection policy unavailable.");
  await ctx.db.patch(policy._id, {
    decision: { kind: "stopped", reason: "provider_membership_lost", actor: "provider", at: now },
    queuedAdmission: undefined,
    updatedAt: now,
  });
  await ctx.db.patch(integration._id, {
    state: "disconnecting",
    nextPollAt: now,
    leaseGeneration: integration.leaseGeneration + 1,
    updatedAt: now,
  });
  await transitionCoverage(
    ctx,
    integration._id,
    "unknown",
    now,
    "first_party",
    "automatic_group_aggregates_v1",
    "provider_membership_lost",
  );
  await audit(ctx, {
    integrationId: integration._id,
    action: "automatic_collection.stopped",
    result: "provider_membership_lost",
    now,
  });
}

export async function releaseCollection(
  ctx: MutationCtx,
  integration: Doc<"communityVrchatIntegrations">,
  now: number,
  unassign: boolean,
) {
  if (unassign && integration.assignedCollectorAccountId) {
    const account = await ctx.db.get(integration.assignedCollectorAccountId);
    if (account)
      await ctx.db.patch(account._id, {
        assignedGroupCount: Math.max(0, account.assignedGroupCount - 1),
        updatedAt: now,
      });
  }
  const lease = await activeLeaseForIntegration(ctx, integration._id);
  if (lease) await ctx.db.patch(lease._id, { state: "released", releasedAt: now, updatedAt: now });
}

async function finishAdmissionCleanup(ctx: MutationCtx, integration: Doc<"communityVrchatIntegrations">, now: number) {
  const grant = integration.statisticsAdmission;
  if (!grant || grant.revokedAt === undefined) return;
  const managed = readCollectionSubject(integration).kind === "managed";
  await releaseCollection(ctx, integration, now, !managed);
  await ctx.db.patch(integration._id, {
    statisticsAdmission: { ...grant, phase: "cancelled", revokedAt: grant.revokedAt },
    statisticsAdmissionInspection: undefined,
    ...(!managed
      ? {
          state: "disconnected" as const,
          assignedCollectorAccountId: undefined,
          nextPollAt: undefined,
          disconnectedAt: now,
        }
      : {}),
    updatedAt: now,
  });
  await audit(ctx, {
    integrationId: integration._id,
    action: "statistics_admission.cleanup",
    result: managed ? "managed_preserved" : "complete",
    now,
  });
}

const inspectionArgs = {
  integrationId: v.id("communityVrchatIntegrations"),
  collectorAccountId: v.id("collectorAccounts"),
  workerId: v.string(),
  fencingToken: v.number(),
  admissionAt: v.number(),
  membership: v.union(
    v.literal("member"),
    v.literal("requested"),
    v.literal("invited"),
    v.literal("absent"),
    v.literal("banned"),
  ),
  visibility: vrchatGroupVisibilityValidator,
  joinPolicy: vrchatGroupJoinPolicyValidator,
};
type InspectionArgs = ObjectType<typeof inspectionArgs>;

async function inspectionAvailable(ctx: MutationCtx, args: InspectionArgs, row: Integration, now: number) {
  const { account, fleet } = await collectorContext(ctx.db, args.collectorAccountId);
  if (
    !account ||
    account.state !== "ready" ||
    account.killSwitchEnabled ||
    row.killSwitchEnabled ||
    fleet?.killSwitchEnabled ||
    (account.cooldownUntil ?? 0) > now
  )
    return false;
  return true;
}

function checkedAdmission(grant: StatisticsAdmission, args: InspectionArgs, now: number) {
  let next: StatisticsAdmission = { ...grant, lastCheckedAt: now };
  if (grant.membershipOrigin === "unknown" && ["member", "requested"].includes(args.membership))
    next = { ...next, membershipOrigin: "preexisting" };
  if (
    grant.operation &&
    ["request", "accept_invite"].includes(grant.operation.kind) &&
    (args.membership === "member" || (grant.operation.kind === "request" && args.membership === "requested"))
  )
    next =
      next.joinPolicy === "request"
        ? { ...next, operation: { kind: "request", startedAt: grant.operation.startedAt, outcome: "confirmed" } }
        : { ...next, operation: { kind: "accept_invite", startedAt: grant.operation.startedAt, outcome: "confirmed" } };
  return next;
}

function applyInspection(row: Integration, args: InspectionArgs, grant: StatisticsAdmission): StatisticsAdmission {
  if (args.visibility !== "public" || args.joinPolicy !== grant.joinPolicy) return { ...grant, phase: "paused" };
  if (
    args.membership === "banned" ||
    (args.membership === "absent" &&
      (grant.phase === "active" || row.statisticsAdmissionInspection?.membership === "requested"))
  )
    return { ...grant, phase: "ended" };
  if (args.membership === "member") return { ...grant, phase: "active" };
  return grant;
}

function inspectedState(args: InspectionArgs, grant: StatisticsAdmission, cleanup: boolean): Integration["state"] {
  if (cleanup) return "disconnecting";
  if (grant.phase === "paused" || grant.phase === "ended") return "degraded";
  if (args.membership === "member") return "active";
  if (args.membership === "requested") return "awaiting_approval";
  if (args.membership === "invited" || grant.joinPolicy === "invite") return "awaiting_invite";
  return "connecting";
}

async function inspectionResult(
  ctx: MutationCtx,
  args: InspectionArgs,
  row: Integration,
  grant: StatisticsAdmission,
  now: number,
) {
  const cleanup = cleanupAdmissionMatches(row, args.admissionAt, args.collectorAccountId);
  const inspectOnly = inspectionOnlyAdmissionMatches(row, args.admissionAt, args.collectorAccountId);
  if (
    !cleanup &&
    ((!inspectOnly && !admissionMatches(row, args.admissionAt, args.collectorAccountId)) ||
      row.state === "disconnecting")
  )
    return null;
  let next = checkedAdmission(grant, args, now);
  if (cleanup) {
    if (
      readCollectionSubject(row).kind === "managed" ||
      next.membershipOrigin === "preexisting" ||
      (next.membershipOrigin === "unknown" && !next.operation)
    ) {
      await finishAdmissionCleanup(ctx, { ...row, statisticsAdmission: next }, now);
      return null;
    }
    // An absent read cannot settle a lost or in-flight write, including a leave.
  } else if (!inspectOnly) {
    // Inspection alone never reactivates a paused or ended grant.
    next = applyInspection(row, args, next);
  }
  return { cleanup, next };
}

export const recordStatisticsAdmissionInspection = internalMutation({
  args: inspectionArgs,
  returns: v.object({ accepted: v.boolean() }),
  handler: async (ctx, args) => {
    const now = Date.now();
    await assertLease(ctx, args.integrationId, args.collectorAccountId, args.workerId, args.fencingToken, now);
    const row = await ctx.db.get(args.integrationId);
    if (!row?.statisticsAdmission || !(await explicitWorkerCapable(ctx, args.collectorAccountId, args.workerId, now)))
      return { accepted: false };
    if (!(await inspectionAvailable(ctx, args, row, now))) return { accepted: false };
    const inspected = await inspectionResult(ctx, args, row, row.statisticsAdmission, now);
    if (!inspected) return { accepted: false };
    const { next, cleanup } = inspected;
    const state = inspectedState(args, next, cleanup);
    await ctx.db.patch(row._id, {
      statisticsAdmission: next,
      statisticsAdmissionInspection: {
        admissionAt: args.admissionAt,
        fencingToken: args.fencingToken,
        observedAt: now,
        membership: args.membership,
      },
      ...(next.phase === "pending" && args.membership !== "member"
        ? { consecutiveFailures: 0, backoffUntil: undefined }
        : {}),
      groupVisibility: args.visibility,
      joinPolicy: args.joinPolicy,
      state,
      nextPollAt: now + 180_000,
      updatedAt: now,
    });
    await audit(ctx, {
      integrationId: row._id,
      workerId: args.workerId,
      action: "statistics_admission.inspection",
      result: args.membership,
      now,
    });
    return { accepted: cleanup || next.phase === "active" || next.phase === "pending" };
  },
});

export const recordStatisticsAdmissionCleanup = internalMutation({
  args: {
    integrationId: v.id("communityVrchatIntegrations"),
    collectorAccountId: v.id("collectorAccounts"),
    workerId: v.string(),
    fencingToken: v.number(),
    admissionAt: v.number(),
  },
  returns: v.object({ accepted: v.boolean() }),
  handler: async (ctx, args) => {
    const now = Date.now();
    await assertLease(ctx, args.integrationId, args.collectorAccountId, args.workerId, args.fencingToken, now);
    const row = await ctx.db.get(args.integrationId);
    if (
      !row ||
      !cleanupAdmissionMatches(row, args.admissionAt, args.collectorAccountId) ||
      !(await explicitWorkerCapable(ctx, args.collectorAccountId, args.workerId, now)) ||
      row.statisticsAdmission?.membershipOrigin !== "admission" ||
      row.statisticsAdmission.operation?.kind !== "leave"
    )
      return { accepted: false };
    await finishAdmissionCleanup(
      ctx,
      {
        ...row,
        statisticsAdmission: {
          ...row.statisticsAdmission,
          operation: { kind: "leave", startedAt: row.statisticsAdmission.operation.startedAt, outcome: "confirmed" },
        },
      },
      now,
    );
    return { accepted: true };
  },
});

export const deferAssignment = internalMutation({
  args: {
    integrationId: v.id("communityVrchatIntegrations"),
    collectorAccountId: v.id("collectorAccounts"),
    workerId: v.string(),
    fencingToken: v.number(),
    nextPollAt: v.number(),
    now: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const now = args.now ?? Date.now();
    await assertLease(ctx, args.integrationId, args.collectorAccountId, args.workerId, args.fencingToken, now);
    const integration = await ctx.db.get(args.integrationId);
    if (!integration) throw new Error("Telemetry integration is unavailable.");
    readCollectionSubject(integration);
    await ctx.db.patch(integration._id, {
      nextPollAt: Math.max(now + 1_000, Math.min(args.nextPollAt, now + 5 * 60_000)),
      updatedAt: now,
    });
  },
});

export const releaseLease = internalMutation({
  args: {
    integrationId: v.id("communityVrchatIntegrations"),
    collectorAccountId: v.id("collectorAccounts"),
    workerId: v.string(),
    fencingToken: v.number(),
    now: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const now = args.now ?? Date.now();
    const lease = await assertLease(
      ctx,
      args.integrationId,
      args.collectorAccountId,
      args.workerId,
      args.fencingToken,
      now,
    );
    await ctx.db.patch(lease._id, { state: "released", releasedAt: now, updatedAt: now });
    const integration = await ctx.db.get(args.integrationId);
    if (integration && ["active", "degraded"].includes(integration.state)) {
      const [pendingOperation, pendingRead] = await Promise.all([
        ctx.db
          .query("clubOperations")
          .withIndex("by_integration_state_readyAt", (q) =>
            q.eq("integrationId", integration._id).eq("state", "pending"),
          )
          .first(),
        ctx.db
          .query("clubProviderReadRequests")
          .withIndex("by_integration_state_createdAt", (q) =>
            q.eq("integrationId", integration._id).eq("state", "pending"),
          )
          .first(),
      ]);
      const nextWorkAt = Math.min(pendingOperation?.readyAt ?? Infinity, pendingRead ? now : Infinity);
      if (Number.isFinite(nextWorkAt) && nextWorkAt < (integration.nextPollAt ?? Infinity)) {
        readCollectionSubject(integration);
        await ctx.db.patch(integration._id, { nextPollAt: Math.max(now, nextWorkAt), updatedAt: now });
      }
    }
  },
});
