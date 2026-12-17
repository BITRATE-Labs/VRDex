import * as z from "zod/v4";
import {
  ProfileTypeSchema,
  PublicClaimStateSchema,
  PublicGenreSchema,
  PublicOutboundLinkSchema,
  SourceSummarySchema,
  TrustLabelSchema,
} from "./schemas.common";
import { absoluteOrRootRelativeUrl, absoluteUrl, safeHttpUrl, slug, timestampMs } from "./schemas.primitives";
import { PublicCommunityTelemetrySchema, PublicGroupMembershipSchema } from "./schemas.telemetry";

export const PublicProfileAssetSchema = z
  .object({
    assetId: z.string().optional(),
    byteSize: z.number().int().positive().optional(),
    caption: z.string().optional(),
    altText: z.string().optional(),
    credit: z.string().optional(),
    creditUrl: safeHttpUrl.optional(),
    downloadUrl: absoluteOrRootRelativeUrl.optional(),
    detailsUrl: absoluteOrRootRelativeUrl.optional(),
    downloadByteSize: z.number().int().positive().optional(),
    downloadMimeType: z.string().optional(),
    imageUrl: absoluteOrRootRelativeUrl.optional(),
    label: z.string().optional(),
    mimeType: z.string().optional(),
    sourcePreserved: z.boolean().optional(),
  })
  .passthrough()
  .meta({ description: "A public profile media or brand asset." });

export const PublicProfileAvatarAppearanceSchema = z
  .object({
    borderColor: z.string(),
    borderEnabled: z.boolean(),
    borderSoftnessPx: z.number().int().nonnegative(),
    borderWidthPx: z.number().int().positive(),
    radiusPercent: z.number().int().min(0).max(50),
  })
  .passthrough()
  .meta({ description: "Bounded public avatar presentation hints." });

export const PublicProfileMediaKitSchema = z
  .object({
    additionalLogos: z.array(PublicProfileAssetSchema),
    assets: z.array(PublicProfileAssetSchema),
    galleryAssets: z.array(PublicProfileAssetSchema).optional(),
    avatarAppearance: PublicProfileAvatarAppearanceSchema.optional(),
    banner: PublicProfileAssetSchema.optional(),
    featuredAsset: PublicProfileAssetSchema.optional(),
    compactDisplay: z.enum(["profile_image", "logo"]).optional(),
    logoZipUrl: absoluteOrRootRelativeUrl.optional(),
    logos: z.array(PublicProfileAssetSchema),
    primaryLogo: PublicProfileAssetSchema.optional(),
    profileImage: PublicProfileAssetSchema.optional(),
  })
  .passthrough()
  .meta({ description: "Public media kit metadata for a public profile." });

export const PublicVerifiedConnectionSchema = z.object({
  assetType: z.enum(["vrchat_user", "vrchat_group"]),
  assetExternalId: z.string().regex(/^(usr|grp)_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/),
  url: absoluteUrl,
  displayName: z.string().optional(),
  verifiedAt: timestampMs.max(8_640_000_000_000_000),
  linkRole: z.enum(["primary", "secondary"]),
}).strict().refine(connection => {
  const route = connection.assetType === "vrchat_user" ? "user" : "group";
  const prefix = connection.assetType === "vrchat_user" ? "usr_" : "grp_";
  return connection.assetExternalId.startsWith(prefix) &&
    connection.url === `https://vrchat.com/home/${route}/${connection.assetExternalId}`;
}, "URL must match the asset's canonical HTTPS VRChat route.").meta({
  description: "A dated verified VRChat connection, subject to outboundLinks visibility. It does not change the profile trust label.",
  id: "PublicVerifiedConnection",
});

export type PublicVerifiedConnection = z.infer<typeof PublicVerifiedConnectionSchema>;

export const PublicProfileSchema = z
  .object({
    aliases: z.array(z.string()).optional(),
    appearance: z.unknown().optional(),
    avatarImageUrl: absoluteOrRootRelativeUrl.optional(),
    bannerImageUrl: absoluteOrRootRelativeUrl.optional(),
    bio: z.string().optional(),
    displayName: z.string().min(1),
    genres: z.array(PublicGenreSchema).optional(),
    groupMembership: PublicGroupMembershipSchema.optional(),
    hostedEvents: z.array(z.unknown()).optional(),
    /** The stable profile identity, matching `PublicEvent.id`. */
    id: z.string(),
    mediaKit: PublicProfileMediaKitSchema.optional(),
    primaryGroupUrl: z.string().url().optional(),
    outboundLinks: z.array(PublicOutboundLinkSchema).optional(),
    profileType: ProfileTypeSchema,
    slug,
    source: SourceSummarySchema.optional(),
    tags: z.array(z.string()).optional(),
    telemetry: PublicCommunityTelemetrySchema.optional(),
    trustLabel: TrustLabelSchema,
    verifiedConnections: z.array(PublicVerifiedConnectionSchema).optional(),
    upcomingEvents: z.array(z.unknown()).optional(),
    /**
     * The profile's current revision, to send back as `expectedUpdatedAt`.
     *
     * This is the read half of the write conflict check. Without it a caller had
     * no revision to pin, so two contributors correcting the same unclaimed
     * profile could only find out about each other by noticing their links gone.
     */
    updatedAt: timestampMs,
    worldCredits: z.array(z.unknown()).optional(),
  })
  .passthrough()
  .meta({
    description: "Public profile response. Unknown fields are preserved while the API is still stabilizing.",
    id: "PublicProfile",
  });

export const PublicProfileAssetsResponseSchema = z
  .object({
    assets: z.array(PublicProfileAssetSchema),
    displayName: z.string().min(1),
    mediaKit: PublicProfileMediaKitSchema.optional(),
    profileType: ProfileTypeSchema,
    slug,
  })
  .passthrough()
  .meta({
    description: "Public assets for a profile.",
    id: "PublicProfileAssetsResponse",
  });

export const PublicProfileLogosResponseSchema = z
  .object({
    additionalLogos: z.array(PublicProfileAssetSchema).optional(),
    displayName: z.string().min(1),
    logoZipUrl: absoluteOrRootRelativeUrl.optional(),
    logos: z.array(PublicProfileAssetSchema),
    primaryLogo: PublicProfileAssetSchema.optional(),
    profileType: ProfileTypeSchema,
    slug,
  })
  .passthrough()
  .meta({
    description: "Public logo assets for a profile.",
    id: "PublicProfileLogosResponse",
  });

export const PublicClaimStatusResponseSchema = z
  .object({
    claimState: PublicClaimStateSchema,
    displayName: z.string().min(1),
    profileType: ProfileTypeSchema,
    slug,
    trustLabel: TrustLabelSchema,
  })
  .passthrough()
  .meta({
    description: "Public claim and trust state for a public profile.",
    id: "PublicClaimStatusResponse",
  });

export const ProfileLinkTypeSchema = z
  .enum([
    "vrchat_profile",
    "vrcdn",
    "discord",
    "soundcloud",
    "mixcloud",
    "twitch",
    "youtube",
    "spotify",
    "bandcamp",
    "instagram",
    "linktree",
    "website",
    "gumroad",
    "jinxxy",
    "payhip",
    "woocommerce",
    "kofi",
    "patreon",
    "commissions",
    "generic_store",
    "other",
  ])
  .meta({ description: "Outbound profile link provider.", id: "ProfileLinkType" });

export const ApiProfileLinkInputSchema = z
  .object({
    type: ProfileLinkTypeSchema,
    // Deliberately not `safeHttpUrl`: a `vrcdn` link is normally pasted from the
    // player URLs VRCDN hands out, which use `rtspt://` and stream endpoints.
    // Those are resolved to the `vrcdn:<streamId>` identifier server-side, and
    // every other type is rejected there unless it is already HTTPS.
    url: z.string().min(1).max(2_048),
    label: z.string().min(1).max(120).optional(),
    labelMode: z.enum(["automatic", "custom"]).optional(),
    handle: z.string().min(1).max(160).optional(),
    presentation: z.enum(["icon", "copy"]).optional(),
  })
  .meta({
    description:
      "Outbound profile link supplied by a profile owner or a community contributor. VRDex records which, and the public profile renders the distinction.",
    id: "ApiProfileLinkInput",
  });

function profileTagList() {
  return z.array(z.string().max(32)).max(12).optional();
}

function profileDirectoryFields() {
  return {
    primaryGroupUrl: z.string().url().max(2048).nullable().optional(),
    outboundLinks: z.array(ApiProfileLinkInputSchema).max(20).optional(),
  };
}

export const ApiProfileUpdateRequestSchema = z
  .object({
    displayName: z.string().min(2).max(80).optional(),
    aliases: z.array(z.string().max(60)).max(8).optional(),
    tags: profileTagList(),
    headline: z.string().max(160).nullable().optional(),
    bio: z.string().max(600).nullable().optional(),
    region: z.string().max(80).nullable().optional(),
    timezone: z.string().max(80).nullable().optional(),
    person: z
      .object({
        pronouns: z.string().max(80).nullable().optional(),
        roleTags: profileTagList(),
      })
      .optional(),
    community: z
      .object({
        subtype: z.string().max(40).nullable().optional(),
        categoryTags: profileTagList(),
      })
      .optional(),
    ...profileDirectoryFields(),
    /**
     * The `updatedAt` the writer last read, pinning what they are editing.
     *
     * Required, not optional, and with no exemption for owning the profile.
     * `outboundLinks` replaces the whole list, so any two writers who each read
     * before either wrote silently drop the other's links -- and owning a
     * profile does not make you its only writer, since the same person can have
     * the edit form open while an agent writes through a tool. A guard the
     * caller can decline by leaving the field out is not a guard.
     *
     * Read it from the profile's `updatedAt`. A pin the profile has moved past
     * answers 409; re-read and send again.
     */
    expectedUpdatedAt: timestampMs,
  })
  .meta({
    description:
      "Update editable metadata for a profile the current authenticated API user owns, or for an unclaimed profile as a community correction.",
    id: "ApiProfileUpdateRequest",
  });

export const ApiProfileSubmitRequestSchema = z
  .object({
    profileType: ProfileTypeSchema,
    displayName: z.string().min(2).max(80),
    aliases: z.array(z.string().max(60)).max(8).optional(),
    tags: profileTagList(),
    person: z
      .object({
        roleTags: profileTagList(),
      })
      .optional(),
    community: z
      .object({
        subtype: z.string().max(40).optional(),
        categoryTags: profileTagList(),
      })
      .optional(),
    ...profileDirectoryFields(),
  })
  .meta({
    description:
      "Create an unclaimed community-sourced profile credited to the current authenticated API user.",
    id: "ApiProfileSubmitRequest",
  });

export const ApiProfileWriteResponseSchema = z
  .object({
    profileId: z.string().min(1),
    slug,
    profileType: ProfileTypeSchema,
    profilePath: z.string().min(1),
    /**
     * Whether the saved profile is readable at `profilePath`.
     *
     * False for a draft or opted-out profile its owner is entitled to edit. A
     * client that reads the profile back to confirm a write needs this to tell
     * "there is deliberately no public page" apart from "the write did not
     * surface", which otherwise look identical from a 404.
     */
    publiclyViewable: z.boolean(),
  })
  .meta({
    description: "Saved profile identifiers, public path, and whether that path is readable.",
    id: "ApiProfileWriteResponse",
  });
