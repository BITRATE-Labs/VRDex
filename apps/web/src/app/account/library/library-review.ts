import { readEntry, type LibraryGroup, type LibraryItem, type LibraryLayout } from "./library-data";
import { mergeGroups } from "./library-groups";
import { importLibrary, reviewLibrary, type ImportBatch, type LibraryBundle } from "./library-transfer";

type Picture = Pick<LibraryItem, "entry" | "revision">;
export type LibraryActions = {
  write: ImportBatch;
  savePicture: (patch: Picture) => Promise<void>;
  saveGroups: (next: LibraryLayout) => Promise<void>;
};

function piecePictures(items: LibraryItem[], { entries }: LibraryBundle): Picture[] {
  const sources = new Map(entries.filter(e => e.thumbnail).map(e => [e.key, e]));
  const updates: Picture[] = [];
  for (const { entry, revision } of items) {
    const source = sources.get(entry.key);
    if (!source || entry.thumbnail) continue;
    // Canonicalize field order, including the order of keys inside each fit.
    const match = readEntry({ ...source, thumbnail: "" });
    if (JSON.stringify(readEntry(entry)) !== JSON.stringify(match)) continue;
    updates.push({ entry: { ...entry, thumbnail: source.thumbnail }, revision });
  }
  return updates;
}

function outfitPictures(current: LibraryGroup[], { groups }: LibraryBundle) {
  const incoming = new Map(groups.filter(g => g.cover).map(g => [g.key, g]));
  const covers = new Map<string, string>();
  for (const group of current) {
    const source = incoming.get(group.key);
    if (!source?.cover || group.cover || source.title !== group.title) continue;
    if (JSON.stringify(source.items) !== JSON.stringify(group.items)) continue;
    if (JSON.stringify(source.groups) !== JSON.stringify(group.groups)) continue;
    covers.set(group.key, source.cover);
  }
  return covers;
}

function merge(items: LibraryItem[], current: LibraryGroup[], bundle: LibraryBundle) {
  const keys = [...items.map(item => item.entry.key), ...bundle.entries.map(entry => entry.key)];
  try {
    return mergeGroups(current, bundle.groups, keys);
  } catch {
    return null;
  }
}

export function reviewTransfer(items: LibraryItem[], layout: LibraryLayout, bundle: LibraryBundle, fill: boolean) {
  const { missing, skipped, excess } = reviewLibrary(bundle.entries, items);
  const pictures = piecePictures(items, bundle);
  const covers = outfitPictures(layout.groups, bundle);
  const merged = merge(items, layout.groups, bundle);
  const newGroups = merged?.slice(layout.groups.length) ?? [];
  const groups = merged?.map(group => {
    const cover = fill && covers.get(group.key);
    return cover ? { ...group, cover } : group;
  });
  const available = covers.size + pictures.length;
  const count = fill ? available : 0;
  return {
    missing, skipped, excess, newGroups, available, count, pictures: fill ? pictures : [],
    covers: fill ? groups?.filter(g => covers.has(g.key)) ?? [] : [],
    revision: layout.revision, groups, total: missing.length + newGroups.length + count,
  };
}

function label(amount: number, singular: string) {
  return amount ? amount + " " + singular + (amount === 1 ? "" : "s") : "";
}

export async function applyTransfer(
  review: ReturnType<typeof reviewTransfer>,
  actions: LibraryActions,
  progress: (count: number) => void,
) {
  const { missing, newGroups, revision, groups, pictures, count, covers } = review;
  if (!groups || review.excess || !review.total) throw new Error("Invalid selection");
  const added = await importLibrary(missing, actions.write, progress);
  let done = missing.length;
  for (const update of pictures) {
    await actions.savePicture(update);
    progress(++done);
  }
  if (newGroups.length || covers.length) {
    await actions.saveGroups({ revision, groups });
    progress(review.total);
  }
  const changes = [label(added, "item"), label(newGroups.length, "group"), label(count, "image")];
  const parts = changes.filter(Boolean);
  return parts.length ? "Added " + new Intl.ListFormat("en", { type: "conjunction" }).format(parts) : "";
}
