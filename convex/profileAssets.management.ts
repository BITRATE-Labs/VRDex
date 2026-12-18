import { recordApiWriteAuditEvent } from "./_apiWriteAuditEvents";
import type { Doc } from "./_generated/dataModel";
import { internalMutation, mutation, type MutationCtx } from "./_generated/server";
import { requireUser } from "./_identity";
import {
  PROFILE_ASSET_MAX_ACTIVE_COUNT,
  assertProfileAssetIntentCapacity,
  assertProfileMediaVersion,
  sanitizeProfileAssetAltText,
  sanitizeProfileAssetCaption,
  sanitizeProfileAssetCredit,
  sanitizeProfileAssetCreditUrl,
  sanitizeProfileAssetLabel,
} from "./_profileAssets";
import { buildOwnedMediaInventory } from "./profileAssets.inventory";
import {
  hasOwn,
  replaceOwnedAssetPlacements,
  replaceOwnedPlacementOrder,
  requireOwnedAsset,
} from "./profileAssets.placements";
import {
  apiOwnerAuthSubject,
  assertMcpProfileAssetIntentCapacity,
  assertProfileMediaKitEnabled,
  mcpProfileAssetMetadataPatch,
  profileAssetPlacement,
  profileId,
  rejectMcpMediaMutation,
  requireMcpOwnedClaimedProfileBySlug,
  requireOwnedAppearanceProfile,
} from "./profileAssets.policy";
import { v, type ObjectType } from "convex/values";

const manageMediaArgs = {
  ownerUserId: v.id("users"),
  oauthClientId: v.string(),
  oauthTokenId: v.string(),
  requestId: v.string(),
  slug: v.string(),
  expectedMediaVersion: v.string(),
  asset: v.optional(
    v.object({
      assetId: v.id("profileAssets"),
      metadata: v.optional(mcpProfileAssetMetadataPatch),
      placements: v.optional(v.array(profileAssetPlacement)),
      state: v.optional(v.union(v.literal("active"), v.literal("deleted"))),
    }),
  ),
  galleryOrder: v.optional(v.array(v.id("profileAssets"))),
  additionalLogoOrder: v.optional(v.array(v.id("profileAssets"))),
};
type MediaChange = NonNullable<ObjectType<typeof manageMediaArgs>["asset"]>;

async function requireManageableAsset(ctx: MutationCtx, profile: Doc<"profiles">, change: MediaChange) {
  const asset = await ctx.db.get(change.assetId);

  if (
    asset === null ||
    asset.profileId !== profile._id ||
    asset.visibility !== "public" ||
    asset.retiredAt !== undefined ||
    asset.moderatorSuppressedAt !== undefined
  ) {
    rejectMcpMediaMutation("Profile media item was not found.");
  }
  if (change.state === "deleted" && change.placements !== undefined) {
    rejectMcpMediaMutation("Delete media and change placements in separate updates.");
  }
  return asset;
}

async function updateAssetMetadata(
  ctx: MutationCtx,
  asset: Doc<"profileAssets">,
  metadata: NonNullable<MediaChange["metadata"]>,
  now: number,
) {
  const patch: Partial<Pick<Doc<"profileAssets">, "label" | "caption" | "altText" | "credit" | "creditUrl">> & {
    updatedAt: number;
  } = { updatedAt: now };

  if (hasOwn(metadata, "label")) {
    patch.label = sanitizeProfileAssetLabel(metadata.label ?? undefined);
  }
  if (hasOwn(metadata, "caption")) {
    patch.caption = sanitizeProfileAssetCaption(metadata.caption ?? undefined);
  }
  if (hasOwn(metadata, "altText")) {
    patch.altText = sanitizeProfileAssetAltText(metadata.altText ?? undefined);
  }
  if (hasOwn(metadata, "credit")) {
    patch.credit = sanitizeProfileAssetCredit(metadata.credit ?? undefined);
  }
  if (hasOwn(metadata, "creditUrl")) {
    patch.creditUrl = sanitizeProfileAssetCreditUrl(metadata.creditUrl ?? undefined);
  }
  await ctx.db.patch(asset._id, patch);
}

async function restoreGalleryPlacement(
  ctx: MutationCtx,
  profile: Doc<"profiles">,
  asset: Doc<"profileAssets">,
  assetPlacements: Doc<"profileAssetPlacements">[],
  wasGalleryAsset: boolean,
  now: number,
) {
  const hasActiveGalleryPlacement = assetPlacements.some(
    (placement) => placement.placement === "gallery" && placement.state === "active",
  );
  if (wasGalleryAsset && !hasActiveGalleryPlacement) {
    const activeGallery = await ctx.db
      .query("profileAssetPlacements")
      .withIndex("by_profileId_placement_state_position", (query) =>
        query.eq("profileId", profile._id).eq("placement", "gallery").eq("state", "active"),
      )
      .collect();
    const nextPosition = activeGallery.reduce((position, placement) => Math.max(position, placement.position + 1), 0);
    await ctx.db.insert("profileAssetPlacements", {
      profileId: profile._id,
      assetId: asset._id,
      placement: "gallery",
      position: nextPosition,
      state: "active",
      updatedAt: now,
    });
  }
}

async function reactivateManagedAsset(
  ctx: MutationCtx,
  profile: Doc<"profiles">,
  currentAsset: Doc<"profileAssets">,
  now: number,
) {
  await assertMcpProfileAssetIntentCapacity(ctx.db, profile._id, now);
  const placements = await ctx.db
    .query("profileAssetPlacements")
    .withIndex("by_assetId", (query) => query.eq("assetId", currentAsset._id))
    .collect();
  const wasGalleryAsset = placements.some((placement) => placement.placement === "gallery");
  if (wasGalleryAsset && sanitizeProfileAssetLabel(currentAsset.label) === undefined) {
    rejectMcpMediaMutation("Gallery images require a title.");
  }
  await ctx.db.patch(currentAsset._id, {
    state: "active",
    deletedAt: undefined,
    updatedAt: now,
  });
  await restoreGalleryPlacement(ctx, profile, currentAsset, placements, wasGalleryAsset, now);
}

async function manageOwnedAsset(
  ctx: MutationCtx,
  profile: Doc<"profiles">,
  change: MediaChange,
  ownerUserId: Doc<"users">["_id"],
  now: number,
) {
  const asset = await requireManageableAsset(ctx, profile, change);
  if (change.metadata !== undefined) await updateAssetMetadata(ctx, asset, change.metadata, now);
  let currentAsset = (await ctx.db.get(asset._id))!;
  if (change.state !== undefined && change.state !== currentAsset.state) {
    if (change.state === "active") {
      await reactivateManagedAsset(ctx, profile, currentAsset, now);
    } else {
      await ctx.db.patch(currentAsset._id, {
        state: "deleted",
        deletedAt: now,
        updatedAt: now,
      });
    }
    currentAsset = (await ctx.db.get(currentAsset._id))!;
  }

  if (change.placements !== undefined) {
    if (currentAsset.state !== "active") {
      rejectMcpMediaMutation("Only active profile media can receive placements.");
    }
    await replaceOwnedAssetPlacements(ctx.db, profile._id, currentAsset, change.placements, now, ownerUserId);
  }

  const finalPlacements = await ctx.db
    .query("profileAssetPlacements")
    .withIndex("by_assetId", (query) => query.eq("assetId", currentAsset._id))
    .filter((query) => query.eq(query.field("state"), "active"))
    .collect();
  if (
    currentAsset.state === "active" &&
    finalPlacements.some((placement) => placement.placement === "gallery") &&
    sanitizeProfileAssetLabel(currentAsset.label) === undefined
  ) {
    rejectMcpMediaMutation("Gallery images require a title.");
  }
}

export const manageOwnedMediaForMcpActor = internalMutation({
  args: manageMediaArgs,
  handler: async (ctx, args) => {
    assertProfileMediaKitEnabled();
    const profile = await requireMcpOwnedClaimedProfileBySlug(ctx, args.slug, args.ownerUserId);
    await assertProfileMediaVersion(ctx.db, profile._id, args.expectedMediaVersion);

    if (args.asset === undefined && args.galleryOrder === undefined && args.additionalLogoOrder === undefined) {
      rejectMcpMediaMutation("Profile media updates must include at least one change.");
    }

    const now = Date.now();
    if (args.asset !== undefined) await manageOwnedAsset(ctx, profile, args.asset, args.ownerUserId, now);

    if (args.galleryOrder !== undefined) {
      await replaceOwnedPlacementOrder(ctx.db, profile._id, "gallery", args.galleryOrder, now);
    }
    if (args.additionalLogoOrder !== undefined) {
      await replaceOwnedPlacementOrder(ctx.db, profile._id, "additional_logo", args.additionalLogoOrder, now);
    }

    await ctx.db.insert("profileAuditEvents", {
      profileId: profile._id,
      action: "profile_asset_managed",
      actor: apiOwnerAuthSubject(args.ownerUserId),
      sourceType: "owner",
      note: "Owner managed profile media through hosted MCP.",
      createdAt: now,
    });
    await recordApiWriteAuditEvent(ctx.db, {
      action: "profile_asset_managed",
      actorKind: "user_delegated_oauth",
      ownerUserId: args.ownerUserId,
      oauthClientId: args.oauthClientId,
      oauthTokenId: args.oauthTokenId,
      requestId: args.requestId,
      mcpToolName: "vrdex_profile_media_manage",
      resourceType: "profile_asset",
      routeClass: "authenticated_mcp_write",
      targetProfileId: profile._id,
      ...(args.asset === undefined ? {} : { assetIds: [args.asset.assetId] }),
      now,
    });

    return await buildOwnedMediaInventory(ctx.db, profile);
  },
});

export const updateOwnedAssetMetadata = mutation({
  args: {
    profileId,
    assetId: v.id("profileAssets"),
    label: v.optional(v.string()),
    caption: v.optional(v.string()),
    altText: v.optional(v.string()),
    credit: v.optional(v.string()),
    creditUrl: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    assertProfileMediaKitEnabled();
    const { profile, asset } = await requireOwnedAsset(ctx, args.profileId, args.assetId);
    const { user } = await requireUser(ctx);
    const now = Date.now();
    const label = sanitizeProfileAssetLabel(args.label);
    const altText = sanitizeProfileAssetAltText(args.altText);
    const placements = await ctx.db
      .query("profileAssetPlacements")
      .withIndex("by_assetId", (query) => query.eq("assetId", asset._id))
      .collect();
    if (
      asset.state === "active" &&
      placements.some((placement) => placement.state === "active" && placement.placement === "gallery") &&
      label === undefined
    ) {
      throw new Error("Gallery images require a title.");
    }
    await ctx.db.patch(asset._id, {
      label,
      caption: sanitizeProfileAssetCaption(args.caption),
      altText,
      credit: sanitizeProfileAssetCredit(args.credit),
      creditUrl: sanitizeProfileAssetCreditUrl(args.creditUrl),
      updatedAt: now,
    });
    await ctx.db.insert("profileAuditEvents", {
      profileId: profile._id,
      action: "profile_asset_metadata_updated",
      actor: apiOwnerAuthSubject(user._id),
      sourceType: "owner",
      note: "Owner updated profile media metadata.",
      createdAt: now,
    });
    return { ok: true };
  },
});

export const reorderOwnedGallery = mutation({
  args: {
    profileId,
    assetIds: v.array(v.id("profileAssets")),
  },
  handler: async (ctx, args) => {
    assertProfileMediaKitEnabled();
    const profile = await requireOwnedAppearanceProfile(ctx, args.profileId);
    const { user } = await requireUser(ctx);
    const uniqueIds = [...new Set(args.assetIds)];
    if (uniqueIds.length !== args.assetIds.length || uniqueIds.length > PROFILE_ASSET_MAX_ACTIVE_COUNT) {
      throw new Error("Gallery order is invalid.");
    }

    const assets = await Promise.all(uniqueIds.map((assetId) => ctx.db.get(assetId)));
    if (assets.some((asset) => asset === null || asset.profileId !== profile._id || asset.state !== "active")) {
      throw new Error("Gallery order includes unavailable media.");
    }
    if (assets.some((asset) => asset === null || sanitizeProfileAssetLabel(asset.label) === undefined)) {
      throw new Error("Gallery images require a title.");
    }

    const existing = await ctx.db
      .query("profileAssetPlacements")
      .withIndex("by_profileId_placement_state_position", (query) =>
        query.eq("profileId", profile._id).eq("placement", "gallery").eq("state", "active"),
      )
      .collect();
    const existingAssets = await Promise.all(existing.map((placement) => ctx.db.get(placement.assetId)));
    const existingAssetIds = new Set(
      existing.filter((_, index) => existingAssets[index]?.state === "active").map((placement) => placement.assetId),
    );
    if (existingAssetIds.size !== uniqueIds.length || uniqueIds.some((assetId) => !existingAssetIds.has(assetId))) {
      throw new Error("Gallery changed. Reload and try again.");
    }
    const now = Date.now();
    await Promise.all(existing.map((placement) => ctx.db.patch(placement._id, { state: "deleted", updatedAt: now })));
    await Promise.all(
      uniqueIds.map((assetId, position) =>
        ctx.db.insert("profileAssetPlacements", {
          profileId: profile._id,
          assetId,
          placement: "gallery",
          position,
          state: "active",
          updatedAt: now,
        }),
      ),
    );
    await ctx.db.insert("profileAuditEvents", {
      profileId: profile._id,
      action: "profile_asset_gallery_reordered",
      actor: apiOwnerAuthSubject(user._id),
      sourceType: "owner",
      note: "Owner reordered the public media gallery.",
      createdAt: now,
    });
    return { ok: true };
  },
});

export const setOwnedFeaturedAsset = mutation({
  args: {
    profileId,
    assetId: v.union(v.id("profileAssets"), v.null()),
  },
  handler: async (ctx, args) => {
    assertProfileMediaKitEnabled();
    const profile = await requireOwnedAppearanceProfile(ctx, args.profileId);
    const { user } = await requireUser(ctx);
    if (args.assetId !== null) {
      const asset = await ctx.db.get(args.assetId);
      if (asset === null || asset.profileId !== profile._id || asset.state !== "active") {
        throw new Error("Featured media must be an active item from this profile.");
      }
      const placements = await ctx.db
        .query("profileAssetPlacements")
        .withIndex("by_assetId", (query) => query.eq("assetId", asset._id))
        .collect();
      if (
        !placements.some((placement) => placement.state === "active" && placement.placement === "gallery") ||
        sanitizeProfileAssetLabel(asset.label) === undefined
      ) {
        throw new Error("Featured media must be a titled public gallery item.");
      }
    }

    const existing = await ctx.db
      .query("profileAssetPlacements")
      .withIndex("by_profileId_placement_state_position", (query) =>
        query.eq("profileId", profile._id).eq("placement", "featured").eq("state", "active"),
      )
      .collect();
    const now = Date.now();
    await Promise.all(existing.map((placement) => ctx.db.patch(placement._id, { state: "deleted", updatedAt: now })));
    if (args.assetId !== null) {
      await ctx.db.insert("profileAssetPlacements", {
        profileId: profile._id,
        assetId: args.assetId,
        placement: "featured",
        position: 0,
        state: "active",
        updatedAt: now,
      });
    }
    await ctx.db.insert("profileAuditEvents", {
      profileId: profile._id,
      action: "profile_asset_featured_updated",
      actor: apiOwnerAuthSubject(user._id),
      sourceType: "owner",
      note: args.assetId === null ? "Owner cleared featured profile media." : "Owner selected featured profile media.",
      createdAt: now,
    });
    return { ok: true };
  },
});

export const setOwnedAssetDeleted = mutation({
  args: {
    profileId,
    assetId: v.id("profileAssets"),
    deleted: v.boolean(),
  },
  handler: async (ctx, args) => {
    assertProfileMediaKitEnabled();
    const { profile, asset } = await requireOwnedAsset(ctx, args.profileId, args.assetId);
    const { user } = await requireUser(ctx);
    const now = Date.now();
    const assetPlacements = await ctx.db
      .query("profileAssetPlacements")
      .withIndex("by_assetId", (query) => query.eq("assetId", asset._id))
      .collect();
    const wasGalleryAsset = assetPlacements.some((placement) => placement.placement === "gallery");
    if (!args.deleted && asset.state !== "active") {
      if (asset.retiredAt !== undefined) {
        throw new Error("Profile media item was not found.");
      }
      if (asset.moderatorSuppressedAt !== undefined) {
        throw new Error("Moderator-suppressed media cannot be restored by a profile owner.");
      }
      if (wasGalleryAsset && sanitizeProfileAssetLabel(asset.label) === undefined) {
        throw new Error("Gallery images require a title.");
      }
      await assertProfileAssetIntentCapacity(ctx.db, profile._id, now);
    }
    await ctx.db.patch(asset._id, {
      state: args.deleted ? "deleted" : "active",
      ...(args.deleted ? { deletedAt: now } : { deletedAt: undefined }),
      updatedAt: now,
    });
    if (!args.deleted) await restoreGalleryPlacement(ctx, profile, asset, assetPlacements, wasGalleryAsset, now);
    await ctx.db.insert("profileAuditEvents", {
      profileId: profile._id,
      action: args.deleted ? "profile_asset_deleted" : "profile_asset_restored",
      actor: apiOwnerAuthSubject(user._id),
      sourceType: "owner",
      note: args.deleted ? "Owner removed public profile media." : "Owner restored public profile media.",
      createdAt: now,
    });
    return { ok: true };
  },
});
