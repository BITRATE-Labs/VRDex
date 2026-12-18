import type { Id } from "./_generated/dataModel";
import { internalMutation, type MutationCtx } from "./_generated/server";
import { automaticAdmissionEnabled, readCollectionSubject } from "./_groupObservationPolicy";
import {
  accountHasAdmissionCapacity,
  candidateQuota,
  eligibleReference,
  type Fleet,
  type Integration,
  type Policy,
} from "./groupObservations.references";
import { makeFunctionReference } from "convex/server";
import { v } from "convex/values";

type AdmissionCount = { admitted: number; deferred: number; admissionRequired: number };

type QueueItem = { ctx: MutationCtx; policy: Policy; fleet: Fleet | null; now: number; result: AdmissionCount };

type Assignment = QueueItem & {
  existing: Integration | null;
  automatic: boolean;
  defer: (reason: string, dueAt?: number) => Promise<void>;
};

async function skipAssignment({ ctx, policy, existing, automatic, defer, now }: Assignment) {
  if (automatic && existing?.statisticsAdmission) {
    await ctx.db.patch(policy._id, { queuedAdmission: undefined, updatedAt: now });
    return true;
  }
  if (existing?.killSwitchEnabled) {
    await defer("integration_stopped");
    return true;
  }
  if (
    existing?.assignedCollectorAccountId ||
    (existing && !["disconnected", "connecting", "awaiting_invite", "awaiting_approval"].includes(existing.state))
  ) {
    await ctx.db.patch(policy._id, { queuedAdmission: undefined });
    return true;
  }
  return false;
}

async function deferAutomatic({ ctx, policy, fleet, defer, now }: Assignment) {
  if (!(await eligibleReference(ctx.db, policy.vrchatGroupId, policy.eligibleProfileId))) {
    await ctx.scheduler.runAfter(0, makeFunctionReference<"mutation">("groupObservations:reconcileRegisteredGroup"), {
      vrchatGroupId: policy.vrchatGroupId,
    });
    await defer("references_pending");
    return true;
  }
  const managed = await ctx.db
    .query("communityVrchatIntegrations")
    .withIndex("by_vrchatGroupId", (q) => q.eq("vrchatGroupId", policy.vrchatGroupId))
    .take(101);
  if (managed.length > 100 || managed.some((row) => readCollectionSubject(row).kind === "managed")) {
    await defer("managed_policy");
    return true;
  }
  if (!fleet || !automaticAdmissionEnabled(fleet, policy.vrchatGroupId)) {
    await defer("admission_disabled");
    return true;
  }
  const active = await ctx.db
    .query("communityVrchatIntegrations")
    .withIndex("by_collectionScope_kind_account", (q) =>
      q.eq("collectionScope.kind", "automatic").gt("assignedCollectorAccountId", undefined),
    )
    .take(fleet.automaticEnrollmentLimit!);
  if (active.length >= fleet.automaticEnrollmentLimit!) {
    await defer("automatic_limit");
    return true;
  }
  if (policy.candidateCountedAt === undefined) {
    const quota = await candidateQuota(ctx, policy.candidateContributorId, now);
    if (!quota.allowed) {
      await defer("contributor_limit", quota.dueAt);
      return true;
    }
    await ctx.db.patch(policy._id, { candidateCountedAt: now });
  }
  return false;
}

async function assignAccount({ ctx, policy, existing, automatic, defer, fleet, now, result }: Assignment) {
  if (fleet?.killSwitchEnabled) {
    await defer("fleet_stopped");
    return;
  }
  const accounts = await ctx.db
    .query("collectorAccounts")
    .withIndex("by_state_assignedGroupCount", (q) => q.eq("state", "ready"))
    .take(100);
  const account = accounts.find((row) => accountHasAdmissionCapacity(row, now));
  if (!account) {
    await defer("capacity");
    return;
  }
  const integrationId = existing?._id ?? (await createAutomaticIntegration(ctx, policy.vrchatGroupId, "unknown", now));
  await ctx.db.patch(integrationId, {
    assignedCollectorAccountId: account._id,
    state: !automatic && existing?.joinPolicy === "invite" ? "awaiting_invite" : "connecting",
    nextPollAt: now,
    telemetryEpochStartedAt: existing?.telemetryEpochStartedAt ?? existing?.createdAt ?? now,
    disconnectedAt: undefined,
    updatedAt: now,
  });
  await ctx.db.patch(account._id, { assignedGroupCount: account.assignedGroupCount + 1, updatedAt: now });
  await ctx.db.patch(policy._id, { integrationId, queuedAdmission: undefined, updatedAt: now });
  result.admitted++;
}

async function processCandidate(item: QueueItem) {
  const { ctx, policy, now, result } = item;
  const defer = async (reason: string, dueAt = now + 60_000) => {
    result.deferred++;
    await ctx.db.patch(policy._id, { queuedAdmission: { ...policy.queuedAdmission!, dueAt, reason }, updatedAt: now });
  };
  if (policy.decision.kind !== "enabled" || policy.admissionRequired) {
    await ctx.db.patch(policy._id, { queuedAdmission: undefined });
    if (policy.admissionRequired) result.admissionRequired++;
    return;
  }
  const automatic = policy.queuedAdmission!.priority === "automatic";
  const existing = policy.integrationId ? await ctx.db.get(policy.integrationId) : null;
  const assignment = { ...item, existing, automatic, defer };
  if (await skipAssignment(assignment)) return;
  if (automatic) {
    if (await deferAutomatic(assignment)) return;
  } else if (!existing || readCollectionSubject(existing).kind !== "managed") {
    await defer("managed_assignment_missing");
    return;
  }
  await assignAccount(assignment);
}

export const admitQueued = internalMutation({
  returns: v.object({ admitted: v.number(), deferred: v.number(), admissionRequired: v.number() }),
  args: { now: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const now = args.now ?? Date.now();
    const result = { admitted: 0, deferred: 0, admissionRequired: 0 };
    const fleet = await ctx.db
      .query("collectorFleetSettings")
      .withIndex("by_key", (q) => q.eq("key", "global"))
      .unique();
    const queued = [];
    for (const priority of ["managed", "automatic"] as const) {
      const rows = await ctx.db
        .query("vrchatGroupObservationPolicies")
        .withIndex("by_queue_priority_dueAt", (q) =>
          q.eq("queuedAdmission.priority", priority).lte("queuedAdmission.dueAt", now),
        )
        .take(50 - queued.length);
      queued.push(...rows);
      if (queued.length === 50) break;
    }
    for (const policy of queued) {
      await processCandidate({ ctx, policy, now, fleet, result });
    }
    return result;
  },
});

/** Called only for a provider-confirmed ineligible target before any join. */
export const recordAdmissionRequired = internalMutation({
  returns: v.boolean(),
  args: {
    integrationId: v.id("communityVrchatIntegrations"),
    reason: v.union(v.literal("request"), v.literal("invite"), v.literal("private"), v.literal("invalid")),
    now: v.optional(v.number()),
  },
  handler: applyAdmissionRequired,
});

export async function applyAdmissionRequired(
  ctx: MutationCtx,
  args: {
    integrationId: Id<"communityVrchatIntegrations">;
    reason: "request" | "invite" | "private" | "invalid";
    now?: number;
  },
) {
  const now = args.now ?? Date.now();
  const integration = await ctx.db.get(args.integrationId);
  if (
    !integration ||
    readCollectionSubject(integration).kind !== "automatic" ||
    integration.state !== "connecting" ||
    integration.lastSuccessfulObservationAt !== undefined ||
    integration.automaticAdmissionAttempt
  )
    return false;
  const policy = await ctx.db
    .query("vrchatGroupObservationPolicies")
    .withIndex("by_vrchatGroupId", (q) => q.eq("vrchatGroupId", integration.vrchatGroupId))
    .unique();
  if (policy?.integrationId !== integration._id) return false;
  const account = integration.assignedCollectorAccountId
    ? await ctx.db.get(integration.assignedCollectorAccountId)
    : null;
  if (account)
    await ctx.db.patch(account._id, {
      assignedGroupCount: Math.max(0, account.assignedGroupCount - 1),
      updatedAt: now,
    });
  await ctx.db.patch(integration._id, {
    state: "blocked",
    assignedCollectorAccountId: undefined,
    nextPollAt: undefined,
    leaseGeneration: integration.leaseGeneration + 1,
    updatedAt: now,
  });
  await ctx.db.patch(policy._id, { admissionRequired: true, queuedAdmission: undefined, updatedAt: now });
  await ctx.db.insert("communityTelemetryAuditEvents", {
    integrationId: integration._id,
    action: "automatic_admission.required",
    result: args.reason,
    createdAt: now,
  });
  return true;
}

/** Internal operations access is required; override only this already-attributed candidate. */
export const overrideCandidateLimit = internalMutation({
  returns: v.boolean(),
  args: { vrchatGroupId: v.string(), reason: v.string(), now: v.optional(v.number()) },
  handler: async (ctx, args) => {
    if (!args.reason.trim() || args.reason.length > 200) throw new Error("An audit reason is required.");
    const now = args.now ?? Date.now();
    const policy = await ctx.db
      .query("vrchatGroupObservationPolicies")
      .withIndex("by_vrchatGroupId", (q) => q.eq("vrchatGroupId", args.vrchatGroupId))
      .unique();
    if (
      !policy?.queuedAdmission ||
      policy.queuedAdmission.reason !== "contributor_limit" ||
      policy.decision.kind !== "enabled"
    )
      return false;
    await ctx.db.patch(policy._id, {
      candidateCountedAt: now,
      queuedAdmission: { ...policy.queuedAdmission, dueAt: now, reason: undefined },
      updatedAt: now,
    });
    await ctx.db.insert("communityTelemetryAuditEvents", {
      action: "automatic_admission.quota_override",
      result: "overridden",
      detail: `${args.vrchatGroupId}: ${args.reason.trim()}`,
      createdAt: now,
    });
    return true;
  },
});

export function createAutomaticIntegration(
  ctx: MutationCtx,
  vrchatGroupId: string,
  joinPolicy: "request" | "invite" | "unknown",
  now: number,
) {
  return ctx.db.insert("communityVrchatIntegrations", {
    collectionScope: { kind: "automatic" },
    publicationPolicy: "automatic_aggregate",
    enabledFeatures: ["analytics"],
    namedMembershipCollectionEnabled: false,
    vrchatGroupId,
    groupVisibility: joinPolicy === "unknown" ? "unknown" : "public",
    joinPolicy,
    state: "connecting",
    killSwitchEnabled: false,
    requestsPerMinute: 4,
    leaseGeneration: 0,
    publicMetrics: {
      currentPopulation: true,
      populationHistory: true,
      groupMemberCount: true,
      groupMemberGrowth: true,
      eventRecaps: false,
    },
    consecutiveFailures: 0,
    createdAt: now,
    updatedAt: now,
  });
}
