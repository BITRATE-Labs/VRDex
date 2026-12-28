import { previousReviewReceipt } from "./_mediaReview.receipts";
import { reviewRebaseSchema, type CommandReceipt } from "../packages/api-contracts/src/media-review";
import { requireActiveBrowserSessionSubject } from "./_browserSessionAuthority";
import type { Id } from "./_generated/dataModel";
import { internalMutation, mutation, type MutationCtx } from "./_generated/server";
import {
  browserReviewActor,
  hash,
  reviewActorAttestationArgs,
  reviewSnapshot,
  trustedReviewActor,
  type ReviewActor,
} from "./_mediaReview";
import { isAssetBackedPlacement } from "./_mediaSubmissionCleanup";
import { PROFILE_MEDIA_SUBMISSION_RETENTION_MS } from "./_profileAssets";
import { OPEN_SUBMISSION_STATUSES } from "./profileMediaSubmissions.policy";
import { submissionId } from "./profileMediaSubmissions.validators";
import { ConvexError, v } from "convex/values";

async function withdrawSubmission(
  ctx: MutationCtx,
  args: { submissionId: Id<"profileMediaSubmissions"> },
  actor?: ReviewActor,
) {
  const { user, subject } = actor ?? (await requireActiveBrowserSessionSubject(ctx));
  const submission = await ctx.db.get(args.submissionId);
  if (submission === null || submission.submitterUserId !== user._id) return false;
  if (!OPEN_SUBMISSION_STATUSES.includes(submission.status as (typeof OPEN_SUBMISSION_STATUSES)[number])) {
    throw new Error("This media contribution can no longer be withdrawn.");
  }
  const now = Date.now();
  await ctx.db.patch(submission._id, {
    status: "withdrawn",
    ...(isAssetBackedPlacement(submission) ? {} : { blobDeleteAfter: now + PROFILE_MEDIA_SUBMISSION_RETENTION_MS }),
    updatedAt: now,
  });
  await ctx.db.insert("profileAuditEvents", {
    profileId: submission.profileId,
    action: "profile_media_submission_withdrawn",
    actor: subject,
    sourceType: "community",
    createdAt: now,
  });
  return true;
}

export const withdraw = mutation({
  args: { submissionId },
  handler: async (ctx, args) => withdrawSubmission(ctx, args),
});

export const withdrawForMcpActor = internalMutation({
  args: { submissionId, actorUserId: v.id("users") },
  returns: v.boolean(),
  handler: async (ctx, { actorUserId, ...args }) =>
    withdrawSubmission(ctx, args, await trustedReviewActor(ctx, actorUserId)),
});

async function withdrawCommand(
  ctx: MutationCtx,
  input: {
    submissionId: string;
    expectedReviewVersion: string;
    idempotencyKey: string;
  },
  actor: ReviewActor,
): Promise<CommandReceipt> {
  const args = reviewRebaseSchema.parse(input);
  const id = ctx.db.normalizeId("profileMediaSubmissions", args.submissionId);
  const submission = id ? await ctx.db.get(id) : null;
  if (!submission || submission.submitterUserId !== actor.user._id)
    throw new ConvexError({
      code: "MEDIA_RESOURCE_UNAVAILABLE",
      message: "SUBMISSION_UNAVAILABLE",
    });
  const inputHash = await hash({ command: "withdraw", ...args });
  const previous = await previousReviewReceipt(ctx.db, actor.user._id, args.idempotencyKey, inputHash);
  if (previous !== null) return previous;
  const profile = await ctx.db.get(submission.profileId);
  const code = !profile
    ? "target_unavailable"
    : !(OPEN_SUBMISSION_STATUSES as readonly string[]).includes(submission.status)
      ? "already_decided"
      : (await reviewSnapshot(ctx, submission, profile)).reviewVersion !== args.expectedReviewVersion
        ? "review_changed"
        : undefined;
  if (!code) await withdrawSubmission(ctx, { submissionId: submission._id }, actor);
  const receipt: CommandReceipt = {
    operationId: crypto.randomUUID(),
    operationState: code ? "refused" : "committed",
    resourceId: String(submission._id),
    ...(code ? { code } : {}),
  };
  await ctx.db.insert("mediaReviewReceipts", {
    actorUserId: actor.user._id,
    submissionId: submission._id,
    idempotencyKey: args.idempotencyKey,
    inputHash,
    receipt,
    createdAt: Date.now(),
  });
  return receipt;
}

const withdrawalArgs = {
  submissionId,
  expectedReviewVersion: v.string(),
  idempotencyKey: v.string(),
};

export const withdrawWithReceipt = mutation({
  args: withdrawalArgs,
  handler: async (ctx, args) => withdrawCommand(ctx, args, await browserReviewActor(ctx)),
});

export const withdrawWithReceiptForMcpActor = internalMutation({
  args: {
    ...withdrawalArgs,
    ...reviewActorAttestationArgs,
    actorUserId: v.id("users"),
  },
  handler: async (
    ctx,
    { actorUserId, emailVerified, emailVerificationAttestedAt, oauthTokenId, oauthClientId, oauthResource, ...args },
  ) =>
    withdrawCommand(
      ctx,
      args,
      await trustedReviewActor(
        ctx,
        actorUserId,
        {
          emailVerified,
          emailVerificationAttestedAt,
          oauthTokenId,
          oauthClientId,
          oauthResource,
        },
        "assets:contribute",
      ),
    ),
});
