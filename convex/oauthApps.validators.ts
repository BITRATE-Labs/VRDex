import { v } from "convex/values";
export const applicationMetadataFields = {
  displayName: v.string(),
  description: v.optional(v.string()),
  logoUrl: v.optional(v.string()),
  docsUrl: v.optional(v.string()),
  privacyUrl: v.optional(v.string()),
  termsUrl: v.optional(v.string()),
  redirectUris: v.array(v.string()),
};
