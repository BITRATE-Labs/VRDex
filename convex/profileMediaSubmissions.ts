import { mcpRevisionArgs, authorizedRevision, requireMediaAdministrator } from "./profileMediaSubmissions.authority";
import { contributionManageCommandSchema } from "../packages/api-contracts/src/media-review";
import { getAccountFeatureAccess } from "./_accountFeatures";
import { requireActiveBrowserSessionSubject } from "./_browserSessionAuthority";
import {
  effectiveContributionPolicy,
  insertMediaSubmission,
  registerLegacyContribution,
} from "./_contributionCapacity";
import type { Doc } from "./_generated/dataModel";
import { internalMutation, internalQuery, mutation, query, type QueryCtx } from "./_generated/server";
import { identityEmailVerified } from "./_identity";
import {
  contributionManageCommand,
  contributionPlacementCommand,
  proposeContributionPlacement,
  publishedContributionDetail,
} from "./_mediaContributionCommands";
import {
  applyReviewDecision,
  assertReviewActorVerified,
  browserReviewActor,
  decideReviewCommand,
  legacyDecisionArgs,
  rebaseReviewCommand,
  reviewActorAttestationArgs,
  reviewerContext,
  trustedReviewActor,
  type ReviewActor,
} from "./_mediaReview";
import {
  PROFILE_ASSET_UPLOAD_INTENT_TTL_MS,
  createProfileAssetUploadIntentRecord,
  normalizeProfileAssetFileName,
  normalizeProfileAssetSourceUrl,
  sanitizeProfileAssetAltText,
  sanitizeProfileAssetCredit,
  sanitizeProfileAssetCreditUrl,
  sanitizeProfileAssetLabel,
} from "./_profileAssets";
import { readScopedPagination, writeScopedPagination } from "./_reviewCursor";
import { recordPublicationRestriction } from "./_trustedPublication";
import {
  assertContributionsEnabled,
  assertEligibleTarget,
  assertSubmissionRateLimits,
  openSubmissionCountForProfile,
  openSubmissionCountForUser,
  requestedPlacement,
  sanitizeNote,
} from "./profileMediaSubmissions.policy";
import { authorizedCandidateStorage } from "./profileMediaSubmissions.storage";
import {
  candidateStorageValidator,
  rebaseArgs,
  receiptValidator,
  submissionId,
} from "./profileMediaSubmissions.validators";
import { paginationOptsValidator, type PaginationOptions } from "convex/server";
import { ConvexError, v } from "convex/values";

export {
  openSubmissionCountForUser,
  openSubmissionCountForProfile,
  assertSubmissionRateLimits,
  assertEligibleTarget,
} from "./profileMediaSubmissions.policy";
export {
  prepareMcpMediaSubmission,
  claimMcpMediaSubmissionImport,
  markMcpMediaSubmissionImported,
} from "./profileMediaSubmissions.imports";
export {
  hasDuplicateMcpMediaSubmissionImport,
  retryMcpMediaSubmissionImport,
  failMcpMediaSubmissionImport,
  getMcpMediaSubmissionImportState,
  getMcpContributorIdentity,
  listMcpMediaSubmissionsForActor,
} from "./profileMediaSubmissions.mcp";
export {
  listMine,
  listMinePage,
  listMinePageForMcpActor,
  getMine,
  getMineForMcpActor,
} from "./profileMediaSubmissions.mine";
export { listForReview, listForReviewForMcpActor } from "./profileMediaSubmissions.review";
export {
  withdraw,
  withdrawForMcpActor,
  withdrawWithReceipt,
  withdrawWithReceiptForMcpActor,
} from "./profileMediaSubmissions.withdrawal";
export {
  prepareDueBlobCleanupCore,
  markBlobCleanupCompleteCore,
  prepareDueBlobCleanup,
  markBlobCleanupComplete,
  setBlobLegalHold,
} from "./profileMediaSubmissions.cleanup";
export {
  reviewDetail,
  reviewDetailForMcpActor,
  candidateForMcpActor,
  getCurrentForStorage,
  currentForMcpActor,
  publisherCurrentForMcpActor,
} from "./profileMediaSubmissions.storage";
export {
  publisherDetail,
  publisherDetailForMcpActor,
  publisherCandidateForMcpActor,
  publisherCandidateForStorage,
  publish,
  publishForMcpActor,
  declarePublicationEvidence,
  declarePublicationEvidenceForMcpActor,
  recordPublicationDispute,
  publisherPublications,
} from "./profileMediaSubmissions.publisher";

const contributionCommandArgs = {
  submissionId,
  expectedContributionVersion: v.string(),
  idempotencyKey: v.string(),
};

const placementCommandArgs = {
  ...contributionCommandArgs,
  action: v.union(v.literal("select_primary"), v.literal("clear_primary")),
};

const nullableText = v.optional(v.union(v.string(), v.null()));

const contributionMetadataPatch = v.object({
  label: nullableText,
  altText: nullableText,
  credit: nullableText,
  creditUrl: nullableText,
  sourceUrl: nullableText,
  sourceDescription: nullableText,
});

const manageCommandArgs = {
  ...contributionCommandArgs,
  action: v.union(v.literal("update_metadata"), v.literal("remove")),
  metadata: v.optional(contributionMetadataPatch),
};

export const contributionDetail = query({
  args: { submissionId },
  handler: async (ctx, args) => {
    try {
      return await publishedContributionDetail(ctx, args.submissionId, await browserReviewActor(ctx));
    } catch (error) {
      if (
        error instanceof ConvexError &&
        typeof error.data === "object" &&
        error.data?.code === "MEDIA_RESOURCE_UNAVAILABLE"
      )
        return null;
      throw error;
    }
  },
});

export const contributionDetailForMcpActor = internalQuery({
  args: { submissionId, actorUserId: v.id("users"), ...reviewActorAttestationArgs },
  handler: async (ctx, args) => {
    const actor = await trustedReviewActor(ctx, args.actorUserId, args, "assets:contribute", false);
    try {
      return await publishedContributionDetail(ctx, args.submissionId, actor);
    } catch (error) {
      if (
        error instanceof ConvexError &&
        typeof error.data === "object" &&
        error.data?.code === "MEDIA_RESOURCE_UNAVAILABLE"
      )
        return null;
      throw error;
    }
  },
});

export const placeContribution = mutation({
  args: placementCommandArgs,
  handler: async (ctx, args) => contributionPlacementCommand(ctx, args, await browserReviewActor(ctx)),
});

export const placeContributionForMcpActor = internalMutation({
  args: { ...placementCommandArgs, actorUserId: v.id("users"), ...reviewActorAttestationArgs },
  handler: async (ctx, args) =>
    contributionPlacementCommand(
      ctx,
      {
        submissionId: args.submissionId,
        expectedContributionVersion: args.expectedContributionVersion,
        idempotencyKey: args.idempotencyKey,
        action: args.action,
      },
      await trustedReviewActor(ctx, args.actorUserId, args, "assets:publish"),
    ),
});

export const proposePlacement = mutation({
  args: contributionCommandArgs,
  handler: async (ctx, args) => proposeContributionPlacement(ctx, args, await browserReviewActor(ctx)),
});

export const proposePlacementForMcpActor = internalMutation({
  args: { ...contributionCommandArgs, actorUserId: v.id("users"), ...reviewActorAttestationArgs },
  handler: async (ctx, args) =>
    proposeContributionPlacement(
      ctx,
      {
        submissionId: args.submissionId,
        expectedContributionVersion: args.expectedContributionVersion,
        idempotencyKey: args.idempotencyKey,
      },
      await trustedReviewActor(ctx, args.actorUserId, args, "assets:contribute"),
    ),
});

async function checkUploadCapacity(ctx: QueryCtx, user: Doc<"users">, profile: Doc<"profiles">, now: number) {
  const admissionPolicy = await effectiveContributionPolicy(ctx.db, user._id);
  if (
    admissionPolicy.limits.openActor !== null &&
    (await openSubmissionCountForUser(ctx, user._id, now)) >= admissionPolicy.limits.openActor
  ) {
    throw new Error(
      admissionPolicy.tier === "ordinary"
        ? "You already have three media contributions awaiting a decision."
        : `You already have ${admissionPolicy.limits.openActor} media contributions awaiting a decision.`,
    );
  }
  if (
    admissionPolicy.limits.openTarget !== null &&
    (await openSubmissionCountForProfile(ctx, profile._id, now)) >= admissionPolicy.limits.openTarget
  ) {
    throw new Error(
      admissionPolicy.tier === "ordinary"
        ? "This profile already has two media contributions awaiting a decision."
        : `This profile already has ${admissionPolicy.limits.openTarget} media contributions awaiting a decision.`,
    );
  }

  await assertSubmissionRateLimits(ctx, user._id, profile._id, now);
}
export const createUploadIntent = mutation({
  args: {
    profileId: v.id("profiles"),
    requestedPlacement,
    originalFileName: v.string(),
    mimeType: v.string(),
    byteSize: v.number(),
    sourceUrl: v.string(),
    label: v.optional(v.string()),
    altText: v.optional(v.string()),
    credit: v.string(),
    creditUrl: v.optional(v.string()),
    contributorNote: v.optional(v.string()),
    expectedProfileUpdatedAt: v.number(),
  },
  handler: async (ctx, args) => {
    assertContributionsEnabled();
    const { user, subject } = await requireActiveBrowserSessionSubject(ctx);
    if (!(await identityEmailVerified(ctx)) || user.email === undefined) {
      throw new ConvexError({ code: "MEDIA_EMAIL_UNVERIFIED", message: "Verify email" });
    }
    const profile = assertEligibleTarget(await ctx.db.get(args.profileId), "gallery", true);
    if (profile.updatedAt !== args.expectedProfileUpdatedAt) {
      throw new ConvexError({ code: "MEDIA_PROFILE_CHANGED", message: "Refresh profile" });
    }
    const sourceUrl = normalizeProfileAssetSourceUrl(args.sourceUrl);
    const now = Date.now();
    await checkUploadCapacity(ctx, user, profile, now);
    const originalFileName = normalizeProfileAssetFileName(args.originalFileName);
    const credit = sanitizeProfileAssetCredit(args.credit);
    if (sourceUrl === undefined || originalFileName === undefined || credit === undefined) {
      throw new ConvexError({
        code: "MEDIA_INPUT_INVALID",
        message: "A source URL, file name, and credit are required.",
      });
    }
    const label = sanitizeProfileAssetLabel(args.label) ?? "Image";
    const altText = sanitizeProfileAssetAltText(args.altText);
    const creditUrl = sanitizeProfileAssetCreditUrl(args.creditUrl);
    const contributorNote = sanitizeNote(args.contributorNote, 500);
    const submissionId = await insertMediaSubmission(ctx.db, {
      profileId: profile._id,
      targetProfileSlug: profile.slug,
      targetProfileDisplayName: profile.displayName,
      submitterUserId: user._id,
      submitter: subject,
      requestKind: "kit_asset",
      requestedPlacement: "gallery",
      originalFileName,
      sourceUrl,
      ...(label !== undefined ? { label } : {}),
      ...(altText !== undefined ? { altText } : {}),
      credit,
      ...(creditUrl !== undefined ? { creditUrl } : {}),
      ...(contributorNote !== undefined ? { contributorNote } : {}),
      status: "upload_pending",
      targetProfileUpdatedAt: profile.updatedAt,

      expiresAt: now + PROFILE_ASSET_UPLOAD_INTENT_TTL_MS,
      createdAt: now,
      updatedAt: now,
    });
    const intent = await createProfileAssetUploadIntentRecord(ctx.db, {
      requestedBy: subject,
      targetProfileId: profile._id,
      targetSubmissionId: submissionId,
      purpose: "community_proposal",
      sourceUrl,
      originalFileName,
      mimeType: args.mimeType,
      byteSize: args.byteSize,
      label,
      altText,
      credit,
      creditUrl,
      placements: ["gallery"],
      source: "community_submitted",
      now,
    });
    await registerLegacyContribution(ctx.db, intent.intentId, user._id, profile._id, args.byteSize);
    await ctx.db.patch(submissionId, { uploadIntentId: intent.intentId, updatedAt: now });
    await ctx.db.insert("profileAuditEvents", {
      profileId: profile._id,
      action: "profile_media_submission_created",
      actor: subject,
      sourceType: "community",
      createdAt: now,
    });
    return {
      submissionId,
      intentId: intent.intentId,
      uploadToken: intent.uploadToken,
      uploadUrl: `/api/v0/profile-assets/upload-intents/${intent.intentId}`,
      ...(process.env.VRDEX_PROFILE_MEDIA_DIRECT_UPLOAD_ENABLED === "true"
        ? { directUploadUrl: `/api/v0/profile-assets/upload-intents/${intent.intentId}/direct-upload` }
        : {}),
      uploadTokenHeader: "x-vrdex-upload-token",
      expiresAt: intent.expiresAt,
    };
  },
});

export const getReviewAccess = query({
  args: {},
  handler: async (ctx) => {
    const { user } = await requireActiveBrowserSessionSubject(ctx);
    const access = await getAccountFeatureAccess(ctx.db, user._id);
    const ownerships = await ctx.db
      .query("profileOwners")
      .withIndex("by_userId_state", (query) => query.eq("userId", user._id).eq("state", "active"))
      .collect();
    const profiles = (await Promise.all(ownerships.map((ownership) => ctx.db.get(ownership.profileId)))).filter(
      (profile): profile is Doc<"profiles"> => profile !== null,
    );
    return {
      superAdmin: access.superAdmin,
      canReviewMedia: access.canReviewMedia,
      canPublishMedia: access.canPublishMedia,
      profiles: profiles.map((profile) => ({
        profileId: profile._id,
        slug: profile.slug,
        displayName: profile.displayName,
        profileType: profile.profileType,
      })),
    };
  },
});

export const getCandidateForStorage = query({
  args: { submissionId },
  returns: candidateStorageValidator,
  handler: async (ctx, args) => authorizedCandidateStorage(ctx, args.submissionId),
});

export const startReview = mutation({
  args: { submissionId },
  handler: async (ctx, args) => {
    assertContributionsEnabled();
    const submission = await ctx.db.get(args.submissionId);
    if (submission === null || submission.status !== "submitted") {
      throw new Error("This media contribution is not awaiting review.");
    }
    if (submission.expiresAt <= Date.now()) {
      throw new Error("This media contribution has expired.");
    }
    const profile = await ctx.db.get(submission.profileId);
    if (profile === null) throw new Error("The target profile no longer exists.");
    const { subject, user } = await reviewerContext(ctx, profile, undefined, submission);
    if (submission.submitterUserId === user._id) {
      throw new Error("You cannot review your own media contribution.");
    }
    const now = Date.now();
    await ctx.db.patch(submission._id, {
      status: "under_review",
      reviewer: subject,
      updatedAt: now,
    });
    return true;
  },
});

export const decide = mutation({ args: legacyDecisionArgs, handler: applyReviewDecision });

export const suppressApprovedAsset = mutation({
  args: {
    submissionId,
    reason: v.string(),
  },
  handler: async (ctx, args) => {
    const { user, subject } = await requireMediaAdministrator(ctx);
    const reason = sanitizeNote(args.reason, 1_000);
    if (reason === undefined) throw new Error("A suppression reason is required.");
    const submission = await ctx.db.get(args.submissionId);
    if (submission === null || submission.approvedAssetId === undefined) {
      throw new Error("This contribution has no approved asset.");
    }
    const asset = await ctx.db.get(submission.approvedAssetId);
    if (asset === null || asset.profileId !== submission.profileId || asset.source !== "community_submitted") {
      throw new Error("The approved contribution asset no longer matches this submission.");
    }
    if (asset.moderatorSuppressedAt !== undefined) return { suppressed: false };
    const now = Date.now();
    await recordPublicationRestriction(ctx, submission, user._id, "suppression");
    await ctx.db.patch(asset._id, {
      state: "deleted",
      deletedAt: now,
      moderatorSuppressedAt: now,
      updatedAt: now,
    });
    await ctx.db.insert("profileAuditEvents", {
      profileId: submission.profileId,
      action: "profile_media_submission_asset_suppressed",
      actor: subject,
      sourceType: "moderator",
      note: reason,
      createdAt: now,
    });
    return { suppressed: true };
  },
});

const receiptDecisionArgs = {
  submissionId,
  expectedReviewVersion: v.string(),
  decision: v.union(v.literal("approve"), v.literal("reject")),
  privateReason: v.string(),
  publicReason: v.optional(v.string()),
  idempotencyKey: v.string(),
};

export const manageContribution = mutation({
  args: manageCommandArgs,
  returns: receiptValidator,
  handler: async (ctx, args) =>
    contributionManageCommand(ctx, contributionManageCommandSchema.parse(args), await browserReviewActor(ctx)),
});

export const manageContributionForMcpActor = internalMutation({
  args: { ...manageCommandArgs, actorUserId: v.id("users"), ...reviewActorAttestationArgs },
  returns: receiptValidator,
  handler: async (
    ctx,
    { actorUserId, emailVerified, emailVerificationAttestedAt, oauthTokenId, oauthClientId, oauthResource, ...args },
  ) =>
    contributionManageCommand(
      ctx,
      contributionManageCommandSchema.parse(args),
      await trustedReviewActor(
        ctx,
        actorUserId,
        { emailVerified, emailVerificationAttestedAt, oauthTokenId, oauthClientId, oauthResource },
        "assets:contribute",
      ),
    ),
});

export const decideWithReceipt = mutation({
  args: receiptDecisionArgs,
  returns: receiptValidator,
  handler: async (ctx, args) => decideReviewCommand(ctx, args, await browserReviewActor(ctx)),
});

export const decideForMcpActor = internalMutation({
  args: {
    ...reviewActorAttestationArgs,
    ...receiptDecisionArgs,
    actorUserId: v.id("users"),
  },
  returns: receiptValidator,
  handler: async (
    ctx,
    { actorUserId, emailVerified, emailVerificationAttestedAt, oauthTokenId, oauthClientId, oauthResource, ...args },
  ) =>
    decideReviewCommand(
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
        "assets:review:write",
      ),
    ),
});

export const rebase = mutation({
  args: rebaseArgs,
  returns: receiptValidator,
  handler: async (ctx, args) => rebaseReviewCommand(ctx, args, await browserReviewActor(ctx)),
});

export const rebaseForMcpActor = internalMutation({
  args: mcpRevisionArgs,
  returns: receiptValidator,
  handler: async (ctx, input) => {
    const { args, actor } = await authorizedRevision(ctx, input, "assets:review:write");
    return rebaseReviewCommand(ctx, args, actor);
  },
});

async function assignedBatchPage(ctx: QueryCtx, args: { paginationOpts: PaginationOptions }, actor: ReviewActor) {
  assertReviewActorVerified(actor);
  const access = await getAccountFeatureAccess(ctx.db, actor.user._id);
  if (!access.canReviewMedia) return { page: [], isDone: true, continueCursor: "" };
  if (args.paginationOpts.numItems < 1 || args.paginationOpts.numItems > 40) throw new Error("Invalid review page.");
  const scope = `assignments:${actor.user._id}`;
  const result = await ctx.db
    .query("contributionBatchReviewers")
    .withIndex("by_reviewer_active_expiresAt", (q) =>
      q.eq("reviewerUserId", actor.user._id).eq("active", true).gt("expiresAt", Date.now()),
    )
    .paginate(readScopedPagination(args.paginationOpts, scope));
  const page = [];
  for (const assignment of result.page) {
    const batch = await ctx.db.get(assignment.batchId);
    if (batch) page.push({ batchId: batch._id, label: batch.label });
  }
  return {
    ...writeScopedPagination(result, scope),
    page,
  };
}

export const assignedReviewBatches = query({
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, args) => assignedBatchPage(ctx, args, await browserReviewActor(ctx)),
});

export const assignedReviewBatchesForMcpActor = internalQuery({
  args: {
    ...reviewActorAttestationArgs,
    actorUserId: v.id("users"),
    paginationOpts: paginationOptsValidator,
  },
  handler: async (ctx, args) => assignedBatchPage(ctx, args, await trustedReviewActor(ctx, args.actorUserId, args)),
});

export const setBatchReviewer = mutation({
  args: {
    batchId: v.id("contributionBatches"),
    reviewerUserId: v.id("users"),
    active: v.boolean(),
    expiresAt: v.number(),
    reason: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const actor = await browserReviewActor(ctx);
    assertReviewActorVerified(actor);
    if (!(await getAccountFeatureAccess(ctx.db, actor.user._id)).superAdmin)
      throw new Error("Super admin access is required.");
    const batch = await ctx.db.get(args.batchId);
    if (!batch || !(await ctx.db.get(args.reviewerUserId))) throw new Error("BATCH_UNAVAILABLE");
    if (
      args.active &&
      (batch.actorUserId === args.reviewerUserId || !Number.isFinite(args.expiresAt) || args.expiresAt <= Date.now())
    )
      throw new Error("ASSIGNMENT_INVALID");
    const old = await ctx.db
      .query("contributionBatchReviewers")
      .withIndex("by_batch_reviewer", (q) => q.eq("batchId", args.batchId).eq("reviewerUserId", args.reviewerUserId))
      .unique();
    const { reason, ...assignment } = args;
    if (reason !== undefined && (!reason.trim() || reason.length > 1000)) throw new Error("ASSIGNMENT_REASON_INVALID");
    if (old) await ctx.db.patch(old._id, assignment);
    else await ctx.db.insert("contributionBatchReviewers", assignment);
    await ctx.db.insert("contributionReviewerAuditEvents", {
      ...assignment,
      actorUserId: actor.user._id,
      reason: reason?.trim() ?? "Legacy assignment command",
      createdAt: Date.now(),
    });
    return null;
  },
});
