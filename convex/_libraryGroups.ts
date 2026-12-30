import { v, type Infer } from "convex/values";
import { LibraryInputError, MAX_LIBRARY_ITEMS, readLibraryPhoto } from "./_libraryEntry";

// References are local to one owner. A garment can occur in multiple looks.
export const MAX_LIBRARY_GROUPS = 120;
export const OUTFIT_FORMAT = "vrdex.library/2";
export const MAX_COVER_LENGTH = 48_000;
export const groupLinks = v.object({
  key: v.string(), title: v.string(), items: v.array(v.string()), groups: v.array(v.string()),
});
export const groupFields = v.object({ ...groupLinks.fields, cover: v.optional(v.string()) });
export type LibraryGroup = Infer<typeof groupFields>;
export const coverFields = v.object({ key: v.string(), cover: v.string() });
export type LibraryCover = Infer<typeof coverFields>;
export const layoutFields = v.object({ revision: v.number(), groups: v.array(groupFields) });
export type LibraryLayout = Infer<typeof layoutFields>;

function ensure(condition: unknown): asserts condition {
  if (!condition) throw new LibraryInputError();
}

function isKey(key: unknown): key is string {
  return typeof key === "string" && /^[\w][\w.-]{0,119}$/.test(key);
}

function keys(input: unknown, candidates: Set<string>) {
  ensure(Array.isArray(input) && input.length <= candidates.size);
  ensure(new Set(input).size === input.length && input.every(key => candidates.has(key)));
  return input as string[];
}

function readGroup(entry: unknown, pieces: Set<string>, groups: Set<string>): LibraryGroup {
  ensure(entry && typeof entry === "object" && !Array.isArray(entry));
  const row = entry as Record<string, unknown>;
  ensure(Object.keys(row).every(key => Object.keys(groupFields.fields).includes(key)));
  ensure(isKey(row.key) && typeof row.title === "string");
  ensure(row.title.trim().length && row.title.length <= 120 && !row.title.includes("\0"));
  return {
    key: row.key, title: row.title.trim(),
    ...(row.cover === undefined ? {} : { cover: readLibraryPhoto(row.cover, MAX_COVER_LENGTH) }),
    items: keys(row.items, pieces), groups: keys(row.groups, groups),
  };
}

function checkNesting(groups: LibraryGroup[]) {
  const graph = new Map(groups.map(group => [group.key, group.groups]));
  const done = new Set<string>();
  const visiting = new Set<string>();
  function visit(key: string) {
    if (done.has(key)) return;
    ensure(!visiting.has(key));
    visiting.add(key);
    for (const child of graph.get(key)!) visit(child);
    visiting.delete(key);
    done.add(key);
  }
  for (const group of groups) visit(group.key);
}

export function withinLinkBudget(groups: LibraryGroup[]) {
  return groups.reduce((sum, g) => sum + g.items.length + g.groups.length, 0) <= 3000;
}

export function readGroups(input: unknown, pieceKeys: string[]) {
  ensure(Array.isArray(input) && input.length <= MAX_LIBRARY_GROUPS);
  const pieces = new Set(pieceKeys);
  const names = new Set<string>();
  for (const group of input) {
    ensure(group && isKey(group.key) && !names.has(group.key) && !pieces.has(group.key));
    names.add(group.key);
  }
  const groups = input.map(g => readGroup(g, pieces, names));
  // Keep one atomic layout well below the document limit, including long custom keys.
  ensure(withinLinkBudget(groups));
  checkNesting(groups);
  return groups;
}

// A partial upload can reference pieces saved in earlier requests. Validate
// key syntax and the whole graph here. The mutation checks owner membership.
export function readSyncGroups(input: unknown) {
  ensure(Array.isArray(input) && input.length <= MAX_LIBRARY_GROUPS);
  const pieces = new Set<string>();
  for (const group of input) {
    ensure(Array.isArray(group?.items) && group.items.length <= MAX_LIBRARY_ITEMS);
    for (const key of group.items) {
      ensure(isKey(key));
      pieces.add(key);
    }
  }
  ensure(pieces.size <= MAX_LIBRARY_ITEMS);
  return readGroups(input, [...pieces]);
}
