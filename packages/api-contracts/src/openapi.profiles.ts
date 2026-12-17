import { type ZodOpenApiObject } from "zod-openapi";
import {
  assetsWriteSecurity,
  binaryBodySchema,
  binaryContent,
  jsonContent,
  optionalPublicReadSecurity,
  problemResponse,
  profileContributeSecurity,
  profileWriteSecurity,
  publicReadProblemResponses,
} from "./openapi.shared";
import { PublicProfileMediaDetailsSchema } from "./public-media-details";
import {
  ApiProblemSchema,
  ApiProfileAssetDirectUploadTargetResponseSchema,
  ApiProfileAssetStorageProbeResponseSchema,
  ApiProfileAssetUploadErrorResponseSchema,
  ApiProfileAssetUploadIntentCompleteResponseSchema,
  ApiProfileAssetUploadIntentCreateRequestSchema,
  ApiProfileAssetUploadIntentCreateResponseSchema,
  ApiProfileSubmitRequestSchema,
  ApiProfileUpdateRequestSchema,
  ApiProfileWriteResponseSchema,
  ApiSimpleErrorResponseSchema,
  AssetPathParamsSchema,
  ProfileAssetUploadIntentPathParamsSchema,
  ProfileAssetUploadTokenHeaderSchema,
  PublicProfileAssetsResponseSchema,
  PublicProfileLogosResponseSchema,
  PublicProfileSchema,
  PublicStatisticsRangeInputSchema,
  SlugPathParamsSchema,
} from "./schemas";
import { ApiIdempotencyHeaderSchema } from "./temporal";

export const profilePaths = {
  "/api/v0/profiles/{slug}": {
    get: {
      operationId: "getPublicProfileBySlug",
      tags: ["Profiles"],
      summary: "Get a public profile",
      requestParams: {
        path: SlugPathParamsSchema,
        query: PublicStatisticsRangeInputSchema,
      },
      responses: {
        "200": {
          description: "The public profile.",
          content: jsonContent(PublicProfileSchema),
        },
        ...publicReadProblemResponses,
      },
    },
    patch: {
      operationId: "updateCurrentUserProfile",
      tags: ["Profiles"],
      summary: "Update a profile",
      description:
        "Updates editable metadata for a profile owned by a bearer credential with user authority and profile:write scope. Every update pins the revision it was written against through expectedUpdatedAt. Correcting an unclaimed profile the credential does not own additionally requires profile:contribute.",
      security: profileWriteSecurity,
      requestParams: {
        path: SlugPathParamsSchema,
      },
      requestBody: {
        required: true,
        content: jsonContent(ApiProfileUpdateRequestSchema),
      },
      responses: {
        "200": {
          description: "Updated profile identifiers and public path.",
          content: jsonContent(ApiProfileWriteResponseSchema),
        },
        "400": problemResponse("The profile update request was malformed."),
        "401": problemResponse("Bearer authentication is required or invalid."),
        "403": {
          description:
            "The bearer credential lacks profile:write scope or user authority, lacks profile:contribute for a profile it does not own, the profile is claimed by someone else, or the submitted fields are not editable by this writer.",
          content: jsonContent(ApiProblemSchema),
        },
        "404": problemResponse("The profile was not found."),
        "409": {
          description:
            "The profile changed after the revision sent as expectedUpdatedAt. Re-read the profile and send the update again.",
          content: jsonContent(ApiProblemSchema),
        },
        "429": publicReadProblemResponses["429"],
        "500": problemResponse("The profile update could not be completed."),
      },
    },
  },
  "/api/v0/profiles": {
    post: {
      operationId: "submitCommunityProfile",
      tags: ["Profiles"],
      summary: "Submit a community-sourced profile",
      description:
        "Creates an unclaimed community-sourced profile, submitted by a bearer credential with user authority and profile:contribute scope.",
      security: profileContributeSecurity,
      requestParams: {
        header: ApiIdempotencyHeaderSchema,
      },
      requestBody: {
        required: true,
        content: jsonContent(ApiProfileSubmitRequestSchema),
      },
      responses: {
        "201": {
          description: "Created profile identifiers and public path.",
          content: jsonContent(ApiProfileWriteResponseSchema),
        },
        "400": {
          description:
            "The profile submission was malformed, or the identity has asked not to be listed.",
          content: jsonContent(ApiProblemSchema),
        },
        "401": problemResponse("Bearer authentication is required or invalid."),
        "403": problemResponse("The bearer credential lacks profile:contribute scope or user authority."),
        "409": problemResponse("The Idempotency-Key was already used for a different request."),
        "429": publicReadProblemResponses["429"],
        "500": problemResponse("The profile submission could not be completed."),
      },
    },
  },
  "/api/v0/profiles/{slug}/assets": {
    get: {
      operationId: "getPublicProfileAssets",
      tags: ["Profiles"],
      summary: "Get public profile assets",
      requestParams: {
        path: SlugPathParamsSchema,
      },
      responses: {
        "200": {
          description: "Public profile assets.",
          content: jsonContent(PublicProfileAssetsResponseSchema),
        },
        ...publicReadProblemResponses,
      },
    },
  },
  "/api/v0/profiles/{slug}/assets/{assetId}": {
    get: {
      operationId: "getPublicProfileMediaDetails",
      tags: ["Profiles", "Assets"],
      summary: "Get public image details and history",
      security: optionalPublicReadSecurity,
      requestParams: { path: AssetPathParamsSchema },
      responses: {
        "200": { description: "Public image details and history.", content: jsonContent(PublicProfileMediaDetailsSchema) },
        ...publicReadProblemResponses,
        "503": { description: "Public profile data is unavailable.", content: jsonContent(ApiProblemSchema) },
      },
    },
  },
  "/api/v0/profiles/{slug}/assets/{assetId}/file": {
    get: {
      operationId: "downloadPublicProfileAssetFile",
      tags: ["Profiles", "Assets"],
      summary: "Download a public profile asset file",
      requestParams: {
        path: AssetPathParamsSchema,
      },
      responses: {
        "200": {
          description: "The stored public profile asset file.",
          content: binaryContent("image/png", "image/jpeg", "image/webp", "image/svg+xml"),
        },
        "404": {
          description: "The profile asset or stored object was not found.",
          content: jsonContent(ApiSimpleErrorResponseSchema),
        },
        "501": {
          description: "Profile asset storage is not configured for this deployment.",
          content: jsonContent(ApiSimpleErrorResponseSchema),
        },
        "400": publicReadProblemResponses["400"],
        "429": publicReadProblemResponses["429"],
      },
    },
  },
  "/api/v0/profiles/{slug}/assets/upload-intent": {
    post: {
      operationId: "createCurrentUserProfileAssetUploadIntent",
      tags: ["Profiles", "Assets"],
      summary: "Create a profile asset upload intent",
      description:
        "Creates a one-time upload intent for a claimed profile owned by a bearer credential with user authority and assets:write scope. Complete the upload by posting the image file or source import to the returned uploadUrl with the returned upload-token header.",
      security: assetsWriteSecurity,
      requestParams: {
        path: SlugPathParamsSchema,
      },
      requestBody: {
        required: true,
        content: jsonContent(ApiProfileAssetUploadIntentCreateRequestSchema),
      },
      responses: {
        "200": {
          description: "One-time upload target for profile media.",
          content: jsonContent(ApiProfileAssetUploadIntentCreateResponseSchema),
        },
        "400": problemResponse("The upload-intent request was malformed."),
        "401": problemResponse("Bearer authentication is required or invalid."),
        "403": problemResponse("The bearer credential lacks assets:write scope, user authority, ownership, or a claimed profile."),
        "404": problemResponse("The profile was not found."),
        "429": publicReadProblemResponses["429"],
      },
    },
  },
  "/api/v0/profiles/{slug}/logos": {
    get: {
      operationId: "getPublicProfileLogos",
      tags: ["Profiles"],
      summary: "Get public profile logos",
      requestParams: {
        path: SlugPathParamsSchema,
      },
      responses: {
        "200": {
          description: "Public profile logos.",
          content: jsonContent(PublicProfileLogosResponseSchema),
        },
        ...publicReadProblemResponses,
      },
    },
  },
  "/api/v0/profiles/{slug}/logos.zip": {
    get: {
      operationId: "downloadPublicProfileLogosZip",
      tags: ["Profiles", "Assets"],
      summary: "Download public profile logos as a ZIP",
      requestParams: {
        path: SlugPathParamsSchema,
      },
      responses: {
        "200": {
          description: "A ZIP archive containing public profile logos.",
          content: binaryContent("application/zip"),
        },
        "404": {
          description: "The profile, logos, or stored logo objects were not found.",
          content: jsonContent(ApiSimpleErrorResponseSchema),
        },
        "501": {
          description: "Profile asset storage is not configured for this deployment.",
          content: jsonContent(ApiSimpleErrorResponseSchema),
        },
        "400": publicReadProblemResponses["400"],
        "429": publicReadProblemResponses["429"],
      },
    },
  },
  "/api/v0/profile-assets/upload-intents/{intentId}": {
    post: {
      operationId: "completeProfileAssetUploadIntent",
      tags: ["Assets"],
      summary: "Complete a profile asset upload intent",
      description:
        "Uploads a multipart image on the compatibility path, completes an already-staged direct upload with an empty request, or triggers the server-side source import for a sourceUrl intent. Send the one-time x-vrdex-upload-token value returned by the upload-intent creation endpoint. Do not send bearer credentials on this transport.",
      requestParams: {
        path: ProfileAssetUploadIntentPathParamsSchema,
        header: ProfileAssetUploadTokenHeaderSchema,
      },
      requestBody: {
        required: false,
        content: {
          "multipart/form-data": {
            schema: {
              type: "object",
              required: ["file"],
              properties: {
                file: binaryBodySchema,
              },
            },
          },
        },
      },
      responses: {
        "200": {
          description: "Completed profile media upload result.",
          content: jsonContent(ApiProfileAssetUploadIntentCompleteResponseSchema),
        },
        "400": {
          description: "The upload body or source import was invalid.",
          content: jsonContent(ApiProfileAssetUploadErrorResponseSchema),
        },
        "403": {
          description: "The one-time upload token was missing.",
          content: jsonContent(ApiProfileAssetUploadErrorResponseSchema),
        },
        "404": {
          description: "The upload intent was not found, has expired, or the upload token was invalid.",
          content: jsonContent(ApiProfileAssetUploadErrorResponseSchema),
        },
        "409": {
          description: "The upload intent is already being processed.",
          content: jsonContent(ApiProfileAssetUploadErrorResponseSchema),
        },
        "501": {
          description: "Profile asset storage is not configured for this deployment.",
          content: jsonContent(ApiProfileAssetUploadErrorResponseSchema),
        },
      },
    },
  },
  "/api/v0/profile-assets/upload-intents/{intentId}/direct-upload": {
    post: {
      operationId: "createProfileAssetDirectUploadTarget",
      tags: ["Assets"],
      summary: "Create a direct profile-media upload target",
      description:
        "Returns a short-lived private object-storage form target bound to the upload intent's object key, declared content type, and exact byte size. Upload the source with the returned form fields, then complete the upload intent. Do not send bearer credentials on this transport.",
      requestParams: {
        path: ProfileAssetUploadIntentPathParamsSchema,
        header: ProfileAssetUploadTokenHeaderSchema,
      },
      responses: {
        "200": {
          description: "Short-lived direct upload target.",
          content: jsonContent(ApiProfileAssetDirectUploadTargetResponseSchema),
        },
        "403": {
          description: "The one-time upload token was missing.",
          content: jsonContent(ApiProfileAssetUploadErrorResponseSchema),
        },
        "404": {
          description: "The upload intent was not found, expired, already used, or the token was invalid.",
          content: jsonContent(ApiProfileAssetUploadErrorResponseSchema),
        },
        "501": {
          description: "Direct upload or profile asset storage is not configured for this deployment.",
          content: jsonContent(ApiProfileAssetUploadErrorResponseSchema),
        },
      },
    },
  },
  "/api/v0/profile-assets/upload-intents/probe": {
    get: {
      operationId: "probeProfileAssetUploadStorage",
      tags: ["Assets"],
      summary: "Probe profile asset upload storage",
      description: "Returns deployment health for the profile asset upload storage backend.",
      security: optionalPublicReadSecurity,
      responses: {
        "200": {
          description: "Profile asset storage is configured and reachable.",
          content: jsonContent(ApiProfileAssetStorageProbeResponseSchema),
        },
        "501": {
          description: "Profile asset storage is not configured for this deployment.",
          content: jsonContent(ApiProfileAssetStorageProbeResponseSchema),
        },
        "503": {
          description: "Profile asset storage is configured but temporarily unreachable.",
          content: jsonContent(ApiProfileAssetStorageProbeResponseSchema),
        },
        "400": publicReadProblemResponses["400"],
        "401": problemResponse("An optional bearer credential was supplied but is invalid."),
        "403": problemResponse("The supplied bearer credential lacks public:read scope."),
        "429": publicReadProblemResponses["429"],
        "500": problemResponse("Bearer verification or API rate limiting is unavailable."),
      },
    },
  },
} satisfies NonNullable<ZodOpenApiObject["paths"]>;
