import { mcpRevisionArgs, authorizedRevision } from "./profileMediaSubmissions.authority";
import { getAccountFeatureAccess } from "./_accountFeatures";
import { internalMutation, internalQuery, mutation, query } from "./_generated/server";
import {
  assertReviewActorVerified,
  browserReviewActor,
  reviewActorAttestationArgs,
  trustedReviewActor,
} from "./_mediaReview";
import { readScopedPagination, writeScopedPagination } from "./_reviewCursor";
import { legacyDeclarationCommand, publicationCommand, recordPublicationRestriction } from "./_trustedPublication";
import { authorizedCandidateStorage, authorizedReviewDetail } from "./profileMediaSubmissions.storage";
import {
  candidateStorageValidator,
  rebaseArgs,
  receiptValidator,
  reviewDetailValidator,
  submissionId,
} from "./profileMediaSubmissions.validators";
import { paginationOptsValidator } from "convex/server";
import { v } from "convex/values";

export const publisherDetail = query({
  args: { submissionId },
  returns: reviewDetailValidator,
  handler: async (ctx, args) => authorizedReviewDetail(ctx, args.submissionId, undefined, true),
});

export const publisherDetailForMcpActor = internalQuery({
  args: {
    ...reviewActorAttestationArgs,
    submissionId,
    actorUserId: v.id("users"),
  },
  returns: reviewDetailValidator,
  handler: async (ctx, args) =>
    authorizedReviewDetail(
      ctx,
      args.submissionId,
      await trustedReviewActor(ctx, args.actorUserId, args, "assets:publish", false),
      true,
    ),
});

export const publisherCandidateForMcpActor = internalQuery({
  args: {
    ...reviewActorAttestationArgs,
    submissionId,
    actorUserId: v.id("users"),
  },
  returns: candidateStorageValidator,
  handler: async (ctx, args) =>
    authorizedCandidateStorage(
      ctx,
      args.submissionId,
      await trustedReviewActor(ctx, args.actorUserId, args, "assets:publish", false),
      true,
    ),
});

export const publisherCandidateForStorage = query({
  args: { submissionId },
  returns: candidateStorageValidator,
  handler: async (ctx, args) => authorizedCandidateStorage(ctx, args.submissionId, undefined, true),
});

export const publish = mutation({
  args: rebaseArgs,
  returns: receiptValidator,
  handler: async (ctx, args) => publicationCommand(ctx, args, await browserReviewActor(ctx)),
});

export const publishForMcpActor = internalMutation({
  args: mcpRevisionArgs,
  returns: receiptValidator,
  handler: async (ctx, input) => {
    const { args, actor } = await authorizedRevision(ctx, input, "assets:publish");
    return publicationCommand(ctx, args, actor);
  },
});

const evidenceArgs = {
  ...rebaseArgs,
  identityConfirmed: v.boolean(),
  attributionConfirmed: v.boolean(),
  publicationPermitted: v.boolean(),
  noKnownRestrictions: v.boolean(),
};

export const declarePublicationEvidence = mutation({
  args: evidenceArgs,
  returns: receiptValidator,
  handler: async (ctx, args) => legacyDeclarationCommand(ctx, args, await browserReviewActor(ctx)),
});

export const declarePublicationEvidenceForMcpActor = internalMutation({
  args: {
    ...evidenceArgs,
    ...reviewActorAttestationArgs,
    actorUserId: v.id("users"),
  },
  returns: receiptValidator,
  handler: async (
    ctx,
    { actorUserId, emailVerified, emailVerificationAttestedAt, oauthTokenId, oauthClientId, oauthResource, ...args },
  ) =>
    legacyDeclarationCommand(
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
        "assets:publish",
      ),
    ),
});

export const recordPublicationDispute = mutation({
  args: {
    submissionId,
    kind: v.union(v.literal("dispute"), v.literal("identity")),
  },
  returns: v.id("mediaPublicationRestrictions"),
  handler: async (ctx, args) => {
    const actor = await browserReviewActor(ctx);
    assertReviewActorVerified(actor);
    if (!(await getAccountFeatureAccess(ctx.db, actor.user._id)).superAdmin)
      throw new Error("Super admin access is required.");
    const submission = await ctx.db.get(args.submissionId);
    if (!submission) throw new Error("Media contribution unavailable.");
    return recordPublicationRestriction(ctx, submission, actor.user._id, args.kind);
  },
});

const publicationSampleValidator = v.object({
  submissionId,
  profileId: v.id("profiles"),
  operationId: v.optional(v.string()),
  evidenceRevision: v.optional(v.string()),
  assetId: v.optional(v.id("profileAssets")),
  updatedAt: v.number(),
});

export const publisherPublications = query({
  args: {
    publisherUserId: v.id("users"),
    paginationOpts: paginationOptsValidator,
  },
  returns: v.object({
    page: v.array(publicationSampleValidator),
    isDone: v.boolean(),
    continueCursor: v.string(),
    splitCursor: v.optional(v.union(v.string(), v.null())),
    pageStatus: v.optional(v.union(v.literal("SplitRecommended"), v.literal("SplitRequired"), v.null())),
  }),
  handler: async (ctx, args) => {
    const actor = await browserReviewActor(ctx);
    assertReviewActorVerified(actor);
    if (!(await getAccountFeatureAccess(ctx.db, actor.user._id)).superAdmin)
      throw new Error("Super admin access is required.");
    if (
      !Number.isInteger(args.paginationOpts.numItems) ||
      args.paginationOpts.numItems < 1 ||
      args.paginationOpts.numItems > 40
    )
      throw new Error("Invalid page size.");
    const scope = JSON.stringify(["publisher_publications", actor.user._id, args.publisherUserId]);
    const result = await ctx.db
      .query("profileMediaSubmissions")
      .withIndex("by_publicationMethod_actor", (q) =>
        q.eq("publicationMethod", "trusted_publisher").eq("publicationActorUserId", args.publisherUserId),
      )
      .order("desc")
      .paginate(readScopedPagination(args.paginationOpts, scope));
    return writeScopedPagination(
      {
        ...result,
        page: result.page.map((row) => ({
          submissionId: row._id,
          profileId: row.profileId,
          operationId: row.publicationOperationId,
          evidenceRevision: row.publicationEvidenceRevision,
          assetId: row.approvedAssetId,
          updatedAt: row.updatedAt,
        })),
      },
      scope,
    );
  },
});
