import sharp from "sharp";

import { allowedDestinationArtworkUrl, groupIconThumbnailUrl, type DestinationKind } from "../../../../../workers/group-telemetry/profile-link-destination.mjs";
import { fetchProfileAssetSourceUrl, ProfileAssetSourceMimeTypeError } from "./profile-asset-source-import";

// Reuse the image importer's HTTPS, DNS pinning, redirect and streamed 12MB boundary.
// Decode to a bounded static thumbnail or profile portrait.
export type DestinationArtworkSize = 128 | 512 | "banner";
export async function prepareProfileLinkDestinationArtwork(
  source: string,
  kind: DestinationKind,
  size: DestinationArtworkSize = 128,
  fetchSource = fetchProfileAssetSourceUrl,
): Promise<Uint8Array> {
  const deadline = performance.now() + 10_000;
  const read = (href: string, totalTimeoutMs: number) => fetchSource(href, {
    totalTimeoutMs,
    assertSourceUrl(url) {
      if (!allowedDestinationArtworkUrl(url.href, kind)) throw new Error("Unsupported destination artwork source");
    },
  });
  const imported = await read(source, 10_000).catch((error: unknown) => {
    // Reject the binary body. Only a known group icon may fall back to its
    // provider thumbnail, with the same redirect checks and time budget.
    if (!(error instanceof ProfileAssetSourceMimeTypeError) || error.mimeType !== "application/octet-stream" ||
        kind !== "vrchat_group" || size === "banner") throw error;
    const thumbnail = groupIconThumbnailUrl(source);
    const remaining = Math.floor(deadline - performance.now());
    if (!thumbnail || remaining <= 0) throw error;
    return read(thumbnail, remaining);
  });
  return sanitizeProfileLinkDestinationArtwork(imported.body, imported.mimeType, size);
}

export async function sanitizeProfileLinkDestinationArtwork(body: Uint8Array, mimeType: string, size: DestinationArtworkSize = 128): Promise<Uint8Array> {
  if (body.byteLength > 12 * 1024 * 1024) throw new Error("Destination artwork too large");
  if (!["image/png", "image/jpeg", "image/webp"].includes(mimeType)) {
    throw new Error("Destination artwork must be raster");
  }
  const pipeline = sharp(body, { animated: false, failOn: "warning", limitInputPixels: 4096 * 4096 });
  const metadata = await pipeline.metadata();
  if (!["png", "jpeg", "webp"].includes(metadata.format ?? "")) throw new Error("Unsupported artwork encoding");
  const resized = size === "banner"
    ? pipeline.rotate().resize(1280, 640, { fit: "inside", withoutEnlargement: true })
    : pipeline.rotate().resize(size, size, { fit: "cover" });
  const image = await resized.webp({ quality: 80 }).toBuffer();
  if (image.byteLength > (size === 128 ? 128 : 512) * 1024) throw new Error("Destination thumbnail too large");
  return image;
}
