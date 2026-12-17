import { deploymentCategory } from "./_analyticsPreference";
import {
  billingCustomerCreatedFromValidator,
  billingCustomerStateValidator,
  billingEntitlementSourceValidator,
  billingEntitlementStatusValidator,
  billingOwnerKindValidator,
  billingSubscriptionStatusValidator,
  stripeEnvironmentValidator,
} from "./_billing";
import {
  profileClaimLifecycleActorValidator,
  profileClaimLifecycleEventValidator,
  proofCheckOutcomeValidator,
  proofResolutionReasonValidator,
} from "./_claimObservability";
import {
  accountFeature,
  accountFeatureGrantState,
  authSubject,
  profileClaimMethod,
  profileClaimRequestState,
  profileType,
  profileVerificationAttemptState,
  profileVerificationEvidenceSource,
  profileVerificationTargetType,
  temporalParseJobStatus,
  temporalParseOutcome,
} from "./schema.fields";
import { defineTable } from "convex/server";
import { v } from "convex/values";

export const subscriptionTables = {
  temporalPrewarmLeases: defineTable({
    key: v.string(),
    ownerUserId: v.id("users"),
    requestedAt: v.number(),
    expiresAt: v.number(),
  })
    .index("by_key", ["key"])
    .index("by_ownerUserId", ["ownerUserId"]),
  temporalParsingPreferences: defineTable({
    userId: v.id("users"),
    retainInputs: v.boolean(),
    updatedAt: v.number(),
  }).index("by_userId", ["userId"]),
  temporalParseJobs: defineTable({
    ownerUserId: v.id("users"),
    credentialId: v.optional(v.string()),
    continuationTokenHash: v.string(),
    idempotencyKeyHash: v.optional(v.string()),
    idempotencyFingerprint: v.optional(v.string()),
    continuationNonce: v.optional(v.string()),
    inputText: v.optional(v.string()),
    inputHash: v.optional(v.string()),
    inputLength: v.number(),
    status: temporalParseJobStatus,
    timeZone: v.string(),
    locale: v.optional(v.string()),
    country: v.optional(v.string()),
    subdivision: v.optional(v.string()),
    referenceInstant: v.string(),
    retainInput: v.boolean(),
    outcome: v.optional(temporalParseOutcome),
    result: v.optional(v.any()),
    errorCode: v.optional(v.string()),
    errorDetail: v.optional(v.string()),
    modelRevision: v.optional(v.string()),
    inferenceLatencyMs: v.optional(v.number()),
    totalLatencyMs: v.optional(v.number()),
    estimatedCostMicros: v.optional(v.number()),
    createdAt: v.number(),
    startedAt: v.optional(v.number()),
    completedAt: v.optional(v.number()),
    expiresAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_continuationTokenHash", ["continuationTokenHash"])
    .index("by_ownerUserId_idempotencyKeyHash", ["ownerUserId", "idempotencyKeyHash"])
    .index("by_ownerUserId_status_createdAt", ["ownerUserId", "status", "createdAt"])
    .index("by_ownerUserId_createdAt", ["ownerUserId", "createdAt"])
    .index("by_status_createdAt", ["status", "createdAt"]),
  accountFeatureGrants: defineTable({
    userId: v.id("users"),
    feature: accountFeature,
    state: accountFeatureGrantState,
    grantedBy: authSubject,
    grantedAt: v.number(),
    expiresAt: v.optional(v.number()),
    reason: v.optional(v.string()),
    revokedBy: v.optional(authSubject),
    revokedAt: v.optional(v.number()),
    revokeReason: v.optional(v.string()),
    updatedAt: v.number(),
  })
    .index("by_userId_feature_state", ["userId", "feature", "state"])
    .index("by_feature_state_expiresAt", ["feature", "state", "expiresAt"]),
  billingCustomerMappings: defineTable({
    ownerKind: billingOwnerKindValidator,
    userId: v.optional(v.id("users")),
    profileId: v.optional(v.id("profiles")),
    profileType: v.optional(profileType),
    stripeCustomerId: v.string(),
    stripeEnvironment: stripeEnvironmentValidator,
    email: v.optional(v.string()),
    state: billingCustomerStateValidator,
    createdFrom: billingCustomerCreatedFromValidator,
    createdAt: v.number(),
    updatedAt: v.number(),
    archivedAt: v.optional(v.number()),
    lastStripeEventId: v.optional(v.string()),
    lastStripeEventCreatedAt: v.optional(v.number()),
  })
    .index("by_stripeCustomerId_environment", ["stripeCustomerId", "stripeEnvironment"])
    .index("by_userId_state", ["userId", "state"])
    .index("by_profileId_state", ["profileId", "state"])
    .index("by_ownerKind_state_updatedAt", ["ownerKind", "state", "updatedAt"]),
  billingSubscriptionSnapshots: defineTable({
    billingCustomerMappingId: v.id("billingCustomerMappings"),
    ownerKind: billingOwnerKindValidator,
    userId: v.optional(v.id("users")),
    profileId: v.optional(v.id("profiles")),
    profileType: v.optional(profileType),
    stripeCustomerId: v.string(),
    stripeSubscriptionId: v.string(),
    stripeEnvironment: stripeEnvironmentValidator,
    status: billingSubscriptionStatusValidator,
    rawStripeStatus: v.optional(v.string()),
    stripePriceId: v.optional(v.string()),
    stripeProductId: v.optional(v.string()),
    stripeLookupKey: v.optional(v.string()),
    quantity: v.optional(v.number()),
    cancelAtPeriodEnd: v.boolean(),
    currentPeriodStart: v.optional(v.number()),
    currentPeriodEnd: v.optional(v.number()),
    trialEnd: v.optional(v.number()),
    cancelAt: v.optional(v.number()),
    canceledAt: v.optional(v.number()),
    latestInvoiceId: v.optional(v.string()),
    lastStripeEventId: v.optional(v.string()),
    lastStripeEventCreatedAt: v.optional(v.number()),
    snapshotAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_stripeSubscriptionId_environment", ["stripeSubscriptionId", "stripeEnvironment"])
    .index("by_billingCustomerMappingId_status", ["billingCustomerMappingId", "status"])
    .index("by_userId_status", ["userId", "status"])
    .index("by_profileId_status", ["profileId", "status"])
    .index("by_status_currentPeriodEnd", ["status", "currentPeriodEnd"]),
  billingEntitlementSnapshots: defineTable({
    ownerKind: billingOwnerKindValidator,
    userId: v.optional(v.id("users")),
    profileId: v.optional(v.id("profiles")),
    profileType: v.optional(profileType),
    source: billingEntitlementSourceValidator,
    entitlementKey: v.string(),
    status: billingEntitlementStatusValidator,
    sourceSubscriptionSnapshotId: v.optional(v.id("billingSubscriptionSnapshots")),
    stripeSubscriptionId: v.optional(v.string()),
    stripePriceId: v.optional(v.string()),
    stripeEnvironment: v.optional(stripeEnvironmentValidator),
    quantity: v.optional(v.number()),
    limit: v.optional(v.number()),
    expiresAt: v.optional(v.number()),
    statusReason: v.optional(v.string()),
    lastStripeEventId: v.optional(v.string()),
    snapshotAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_userId_entitlementKey_status", ["userId", "entitlementKey", "status"])
    .index("by_profileId_entitlementKey_status", ["profileId", "entitlementKey", "status"])
    .index("by_entitlementKey_status", ["entitlementKey", "status"])
    .index("by_sourceSubscriptionSnapshotId", ["sourceSubscriptionSnapshotId"])
    .index("by_status_expiresAt", ["status", "expiresAt"]),
};

export const claimTables = {
  profileClaimRequests: defineTable({
    profileId: v.optional(v.id("profiles")),
    profileSlug: v.optional(v.string()),
    profileType,
    requestedDisplayName: v.optional(v.string()),
    userId: v.id("users"),
    method: profileClaimMethod,
    state: profileClaimRequestState,
    discordGuildId: v.optional(v.string()),
    discordGuildName: v.optional(v.string()),
    vrchatTargetId: v.optional(v.string()),
    evidenceSource: v.optional(profileVerificationEvidenceSource),
    evidenceSummary: v.optional(v.string()),
    rejectionReason: v.optional(v.string()),
    // Opaque per-journey correlation only. It is random and carries no user,
    // profile, provider, or target identity.
    analyticsJourneyId: v.optional(v.string()),
    analyticsEntrySource: v.optional(v.union(v.literal("account"), v.literal("profile"), v.literal("search"))),
    createdAt: v.number(),
    updatedAt: v.number(),
    verifiedAt: v.optional(v.number()),
    reviewedAt: v.optional(v.number()),
  })
    .index("by_profileId_state", ["profileId", "state"])
    .index("by_profileId_userId_state_updatedAt", ["profileId", "userId", "state", "updatedAt"])
    .index("by_userId_state", ["userId", "state"])
    .index("by_method_state", ["method", "state"]),
  profileVerificationAttempts: defineTable({
    profileId: v.id("profiles"),
    userId: v.id("users"),
    method: profileClaimMethod,
    targetType: profileVerificationTargetType,
    targetExternalId: v.string(),
    proofCode: v.string(),
    state: profileVerificationAttemptState,
    evidenceSource: v.optional(profileVerificationEvidenceSource),
    evidenceSummary: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
    expiresAt: v.number(),
    verifiedAt: v.optional(v.number()),
    // True when verification only recorded a control proof and link for a
    // profile the claimant already owned verified — no ownership changed and no
    // claim request was written. Persisted because the UI cannot reconstruct it
    // from claim state afterwards, and reporting such a proof as a completed
    // claim inflates the funnel with connection additions.
    connectionOnly: v.optional(v.boolean()),
    // Paces the collector so a pending attempt is not re-read from the
    // provider on every worker pass.
    lastCheckedAt: v.optional(v.number()),
    // The collector that was served this attempt. `recordProofCheckResult`
    // accepts a verdict only from this collector, so one leaked worker key
    // cannot attest arbitrary attempts it was never given.
    lastCheckedByCollectorAccountId: v.optional(v.id("collectorAccounts")),
    // `lastCheckedAt` is the legacy dispatch/cooldown stamp. These fields keep
    // dispatch separate from a provider request that actually completed or
    // failed with a bounded outcome.
    firstDispatchedAt: v.optional(v.number()),
    lastDispatchedAt: v.optional(v.number()),
    dispatchCount: v.optional(v.number()),
    lastDispatchedByWorkerId: v.optional(v.string()),
    firstCheckAt: v.optional(v.number()),
    lastCheckAt: v.optional(v.number()),
    checkCount: v.optional(v.number()),
    lastCheckOutcome: v.optional(proofCheckOutcomeValidator),
    resolvedAt: v.optional(v.number()),
    resolutionReason: v.optional(proofResolutionReasonValidator),
    analyticsJourneyId: v.optional(v.string()),
    analyticsEntrySource: v.optional(v.union(v.literal("account"), v.literal("profile"), v.literal("search"))),
  })
    .index("by_profileId_state", ["profileId", "state"])
    .index("by_profileId_userId_state_updatedAt", ["profileId", "userId", "state", "updatedAt"])
    .index("by_userId_state", ["userId", "state"])
    .index("by_state_expiresAt", ["state", "expiresAt"])
    // targetType precedes lastCheckedAt so collector-eligible attempts are
    // selected by the index rather than filtered after the fact; filtering
    // afterwards let never-stamped vrclinking rows hold the head of the scan
    // window forever and starve the queue.
    .index("by_state_targetType_lastCheckedAt", ["state", "targetType", "lastCheckedAt"])
    .index("by_state_targetType_createdAt", ["state", "targetType", "createdAt"])
    .index("by_state_targetType_firstCheckAt", ["state", "targetType", "firstCheckAt"])
    // Creation rate per claimant and target, independent of state. The open
    // attempt cap counts only `pending` rows, so cancelling one frees its slot
    // immediately — and because the adapter cooldown lives on the attempt row,
    // a fresh attempt starts with none. Without this index there was no way to
    // see the attempts a claimant had just discarded.
    .index("by_userId_targetType_createdAt", ["userId", "targetType", "createdAt"])
    .index("by_targetType_targetExternalId_createdAt", ["targetType", "targetExternalId", "createdAt"])
    .index("by_targetType_targetExternalId_proofCode", ["targetType", "targetExternalId", "proofCode"]),
  profileClaimLifecycleEvents: defineTable({
    profileId: v.id("profiles"),
    attemptId: v.id("profileVerificationAttempts"),
    method: profileClaimMethod,
    targetType: profileVerificationTargetType,
    event: profileClaimLifecycleEventValidator,
    actorSurface: profileClaimLifecycleActorValidator,
    outcome: v.optional(v.union(proofCheckOutcomeValidator, proofResolutionReasonValidator)),
    workerReleaseSha: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index("by_createdAt", ["createdAt"])
    .index("by_event_createdAt", ["event", "createdAt"])
    .index("by_event_targetType_createdAt", ["event", "targetType", "createdAt"])
    .index("by_attemptId_createdAt", ["attemptId", "createdAt"]),
  claimAnalyticsOutbox: defineTable({
    ownerUserId: v.optional(v.id("users")),
    preferenceRevision: v.optional(v.number()),
    analyticsId: v.optional(v.string()),
    deploymentCategory: v.optional(deploymentCategory),
    eventKey: v.string(),
    journeyId: v.string(),
    event: v.union(
      v.literal("claim_attempt_created"),
      v.literal("claim_verification_started"),
      v.literal("claim_resolved"),
    ),
    profileType: v.union(v.literal("person"), v.literal("community")),
    method: v.union(v.literal("discord"), v.literal("vrchat"), v.literal("vrclinking")),
    entrySource: v.union(v.literal("account"), v.literal("profile"), v.literal("search")),
    outcome: v.optional(
      v.union(
        v.literal("claimed_unverified"),
        v.literal("claimed_verified"),
        v.literal("rejected"),
        v.literal("canceled"),
        v.literal("expired"),
        v.literal("conflict"),
        v.literal("not_claimable"),
      ),
    ),
    connectionOnly: v.optional(v.boolean()),
    timeToFirstCheckBucket: v.optional(
      v.union(v.literal("under_1m"), v.literal("under_2m"), v.literal("under_5m"), v.literal("over_5m")),
    ),
    timeToResolutionBucket: v.optional(
      v.union(
        v.literal("under_1m"),
        v.literal("under_5m"),
        v.literal("under_15m"),
        v.literal("under_1h"),
        v.literal("over_1h"),
      ),
    ),
    occurredAt: v.number(),
    state: v.union(
      v.literal("pending"),
      v.literal("delivering"),
      v.literal("delivered"),
      v.literal("failed"),
      v.literal("disabled"),
      v.literal("suppressed"),
    ),
    attemptCount: v.number(),
    nextAttemptAt: v.number(),
    leaseUntil: v.optional(v.number()),
    deliveredAt: v.optional(v.number()),
  })
    .index("by_eventKey", ["eventKey"])
    .index("by_journeyId", ["journeyId"])
    .index("by_state_occurredAt", ["state", "occurredAt"])
    .index("by_state_deliveredAt", ["state", "deliveredAt"])
    .index("by_state_nextAttemptAt", ["state", "nextAttemptAt"])
    .index("by_state_leaseUntil", ["state", "leaseUntil"]),
};
