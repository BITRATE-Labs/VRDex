import { linkProfileToAsset } from "./_externalControl";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, type DatabaseReader, type MutationCtx } from "./_generated/server";
import {
  activeGroups,
  primaryGroupSelection,
  readCollectionSubject,
  readPublicGroupId,
} from "./_groupObservationPolicy";
import { canReadProfile } from "./_profilePermissions";
import { revokeStatisticsAdmission } from "./groupObservations.decisions";
import { candidateQuota, eligibleReference, type Policy } from "./groupObservations.references";
import { makeFunctionReference } from "convex/server";
import { v } from "convex/values";

import { scheduleGroupReconciliation } from "./groupObservations.scheduling";

// A full page cannot establish absence; continue in a separate bounded mutation.
async function references(db: DatabaseReader, group: string, hint?: Id<"profiles">) {
  const eligible = await eligibleReference(db, group, hint);
  if (eligible) return eligible;
  const page = await db
    .query("profileExternalLinks")
    .withIndex("by_assetType_assetExternalId_state", (q) =>
      q.eq("assetType", "vrchat_group").eq("assetExternalId", group).eq("state", "active"),
    )
    .take(50);
  for (const link of page) {
    if (link.linkRole !== "primary") continue;
    const reference = await eligibleReference(db, group, link.profileId);
    if (reference) return reference;
  }
  if (page.length < 50) return { kind: "none" } as const;
  const last = page[page.length - 1]!;
  return { kind: "unknown", after: { at: last._creationTime, id: last._id } } as const;
}

async function disconnectUnreferenced(ctx: MutationCtx, policy: Policy | null, now: number) {
  const integration = policy?.integrationId ? await ctx.db.get(policy.integrationId) : null;
  if (integration?.statisticsAdmission && readCollectionSubject(integration).kind === "automatic") {
    await revokeStatisticsAdmission(ctx, integration, now);
  } else if (
    integration &&
    readCollectionSubject(integration).kind === "automatic" &&
    !["disconnected", "disconnecting"].includes(integration.state)
  ) {
    await ctx.db.patch(integration._id, {
      state: integration.assignedCollectorAccountId ? "disconnecting" : "disconnected",
      nextPollAt: integration.assignedCollectorAccountId ? now : undefined,
      leaseGeneration: integration.leaseGeneration + 1,
      updatedAt: now,
    });
  }
}

type Eligible = NonNullable<Awaited<ReturnType<typeof eligibleReference>>>;

async function queueReference(
  ctx: MutationCtx,
  group: string,
  policy: Policy | null,
  reference: Eligible,
  now: number,
) {
  if (policy && policy.eligibleProfileId !== reference.profileId)
    await ctx.db.patch(policy._id, { eligibleProfileId: reference.profileId });
  if (policy && (policy.decision.kind !== "enabled" || policy.admissionRequired)) return;
  if (policy?.integrationId) {
    const integration = await ctx.db.get(policy.integrationId);
    if (!integration || integration.statisticsAdmission || integration.state !== "disconnected") return;
  }
  if (!policy) {
    const actor = reference.contributorId;
    const quota = await candidateQuota(ctx, actor, now);
    await ctx.db.insert("vrchatGroupObservationPolicies", {
      vrchatGroupId: group,
      decision: { kind: "enabled", at: now },
      candidateContributorId: actor,
      eligibleProfileId: reference.profileId,
      candidateCountedAt: quota.allowed ? now : undefined,
      queuedAdmission: {
        priority: "automatic",
        queuedAt: now,
        dueAt: quota.dueAt,
        reason: quota.allowed ? undefined : "contributor_limit",
      },
      createdAt: now,
      updatedAt: now,
    });
  } else if (!policy.queuedAdmission) {
    await ctx.db.patch(policy._id, {
      eligibleProfileId: reference.profileId,
      queuedAdmission: { priority: "automatic", queuedAt: now, dueAt: now },
      updatedAt: now,
    });
  }
}

async function reconcileGroup(ctx: MutationCtx, group: string, now: number, hint?: Id<"profiles">) {
  const policy = await ctx.db
    .query("vrchatGroupObservationPolicies")
    .withIndex("by_vrchatGroupId", (q) => q.eq("vrchatGroupId", group))
    .unique();
  const assignments = await ctx.db
    .query("communityVrchatIntegrations")
    .withIndex("by_vrchatGroupId", (q) => q.eq("vrchatGroupId", group))
    .take(101);
  if (assignments.length > 100) return;
  const managed = assignments.filter((row) => readCollectionSubject(row).kind === "managed");
  if (managed.length) return; // Existing managed decisions remain authoritative, including disconnected history.
  const reference = await references(ctx.db, group, hint ?? policy?.eligibleProfileId);
  if (reference.kind === "unknown") {
    await ctx.scheduler.runAfter(0, makeFunctionReference<"mutation">("groupObservations:scanReferences"), {
      policyId: policy?._id,
      vrchatGroupId: group,
      after: reference.after,
      revision: policy?.referenceRevision ?? 0,
    });
    return;
  }
  if (reference.kind === "none") {
    if (policy?.queuedAdmission) await ctx.db.patch(policy._id, { queuedAdmission: undefined, updatedAt: now });
    await disconnectUnreferenced(ctx, policy, now);
    return;
  }
  await queueReference(ctx, group, policy, reference, now);
}

type DirectoryLink = Doc<"profileExternalLinks">;

type Profile = Doc<"profiles">;

async function primaryReference(
  ctx: MutationCtx,
  profile: Profile | null,
  profileId: Id<"profiles">,
  directoryLinks: DirectoryLink[],
) {
  const controlPrimary = directoryLinks.some(
    (link) => link.linkRole === "primary" && link.provenance !== "directory_reference",
  );
  const removedPrimary =
    profile && (!profile.primaryGroupReference || profile.primaryGroupReference.inferred)
      ? await ctx.db
          .query("profileExternalLinks")
          .withIndex("by_profileId_assetType_state", (q) =>
            q.eq("profileId", profileId).eq("assetType", "vrchat_group").eq("state", "removed"),
          )
          .filter((q) => q.and(q.eq(q.field("linkRole"), "primary"), q.neq(q.field("removedByReconciliation"), true)))
          .first()
      : null;
  const reference = profile && !controlPrimary && !removedPrimary ? primaryGroupSelection(profile) : undefined;
  return reference;
}

type Reference = Awaited<ReturnType<typeof primaryReference>>;

async function updateInferredSelection(ctx: MutationCtx, profile: Profile | null, reference: Reference) {
  if (
    profile?.primaryGroupReference?.inferred &&
    profile.primaryGroupReference.contributorUserId !== undefined &&
    profile.inferredGroupContributorUserId !== profile.primaryGroupReference.contributorUserId
  )
    await ctx.db.patch(profile._id, {
      inferredGroupContributorUserId: profile.primaryGroupReference.contributorUserId,
    });
  if (profile && (profile.primaryGroupReference?.inferred || reference?.inferred)) {
    if (JSON.stringify(profile.primaryGroupReference) !== JSON.stringify(reference))
      await ctx.db.patch(profile._id, { primaryGroupReference: reference });
  }
}

async function resolveDirectoryGroup(ctx: MutationCtx, reference: Reference) {
  const destination = reference
    ? await ctx.db
        .query("profileLinkDestinations")
        .withIndex("by_key", (q) => q.eq("key", reference.key))
        .unique()
    : null;
  return destination?.status === "resolved" && destination.kind === "vrchat_group" ? destination.entityId : undefined;
}

async function reconcileLinks(
  ctx: MutationCtx,
  profile: Profile | null,
  reference: Reference,
  directoryLinks: DirectoryLink[],
  affected: string[],
  now: number,
) {
  const resolvedGroup = await resolveDirectoryGroup(ctx, reference);
  for (const link of directoryLinks) {
    if (link.provenance === "directory_reference" && (!resolvedGroup || link.assetExternalId !== resolvedGroup)) {
      affected.push(link.assetExternalId);
      await ctx.db.patch(link._id, { state: "removed", removedByReconciliation: true, removedAt: now, updatedAt: now });
    }
  }
  if (
    profile?.profileType === "community" &&
    reference &&
    resolvedGroup &&
    !directoryLinks.some((link) => link.assetExternalId === resolvedGroup && link.linkRole === "primary")
  ) {
    await linkProfileToAsset(ctx, {
      profileId: profile._id,
      assetType: "vrchat_group",
      assetExternalId: resolvedGroup,
      linkRole: "primary",
      linkedByUserId: reference.contributorUserId,
      provenance: "directory_reference",
      now,
    });
  }
}

export const reconcileProfile = internalMutation({
  returns: v.null(),
  args: { profileId: v.id("profiles"), affectedGroupIds: v.array(v.string()), now: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const now = args.now ?? Date.now();
    const profile = await ctx.db.get(args.profileId);
    const affected = [...args.affectedGroupIds];
    const directoryLinks = await activeGroups(ctx.db, args.profileId);
    const reference = await primaryReference(ctx, profile, args.profileId, directoryLinks);
    await updateInferredSelection(ctx, profile, reference);
    await reconcileLinks(ctx, profile, reference, directoryLinks, affected, now);
    const links = await activeGroups(ctx.db, args.profileId);
    for (const group of new Set([...affected, ...links.map((link) => link.assetExternalId)])) {
      await reconcileGroup(ctx, group, now, profile?._id);
    }
    return null;
  },
});

export const reconcilePage = internalMutation({
  returns: v.null(),
  args: { cursor: v.optional(v.union(v.null(), v.string())) },
  handler: async (ctx, args) => {
    const page = await ctx.db.query("profiles").paginate({ cursor: args.cursor ?? null, numItems: 50 });
    for (const profile of page.page)
      if (profile.profileType === "community") await scheduleGroupReconciliation(ctx, profile._id);
    if (!page.isDone)
      await ctx.scheduler.runAfter(0, makeFunctionReference<"mutation">("groupObservations:reconcilePage"), {
        cursor: page.continueCursor,
      });
    return null;
  },
});

export const reconcileDestination = internalMutation({
  returns: v.null(),
  args: { key: v.string(), cursor: v.optional(v.union(v.null(), v.string())) },
  handler: async (ctx, args) => {
    const page = await ctx.db
      .query("profileLinkDestinationReferences")
      .withIndex("by_key_profile", (q) => q.eq("key", args.key))
      .paginate({ cursor: args.cursor ?? null, numItems: 50 });
    for (const reference of page.page) await scheduleGroupReconciliation(ctx, reference.profileId);
    if (!page.isDone)
      await ctx.scheduler.runAfter(0, makeFunctionReference<"mutation">("groupObservations:reconcileDestination"), {
        key: args.key,
        cursor: page.continueCursor,
      });
    return null;
  },
});

export const reconcileRegistryPage = internalMutation({
  returns: v.null(),
  args: { cursor: v.optional(v.union(v.null(), v.string())) },
  handler: async (ctx, args) => {
    const page = await ctx.db
      .query("vrchatGroupObservationPolicies")
      .paginate({ cursor: args.cursor ?? null, numItems: 50 });
    for (const policy of page.page)
      await ctx.scheduler.runAfter(0, makeFunctionReference<"mutation">("groupObservations:reconcileRegisteredGroup"), {
        vrchatGroupId: policy.vrchatGroupId,
      });
    if (!page.isDone)
      await ctx.scheduler.runAfter(0, makeFunctionReference<"mutation">("groupObservations:reconcileRegistryPage"), {
        cursor: page.continueCursor,
      });
    return null;
  },
});

export const reconcileRegisteredGroup = internalMutation({
  returns: v.null(),
  args: { vrchatGroupId: v.string() },
  handler: async (ctx, args) => {
    await reconcileGroup(ctx, args.vrchatGroupId, Date.now());
    return null;
  },
});

async function reconcilePageReference(
  ctx: MutationCtx,
  policy: Policy | null,
  rows: DirectoryLink[],
  vrchatGroupId: string,
) {
  for (const link of rows) {
    const profile = link.linkRole === "primary" ? await ctx.db.get(link.profileId) : null;
    if (
      profile?.profileType === "community" &&
      canReadProfile("public", profile) &&
      (await readPublicGroupId(ctx.db, profile._id)) === vrchatGroupId
    ) {
      if (policy) await ctx.db.patch(policy._id, { eligibleProfileId: profile._id });
      await reconcileGroup(ctx, vrchatGroupId, Date.now(), profile._id);
      return true;
    }
  }
  return false;
}

export const scanReferences = internalMutation({
  returns: v.null(),
  args: {
    policyId: v.optional(v.id("vrchatGroupObservationPolicies")),
    vrchatGroupId: v.string(),
    revision: v.number(),
    after: v.object({ at: v.number(), id: v.id("profileExternalLinks") }),
  },
  handler: async (ctx, args) => {
    const policy = args.policyId
      ? await ctx.db.get(args.policyId)
      : await ctx.db
          .query("vrchatGroupObservationPolicies")
          .withIndex("by_vrchatGroupId", (q) => q.eq("vrchatGroupId", args.vrchatGroupId))
          .unique();
    if (args.policyId && (!policy || (policy.referenceRevision ?? 0) !== args.revision)) return null;
    if (!args.policyId && policy) return null;
    const boundary = args.after;
    const rows = await ctx.db
      .query("profileExternalLinks")
      .withIndex("by_assetType_assetExternalId_state", (q) =>
        q
          .eq("assetType", "vrchat_group")
          .eq("assetExternalId", args.vrchatGroupId)
          .eq("state", "active")
          .gte("_creationTime", boundary.at),
      )
      .filter((q) =>
        q.or(
          q.gt(q.field("_creationTime"), boundary.at),
          q.and(q.eq(q.field("_creationTime"), boundary.at), q.gt(q.field("_id"), boundary.id)),
        ),
      )
      .take(50);
    if (await reconcilePageReference(ctx, policy, rows, args.vrchatGroupId)) return null;
    if (rows.length === 50) {
      const last = rows[rows.length - 1]!;
      await ctx.scheduler.runAfter(0, makeFunctionReference<"mutation">("groupObservations:scanReferences"), {
        ...args,
        after: { at: last._creationTime, id: last._id },
      });
      return null;
    }
    if (!policy) return null;
    const managed = await ctx.db
      .query("communityVrchatIntegrations")
      .withIndex("by_vrchatGroupId", (q) => q.eq("vrchatGroupId", args.vrchatGroupId))
      .take(101);
    if (managed.length > 100 || managed.some((row) => readCollectionSubject(row).kind === "managed")) return null;
    const now = Date.now();
    await ctx.db.patch(policy._id, { queuedAdmission: undefined, eligibleProfileId: undefined, updatedAt: now });
    await disconnectUnreferenced(ctx, policy, now);
    return null;
  },
});
