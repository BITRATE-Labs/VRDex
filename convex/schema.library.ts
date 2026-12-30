import { defineTable } from "convex/server";
import { v } from "convex/values";

import { entryFields } from "./_libraryEntry";
import { coverFields, groupLinks } from "./_libraryGroups";

export const libraryTables = {
  libraryChanges: defineTable({
    ownerId: v.id("users"),
    version: v.number(),
    changes: v.array(v.object({ key: v.string(), version: v.number() })),
  }).index("by_owner", ["ownerId"]),
  libraryItems: defineTable({
    ownerId: v.id("users"),
    entry: entryFields,
    revision: v.number(),
    updatedAt: v.number(),
  }).index("by_owner_key", ["ownerId", "entry.key"]),
  libraryLayouts: defineTable({
    ownerId: v.id("users"),
    groups: v.array(groupLinks),
    itemKeys: v.optional(v.array(v.string())),
    revision: v.number(),
  }).index("by_owner", ["ownerId"]),
  libraryCovers: defineTable({
    ownerId: v.id("users"),
    ...coverFields.fields,
  }).index("by_owner_key", ["ownerId", "key"]),
};
