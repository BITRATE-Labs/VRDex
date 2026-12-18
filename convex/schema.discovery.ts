import {
  seedImportBatchReviewStateValidator,
  seedImportCandidatePublicationStateValidator,
  seedImportCandidateReviewStateValidator,
  seedImportClaimStateValidator,
  seedImportFieldConfidenceValidator,
  seedImportFieldReviewStateValidator,
  seedImportFieldVisibilityValidator,
  seedImportProfileTypeValidator,
  seedImportPublicationPolicyValidator,
  seedImportSourceTypeValidator,
} from "./_seedImportValidators";
import {
  authSubject,
  discoverySourceType,
  featuredPlacementSlot,
  featuredPlacementState,
  profileType,
  searchEntityType,
  searchPublicState,
  seedHandoffInvitationState,
  shortLinkTargetType,
  vocabularyScope,
  vocabularySource,
} from "./schema.fields";
import { defineTable } from "convex/server";
import { v } from "convex/values";

export const seedTables = {
  seedImportBatches: defineTable({
    externalBatchId: v.string(),
    sourceName: v.string(),
    sourceType: seedImportSourceTypeValidator,
    sourceContact: v.optional(v.string()),
    receivedAt: v.number(),
    sourceObservedAt: v.optional(v.number()),
    publicationPolicy: v.optional(seedImportPublicationPolicyValidator),
    // Append-only: the durable record of each time publication was authorized.
    // `notes` is a mutable review buffer and cannot hold this, and a batch can be
    // revoked to private_only and later reauthorized with a new reason.
    publicationAuthorizations: v.optional(
      v.array(
        v.object({
          // Both directions are recorded, so the history shows why publication was
          // permitted *and* why it was revoked. `policy` is optional for rows
          // written before revocations were recorded.
          policy: v.optional(seedImportPublicationPolicyValidator),
          reason: v.string(),
          authorizedBy: v.optional(authSubject),
          authorizedAt: v.number(),
        }),
      ),
    ),
    importedBy: v.optional(authSubject),
    reviewState: seedImportBatchReviewStateValidator,
    reviewedBy: v.optional(authSubject),
    reviewedAt: v.optional(v.number()),
    notes: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_externalBatchId", ["externalBatchId"])
    .index("by_reviewState_receivedAt", ["reviewState", "receivedAt"])
    .index("by_sourceType_receivedAt", ["sourceType", "receivedAt"]),
  seedImportCandidateProfiles: defineTable({
    batchId: v.id("seedImportBatches"),
    externalCandidateId: v.string(),
    importFingerprint: v.optional(v.string()),
    profileType: seedImportProfileTypeValidator,
    proposedDisplayName: v.string(),
    proposedSlug: v.optional(v.string()),
    reviewState: seedImportCandidateReviewStateValidator,
    publicationState: seedImportCandidatePublicationStateValidator,
    claimState: seedImportClaimStateValidator,
    matchedProfileId: v.optional(v.id("profiles")),
    reviewer: v.optional(authSubject),
    reviewedAt: v.optional(v.number()),
    reviewNote: v.optional(v.string()),
    publicationQueuedBy: v.optional(authSubject),
    publicationQueuedAt: v.optional(v.number()),
    publishedProfileId: v.optional(v.id("profiles")),
    publishedAt: v.optional(v.number()),
    publishedBy: v.optional(authSubject),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_batchId", ["batchId"])
    .index("by_batchId_reviewState", ["batchId", "reviewState"])
    .index("by_batchId_publicationState", ["batchId", "publicationState"])
    .index("by_batchId_externalCandidateId", ["batchId", "externalCandidateId"])
    .index("by_externalCandidateId", ["externalCandidateId"])
    .index("by_matchedProfileId", ["matchedProfileId"])
    // Answers "which import record produced this live profile?", which is the
    // direction `seedAccess:withheldProfileRecord` needs: it is handed a slug and
    // has to reach the candidate and its batch to apply the same eligibility rule
    // the name lookup applies.
    .index("by_publishedProfileId", ["publishedProfileId"])
    .searchIndex("search_proposedDisplayName", {
      searchField: "proposedDisplayName",
      filterFields: ["profileType", "publicationState"],
    }),
  seedImportCandidateFields: defineTable({
    candidateId: v.id("seedImportCandidateProfiles"),
    fieldKey: v.string(),
    value: v.any(),
    sourceLabel: v.string(),
    sourceUrl: v.optional(v.string()),
    sourceType: seedImportSourceTypeValidator,
    sourceObservedAt: v.optional(v.number()),
    lastCheckedAt: v.optional(v.number()),
    confidence: seedImportFieldConfidenceValidator,
    reviewState: seedImportFieldReviewStateValidator,
    visibility: seedImportFieldVisibilityValidator,
    reviewedBy: v.optional(authSubject),
    reviewedAt: v.optional(v.number()),
    reviewNote: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_candidateId", ["candidateId"])
    .index("by_candidateId_reviewState", ["candidateId", "reviewState"])
    .index("by_candidateId_visibility", ["candidateId", "visibility"])
    .index("by_fieldKey_reviewState", ["fieldKey", "reviewState"]),
  seedHandoffInvitations: defineTable({
    tokenHash: v.string(),
    candidateId: v.id("seedImportCandidateProfiles"),
    profileId: v.optional(v.id("profiles")),
    offeredFieldIds: v.array(v.id("seedImportCandidateFields")),
    state: seedHandoffInvitationState,
    createdBy: authSubject,
    createdAt: v.number(),
    expiresAt: v.number(),
    revokedBy: v.optional(authSubject),
    revokedAt: v.optional(v.number()),
    revokeReason: v.optional(v.string()),
    acceptedByUserId: v.optional(v.id("users")),
    acceptedAt: v.optional(v.number()),
    updatedAt: v.number(),
  })
    .index("by_tokenHash", ["tokenHash"])
    .index("by_candidateId_state", ["candidateId", "state"])
    .index("by_profileId_state", ["profileId", "state"])
    .index("by_acceptedByUserId", ["acceptedByUserId"]),
};

export const discoveryTables = {
  vocabularyTerms: defineTable({
    scope: vocabularyScope,
    key: v.string(),
    label: v.string(),
    aliases: v.array(v.string()),
    source: vocabularySource,
    usageCount: v.number(),
    rank: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_scope_key", ["scope", "key"])
    .index("by_scope_rank", ["scope", "rank"])
    .searchIndex("search_label", {
      searchField: "label",
      filterFields: ["scope"],
    }),
  searchDocuments: defineTable({
    entityType: searchEntityType,
    publicState: searchPublicState,
    profileId: v.optional(v.id("profiles")),
    worldId: v.optional(v.id("worlds")),
    eventId: v.optional(v.id("events")),
    profileType: v.optional(profileType),
    slug: v.string(),
    routePath: v.string(),
    title: v.string(),
    subtitle: v.optional(v.string()),
    summary: v.optional(v.string()),
    imageUrl: v.optional(v.string()),
    searchText: v.string(),
    searchNames: v.optional(v.array(v.string())),
    nameSearchText: v.optional(v.string()),
    exactTokens: v.array(v.string()),
    vocabularyKeys: v.array(v.string()),
    trustRank: v.number(),
    freshnessAt: v.optional(v.number()),
    featuredRank: v.number(),
    sourceType: v.optional(discoverySourceType),
    sourceLabel: v.optional(v.string()),
    startsAt: v.optional(v.number()),
    sortAt: v.optional(v.number()),
    eventDate: v.optional(v.string()),
    scheduleKind: v.optional(v.union(v.literal("timed"), v.literal("date_only"))),
    updatedAt: v.number(),
  })
    .index("by_entityType_slug", ["entityType", "slug"])
    .index("by_profileId", ["profileId"])
    .index("by_worldId", ["worldId"])
    .index("by_eventId", ["eventId"])
    .index("by_publicState_entityType_featuredRank", ["publicState", "entityType", "featuredRank"])
    .index("by_publicState_startsAt", ["publicState", "startsAt"])
    .index("by_publicState_entityType_sortAt", ["publicState", "entityType", "sortAt"])
    .index("by_publicState_entityType_scheduleKind_sortAt", ["publicState", "entityType", "scheduleKind", "sortAt"])
    .searchIndex("search_text", {
      searchField: "searchText",
      filterFields: ["publicState", "entityType", "profileType"],
    })
    .searchIndex("search_names", {
      searchField: "nameSearchText",
      filterFields: ["publicState", "entityType", "profileType"],
    }),
  searchEmbeddings: defineTable({
    searchDocumentId: v.id("searchDocuments"),
    entityType: searchEntityType,
    publicState: searchPublicState,
    embedding: v.array(v.float64()),
    model: v.string(),
    dimensions: v.number(),
    updatedAt: v.number(),
  })
    .index("by_searchDocumentId", ["searchDocumentId"])
    .vectorIndex("by_embedding", {
      vectorField: "embedding",
      dimensions: 1536,
      filterFields: ["publicState", "entityType"],
    }),
  featuredPlacements: defineTable({
    slot: featuredPlacementSlot,
    state: featuredPlacementState,
    targetEntityType: searchEntityType,
    targetProfileId: v.optional(v.id("profiles")),
    targetWorldId: v.optional(v.id("worlds")),
    targetEventId: v.optional(v.id("events")),
    label: v.string(),
    reason: v.string(),
    weight: v.number(),
    startsAt: v.optional(v.number()),
    endsAt: v.optional(v.number()),
    sourceType: discoverySourceType,
    sourceLabel: v.string(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_slot_state_weight", ["slot", "state", "weight"])
    .index("by_state_startsAt", ["state", "startsAt"]),
  shortLinks: defineTable({
    code: v.string(),
    targetType: shortLinkTargetType,
    targetProfileId: v.optional(v.id("profiles")),
    targetWorldId: v.optional(v.id("worlds")),
    targetEventId: v.optional(v.id("events")),
    createdAt: v.number(),
  })
    .index("by_code", ["code"])
    .index("by_targetProfileId", ["targetProfileId"])
    .index("by_targetWorldId", ["targetWorldId"])
    .index("by_targetEventId", ["targetEventId"]),
};
