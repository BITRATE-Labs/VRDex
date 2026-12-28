import type { Doc, Id } from "./_generated/dataModel";
import type { DatabaseReader, DatabaseWriter } from "./_generated/server";
import { ConvexError } from "convex/values";

export const PROFILE_ASSET_UPLOAD_MAX_BYTES = 12 * 1024 * 1024;

export const PROFILE_ASSET_UPLOAD_INTENT_TTL_MS = 30 * 60 * 1000;

export const PROFILE_MEDIA_SUBMISSION_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

export const PROFILE_ASSET_UPLOAD_PROCESSING_LEASE_MS = 10 * 60 * 1000;

export const PROFILE_ASSET_UPLOAD_PROCESSING_MAX_ATTEMPTS = 3;

export const PROFILE_ASSET_LABEL_MAX_LENGTH = 80;

export const PROFILE_ASSET_CAPTION_MAX_LENGTH = 240;

export const PROFILE_ASSET_ALT_TEXT_MAX_LENGTH = 180;

export const PROFILE_ASSET_CREDIT_MAX_LENGTH = 120;

export const PROFILE_ASSET_CREDIT_URL_MAX_LENGTH = 2_048;

export const PROFILE_ASSET_MAX_ACTIVE_COUNT = 12;

const PROFILE_MEDIA_VERSION_PATTERN = /^[a-f0-9]{64}$/;

export const DEFAULT_PROFILE_AVATAR_APPEARANCE = {
  borderEnabled: true,
  borderColor: "#ffffff",
  borderWidthPx: 3,
  borderSoftnessPx: 0,
  radiusPercent: 18,
} as const;

export const PROFILE_ASSET_MIME_TYPES = ["image/png", "image/svg+xml", "image/jpeg", "image/webp"] as const;

export type ProfileAssetMimeType = (typeof PROFILE_ASSET_MIME_TYPES)[number];

export type ProfileAssetPlacement = Doc<"profileAssetPlacements">["placement"];

export type PublicProfileAsset = {
  assetId: Id<"profileAssets">;
  label?: string;
  caption?: string;
  altText?: string;
  credit?: string;
  creditUrl?: string;
  mimeType: string;
  byteSize: number;
  downloadMimeType?: string;
  downloadByteSize?: number;
  sourcePreserved: boolean;
  imageUrl: string;
  downloadUrl: string;
  detailsUrl?: string;
};

export type PublicProfileAvatarAppearance = {
  borderEnabled: boolean;
  borderColor: string;
  borderWidthPx: number;
  borderSoftnessPx: number;
  radiusPercent: number;
};

export type PublicProfileMediaKit = {
  automaticAvatarImageUrl?: string;
  profileImage?: PublicProfileAsset;
  banner?: PublicProfileAsset;
  featuredAsset?: PublicProfileAsset;
  primaryLogo?: PublicProfileAsset;
  additionalLogos: PublicProfileAsset[];
  logos: PublicProfileAsset[];
  assets: PublicProfileAsset[];
  galleryAssets: PublicProfileAsset[];
  logoZipUrl?: string;
  compactDisplay: "profile_image" | "logo";
  avatarAppearance: PublicProfileAvatarAppearance;
};

export type ProfileAssetDisplayPreference = Doc<"profileAssetDisplayPreferences">;

/** Change the identity slot, retaining assets that still have gallery or other placements. */
export async function selectProfileAssetIdentity(
  db: DatabaseWriter,
  input: {
    profileId: Id<"profiles">;
    assetId: Id<"profileAssets">;
    placement: "profile_image" | "primary_logo";
    actorUserId?: Id<"users">;
    operationId?: string;
    now: number;
  },
) {
  const current = await db
    .query("profileAssetPlacements")
    .withIndex("by_profileId_placement_state_position", (q) =>
      q.eq("profileId", input.profileId).eq("placement", input.placement).eq("state", "active"),
    )
    .collect();
  await Promise.all(current.map((row) => db.patch(row._id, { state: "deleted", updatedAt: input.now })));
  await db.insert("profileAssetPlacements", {
    profileId: input.profileId,
    assetId: input.assetId,
    placement: input.placement,
    position: 0,
    state: "active",
    updatedAt: input.now,
    selectionActorUserId: input.actorUserId,
    selectionOperationId: input.operationId ?? crypto.randomUUID(),
  });
  for (const assetId of new Set(current.map((row) => row.assetId))) {
    if (assetId === input.assetId) continue;
    const remaining = await db
      .query("profileAssetPlacements")
      .withIndex("by_assetId_state_placement", (q) => q.eq("assetId", assetId).eq("state", "active"))
      .first();
    if (remaining) continue;
    const asset = await db.get(assetId);
    if (asset && asset.retiredAt === undefined)
      await db.patch(assetId, {
        state: "deleted",
        deletedAt: asset.deletedAt ?? input.now,
        retiredAt: input.now,
        updatedAt: input.now,
      });
  }
}

function bytesToHex(bytes: ArrayBuffer): string {
  return [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Derive the optimistic-concurrency token from owner-visible media state.
 *
 * A derived token keeps every browser, API, contribution, moderation, and MCP
 * mutation in the same revision domain without relying on each path to bump a
 * separate counter. Private storage identifiers, source URLs, filenames,
 * hashes, and upload credentials are deliberately absent from the snapshot.
 */
export async function getProfileMediaVersion(db: DatabaseReader, profileId: Id<"profiles">): Promise<string> {
  const [assets, placements] = await Promise.all([
    db
      .query("profileAssets")
      .withIndex("by_profileId", (query) => query.eq("profileId", profileId))
      .collect(),
    db
      .query("profileAssetPlacements")
      .withIndex("by_profileId_state", (query) => query.eq("profileId", profileId).eq("state", "active"))
      .collect(),
  ]);
  const recoverableAssets = assets
    .filter(
      (asset) =>
        asset.visibility === "public" && asset.retiredAt === undefined && asset.moderatorSuppressedAt === undefined,
    )
    .sort((first, second) => String(first._id).localeCompare(String(second._id)))
    .map((asset) => ({
      assetId: String(asset._id),
      state: asset.state,
      label: asset.label ?? null,
      caption: asset.caption ?? null,
      altText: asset.altText ?? null,
      credit: asset.credit ?? null,
      creditUrl: asset.creditUrl ?? null,
      mimeType: asset.mimeType,
      byteSize: asset.byteSize,
      downloadMimeType: asset.downloadMimeType ?? null,
      downloadByteSize: asset.downloadByteSize ?? null,
      width: asset.width ?? null,
      height: asset.height ?? null,
      updatedAt: asset.updatedAt,
    }));
  const recoverableAssetIds = new Set(recoverableAssets.map((asset) => asset.assetId));
  const activePlacements = placements
    .filter((placement) => recoverableAssetIds.has(String(placement.assetId)))
    .sort(
      (first, second) =>
        first.placement.localeCompare(second.placement) ||
        first.position - second.position ||
        String(first.assetId).localeCompare(String(second.assetId)),
    )
    .map((placement) => ({
      assetId: String(placement.assetId),
      placement: placement.placement,
      position: placement.position,
      selectionActorUserId: placement.selectionActorUserId,
      selectionOperationId: placement.selectionOperationId,
    }));
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify({ assets: recoverableAssets, placements: activePlacements })),
  );

  return bytesToHex(digest);
}

export async function assertProfileMediaVersion(
  db: DatabaseReader,
  profileId: Id<"profiles">,
  expectedMediaVersion: string,
) {
  if (!PROFILE_MEDIA_VERSION_PATTERN.test(expectedMediaVersion)) {
    throw new Error("Expected media version must be a lowercase SHA-256 digest.");
  }

  if ((await getProfileMediaVersion(db, profileId)) !== expectedMediaVersion) {
    throw new ConvexError({ code: "MCP_MEDIA_VERSION_CONFLICT" });
  }
}

export type ProfileAssetUploadInput = {
  intentId: Id<"profileAssetUploadIntents">;
  uploadToken: string;
  label?: string;
  caption?: string;
  altText?: string;
  credit?: string;
  creditUrl?: string;
  placements: ProfileAssetPlacement[];
  position?: number;
};

export type ProfileAssetAuthSubject = Doc<"profileAssetUploadIntents">["requestedBy"];

export type ProfileAssetUploadIntentCreateInput = {
  requestedBy: ProfileAssetAuthSubject;
  originalFileName?: string;
  sourceUrl?: string;
  mimeType?: string;
  byteSize?: number;
  targetProfileId?: Id<"profiles">;
  replacesAssetId?: Id<"profileAssets">;
  label?: string;
  caption?: string;
  altText?: string;
  credit?: string;
  creditUrl?: string;
  placements?: ProfileAssetPlacement[];
  position?: number;
  source?: Doc<"profileAssets">["source"];
  purpose: "owner_publish" | "community_proposal";
  targetSubmissionId?: Id<"profileMediaSubmissions">;
  now: number;
};
