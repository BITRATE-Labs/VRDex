import { analyticsPreference } from "./_analyticsPreference";
import { destinationGroupMetadataValidator } from "./_profileLinkDestination";
import {
  creationSource,
  linkSource,
  platformCompatibility,
  publicationState,
  sharedProfileFields,
  sourceType,
  worldCreatorRole,
  worldLinkType,
  worldVisibilityStatus,
} from "./schema.fields";
import { defineTable } from "convex/server";
import { v } from "convex/values";

export const profileTables = {
  profileLinkDestinationReferences: defineTable({ key: v.string(), profileId: v.id("profiles") })
    .index("by_key_profile", ["key", "profileId"])
    .index("by_profile", ["profileId"]),
  profileLinkDestinations: defineTable({
    groupMetadata: v.optional(destinationGroupMetadataValidator),
    key: v.string(),
    kind: v.union(v.literal("vrchat_user"), v.literal("vrchat_group"), v.literal("discord_guild")),
    locator: v.string(),
    provider: v.union(v.literal("vrchat"), v.literal("discord")),
    status: v.union(v.literal("pending"), v.literal("resolved"), v.literal("invalid"), v.literal("unavailable")),
    entityId: v.optional(v.string()),
    name: v.optional(v.string()),
    artworkSourceUrl: v.optional(v.string()),
    bannerSourceUrl: v.optional(v.string()),
    artworkType: v.optional(
      v.union(v.literal("profile_picture"), v.literal("user_icon"), v.literal("group_icon"), v.literal("server_icon")),
    ),
    observedAt: v.optional(v.number()),
    workDueAt: v.optional(v.number()),
    retryEligibleAt: v.optional(v.number()),
    nextAttemptAt: v.optional(v.number()),
    lastReferencedAt: v.optional(v.number()),
    leaseToken: v.optional(v.string()),
    leaseExpiresAt: v.optional(v.number()),
    leaseWorker: v.optional(
      v.object({ collectorAccountId: v.string(), workerId: v.string(), workerKeyHash: v.string() }),
    ),
  })
    .index("by_key", ["key"])
    .index("by_provider_workDueAt", ["provider", "workDueAt"])
    .index("by_provider_nextAttemptAt", ["provider", "nextAttemptAt"])
    .index("by_lastReferencedAt", ["lastReferencedAt"]),
  profileLinkDestinationBudgets: defineTable({
    provider: v.literal("discord"),
    nextAllowedAt: v.number(),
    dispatcherToken: v.optional(v.string()),
    dispatcherId: v.optional(v.id("_scheduled_functions")),
    dispatcherDueAt: v.optional(v.number()),
  }).index("by_provider", ["provider"]),
  profileLinkDestinationSweep: defineTable({ cursor: v.union(v.string(), v.null()) }),
  // Clerk owns authentication and sessions. `users` stays the VRDex identity
  // spine that every other table's `v.id("users")` points at; `clerkUserId` is
  // the only link back to the auth provider.
  //
  // Required, as the second half of a two-phase change that is now complete:
  // both first-party deployments hold zero rows created under Convex Auth. It
  // was `v.optional(v.string())` until then, because a required field would have
  // made schema validation reject those rows on the very first deploy — before
  // the functions that could clean them up were installed.
  //
  // That cuts both ways now. **This revision cannot be deployed onto a database
  // that still holds legacy rows**, and the migrations that would fix one are
  // deleted here too. `docs/backend/auth-sessions.md` pins the staged revision
  // to deploy first and gives the sequence.
  adminModeActivations: defineTable({
    userId: v.id("users"),
    sessionId: v.string(),
    grantId: v.id("accountFeatureGrants"),
    startedAt: v.number(),
    expiresAt: v.number(),
    endedAt: v.optional(v.number()),
  }).index("by_user_session_ended", ["userId", "sessionId", "endedAt"]),
  users: defineTable({
    clerkUserId: v.string(),
    eventOwnerMode: v.optional(
      v.object({
        communityProfileId: v.id("profiles"),
        expiresAt: v.number(),
      }),
    ),
    name: v.optional(v.string()),
    image: v.optional(v.string()),
    email: v.optional(v.string()),
    emailVerificationTime: v.optional(v.number()),
    phone: v.optional(v.string()),
    phoneVerificationTime: v.optional(v.number()),
    defaultEventTimezone: v.optional(v.string()),
    analyticsPreference: v.optional(analyticsPreference),
    analyticsId: v.optional(v.string()),
  })
    .index("clerkUserId", ["clerkUserId"])
    .index("email", ["email"])
    .index("phone", ["phone"]),
  analyticsDeletionRequests: defineTable({
    ownerUserId: v.id("users"),
    analyticsId: v.string(),
    requestedAt: v.number(),
    state: v.literal("blocked_authorization"),
  })
    .index("by_analyticsId", ["analyticsId"])
    .index("by_state", ["state"]),
  profiles: defineTable(
    v.union(
      v.object({
        ...sharedProfileFields,
        profileType: v.literal("person"),
        person: v.object({
          pronouns: v.optional(v.string()),
          roleTags: v.array(v.string()),
        }),
      }),
      v.object({
        ...sharedProfileFields,
        profileType: v.literal("community"),
        community: v.object({
          subtype: v.optional(v.string()),
          categoryTags: v.array(v.string()),
        }),
      }),
    ),
  )
    .index("by_slug", ["slug"])
    .index("by_profileType_publicationState", ["profileType", "publicationState"])
    .index("by_publicationState_claimState", ["publicationState", "claimState"])
    .index("by_publicSurfacingState_publicationState", ["publicSurfacingState", "publicationState"])
    .index("by_sourceSubmitterTokenIdentifier", ["sourceAttribution.submitter.tokenIdentifier"])
    .index("by_claimState_profileType", ["claimState", "profileType"])
    .index("by_creationSource_claimState", ["creationSource", "claimState"])
    .index("by_profileType_sortName", ["profileType", "sortName"]),
};

export const worldTables = {
  worlds: defineTable({
    slug: v.string(),
    displayName: v.string(),
    sortName: v.string(),
    tags: v.array(v.string()),
    summary: v.optional(v.string()),
    description: v.optional(v.string()),
    vrchatWorldId: v.optional(v.string()),
    canonicalVrchatWorldUrl: v.optional(v.string()),
    sourceUrl: v.optional(v.string()),
    visibilityStatus: worldVisibilityStatus,
    platformCompatibility: v.array(platformCompatibility),
    heroImageUrl: v.optional(v.string()),
    media: v.array(
      v.object({
        kind: v.union(v.literal("image"), v.literal("video"), v.literal("link")),
        url: v.string(),
        label: v.optional(v.string()),
        credit: v.optional(v.string()),
      }),
    ),
    creatorAttributions: v.array(
      v.object({
        role: worldCreatorRole,
        displayName: v.string(),
        profileId: v.optional(v.id("profiles")),
        profileSlug: v.optional(v.string()),
        profileType: v.optional(v.union(v.literal("person"), v.literal("community"))),
        sourceLabel: v.optional(v.string()),
      }),
    ),
    outboundLinks: v.array(
      v.object({
        type: worldLinkType,
        label: v.string(),
        url: v.string(),
        source: linkSource,
      }),
    ),
    publicationState,
    creationSource,
    sourceAttribution: v.optional(
      v.object({
        sourceType,
        label: v.string(),
        url: v.optional(v.string()),
        submittedAt: v.optional(v.number()),
        confirmedAt: v.optional(v.number()),
      }),
    ),
    publishedAt: v.optional(v.number()),
    updatedAt: v.number(),
  })
    .index("by_slug", ["slug"])
    .index("by_vrchatWorldId", ["vrchatWorldId"])
    .index("by_publicationState_sortName", ["publicationState", "sortName"]),
};
