import { membershipRecoveryTables } from "./_clubMembershipRecoveryTables";
import { clubPermission, clubSubject, clubVisibility } from "./_clubModel";
import { clubOperationPayload, operationResult, operationSchedule, operationState } from "./_clubOperations";
import { peopleReferenceSource, peopleSource, peopleStatus } from "./_clubPeople";
import { providerReadPage, providerReadParams } from "./_clubProviderReads";
import { contributionTables } from "./_contributionTables";
import { mediaRelayTables } from "./_mediaRelayTables";
import { worldDisplayConnections, worldDisplayPosters } from "./_worldDisplayModel";
import { authSubject, communityAuthorityState, communityCapability } from "./schema.fields";
import { defineTable } from "convex/server";
import { v } from "convex/values";

export const foundationTables = {
  ...membershipRecoveryTables,
  ...mediaRelayTables,
  worldDisplayConnections,
  worldDisplayPosters,
  clubPeopleViews: defineTable({
    communityProfileId: v.id("profiles"),
    integrationId: v.id("communityVrchatIntegrations"),
    epochStartedAt: v.number(),
    subject: clubSubject,
    source: peopleSource,
    sourceKey: v.string(),
    expiresAt: v.number(),
  })
    .index("by_actor_scope_key", ["subject.tokenIdentifier", "integrationId", "sourceKey"])
    .index("by_expiresAt", ["expiresAt"]),
  clubPeople: defineTable({
    integrationId: v.id("communityVrchatIntegrations"),
    epochStartedAt: v.number(),
    userId: v.string(),
    collectorAccountId: v.id("collectorAccounts"),
    status: peopleStatus,
    displayName: v.optional(v.string()),
    observedAt: v.optional(v.number()),
    retryAt: v.number(),
    failures: v.number(),
    dueAt: v.optional(v.number()),
    checkAt: v.number(),
    priority: v.number(),
    interestUntil: v.number(),
    lease: v.optional(
      v.object({
        token: v.string(),
        workerId: v.string(),
        workerKeyHash: v.string(),
        credentialGeneration: v.number(),
        integrationGeneration: v.number(),
        expiresAt: v.number(),
      }),
    ),
  })
    .index("by_scope_user", ["integrationId", "epochStartedAt", "userId"])
    .index("by_account_priority_due", ["collectorAccountId", "priority", "dueAt"])
    .index("by_checkAt", ["checkAt"]),
  clubPeopleReferences: defineTable({
    personId: v.id("clubPeople"),
    integrationId: v.id("communityVrchatIntegrations"),
    source: peopleReferenceSource,
    sourceKey: v.string(),
    subject: v.optional(clubSubject),
    adminModeActivationId: v.optional(v.id("adminModeActivations")),
    expiresAt: v.number(),
    checkAt: v.number(),
  })
    .index("by_person_key", ["personId", "sourceKey"])
    .index("by_checkAt", ["checkAt"]),
  clubProviderReadRequests: defineTable({
    communityProfileId: v.id("profiles"),
    integrationId: v.id("communityVrchatIntegrations"),
    subject: clubSubject,
    adminModeActivationId: v.optional(v.id("adminModeActivations")),
    params: providerReadParams,
    requestKey: v.string(),
    epochStartedAt: v.number(),
    state: v.union(v.literal("pending"), v.literal("running"), v.literal("succeeded"), v.literal("failed")),
    createdAt: v.number(),
    expiresAt: v.number(),
    collectorAccountId: v.optional(v.id("collectorAccounts")),
    credentialGeneration: v.optional(v.number()),
    workerId: v.optional(v.string()),
    fencingToken: v.optional(v.number()),
    claimedAt: v.optional(v.number()),
    claimToken: v.optional(v.string()),
    result: v.optional(providerReadPage),
    errorCode: v.optional(v.string()),
  })
    .index("by_subject_key_createdAt", ["subject.tokenIdentifier", "requestKey", "createdAt"])
    .index("by_subject_createdAt", ["subject.tokenIdentifier", "createdAt"])
    .index("by_integration_state_createdAt", ["integrationId", "state", "createdAt"])
    .index("by_expiresAt", ["expiresAt"]),
  ...contributionTables,
};

export const authorityTables = {
  communityAuthorities: defineTable({
    communityProfileId: v.id("profiles"),
    subjectTokenIdentifier: v.string(),
    subject: authSubject,
    roleKey: v.optional(v.string()),
    roleLabel: v.optional(v.string()),
    capabilities: v.optional(v.array(communityCapability)),
    roleId: v.optional(v.id("communityRoles")),
    grantedBySubject: v.optional(clubSubject),
    revokedBySubject: v.optional(clubSubject),
    state: communityAuthorityState,
    grantedAt: v.number(),
    revokedAt: v.optional(v.number()),
    updatedAt: v.number(),
  })
    .index("by_communityProfileId_state", ["communityProfileId", "state"])
    .index("by_subjectTokenIdentifier_state", ["subjectTokenIdentifier", "state"])
    .index("by_subjectTokenIdentifier_state_communityProfileId", [
      "subjectTokenIdentifier",
      "state",
      "communityProfileId",
    ]),
  communityDashboardPreferences: defineTable({
    communityProfileId: v.id("profiles"),
    scope: v.union(v.literal("club"), v.literal("personal")),
    subjectTokenIdentifier: v.string(),
    widgets: v.array(v.string()),
    rangeDays: v.union(v.literal(7), v.literal(30), v.literal(90)),
    updatedAt: v.number(),
  }).index("by_communityProfileId_scope_subject", ["communityProfileId", "scope", "subjectTokenIdentifier"]),
  clubOperations: defineTable({
    adminModeActivationId: v.optional(v.id("adminModeActivations")),
    dependencyId: v.optional(v.id("clubOperations")),
    dependencyRevision: v.optional(v.number()),
    readyAt: v.number(),
    preflightAttempts: v.optional(v.number()),
    retryAt: v.optional(v.number()),
    communityProfileId: v.id("profiles"),
    integrationId: v.id("communityVrchatIntegrations"),
    epochStartedAt: v.number(),
    requestId: v.string(),
    batchId: v.string(),
    payload: clubOperationPayload,
    schedule: operationSchedule,
    eventId: v.optional(v.id("events")),
    dueAt: v.number(),
    actor: clubSubject,
    createdBy: clubSubject,
    revision: v.number(),
    state: operationState,
    claim: v.optional(
      v.object({
        nonce: v.string(),
        collectorAccountId: v.id("collectorAccounts"),
        credentialGeneration: v.number(),
        workerId: v.string(),
        fencingToken: v.number(),
        expiresAt: v.number(),
      }),
    ),
    submittedAt: v.optional(v.number()),
    completedAt: v.optional(v.number()),
    code: v.optional(v.string()),
    result: v.optional(operationResult),
    createdAt: v.number(),
    updatedAt: v.number(),
    // Set only on operations a VRChat calendar connector enqueued; terminal ones resume this sync job.
    connectorSync: v.optional(v.object({ connectorId: v.id("eventConnectors"), jobId: v.id("eventSyncJobs") })),
  })
    .index("by_state_createdAt", ["state", "createdAt"])
    .index("by_integration_state_dueAt", ["integrationId", "state", "dueAt"])
    .index("by_integration_state_readyAt", ["integrationId", "state", "readyAt"])
    .index("by_community_createdAt", ["communityProfileId", "createdAt"])
    .index("by_community_requestId", ["communityProfileId", "requestId"])
    .index("by_event_state", ["eventId", "state"])
    .index("by_event", ["eventId"]),
  clubOperationNotifications: defineTable({
    communityProfileId: v.id("profiles"),
    batchId: v.string(),
    operationId: v.id("clubOperations"),
    emailNextAttemptAt: v.number(),
    revision: v.number(),
    outcome: v.union(v.literal("rejected"), v.literal("indeterminate"), v.literal("missed")),
    createdAt: v.number(),
    readBy: v.array(v.string()),
    emailState: v.union(
      v.literal("pending"),
      v.literal("submitted"),
      v.literal("sent"),
      v.literal("suppressed"),
      v.literal("indeterminate"),
    ),
    emailRecipient: v.optional(v.string()),
  })
    .index("by_operation_revision_outcome", ["operationId", "revision", "outcome"])
    .index("by_community_createdAt", ["communityProfileId", "createdAt"])
    .index("by_emailState", ["emailState", "emailNextAttemptAt"])
    .index("by_batch_recipient", ["communityProfileId", "batchId", "revision", "outcome", "emailRecipient"]),
  clubOperationRevisions: defineTable({
    operationId: v.id("clubOperations"),
    revision: v.number(),
    actor: clubSubject,
    payload: clubOperationPayload,
    schedule: operationSchedule,
    dueAt: v.number(),
    createdAt: v.number(),
  }).index("by_operation_revision", ["operationId", "revision"]),
  communityRoles: defineTable({
    permittedProviderRoleIds: v.optional(v.array(v.string())),
    communityProfileId: v.id("profiles"),
    key: v.string(),
    label: v.string(),
    description: v.optional(v.string()),
    permissions: v.array(clubPermission),
    assignableRoleIds: v.array(v.id("communityRoles")),
    presetKey: v.optional(v.union(v.literal("admin"), v.literal("moderator"), v.literal("event_staff"))),
    state: v.union(v.literal("active"), v.literal("deleted")),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_communityProfileId_state", ["communityProfileId", "state"]),
  communityDataVisibility: defineTable({
    communityProfileId: v.id("profiles"),
    categories: clubVisibility,
    updatedAt: v.number(),
  }).index("by_communityProfileId", ["communityProfileId"]),
  staffInvitationRateLimits: defineTable({
    key: v.string(),
    attempts: v.number(),
    expiresAt: v.number(),
  })
    .index("by_key", ["key"])
    .index("by_expiresAt", ["expiresAt"]),
  communityStaffInvitations: defineTable({
    communityProfileId: v.id("profiles"),
    tokenHash: v.string(),
    roleIds: v.array(v.id("communityRoles")),
    createdBySubject: clubSubject,
    adminModeActivationId: v.optional(v.id("adminModeActivations")),
    createdAt: v.number(),
    expiresAt: v.number(),
    state: v.union(v.literal("pending"), v.literal("accepted"), v.literal("revoked"), v.literal("expired")),
    acceptedBySubject: v.optional(clubSubject),
    acceptedAt: v.optional(v.number()),
    revokedAt: v.optional(v.number()),
    revokedBySubject: v.optional(clubSubject),
  })
    .index("by_tokenHash", ["tokenHash"])
    .index("by_communityProfileId_state", ["communityProfileId", "state"]),
  communityActionLog: defineTable({
    communityProfileId: v.id("profiles"),
    actorSubject: clubSubject,
    action: v.string(),
    details: v.record(v.string(), v.union(v.string(), v.array(v.string()), v.null())),
    targetSubject: v.optional(clubSubject),
    roleId: v.optional(v.id("communityRoles")),
    createdAt: v.number(),
  }).index("by_communityProfileId_createdAt", ["communityProfileId", "createdAt"]),
};

export const invitationTables = {
  clubRecipientLists: defineTable({
    communityProfileId: v.id("profiles"),
    name: v.string(),
    recipients: v.array(v.string()),
    revision: v.number(),
    updatedAt: v.number(),
  }).index("by_community", ["communityProfileId"]),
  clubInvitationBatches: defineTable({
    communityProfileId: v.id("profiles"),
    requestId: v.string(),
    recipients: v.array(v.string()),
    operationIds: v.array(v.id("clubOperations")),
    createdAt: v.number(),
  })
    .index("by_community_request", ["communityProfileId", "requestId"])
    .index("by_community_createdAt", ["communityProfileId", "createdAt"]),
};
