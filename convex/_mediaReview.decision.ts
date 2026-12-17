import { transferPublishedCharge } from "./_contributionCapacity";
import type { Id, Doc } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { hash } from "./_mediaReview.receipts";
import {
  privateReplacementRequiresElevatedAccess,
  publicKitAvailable,
  reviewerContext,
  type ReviewActor,
} from "./_mediaReview.authority";
import { reviewSnapshot, displayedPlacementChanged } from "./_mediaReview.snapshot";
import { isAssetBackedPlacement } from "./_mediaSubmissionCleanup";
import {
  PROFILE_MEDIA_SUBMISSION_RETENTION_MS,
  consumeProfileAssetUploads,
  sanitizeProfileAssetAltText,
  sanitizeProfileAssetCredit,
  sanitizeProfileAssetCreditUrl,
  sanitizeProfileAssetLabel,
  selectProfileAssetIdentity,
} from "./_profileAssets";
import { publicationRestrictions, recordPublicationRestriction } from "./_trustedPublication.restrictions";
import { ConvexError, v } from "convex/values";

function assertContributionsEnabled() {
  if (process.env.VRDEX_PROFILE_MEDIA_SUBMISSIONS_ENABLED !== "true")
    throw new ConvexError({
      code: "MEDIA_CONTRIBUTIONS_DISABLED",
      message: "Profile media contributions are not enabled.",
    });
}

function sanitizeNote(value: string | undefined, maxLength: number) {
  return value?.trim().replace(/\s+/g, " ").slice(0, maxLength) || undefined;
}

const submissionId = v.id("profileMediaSubmissions");

const requestedPlacement = v.union(v.literal("profile_image"), v.literal("primary_logo"));

export const legacyDecisionArgs = {
  submissionId,
  decision: v.union(v.literal("approve"), v.literal("reject")),
  expectedProfileUpdatedAt: v.number(),
  finalPlacement: v.optional(requestedPlacement),
  label: v.optional(v.string()),
  altText: v.optional(v.string()),
  credit: v.optional(v.string()),
  creditUrl: v.optional(v.string()),
  publicDisposition: v.optional(v.string()),
  privateReason: v.string(),
};

type LegacyDecision = {
  submissionId: Id<"profileMediaSubmissions">;
  decision: "approve" | "reject";
  expectedProfileUpdatedAt: number;
  finalPlacement?: "profile_image" | "primary_logo";
  label?: string;
  altText?: string;
  credit?: string;
  creditUrl?: string;
  publicDisposition?: string;
  privateReason: string;
};

type Submission = Doc<"profileMediaSubmissions">;
type Profile = Doc<"profiles">;
type Authority = Awaited<ReturnType<typeof reviewerContext>>;

async function loadPendingDecision(ctx: MutationCtx, submissionId: Submission["_id"], actor?: ReviewActor) {
  assertContributionsEnabled();
  const submission = await ctx.db.get(submissionId);
  if (submission === null || (submission.status !== "submitted" && submission.status !== "under_review")) {
    throw new Error("This media contribution is not awaiting a decision.");
  }
  const now = Date.now();
  if (submission.expiresAt <= now) {
    throw new Error("This media contribution has expired.");
  }
  const profile = await ctx.db.get(submission.profileId);
  if (profile === null || profile.publicationState !== "published" || profile.publicSurfacingState !== "public") {
    throw new Error("The target profile is no longer public.");
  }
  const authority = await reviewerContext(ctx, profile, actor, submission);
  return { submission, profile, authority, now };
}

function assertDecisionTarget(
  args: LegacyDecision,
  submission: Submission,
  profile: Profile,
  { user, ownsProfile }: Authority,
) {
  if (args.decision === "approve" && profile.claimState !== "unclaimed" && !ownsProfile)
    throw new ConvexError({
      code: "MEDIA_TARGET_CLAIMED",
      message: "This profile has been claimed. Its owner manages its media.",
    });
  if (
    args.decision === "approve" &&
    (submission.requestKind !== "identity_placement" || submission.candidateAssetId !== undefined) &&
    !publicKitAvailable(profile)
  )
    throw new ConvexError({ code: "MEDIA_RESOURCE_UNAVAILABLE", message: "Media contribution unavailable." });
  if (submission.submitterUserId === user._id) {
    throw new ConvexError({
      code: "MEDIA_SELF_REVIEW",
      message: "You cannot decide your own media contribution.",
    });
  }
  if (
    profile.updatedAt !== args.expectedProfileUpdatedAt ||
    (submission.requestKind === "identity_placement" &&
      !submission.candidateAssetId &&
      args.decision === "approve" &&
      profile.updatedAt !== submission.targetProfileUpdatedAt)
  ) {
    throw new ConvexError({
      code: "MEDIA_PROFILE_CHANGED",
      message: "The target profile changed. Refresh before deciding.",
    });
  }
}

async function requirePlacementCandidate(
  ctx: MutationCtx,
  submission: Submission,
  profile: Profile,
  candidateAssetId: Id<"profileAssets">,
  elevated: boolean,
) {
  const candidate = await ctx.db.get(candidateAssetId);
  const snapshot = await reviewSnapshot(ctx, submission, profile);
  if (displayedPlacementChanged(submission, snapshot))
    throw new Error("The displayed identity placement changed. Refresh before deciding.");
  if (!snapshot.identityOccupied) throw new Error("Replacement requires an occupied identity placement.");
  if (!candidate || !snapshot.candidate.rendition) throw new Error("The placement candidate is unavailable.");
  if ((await publicationRestrictions(ctx, profile._id, candidate.contentSha256)).some(Boolean))
    throw new ConvexError({ code: "MEDIA_PUBLICATION_RESTRICTED", message: "Media contribution unavailable." });
  if (submission.targetPlacementVersion !== snapshot.placementTargetVersion)
    throw new Error("The profile media placement changed. Rebase before deciding.");
  if ((snapshot.currentPlacement?.assetId ?? undefined) !== submission.targetPlacementAssetId)
    throw new Error("The profile media placement changed. Refresh before deciding.");
  if (await privateReplacementRequiresElevatedAccess(ctx, profile._id, snapshot.currentPlacement?.assetId, elevated))
    throw new Error("Private replacement requires profile owner or admin access.");
  return candidate;
}

async function requireSubmittedUpload(ctx: MutationCtx, submission: Submission, profile: Profile, elevated: boolean) {
  if (submission.uploadIntentId === undefined) {
    throw new Error("The submitted media upload is missing.");
  }
  const intent = await ctx.db.get(submission.uploadIntentId);
  if (
    intent === null ||
    intent.state !== "uploaded" ||
    intent.purpose !== "community_proposal" ||
    intent.targetSubmissionId !== submission._id ||
    intent.targetProfileId !== profile._id
  ) {
    throw new Error("The submitted media upload is not ready for approval.");
  }
  const placement = await currentPlacement(ctx, profile, submission);
  if (submission.requestKind === "identity_placement")
    await checkReplacement(ctx, submission, profile, placement, elevated);
  if (intent.contentSha256 !== undefined) {
    const existing = await ctx.db
      .query("profileAssets")
      .withIndex("by_profileId_contentSha256_state", (q) =>
        q.eq("profileId", profile._id).eq("contentSha256", intent.contentSha256).eq("state", "active"),
      )
      .first();
    if (existing !== null) throw new Error("This image is already published on the profile.");
  }
  return intent;
}

async function currentPlacement(ctx: MutationCtx, profile: Profile, submission: Submission) {
  return ctx.db
    .query("profileAssetPlacements")
    .withIndex("by_profileId_placement_state_position", (query) =>
      query.eq("profileId", profile._id).eq("placement", submission.requestedPlacement).eq("state", "active"),
    )
    .first();
}

async function checkReplacement(
  ctx: MutationCtx,
  submission: Submission,
  profile: Profile,
  placement: Doc<"profileAssetPlacements"> | null,
  elevated: boolean,
) {
  if ((placement?.assetId ?? undefined) !== submission.targetPlacementAssetId)
    throw new Error("The profile media placement changed. Refresh before deciding.");
  if (await privateReplacementRequiresElevatedAccess(ctx, profile._id, placement?.assetId, elevated))
    throw new Error("Private replacement requires profile owner or admin access.");
}

function approvalMetadata(args: LegacyDecision, submission: Submission) {
  const finalLabel = sanitizeProfileAssetLabel("label" in args ? args.label : submission.label) ?? "Image";
  const finalAltText = "altText" in args ? sanitizeProfileAssetAltText(args.altText) : submission.altText;
  const finalCredit = "credit" in args ? sanitizeProfileAssetCredit(args.credit) : submission.credit;
  const finalCreditUrl = "creditUrl" in args ? sanitizeProfileAssetCreditUrl(args.creditUrl) : submission.creditUrl;
  if (finalCredit === undefined) {
    throw new Error("Asset credit is required before approval.");
  }
  return { finalLabel, finalAltText, finalCredit, finalCreditUrl };
}

async function recordLegacyApproval(
  ctx: MutationCtx,
  args: LegacyDecision,
  userId: Id<"users">,
  submission: Submission,
  operationId: string,
  now: number,
) {
  await ctx.db.insert("mediaReviewReceipts", {
    actorUserId: userId,
    idempotencyKey: `legacy:${operationId}`,
    inputHash: await hash(args),
    submissionId: submission._id,
    receipt: {
      operationId: operationId,
      operationState: "committed",
      resourceId: submission._id,
    },
    createdAt: now,
  });
}

export async function applyReviewDecision(
  ctx: MutationCtx,
  args: LegacyDecision,
  actor?: ReviewActor,
  commandEvidence?: { operationId: string; revision: string },
) {
  const { submission, profile, authority, now } = await loadPendingDecision(ctx, args.submissionId, actor);
  const { user, subject, ownsProfile, access } = authority;
  assertDecisionTarget(args, submission, profile, authority);
  const privateReason = sanitizeNote(args.privateReason, 1_000);
  if (privateReason === undefined) throw new Error("A private review reason is required.");
  const publicDisposition = sanitizeNote(args.publicDisposition, 240);
  if (args.decision === "reject") return rejectSubmission();
  if (submission.requestKind === "identity_placement" && submission.candidateAssetId)
    return approvePlacement(submission.candidateAssetId);

  const intent = await requireSubmittedUpload(ctx, submission, profile, ownsProfile || access.superAdmin);

  const { finalLabel, finalAltText, finalCredit, finalCreditUrl } = approvalMetadata(args, submission);
  const publicationEvidence = commandEvidence ?? {
    operationId: crypto.randomUUID(),
    revision: (await reviewSnapshot(ctx, submission, profile)).reviewVersion,
  };
  const assetIds = await consumeProfileAssetUploads(ctx.db, {
    profileId: profile._id,
    requestedBy: intent.requestedBy,
    approvedSubmissionId: submission._id,
    uploads: [
      {
        intentId: intent._id,
        uploadToken: intent.uploadToken,
        label: finalLabel,
        altText: finalAltText,
        credit: finalCredit,
        creditUrl: finalCreditUrl,
        placements: ["gallery"],
      },
    ],
    source: "community_submitted",
    now,
  });
  const approvedAssetId = assetIds[0];
  if (approvedAssetId === undefined) throw new Error("Media approval did not create an asset.");
  if (!commandEvidence)
    await recordLegacyApproval(ctx, args, user._id, submission, publicationEvidence.operationId, now);
  await transferPublishedCharge(ctx.db, submission);
  await ctx.db.patch(submission._id, {
    status: "approved",
    reviewer: subject,
    reviewedAt: now,
    publicationMethod: "independent_review",
    publicationActorUserId: user._id,
    publicationEvidenceRevision: publicationEvidence.revision,
    publicationOperationId: publicationEvidence.operationId,
    ...(publicDisposition !== undefined ? { publicDisposition } : {}),
    privateReason,
    decisionProfileUpdatedAt: profile.updatedAt,
    approvedAssetId,
    updatedAt: now,
  });
  await ctx.db.insert("profileAuditEvents", {
    profileId: profile._id,
    action: "profile_media_submission_approved",
    actor: subject,
    sourceType: ownsProfile ? "owner" : "moderator",
    createdAt: now,
  });
  return { status: "approved" as const, assetId: approvedAssetId };
  async function rejectSubmission() {
    if (submission.requestKind !== "identity_placement")
      await recordPublicationRestriction(ctx, submission, user._id, "rejection");
    if (publicDisposition === undefined) {
      throw new Error("A contributor-visible rejection reason is required.");
    }
    await ctx.db.patch(submission._id, {
      status: "rejected",
      reviewer: subject,
      reviewedAt: now,
      publicDisposition,
      privateReason,
      decisionProfileUpdatedAt: profile.updatedAt,
      ...(isAssetBackedPlacement(submission) ? {} : { blobDeleteAfter: now + PROFILE_MEDIA_SUBMISSION_RETENTION_MS }),
      updatedAt: now,
    });
    await ctx.db.insert("profileAuditEvents", {
      profileId: profile._id,
      action: "profile_media_submission_rejected",
      actor: subject,
      sourceType: "moderator",
      createdAt: now,
    });
    return { status: "rejected" as const };
  }
  async function approvePlacement(candidateAssetId: Id<"profileAssets">) {
    const candidate = await requirePlacementCandidate(
      ctx,
      submission,
      profile,
      candidateAssetId,
      ownsProfile || access.superAdmin,
    );
    if (!submission.uploadIntentId && !commandEvidence)
      throw new ConvexError({ code: "MEDIA_REVIEW_VERSION_REQUIRED" });
    const operationId = commandEvidence?.operationId ?? crypto.randomUUID();
    if (submission.requestedPlacement !== "profile_image" && submission.requestedPlacement !== "primary_logo")
      throw new Error("Identity placement is invalid.");
    await selectProfileAssetIdentity(ctx.db, {
      profileId: profile._id,
      assetId: candidate._id,
      placement: submission.requestedPlacement,
      actorUserId: user._id,
      operationId,
      now,
    });
    if (!commandEvidence) await recordLegacyApproval(ctx, args, user._id, submission, operationId, now);
    await ctx.db.patch(submission._id, {
      status: "approved",
      approvedAssetId: candidate._id,
      reviewer: subject,
      reviewedAt: now,
      privateReason,
      publicDisposition,
      decisionProfileUpdatedAt: profile.updatedAt,
      updatedAt: now,
    });
    await ctx.db.insert("profileAuditEvents", {
      profileId: profile._id,
      action: "profile_media_placement_approved",
      actor: subject,
      sourceType: ownsProfile ? "owner" : "moderator",
      createdAt: now,
    });
    return { status: "approved" as const, assetId: candidate._id };
  }
}
