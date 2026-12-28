import { profileAssetPlacement, profileMediaSubmissionStatus } from "./schema.fields";
import { submissionSourceFields } from "./profileAssets.fields";
import { reviewQueueStatus } from "./profileMediaSubmissions.policy";
import { paginationOptsValidator } from "convex/server";
import { v } from "convex/values";

export const submissionId = v.id("profileMediaSubmissions");

const reviewProjectionFields = {
  requestKind: v.optional(v.union(v.literal("kit_asset"), v.literal("identity_placement"))),
  candidateAssetId: v.optional(v.id("profileAssets")),
  publicationMethod: v.optional(v.union(v.literal("trusted_publisher"), v.literal("independent_review"))),
  submissionId: v.id("profileMediaSubmissions"),
  profileId: v.id("profiles"),
  profileSlug: v.string(),
  profileDisplayName: v.string(),
  profileIsPublic: v.boolean(),
  profileType: v.union(v.literal("person"), v.literal("community")),
  requestedPlacement: profileAssetPlacement,
  status: profileMediaSubmissionStatus,
  ...submissionSourceFields,
  publicDisposition: v.optional(v.string()),
  approvedAssetId: v.optional(v.id("profileAssets")),
  expiresAt: v.number(),
  targetProfileUpdatedAt: v.number(),
  currentProfileUpdatedAt: v.number(),
  createdAt: v.number(),
  updatedAt: v.number(),
  priorProposalCount: v.number(),
  priorProposalCountTruncated: v.boolean(),
  canViewCandidate: v.boolean(),
  canSuppress: v.boolean(),
  submitterDisplayName: v.optional(v.string()),
  submitterEmail: v.optional(v.string()),
  submitterTokenIdentifier: v.optional(v.string()),
  reviewerTokenIdentifier: v.optional(v.string()),
  privateReason: v.optional(v.string()),
};

export const reviewPageValidator = v.object({
  page: v.array(v.object(reviewProjectionFields)),
  isDone: v.boolean(),
  continueCursor: v.string(),
  splitCursor: v.optional(v.union(v.string(), v.null())),
  pageStatus: v.optional(v.union(v.literal("SplitRecommended"), v.literal("SplitRequired"), v.null())),
});

export const reviewDetailValidator = v.union(
  v.null(),
  v.object({
    ...reviewProjectionFields,
    reviewVersion: v.string(),
    currentImage: v.optional(
      v.union(
        v.null(),
        v.object({
          kind: v.literal("managed"),
          assetId: v.id("profileAssets"),
          contentSha256: v.union(v.string(), v.null()),
        }),
        v.object({
          kind: v.union(v.literal("legacy"), v.literal("automatic")),
          url: v.string(),
        }),
      ),
    ),
    currentPlacement: v.union(
      v.null(),
      v.object({
        assetId: v.id("profileAssets"),
        placementId: v.id("profileAssetPlacements"),
        credit: v.union(v.null(), v.string()),
        sourceUrl: v.union(v.null(), v.string()),
      }),
    ),
    currentAvatarImageUrl: v.union(v.null(), v.string()),
    currentAutomaticImageUrl: v.union(v.null(), v.string()),
    candidate: v.object({
      rendition: v.union(
        v.null(),
        v.object({
          submissionId: v.id("profileMediaSubmissions"),
          kind: v.literal("stored_candidate"),
        }),
      ),
      sourceUrl: v.optional(v.string()),
      sourceKind: v.optional(v.union(v.literal("url"), v.literal("local"))),
      sourceDescription: v.optional(v.string()),
      credit: v.string(),
      contentSha256: v.union(v.null(), v.string()),
    }),
  }),
);

export const reviewPageArgs = {
  batchId: v.optional(v.id("contributionBatches")),
  profileId: v.optional(v.id("profiles")),
  status: v.optional(reviewQueueStatus),
  paginationOpts: paginationOptsValidator,
};

export const receiptValidator = v.object({
  operationId: v.string(),
  operationState: v.union(v.literal("committed"), v.literal("refused"), v.literal("in_progress")),
  resourceId: v.optional(v.string()),
  code: v.optional(v.string()),
});

export const rebaseArgs = {
  submissionId,
  expectedReviewVersion: v.string(),
  idempotencyKey: v.string(),
};

export const candidateStorageValidator = v.union(
  v.null(),
  v.object({
    storageKey: v.string(),
    mimeType: v.string(),
    originalFileName: v.optional(v.string()),
    profileDisplayName: v.string(),
  }),
);
