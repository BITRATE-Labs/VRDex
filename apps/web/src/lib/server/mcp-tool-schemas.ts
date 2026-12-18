import {
  ApiEventCreateRequestSchema,
  ApiEventUpdateRequestSchema,
  ApiEventWriteResponseSchema,
  ApiMeProfilesResponseSchema,
  ApiProfileSubmitRequestSchema,
  ApiProfileUpdateRequestSchema,
  ApiProfileWriteResponseSchema,
  ProfileAssetPlacementSchema,
  normalizeMcpContributionSourceUrl,
  PublicEventSchema,
  PublicProfileSchema,
  z,
} from "@vrdex/api-contracts";

export const mcpSearchTypes = ["all", "person", "community", "profile", "world", "event"] as const;

export const mcpDocumentIdSchema = z.string().min(1).max(260);
export const mcpSlugSchema = z.string().min(1).max(160);
export const mcpLimitSchema = z.number().int().min(1);
const mcpIdempotencyKeySchema = z.string().trim().min(8).max(128);
const mcpMediaVersionSchema = z.string().regex(/^[a-f0-9]{64}$/u);
function isCredentialFreeHttpUrl(value: string) {
  try {
    const url = new URL(value);

    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password;
  } catch {
    return false;
  }
}
const mcpProfileMediaCreditUrlSchema = z
  .string()
  .url()
  .max(2_048)
  .refine(isCredentialFreeHttpUrl, {
    message: "Credit URL must use HTTP or HTTPS without embedded credentials.",
  });
function isSafeMcpProfileMediaSourceUrl(value: string) {
  try {
    const url = new URL(value);

    return (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.port &&
      !url.search &&
      !url.hash
    );
  } catch {
    return false;
  }
}
const mcpProfileMediaMetadataSchema = z.object({
  label: z.string().max(80).nullable().optional(),
  caption: z.string().max(240).nullable().optional(),
  altText: z.string().max(180).nullable().optional(),
  credit: z.string().max(120).nullable().optional(),
  creditUrl: mcpProfileMediaCreditUrlSchema.nullable().optional(),
}).refine((value) => Object.keys(value).length > 0, {
  message: "Metadata must include at least one field.",
});
const mcpProfileMediaAddInputSchema = z.object({
  operation: z.literal("add_from_url"),
  slug: mcpSlugSchema,
  expectedMediaVersion: mcpMediaVersionSchema,
  idempotencyKey: mcpIdempotencyKeySchema,
  sourceUrl: z.string().url().max(2_048).refine(isSafeMcpProfileMediaSourceUrl, {
    message: "Source URL must be public HTTPS without credentials, a custom port, query parameters, or a fragment.",
  }),
  metadata: z.object({
    label: z.string().max(80).optional(),
    caption: z.string().max(240).optional(),
    altText: z.string().max(180).optional(),
    credit: z.string().max(120).optional(),
    creditUrl: mcpProfileMediaCreditUrlSchema.optional(),
  }).optional(),
  placements: z.array(ProfileAssetPlacementSchema).min(1).max(6),
}).superRefine((value, context) => {
  if (new Set(value.placements).size !== value.placements.length) {
    context.addIssue({
      code: "custom",
      message: "Profile media placements must be unique.",
      path: ["placements"],
    });
  }
  if (value.placements.includes("featured") && !value.placements.includes("gallery")) {
    context.addIssue({
      code: "custom",
      message: "Featured media must also be a gallery item.",
      path: ["placements"],
    });
  }
  if (value.placements.includes("gallery") && !value.metadata?.label?.trim()) {
    context.addIssue({
      code: "custom",
      message: "Gallery images require a title.",
      path: ["metadata", "label"],
    });
  }
});
const mcpProfileMediaUpdateInputSchema = z.object({
  operation: z.literal("update"),
  slug: mcpSlugSchema,
  expectedMediaVersion: mcpMediaVersionSchema,
  asset: z.object({
    assetId: z.string().min(1),
    metadata: mcpProfileMediaMetadataSchema.optional(),
    placements: z.array(ProfileAssetPlacementSchema).max(6).optional(),
    state: z.enum(["active", "deleted"]).optional(),
  }).refine(
    (value) =>
      value.metadata !== undefined ||
      value.placements !== undefined ||
      value.state !== undefined,
    { message: "Asset update must include metadata, placements, or state." },
  ).optional(),
  galleryOrder: z.array(z.string().min(1)).max(12).optional(),
  additionalLogoOrder: z.array(z.string().min(1)).max(12).optional(),
}).refine(
  (value) =>
    value.asset !== undefined ||
    value.galleryOrder !== undefined ||
    value.additionalLogoOrder !== undefined,
  { message: "Profile media update must include at least one change." },
);
export const mcpProfileMediaManageInputSchema = z.discriminatedUnion("operation", [
  mcpProfileMediaAddInputSchema,
  mcpProfileMediaUpdateInputSchema,
]);
const mcpOwnedProfileMediaSchema = z.object({
  profileId: z.string().min(1),
  profileType: z.enum(["person", "community"]),
  slug: mcpSlugSchema,
  displayName: z.string().min(1),
  mediaVersion: mcpMediaVersionSchema,
  activePublicAssetCount: z.number().int().nonnegative(),
  assets: z.array(z.object({
    assetId: z.string().min(1),
    state: z.enum(["active", "deleted"]),
    source: z.enum([
      "owner_authored",
      "community_submitted",
      "partner_provided",
      "moderator",
      "import",
      "concierge",
    ]),
    label: z.string().optional(),
    caption: z.string().optional(),
    altText: z.string().optional(),
    credit: z.string().optional(),
    creditUrl: z.string().url().optional(),
    mimeType: z.string().min(1),
    byteSize: z.number().int().positive(),
    downloadMimeType: z.string().min(1).optional(),
    downloadByteSize: z.number().int().positive().optional(),
    sourcePreserved: z.boolean(),
    width: z.number().positive().optional(),
    height: z.number().positive().optional(),
    placements: z.array(z.object({
      placement: ProfileAssetPlacementSchema,
      position: z.number().int().nonnegative(),
    })),
  })),
});
export const mcpOwnedProfilesResponseSchema = ApiMeProfilesResponseSchema.extend({
  media: mcpOwnedProfileMediaSchema.optional(),
});
export const mcpProfileMediaManageResultSchema = z.object({
  operation: z.enum(["add_from_url", "update"]),
  assetIds: z.array(z.string().min(1)).optional(),
  media: mcpOwnedProfileMediaSchema,
});
const mcpProfileMediaSubmissionStatusSchema = z.enum([
  "upload_pending",
  "submitted",
  "under_review",
  "approved",
  "rejected",
  "withdrawn",
  "superseded",
]);
const mcpProfileMediaSubmissionSchema = z.object({
  submissionId: z.string().min(1),
  profileSlug: mcpSlugSchema,
  profileDisplayName: z.string().min(1),
  requestedPlacement: z.enum(["profile_image", "primary_logo", "gallery"]),
  status: mcpProfileMediaSubmissionStatusSchema,
  publicDisposition: z.string().optional(),
  approvedAssetId: z.string().min(1).optional(),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
});
export const mcpProfileMediaSubmitInputSchema = z.object({
  slug: mcpSlugSchema,
  sourceUrl: z.string().url().max(2_048).refine((value) => normalizeMcpContributionSourceUrl(value) !== null, {
    message: "Unsupported source URL.",
  }).describe("Image URL"),
  credit: z.string().trim().min(1).max(120),
  creditUrl: mcpProfileMediaCreditUrlSchema.optional(),
  label: z.string().max(80).optional(),
  altText: z.string().max(180).optional(),
  contributorNote: z.string().max(500).optional(),
  expectedUpdatedAt: z.number().int().nonnegative(),
  idempotencyKey: mcpIdempotencyKeySchema,
}).strict();
export const mcpProfileMediaSubmitResultSchema = z.object({
  operation: z.literal("submit"),
  replayed: z.boolean(),
  submission: mcpProfileMediaSubmissionSchema.extend({
    requestedPlacement: z.enum(["profile_image", "gallery"]),
  }),
});
export const ownSubmissionPageInput = z.strictObject({
  cursor: z.string().max(8192).nullable().default(null),
  limit: z.number().int().min(1).max(40).default(20),
  status: z.enum([
  "upload_pending",
  "submitted",
  "under_review",
  "approved",
  "rejected",
  "withdrawn",
  "superseded",
])
    .optional(),
  batchId: z.string().max(200).optional(),
});
export const mcpMyMediaSubmissionsResultSchema = z.object({
  continueCursor: z.string().optional(),
  isDone: z.boolean().optional(),
  submissions: z.array(mcpProfileMediaSubmissionSchema.passthrough()).max(40),
});
export const mcpEventUpdateInputSchema = z.object({
  idempotencyKey: mcpIdempotencyKeySchema,
  slug: mcpSlugSchema.describe("Current public event code."),
  update: ApiEventUpdateRequestSchema,
});
export const mcpEventCreateInputSchema = ApiEventCreateRequestSchema.extend({
  idempotencyKey: mcpIdempotencyKeySchema,
});
export const mcpProfileUpdateInputSchema = z.object({
  idempotencyKey: mcpIdempotencyKeySchema,
  slug: mcpSlugSchema.describe("Current public profile slug."),
  update: ApiProfileUpdateRequestSchema,
});
export const mcpProfileSubmitInputSchema = ApiProfileSubmitRequestSchema.extend({
  idempotencyKey: mcpIdempotencyKeySchema,
});
export const mcpProfileWriteResultSchema = ApiProfileWriteResponseSchema.extend({
  canonicalUrl: z.string().url(),
  // Absent exactly when the saved profile has no public surface. An owner may
  // edit a draft or opted-out profile, and that write succeeded; there is simply
  // nothing to read back.
  profile: PublicProfileSchema.optional(),
}).meta({
  description: "Accepted profile write plus the normalized public profile read back from VRDex.",
  id: "HostedMcpProfileWriteResult",
});
export const mcpEventWriteResultSchema = ApiEventWriteResponseSchema.extend({
  canonicalUrl: z.string().url(),
  event: PublicEventSchema,
}).meta({
  description: "Accepted event write plus the normalized public event read back from VRDex.",
  id: "HostedMcpEventWriteResult",
});
