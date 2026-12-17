import { v } from "convex/values";

export const newProfileIdentity = {
  displayName: v.string(),
  aliases: v.optional(v.array(v.string())),
  tags: v.optional(v.array(v.string())),
};

export const newPersonDetails = v.optional(
  v.object({
    roleTags: v.optional(v.array(v.string())),
  }),
);

export const newCommunityDetails = v.optional(
  v.object({
    subtype: v.optional(v.string()),
    categoryTags: v.optional(v.array(v.string())),
  }),
);
