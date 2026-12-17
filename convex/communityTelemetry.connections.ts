import { requireActiveBrowserSessionSubject } from "./_browserSessionAuthority";
import { readClubVisibility, resolveClubActor } from "./_clubAccess";
import { LEGACY_CATEGORY_MAP } from "./_clubModel";
import { transitionCoverage } from "./_collectionCoverage";
import {
  DEFAULT_PUBLIC_TELEMETRY_SETTINGS,
  telemetryIntegrationStateValidator,
  vrchatGroupJoinPolicyValidator,
  vrchatGroupVisibilityValidator,
} from "./_communityTelemetry";
import { requireControlProof } from "./_externalControl";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, mutation, type MutationCtx } from "./_generated/server";
import { readCollectionSubject, readManagedIntegration, saveManagedPublicationChoice } from "./_groupObservationPolicy";
import { normalizeVrchatTargetId } from "./_vrchatIdentity";
import { rejectConnectionOperations } from "./clubOperations";
import { releaseCollection, stopAutomaticCollection } from "./communityTelemetry.assignments";
import {
  activeLeaseForIntegration,
  assertLease,
  audit,
  chooseCollectorAccount,
  publicMetricValidator,
  requireCommunityCapability,
} from "./communityTelemetry.policy";
import { v, type ObjectType } from "convex/values";

const connectArgs = {
  communitySlug: v.string(),
  vrchatGroupId: v.string(),
  groupVisibility: vrchatGroupVisibilityValidator,
  joinPolicy: vrchatGroupJoinPolicyValidator,
};
type Integration = Doc<"communityVrchatIntegrations">;
type Registry = Doc<"vrchatGroupObservationPolicies">;
type Connection = {
  args: ObjectType<typeof connectArgs>;
  profile: Doc<"profiles">;
  actor: Awaited<ReturnType<typeof requireCommunityCapability>>;
  vrchatGroupId: string;
  duplicates: Integration[];
  now: number;
};

async function requireAdoptionAuthority(
  ctx: MutationCtx,
  { profile, vrchatGroupId, duplicates, now }: Connection,
  automatic: Integration,
) {
  if (
    automatic.statisticsAdmission?.operation?.kind === "leave" &&
    automatic.statisticsAdmission.operation.outcome === "uncertain"
  )
    throw new Error("Membership cleanup must be reconciled before adoption.");
  const { userId } = await requireActiveBrowserSessionSubject(ctx);
  await requireControlProof(ctx.db, userId, "vrchat_group", vrchatGroupId, "manager", now);
  const current = await readManagedIntegration(ctx.db, profile._id);
  if (
    (current && current.state !== "disconnected") ||
    duplicates.some((row) => row._id !== automatic._id && row.state !== "disconnected")
  )
    throw new Error("Group connections require reconciliation.");
}

function admissionRequired(registry: Registry, automatic: Integration) {
  const needsAdmission =
    registry.admissionRequired === true &&
    automatic.state === "blocked" &&
    automatic.lastSuccessfulObservationAt === undefined &&
    !automatic.automaticAdmissionAttempt &&
    !automatic.assignedCollectorAccountId;
  if ((!needsAdmission && !["active", "degraded"].includes(automatic.state)) || automatic.killSwitchEnabled)
    throw new Error("Refresh to continue.");
  return needsAdmission;
}

async function adoptAutomaticGroup(
  ctx: MutationCtx,
  connection: Connection,
  automatic: Integration,
  registry: Registry,
) {
  const { actor, profile, args, now } = connection;
  await requireAdoptionAuthority(ctx, connection, automatic);
  const needsAdmission = admissionRequired(registry, automatic);
  const account = needsAdmission ? await chooseCollectorAccount(ctx) : null;
  await ctx.db.patch(automatic._id, {
    collectionScope: { kind: "managed", communityProfileId: profile._id },
    communityProfileId: profile._id,
    publicationPolicy: needsAdmission ? "managed_categories" : "automatic_aggregate",
    enabledFeatures: ["analytics"],
    namedMembershipCollectionEnabled: false,
    updatedAt: now,
    ...(needsAdmission
      ? {
          state: args.joinPolicy === "invite" ? "awaiting_invite" : "connecting",
          groupVisibility: args.groupVisibility,
          joinPolicy: args.joinPolicy,
          assignedCollectorAccountId: account?._id,
          publicMetrics: { ...DEFAULT_PUBLIC_TELEMETRY_SETTINGS },
          nextPollAt: now,
        }
      : {}),
  });
  if (needsAdmission) {
    if (account)
      await ctx.db.patch(account._id, { assignedGroupCount: account.assignedGroupCount + 1, updatedAt: now });
    await ctx.db.patch(registry._id, {
      admissionRequired: undefined,
      queuedAdmission: account ? undefined : { priority: "managed", queuedAt: now, dueAt: now },
      updatedAt: now,
    });
  }
  await audit(ctx, {
    communityProfileId: profile._id,
    integrationId: automatic._id,
    collectorAccountId: automatic.assignedCollectorAccountId,
    actor,
    action: "integration.adopt",
    result: "automatic_aggregate",
    now,
  });
  return automatic._id;
}

async function connectManagedGroup(
  ctx: MutationCtx,
  { profile, actor, args, vrchatGroupId, duplicates, now }: Connection,
  registry: Registry | null,
) {
  const reusable = duplicates
    .filter((row) => {
      const subject = readCollectionSubject(row);
      return subject.kind === "managed" && subject.communityProfileId === profile._id && row.state === "disconnected";
    })
    .sort((a, b) => b.createdAt - a.createdAt || b._id.localeCompare(a._id))[0];
  const account = await chooseCollectorAccount(ctx);

  const state = args.joinPolicy === "invite" ? "awaiting_invite" : "connecting";
  const values = {
    collectionScope: { kind: "managed", communityProfileId: profile._id },
    publicationPolicy: "managed_categories",
    vrchatGroupId,
    groupVisibility: args.groupVisibility,
    joinPolicy: args.joinPolicy,
    state,
    assignedCollectorAccountId: account?._id,
    killSwitchEnabled: false,
    requestsPerMinute: 4,
    leaseGeneration: reusable?.leaseGeneration ?? 0,
    publicMetrics: { ...DEFAULT_PUBLIC_TELEMETRY_SETTINGS },
    consecutiveFailures: 0,
    lastSuccessfulObservationAt: undefined,
    lastAttemptAt: undefined,
    backoffUntil: undefined,
    nextPollAt: now,
    telemetryEpochStartedAt: now,
    updatedAt: now,
  } as const;
  let integrationId: Id<"communityVrchatIntegrations">;
  if (reusable) {
    await rejectStaleOperations(ctx, reusable);
    await ctx.db.patch(reusable._id, { ...values, disconnectedAt: undefined });
    integrationId = reusable._id;
  } else {
    integrationId = await ctx.db.insert("communityVrchatIntegrations", {
      communityProfileId: profile._id,
      ...values,
      createdAt: now,
    });
  }
  if (account) await ctx.db.patch(account._id, { assignedGroupCount: account.assignedGroupCount + 1, updatedAt: now });
  const registryValues = {
    integrationId,
    queuedAdmission: account ? undefined : { priority: "managed" as const, queuedAt: now, dueAt: now },
    updatedAt: now,
  };
  if (registry) await ctx.db.patch(registry._id, registryValues);
  else
    await ctx.db.insert("vrchatGroupObservationPolicies", {
      ...registryValues,
      vrchatGroupId,
      decision: { kind: "enabled", at: now },
      createdAt: now,
    });
  await audit(ctx, {
    communityProfileId: profile._id,
    integrationId,
    collectorAccountId: account?._id,
    actor,
    action: "integration.connect",
    result: state,
    now,
  });
  return integrationId;
}

async function rejectStaleOperations(ctx: MutationCtx, integration: Integration) {
  for (const state of ["pending", "claimed"] as const)
    await rejectConnectionOperations(ctx, {
      integrationId: integration._id,
      epochStartedAt: integration.telemetryEpochStartedAt ?? integration.createdAt,
      state,
    });
}

async function existingManagedConnection(ctx: MutationCtx, { profile, args, vrchatGroupId, duplicates }: Connection) {
  if (
    duplicates.some((duplicate) => {
      const subject = readCollectionSubject(duplicate);
      return (
        (subject.kind !== "managed" || subject.communityProfileId !== profile._id) && duplicate.state !== "disconnected"
      );
    })
  ) {
    throw new Error("That VRChat group is already connected to another community.");
  }
  const existing = await readManagedIntegration(ctx.db, profile._id);
  if (existing && existing.state !== "disconnected") {
    if (
      existing.state === "disconnecting" ||
      existing.state === "blocked" ||
      existing.vrchatGroupId !== vrchatGroupId ||
      existing.groupVisibility !== args.groupVisibility ||
      existing.joinPolicy !== args.joinPolicy
    ) {
      throw new Error("Refresh to continue.");
    }
    return existing._id;
  }
  return null;
}

async function connectionManager(ctx: MutationCtx, communitySlug: string) {
  const profile = await ctx.db
    .query("profiles")
    .withIndex("by_slug", (q) => q.eq("slug", communitySlug.trim().toLowerCase()))
    .first();
  if (!profile || profile.profileType !== "community") throw new Error("Community profile was not found.");
  const actor = await requireCommunityCapability(ctx, profile._id);
  return { profile, actor };
}

export const connectGroup = mutation({
  args: connectArgs,
  handler: async (ctx, args) => {
    const { profile, actor } = await connectionManager(ctx, args.communitySlug);
    const now = Date.now();
    const vrchatGroupId = normalizeVrchatTargetId(args.vrchatGroupId, "vrchat_group");
    if (!args.vrchatGroupId.trim().startsWith("grp_") || !vrchatGroupId) {
      throw new Error("VRChat group ID is invalid.");
    }
    const duplicates = await ctx.db
      .query("communityVrchatIntegrations")
      .withIndex("by_vrchatGroupId", (q) => q.eq("vrchatGroupId", vrchatGroupId))
      .take(101);
    if (duplicates.length > 100) throw new Error("Group connections require reconciliation.");
    const registry = await ctx.db
      .query("vrchatGroupObservationPolicies")
      .withIndex("by_vrchatGroupId", (q) => q.eq("vrchatGroupId", vrchatGroupId))
      .unique();
    if (registry?.decision.kind === "stopped")
      throw new Error("Group observation is stopped. Resume before connecting.");
    const automatic = duplicates.find(
      (row) => row._id === registry?.integrationId && readCollectionSubject(row).kind === "automatic",
    );
    const connection = { profile, actor, args, vrchatGroupId, duplicates, now };
    if (automatic && registry) return adoptAutomaticGroup(ctx, connection, automatic, registry);
    const existing = await existingManagedConnection(ctx, connection);
    if (existing !== null) return existing;
    return connectManagedGroup(ctx, connection, registry);
  },
});

export const disconnectGroup = mutation({
  args: { communitySlug: v.string() },
  handler: async (ctx, args) => {
    const { profile, actor } = await connectionManager(ctx, args.communitySlug);
    const integration = await readManagedIntegration(ctx.db, profile._id);
    if (!integration || integration.state === "disconnected") return;
    const now = Date.now();
    const lease = await activeLeaseForIntegration(ctx, integration._id);
    if (lease) await ctx.db.patch(lease._id, { state: "released", releasedAt: now, updatedAt: now });
    for (const state of ["pending", "claimed"] as const)
      await rejectConnectionOperations(ctx, {
        integrationId: integration._id,
        epochStartedAt: integration.telemetryEpochStartedAt ?? integration.createdAt,
        state,
      });
    readCollectionSubject(integration);
    await ctx.db.patch(integration._id, {
      state: integration.assignedCollectorAccountId ? "disconnecting" : "disconnected",
      killSwitchEnabled: false,
      publicMetrics: { ...DEFAULT_PUBLIC_TELEMETRY_SETTINGS },
      ...(integration.assignedCollectorAccountId
        ? { disconnectedAt: undefined, nextPollAt: now }
        : { disconnectedAt: now, nextPollAt: undefined }),
      updatedAt: now,
    });
    await transitionCoverage(ctx, integration._id, "unknown", now, "first_party", "disconnect", "disconnected");
    await audit(ctx, {
      communityProfileId: profile._id,
      integrationId: integration._id,
      actor,
      action: "integration.disconnect.requested",
      result: integration.assignedCollectorAccountId ? "cleanup_pending" : "success",
      now,
    });
  },
});

export const setPublicMetric = mutation({
  args: { communitySlug: v.string(), metric: publicMetricValidator, enabled: v.boolean() },
  handler: async (ctx, args) => {
    const profile = await ctx.db
      .query("profiles")
      .withIndex("by_slug", (q) => q.eq("slug", args.communitySlug.trim().toLowerCase()))
      .first();
    if (!profile || profile.profileType !== "community") throw new Error("Community profile was not found.");
    const clubActor = await resolveClubActor(ctx, profile._id);
    if (clubActor.kind !== "owner" || !clubActor.subject) throw new Error("Only the club owner can change visibility.");
    const actor = clubActor.subject;
    await saveManagedPublicationChoice(ctx, profile._id);
    const integration = await readManagedIntegration(ctx.db, profile._id);
    if (!integration) throw new Error("Community telemetry is not connected.");
    if (integration.state === "disconnecting" || integration.state === "disconnected") {
      throw new Error("Community telemetry is disconnecting or disconnected.");
    }
    const now = Date.now();
    const categories = await readClubVisibility(ctx.db, profile._id);
    categories[LEGACY_CATEGORY_MAP[args.metric]] = { audience: args.enabled ? "public" : "staff", staffRoleIds: null };
    const saved = await ctx.db
      .query("communityDataVisibility")
      .withIndex("by_communityProfileId", (q) => q.eq("communityProfileId", profile._id))
      .unique();
    if (saved) await ctx.db.patch(saved._id, { categories, updatedAt: now });
    else
      await ctx.db.insert("communityDataVisibility", { communityProfileId: profile._id, categories, updatedAt: now });
    if (args.metric === "groupMemberCount" && args.enabled) {
      const links = await ctx.db
        .query("profileExternalLinks")
        .withIndex("by_profileId_assetType_state", (q) =>
          q.eq("profileId", profile._id).eq("assetType", "vrchat_group").eq("state", "active"),
        )
        .take(100);
      const primary = links.find((link) => link.linkRole === "primary");
      if (primary) await ctx.db.patch(primary._id, { nextMemberPollAt: undefined });
    }
    readCollectionSubject(integration);
    await ctx.db.patch(integration._id, {
      publicMetrics: { ...integration.publicMetrics, [args.metric]: args.enabled },
      updatedAt: now,
    });
    await audit(ctx, {
      communityProfileId: profile._id,
      integrationId: integration._id,
      actor,
      action: "visibility.change",
      result: `${args.metric}:${args.enabled ? "public" : "private"}`,
      now,
    });
  },
});

export const recordMembershipResult = internalMutation({
  args: {
    integrationId: v.id("communityVrchatIntegrations"),
    collectorAccountId: v.id("collectorAccounts"),
    workerId: v.string(),
    fencingToken: v.number(),
    state: telemetryIntegrationStateValidator,
    groupVisibility: vrchatGroupVisibilityValidator,
    joinPolicy: vrchatGroupJoinPolicyValidator,
    detail: v.optional(v.string()),
    now: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const now = args.now ?? Date.now();

    await assertLease(ctx, args.integrationId, args.collectorAccountId, args.workerId, args.fencingToken, now);
    const integration = await ctx.db.get(args.integrationId);
    if (!integration) throw new Error("Integration was not found.");
    const subject = readCollectionSubject(integration);
    if (integration.statisticsAdmission && subject.kind === "automatic")
      throw new Error("Explicit admission requires inspection.");
    if (args.state === "disconnected") {
      await completeGroupDisconnect(ctx, integration, subject, args, now);
      return;
    }
    if (
      subject.kind === "automatic" &&
      (args.state !== "active" ||
        args.groupVisibility !== "public" ||
        args.joinPolicy !== "free" ||
        integration.state === "disconnecting")
    ) {
      await stopAutomaticCollection(ctx, integration, now);
      return;
    }
    await ctx.db.patch(integration._id, {
      state: args.state,
      groupVisibility: args.groupVisibility,
      joinPolicy: args.joinPolicy,
      ...(needsMembershipPoll(args.state)
        ? { nextPollAt: Math.max(integration.nextPollAt ?? 0, now + 3 * 60_000) }
        : {}),
      updatedAt: now,
    });
    await audit(ctx, {
      ...(subject.kind === "managed" ? { communityProfileId: subject.communityProfileId } : {}),
      integrationId: integration._id,
      workerId: args.workerId,
      action: "membership.result",
      result: args.state,
      detail: args.detail,
      now,
    });
  },
});

async function completeGroupDisconnect(
  ctx: MutationCtx,
  integration: Integration,
  subject: ReturnType<typeof readCollectionSubject>,
  args: { workerId: string; detail?: string },
  now: number,
) {
  await rejectStaleOperations(ctx, integration);
  await releaseCollection(ctx, integration, now, true);
  await ctx.db.patch(integration._id, {
    state: "disconnected",
    assignedCollectorAccountId: undefined,
    automaticAdmissionAttempt: undefined,
    publicMetrics: { ...DEFAULT_PUBLIC_TELEMETRY_SETTINGS },
    disconnectedAt: now,
    nextPollAt: undefined,
    updatedAt: now,
  });
  await audit(ctx, {
    ...(subject.kind === "managed" ? { communityProfileId: subject.communityProfileId } : {}),
    integrationId: integration._id,
    workerId: args.workerId,
    action: "integration.disconnect.completed",
    result: "success",
    detail: args.detail,
    now,
  });
}

function needsMembershipPoll(state: Integration["state"]) {
  return state === "connecting" || state === "awaiting_approval" || state === "awaiting_invite";
}
