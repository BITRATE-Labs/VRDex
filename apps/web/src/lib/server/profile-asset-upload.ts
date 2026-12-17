import type { putProfileAssetObject } from "./profile-asset-storage";
import type { PreparedProfileAsset } from "./profile-asset-validation";

export type ProfileAssetStorageKeys = {
  sourceStorageKey?: string;
  downloadStorageKey?: string;
  storageKey: string;
};

export function profileAssetStorageKeys(claim: ProfileAssetStorageKeys) {
  return [
    ...(claim.sourceStorageKey === undefined ? [] : [claim.sourceStorageKey]),
    ...(claim.downloadStorageKey === undefined ? [] : [claim.downloadStorageKey]),
    claim.storageKey,
  ];
}

export async function storePreparedProfileAsset(
  claim: ProfileAssetStorageKeys,
  prepared: PreparedProfileAsset,
  putObject: typeof putProfileAssetObject,
) {
  if (claim.sourceStorageKey !== undefined) {
    await putObject({
      storageKey: claim.sourceStorageKey,
      body: prepared.source.body,
      contentType: prepared.source.mimeType,
      cacheControl: "private, no-store",
    });
  }
  if (claim.downloadStorageKey !== undefined) {
    await putObject({
      storageKey: claim.downloadStorageKey,
      body: prepared.download.body,
      contentType: prepared.download.mimeType,
    });
  }
  await putObject({
    storageKey: claim.storageKey,
    body: prepared.display.body,
    contentType: prepared.display.mimeType,
  });
}

export function profileAssetUploadMetadata(
  claim: ProfileAssetStorageKeys,
  prepared: PreparedProfileAsset,
) {
  return {
    mimeType: prepared.display.mimeType,
    byteSize: prepared.display.body.byteLength,
    contentSha256: prepared.download.contentSha256,
    width: prepared.display.width,
    height: prepared.display.height,
    ...(claim.sourceStorageKey === undefined
      ? {}
      : {
          sourceMimeType: prepared.source.mimeType,
          sourceByteSize: prepared.source.body.byteLength,
          sourceContentSha256: prepared.source.contentSha256,
        }),
    ...(claim.downloadStorageKey === undefined
      ? {}
      : {
          downloadMimeType: prepared.download.mimeType,
          downloadByteSize: prepared.download.body.byteLength,
          downloadContentSha256: prepared.download.contentSha256,
        }),
  };
}
