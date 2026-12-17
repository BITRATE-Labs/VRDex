import { createAutomaticIntegration } from "./groupObservations.queue";
import { getAccountFeatureAccess } from "./_accountFeatures";
import { activeBrowserSessionOrNull, requireActiveBrowserSessionSubject } from "./_browserSessionAuthority";
import { CURRENT_FRESHNESS_MS } from "./_communityTelemetry";
import { requireControlProof } from "./_externalControl";
import type { Doc } from "./_generated/dataModel";
import { internalMutation, mutation, query, type MutationCtx } from "./_generated/server";
import { admissionMatches, statisticsAdmissionViewValidator } from "./_groupAdmission";
import { readPublicGroupId } from "./_groupObservationPolicy";
import { syncDestinationQueue } from "./_profileLinkDestinationCache";
import { seedImportAuthSubjectValidator } from "./_seedImportValidators";
import { normalizeVrchatTargetId } from "./_vrchatIdentity";
import { changeObservationDecision, revokeStatisticsAdmission } from "./groupObservations.decisions";
import { eligibleReference } from "./groupObservations.references";
import { statisticsAdmissionPreview } from "./groupObservations.statistics";
import { type ObjectType, v } from "convex/values";

export { reconcileStoppedIntegration } from "./groupObservations.decisions";
export {
  statisticsAdmissionDiagnostics,
  hasAutomaticEnrollmentBacklog,
  refreshAdmissionMonitoring,
} from "./groupObservations.monitoring";
export { scheduleGroupReconciliation } from "./groupObservations.scheduling";
export {
  reconcileProfile,
  reconcilePage,
  reconcileDestination,
  reconcileRegistryPage,
  reconcileRegisteredGroup,
  scanReferences,
} from "./groupObservations.reconciliation";
export {
  admitQueued,
  recordAdmissionRequired,
  applyAdmissionRequired,
  overrideCandidateLimit,
} from "./groupObservations.queue";

async function requireStatisticsAdmin(ctx: MutationCtx) {
  const session = await requireActiveBrowserSessionSubject(ctx);
  if (!(await getAccountFeatureAccess(ctx.db, session.userId)).superAdmin)
    throw new Error("Super-admin access is required.");
  return session;
}

export const getStatisticsAdmission = query({
  args: { profileId: v.id("profiles") },
  returns: v.union(v.null(), statisticsAdmissionViewValidator),
  handler: async (ctx, args) => {
    const session = await activeBrowserSessionOrNull(ctx);
    if (!session || !(await getAccountFeatureAccess(ctx.db, session.userId)).superAdmin) return null;
    return statisticsAdmissionPreview(ctx.db, args.profileId, Date.now());
  },
});

function metadataIsCurrent(destination: Doc<"profileLinkDestinations">, now: number) {
  return (
    destination.workDueAt !== undefined ||
    (destination.leaseExpiresAt ?? 0) > now ||
    (destination.retryEligibleAt ?? 0) > now ||
    (destination.observedAt !== undefined && now - destination.observedAt <= CURRENT_FRESHNESS_MS)
  );
}

export const refreshStatisticsMetadata = mutation({
  args: { profileId: v.id("profiles") },
  returns: v.null(),
  handler: async (ctx, args) => {
    await requireStatisticsAdmin(ctx);
    const profile = await ctx.db.get(args.profileId);
    const group = await readPublicGroupId(ctx.db, args.profileId);
    const key = profile?.primaryGroupReference?.key;
    if (!group || !key || !(await eligibleReference(ctx.db, group, args.profileId)))
      throw new Error("Public primary group required.");
    const destination = await ctx.db
      .query("profileLinkDestinations")
      .withIndex("by_key", (q) => q.eq("key", key))
      .unique();
    if (!destination || destination.kind !== "vrchat_group" || destination.entityId !== group)
      throw new Error("Public primary group required.");
    const now = Date.now();
    if (metadataIsCurrent(destination, now)) return null;
    await ctx.db.patch(destination._id, { workDueAt: now });
    await syncDestinationQueue(ctx, "vrchat", now);
    return null;
  },
});

const admissionArgs = {
  profileId: v.id("profiles"),
  expectedVrchatGroupId: v.string(),
  expectedCollectorAccountId: v.id("collectorAccounts"),
  expectedMetadataObservedAt: v.number(),
  reason: v.string(),
};

type AdmissionRequest = ObjectType<typeof admissionArgs>;

async function admissionView(ctx: MutationCtx, args: AdmissionRequest, now: number) {
  const reason = args.reason.trim();
  if (!reason || reason.length > 500) throw new Error("Admission reason must contain 1 to 500 characters.");
  const view = await statisticsAdmissionPreview(ctx.db, args.profileId, now);
  if (
    !view.eligible ||
    !view.bot ||
    view.vrchatGroupId !== args.expectedVrchatGroupId ||
    view.bot.collectorAccountId !== args.expectedCollectorAccountId ||
    view.metadataObservedAt !== args.expectedMetadataObservedAt
  )
    throw new Error(`Refresh required: ${view.blockReason ?? "preview_changed"}.`);
  return { view, reason };
}

function nextAdmissionTime(existing: Doc<"communityVrchatIntegrations"> | null, now: number) {
  return Math.max(
    now,
    (existing?.statisticsAdmission?.authorizedAt ?? 0) + 1,
    (existing?.telemetryEpochStartedAt ?? 0) + 1,
  );
}
export const admitStatistics = mutation({
  args: admissionArgs,
  returns: v.object({ integrationId: v.id("communityVrchatIntegrations"), admissionAt: v.number() }),
  handler: async (ctx, args) => {
    const { subject } = await requireStatisticsAdmin(ctx);
    const now = Date.now();
    const { view, reason } = await admissionView(ctx, args, now);
    const existing = view.integrationId ? await ctx.db.get(view.integrationId) : null;
    if (
      existing?.statisticsAdmission &&
      admissionMatches(existing, existing.statisticsAdmission.authorizedAt, args.expectedCollectorAccountId)
    )
      return { integrationId: existing._id, admissionAt: existing.statisticsAdmission.authorizedAt };
    const account = await ctx.db.get(args.expectedCollectorAccountId);
    if (!account) throw new Error("Refresh required: account unavailable.");
    const admissionAt = nextAdmissionTime(existing, now);
    const joinPolicy = view.groupMetadata?.joinPolicy;
    if (joinPolicy !== "request" && joinPolicy !== "invite") throw new Error("Refresh required: join policy changed.");
    const integrationId =
      existing?._id ?? (await createAutomaticIntegration(ctx, args.expectedVrchatGroupId, joinPolicy, now));
    await ctx.db.patch(integrationId, {
      statisticsAdmission: {
        authorizedAt: admissionAt,
        actor: subject,
        reason,
        collectorAccountId: account._id,
        joinPolicy,
        epochStartedAt: admissionAt,
        phase: "pending",
        membershipOrigin: "unknown",
      },
      collectionScope: { kind: "automatic" },
      publicationPolicy: "automatic_aggregate",
      enabledFeatures: ["analytics"],
      namedMembershipCollectionEnabled: false,
      assignedCollectorAccountId: account._id,
      groupVisibility: "public",
      joinPolicy,
      state: "connecting",
      telemetryEpochStartedAt: admissionAt,
      nextPollAt: now,
      disconnectedAt: undefined,
      backoffUntil: undefined,
      automaticAdmissionAttempt: undefined,
      updatedAt: now,
    });
    await ctx.db.patch(account._id, { assignedGroupCount: account.assignedGroupCount + 1, updatedAt: now });
    const policy = await ctx.db
      .query("vrchatGroupObservationPolicies")
      .withIndex("by_vrchatGroupId", (q) => q.eq("vrchatGroupId", args.expectedVrchatGroupId))
      .unique();
    if (policy)
      await ctx.db.patch(policy._id, {
        integrationId,
        eligibleProfileId: args.profileId,
        queuedAdmission: undefined,
        publicHistoryStartAt: admissionAt,
        updatedAt: now,
      });
    else
      await ctx.db.insert("vrchatGroupObservationPolicies", {
        vrchatGroupId: args.expectedVrchatGroupId,
        integrationId,
        eligibleProfileId: args.profileId,
        decision: { kind: "enabled", at: now },
        publicHistoryStartAt: admissionAt,
        createdAt: now,
        updatedAt: now,
      });
    await ctx.db.insert("communityTelemetryAuditEvents", {
      integrationId,
      actor: subject,
      action: "statistics_admission.authorize",
      result: "pending",
      detail: reason,
      createdAt: now,
    });
    return { integrationId, admissionAt };
  },
});

export const cancelStatisticsAdmission = mutation({
  args: { integrationId: v.id("communityVrchatIntegrations"), admissionAt: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { subject } = await requireStatisticsAdmin(ctx);
    const now = Date.now();
    const row = await ctx.db.get(args.integrationId);
    const grant = row?.statisticsAdmission;
    if (!row || !grant || grant.authorizedAt !== args.admissionAt || grant.revokedAt !== undefined) return null;
    await revokeStatisticsAdmission(ctx, row, now);
    await ctx.db.insert("communityTelemetryAuditEvents", {
      integrationId: row._id,
      actor: subject,
      action: "statistics_admission.cancel",
      result: "revoked",
      createdAt: now,
    });
    return null;
  },
});

export const checkStatisticsAdmission = mutation({
  args: { integrationId: v.id("communityVrchatIntegrations"), admissionAt: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    await requireStatisticsAdmin(ctx);
    const row = await ctx.db.get(args.integrationId);
    const grant = row?.statisticsAdmission;
    if (
      !row ||
      !grant ||
      grant.authorizedAt !== args.admissionAt ||
      grant.phase === "cancelled" ||
      !row.assignedCollectorAccountId
    )
      return null;
    const account = await ctx.db.get(row.assignedCollectorAccountId);
    const now = Date.now();
    await ctx.db.patch(row._id, {
      nextPollAt: Math.max(
        now,
        row.backoffUntil ?? 0,
        account?.cooldownUntil ?? 0,
        (row.lastClaimedAt ?? 0) + 60000,
        (row.lastAttemptAt ?? 0) + 60000,
      ),
      updatedAt: now,
    });
    return null;
  },
});

function groupId(value: string) {
  const id = normalizeVrchatTargetId(value, "vrchat_group");
  if (!id) throw new Error("VRChat group ID is invalid.");
  return id;
}

export const setObservationDecision = mutation({
  args: {
    vrchatGroupId: v.string(),
    decision: v.union(v.literal("stop"), v.literal("resume")),
    republishRetainedHistory: v.optional(v.boolean()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { userId, subject } = await requireActiveBrowserSessionSubject(ctx);
    const vrchatGroupId = groupId(args.vrchatGroupId);
    if (args.decision === "stop" && args.republishRetainedHistory !== undefined)
      throw new Error("Retained history is only available when resuming.");
    const moderation = (await getAccountFeatureAccess(ctx.db, userId)).superAdmin;
    if (!moderation) await requireControlProof(ctx.db, userId, "vrchat_group", vrchatGroupId, "manager");
    return changeObservationDecision(ctx, {
      ...args,
      vrchatGroupId,
      actor: moderation ? "moderation" : "verified_operator",
      subject,
      reason: moderation ? "moderation" : "operator_request",
    });
  },
});

export const pauseObservation = internalMutation({
  args: { vrchatGroupId: v.string(), reason: v.string(), actor: seedImportAuthSubjectValidator },
  returns: v.null(),
  handler: async (ctx, args) => {
    const reason = args.reason.trim();
    if (!reason || reason.length > 500) throw new Error("A bounded moderation reason is required.");
    return changeObservationDecision(ctx, {
      vrchatGroupId: groupId(args.vrchatGroupId),
      decision: "stop",
      actor: "moderation",
      subject: args.actor,
      reason,
    });
  },
});

export const getObservationDecision = query({
  args: { vrchatGroupId: v.string() },
  returns: v.object({ stopped: v.boolean(), canManage: v.boolean() }),
  handler: async (ctx, args) => {
    const { userId } = await requireActiveBrowserSessionSubject(ctx);
    const vrchatGroupId = groupId(args.vrchatGroupId);
    let canManage = (await getAccountFeatureAccess(ctx.db, userId)).superAdmin;
    if (!canManage) {
      try {
        await requireControlProof(ctx.db, userId, "vrchat_group", vrchatGroupId, "manager");
        canManage = true;
      } catch {
        /* The mutation repeats the exact proof check before changing policy. */
      }
    }
    const registry = await ctx.db
      .query("vrchatGroupObservationPolicies")
      .withIndex("by_vrchatGroupId", (q) => q.eq("vrchatGroupId", vrchatGroupId))
      .unique();
    return { stopped: registry?.decision.kind === "stopped", canManage };
  },
});
