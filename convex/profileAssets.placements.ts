import type { Doc, Id } from "./_generated/dataModel";
import type { DatabaseWriter, MutationCtx } from "./_generated/server";
import {
  PROFILE_ASSET_MAX_ACTIVE_COUNT,
  sanitizeProfileAssetLabel,
  selectProfileAssetIdentity,
  type ProfileAssetPlacement,
} from "./_profileAssets";
import { replaceSinglePlacement } from "./_profileAssets.consume";
import { rejectMcpMediaMutation, requireOwnedAppearanceProfile } from "./profileAssets.policy";
import { ConvexError } from "convex/values";

export async function requireOwnedAsset(
  ctx: MutationCtx,
  requestedProfileId: Id<"profiles">,
  requestedAssetId: Id<"profileAssets">,
) {
  const profile = await requireOwnedAppearanceProfile(ctx, requestedProfileId);
  const asset = await ctx.db.get(requestedAssetId);

  if (asset === null || asset.profileId !== profile._id) {
    throw new Error("Profile media item was not found.");
  }

  return { profile, asset };
}

export function hasOwn(object: object, key: string) {
  return Object.prototype.hasOwnProperty.call(object, key);
}

export async function replaceOwnedPlacementOrder(
  db: DatabaseWriter,
  profileId: Id<"profiles">,
  placement: "gallery" | "additional_logo",
  assetIds: Id<"profileAssets">[],
  now: number,
) {
  const uniqueIds = [...new Set(assetIds)];

  if (uniqueIds.length !== assetIds.length || uniqueIds.length > PROFILE_ASSET_MAX_ACTIVE_COUNT) {
    rejectMcpMediaMutation("Profile media order is invalid.");
  }

  const requestedAssets = await Promise.all(uniqueIds.map((assetId) => db.get(assetId)));

  if (
    requestedAssets.some(
      (asset) =>
        asset === null ||
        asset.profileId !== profileId ||
        asset.state !== "active" ||
        asset.retiredAt !== undefined ||
        asset.moderatorSuppressedAt !== undefined,
    )
  ) {
    rejectMcpMediaMutation("Profile media order includes an unavailable item.");
  }

  if (
    placement === "gallery" &&
    requestedAssets.some((asset) => asset === null || sanitizeProfileAssetLabel(asset.label) === undefined)
  ) {
    rejectMcpMediaMutation("Gallery images require a title.");
  }

  const existing = await db
    .query("profileAssetPlacements")
    .withIndex("by_profileId_placement_state_position", (query) =>
      query.eq("profileId", profileId).eq("placement", placement).eq("state", "active"),
    )
    .collect();
  const existingAssets = await Promise.all(existing.map((item) => db.get(item.assetId)));
  const activeExistingIds = new Set(
    existing.filter((_, index) => existingAssets[index]?.state === "active").map((item) => item.assetId),
  );

  if (activeExistingIds.size !== uniqueIds.length || uniqueIds.some((assetId) => !activeExistingIds.has(assetId))) {
    throw new ConvexError({ code: "MCP_MEDIA_VERSION_CONFLICT" });
  }

  await Promise.all(existing.map((item) => db.patch(item._id, { state: "deleted", updatedAt: now })));
  await Promise.all(
    uniqueIds.map((assetId, position) =>
      db.insert("profileAssetPlacements", {
        profileId,
        assetId,
        placement,
        position,
        state: "active",
        updatedAt: now,
      }),
    ),
  );
}

function validatedAssetPlacements(asset: Doc<"profileAssets">, placements: ProfileAssetPlacement[]) {
  const uniquePlacements = [...new Set(placements)];

  if (uniquePlacements.length !== placements.length) {
    rejectMcpMediaMutation("Profile media placements must be unique.");
  }
  if (uniquePlacements.includes("featured") && !uniquePlacements.includes("gallery")) {
    rejectMcpMediaMutation("Featured media must also be a gallery item.");
  }
  if (uniquePlacements.includes("gallery") && sanitizeProfileAssetLabel(asset.label) === undefined) {
    rejectMcpMediaMutation("Gallery images require a title.");
  }
  return uniquePlacements;
}
export async function replaceOwnedAssetPlacements(
  db: DatabaseWriter,
  profileId: Id<"profiles">,
  asset: Doc<"profileAssets">,
  placements: ProfileAssetPlacement[],
  now: number,
  actorUserId: Id<"users">,
) {
  const uniquePlacements = validatedAssetPlacements(asset, placements);

  const current = await db
    .query("profileAssetPlacements")
    .withIndex("by_assetId", (query) => query.eq("assetId", asset._id))
    .filter((query) => query.eq(query.field("state"), "active"))
    .collect();
  const desired = new Set(uniquePlacements);
  if (
    asset.sourceSubmissionId &&
    uniquePlacements.some((p) => p === "profile_image" || p === "primary_logo") &&
    current.some((p) => p.placement === "gallery")
  )
    desired.add("gallery");

  await Promise.all(
    current
      .filter((item) => !desired.has(item.placement))
      .map((item) => db.patch(item._id, { state: "deleted", updatedAt: now })),
  );

  for (const placement of uniquePlacements) {
    if (placement === "profile_image" || placement === "primary_logo") {
      await selectProfileAssetIdentity(db, { profileId, assetId: asset._id, placement, actorUserId, now });
      continue;
    }
    if (current.some((item) => item.placement === placement)) {
      continue;
    }

    const ordered = placement === "gallery" || placement === "additional_logo";

    if (!ordered) await replaceSinglePlacement(db, { profileId, now }, placement);

    let position = 0;
    if (ordered) {
      const existing = await db
        .query("profileAssetPlacements")
        .withIndex("by_profileId_placement_state_position", (query) =>
          query.eq("profileId", profileId).eq("placement", placement).eq("state", "active"),
        )
        .collect();
      position = existing.reduce((next, item) => Math.max(next, item.position + 1), 0);
    }

    await db.insert("profileAssetPlacements", {
      profileId,
      assetId: asset._id,
      placement,
      position,
      state: "active",
      updatedAt: now,
    });
  }
}
