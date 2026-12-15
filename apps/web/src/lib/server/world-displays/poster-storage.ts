import { createHash } from "node:crypto";
import type { FunctionReturnType } from "convex/server";
import type { api } from "../../../../../../convex/_generated/api";
import { deleteProfileAssetObjects, getProfileAssetObject, putProfileAssetObject } from "../profile-asset-storage";
import { detectedRasterMimeType, validatedProfileAssetRaster } from "../profile-asset-validation";
import { fetchProfileAssetSourceUrl, ProfileAssetSourceHttpError } from "../profile-asset-source-import";
import { PROFILE_ASSET_MAX_STORED_BYTES } from "../../profile-asset-limits";

export class PosterInputError extends Error {}

export type Reservation = FunctionReturnType<typeof api.worldDisplayPosters.reserve>;
type Input = { body: Uint8Array; mimeType: string };
const digest = (body: Uint8Array) => createHash("sha256").update(body).digest("hex");

export function posterKey(id: string) {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) throw new Error("Invalid poster");
  return `profile-assets/world-displays/${id}.webp`;
}

// Retired IDs are never reused. A failed delete keeps its own retry lease
// without blocking confirmation for the rest of the cleanup batch.
export async function deleteExpiredPosters(
  ids: Reservation["posterId"][], remove = deleteProfileAssetObjects,
) {
  const results = await Promise.allSettled(ids.map(async id => {
    await remove([posterKey(id)]);
    return id;
  }));
  return results.flatMap(result => result.status === "fulfilled" ? [result.value] : []);
}

export async function readStoredPoster(id: string) {
  const object = await getProfileAssetObject(posterKey(id));
  return object?.contentType === "image/webp" ? object.body : null;
}

async function eventImage(source: NonNullable<Reservation["source"]>): Promise<Input> {
  if (!source.artworkId) return fetchProfileAssetSourceUrl(source.url);
  const { readEventArtwork } = await import("../event-intake-api");
  const response = await readEventArtwork(source.eventId, source.artworkId);
  if (!response.ok) throw new ProfileAssetSourceHttpError(response.status);
  const body = new Uint8Array(await response.arrayBuffer());
  if (digest(body) !== source.hash) throw new PosterInputError("Artwork changed");
  return { body, mimeType: "image/webp" };
}

// Bound and decode once. No uploaded bytes, filenames, camera metadata or
// third-party URLs enter the public image service.
export async function preparePoster({ body, mimeType }: Input) {
  if (body.byteLength > PROFILE_ASSET_MAX_STORED_BYTES || detectedRasterMimeType(body) !== mimeType)
    throw new Error("Invalid poster");
  const raster = await validatedProfileAssetRaster(body);
  const { data, info } = await raster.rotate()
    .resize(1536, 1536, { fit: "inside", withoutEnlargement: true })
    .flatten({ background: "#fff" }).webp({ quality: 92 }).toBuffer({ resolveWithObject: true });
  return { body: data, width: info.width, height: info.height, sha256: digest(data) };
}

export async function storePoster(reservation: Reservation, file: Input | null, deps = {
  fromEvent: eventImage, put: putProfileAssetObject,
}) {
  const { source, posterId, writeUntil } = reservation;
  const image = source ? await deps.fromEvent(source).catch(cause => {
    if (cause instanceof ProfileAssetSourceHttpError && (cause.status === 404 || cause.status === 410))
      throw new PosterInputError("Unavailable artwork");
    throw cause;
  }) : file;
  if (!image || (source && file)) throw new PosterInputError("Invalid source");
  // Only decode the supplied input here. A timeout in either storage direction
  // must remain retryable even when the original image is still valid.
  const { body, ...metadata } = await preparePoster(image).catch(() => {
    throw new PosterInputError("Invalid poster");
  });
  const remaining = writeUntil - Date.now();
  if (remaining <= 0) throw new Error("Upload expired");
  await deps.put({
    storageKey: posterKey(posterId), body, contentType: "image/webp",
    cacheControl: "private, no-store", signal: AbortSignal.timeout(remaining),
  });
  return { posterId, ...metadata };
}
