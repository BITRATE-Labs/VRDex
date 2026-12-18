import { v } from "convex/values";
export const profileAssetUploadIntentId = v.id("profileAssetUploadIntents");

export const uploadClaimArgs = {
  intentId: profileAssetUploadIntentId,
  uploadToken: v.string(),
  processingToken: v.string(),
};
export const importLeaseArgs = {
  intentId: profileAssetUploadIntentId,
  processingToken: v.string(),
};

export const mediaFormatFields = {
  mimeType: v.string(),
  byteSize: v.number(),
};
export const mediaVariantFields = {
  sourceMimeType: v.optional(v.string()),
  sourceByteSize: v.optional(v.number()),
  sourceContentSha256: v.optional(v.string()),
  downloadMimeType: v.optional(v.string()),
  downloadByteSize: v.optional(v.number()),
  downloadContentSha256: v.optional(v.string()),
};
export const mediaContentFields = {
  contentSha256: v.optional(v.string()),
  width: v.optional(v.number()),
  height: v.optional(v.number()),
};
export const mediaDescriptionFields = {
  label: v.optional(v.string()),
  caption: v.optional(v.string()),
  altText: v.optional(v.string()),
  credit: v.optional(v.string()),
  creditUrl: v.optional(v.string()),
};
export const finalizedMediaFields = {
  ...mediaFormatFields,
  ...mediaVariantFields,
  ...mediaContentFields,
};
export const submissionSourceFields = {
  sourceUrl: v.optional(v.string()),
  sourceKind: v.optional(v.union(v.literal("url"), v.literal("local"))),
  sourceDescription: v.optional(v.string()),
  label: v.optional(v.string()),
  altText: v.optional(v.string()),
  credit: v.string(),
  creditUrl: v.optional(v.string()),
  contributorNote: v.optional(v.string()),
};
