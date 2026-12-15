import { defineTable } from "convex/server";
import { v } from "convex/values";

// A venue authorizes one permanent channel per community. A discontinued
// channel keeps its slot and code so old worlds can never point at a new club.
export const printCount = 13;
export const slotCount = 8;
export const print = v.union(v.null(), v.id("eventPosterArtwork"));
export const artworkGrant = v.object({
  artworkId: v.id("eventPosterArtwork"),
  sha256: v.string(),
  width: v.number(),
  height: v.number(),
});

export const worldDisplayConnections = defineTable({
  display: v.string(),
  slot: v.number(),
  code: v.string(),
  name: v.string(),
  communityProfileId: v.id("profiles"),
  enabled: v.boolean(),
  mirrorApproved: v.boolean(),
  shareOnPages: v.optional(v.boolean()),
  grants: v.array(artworkGrant),
  lineups: v.boolean(),
  prints: v.array(print),
  version: v.number(),
  updatedAt: v.number(),
}).index("by_display_slot", ["display", "slot"])
  .index("by_community_enabled", ["communityProfileId", "enabled"]);
