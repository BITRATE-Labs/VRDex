import type { DatabaseWriter } from "./_generated/server";
import {
  PROFILE_ASSET_UPLOAD_INTENT_TTL_MS,
  type ProfileAssetAuthSubject,
  type ProfileAssetUploadIntentCreateInput,
} from "./_profileAssets.model";
import {
  normalizeInlineText,
  normalizeProfileAssetFileName,
  normalizeProfileAssetMimeType,
  normalizeProfileAssetSourceUrl,
  assetMetadataFields,
  sanitizedAssetMetadata,
  validateProfileAssetByteSize,
  validateProfileAssetGalleryPlacements,
  validateProfileAssetPosition,
} from "./_profileAssets.validation";

export function createUploadToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);

  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function safeStorageName(value: string | undefined): string {
  const normalized = normalizeInlineText(value)
    ?.toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-");

  return normalized?.replace(/^-+|-+$/g, "").slice(0, 80) || "asset";
}

export function createProfileAssetStorageKey(input: {
  token: string;
  originalFileName?: string;
  mimeType: string;
  now: number;
}): string {
  return createProfileAssetVariantStorageKeys(input).storageKey;
}

export function createProfileAssetVariantStorageKeys(input: {
  token: string;
  originalFileName?: string;
  mimeType?: string;
  now: number;
}) {
  const extension = input.mimeType === "image/svg+xml" ? "svg" : (input.mimeType?.split("/")[1] ?? "bin");
  const name = safeStorageName(input.originalFileName)
    .replace(/\.[a-z0-9]+$/i, "")
    .replace(/-+$/g, "");
  const date = new Date(input.now).toISOString().slice(0, 10);
  const prefix = `profile-assets/${date}/${input.token.slice(0, 24)}/${name}`;

  return {
    storageKey: `${prefix}/display.${input.mimeType === undefined ? "bin" : input.mimeType === "image/svg+xml" ? "svg" : "webp"}`,
    quarantineStorageKey: `profile-assets/quarantine/${date}/${input.token.slice(0, 24)}/source.${extension}`,
    sourceStorageKey: `${prefix}/source.${extension}`,
    downloadStorageKey: `${prefix}/download.${extension}`,
  };
}

export async function createProfileAssetUploadIntentRecord(
  db: DatabaseWriter,
  input: ProfileAssetUploadIntentCreateInput,
) {
  const originalFileName = normalizeProfileAssetFileName(input.originalFileName);
  const sourceUrl = normalizeProfileAssetSourceUrl(input.sourceUrl);

  if (originalFileName === undefined && sourceUrl === undefined) {
    throw new Error("Profile media uploads require a file name or HTTPS source URL.");
  }

  if (originalFileName !== undefined && input.mimeType === undefined) {
    throw new Error("File uploads require a declared image type.");
  }
  const mimeType =
    input.mimeType === undefined ? "application/octet-stream" : normalizeProfileAssetMimeType(input.mimeType);
  const byteSize = validateProfileAssetByteSize(input.byteSize ?? 1);
  const uploadToken = createUploadToken();
  const storageKeys = createProfileAssetVariantStorageKeys({
    token: uploadToken,
    originalFileName,
    mimeType: input.mimeType,
    now: input.now,
  });
  const metadata = sanitizedAssetMetadata(input);
  const position = validateProfileAssetPosition(input.position);
  validateProfileAssetGalleryPlacements(input.placements, metadata.label);
  const expiresAt = input.now + PROFILE_ASSET_UPLOAD_INTENT_TTL_MS;
  const intentId = await db.insert("profileAssetUploadIntents", {
    uploadToken,
    requestedBy: input.requestedBy,
    ...(input.targetProfileId !== undefined ? { targetProfileId: input.targetProfileId } : {}),
    ...(input.replacesAssetId !== undefined ? { replacesAssetId: input.replacesAssetId } : {}),
    ...(originalFileName !== undefined ? { originalFileName } : {}),
    ...(sourceUrl !== undefined ? { sourceUrl } : {}),
    mimeType,
    byteSize,
    ...storageKeys,
    ...assetMetadataFields(metadata),
    ...(input.placements !== undefined ? { placements: input.placements } : {}),
    ...(position !== undefined ? { position } : {}),
    ...(input.source !== undefined ? { source: input.source } : {}),
    purpose: input.purpose,
    ...(input.targetSubmissionId !== undefined ? { targetSubmissionId: input.targetSubmissionId } : {}),
    state: "pending",
    processingAttempts: 0,
    createdAt: input.now,
    expiresAt,
    updatedAt: input.now,
  });

  return {
    intentId,
    uploadToken,
    ...storageKeys,
    expiresAt,
  };
}

export function authSubjectsMatch(first: ProfileAssetAuthSubject, second: ProfileAssetAuthSubject): boolean {
  return first.tokenIdentifier === second.tokenIdentifier;
}
