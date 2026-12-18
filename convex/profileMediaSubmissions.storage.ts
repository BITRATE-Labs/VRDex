import type { Id } from "./_generated/dataModel";
import { internalQuery, query, type QueryCtx } from "./_generated/server";
import {
  browserReviewActor,
  outwardReviewSnapshot,
  reviewActorAttestationArgs,
  reviewerContext,
  trustedReviewActor,
  type ReviewActor,
} from "./_mediaReview";
import { requirePublisher } from "./_trustedPublication";
import { assertContributionsEnabled, reviewSubmission } from "./profileMediaSubmissions.policy";
import { reviewDetailValidator, submissionId, candidateStorageValidator } from "./profileMediaSubmissions.validators";
import { v } from "convex/values";

export async function authorizedReviewDetail(
  ctx: QueryCtx,
  id: Id<"profileMediaSubmissions">,
  actor?: ReviewActor,
  publisher = false,
) {
  const submission = await ctx.db.get(id);
  const profile = submission === null ? null : await ctx.db.get(submission.profileId);
  if (submission === null || profile === null) return null;
  const access = publisher
    ? { access: { superAdmin: false }, ownsProfile: false }
    : await reviewerContext(ctx, profile, actor, submission);
  if (publisher) await requirePublisher(ctx, actor ?? (await browserReviewActor(ctx)), submission, profile);
  const projection = await reviewSubmission(ctx, submission, profile, access.access.superAdmin);
  const { placementTargetVersion: _placementTargetVersion, ...snapshot } = await outwardReviewSnapshot(
    ctx,
    submission,
    profile,
    access.ownsProfile || access.access.superAdmin,
  );
  return {
    ...projection,
    ...snapshot,
    candidate: {
      ...snapshot.candidate,
      rendition: projection.canViewCandidate ? snapshot.candidate.rendition : null,
    },
  };
}

export const reviewDetail = query({
  args: { submissionId },
  returns: reviewDetailValidator,
  handler: async (ctx, args) => authorizedReviewDetail(ctx, args.submissionId),
});

export const reviewDetailForMcpActor = internalQuery({
  args: { ...reviewActorAttestationArgs, submissionId, actorUserId: v.id("users") },
  returns: reviewDetailValidator,
  handler: async (ctx, args) =>
    authorizedReviewDetail(ctx, args.submissionId, await trustedReviewActor(ctx, args.actorUserId, args)),
});

export async function authorizedCandidateStorage(
  ctx: QueryCtx,
  id: Id<"profileMediaSubmissions">,
  actor?: ReviewActor,
  publisher = false,
) {
  assertContributionsEnabled();
  const detail = await authorizedReviewDetail(ctx, id, actor, publisher);
  if (detail?.candidate.rendition == null) return null;
  const submission = await ctx.db.get(id);
  if (submission?.requestKind === "identity_placement" && submission.candidateAssetId) {
    const asset = await ctx.db.get(submission.candidateAssetId);
    return asset
      ? {
          storageKey: asset.downloadStorageKey ?? asset.storageKey,
          mimeType: asset.downloadMimeType ?? asset.mimeType,
          originalFileName: asset.originalFileName,
          profileDisplayName: detail.profileDisplayName,
        }
      : null;
  }
  const intent = submission?.uploadIntentId === undefined ? null : await ctx.db.get(submission.uploadIntentId);
  return intent === null
    ? null
    : {
        storageKey: intent.downloadStorageKey ?? intent.storageKey,
        mimeType: intent.downloadMimeType ?? intent.mimeType,
        originalFileName: intent.originalFileName,
        profileDisplayName: detail.profileDisplayName,
      };
}

export const candidateForMcpActor = internalQuery({
  args: { ...reviewActorAttestationArgs, submissionId, actorUserId: v.id("users") },
  returns: candidateStorageValidator,
  handler: async (ctx, args) =>
    authorizedCandidateStorage(ctx, args.submissionId, await trustedReviewActor(ctx, args.actorUserId, args)),
});

async function authorizedCurrentStorage(
  ctx: QueryCtx,
  id: Id<"profileMediaSubmissions">,
  actor: ReviewActor,
  publisher: boolean,
) {
  const detail = await authorizedReviewDetail(ctx, id, actor, publisher);
  const current = detail?.currentImage;
  if (!detail || !current) return null;
  const base = {
    profileDisplayName: detail.profileDisplayName,
    reviewVersion: detail.reviewVersion,
  };
  if (current.kind === "managed") {
    const asset = await ctx.db.get(current.assetId);
    if (!asset || asset.state !== "active" || asset.visibility !== "public") return null;
    return {
      ...base,
      storageKey: asset.downloadStorageKey ?? asset.storageKey,
      mimeType: asset.downloadMimeType ?? asset.mimeType,
    };
  }
  if (current.kind === "legacy") return { ...base, sourceUrl: current.url, sourceKind: "legacy" as const };
  const match = current.url.match(/^\/api\/profile-link-artwork\/([^?]+)\?/);
  if (!match) return null;
  const key = decodeURIComponent(match[1]);
  const source = await ctx.db
    .query("profileLinkDestinations")
    .withIndex("by_key", (q) => q.eq("key", key))
    .unique();
  if (!source?.artworkSourceUrl || source.status !== "resolved") return null;
  return {
    ...base,
    sourceUrl: source.artworkSourceUrl,
    sourceKind: "automatic" as const,
    artworkKind: source.kind,
    artworkKey: key,
  };
}

export const getCurrentForStorage = query({
  args: { submissionId, assetId: v.id("profileAssets"), expectedReviewVersion: v.string() },
  handler: async (ctx, args) => {
    assertContributionsEnabled();
    const actor = await browserReviewActor(ctx);
    const detail = await authorizedReviewDetail(ctx, args.submissionId, actor);
    if (
      detail?.reviewVersion !== args.expectedReviewVersion ||
      detail.currentImage?.kind !== "managed" ||
      detail.currentImage.assetId !== args.assetId
    )
      return null;
    const current = await authorizedCurrentStorage(ctx, args.submissionId, actor, false);
    return current && "storageKey" in current
      ? {
          storageKey: current.storageKey,
          mimeType: current.mimeType,
          profileDisplayName: current.profileDisplayName,
        }
      : null;
  },
});

export const currentForMcpActor = internalQuery({
  args: {
    ...reviewActorAttestationArgs,
    submissionId,
    actorUserId: v.id("users"),
  },
  handler: async (ctx, args) =>
    authorizedCurrentStorage(ctx, args.submissionId, await trustedReviewActor(ctx, args.actorUserId, args), false),
});

export const publisherCurrentForMcpActor = internalQuery({
  args: {
    ...reviewActorAttestationArgs,
    submissionId,
    actorUserId: v.id("users"),
  },
  handler: async (ctx, args) =>
    authorizedCurrentStorage(
      ctx,
      args.submissionId,
      await trustedReviewActor(ctx, args.actorUserId, args, "assets:publish", false),
      true,
    ),
});
