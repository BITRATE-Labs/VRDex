import { MAX_COVER_LENGTH } from "./library-data";

const webpPrefix = "data:image/webp;base64,";
const maxDataLength = 18_000;

type Kind = "piece" | "cover";

export function isLibraryThumbnail(value: string, kind: Kind = "piece") {
  return value.length <= (kind === "cover" ? MAX_COVER_LENGTH : maxDataLength) && value.startsWith(webpPrefix)
    && /^[A-Za-z0-9+/]+={0,2}$/.test(value.slice(webpPrefix.length));
}

function encodeThumbnail(bitmap: ImageBitmap, kind: Kind) {
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Image resizing unavailable.");

  // Scale from the original at each step. Never save the input file, even when it is small.
  const edges = kind === "cover" ? [720, 600, 480, 384, 320, 256, 192] : [320, 256, 192, 128, 96];
  for (const edge of edges) {
    const scale = Math.min(1, edge / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    context.imageSmoothingQuality = "high";
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.86, 0.7, 0.54]) {
      const result = canvas.toDataURL("image/webp", quality);
      // Some browsers silently return PNG when they cannot encode WebP.
      if (!result.startsWith(webpPrefix)) throw new Error("WebP unavailable.");
      if (isLibraryThumbnail(result, kind)) return result;
    }
  }
  throw new Error("Image too large.");
}

export async function makeLibraryThumbnail(file: File, kind: Kind = "piece") {
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > 12 * 1024 * 1024) {
    throw new Error("Choose a JPG, PNG or WebP up to 12 MB.");
  }

  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  try {
    return encodeThumbnail(bitmap, kind);
  } finally {
    bitmap.close();
  }
}
