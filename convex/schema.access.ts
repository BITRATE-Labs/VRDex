import { applicationMetadataFields } from "./oauthApps.validators";
import {
  apiRateLimitEventIdentityKindValidator,
  apiRateLimitEventQuotaTierValidator,
  apiRateLimitEventTypeValidator,
} from "./_apiRateLimitEvents";
import {
  apiRouteClassValidator,
  apiScopeValidator,
  apiStatusCodeClassValidator,
  apiTokenEventTypeValidator,
  apiTokenOwnerKindValidator,
  apiTokenStatusValidator,
  apiTokenTrustTierValidator,
  apiTokenValidationResultValidator,
} from "./_apiTokens";
import {
  apiWriteAuditActionValidator,
  apiWriteAuditActorKindValidator,
  apiWriteAuditResourceTypeValidator,
  apiWriteAuditResultValidator,
  mcpWriteToolNameValidator,
} from "./_apiWriteAuditEvents";
import {
  mcpToolEventResultValidator,
  mcpToolEventRouteClassValidator,
  mcpToolEventTypeValidator,
  mcpToolNameValidator,
} from "./_mcpToolEvents";
import { mcpWriteResultValidator } from "./_mcpWriteReceipts";
import {
  oauthAccessTokenStatusValidator,
  oauthAccessTokenSubjectTypeValidator,
  oauthAccessTokenValidationResultValidator,
  oauthApplicationOwnerKindValidator,
  oauthApplicationStatusValidator,
  oauthApplicationTrustTierValidator,
  oauthAuthorizationCodeStatusValidator,
  oauthClientEventResultValidator,
  oauthClientEventTypeValidator,
  oauthClientSecretHashVersion,
  oauthClientSecretStatusValidator,
  oauthClientTypeValidator,
  oauthCodeChallengeMethodValidator,
  oauthDynamicClientStatusValidator,
  oauthGrantTypeValidator,
  oauthRefreshTokenStatusValidator,
  oauthResponseTypeValidator,
  oauthTokenEndpointAuthMethodValidator,
} from "./_oauth";
import { profileOwnerState } from "./schema.fields";
import { defineTable } from "convex/server";
import { v } from "convex/values";

const ownerIndexFields = {
  user: ["ownerUserId", "createdAt"],
  userStatus: ["ownerUserId", "status", "createdAt"],
  kind: ["ownerKind", "ownerUserId", "createdAt"],
  kindStatus: ["ownerKind", "ownerUserId", "status", "createdAt"],
} as const;
export const accessTables = {
  profileOwners: defineTable({
    profileId: v.id("profiles"),
    userId: v.id("users"),
    roleKey: v.literal("owner"),
    state: profileOwnerState,
    grantedByClaimRequestId: v.optional(v.id("profileClaimRequests")),
    grantedAt: v.number(),
    revokedAt: v.optional(v.number()),
    updatedAt: v.number(),
  })
    .index("by_profileId_state", ["profileId", "state"])
    .index("by_userId_state", ["userId", "state"])
    .index("by_profileId_roleKey_state", ["profileId", "roleKey", "state"]),
  apiTokens: defineTable({
    tokenPrefix: v.string(),
    verifierHash: v.string(),
    hashVersion: v.literal("sha256-pepper-v1"),
    ownerKind: apiTokenOwnerKindValidator,
    ownerUserId: v.id("users"),
    ownerCommunityProfileId: v.optional(v.id("profiles")),
    label: v.string(),
    scopes: v.array(apiScopeValidator),
    status: apiTokenStatusValidator,
    trustTier: apiTokenTrustTierValidator,
    expiresAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
    lastUsedAt: v.optional(v.number()),
    lastUsedRouteClass: v.optional(apiRouteClassValidator),
    revokedAt: v.optional(v.number()),
    revokedByUserId: v.optional(v.id("users")),
    revokeReason: v.optional(v.string()),
  })
    .index("by_tokenPrefix", ["tokenPrefix"])
    .index("by_ownerUserId_createdAt", [...ownerIndexFields.user])
    .index("by_ownerUserId_status_createdAt", [...ownerIndexFields.userStatus])
    .index("by_ownerKind_ownerUserId_createdAt", [...ownerIndexFields.kind])
    .index("by_ownerKind_ownerUserId_status_createdAt", [...ownerIndexFields.kindStatus])
    .index("by_ownerCommunityProfileId_status_createdAt", ["ownerCommunityProfileId", "status", "createdAt"])
    .index("by_status_expiresAt", ["status", "expiresAt"])
    .index("by_revokedByUserId", ["revokedByUserId"]),
  apiTokenEvents: defineTable({
    tokenId: v.optional(v.id("apiTokens")),
    tokenPrefix: v.optional(v.string()),
    ownerKind: v.optional(apiTokenOwnerKindValidator),
    ownerUserId: v.optional(v.id("users")),
    ownerCommunityProfileId: v.optional(v.id("profiles")),
    routeClass: apiRouteClassValidator,
    eventType: apiTokenEventTypeValidator,
    result: apiTokenValidationResultValidator,
    requiredScopes: v.array(apiScopeValidator),
    grantedScopes: v.optional(v.array(apiScopeValidator)),
    statusCodeClass: v.optional(apiStatusCodeClassValidator),
    createdAt: v.number(),
  })
    .index("by_tokenId_createdAt", ["tokenId", "createdAt"])
    .index("by_ownerUserId_createdAt", ["ownerUserId", "createdAt"])
    .index("by_ownerCommunityProfileId_createdAt", ["ownerCommunityProfileId", "createdAt"])
    .index("by_routeClass_createdAt", ["routeClass", "createdAt"])
    .index("by_eventType_createdAt", ["eventType", "createdAt"]),
  apiRateLimitEvents: defineTable({
    routeClass: apiRouteClassValidator,
    identityKind: apiRateLimitEventIdentityKindValidator,
    quotaTier: apiRateLimitEventQuotaTierValidator,
    eventType: apiRateLimitEventTypeValidator,
    limit: v.number(),
    remaining: v.number(),
    retryAfterSeconds: v.number(),
    resetAt: v.number(),
    windowMs: v.number(),
    createdAt: v.number(),
  })
    .index("by_routeClass_createdAt", ["routeClass", "createdAt"])
    .index("by_identityKind_createdAt", ["identityKind", "createdAt"])
    .index("by_routeClass_identityKind_createdAt", ["routeClass", "identityKind", "createdAt"]),
  apiWriteAuditEvents: defineTable({
    action: apiWriteAuditActionValidator,
    actorKind: apiWriteAuditActorKindValidator,
    idempotencyKeyHash: v.optional(v.string()),
    mcpToolName: v.optional(mcpWriteToolNameValidator),
    oauthClientId: v.optional(v.string()),
    oauthTokenId: v.optional(v.string()),
    actorUserId: v.optional(v.id("users")),
    ownerUserId: v.optional(v.id("users")),
    requestId: v.optional(v.string()),
    resourceType: apiWriteAuditResourceTypeValidator,
    result: apiWriteAuditResultValidator,
    routeClass: apiRouteClassValidator,
    targetProfileId: v.optional(v.id("profiles")),
    targetEventId: v.optional(v.id("events")),
    targetIntentId: v.optional(v.id("profileAssetUploadIntents")),
    targetSubmissionId: v.optional(v.id("profileMediaSubmissions")),
    assetIds: v.optional(v.array(v.id("profileAssets"))),
    createdAt: v.number(),
  })
    .index("by_routeClass_createdAt", ["routeClass", "createdAt"])
    .index("by_action_createdAt", ["action", "createdAt"])
    .index("by_actorUserId_createdAt", ["actorUserId", "createdAt"])
    .index("by_ownerUserId_createdAt", ["ownerUserId", "createdAt"]),
  mcpEventWriteReceipts: defineTable({
    ownerUserId: v.id("users"),
    oauthClientId: v.string(),
    toolName: mcpWriteToolNameValidator,
    idempotencyKeyHash: v.string(),
    requestFingerprint: v.string(),
    result: mcpWriteResultValidator,
    createdAt: v.number(),
  }).index("by_owner_client_tool_key", ["ownerUserId", "oauthClientId", "toolName", "idempotencyKeyHash"]),
  mcpProfileMediaSubmissionRefusalReceipts: defineTable({
    actorUserId: v.id("users"),
    oauthClientId: v.string(),
    idempotencyKeyHash: v.string(),
    requestFingerprint: v.string(),
    errorCode: v.string(),
    createdAt: v.number(),
  }).index("by_actor_client_key", ["actorUserId", "oauthClientId", "idempotencyKeyHash"]),
  oauthApplications: defineTable({
    clientId: v.string(),
    ownerKind: oauthApplicationOwnerKindValidator,
    ownerUserId: v.id("users"),
    ownerCommunityProfileId: v.optional(v.id("profiles")),
    clientType: oauthClientTypeValidator,
    ...applicationMetadataFields,
    allowedGrants: v.array(oauthGrantTypeValidator),
    allowedScopes: v.array(apiScopeValidator),
    status: oauthApplicationStatusValidator,
    trustTier: oauthApplicationTrustTierValidator,
    createdAt: v.number(),
    updatedAt: v.number(),
    lastUsedAt: v.optional(v.number()),
    reviewedAt: v.optional(v.number()),
    revokedAt: v.optional(v.number()),
    revokedByUserId: v.optional(v.id("users")),
    revokeReason: v.optional(v.string()),
  })
    .index("by_clientId", ["clientId"])
    .index("by_ownerUserId_createdAt", [...ownerIndexFields.user])
    .index("by_ownerUserId_status_createdAt", [...ownerIndexFields.userStatus])
    .index("by_ownerKind_ownerUserId_createdAt", [...ownerIndexFields.kind])
    .index("by_ownerKind_ownerUserId_status_createdAt", [...ownerIndexFields.kindStatus])
    .index("by_ownerCommunityProfileId_createdAt", ["ownerCommunityProfileId", "createdAt"])
    .index("by_ownerCommunityProfileId_status_createdAt", ["ownerCommunityProfileId", "status", "createdAt"])
    .index("by_status_createdAt", ["status", "createdAt"])
    .index("by_revokedByUserId", ["revokedByUserId"]),
  oauthApplicationSecrets: defineTable({
    applicationId: v.id("oauthApplications"),
    clientId: v.string(),
    secretPrefix: v.string(),
    verifierHash: v.string(),
    hashVersion: v.literal(oauthClientSecretHashVersion),
    status: oauthClientSecretStatusValidator,
    label: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
    lastUsedAt: v.optional(v.number()),
    revokedAt: v.optional(v.number()),
    revokedByUserId: v.optional(v.id("users")),
  })
    .index("by_applicationId_status_createdAt", ["applicationId", "status", "createdAt"])
    .index("by_clientId_status_createdAt", ["clientId", "status", "createdAt"])
    .index("by_secretPrefix", ["secretPrefix"])
    .index("by_revokedByUserId", ["revokedByUserId"]),
  oauthDynamicClients: defineTable({
    clientId: v.string(),
    clientName: v.string(),
    clientUri: v.optional(v.string()),
    logoUri: v.optional(v.string()),
    redirectUris: v.array(v.string()),
    primaryRedirectHost: v.string(),
    grantTypes: v.array(oauthGrantTypeValidator),
    responseTypes: v.array(oauthResponseTypeValidator),
    tokenEndpointAuthMethod: oauthTokenEndpointAuthMethodValidator,
    contacts: v.array(v.string()),
    softwareId: v.optional(v.string()),
    softwareVersion: v.optional(v.string()),
    allowedScopes: v.array(apiScopeValidator),
    resource: v.string(),
    status: oauthDynamicClientStatusValidator,
    createdAt: v.number(),
    updatedAt: v.number(),
    lastUsedAt: v.optional(v.number()),
    promotedApplicationId: v.optional(v.id("oauthApplications")),
    revokedAt: v.optional(v.number()),
  })
    .index("by_clientId", ["clientId"])
    .index("by_status_createdAt", ["status", "createdAt"])
    .index("by_primaryRedirectHost_createdAt", ["primaryRedirectHost", "createdAt"]),
  oauthClientEvents: defineTable({
    applicationId: v.optional(v.id("oauthApplications")),
    dynamicClientId: v.optional(v.id("oauthDynamicClients")),
    clientId: v.optional(v.string()),
    accessTokenId: v.optional(v.string()),
    secretPrefix: v.optional(v.string()),
    ownerKind: v.optional(oauthApplicationOwnerKindValidator),
    ownerUserId: v.optional(v.id("users")),
    ownerCommunityProfileId: v.optional(v.id("profiles")),
    routeClass: apiRouteClassValidator,
    eventType: oauthClientEventTypeValidator,
    result: oauthClientEventResultValidator,
    validationResult: v.optional(oauthAccessTokenValidationResultValidator),
    createdAt: v.number(),
  })
    .index("by_applicationId_createdAt", ["applicationId", "createdAt"])
    .index("by_clientId_createdAt", ["clientId", "createdAt"])
    .index("by_ownerUserId_createdAt", ["ownerUserId", "createdAt"])
    .index("by_routeClass_createdAt", ["routeClass", "createdAt"])
    .index("by_eventType_createdAt", ["eventType", "createdAt"]),
  oauthConsentTransactions: defineTable({
    transactionHash: v.string(),
    userId: v.id("users"),
    clientId: v.string(),
    redirectUri: v.string(),
    resource: v.string(),
    scopes: v.array(apiScopeValidator),
    codeChallenge: v.string(),
    codeChallengeMethod: oauthCodeChallengeMethodValidator,
    state: v.optional(v.string()),
    createdAt: v.number(),
    expiresAt: v.number(),
  })
    .index("by_transactionHash", ["transactionHash"])
    .index("by_userId_expiresAt", ["userId", "expiresAt"])
    .index("by_expiresAt", ["expiresAt"]),
  mcpToolEvents: defineTable({
    toolName: mcpToolNameValidator,
    routeClass: mcpToolEventRouteClassValidator,
    eventType: mcpToolEventTypeValidator,
    result: mcpToolEventResultValidator,
    actorUserId: v.optional(v.id("users")),
    ownerUserId: v.optional(v.id("users")),
    oauthClientId: v.optional(v.string()),
    oauthTokenId: v.optional(v.string()),
    requestId: v.optional(v.string()),
    idempotencyKeyHash: v.optional(v.string()),
    targetEventId: v.optional(v.id("events")),
    targetProfileId: v.optional(v.id("profiles")),
    createdAt: v.number(),
  })
    .index("by_toolName_createdAt", ["toolName", "createdAt"])
    .index("by_routeClass_createdAt", ["routeClass", "createdAt"])
    .index("by_routeClass_toolName_createdAt", ["routeClass", "toolName", "createdAt"])
    .index("by_actorUserId_createdAt", ["actorUserId", "createdAt"])
    .index("by_ownerUserId_createdAt", ["ownerUserId", "createdAt"]),
  oauthAuthorizationCodes: defineTable({
    codeHash: v.string(),
    applicationId: v.optional(v.id("oauthApplications")),
    dynamicClientId: v.optional(v.id("oauthDynamicClients")),
    clientId: v.string(),
    userId: v.id("users"),
    redirectUri: v.string(),
    resource: v.string(),
    scopes: v.array(apiScopeValidator),
    codeChallenge: v.string(),
    codeChallengeMethod: oauthCodeChallengeMethodValidator,
    status: oauthAuthorizationCodeStatusValidator,
    createdAt: v.number(),
    expiresAt: v.number(),
    consumedAt: v.optional(v.number()),
    revokedAt: v.optional(v.number()),
  })
    .index("by_codeHash", ["codeHash"])
    .index("by_clientId_expiresAt", ["clientId", "expiresAt"])
    .index("by_userId_createdAt", ["userId", "createdAt"])
    .index("by_status_expiresAt", ["status", "expiresAt"]),
  oauthRefreshTokens: defineTable({
    tokenHash: v.string(),
    applicationId: v.optional(v.id("oauthApplications")),
    dynamicClientId: v.optional(v.id("oauthDynamicClients")),
    clientId: v.string(),
    userId: v.id("users"),
    resource: v.string(),
    scopes: v.array(apiScopeValidator),
    status: oauthRefreshTokenStatusValidator,
    issuedAt: v.number(),
    expiresAt: v.number(),
    rotatedAt: v.optional(v.number()),
    revokedAt: v.optional(v.number()),
    replacedByTokenHash: v.optional(v.string()),
  })
    .index("by_tokenHash", ["tokenHash"])
    .index("by_clientId_expiresAt", ["clientId", "expiresAt"])
    .index("by_userId_expiresAt", ["userId", "expiresAt"])
    .index("by_status_expiresAt", ["status", "expiresAt"]),
  oauthAccessTokens: defineTable({
    tokenId: v.string(),
    applicationId: v.optional(v.id("oauthApplications")),
    dynamicClientId: v.optional(v.id("oauthDynamicClients")),
    clientId: v.string(),
    subjectType: oauthAccessTokenSubjectTypeValidator,
    userId: v.optional(v.id("users")),
    resource: v.string(),
    scopes: v.array(apiScopeValidator),
    status: oauthAccessTokenStatusValidator,
    issuedAt: v.number(),
    expiresAt: v.number(),
    revokedAt: v.optional(v.number()),
    revokedByClientId: v.optional(v.string()),
  })
    .index("by_tokenId", ["tokenId"])
    .index("by_clientId_expiresAt", ["clientId", "expiresAt"])
    .index("by_applicationId_issuedAt", ["applicationId", "issuedAt"])
    .index("by_dynamicClientId_issuedAt", ["dynamicClientId", "issuedAt"])
    .index("by_status_expiresAt", ["status", "expiresAt"])
    // The only `v.id("users")` reference on an unbounded table with no way to
    // look it up. One row per issued access token, so checking whether a user is
    // still referenced would otherwise mean reading the whole table.
    .index("by_userId", ["userId"]),
};
