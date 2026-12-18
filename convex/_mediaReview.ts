import {
  reviewDecisionSchema,
  reviewRebaseSchema,
  type CommandReceipt,
  type ReviewDecision,
  type ReviewRebase,
} from "../packages/api-contracts/src/media-review";
import type { MutationCtx } from "./_generated/server";
import {
  privateReplacementRequiresElevatedAccess,
  publicKitAvailable,
  reviewerContext,
  type ReviewActor,
} from "./_mediaReview.authority";
import { applyReviewDecision } from "./_mediaReview.decision";
import { reviewSnapshot, displayedPlacementChanged } from "./_mediaReview.snapshot";
import { hasProfileAssetCapacity } from "./_profileAssets";
import { publicationRestrictions } from "./_trustedPublication.restrictions";
import { hash, previousReviewReceipt, storeReviewReceipt } from "./_mediaReview.receipts";
import type { Doc } from "./_generated/dataModel";
import { ConvexError } from "convex/values";

export {
  type ReviewActor,
  trustedReviewActor,
  browserReviewActor,
  assertReviewActorVerified,
  reviewActorAttestationArgs,
  publicKitAvailable,
  reviewerContext,
  activeBatchAssignment,
  hasSubmissionAssignment,
} from "./_mediaReview.authority";
export { outwardReviewSnapshot, reviewSnapshot } from "./_mediaReview.snapshot";
export { legacyDecisionArgs, applyReviewDecision } from "./_mediaReview.decision";
export { hash } from "./_mediaReview.receipts";

type Submission = Doc<"profileMediaSubmissions">;
type Profile = Doc<"profiles">;
type ReviewCheck = {
  submission: Submission;
  profile: Profile;
  actor: ReviewActor;
  args: ReviewDecision;
  snapshot: Awaited<ReturnType<typeof reviewSnapshot>>;
  authority: Awaited<ReturnType<typeof reviewerContext>>;
};

async function loadReviewTarget(ctx: MutationCtx, submissionId: string) {
  const id = ctx.db.normalizeId("profileMediaSubmissions", submissionId);
  const submission = id === null ? null : await ctx.db.get(id);
  const profile = submission === null ? null : await ctx.db.get(submission.profileId);
  if (submission === null || profile === null)
    throw new ConvexError({
      code: "MEDIA_RESOURCE_UNAVAILABLE",
      message: "Media contribution unavailable.",
    });
  return { submission, profile };
}

function reviewUnavailable(submission: Submission, actor: ReviewActor, profile: Profile) {
  if (process.env.VRDEX_PROFILE_MEDIA_SUBMISSIONS_ENABLED !== "true") return "review_disabled";
  if (submission.submitterUserId === actor.user._id) return "self_review";
  if (submission.status !== "submitted" && submission.status !== "under_review") return "already_decided";
  if (submission.expiresAt <= Date.now()) return "expired";
  if (profile.publicationState !== "published" || profile.publicSurfacingState !== "public")
    return "target_unavailable";
}

function decisionConflict({ submission, profile, args, authority, snapshot }: ReviewCheck) {
  if (args.decision === "approve" && profile.claimState !== "unclaimed" && !authority.ownsProfile)
    return "target_claimed";
  if (
    args.decision === "approve" &&
    (submission.requestKind !== "identity_placement" || submission.candidateAssetId !== undefined) &&
    !publicKitAvailable(profile)
  )
    return "target_unavailable";
  if (snapshot.reviewVersion !== args.expectedReviewVersion) return "review_changed";
}

function placementConflict({ submission, profile, snapshot }: ReviewCheck) {
  if (submission.requestKind !== "identity_placement") return;
  if (!submission.candidateAssetId && profile.updatedAt !== submission.targetProfileUpdatedAt) return "target_changed";
  if ((snapshot.currentPlacement?.assetId ?? undefined) !== submission.targetPlacementAssetId)
    return "placement_changed";
  if (!submission.candidateAssetId) return;
  if (displayedPlacementChanged(submission, snapshot)) return "placement_changed";
  if (!snapshot.identityOccupied) return "primary_empty";
}

async function approvalUnavailable(ctx: MutationCtx, { submission, profile, snapshot, authority }: ReviewCheck) {
  if (snapshot.candidate.rendition === null) return "candidate_unavailable";
  if (submission.candidateAssetId && submission.targetPlacementVersion !== snapshot.placementTargetVersion)
    return "placement_changed";
  if (submission.requestKind !== "identity_placement") return;
  if (submission.candidateAssetId) {
    const candidate = await ctx.db.get(submission.candidateAssetId);
    if ((await publicationRestrictions(ctx, profile._id, candidate?.contentSha256)).some(Boolean))
      return "publication_restricted";
  }
  if (
    await privateReplacementRequiresElevatedAccess(
      ctx,
      profile._id,
      snapshot.currentPlacement?.assetId,
      authority.ownsProfile || authority.access.superAdmin,
    )
  )
    return "private_replacement_requires_owner_or_admin";
}

async function assetRefusal(ctx: MutationCtx, { submission, profile }: ReviewCheck) {
  if (!submission.credit.trim()) return "credit_required";
  if (submission.contentSha256 !== undefined && submission.candidateAssetId === undefined) {
    const duplicate = await ctx.db
      .query("profileAssets")
      .withIndex("by_profileId_contentSha256_state", (q) =>
        q.eq("profileId", profile._id).eq("contentSha256", submission.contentSha256).eq("state", "active"),
      )
      .first();
    if (duplicate !== null) return "already_published";
  }
  if (submission.candidateAssetId === undefined && !(await hasProfileAssetCapacity(ctx.db, profile._id, 1)))
    return "capacity_exceeded";
}

async function decisionRefusal(ctx: MutationCtx, check: ReviewCheck) {
  const unavailable = reviewUnavailable(check.submission, check.actor, check.profile) ?? decisionConflict(check);
  if (unavailable) return unavailable;
  if (check.args.decision === "reject")
    return check.args.publicReason === undefined ? "public_reason_required" : undefined;
  return placementConflict(check) ?? (await approvalUnavailable(ctx, check)) ?? (await assetRefusal(ctx, check));
}

export async function decideReviewCommand(
  ctx: MutationCtx,
  input: ReviewDecision,
  actor: ReviewActor,
): Promise<CommandReceipt> {
  const args = reviewDecisionSchema.parse(input);
  const { submission, profile } = await loadReviewTarget(ctx, args.submissionId);
  // Revalidate authority before receipt lookup: losing ownership or the reviewer
  // grant also loses access to historical operation results.
  const authority = await reviewerContext(ctx, profile, actor, submission);
  const inputHash = await hash(args);
  const previous = await previousReviewReceipt(ctx.db, actor.user._id, args.idempotencyKey, inputHash);
  if (previous !== null) return previous;
  const snapshot = await reviewSnapshot(ctx, submission, profile);
  const code = await decisionRefusal(ctx, { args, profile, submission, snapshot, authority, actor });
  const receipt: CommandReceipt = {
    operationId: crypto.randomUUID(),
    operationState: code === undefined ? "committed" : "refused",
    resourceId: submission._id,
    ...(code === undefined ? {} : { code }),
  };
  if (code === undefined) {
    await applyReviewDecision(
      ctx,
      {
        submissionId: submission._id,
        expectedProfileUpdatedAt: profile.updatedAt,
        decision: args.decision,
        privateReason: args.privateReason,
        ...(args.publicReason === undefined ? {} : { publicDisposition: args.publicReason }),
      },
      actor,
      { operationId: receipt.operationId, revision: snapshot.reviewVersion },
    );
    await ctx.db.patch(submission._id, {
      reviewRevision: (submission.reviewRevision ?? 0) + 1,
      ...(args.decision === "approve"
        ? {
            publicationEvidenceRevision: snapshot.reviewVersion,
            publicationOperationId: receipt.operationId,
          }
        : {}),
    });
  }
  return storeReviewReceipt(ctx.db, actor.user._id, args.idempotencyKey, inputHash, submission._id, receipt);
}

export async function rebaseReviewCommand(
  ctx: MutationCtx,
  input: ReviewRebase,
  actor: ReviewActor,
): Promise<CommandReceipt> {
  const args = reviewRebaseSchema.parse(input);
  const { submission, profile } = await loadReviewTarget(ctx, args.submissionId);
  await reviewerContext(ctx, profile, actor, submission);
  const inputHash = await hash({ command: "rebase", ...args });
  const previous = await previousReviewReceipt(ctx.db, actor.user._id, args.idempotencyKey, inputHash);
  if (previous !== null) return previous;
  const snapshot = await reviewSnapshot(ctx, submission, profile);
  const code =
    reviewUnavailable(submission, actor, profile) ??
    (snapshot.reviewVersion !== args.expectedReviewVersion ? "review_changed" : undefined);
  const receipt: CommandReceipt = {
    operationId: crypto.randomUUID(),
    resourceId: submission._id,
    operationState: code ? "refused" : "committed",
    ...(code ? { code } : {}),
  };
  if (!code) {
    await ctx.db.insert("mediaReviewRebases", {
      submissionId: submission._id,
      actorUserId: actor.user._id,
      priorTargetUpdatedAt: submission.targetProfileUpdatedAt,
      currentTargetUpdatedAt: profile.updatedAt,
      priorPlacementAssetId: submission.targetPlacementAssetId,
      currentPlacementAssetId: snapshot.currentPlacement?.assetId,
      priorTargetSnapshot: JSON.stringify({
        profileId: submission.profileId,
        slug: submission.targetProfileSlug,
        displayName: submission.targetProfileDisplayName,
        updatedAt: submission.targetProfileUpdatedAt,
      }),
      currentTargetSnapshot: JSON.stringify({
        profileId: profile._id,
        slug: profile.slug,
        displayName: profile.displayName,
        claimState: profile.claimState,
        publicationState: profile.publicationState,
        publicSurfacingState: profile.publicSurfacingState,
        updatedAt: profile.updatedAt,
      }),
      currentPlacementSnapshot: JSON.stringify({
        placement: snapshot.currentPlacement,
        avatarImageUrl: snapshot.currentAvatarImageUrl,
        automaticImageUrl: snapshot.currentAutomaticImageUrl,
      }),
      priorReviewVersion: snapshot.reviewVersion,
      reviewRevision: (submission.reviewRevision ?? 0) + 1,
      createdAt: Date.now(),
    });
    await ctx.db.patch(submission._id, {
      targetProfileSlug: profile.slug,
      targetProfileDisplayName: profile.displayName,
      targetProfileUpdatedAt: profile.updatedAt,
      targetPlacementAssetId: snapshot.currentPlacement?.assetId,
      ...(submission.candidateAssetId ? { targetPlacementVersion: snapshot.placementTargetVersion } : {}),
      reviewRevision: (submission.reviewRevision ?? 0) + 1,
      updatedAt: Date.now(),
    });
  }
  return storeReviewReceipt(ctx.db, actor.user._id, args.idempotencyKey, inputHash, submission._id, receipt);
}
