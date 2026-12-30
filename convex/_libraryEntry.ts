import { v, type Infer } from "convex/values";

export const MAX_LIBRARY_ITEMS = 1_024;
export const LIBRARY_BATCH_SIZE = 16;
export const LIBRARY_FORMAT = "vrdex.library/1";

const fit = v.object({
  base: v.string(),
  revision: v.string(),
  status: v.union(v.literal("planned"), v.literal("fitted"), v.literal("tested")),
  notes: v.string(),
});

export const entryFields = v.object({
  key: v.string(),
  title: v.string(),
  category: v.string(),
  creator: v.string(),
  sourceUrl: v.string(),
  stockVersion: v.string(),
  notes: v.string(),
  fits: v.array(fit),
  thumbnail: v.string(),
});

export const itemFields = v.object({
  entry: entryFields,
  revision: v.number(),
  updatedAt: v.number(),
});

export type LibraryFit = Infer<typeof fit>;
export type LibraryEntry = Infer<typeof entryFields>;
export type LibraryItem = Infer<typeof itemFields>;

export class LibraryInputError extends Error {
  constructor() {
    super("Invalid library entry");
  }
}

function check(condition: unknown): asserts condition {
  if (!condition) throw new LibraryInputError();
}

function fields(value: unknown, allowed: string[]): Record<string, unknown> {
  check(value && typeof value === "object" && !Array.isArray(value));
  check(Object.keys(value).every((key) => allowed.includes(key)));
  return value as Record<string, unknown>;
}

function text(value: unknown, limit: number, required = false) {
  check(typeof value === "string" && value.length <= limit && !value.includes("\0"));
  const trimmed = value.trim();
  check(!required || trimmed.length > 0);
  return trimmed;
}

function source(value: unknown) {
  const link = text(value, 500);
  if (!link) return link;
  let parsed: URL;
  try {
    parsed = new URL(link);
  } catch {
    throw new LibraryInputError();
  }
  check(parsed.protocol === "https:" && !parsed.username && !parsed.password);
  return link;
}

function readFit(value: unknown): LibraryFit {
  const row = fields(value, Object.keys(fit.fields));
  const status = row.status;
  check(status === "planned" || status === "fitted" || status === "tested");
  return {
    base: text(row.base, 120, true),
    revision: text(row.revision, 80),
    status,
    notes: text(row.notes, 1200),
  };
}

// Accept only a small inline WebP. No remote URLs, SVG, or arbitrary data schemes.
export function readLibraryPhoto(value: unknown, limit = 18_000) {
  const url = text(value, limit);
  if (!url) return "";
  const prefix = "data:image/webp;base64,";
  check(url.startsWith(prefix));
  const encoded = url.slice(prefix.length);
  check(encoded.length % 4 === 0 && /^UklGR[A-Za-z0-9+/]+={0,2}$/.test(encoded));
  // The first 12 bytes are RIFF, a 32-bit container size and WEBP.
  const header = atob(encoded.slice(0, 16));
  check(header.slice(0, 4) === "RIFF" && header.slice(8) === "WEBP");
  const bytes = encoded.length / 4 * 3 - (encoded.endsWith("==") ? 2 : Number(encoded.endsWith("=")));
  const size = new DataView(Uint8Array.from(header, (char) => char.charCodeAt(0)).buffer);
  check(bytes >= 30 && size.getUint32(4, true) + 8 === bytes);
  return url;
}

export function readEntry(input: unknown): LibraryEntry {
  const row = fields(input, Object.keys(entryFields.fields));
  const key = text(row.key, 120, true);
  check(/^[\w][\w.-]*$/.test(key) && key === row.key);
  check(Array.isArray(row.fits) && row.fits.length <= 12);
  const entry = {
    key,
    title: text(row.title, 120, true),
    category: text(row.category, 60),
    creator: text(row.creator, 120),
    sourceUrl: source(row.sourceUrl),
    stockVersion: text(row.stockVersion, 80),
    notes: text(row.notes, 1200),
    fits: row.fits.map(readFit),
    thumbnail: readLibraryPhoto(row.thumbnail),
  };
  check(new TextEncoder().encode(JSON.stringify(entry)).byteLength <= 32768);
  return entry;
}

export function readLibrary(input: unknown): LibraryEntry[] {
  const file = fields(input, ["format", "items"]);
  check(file.format === LIBRARY_FORMAT && Array.isArray(file.items));
  check(file.items.length > 0 && file.items.length <= MAX_LIBRARY_ITEMS);
  const entries = file.items.map(readEntry);
  check(new Set(entries.map((entry) => entry.key)).size === entries.length);
  return entries;
}
