import { type ZodOpenApiObject } from "zod-openapi";
import {
  authenticatedPublicReadSecurity,
  communityReadSecurity,
  developerReadSecurity,
  developerWriteSecurity,
  eventsReadSecurity,
  jsonContent,
  problemResponse,
  profileReadSecurity,
  publicReadProblemResponses,
} from "./openapi.shared";
import {
  ApiMeCommunitiesResponseSchema,
  ApiMeEventsResponseSchema,
  ApiMeInventoryQueryParamsSchema,
  ApiMeProfilesResponseSchema,
  ApiMeResponseSchema,
  ApiTokenPathParamsSchema,
  DeveloperCredentialListQueryParamsSchema,
  DeveloperOAuthAppCreateRequestSchema,
  DeveloperOAuthAppCreateResponseSchema,
  DeveloperOAuthAppResponseSchema,
  DeveloperOAuthAppSecretCreateRequestSchema,
  DeveloperOAuthAppSecretCreateResponseSchema,
  DeveloperOAuthAppsResponseSchema,
  DeveloperOAuthAppUpdateRequestSchema,
  DeveloperTokenCreateRequestSchema,
  DeveloperTokenCreateResponseSchema,
  DeveloperTokenResponseSchema,
  DeveloperTokensResponseSchema,
  OAuthClientPathParamsSchema,
} from "./schemas";

export const accountPaths = {
  "/api/v0/me": {
    get: {
      operationId: "getCurrentApiCaller",
      tags: ["Me"],
      summary: "Get the current API caller",
      description: "Returns metadata for the validated bearer credential used on this request.",
      security: authenticatedPublicReadSecurity,
      responses: {
        "200": {
          description: "Current authenticated API caller.",
          content: jsonContent(ApiMeResponseSchema),
        },
        "401": problemResponse("Bearer authentication is required or invalid."),
        "403": problemResponse("The bearer credential does not include the required scope."),
        "429": publicReadProblemResponses["429"],
      },
    },
  },
  "/api/v0/me/profiles": {
    get: {
      operationId: "listCurrentApiUserProfiles",
      tags: ["Me"],
      summary: "List the current user's profiles",
      description:
        "Returns compact profile inventory for a bearer credential with user authority and profile:read scope.",
      security: profileReadSecurity,
      requestParams: {
        query: ApiMeInventoryQueryParamsSchema,
      },
      responses: {
        "200": {
          description: "Current user's owned profiles.",
          content: jsonContent(ApiMeProfilesResponseSchema),
        },
        "400": publicReadProblemResponses["400"],
        "401": problemResponse("Bearer authentication is required or invalid."),
        "403": problemResponse("The bearer credential lacks profile:read scope or user authority."),
        "429": publicReadProblemResponses["429"],
      },
    },
  },
  "/api/v0/me/communities": {
    get: {
      operationId: "listCurrentApiUserCommunities",
      tags: ["Me"],
      summary: "List the current user's communities",
      description:
        "Returns compact community profile inventory for a bearer credential with user authority and community:read scope.",
      security: communityReadSecurity,
      requestParams: {
        query: ApiMeInventoryQueryParamsSchema,
      },
      responses: {
        "200": {
          description: "Current user's owned community profiles.",
          content: jsonContent(ApiMeCommunitiesResponseSchema),
        },
        "400": publicReadProblemResponses["400"],
        "401": problemResponse("Bearer authentication is required or invalid."),
        "403": problemResponse("The bearer credential lacks community:read scope or user authority."),
        "429": publicReadProblemResponses["429"],
      },
    },
  },
  "/api/v0/me/events": {
    get: {
      operationId: "listCurrentApiUserEvents",
      tags: ["Me", "Events"],
      summary: "List the current user's community-managed events",
      description:
        "Returns compact event inventory for communities owned by a bearer credential with user authority and events:read scope.",
      security: eventsReadSecurity,
      requestParams: {
        query: ApiMeInventoryQueryParamsSchema,
      },
      responses: {
        "200": {
          description: "Current user's community-managed events.",
          content: jsonContent(ApiMeEventsResponseSchema),
        },
        "400": publicReadProblemResponses["400"],
        "401": problemResponse("Bearer authentication is required or invalid."),
        "403": problemResponse("The bearer credential lacks events:read scope or user authority."),
        "429": publicReadProblemResponses["429"],
      },
    },
  },
  "/api/v0/developer/tokens": {
    get: {
      operationId: "listCurrentDeveloperApiTokens",
      tags: ["Developer"],
      summary: "List current developer API tokens",
      description:
        "Returns user-owned personal API token metadata for a bearer credential with user authority and developer:read scope.",
      security: developerReadSecurity,
      requestParams: {
        query: DeveloperCredentialListQueryParamsSchema,
      },
      responses: {
        "200": {
          description: "Current user's personal API tokens.",
          content: jsonContent(DeveloperTokensResponseSchema),
        },
        "400": publicReadProblemResponses["400"],
        "401": problemResponse("Bearer authentication is required or invalid."),
        "403": problemResponse("The bearer credential lacks developer:read scope or user authority."),
        "429": publicReadProblemResponses["429"],
      },
    },
    post: {
      operationId: "createCurrentDeveloperApiToken",
      tags: ["Developer"],
      summary: "Create a current developer API token",
      description:
        "Creates a user-owned personal API token for a bearer credential with user authority and developer:write scope. The raw token value is returned once.",
      security: developerWriteSecurity,
      requestBody: {
        required: true,
        content: jsonContent(DeveloperTokenCreateRequestSchema),
      },
      responses: {
        "200": {
          description: "Created personal API token and one-time raw token value.",
          content: jsonContent(DeveloperTokenCreateResponseSchema),
        },
        "400": problemResponse("The token creation request was malformed."),
        "401": problemResponse("Bearer authentication is required or invalid."),
        "403": problemResponse("The bearer credential lacks developer:write scope or user authority."),
        "429": publicReadProblemResponses["429"],
      },
    },
  },
  "/api/v0/developer/tokens/{tokenId}": {
    delete: {
      operationId: "revokeCurrentDeveloperApiToken",
      tags: ["Developer"],
      summary: "Revoke a current developer API token",
      description:
        "Revokes a user-owned personal API token for a bearer credential with user authority and developer:write scope.",
      security: developerWriteSecurity,
      requestParams: {
        path: ApiTokenPathParamsSchema,
      },
      responses: {
        "200": {
          description: "Revoked or already-revoked personal API token metadata.",
          content: jsonContent(DeveloperTokenResponseSchema),
        },
        "400": publicReadProblemResponses["400"],
        "401": problemResponse("Bearer authentication is required or invalid."),
        "403": problemResponse("The bearer credential lacks developer:write scope or user authority."),
        "404": problemResponse("The token was not found for the current user."),
        "429": publicReadProblemResponses["429"],
      },
    },
  },
  "/api/v0/developer/oauth-apps": {
    get: {
      operationId: "listCurrentDeveloperOAuthApps",
      tags: ["Developer"],
      summary: "List current developer OAuth apps",
      description:
        "Returns user-owned and community-owned OAuth application metadata for a bearer credential with user authority and developer:read scope.",
      security: developerReadSecurity,
      requestParams: {
        query: DeveloperCredentialListQueryParamsSchema,
      },
      responses: {
        "200": {
          description: "Current user's OAuth applications, including apps for communities they own.",
          content: jsonContent(DeveloperOAuthAppsResponseSchema),
        },
        "400": publicReadProblemResponses["400"],
        "401": problemResponse("Bearer authentication is required or invalid."),
        "403": problemResponse("The bearer credential lacks developer:read scope or user authority."),
        "429": publicReadProblemResponses["429"],
      },
    },
    post: {
      operationId: "createCurrentDeveloperOAuthApp",
      tags: ["Developer"],
      summary: "Create a current developer OAuth app",
      description:
        "Creates a user-owned OAuth application, or a community-owned OAuth application when ownerCommunitySlug is supplied, for a bearer credential with user authority and developer:write scope. Confidential clients receive a one-time client secret value.",
      security: developerWriteSecurity,
      requestBody: {
        required: true,
        content: jsonContent(DeveloperOAuthAppCreateRequestSchema),
      },
      responses: {
        "200": {
          description: "Created OAuth application and optional one-time client secret value.",
          content: jsonContent(DeveloperOAuthAppCreateResponseSchema),
        },
        "400": problemResponse("The OAuth app creation request was malformed."),
        "401": problemResponse("Bearer authentication is required or invalid."),
        "403": problemResponse("The bearer credential lacks developer:write scope or user authority, or the user does not own the requested community."),
        "404": problemResponse("The requested owner community profile was not found."),
        "429": publicReadProblemResponses["429"],
      },
    },
  },
  "/api/v0/developer/oauth-apps/{clientId}": {
    patch: {
      operationId: "updateCurrentDeveloperOAuthApp",
      tags: ["Developer"],
      summary: "Update a current developer OAuth app",
      description:
        "Updates editable metadata, redirect URIs, allowed grants, and allowed scopes for a user-owned or community-owned OAuth application.",
      security: developerWriteSecurity,
      requestParams: {
        path: OAuthClientPathParamsSchema,
      },
      requestBody: {
        required: true,
        content: jsonContent(DeveloperOAuthAppUpdateRequestSchema),
      },
      responses: {
        "200": {
          description: "Updated OAuth application metadata.",
          content: jsonContent(DeveloperOAuthAppResponseSchema),
        },
        "400": problemResponse("The OAuth app update request was malformed."),
        "401": problemResponse("Bearer authentication is required or invalid."),
        "403": problemResponse("The bearer credential lacks developer:write scope or user authority."),
        "404": problemResponse("The OAuth application was not found for the current user or their owned communities."),
        "429": publicReadProblemResponses["429"],
      },
    },
    delete: {
      operationId: "revokeCurrentDeveloperOAuthApp",
      tags: ["Developer"],
      summary: "Revoke a current developer OAuth app",
      description:
        "Revokes a user-owned or community-owned OAuth application and its active secrets for a bearer credential with user authority and developer:write scope.",
      security: developerWriteSecurity,
      requestParams: {
        path: OAuthClientPathParamsSchema,
      },
      responses: {
        "200": {
          description: "Revoked or already-revoked OAuth application metadata.",
          content: jsonContent(DeveloperOAuthAppResponseSchema),
        },
        "400": publicReadProblemResponses["400"],
        "401": problemResponse("Bearer authentication is required or invalid."),
        "403": problemResponse("The bearer credential lacks developer:write scope or user authority."),
        "404": problemResponse("The OAuth application was not found for the current user or their owned communities."),
        "429": publicReadProblemResponses["429"],
      },
    },
  },
  "/api/v0/developer/oauth-apps/{clientId}/secrets": {
    post: {
      operationId: "createCurrentDeveloperOAuthAppSecret",
      tags: ["Developer"],
      summary: "Create a current developer OAuth app secret",
      description:
        "Creates an additional client secret for a user-owned or community-owned confidential OAuth application. The raw client secret value is returned once.",
      security: developerWriteSecurity,
      requestParams: {
        path: OAuthClientPathParamsSchema,
      },
      requestBody: {
        required: true,
        content: jsonContent(DeveloperOAuthAppSecretCreateRequestSchema),
      },
      responses: {
        "200": {
          description: "Updated OAuth application and one-time client secret value.",
          content: jsonContent(DeveloperOAuthAppSecretCreateResponseSchema),
        },
        "400": problemResponse("The OAuth app secret creation request was malformed or the app is public."),
        "401": problemResponse("Bearer authentication is required or invalid."),
        "403": problemResponse("The bearer credential lacks developer:write scope or user authority."),
        "404": problemResponse("The OAuth application was not found for the current user or their owned communities."),
        "429": publicReadProblemResponses["429"],
      },
    },
  },
} satisfies NonNullable<ZodOpenApiObject["paths"]>;
