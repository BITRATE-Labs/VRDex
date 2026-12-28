import * as z from "zod/v4";
import { ProfileTypeSchema } from "./schemas.common";
import { absoluteUrl, safeHttpUrl, slug, timestampMs } from "./schemas.primitives";

export const ProfileAssetPlacementSchema = z
  .enum(["profile_image", "banner", "primary_logo", "additional_logo", "gallery", "featured"])
  .meta({ description: "Profile media-kit placement to apply after upload completion." });

export const ProfileAssetMimeTypeSchema = z
  .enum(["image/png", "image/svg+xml", "image/jpeg", "image/webp"])
  .meta({ description: "Supported profile media upload MIME type." });

export const ApiProfileAssetUploadIntentCreateRequestSchema = z
  .object({
    originalFileName: z.string().min(1).max(180).optional(),
    sourceUrl: absoluteUrl.optional(),
    mimeType: ProfileAssetMimeTypeSchema,
    byteSize: z.number().int().positive().max(12 * 1024 * 1024).optional(),
    label: z.string().max(80).optional(),
    caption: z.string().max(240).optional(),
    altText: z.string().max(180).optional(),
    credit: z.string().max(120).optional(),
    creditUrl: safeHttpUrl.optional(),
    placements: z.array(ProfileAssetPlacementSchema).max(8).optional(),
    position: z.number().int().nonnegative().optional(),
  })
  .refine((value) => value.originalFileName !== undefined || value.sourceUrl !== undefined, {
    message: "Send originalFileName for direct uploads or sourceUrl for server-side imports.",
  })
  .superRefine((value, context) => {
    if (
      value.originalFileName !== undefined &&
      value.sourceUrl === undefined &&
      value.byteSize === undefined
    ) {
      context.addIssue({
        code: "custom",
        message: "File uploads require byteSize.",
        path: ["byteSize"],
      });
    }
    const placements = value.placements ?? [];
    if (placements.includes("featured") && !placements.includes("gallery")) {
      context.addIssue({
        code: "custom",
        message: "Featured media must also be a gallery item.",
        path: ["placements"],
      });
    }
    if (
      placements.some((placement) => placement === "gallery" || placement === "featured") &&
      !value.label?.trim()
    ) {
      context.addIssue({
        code: "custom",
        message: "Gallery images require a title.",
        path: ["placements"],
      });
    }
  })
  .meta({
    description:
      "Create a one-time profile media upload intent for a claimed profile owned by the current authenticated API user. Gallery placement requires a nonblank label; featured placement also requires gallery.",
    id: "ApiProfileAssetUploadIntentCreateRequest",
  });

export const ApiProfileAssetUploadIntentCreateResponseSchema = z
  .object({
    profileId: z.string().min(1),
    slug,
    profileType: ProfileTypeSchema,
    profilePath: z.string().min(1),
    intentId: z.string().min(1),
    uploadToken: z.string().min(1),
    uploadUrl: z.string().min(1),
    directUploadUrl: z.string().min(1).optional(),
    uploadTokenHeader: z.literal("x-vrdex-upload-token"),
    expiresAt: timestampMs,
  })
  .meta({
    description:
      "One-time upload target and upload-token header for profile media. The token is only valid for this upload intent.",
    id: "ApiProfileAssetUploadIntentCreateResponse",
  });

export const ProfileAssetUploadIntentPathParamsSchema = z
  .object({
    intentId: z.string().min(1).meta({ description: "Profile asset upload intent id." }),
  })
  .meta({ description: "Profile asset upload intent path parameters." });

export const ProfileAssetUploadTokenHeaderSchema = z
  .object({
    "x-vrdex-upload-token": z.string().min(1).meta({
      description: "One-time upload token returned by the profile asset upload-intent creation endpoint.",
    }),
  })
  .meta({ description: "Profile asset upload-token header." });

export const ApiProfileAssetDirectUploadTargetResponseSchema = z
  .object({
    url: z.url(),
    fields: z.record(z.string(), z.string()),
    expiresAt: timestampMs,
  })
  .meta({
    description:
      "Short-lived private object-storage form target for one exact profile-media source upload.",
    id: "ApiProfileAssetDirectUploadTargetResponse",
  });

export const ApiProfileAssetUploadIntentCompleteResponseSchema = z
  .object({
    intentId: z.string().min(1),
    storageKey: z.string().min(1),
    mimeType: ProfileAssetMimeTypeSchema,
    byteSize: z.number().int().positive().max(12 * 1024 * 1024),
    assetIds: z.array(z.string().min(1)),
  })
  .meta({
    description:
      "Completed profile media upload result. API-created targeted intents include attached asset ids; untargeted submission intents return an empty assetIds array.",
    id: "ApiProfileAssetUploadIntentCompleteResponse",
  });

export const ApiProfileAssetUploadErrorResponseSchema = z
  .object({
    error: z.string().min(1),
  })
  .meta({
    description: "Profile asset upload transport error response.",
    id: "ApiProfileAssetUploadErrorResponse",
  });

export const ApiProfileAssetStorageProbeResponseSchema = z
  .object({
    checkedAt: z.string().min(1),
    configured: z.boolean(),
    storageReachable: z.boolean(),
  })
  .meta({
    description: "Profile asset storage probe result.",
    id: "ApiProfileAssetStorageProbeResponse",
  });
