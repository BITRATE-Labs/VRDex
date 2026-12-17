import { activeBrowserSessionOrNull } from "./_browserSessionAuthority";
import type { Doc, Id } from "./_generated/dataModel";
import { internalQuery, query, type DatabaseReader } from "./_generated/server";
import { getProfileMediaVersion } from "./_profileAssets";
import { userOwnsProfile } from "./_profileOwnership";
import { getProfileBySlug, validateProfileSlug } from "./_profileSlugs";
import { assertProfileMediaKitEnabled } from "./profileAssets.policy";
import { v } from "convex/values";

function activePublicCount(assets: Doc<"profileAssets">[]) {
  return assets.filter((asset) => asset.state === "active" && asset.visibility === "public").length;
}

function visibleAssets(assets: Doc<"profileAssets">[]) {
  return assets.filter(
    (asset) =>
      asset.visibility === "public" && asset.retiredAt === undefined && asset.moderatorSuppressedAt === undefined,
  );
}

export async function buildOwnedMediaInventory(db: DatabaseReader, profile: Doc<"profiles">) {
  const [assets, activePlacementRecords, mediaVersion] = await Promise.all([
    db
      .query("profileAssets")
      .withIndex("by_profileId", (query) => query.eq("profileId", profile._id))
      .collect(),
    db
      .query("profileAssetPlacements")
      .withIndex("by_profileId_state", (query) => query.eq("profileId", profile._id).eq("state", "active"))
      .collect(),
    getProfileMediaVersion(db, profile._id),
  ]);
  const activePlacements = activePlacementRecords.sort(
    (first, second) =>
      first.placement.localeCompare(second.placement) ||
      first.position - second.position ||
      String(first.assetId).localeCompare(String(second.assetId)),
  );
  const placementsByAssetId = new Map<Id<"profileAssets">, typeof activePlacements>();

  for (const placement of activePlacements) {
    const current = placementsByAssetId.get(placement.assetId) ?? [];
    current.push(placement);
    placementsByAssetId.set(placement.assetId, current);
  }

  return {
    profileId: profile._id,
    profileType: profile.profileType,
    slug: profile.slug,
    displayName: profile.displayName,
    mediaVersion,
    activePublicAssetCount: activePublicCount(assets),
    assets: visibleAssets(assets)
      .sort((first, second) => {
        if (first.state !== second.state) {
          return first.state === "active" ? -1 : 1;
        }

        const firstGallery = placementsByAssetId
          .get(first._id)
          ?.find((placement) => placement.placement === "gallery")?.position;
        const secondGallery = placementsByAssetId
          .get(second._id)
          ?.find((placement) => placement.placement === "gallery")?.position;
        return (
          (firstGallery ?? Number.MAX_SAFE_INTEGER) - (secondGallery ?? Number.MAX_SAFE_INTEGER) ||
          String(first._id).localeCompare(String(second._id))
        );
      })
      .map((asset) => ({
        assetId: asset._id,
        state: asset.state,
        source: asset.source,
        ...(asset.label === undefined ? {} : { label: asset.label }),
        ...(asset.caption === undefined ? {} : { caption: asset.caption }),
        ...(asset.altText === undefined ? {} : { altText: asset.altText }),
        ...(asset.credit === undefined ? {} : { credit: asset.credit }),
        ...(asset.creditUrl === undefined ? {} : { creditUrl: asset.creditUrl }),
        mimeType: asset.mimeType,
        byteSize: asset.byteSize,
        ...(asset.downloadMimeType === undefined ? {} : { downloadMimeType: asset.downloadMimeType }),
        ...(asset.downloadByteSize === undefined ? {} : { downloadByteSize: asset.downloadByteSize }),
        sourcePreserved: asset.sourceStorageKey !== undefined,
        ...(asset.width === undefined ? {} : { width: asset.width }),
        ...(asset.height === undefined ? {} : { height: asset.height }),
        placements: (placementsByAssetId.get(asset._id) ?? []).map((placement) => ({
          placement: placement.placement,
          position: placement.position,
        })),
      })),
  };
}

export const getOwnedMediaForMcpActor = internalQuery({
  args: {
    ownerUserId: v.id("users"),
    slug: v.string(),
  },
  handler: async (ctx, args) => {
    assertProfileMediaKitEnabled();
    const validation = validateProfileSlug(args.slug);

    if (!validation.ok) {
      return null;
    }

    const profile = await getProfileBySlug(ctx.db, validation.slug);

    if (
      profile === null ||
      profile.claimState === "unclaimed" ||
      !(await userOwnsProfile(ctx.db, profile._id, args.ownerUserId))
    ) {
      return null;
    }

    return await buildOwnedMediaInventory(ctx.db, profile);
  },
});

export const listOwnedMediaKitProfiles = query({
  args: {},
  handler: async (ctx) => {
    assertProfileMediaKitEnabled();
    const activeSession = await activeBrowserSessionOrNull(ctx);

    if (activeSession === null) {
      return null;
    }
    const { user } = activeSession;

    const owners = await ctx.db
      .query("profileOwners")
      .withIndex("by_userId_state", (query) => query.eq("userId", user._id).eq("state", "active"))
      .collect();
    const results = [];

    for (const owner of owners) {
      const profile = await ctx.db.get(owner.profileId);
      if (profile === null || profile.claimState === "unclaimed") {
        continue;
      }

      const [assets, activePlacementRecords] = await Promise.all([
        ctx.db
          .query("profileAssets")
          .withIndex("by_profileId", (query) => query.eq("profileId", profile._id))
          .collect(),
        ctx.db
          .query("profileAssetPlacements")
          .withIndex("by_profileId_state", (query) => query.eq("profileId", profile._id).eq("state", "active"))
          .collect(),
      ]);
      const activePlacements = activePlacementRecords.sort((first, second) => first.position - second.position);
      const featuredAssetId = activePlacements.find((placement) => placement.placement === "featured")?.assetId;
      const profileImageAssetId = activePlacements.find(
        (placement) => placement.placement === "profile_image",
      )?.assetId;
      const primaryLogoAssetId = activePlacements.find((placement) => placement.placement === "primary_logo")?.assetId;
      const galleryPosition = new Map(
        activePlacements
          .filter((placement) => placement.placement === "gallery")
          .map((placement, index) => [placement.assetId, index]),
      );
      results.push({
        profileId: profile._id,
        profileType: profile.profileType,
        slug: profile.slug,
        displayName: profile.displayName,
        activePublicAssetCount: activePublicCount(assets),
        assets: visibleAssets(assets)
          .sort((first, second) => {
            if (first.state !== second.state) {
              return first.state === "active" ? -1 : 1;
            }
            return (
              (galleryPosition.get(first._id) ?? Number.MAX_SAFE_INTEGER) -
              (galleryPosition.get(second._id) ?? Number.MAX_SAFE_INTEGER)
            );
          })
          .map((asset) => ({
            assetId: asset._id,
            state: asset.state,
            source: asset.source,
            label: asset.label,
            caption: asset.caption,
            altText: asset.altText,
            credit: asset.credit,
            creditUrl: asset.creditUrl,
            mimeType: asset.mimeType,
            byteSize: asset.byteSize,
            downloadMimeType: asset.downloadMimeType,
            downloadByteSize: asset.downloadByteSize,
            sourcePreserved: asset.sourceStorageKey !== undefined,
            width: asset.width,
            height: asset.height,
            gallery: galleryPosition.has(asset._id),
            featured: asset._id === featuredAssetId,
            profileImage: asset._id === profileImageAssetId,
            primaryLogo: asset._id === primaryLogoAssetId,
            imageUrl: `/api/account/media-kit/${encodeURIComponent(profile._id)}/assets/${encodeURIComponent(asset._id)}/file`,
            downloadUrl: `/api/account/media-kit/${encodeURIComponent(profile._id)}/assets/${encodeURIComponent(asset._id)}/file?download=1`,
          })),
      });
    }

    return results.sort((first, second) => first.displayName.localeCompare(second.displayName));
  },
});
