import type { Doc, Id } from "./_generated/dataModel";
import type { DatabaseReader } from "./_generated/server";
import {
  DEFAULT_PROFILE_AVATAR_APPEARANCE,
  PROFILE_ASSET_ALT_TEXT_MAX_LENGTH,
  PROFILE_ASSET_CAPTION_MAX_LENGTH,
  PROFILE_ASSET_CREDIT_MAX_LENGTH,
  PROFILE_ASSET_CREDIT_URL_MAX_LENGTH,
  PROFILE_ASSET_LABEL_MAX_LENGTH,
  PROFILE_ASSET_MAX_ACTIVE_COUNT,
  PROFILE_ASSET_MIME_TYPES,
  PROFILE_ASSET_UPLOAD_MAX_BYTES,
  type ProfileAssetMimeType,
  type ProfileAssetPlacement,
  type PublicProfileAvatarAppearance,
} from "./_profileAssets.model";
import { ConvexError } from "convex/values";

export function validateProfileAssetGalleryPlacements(
  placements: ProfileAssetPlacement[] | undefined,
  label: string | undefined,
) {
  if (placements?.includes("featured") && !placements.includes("gallery")) {
    throw new Error("Featured media must also be a gallery item.");
  }
  if (placements?.some((placement) => placement === "gallery" || placement === "featured") && label === undefined) {
    throw new Error("Gallery images require a title.");
  }
}

export function validateProfileAssetPosition(value: number | undefined): number | undefined {
  if (value !== undefined && (!Number.isSafeInteger(value) || value < 0)) {
    throw new Error("Profile media position must be a nonnegative integer.");
  }
  return value;
}

export async function hasProfileAssetCapacity(db: DatabaseReader, profileId: Id<"profiles">, additionalCount = 1) {
  const activeAssets = await db
    .query("profileAssets")
    .withIndex("by_profileId_state_visibility", (q) =>
      q.eq("profileId", profileId).eq("state", "active").eq("visibility", "public"),
    )
    .take(PROFILE_ASSET_MAX_ACTIVE_COUNT + 1);
  return activeAssets.length + additionalCount <= PROFILE_ASSET_MAX_ACTIVE_COUNT;
}

export async function assertProfileAssetCapacity(db: DatabaseReader, profileId: Id<"profiles">, additionalCount = 1) {
  if (!(await hasProfileAssetCapacity(db, profileId, additionalCount))) {
    throw new Error(`Profiles can have up to ${PROFILE_ASSET_MAX_ACTIVE_COUNT} active media items.`);
  }
}

export async function assertProfileAssetIntentCapacity(
  db: DatabaseReader,
  profileId: Id<"profiles">,
  now: number,
  additionalCount = 1,
) {
  const openIntents = await db
    .query("profileAssetUploadIntents")
    .withIndex("by_targetProfileId_state_expiresAt", (query) =>
      query.eq("targetProfileId", profileId).eq("state", "pending").gt("expiresAt", now),
    )
    .collect();
  const reservedAdditions = openIntents.filter(
    (intent) => intent.purpose !== "community_proposal" && intent.replacesAssetId === undefined,
  ).length;
  await assertProfileAssetCapacity(db, profileId, reservedAdditions + additionalCount);
}

export function normalizeInlineText(value: string | undefined): string | undefined {
  const normalized = value?.trim().replace(/\s+/g, " ");

  return normalized ? normalized : undefined;
}

export function normalizeProfileAssetFileName(value: string | undefined): string | undefined {
  const normalized = normalizeInlineText(value);

  return normalized ? normalized.slice(0, 180) : undefined;
}

export function sanitizeProfileAssetLabel(value: string | undefined): string | undefined {
  const label = normalizeInlineText(value);

  if (label === undefined) {
    return undefined;
  }

  if (label.length > PROFILE_ASSET_LABEL_MAX_LENGTH) {
    throw new Error(`Asset labels must be ${PROFILE_ASSET_LABEL_MAX_LENGTH} characters or fewer.`);
  }

  return label;
}

export function sanitizeProfileAssetCaption(value: string | undefined): string | undefined {
  const caption = normalizeInlineText(value);

  if (caption === undefined) {
    return undefined;
  }

  if (caption.length > PROFILE_ASSET_CAPTION_MAX_LENGTH) {
    throw new Error(`Asset captions must be ${PROFILE_ASSET_CAPTION_MAX_LENGTH} characters or fewer.`);
  }

  return caption;
}

export function sanitizeProfileAssetAltText(value: string | undefined): string | undefined {
  const altText = normalizeInlineText(value);

  if (altText === undefined) {
    return undefined;
  }

  if (altText.length > PROFILE_ASSET_ALT_TEXT_MAX_LENGTH) {
    throw new Error(`Accessibility descriptions must be ${PROFILE_ASSET_ALT_TEXT_MAX_LENGTH} characters or fewer.`);
  }

  return altText;
}

export function sanitizeProfileAssetCredit(value: string | undefined): string | undefined {
  const credit = normalizeInlineText(value);

  if (credit === undefined) {
    return undefined;
  }

  if (credit.length > PROFILE_ASSET_CREDIT_MAX_LENGTH) {
    throw new Error(`Asset credits must be ${PROFILE_ASSET_CREDIT_MAX_LENGTH} characters or fewer.`);
  }

  return credit;
}

export function sanitizeProfileAssetCreditUrl(value: string | undefined): string | undefined {
  const creditUrl = normalizeInlineText(value);

  if (creditUrl === undefined) {
    return undefined;
  }
  if (creditUrl.length > PROFILE_ASSET_CREDIT_URL_MAX_LENGTH) {
    throw new Error(`Credit links must be ${PROFILE_ASSET_CREDIT_URL_MAX_LENGTH} characters or fewer.`);
  }

  try {
    const url = new URL(creditUrl);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
      throw new Error("Credit links must use HTTP or HTTPS without embedded credentials.");
    }
    if (url.href.length > PROFILE_ASSET_CREDIT_URL_MAX_LENGTH) {
      throw new Error(`Credit links must be ${PROFILE_ASSET_CREDIT_URL_MAX_LENGTH} characters or fewer.`);
    }
    return url.href;
  } catch (error) {
    if (error instanceof Error && error.message.includes("Credit links")) {
      throw error;
    }
    throw new Error("Credit links must be valid HTTP or HTTPS URLs.");
  }
}

function normalizeHexColor(value: string): string {
  const color = value.trim();

  if (!/^#[0-9a-fA-F]{6}$/.test(color)) {
    throw new Error("Profile avatar border color must be a six-digit hex color.");
  }

  return color.toLowerCase();
}

export function normalizeProfileAvatarAppearance(input: {
  borderEnabled: boolean;
  borderColor: string;
  borderWidthPx?: number;
  borderSoftnessPx?: number;
  radiusPercent: number;
}): PublicProfileAvatarAppearance {
  if (!Number.isFinite(input.radiusPercent)) {
    throw new Error("Profile avatar roundedness must be a number.");
  }

  const borderWidthPx = input.borderWidthPx ?? DEFAULT_PROFILE_AVATAR_APPEARANCE.borderWidthPx;
  const borderSoftnessPx = input.borderSoftnessPx ?? DEFAULT_PROFILE_AVATAR_APPEARANCE.borderSoftnessPx;

  if (!Number.isFinite(borderWidthPx)) {
    throw new Error("Profile avatar border thickness must be a number.");
  }

  if (!Number.isFinite(borderSoftnessPx)) {
    throw new Error("Profile avatar border softness must be a number.");
  }

  return {
    borderEnabled: input.borderEnabled,
    borderColor: normalizeHexColor(input.borderColor),
    borderWidthPx: Math.min(10, Math.max(1, Math.round(borderWidthPx))),
    borderSoftnessPx: Math.min(24, Math.max(0, Math.round(borderSoftnessPx))),
    radiusPercent: Math.min(50, Math.max(0, Math.round(input.radiusPercent))),
  };
}

export function normalizeProfileAssetMimeType(value: string): ProfileAssetMimeType {
  const mimeType = value.trim().toLowerCase();

  if (!(PROFILE_ASSET_MIME_TYPES as readonly string[]).includes(mimeType)) {
    throw new Error("Profile media assets must be PNG, SVG, JPEG, or WebP images.");
  }

  return mimeType as ProfileAssetMimeType;
}

export function validateProfileAssetByteSize(value: number): number {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error("Profile media assets must include a positive byte size.");
  }

  if (value > PROFILE_ASSET_UPLOAD_MAX_BYTES) {
    throw new Error("Profile media assets must be 12 MB or smaller.");
  }

  return value;
}

export function normalizeProfileAssetSourceUrl(value: string | undefined): string | undefined {
  const sourceUrl = normalizeInlineText(value);

  if (sourceUrl === undefined) {
    return undefined;
  }

  try {
    const url = new URL(sourceUrl);
    if (url.protocol !== "https:") {
      throw new Error("Profile media asset imports must use HTTPS URLs.");
    }

    if (url.username || url.password) {
      throw new Error("Profile media asset imports must not include URL credentials.");
    }

    if (url.href.length > 4096) {
      throw new ConvexError({ code: "MEDIA_SOURCE_URL_TOO_LONG" });
    }

    return url.href;
  } catch (error) {
    if (
      error instanceof ConvexError ||
      (error instanceof Error && (error.message.includes("HTTPS") || error.message.includes("credentials")))
    ) {
      throw error;
    }

    throw new Error("Profile media asset imports must use valid HTTPS URLs.");
  }
}

export type AssetMetadata = Pick<Doc<"profileAssets">, "label" | "caption" | "altText" | "credit" | "creditUrl">;

/** Keep missing optional values out of inserted records and public projections. */
export function assetMetadataFields({ label, caption, altText, credit, creditUrl }: AssetMetadata) {
  return {
    ...(label !== undefined ? { label } : {}),
    ...(caption !== undefined ? { caption } : {}),
    ...(altText !== undefined ? { altText } : {}),
    ...(credit !== undefined ? { credit } : {}),
    ...(creditUrl !== undefined ? { creditUrl } : {}),
  };
}

export function sanitizedAssetMetadata(input: AssetMetadata) {
  const label = sanitizeProfileAssetLabel(input.label);
  const caption = sanitizeProfileAssetCaption(input.caption);
  const altText = sanitizeProfileAssetAltText(input.altText);
  const credit = sanitizeProfileAssetCredit(input.credit);
  const creditUrl = sanitizeProfileAssetCreditUrl(input.creditUrl);
  return { label, caption, altText, credit, creditUrl };
}
