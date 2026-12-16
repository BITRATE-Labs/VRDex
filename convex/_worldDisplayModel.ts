import { defineTable } from "convex/server";
import { v } from "convex/values";

// A venue authorizes one permanent channel per community. A discontinued
// channel keeps its slot and code so old worlds can never point at a new club.
export const printCount = 13;
export const slotCount = 8;
export const print = v.union(v.null(), v.id("eventPosterArtwork"), v.id("worldDisplayPosters"));

// Only the normalized derivative is stored. A pending or abandoned selection
// has a deadline. A saved selection lives exactly as long as the reference.
export const worldDisplayPosters = defineTable({
  channelId: v.id("worldDisplayConnections"),
  subject: v.string(),
  eventId: v.optional(v.id("events")),
  sourceUrl: v.optional(v.string()),
  nativeHash: v.optional(v.string()),
  image: v.optional(v.object({
    sha256: v.string(), width: v.number(), height: v.number(),
  })),
  state: v.union(v.literal("pending"), v.literal("ready"), v.literal("selected"), v.literal("retired")),
  cleanupAt: v.optional(v.number()),
}).index("by_channel", ["channelId"]).index("by_cleanup", ["cleanupAt"]);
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
  sharePostersOnPages: v.optional(v.boolean()),
  pagesRefreshJob: v.optional(v.id("_scheduled_functions")),
  grants: v.array(artworkGrant),
  lineups: v.boolean(),
  prints: v.array(print),
  version: v.number(),
  updatedAt: v.number(),
}).index("by_display_slot", ["display", "slot"])
  .index("by_community_enabled", ["communityProfileId", "enabled"]);
