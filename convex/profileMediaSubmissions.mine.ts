import { requireActiveBrowserSessionSubject } from "./_browserSessionAuthority";
import type { Doc, Id } from "./_generated/dataModel";
import { internalQuery, query, type QueryCtx } from "./_generated/server";
import {
  outwardReviewSnapshot,
  publicKitAvailable,
  reviewActorAttestationArgs,
  trustedReviewActor,
} from "./_mediaReview";
import { isProfileFieldVisible } from "./_profileFieldVisibility";
import { readScopedPagination, writeScopedPagination } from "./_reviewCursor";
import { publicSubmission, recentSubmissions } from "./profileMediaSubmissions.policy";
import { profileMediaSubmissionStatus } from "./schema.fields";
import { submissionId } from "./profileMediaSubmissions.validators";
import { paginationOptsValidator, type PaginationOptions } from "convex/server";
import { v } from "convex/values";

export const listMine = query({
  args: {},
  handler: async (ctx) => {
    const { user } = await requireActiveBrowserSessionSubject(ctx);
    const rows = await recentSubmissions(ctx, user._id);
    return await Promise.all(
      rows.map(async (submission) => {
        const profile = await ctx.db.get(submission.profileId);
        return profile === null
          ? null
          : {
              ...publicSubmission(submission, profile, true),
              publisherTargetAvailable:
                publicKitAvailable(profile) &&
                profile.claimState === "unclaimed" &&
                profile.publicationState === "published" &&
                profile.publicSurfacingState === "public",
            };
      }),
    ).then((items) => items.filter((item) => item !== null));
  },
});

const ownPageArgs = {
  paginationOpts: paginationOptsValidator,
  status: v.optional(profileMediaSubmissionStatus),
  batchId: v.optional(v.id("contributionBatches")),
};

async function visibleApprovedAssetId(
  ctx: QueryCtx,
  submission: Doc<"profileMediaSubmissions">,
  profile: Doc<"profiles">,
) {
  const asset = submission.approvedAssetId ? await ctx.db.get(submission.approvedAssetId) : null;
  const placements = asset
    ? await ctx.db
        .query("profileAssetPlacements")
        .withIndex("by_assetId", (q) => q.eq("assetId", asset._id))
        .collect()
    : [];
  const active = placements.filter((placement) => placement.state === "active");
  const visible =
    active.length === 0
      ? isProfileFieldVisible(profile, "mediaKit", "profile_page")
      : active.some((placement) =>
          isProfileFieldVisible(
            profile,
            placement.placement === "profile_image"
              ? "avatarImageUrl"
              : placement.placement === "banner"
                ? "bannerImageUrl"
                : "mediaKit",
            "profile_page",
          ),
        );
  return asset?.profileId === profile._id &&
    asset.state === "active" &&
    asset.visibility === "public" &&
    visible &&
    profile.publicationState === "published" &&
    profile.publicSurfacingState === "public"
    ? asset._id
    : undefined;
}
async function ownSubmission(ctx: QueryCtx, submission: Doc<"profileMediaSubmissions">) {
  const profile = await ctx.db.get(submission.profileId);
  if (!profile) return null;
  const attempt = await ctx.db
    .query("contributionItemAttempts")
    .withIndex("by_submissionId", (q) => q.eq("submissionId", submission._id))
    .unique();
  const revision = attempt ? await ctx.db.get(attempt.revisionId) : null;
  const { placementTargetVersion: _placementTargetVersion, ...snapshot } = await outwardReviewSnapshot(
    ctx,
    submission,
    profile,
  );
  const approvedAssetId = await visibleApprovedAssetId(ctx, submission, profile);
  return {
    ...publicSubmission(submission, profile, true),
    approvedAssetId,
    reviewVersion: snapshot.reviewVersion,
    ...(revision
      ? {
          batchId: revision.batchId,
          itemKey: revision.itemKey,
          revision: revision.revision,
        }
      : {}),
    ...(attempt ? { receipt: attempt.receipt } : {}),
    publisherTargetAvailable:
      publicKitAvailable(profile) &&
      profile.claimState === "unclaimed" &&
      profile.publicationState === "published" &&
      profile.publicSurfacingState === "public",
  };
}

async function ownSubmissionPage(
  ctx: QueryCtx,
  args: {
    paginationOpts: PaginationOptions;
    status?: Doc<"profileMediaSubmissions">["status"];
    batchId?: Id<"contributionBatches">;
  },
  userId: Id<"users">,
) {
  if (
    !Number.isInteger(args.paginationOpts.numItems) ||
    args.paginationOpts.numItems < 1 ||
    args.paginationOpts.numItems > 40
  )
    throw new Error("SUBMISSION_PAGE_INVALID");
  const scope = `own:${userId}:${args.status ?? "all"}:${args.batchId ?? "all"}`;
  const rows = ctx.db.query("profileMediaSubmissions");
  const query = args.status
    ? rows.withIndex("by_submitterUserId_status_createdAt", (q) =>
        q.eq("submitterUserId", userId).eq("status", args.status!),
      )
    : rows.withIndex("by_submitterUserId_createdAt", (q) => q.eq("submitterUserId", userId));
  const result = await query.order("desc").paginate(readScopedPagination(args.paginationOpts, scope));
  const page = (await Promise.all(result.page.map((row) => ownSubmission(ctx, row))))
    .filter((row) => row !== null)
    .filter((row) => !args.batchId || row.batchId === args.batchId);
  return {
    ...writeScopedPagination(result, scope),
    page,
  };
}

export const listMinePage = query({
  args: ownPageArgs,
  handler: async (ctx, args) => ownSubmissionPage(ctx, args, (await requireActiveBrowserSessionSubject(ctx)).user._id),
});

export const listMinePageForMcpActor = internalQuery({
  args: {
    ...ownPageArgs,
    ...reviewActorAttestationArgs,
    actorUserId: v.id("users"),
  },
  handler: async (ctx, args) => {
    await trustedReviewActor(ctx, args.actorUserId, args, "assets:contribute", false);
    return ownSubmissionPage(ctx, args, args.actorUserId);
  },
});

async function ownSubmissionById(ctx: QueryCtx, id: Id<"profileMediaSubmissions">, userId: Id<"users">) {
  const row = await ctx.db.get(id);
  return row?.submitterUserId === userId ? ownSubmission(ctx, row) : null;
}

export const getMine = query({
  args: { submissionId },
  handler: async (ctx, args) =>
    ownSubmissionById(ctx, args.submissionId, (await requireActiveBrowserSessionSubject(ctx)).user._id),
});

export const getMineForMcpActor = internalQuery({
  args: {
    submissionId,
    ...reviewActorAttestationArgs,
    actorUserId: v.id("users"),
  },
  handler: async (ctx, args) => {
    await trustedReviewActor(ctx, args.actorUserId, args, "assets:contribute", false);
    return ownSubmissionById(ctx, args.submissionId, args.actorUserId);
  },
});
