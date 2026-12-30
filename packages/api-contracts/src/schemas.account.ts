import * as z from "zod/v4";
import { apiRouteClasses, apiScopes, oauthApiScopes } from "./auth";
import {
  ProfileCreationSourceSchema,
  ProfilePublicationStateSchema,
  ProfilePublicSurfacingStateSchema,
  ProfileTypeSchema,
  PublicClaimStateSchema,
  PublicEventSourceTypeSchema,
} from "./schemas.common";
import { EventWatchModeSchema } from "./schemas.events";
import { absoluteUrl, EventDateSchema, slug, timestampMs } from "./schemas.primitives";
import { ApiProfileLinkInputSchema } from "./schemas.profiles";

export const ApiRouteClassSchema = z
  .enum(apiRouteClasses)
  .meta({ description: "Public API and MCP rate-limit route class." });

export const ApiScopeSchema = z.enum(apiScopes).meta({ description: "Public API or MCP credential scope." });

export const OAuthApiScopeSchema = z.enum(oauthApiScopes).meta({
  description: "Scope available to third-party OAuth applications.",
});

export const ApiRateLimitCallerKindSchema = z
  .enum(["anonymous", "personal_api_token", "oauth_client"])
  .meta({ description: "Credential class used to choose the caller's current rate-limit bucket." });

export const ApiRateLimitQuotaTierSchema = z
  .enum(["standard", "trusted_partner"])
  .meta({ description: "Effective quota tier applied to the caller's current rate-limit window." });

export const ApiRateLimitPolicySchema = z
  .object({
    limit: z.number().int().positive(),
    routeClass: ApiRouteClassSchema,
    windowMs: z.number().int().positive(),
  })
  .meta({ description: "Default fixed-window quota policy for a route class.", id: "ApiRateLimitPolicy" });

export const ApiRateLimitCurrentWindowSchema = z
  .object({
    limit: z.number().int().positive(),
    remaining: z.number().int().nonnegative(),
    resetAt: timestampMs,
    retryAfterSeconds: z.number().int().positive(),
    routeClass: ApiRouteClassSchema,
    windowMs: z.number().int().positive(),
  })
  .meta({ description: "The caller's current rate-limit window for this request.", id: "ApiRateLimitCurrentWindow" });

export const ApiRateLimitUsageResponseSchema = z
  .object({
    caller: z
      .object({
        authenticated: z.boolean(),
        credentialKind: ApiRateLimitCallerKindSchema,
        quotaTier: ApiRateLimitQuotaTierSchema,
        routeClass: ApiRouteClassSchema,
      })
      .meta({ description: "Caller classification used for rate-limit policy selection." }),
    currentWindow: ApiRateLimitCurrentWindowSchema,
    policies: z.array(ApiRateLimitPolicySchema),
  })
  .meta({
    description: "Rate-limit policy table plus the current request's effective caller window.",
    id: "ApiRateLimitUsageResponse",
  });

export const ApiMeCredentialSchema = z
  .discriminatedUnion("kind", [
    z.object({
      kind: z.literal("api_token"),
      ownerCommunityProfileId: z.string().optional(),
      ownerKind: z.enum(["community", "user"]),
      ownerUserId: z.string(),
      scopes: z.array(ApiScopeSchema),
      tokenId: z.string(),
      trustTier: z.enum(["personal", "trusted_partner"]),
    }),
    z.object({
      kind: z.literal("oauth"),
      applicationId: z.string().optional(),
      clientId: z.string(),
      dynamicClientId: z.string().optional(),
      ownerCommunityProfileId: z.string().optional(),
      ownerKind: z.enum(["community", "user"]).optional(),
      ownerUserId: z.string().optional(),
      scopes: z.array(ApiScopeSchema),
      subjectType: z.enum(["client", "user"]),
      trustTier: z.enum(["standard", "trusted_partner"]),
      userId: z.string().optional(),
    }),
  ])
  .meta({ description: "Validated bearer credential metadata for the current API caller.", id: "ApiMeCredential" });

export const ApiMeResponseSchema = z
  .object({
    credential: ApiMeCredentialSchema,
    rateLimit: ApiRateLimitCurrentWindowSchema,
  })
  .meta({
    description: "Current authenticated API caller and effective public-read rate-limit window.",
    id: "ApiMeResponse",
  });

export const ApiMeProfileSummarySchema = z
  .object({
    id: z.string().min(1),
    slug,
    profileType: ProfileTypeSchema,
    displayName: z.string().min(1),
    headline: z.string().optional(),
    claimState: PublicClaimStateSchema,
    publicationState: ProfilePublicationStateSchema,
    publicSurfacingState: ProfilePublicSurfacingStateSchema,
    creationSource: ProfileCreationSourceSchema,
    claimedAt: timestampMs.optional(),
    publishedAt: timestampMs.optional(),
    updatedAt: timestampMs,
    /**
     * The fields an update replaces wholesale rather than merges into.
     *
     * Present because a writer cannot safely send them without knowing what is
     * there: an agent adding one link to a profile whose links it could not read
     * would post a one-element array and delete the rest. The scalar fields are
     * not here, and do not need to be -- omitting one from an update preserves
     * it, so only the replace-not-merge fields are unsafe to write blind.
     *
     * `source` is absent by design. It is assigned by the server from who is
     * writing, and echoing it back would invite a client to send it.
     */
    aliases: z.array(z.string()).optional(),
    tags: z.array(z.string()).optional(),
    outboundLinks: z.array(ApiProfileLinkInputSchema).optional(),
    person: z
      .object({
        pronouns: z.string().optional(),
        roleTags: z.array(z.string()).optional(),
      })
      .optional(),
    community: z
      .object({
        subtype: z.string().optional(),
        categoryTags: z.array(z.string()).optional(),
      })
      .optional(),
  })
  .meta({
    description:
      "Profile summary for the current authenticated API user, carrying the revision and the replace-not-merge fields an update has to send back.",
    id: "ApiMeProfileSummary",
  });

export const ApiMeCommunitySummarySchema = ApiMeProfileSummarySchema.extend({
  profileType: z.literal("community"),
}).meta({
  description: "Compact community profile summary for the current authenticated API user.",
  id: "ApiMeCommunitySummary",
});

export const ApiMeEventSummarySchema = z
  .object({
    id: z.string().min(1),
    slug: slug.optional(),
    title: z.string().min(1),
    startAt: timestampMs.optional(),
    scheduleKind: z.enum(["timed", "date_only"]).optional(),
    eventDate: EventDateSchema.optional(),
    doorsOpenAt: timestampMs.optional(),
    endAt: timestampMs.optional(),
    timezone: z.string().optional(),
    communityProfileId: z.string().min(1).optional(),
    communitySlug: slug.optional(),
    communityName: z.string().optional(),
    summary: z.string().optional(),
    sourceType: PublicEventSourceTypeSchema,
    sourceLabel: z.string().min(1),
    publicationState: ProfilePublicationStateSchema,
    status: z.enum(["scheduled", "cancelled"]),
    watchMode: EventWatchModeSchema.default("event_stream"),
    watchSurfaceEnabled: z.boolean(),
    createdAt: timestampMs.optional(),
    publishedAt: timestampMs.optional(),
    updatedAt: timestampMs,
  })
  .meta({
    description: "Compact community-managed event summary for the current authenticated API user.",
    id: "ApiMeEventSummary",
  });

export const ApiMeProfilesResponseSchema = z
  .object({
    profiles: z.array(ApiMeProfileSummarySchema),
  })
  .meta({
    description: "Profile inventory for the current authenticated API user.",
    id: "ApiMeProfilesResponse",
  });

export const ApiMeCommunitiesResponseSchema = z
  .object({
    communities: z.array(ApiMeCommunitySummarySchema),
  })
  .meta({
    description: "Community profile inventory for the current authenticated API user.",
    id: "ApiMeCommunitiesResponse",
  });

export const ApiMeEventsResponseSchema = z
  .object({
    events: z.array(ApiMeEventSummarySchema),
  })
  .meta({
    description: "Community-managed event inventory for the current authenticated API user.",
    id: "ApiMeEventsResponse",
  });

export const ApiCredentialOwnerKindSchema = z
  .enum(["community", "user"])
  .meta({ description: "Developer credential owner class." });

export const ApiCredentialStatusSchema = z
  .enum(["active", "revoked"])
  .meta({ description: "Developer credential lifecycle status." });

export const ApiTokenTrustTierSchema = z
  .enum(["personal", "trusted_partner"])
  .meta({ description: "Personal API token trust tier." });

export const OAuthClientTypeSchema = z
  .enum(["public", "confidential"])
  .meta({ description: "OAuth application client type." });

export const OAuthGrantTypeSchema = z
  .enum(["authorization_code", "refresh_token", "client_credentials"])
  .meta({ description: "OAuth grant type allowed for an application." });

export const OAuthApplicationTrustTierSchema = z
  .enum(["standard", "trusted_partner"])
  .meta({ description: "OAuth application trust tier." });

export const ApiTokenSummarySchema = z
  .object({
    id: z.string().min(1),
    tokenPrefix: z.string().min(1),
    ownerKind: ApiCredentialOwnerKindSchema,
    ownerUserId: z.string().min(1),
    ownerCommunityProfileId: z.string().min(1).optional(),
    label: z.string().min(1),
    scopes: z.array(ApiScopeSchema),
    status: ApiCredentialStatusSchema,
    trustTier: ApiTokenTrustTierSchema,
    expiresAt: timestampMs.optional(),
    createdAt: timestampMs,
    updatedAt: timestampMs,
    lastUsedAt: timestampMs.optional(),
    lastUsedRouteClass: ApiRouteClassSchema.optional(),
    revokedAt: timestampMs.optional(),
    revokeReason: z.string().optional(),
  })
  .meta({
    description: "User-owned personal API token metadata. Raw token values are never returned.",
    id: "ApiTokenSummary",
  });

export const DeveloperTokenCreateRequestSchema = z
  .object({
    label: z.string().min(1).max(80),
    scopes: z.array(ApiScopeSchema.exclude(["wardrobe:sync"])).optional(),
    expiresAt: timestampMs.optional(),
  })
  .meta({
    description: "Create a user-owned personal API token. The raw token value is returned once. Only the signed-in account page can connect Wardrobe.",
    id: "DeveloperTokenCreateRequest",
  });

export const OAuthApplicationSummarySchema = z
  .object({
    id: z.string().min(1),
    clientId: z.string().min(1),
    ownerKind: ApiCredentialOwnerKindSchema,
    ownerUserId: z.string().min(1),
    ownerCommunityProfileId: z.string().min(1).optional(),
    clientType: OAuthClientTypeSchema,
    displayName: z.string().min(1),
    description: z.string().optional(),
    logoUrl: absoluteUrl.optional(),
    docsUrl: absoluteUrl.optional(),
    privacyUrl: absoluteUrl.optional(),
    termsUrl: absoluteUrl.optional(),
    redirectUris: z.array(absoluteUrl),
    allowedGrants: z.array(OAuthGrantTypeSchema),
    allowedScopes: z.array(OAuthApiScopeSchema),
    status: ApiCredentialStatusSchema,
    trustTier: OAuthApplicationTrustTierSchema,
    createdAt: timestampMs,
    updatedAt: timestampMs,
    lastUsedAt: timestampMs.optional(),
    reviewedAt: timestampMs.optional(),
    revokedAt: timestampMs.optional(),
    revokeReason: z.string().optional(),
    activeSecretPrefixes: z.array(z.string().min(1)),
  })
  .meta({
    description: "User- or community-owned OAuth application metadata. Raw client secrets are never returned.",
    id: "OAuthApplicationSummary",
  });

export const DeveloperOAuthAppCreateRequestSchema = z
  .object({
    clientType: OAuthClientTypeSchema.optional(),
    displayName: z.string().min(1).max(80),
    description: z.string().max(500).optional(),
    logoUrl: z.string().min(1).optional(),
    docsUrl: z.string().min(1).optional(),
    privacyUrl: z.string().min(1).optional(),
    termsUrl: z.string().min(1).optional(),
    redirectUris: z.array(z.string().min(1)).min(1).max(10),
    allowedGrants: z.array(OAuthGrantTypeSchema).optional(),
    allowedScopes: z.array(OAuthApiScopeSchema).optional(),
    ownerCommunitySlug: slug.optional(),
  })
  .meta({
    description:
      "Create a user-owned or community-owned OAuth application. Confidential clients receive a one-time client secret value.",
    id: "DeveloperOAuthAppCreateRequest",
  });

export const DeveloperOAuthAppUpdateRequestSchema = z
  .object({
    displayName: z.string().min(1).max(80).optional(),
    description: z.string().max(500).nullable().optional(),
    logoUrl: z.string().min(1).nullable().optional(),
    docsUrl: z.string().min(1).nullable().optional(),
    privacyUrl: z.string().min(1).nullable().optional(),
    termsUrl: z.string().min(1).nullable().optional(),
    redirectUris: z.array(z.string().min(1)).min(1).max(10).optional(),
    allowedGrants: z.array(OAuthGrantTypeSchema).min(1).optional(),
    allowedScopes: z.array(OAuthApiScopeSchema).min(1).optional(),
  })
  .meta({
    description:
      "Update editable metadata, redirects, scopes, and grants for a user-owned or community-owned OAuth application.",
    id: "DeveloperOAuthAppUpdateRequest",
  });

export const DeveloperTokensResponseSchema = z
  .object({
    tokens: z.array(ApiTokenSummarySchema),
  })
  .meta({
    description: "User-owned personal API token list.",
    id: "DeveloperTokensResponse",
  });

export const DeveloperTokenResponseSchema = z
  .object({
    token: ApiTokenSummarySchema,
  })
  .meta({
    description: "User-owned personal API token response.",
    id: "DeveloperTokenResponse",
  });

export const DeveloperTokenCreateResponseSchema = z
  .object({
    token: ApiTokenSummarySchema,
    tokenValue: z.string().min(1),
  })
  .meta({
    description: "Created personal API token plus one-time raw token value.",
    id: "DeveloperTokenCreateResponse",
  });

export const DeveloperOAuthAppsResponseSchema = z
  .object({
    applications: z.array(OAuthApplicationSummarySchema),
  })
  .meta({
    description: "User-owned and community-owned OAuth application list.",
    id: "DeveloperOAuthAppsResponse",
  });

export const DeveloperOAuthAppResponseSchema = z
  .object({
    application: OAuthApplicationSummarySchema,
  })
  .meta({
    description: "User-owned or community-owned OAuth application response.",
    id: "DeveloperOAuthAppResponse",
  });

export const DeveloperOAuthAppCreateResponseSchema = z
  .object({
    application: OAuthApplicationSummarySchema,
    clientSecretValue: z.string().min(1).optional(),
  })
  .meta({
    description: "Created OAuth application plus one-time client secret value for confidential clients.",
    id: "DeveloperOAuthAppCreateResponse",
  });

export const DeveloperOAuthAppSecretCreateRequestSchema = z
  .object({
    label: z.string().min(1).max(80).optional(),
  })
  .meta({
    description: "Create an additional secret for a user-owned or community-owned confidential OAuth application.",
    id: "DeveloperOAuthAppSecretCreateRequest",
  });

export const DeveloperOAuthAppSecretCreateResponseSchema = z
  .object({
    application: OAuthApplicationSummarySchema,
    clientSecretValue: z.string().min(1),
  })
  .meta({
    description: "Updated OAuth application plus one-time client secret value.",
    id: "DeveloperOAuthAppSecretCreateResponse",
  });
