import {
  LIBRARY_BATCH_SIZE, LIBRARY_FORMAT, MAX_LIBRARY_ITEMS, LibraryInputError, readLibrary,
  type LibraryEntry, type LibraryItem, type LibraryGroup, OUTFIT_FORMAT, readGroups,
} from "./library-data";

// At most 1,024 × 32 KiB of entries, 120 small covers, and formatting.
export const CATALOG_MB = 48;

export function exportLibrary(items: LibraryItem[], groups: LibraryGroup[] = []) {
  const entries = items.map(item => item.entry);
  const result = groups.length
    ? { format: OUTFIT_FORMAT, items: entries, groups }
    : { format: LIBRARY_FORMAT, items: entries };
  return JSON.stringify(result, null, 2);
}

export type LibraryBundle = { entries: LibraryEntry[]; groups: LibraryGroup[] };

class OutfitImportError extends LibraryInputError {}

export function importProblem(error: unknown, size: number) {
  if (size > CATALOG_MB * 1024 * 1024) return `Choose a Wardrobe export up to ${CATALOG_MB} MB.`;
  if (error instanceof SyntaxError) return "This file isn't valid JSON. Try a fresh Wardrobe export.";
  if (error instanceof OutfitImportError) return "Check the outfits and covers. Include every piece and set they use.";
  if (error instanceof LibraryInputError) return "Check the file format and item details in your Wardrobe export.";
  return "Couldn't read this file. Check that you can open it and try again.";
}

export async function parseWardrobe(file: Pick<File, "size" | "text">): Promise<LibraryBundle> {
  // Bound both item photos and the optional larger outfit renders in a full backup.
  if (file.size > CATALOG_MB * 1024 * 1024) throw new LibraryInputError();
  const raw = await file.text();
  const data = JSON.parse(raw.replace(/^\uFEFF/, ""));
  if (data?.format !== OUTFIT_FORMAT) return { entries: readLibrary(data), groups: [] };
  const { groups, ...body } = data;
  if (Object.keys(body).some(key => key !== "format" && key !== "items")) throw new LibraryInputError();
  const empty = Array.isArray(body.items) && !body.items.length;
  const entries = empty ? [] : readLibrary({ ...body, format: LIBRARY_FORMAT });
  try {
    return { entries, groups: readGroups(groups, entries.map(item => item.key)) };
  } catch (error) {
    if (error instanceof LibraryInputError) throw new OutfitImportError();
    throw error;
  }
}

export async function parseLibraryFile(file: Pick<File, "size" | "text">) {
  return (await parseWardrobe(file)).entries;
}

export function reviewLibrary(entries: LibraryEntry[], items: LibraryItem[]) {
  const existing = new Set(items.map((row) => row.entry.key));
  const missing = entries.filter((entry) => !existing.has(entry.key));
  return {
    missing,
    skipped: entries.length - missing.length,
    excess: Math.max(0, existing.size + missing.length - MAX_LIBRARY_ITEMS),
  };
}

export type ImportBatch = (entries: LibraryEntry[]) => Promise<{ added: number; skipped: number }>;

export async function importLibrary(
  entries: LibraryEntry[],
  write: ImportBatch,
  progress: (count: number) => void,
) {
  let total = 0;
  for (let i = 0; i < entries.length; i += LIBRARY_BATCH_SIZE) {
    const batch = entries.slice(i, i + LIBRARY_BATCH_SIZE);
    const { added } = await write(batch);
    total += added;
    progress(i + batch.length);
  }
  return total;
}
