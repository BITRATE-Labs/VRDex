import sharp from "sharp";
import { sha256, type Poster, type Sheet, type Tile } from "./release";

export type ReadPoster = (poster: Poster) => Promise<Uint8Array | null>;

// Detailed 2048px RGB layouts can exceed the hosting response limit. Keep
// dimensions and UVs exact and use indexed colour only for large responses.
async function fitResponse(bytes: Buffer) {
  if (bytes.byteLength <= 4_300_000) return bytes;
  const indexed = await sharp(bytes).png({ palette: true, colours: 256, effort: 2 }).toBuffer();
  return indexed.byteLength <= 4_300_000 ? indexed : null;
}

async function verifiedSource(poster: Poster, read: ReadPoster) {
  const source = await read(poster);
  return source && sha256(source) === poster.sha256 ? source : null;
}

// A previous render attests to the encoding, not the continued existence of
// its inputs. Check each distinct object before reusing a strong validator.
export async function verifySources(sheet: Sheet, read: ReadPoster) {
  const seen = new Set<string>();
  for (const { poster } of sheet.tiles) {
    if (seen.has(poster.artworkId)) continue;
    if (!await verifiedSource(poster, read)) return false;
    seen.add(poster.artworkId);
  }
  return true;
}

async function prepareTile({ poster, width, height, inset }: Tile, read: ReadPoster) {
  const source = await verifiedSource(poster, read);
  if (!source) return null;
  const image = sharp(source, { limitInputPixels: 50_000_000, failOn: "error" });
  const meta = await image.metadata();
  if (meta.format !== "webp" || (meta.pages ?? 1) !== 1 ||
      meta.width !== poster.width || meta.height !== poster.height) return null;
  image.flatten({ background: "#fff" }).resize(width, height, { fit: "fill" });
  if (inset) image.extend({ top: inset, bottom: inset, left: inset, right: inset, extendWith: "copy" });
  return image.png().toBuffer();
}

// Gallery cells share one size. Keep the prepared tile only for this render
// so a repeated assignment doesn't download and decode the same poster twice.
export async function render(sheet: Sheet, read: ReadPoster) {
  const layers = [];
  const prepared = new Map<string, Buffer>();
  for (const tile of sheet.tiles) {
    const { poster, x, y, inset } = tile;
    const input = prepared.get(poster.artworkId) ?? await prepareTile(tile, read);
    if (!input) return null;
    if (!inset) return fitResponse(input);
    prepared.set(poster.artworkId, input);
    layers.push({ input, left: x - inset, top: y - inset });
  }
  return fitResponse(await sharp({ create: {
    width: sheet.width, height: sheet.height, channels: 3, background: "#202020",
  } }).composite(layers).removeAlpha().png().toBuffer());
}
