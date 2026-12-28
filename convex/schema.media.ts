import {
  mediaFormatFields,
  mediaVariantFields,
  mediaContentFields,
  mediaDescriptionFields,
  submissionSourceFields,
} from "./profileAssets.fields";
import {
  authSubject,
  profileAssetDisplayPreference,
  profileAssetPlacement,
  profileAssetSource,
  profileAssetState,
  profileAssetUploadIntentPurpose,
  profileAssetUploadIntentState,
  profileAssetVisibility,
  profileAvatarAppearance,
  profileMediaSubmissionStatus,
  profilePublicSection,
} from "./schema.fields";
import { defineTable } from "convex/server";
import { v } from "convex/values";

export const mediaTables = {
  profileAssetUploadIntents: defineTable({
    issuer: v.optional(v.union(v.literal("legacy"), v.literal("mcp_local"))),
    uploadToken: v.string(),
    requestedBy: authSubject,
    targetProfileId: v.optional(v.id("profiles")),
    replacesAssetId: v.optional(v.id("profileAssets")),
    originalFileName: v.optional(v.string()),
    sourceUrl: v.optional(v.string()),
    ...mediaFormatFields,
    storageKey: v.string(),
    quarantineStorageKey: v.optional(v.string()),
    sourceStorageKey: v.optional(v.string()),
    downloadStorageKey: v.optional(v.string()),
    ...mediaVariantFields,
    ...mediaDescriptionFields,
    ...mediaContentFields,
    placements: v.optional(v.array(profileAssetPlacement)),
    position: v.optional(v.number()),
    source: v.optional(profileAssetSource),
    // Upload intents created before community proposals existed have no purpose.
    // New constructors still require and write one explicitly.
    purpose: v.optional(profileAssetUploadIntentPurpose),
    targetSubmissionId: v.optional(v.id("profileMediaSubmissions")),
    mcpOwnerUserId: v.optional(v.id("users")),
    mcpActorUserId: v.optional(v.id("users")),
    mcpOauthClientId: v.optional(v.string()),
    mcpOauthTokenId: v.optional(v.string()),
    mcpRequestId: v.optional(v.string()),
    mcpIdempotencyKeyHash: v.optional(v.string()),
    mcpRequestFingerprint: v.optional(v.string()),
    mcpExpectedMediaVersion: v.optional(v.string()),
    mcpAssetIds: v.optional(v.array(v.id("profileAssets"))),
    mcpFailureCode: v.optional(v.string()),
    state: profileAssetUploadIntentState,
    processingToken: v.optional(v.string()),
    processingStartedAt: v.optional(v.number()),
    processingAttempts: v.optional(v.number()),
    createdAt: v.number(),
    expiresAt: v.number(),
    uploadedAt: v.optional(v.number()),
    consumedAt: v.optional(v.number()),
    updatedAt: v.number(),
  })
    .index("by_uploadToken", ["uploadToken"])
    .index("by_state_expiresAt", ["state", "expiresAt"])
    .index("by_targetProfileId_state_expiresAt", ["targetProfileId", "state", "expiresAt"])
    .index("by_targetSubmissionId", ["targetSubmissionId"])
    .index("by_mcp_owner_client_key", ["mcpOwnerUserId", "mcpOauthClientId", "mcpIdempotencyKeyHash"])
    .index("by_mcp_actor_client_key", ["mcpActorUserId", "mcpOauthClientId", "mcpIdempotencyKeyHash"])
    .index("by_requestedBy", ["requestedBy.tokenIdentifier"]),
  contributionCapacity: defineTable({
    scope: v.string(),
    bytes: v.number(),
    processing: v.number(),
    submissionTimes: v.optional(v.array(v.number())),
    byteLimit: v.optional(v.number()),
    processingLimit: v.optional(v.number()),
  }).index("by_scope", ["scope"]),
  contributionUploadReservations: defineTable({
    intentId: v.id("profileAssetUploadIntents"),
    actorUserId: v.id("users"),
    batchRevisionId: v.optional(v.id("contributionItemRevisions")),
    allowanceId: v.optional(v.id("contributionCapacityRequests")),
    profileId: v.id("profiles"),
    oauthClientId: v.string(),
    idempotencyKey: v.string(),
    fingerprint: v.string(),
    mode: v.union(v.literal("owner"), v.literal("contributor")),
    expectedUpdatedAt: v.number(),
    declaredBytes: v.number(),
    declaredType: v.string(),
    sha256: v.string(),
    capacityRevokedAt: v.optional(v.number()),
    publishedBytes: v.optional(v.number()),
    ledgerVersion: v.optional(v.number()),
    chargedBytes: v.number(),
    quarantineBytes: v.number(),
    processing: v.boolean(),
    state: v.union(v.literal("pending"), v.literal("processing"), v.literal("committed"), v.literal("failed")),
    receipt: v.optional(
      v.object({
        operationId: v.string(),
        operationState: v.union(v.literal("committed"), v.literal("refused"), v.literal("in_progress")),
        resourceId: v.optional(v.string()),
        code: v.optional(v.string()),
      }),
    ),
    processingToken: v.optional(v.string()),
    completionKey: v.optional(v.string()),
    signingToken: v.optional(v.string()),
    cleanupAfter: v.number(),
    cleanupToken: v.optional(v.string()),
    cleanupLeaseUntil: v.optional(v.number()),
    expiresAt: v.number(),
    createdAt: v.number(),
  })
    .index("by_intentId", ["intentId"])
    .index("by_actor_client_key", ["actorUserId", "oauthClientId", "idempotencyKey"])
    .index("by_actor_createdAt", ["actorUserId", "createdAt"])
    .index("by_cleanupAfter", ["cleanupAfter"]),
  mediaReviewRebases: defineTable({
    submissionId: v.id("profileMediaSubmissions"),
    actorUserId: v.id("users"),
    priorTargetUpdatedAt: v.number(),
    currentTargetUpdatedAt: v.number(),
    priorPlacementAssetId: v.optional(v.id("profileAssets")),
    currentPlacementAssetId: v.optional(v.id("profileAssets")),
    priorTargetSnapshot: v.string(),
    currentTargetSnapshot: v.string(),
    currentPlacementSnapshot: v.string(),
    priorReviewVersion: v.string(),
    reviewRevision: v.number(),
    createdAt: v.number(),
  }).index("by_submissionId", ["submissionId"]),
  mediaReviewReceipts: defineTable({
    actorUserId: v.id("users"),
    idempotencyKey: v.string(),
    inputHash: v.string(),
    submissionId: v.id("profileMediaSubmissions"),
    receipt: v.object({
      operationId: v.string(),
      operationState: v.union(v.literal("committed"), v.literal("refused"), v.literal("in_progress")),
      resourceId: v.optional(v.string()),
      code: v.optional(v.string()),
    }),
    createdAt: v.number(),
  })
    .index("by_actorUserId_idempotencyKey", ["actorUserId", "idempotencyKey"])
    .index("by_submissionId", ["submissionId"])
    .index("by_submissionId_operationId", ["submissionId", "receipt.operationId"]),
  mediaPublicationEvidence: defineTable({
    submissionId: v.id("profileMediaSubmissions"),
    actorUserId: v.id("users"),
    candidateVersion: v.string(),
    identityConfirmed: v.boolean(),
    attributionConfirmed: v.boolean(),
    publicationPermitted: v.boolean(),
    noKnownRestrictions: v.boolean(),
    createdAt: v.number(),
  }).index("by_submissionId", ["submissionId"]),
  mediaPublicationRestrictions: defineTable({
    profileId: v.id("profiles"),
    contentSha256: v.optional(v.string()),
    submissionId: v.id("profileMediaSubmissions"),
    actorUserId: v.id("users"),
    kind: v.union(v.literal("rejection"), v.literal("suppression"), v.literal("dispute"), v.literal("identity")),
    correctionOfOperationId: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index("by_profileId_kind", ["profileId", "kind"])
    .index("by_contentSha256", ["contentSha256"])
    .index("by_contentSha256_kind", ["contentSha256", "kind"]),
  profileMediaSubmissions: defineTable({
    requestKind: v.optional(v.union(v.literal("kit_asset"), v.literal("identity_placement"))),
    candidateAssetId: v.optional(v.id("profileAssets")),
    publicationEvidenceId: v.optional(v.id("mediaPublicationEvidence")),
    publicationMethod: v.optional(v.union(v.literal("trusted_publisher"), v.literal("independent_review"))),
    publicationActorUserId: v.optional(v.id("users")),
    publicationEvidenceRevision: v.optional(v.string()),
    publicationOperationId: v.optional(v.string()),
    priorRestrictionId: v.optional(v.id("mediaPublicationRestrictions")),
    reviewRevision: v.optional(v.number()),
    profileId: v.id("profiles"),
    targetProfileSlug: v.string(),
    targetProfileDisplayName: v.string(),
    submitterUserId: v.id("users"),
    submitter: authSubject,
    uploadIntentId: v.optional(v.id("profileAssetUploadIntents")),
    requestedPlacement: profileAssetPlacement,
    originalFileName: v.optional(v.string()),
    ...submissionSourceFields,
    status: profileMediaSubmissionStatus,
    targetProfileUpdatedAt: v.number(),
    targetPlacementAssetId: v.optional(v.id("profileAssets")),
    targetPlacementVersion: v.optional(v.string()),
    decisionProfileUpdatedAt: v.optional(v.number()),
    reviewer: v.optional(authSubject),
    reviewedAt: v.optional(v.number()),
    publicDisposition: v.optional(v.string()),
    privateReason: v.optional(v.string()),
    approvedAssetId: v.optional(v.id("profileAssets")),
    contentSha256: v.optional(v.string()),
    expiresAt: v.number(),
    blobDeleteAfter: v.optional(v.number()),
    blobDeletedAt: v.optional(v.number()),
    blobCleanupToken: v.optional(v.string()),
    blobCleanupReservedAt: v.optional(v.number()),
    legalHoldAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_profileId_status_createdAt", ["profileId", "status", "createdAt"])
    .index("by_profileId_status_expiresAt", ["profileId", "status", "expiresAt"])
    .index("by_profileId_createdAt", ["profileId", "createdAt"])
    .index("by_submitterUserId_status_createdAt", ["submitterUserId", "status", "createdAt"])
    .index("by_submitterUserId_status_expiresAt", ["submitterUserId", "status", "expiresAt"])
    .index("by_submitterUserId_createdAt", ["submitterUserId", "createdAt"])
    .index("by_status_createdAt", ["status", "createdAt"])
    .index("by_status_expiresAt", ["status", "expiresAt"])
    .index("by_blobDeleteAfter", ["blobDeleteAfter"])
    .index("by_cleanupEligibility_blobDeleteAfter", ["blobDeletedAt", "legalHoldAt", "blobDeleteAfter"])
    .index("by_profileId_contentSha256_status", ["profileId", "contentSha256", "status"])
    .index("by_profileId_contentSha256_createdAt", ["profileId", "contentSha256", "createdAt"])
    .index("by_contentSha256", ["contentSha256"])
    .index("by_contentSha256_status", ["contentSha256", "status"])
    .index("by_approvedAssetId", ["approvedAssetId"])
    .index("by_candidateAssetId_status_expiresAt", ["candidateAssetId", "status", "expiresAt"])
    .index("by_publicationMethod_actor", ["publicationMethod", "publicationActorUserId"]),
  profileAssets: defineTable({
    sourceSubmissionId: v.optional(v.id("profileMediaSubmissions")),
    sourceDescription: v.optional(v.string()),
    profileId: v.id("profiles"),
    storageKey: v.string(),
    sourceStorageKey: v.optional(v.string()),
    downloadStorageKey: v.optional(v.string()),
    originalFileName: v.optional(v.string()),
    sourceUrl: v.optional(v.string()),
    ...mediaFormatFields,
    ...mediaVariantFields,
    ...mediaDescriptionFields,
    ...mediaContentFields,
    visibility: profileAssetVisibility,
    source: profileAssetSource,
    uploadedBy: authSubject,
    uploadedAt: v.number(),
    state: profileAssetState,
    deletedAt: v.optional(v.number()),
    retiredAt: v.optional(v.number()),
    moderatorSuppressedAt: v.optional(v.number()),
    updatedAt: v.number(),
  })
    .index("by_profileId", ["profileId"])
    .index("by_contentSha256_suppressed", ["contentSha256", "moderatorSuppressedAt"])
    .index("by_profileId_contentSha256_state", ["profileId", "contentSha256", "state"])
    .index("by_profileId_state_visibility", ["profileId", "state", "visibility"]),
  profileAssetPlacements: defineTable({
    selectionActorUserId: v.optional(v.id("users")),
    selectionOperationId: v.optional(v.string()),
    profileId: v.id("profiles"),
    assetId: v.id("profileAssets"),
    placement: profileAssetPlacement,
    position: v.number(),
    state: profileAssetState,
    updatedAt: v.number(),
  })
    .index("by_assetId_state", ["assetId", "state"])
    .index("by_profileId_placement_state_position", ["profileId", "placement", "state", "position"])
    .index("by_profileId_state", ["profileId", "state"])
    .index("by_assetId_state_placement", ["assetId", "state", "placement"])
    .index("by_assetId", ["assetId"]),
  profileAssetDisplayPreferences: defineTable({
    profileId: v.id("profiles"),
    compactDisplay: profileAssetDisplayPreference,
    avatarAppearance: v.optional(profileAvatarAppearance),
    sectionOrder: v.optional(v.array(profilePublicSection)),
    showMemberCount: v.optional(v.boolean()),
    showMemberHistory: v.optional(v.boolean()),
    updatedAt: v.number(),
  }).index("by_profileId", ["profileId"]),
  profileAssetAccessibilityGenerationEvents: defineTable({
    requestId: v.string(),
    userId: v.id("users"),
    profileId: v.id("profiles"),
    provider: v.string(),
    model: v.string(),
    result: v.union(v.literal("started"), v.literal("succeeded"), v.literal("failed")),
    imageBytes: v.number(),
    descriptionLength: v.optional(v.number()),
    latencyMs: v.optional(v.number()),
    errorCode: v.optional(v.string()),
    createdAt: v.number(),
    completedAt: v.optional(v.number()),
  })
    .index("by_requestId", ["requestId"])
    .index("by_userId_createdAt", ["userId", "createdAt"])
    .index("by_profileId_createdAt", ["profileId", "createdAt"]),
};
