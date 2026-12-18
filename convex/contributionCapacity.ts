import { v, type ObjectType } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type QueryCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import { contributionAuthorityArgs, authorizeContribution } from "./_contributionAuth";
import {
  SUBMISSION_JOURNAL_LIMITS,
  effectiveCapacityLimit,
  effectiveContributionPolicy,
  localUploadModes,
  retainedBatchUsage,
} from "./_contributionCapacity";
import { readScopedCursor, writeScopedCursor } from "./_reviewCursor";
import { resolveContributionPolicy } from "./_contributionPolicy";
import { openSubmissionCountForUser } from "./profileMediaSubmissions.policy";
const DAY = 86400000;
type Policy = Awaited<ReturnType<typeof effectiveContributionPolicy>>;
type Usage = Doc<"contributionCapacity"> | null;

async function deploymentCapacity(ctx: QueryCtx, policy: Policy) {
  const [deploymentUsage, publishedUsage] = await Promise.all([
    ctx.db
      .query("contributionCapacity")
      .withIndex("by_scope", (q) => q.eq("scope", "deployment"))
      .unique(),
    ctx.db
      .query("contributionCapacity")
      .withIndex("by_scope", (q) => q.eq("scope", "published"))
      .unique(),
  ]);
  const deploymentBytes = Math.min(policy.deploymentBytes, deploymentUsage?.byteLimit ?? policy.deploymentBytes);
  const deploymentConcurrency = Math.min(
    policy.deploymentProcessing,
    deploymentUsage?.processingLimit ?? policy.deploymentProcessing,
  );
  const usedDeploymentBytes = (deploymentUsage?.bytes ?? 0) + (publishedUsage?.bytes ?? 0);
  return {
    bytes: deploymentBytes,
    concurrency: deploymentConcurrency,
    ...(policy.tier === "superadmin"
      ? {
          usage: { bytes: usedDeploymentBytes, concurrency: deploymentUsage?.processing ?? 0 },
          remaining: {
            bytes: Math.max(0, deploymentBytes - usedDeploymentBytes),
            concurrency: Math.max(0, deploymentConcurrency - (deploymentUsage?.processing ?? 0)),
          },
        }
      : {}),
    hostFetchesPerMinute: policy.hostFetchesPerMinute,
  };
}

async function dailyActivity(ctx: QueryCtx, actorUserId: Id<"users">, policy: Policy, usage: Usage) {
  const dailySampleLimit = Math.min(policy.limits.dailyActor ?? 0, 100);
  const recordedTimes = usage?.submissionTimes?.filter((createdAt) => createdAt > Date.now() - DAY);
  const active =
    policy.limits.dailyActor === null
      ? null
      : (recordedTimes?.map((createdAt) => ({ createdAt })) ??
        (await ctx.db
          .query("profileMediaSubmissions")
          .withIndex("by_submitterUserId_createdAt", (q) =>
            q.eq("submitterUserId", actorUserId).gt("createdAt", Date.now() - DAY),
          )
          .order("desc")
          .take(dailySampleLimit + 1)));
  const creations24hIsLowerBound =
    active !== null &&
    active.length >= (recordedTimes === undefined ? dailySampleLimit + 1 : SUBMISSION_JOURNAL_LIMITS.actor);
  return { active, creations24hIsLowerBound };
}
type Activity = Awaited<ReturnType<typeof dailyActivity>>;

function retryTime(policy: Policy, { active }: Activity) {
  const window = (active ?? []).filter((row) => row.createdAt > Date.now() - policy.limits.burstWindowMs);
  const retryAt =
    active !== null && policy.limits.dailyActor !== null && active.length >= policy.limits.dailyActor
      ? active[policy.limits.dailyActor - 1].createdAt + DAY
      : policy.limits.burst !== null && window.length >= policy.limits.burst
        ? window[policy.limits.burst - 1].createdAt + policy.limits.burstWindowMs
        : null;
  return retryAt;
}

function remainingDaily(policy: Policy, { active, creations24hIsLowerBound }: Activity) {
  if (policy.limits.dailyActor === null || active === null) return null;
  if (active.length >= policy.limits.dailyActor) return 0;
  return creations24hIsLowerBound ? null : policy.limits.dailyActor - active.length;
}

function remainingCapacity(
  limits: Pick<Policy["limits"], "actorBytes" | "actorProcessing" | "openActor">,
  usage: Usage,
  open: number | null,
  remainingCreations: number | null,
) {
  return {
    bytes: limits.actorBytes === null ? null : Math.max(0, limits.actorBytes - (usage?.bytes ?? 0)),
    concurrency:
      limits.actorProcessing === null ? null : Math.max(0, limits.actorProcessing - (usage?.processing ?? 0)),
    open: limits.openActor === null || open === null ? null : Math.max(0, limits.openActor - open),
    creations24h: remainingCreations,
  };
}

function actorUsage(
  usage: Usage,
  open: number | null,
  manifest: Doc<"contributionManifestUsage"> | null,
  envelopes: Awaited<ReturnType<typeof retainedBatchUsage>>,
  { active, creations24hIsLowerBound }: Activity,
) {
  return {
    bytes: usage?.bytes ?? 0,
    processing: usage?.processing ?? 0,
    open,
    activeRows: manifest?.activeRows ?? 0,
    retainedBatches: envelopes.count,
    retainedBatchesIsLowerBound: envelopes.isLowerBound,
    retainedRevisions: manifest?.retainedRevisions ?? 0,
    retainedMetadataBytes: manifest?.retainedBytes ?? 0,
    creations24h: active?.length ?? null,
    creations24hIsLowerBound,
  };
}

export const get = internalQuery({
  args: contributionAuthorityArgs,
  returns: v.any(),
  handler: async (ctx, args) => {
    const token = await authorizeContribution(ctx, args, false);
    const policy = await effectiveContributionPolicy(ctx.db, args.actorUserId);
    const uploadModes = localUploadModes();
    // Discovery reports a lower bound; exact reconciliation uses paginated status reads.
    const envelopes = await retainedBatchUsage(ctx.db, args.actorUserId, 100, 512 * 1024);
    const open =
      policy.limits.openActor === null ? null : await openSubmissionCountForUser(ctx, args.actorUserId, Date.now());
    const usage = await ctx.db
      .query("contributionCapacity")
      .withIndex("by_scope", (q) => q.eq("scope", `actor:${args.actorUserId}`))
      .unique();
    const limits = {
      ...policy.limits,
      actorBytes: effectiveCapacityLimit(policy.limits.actorBytes, usage?.byteLimit),
      actorProcessing: effectiveCapacityLimit(policy.limits.actorProcessing, usage?.processingLimit),
    };
    const deployment = await deploymentCapacity(ctx, policy);
    const manifest = await ctx.db
      .query("contributionManifestUsage")
      .withIndex("by_actor", (q) => q.eq("actorUserId", args.actorUserId))
      .unique();
    const activity = await dailyActivity(ctx, args.actorUserId, policy, usage);
    const retryAt = retryTime(policy, activity);
    return {
      policyVersion: policy.version,
      tier: policy.tier,
      reservation: false,
      limits,
      deployment,
      features: {
        bulk: policy.bulkEnabled,
        paused: policy.paused,
        localUploads: uploadModes.contributor,
        localUploadModes: uploadModes,
      },
      scopes: token.scopes,
      usage: actorUsage(usage, open, manifest, envelopes, activity),
      remaining: remainingCapacity(limits, usage, open, remainingDaily(policy, activity)),
      retryAt,
    };
  },
});
const statusArgs = {
  ...contributionAuthorityArgs,
  cursor: v.union(v.string(), v.null()),
  limit: v.number(),
  state: v.optional(
    v.union(v.literal("pending"), v.literal("processing"), v.literal("committed"), v.literal("failed")),
  ),
  batchId: v.optional(v.id("contributionBatches")),
  operationId: v.optional(v.string()),
};

async function operationStatus(ctx: QueryCtx, args: ObjectType<typeof statusArgs>, operationId: string) {
  const id = ctx.db.normalizeId("profileAssetUploadIntents", operationId);
  const row = id
    ? await ctx.db
        .query("contributionUploadReservations")
        .withIndex("by_intentId", (q) => q.eq("intentId", id))
        .unique()
    : null;
  if (!row || row.actorUserId !== args.actorUserId) {
    const refusal = await ctx.db
      .query("contributionAdmissionRefusals")
      .withIndex("by_actor_operation", (q) =>
        q.eq("actorUserId", args.actorUserId).eq("receipt.operationId", operationId),
      )
      .unique();
    if (!refusal) throw new Error("UPLOAD_UNAVAILABLE");
    return { receipt: refusal.receipt };
  }
  return {
    receipt: row.receipt ?? {
      operationId: String(row.intentId),
      operationState: "in_progress",
    },
  };
}

export const status = internalQuery({
  args: statusArgs,
  returns: v.any(),
  handler: async (ctx, args) => {
    await authorizeContribution(ctx, args, false);
    if (!Number.isInteger(args.limit) || args.limit < 1 || args.limit > 40) throw new Error("CAPACITY_PAGE_INVALID");
    if (args.operationId) return operationStatus(ctx, args, args.operationId);
    const binding = `status:${args.actorUserId}:${args.state ?? ""}:${args.batchId ?? ""}`;
    const page = await ctx.db
      .query("contributionUploadReservations")
      .withIndex("by_actor_createdAt", (q) => q.eq("actorUserId", args.actorUserId))
      .order("desc")
      .paginate({
        cursor: readScopedCursor(args.cursor, binding),
        numItems: args.limit,
      });
    const rows = [];
    for (const row of page.page) {
      if (args.state && row.state !== args.state) continue;
      if (args.batchId && (!row.batchRevisionId || (await ctx.db.get(row.batchRevisionId))?.batchId !== args.batchId))
        continue;
      rows.push({
        operationId: String(row.intentId),
        state: row.state,
        expiresAt: row.expiresAt,
        bytes: row.chargedBytes,
        receipt: row.receipt ?? {
          operationId: String(row.intentId),
          operationState: "in_progress",
        },
      });
    }
    return {
      ...page,
      page: rows,
      continueCursor: writeScopedCursor(page.continueCursor, binding),
    };
  },
});
export const claimSourceFetch = internalMutation({
  args: { intentId: v.id("profileAssetUploadIntents") },
  returns: v.object({ allowed: v.boolean(), retryAt: v.optional(v.number()) }),
  handler: async (ctx, args) => {
    const intent = await ctx.db.get(args.intentId);
    if (!intent?.sourceUrl || intent.state !== "pending" || intent.expiresAt <= Date.now())
      throw new Error("UPLOAD_UNAVAILABLE");
    const policy = resolveContributionPolicy();
    if (policy.paused) return { allowed: false };
    const host = new URL(intent.sourceUrl).hostname.toLowerCase(),
      window = Math.floor(Date.now() / 60000);
    const old = await ctx.db
      .query("contributionHostFetches")
      .withIndex("by_host_window", (q) => q.eq("host", host).eq("window", window))
      .unique();
    if ((old?.count ?? 0) >= policy.hostFetchesPerMinute) return { allowed: false, retryAt: (window + 1) * 60000 };
    if (old) await ctx.db.patch(old._id, { count: old.count + 1 });
    else
      await ctx.db.insert("contributionHostFetches", {
        host,
        window,
        count: 1,
      });
    return { allowed: true };
  },
});
// Source-host minute counters are disposable. Continue bounded pages until the
// expired backlog is gone, even when one cron pass finds more than a page.
export const sweepExpiredHostFetches = internalMutation({
  args: {},
  returns: v.number(),
  handler: async (ctx) => {
    const expired = await ctx.db
      .query("contributionHostFetches")
      .withIndex("by_window", (q) => q.lt("window", Math.floor(Date.now() / 60000)))
      .take(100);
    for (const row of expired) await ctx.db.delete(row._id);
    if (expired.length === 100)
      await ctx.scheduler.runAfter(0, internal.contributionCapacity.sweepExpiredHostFetches, {});
    return expired.length;
  },
});
