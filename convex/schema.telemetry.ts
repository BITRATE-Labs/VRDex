import { automaticEnrollmentFields } from "./communityTelemetry.collectors";
import { clubPostFields } from "./clubOperations.fields";
import { collectorRuntimeCapabilityValidator } from "./_claimObservability";
import { integrationFeature, storedAuthority } from "./_clubConnection";
import {
  collectionScopeValidator,
  collectorAccountStateValidator,
  collectorLeaseStateValidator,
  coverageStateValidator,
  eventInstanceAssociationSourceValidator,
  eventInstanceAssociationStateValidator,
  groupObservationDecisionValidator,
  instanceSessionStateValidator,
  publicTelemetrySettingsValidator,
  telemetryIntegrationStateValidator,
  telemetrySourceValidator,
  vrchatGroupJoinPolicyValidator,
  vrchatGroupVisibilityValidator,
} from "./_communityTelemetry";
import { statisticsAdmissionValidator } from "./_groupAdmission";
import { admissionDiagnosticsValidator } from "./_groupObservationMonitoring";
import { authSubject } from "./schema.fields";
import { defineTable } from "convex/server";
import { v } from "convex/values";

const observationFields = {
  observedAt: v.number(),
  source: telemetrySourceValidator,
  collectorVersion: v.string(),
  coverageState: coverageStateValidator,
  coverageWindowId: v.optional(v.id("collectionCoverageWindows")),
  fencingToken: v.number(),
};

// A repair snapshots these session fields so rollback can restore them.
const instanceSessionStateFields = {
  state: instanceSessionStateValidator,
  openedAt: v.number(),
  lastObservedAt: v.number(),
  closedAt: v.optional(v.number()),
  consecutiveMisses: v.number(),
  updatedAt: v.number(),
};

export const telemetryTables = {
  groupObservationCandidateLimits: defineTable({
    key: v.string(),
    admittedAt: v.array(v.number()),
  }).index("by_key", ["key"]),
  collectorFleetSettings: defineTable({
    admissionMonitoringStartedAt: v.optional(v.number()),
    admissionMonitoring: v.optional(
      v.object({
        observedAt: v.number(),
        configUpdatedAt: v.number(),
        automaticBacklog: v.boolean(),
        diagnostics: admissionDiagnosticsValidator,
      }),
    ),
    ...automaticEnrollmentFields,
    destinationWorkDueAt: v.optional(v.number()),
    key: v.literal("global"),
    killSwitchEnabled: v.boolean(),
    globalRequestsPerMinute: v.number(),
    updatedAt: v.number(),
    updatedBy: v.optional(authSubject),
  }).index("by_key", ["key"]),
  collectorAccounts: defineTable({
    vrchatUserId: v.string(),
    accountAlias: v.string(),
    state: collectorAccountStateValidator,
    capacity: v.number(),
    reservedHeadroom: v.number(),
    assignedGroupCount: v.number(),
    requestsPerMinute: v.number(),
    secretRef: v.string(),
    workerKeyHash: v.string(),
    credentialGeneration: v.number(),
    killSwitchEnabled: v.boolean(),
    lastHealthAt: v.optional(v.number()),
    lastHealthResult: v.optional(v.string()),
    // Proof-path readiness is intentionally distinct from generic process
    // liveness: only a worker that reached the proof claim gate may stamp it.
    lastProofPollAt: v.optional(v.number()),
    lastProofPollReleaseSha: v.optional(v.string()),
    // Provider/account health above is distinct from worker process liveness.
    // A task can be running an obsolete release while the provider session is
    // still healthy, so deployment convergence needs an explicit heartbeat.
    lastWorkerHeartbeatAt: v.optional(v.number()),
    lastWorkerId: v.optional(v.string()),
    lastWorkerReleaseSha: v.optional(v.string()),
    lastWorkerVersion: v.optional(v.string()),
    lastWorkerCapabilities: v.optional(v.array(collectorRuntimeCapabilityValidator)),
    consecutiveControlFailures: v.optional(v.number()),
    cooldownUntil: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_vrchatUserId", ["vrchatUserId"])
    .index("by_state_assignedGroupCount", ["state", "assignedGroupCount"]),
  collectorWorkerHeartbeats: defineTable({
    collectorAccountId: v.id("collectorAccounts"),
    workerId: v.string(),
    releaseSha: v.string(),
    collectorVersion: v.string(),
    capabilities: v.array(collectorRuntimeCapabilityValidator),
    consecutiveControlFailures: v.number(),
    heartbeatAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_collectorAccountId_workerId", ["collectorAccountId", "workerId"])
    .index("by_collectorAccountId_heartbeatAt", ["collectorAccountId", "heartbeatAt"])
    .index("by_heartbeatAt", ["heartbeatAt"]),
  collectorRequestBudgetCounters: defineTable({
    scopeKey: v.string(),
    windowStartedAt: v.number(),
    requestCount: v.number(),
    updatedAt: v.number(),
  }).index("by_scopeKey", ["scopeKey"]),
  clubPostDrafts: defineTable({
    communityProfileId: v.id("profiles"),
    creatorTokenIdentifier: v.string(),
    clientId: v.string(),
    ...clubPostFields,
    providerPostId: v.optional(v.string()),
    providerPostUpdatedAt: v.optional(v.string()),
    providerPostPageOffset: v.optional(v.number()),
    revision: v.number(),
    queuedRevision: v.optional(v.number()),
    operationId: v.optional(v.id("clubOperations")),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_creator", ["communityProfileId", "creatorTokenIdentifier", "updatedAt"])
    .index("by_client", ["communityProfileId", "creatorTokenIdentifier", "clientId"]),
  communityMembershipScans: defineTable({
    integrationId: v.id("communityVrchatIntegrations"),
    epochStartedAt: v.number(),
    groupId: v.string(),
    startAt: v.number(),
    endAt: v.number(),
    nextPage: v.number(),
    nextOffset: v.optional(v.number()),
    phase: v.optional(v.union(v.literal("collect"), v.literal("verify"), v.literal("finalize"))),
    passHash: v.optional(v.number()),
    referenceHash: v.optional(v.number()),
    referenceCount: v.optional(v.number()),
    finalPageCount: v.optional(v.number()),
    workerId: v.optional(v.string()),
    fencingToken: v.optional(v.number()),
    complete: v.boolean(),
    createdAt: v.number(),
  })
    .index("by_scope_complete", ["integrationId", "epochStartedAt", "complete"])
    .index("by_scope_window", ["integrationId", "epochStartedAt", "startAt", "endAt"]),
  communityMembershipVerificationPages: defineTable({
    scanId: v.id("communityMembershipScans"),
    pageNumber: v.number(),
    auditIds: v.array(v.string()),
  }).index("by_scan_page", ["scanId", "pageNumber"]),
  communityMembershipEvents: defineTable({
    integrationId: v.id("communityVrchatIntegrations"),
    epochStartedAt: v.number(),
    groupId: v.string(),
    auditId: v.string(),
    eventType: v.string(),
    occurredAt: v.number(),
    targetUserId: v.optional(v.string()),
    canonicalTargetUserId: v.optional(v.string()),
    targetDisplayName: v.optional(v.string()),
    actorUserId: v.optional(v.string()),
    actorDisplayName: v.optional(v.string()),
    roleId: v.optional(v.string()),
    roleName: v.optional(v.string()),
    receivedAt: v.number(),
    verified: v.boolean(),
  })
    .index("by_audit", ["integrationId", "epochStartedAt", "auditId"])
    .index("by_time", ["integrationId", "epochStartedAt", "occurredAt"])
    .index("by_verified_time", ["integrationId", "epochStartedAt", "verified", "occurredAt"])
    .index("by_verified_type_time", ["integrationId", "epochStartedAt", "verified", "eventType", "occurredAt"])
    .index("by_canonical_target_time", [
      "integrationId",
      "epochStartedAt",
      "canonicalTargetUserId",
      "verified",
      "occurredAt",
    ])
    .index("by_canonical_target_type_time", [
      "integrationId",
      "epochStartedAt",
      "canonicalTargetUserId",
      "verified",
      "eventType",
      "occurredAt",
    ]),
  communityMembershipCoverage: defineTable({
    integrationId: v.id("communityVrchatIntegrations"),
    epochStartedAt: v.number(),
    day: v.number(),
    intervals: v.array(v.object({ startAt: v.number(), endAt: v.number() })),
    checkpoint: v.optional(v.string()),
    updatedAt: v.number(),
  }).index("by_day", ["integrationId", "epochStartedAt", "day"]),
  vrchatGroupObservationPolicies: defineTable({
    vrchatGroupId: v.string(),
    integrationId: v.optional(v.id("communityVrchatIntegrations")),
    decision: groupObservationDecisionValidator,
    eligibleProfileId: v.optional(v.id("profiles")),
    referenceRevision: v.optional(v.number()),
    candidateContributorId: v.optional(v.id("users")),
    candidateCountedAt: v.optional(v.number()),
    admissionRequired: v.optional(v.boolean()),
    queuedAdmission: v.optional(
      v.object({
        queuedAt: v.number(),
        dueAt: v.optional(v.number()),
        reason: v.optional(v.string()),
        priority: v.union(v.literal("managed"), v.literal("automatic")),
      }),
    ),
    publicHistoryStartAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_vrchatGroupId", ["vrchatGroupId"])
    .index("by_queue_priority_dueAt", ["queuedAdmission.priority", "queuedAdmission.dueAt"]),
  communityVrchatIntegrations: defineTable({
    statisticsAdmission: v.optional(statisticsAdmissionValidator),
    statisticsAdmissionInspection: v.optional(
      v.object({
        admissionAt: v.number(),
        fencingToken: v.number(),
        observedAt: v.number(),
        membership: v.union(
          v.literal("member"),
          v.literal("requested"),
          v.literal("invited"),
          v.literal("absent"),
          v.literal("banned"),
        ),
      }),
    ),
    collectionScope: v.optional(collectionScopeValidator),
    automaticAdmissionAttempt: v.optional(
      v.object({ collectorAccountId: v.id("collectorAccounts"), attemptedAt: v.number() }),
    ),
    namedMembershipCollectionEnabled: v.optional(v.boolean()),
    publicationPolicy: v.optional(v.union(v.literal("automatic_aggregate"), v.literal("managed_categories"))),
    enabledFeatures: v.optional(v.array(integrationFeature)),
    providerAuthority: v.optional(storedAuthority),
    communityProfileId: v.optional(v.id("profiles")),
    vrchatGroupId: v.string(),
    groupVisibility: vrchatGroupVisibilityValidator,
    joinPolicy: vrchatGroupJoinPolicyValidator,
    state: telemetryIntegrationStateValidator,
    assignedCollectorAccountId: v.optional(v.id("collectorAccounts")),
    killSwitchEnabled: v.boolean(),
    requestsPerMinute: v.number(),
    leaseGeneration: v.number(),
    publicMetrics: publicTelemetrySettingsValidator,
    lastSuccessfulObservationAt: v.optional(v.number()),
    lastAttemptAt: v.optional(v.number()),
    nextPollAt: v.optional(v.number()),
    lastClaimedAt: v.optional(v.number()),
    consecutiveFailures: v.number(),
    backoffUntil: v.optional(v.number()),
    disconnectedAt: v.optional(v.number()),
    telemetryEpochStartedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_communityProfileId", ["communityProfileId"])
    .index("by_collectionScope_kind_account", ["collectionScope.kind", "assignedCollectorAccountId"])
    .index("by_vrchatGroupId", ["vrchatGroupId"])
    .index("by_assignedCollectorAccountId_state", ["assignedCollectorAccountId", "state"])
    .index("by_account_state_nextPollAt", ["assignedCollectorAccountId", "state", "nextPollAt"])
    .index("by_state_nextPollAt", ["state", "nextPollAt"]),
  vrchatGroupMemberMetadata: defineTable({
    lastStandaloneObservedAt: v.optional(v.number()),
    vrchatGroupId: v.string(),
    groupCreatedAt: v.optional(v.number()),
    lastObservedAt: v.optional(v.number()),
    retryAfterAt: v.optional(v.number()),
    claimToken: v.optional(v.string()),
    claimExpiresAt: v.optional(v.number()),
    updatedAt: v.number(),
  }).index("by_vrchatGroupId", ["vrchatGroupId"]),
  vrchatGroupMemberSnapshots: defineTable({
    vrchatGroupId: v.string(),
    memberCount: v.number(),
    observedAt: v.number(),
    groupCreatedAt: v.optional(v.number()),
  }).index("by_vrchatGroupId_observedAt", ["vrchatGroupId", "observedAt"]),
  collectorAccountLeases: defineTable({
    integrationId: v.id("communityVrchatIntegrations"),
    collectorAccountId: v.id("collectorAccounts"),
    workerId: v.string(),
    fencingToken: v.number(),
    state: collectorLeaseStateValidator,
    claimedAt: v.number(),
    expiresAt: v.number(),
    releasedAt: v.optional(v.number()),
    updatedAt: v.number(),
  })
    .index("by_integrationId_state", ["integrationId", "state"])
    .index("by_collectorAccountId_state_expiresAt", ["collectorAccountId", "state", "expiresAt"])
    .index("by_expiresAt", ["expiresAt"]),
  communityPopulationObservations: defineTable({
    integrationId: v.id("communityVrchatIntegrations"),
    idempotencyKey: v.string(),
    totalPopulation: v.number(),
    activeInstanceCount: v.number(),
    worldDistribution: v.array(
      v.object({
        vrchatWorldId: v.string(),
        population: v.number(),
        instanceCount: v.number(),
      }),
    ),
    ...observationFields,
  })
    .index("by_idempotencyKey", ["idempotencyKey"])
    .index("by_integrationId_observedAt", ["integrationId", "observedAt"]),
  instanceSessions: defineTable({
    integrationId: v.id("communityVrchatIntegrations"),
    communityProfileId: v.optional(v.id("profiles")),
    mergedIntoSessionId: v.optional(v.id("instanceSessions")),
    providerInstanceId: v.string(),
    providerLocation: v.string(),
    vrchatWorldId: v.string(),
    worldId: v.optional(v.id("worlds")),
    source: telemetrySourceValidator,
    ...instanceSessionStateFields,
  })
    .index("by_integrationId_state", ["integrationId", "state"])
    .index("by_integrationId_openedAt", ["integrationId", "openedAt"])
    .index("by_integrationId_state_openedAt", ["integrationId", "state", "openedAt"])
    .index("by_integrationId_state_lastObservedAt", ["integrationId", "state", "lastObservedAt"])
    .index("by_integrationId_providerInstanceId_state", ["integrationId", "providerInstanceId", "state"])
    .index("by_integrationId_providerLocation_state", ["integrationId", "providerLocation", "state"])
    .index("by_integrationId_providerLocation_state_openedAt", [
      "integrationId",
      "providerLocation",
      "state",
      "openedAt",
    ])
    .index("by_communityProfileId_openedAt", ["communityProfileId", "openedAt"])
    .index("by_worldId_openedAt", ["worldId", "openedAt"])
    .index("by_mergedIntoSessionId", ["mergedIntoSessionId"])
    .index("by_integration_canonical_openedAt", ["integrationId", "mergedIntoSessionId", "openedAt"])
    .index("by_integration_canonical_state_openedAt", ["integrationId", "mergedIntoSessionId", "state", "openedAt"])
    .index("by_integration_canonical_state_lastObservedAt", [
      "integrationId",
      "mergedIntoSessionId",
      "state",
      "lastObservedAt",
    ])
    .index("by_integration_location_canonical_state_openedAt", [
      "integrationId",
      "providerLocation",
      "mergedIntoSessionId",
      "state",
      "openedAt",
    ]),
  instanceSessionRepairs: defineTable({
    deploymentUrl: v.string(),
    integrationId: v.id("communityVrchatIntegrations"),
    epoch: v.number(),
    sessionIds: v.array(v.id("instanceSessions")),
    canonicalSessionId: v.id("instanceSessions"),
    fingerprint: v.string(),
    afterFingerprint: v.string(),
    state: v.union(v.literal("applied"), v.literal("rolled_back")),
    createdAt: v.number(),
    rolledBackAt: v.optional(v.number()),
    beforeSessions: v.array(
      v.object({
        id: v.id("instanceSessions"),
        ...instanceSessionStateFields,
      }),
    ),
    owners: v.array(
      v.object({ observationId: v.id("instancePopulationObservations"), sessionId: v.id("instanceSessions") }),
    ),
  }).index("by_fingerprint", ["fingerprint"]),
  collectionCoverageWindows: defineTable({
    observedThroughAt: v.optional(v.number()),
    integrationId: v.id("communityVrchatIntegrations"),
    state: coverageStateValidator,
    reason: v.optional(v.string()),
    source: telemetrySourceValidator,
    collectorVersion: v.string(),
    startedAt: v.number(),
    endedAt: v.optional(v.number()),
    requestStatusClass: v.optional(v.string()),
    updatedAt: v.number(),
  })
    .index("by_integrationId_startedAt", ["integrationId", "startedAt"])
    .index("by_integrationId_state_startedAt", ["integrationId", "state", "startedAt"]),
  instancePopulationObservations: defineTable({
    integrationId: v.id("communityVrchatIntegrations"),
    sessionId: v.id("instanceSessions"),
    idempotencyKey: v.string(),
    providerInstanceId: v.string(),
    vrchatWorldId: v.string(),
    population: v.number(),
    userCount: v.optional(v.number()),
    queueSize: v.optional(v.number()),
    platforms: v.optional(v.record(v.string(), v.number())),
    ...observationFields,
  })
    .index("by_idempotencyKey", ["idempotencyKey"])
    .index("by_integrationId_observedAt", ["integrationId", "observedAt"])
    .index("by_sessionId_observedAt", ["sessionId", "observedAt"]),
  communityMemberCountObservations: defineTable({
    integrationId: v.id("communityVrchatIntegrations"),
    communityProfileId: v.id("profiles"),
    idempotencyKey: v.string(),
    vrchatGroupId: v.string(),
    memberCount: v.number(),
    ...observationFields,
  })
    .index("by_idempotencyKey", ["idempotencyKey"])
    .index("by_integrationId_observedAt", ["integrationId", "observedAt"])
    .index("by_communityProfileId_observedAt", ["communityProfileId", "observedAt"]),
  eventInstanceAssociations: defineTable({
    eventId: v.id("events"),
    sessionId: v.id("instanceSessions"),
    communityProfileId: v.id("profiles"),
    source: eventInstanceAssociationSourceValidator,
    confidence: v.number(),
    state: eventInstanceAssociationStateValidator,
    actor: v.optional(authSubject),
    reviewedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_eventId_state", ["eventId", "state"])
    .index("by_sessionId_state", ["sessionId", "state"])
    .index("by_communityProfileId_state", ["communityProfileId", "state"])
    .index("by_communityProfileId_createdAt", ["communityProfileId", "createdAt"]),
  communityTelemetryRepairRuns: defineTable({
    inventoryId: v.string(),
    integrationId: v.id("communityVrchatIntegrations"),
    startAt: v.number(),
    endAt: v.number(),
    epochStartedAt: v.number(),
    version: v.string(),
    expectedTargets: v.number(),
    registeredTargets: v.number(),
    state: v.union(v.literal("assembling"), v.literal("active"), v.literal("complete")),
    createdAt: v.number(),
  })
    .index("by_inventoryId", ["inventoryId"])
    .index("by_version_state", ["version", "state"]),
  communityTelemetryRepairTargets: defineTable({
    runId: v.id("communityTelemetryRepairRuns"),
    key: v.string(),
    grain: v.union(v.literal("hour"), v.literal("day"), v.literal("event")),
    bucketStartAt: v.number(),
    bucketEndAt: v.number(),
    eventId: v.optional(v.id("events")),
    rollupId: v.optional(v.id("communityTelemetryRollups")),
    jobId: v.optional(v.id("communityTelemetryEventRecapJobs")),
    state: v.union(v.literal("pending"), v.literal("corrected"), v.literal("blocked"), v.literal("failed")),
    error: v.optional(v.string()),
    updatedAt: v.number(),
  })
    .index("by_runId_key", ["runId", "key"])
    .index("by_runId_state", ["runId", "state"]),
  communityTelemetryEventRecapJobs: defineTable({
    windowSignature: v.optional(v.string()),
    refreshRequested: v.optional(v.boolean()),
    failure: v.optional(v.string()),
    calculationVersion: v.optional(v.string()),
    eventId: v.id("events"),
    communityProfileId: v.id("profiles"),
    integrationId: v.id("communityVrchatIntegrations"),
    bucketStartAt: v.number(),
    bucketEndAt: v.number(),
    cursor: v.optional(v.string()),
    pendingAt: v.optional(v.number()),
    pendingTotal: v.number(),
    pendingHasValid: v.boolean(),
    pendingSessions: v.array(v.id("instanceSessions")),
    previousAt: v.optional(v.number()),
    previousTotal: v.optional(v.number()),
    currentPopulation: v.optional(v.number()),
    peakConcurrency: v.number(),
    playerMinutes: v.number(),
    measuredMs: v.number(),
    activeInstanceCount: v.number(),
    worldDistribution: v.array(v.object({ vrchatWorldId: v.string(), samples: v.number() })),
    computedAt: v.number(),
  }).index("by_eventId", ["eventId"]),
  communityTelemetryRollups: defineTable({
    integrationId: v.optional(v.id("communityVrchatIntegrations")),
    communityProfileId: v.optional(v.id("profiles")),
    eventId: v.optional(v.id("events")),
    grain: v.union(v.literal("hour"), v.literal("day"), v.literal("event")),
    bucketStartAt: v.number(),
    bucketEndAt: v.number(),
    rollupVersion: v.string(),
    currentPopulation: v.optional(v.number()),
    activeInstanceCount: v.number(),
    peakConcurrency: v.number(),
    playerMinutes: v.number(),
    coverageRatio: v.number(),
    groupMemberCount: v.optional(v.number()),
    groupMemberGrowth: v.optional(v.number()),
    worldDistribution: v.array(v.object({ vrchatWorldId: v.string(), samples: v.number() })),
    computedAt: v.number(),
  })
    .index("by_integrationId_grain_bucketStartAt", ["integrationId", "grain", "bucketStartAt"])
    .index("by_integrationId_eventId_rollupVersion", ["integrationId", "eventId", "rollupVersion"])
    .index("by_communityProfileId_integrationId_grain_bucketStartAt", [
      "communityProfileId",
      "integrationId",
      "grain",
      "bucketStartAt",
    ])
    .index("by_communityProfileId_grain_bucketStartAt", ["communityProfileId", "grain", "bucketStartAt"])
    .index("by_eventId_integrationId", ["eventId", "integrationId"])
    .index("by_eventId_rollupVersion", ["eventId", "rollupVersion"]),
  communityTelemetryAuditEvents: defineTable({
    rollupId: v.optional(v.id("communityTelemetryRollups")),
    communityProfileId: v.optional(v.id("profiles")),
    integrationId: v.optional(v.id("communityVrchatIntegrations")),
    collectorAccountId: v.optional(v.id("collectorAccounts")),
    actor: v.optional(authSubject),
    workerId: v.optional(v.string()),
    action: v.string(),
    result: v.string(),
    detail: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index("by_rollupId_action", ["rollupId", "action"])
    .index("by_communityProfileId_createdAt", ["communityProfileId", "createdAt"])
    .index("by_collectorAccountId_createdAt", ["collectorAccountId", "createdAt"]),
};
