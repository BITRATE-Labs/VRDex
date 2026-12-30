import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import { ConvexError, v } from "convex/values";
import {
  coverFields, groupFields, groupLinks, layoutFields, readGroups, withinLinkBudget, type LibraryGroup,
} from "./_libraryGroups";
import { requireActiveBrowserSessionSubject } from "./_browserSessionAuthority";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import {
  entryFields, itemFields, LIBRARY_BATCH_SIZE, MAX_LIBRARY_ITEMS,
  readEntry, type LibraryEntry,
} from "./_libraryEntry";

function owned(ctx: QueryCtx, ownerId: Id<"users">) {
  return ctx.db.query("libraryItems")
    .withIndex("by_owner_key", (q) => q.eq("ownerId", ownerId));
}

// Keys belong to the importing account. Knowing someone else's item key
// never makes that row a candidate for a read, edit or delete.
function find(ctx: QueryCtx, ownerId: Id<"users">, key: string) {
  return ctx.db.query("libraryItems")
    .withIndex("by_owner_key", (q) => q.eq("ownerId", ownerId).eq("entry.key", key))
    .unique();
}

function view({ entry, revision, updatedAt }: Doc<"libraryItems">) {
  return { entry, revision, updatedAt };
}

function normalize(entry: LibraryEntry) {
  try {
    return readEntry(entry);
  } catch {
    throw new ConvexError("INVALID_LIBRARY_ITEM");
  }
}

function checkCapacity(total: number) {
  if (total > MAX_LIBRARY_ITEMS) throw new ConvexError("LIBRARY_FULL");
}

function newItem(ownerId: Id<"users">, entry: LibraryEntry) {
  const now = Date.now();
  return { ownerId, entry, revision: now, updatedAt: now };
}

function layout(ctx: QueryCtx, ownerId: Id<"users">) {
  return ctx.db.query("libraryLayouts")
    .withIndex("by_owner", q => q.eq("ownerId", ownerId)).unique();
}

type Layout = Doc<"libraryLayouts"> | null;

// A pre-index library can hold at most 160 pieces. Read it once on its first
// write. Later validation never has to read all of the owner's thumbnails.
async function itemKeys(ctx: QueryCtx, ownerId: Id<"users">, current: Layout) {
  if (current?.itemKeys) return current.itemKeys;
  const legacy = await owned(ctx, ownerId).take(161);
  if (legacy.length > 160) throw new ConvexError("LIBRARY_CONFLICT");
  return legacy.map(row => row.entry.key);
}

async function insertMissing(ctx: MutationCtx, ownerId: Id<"users">, entries: LibraryEntry[]) {
  const current = await layout(ctx, ownerId);
  const keys = new Set(await itemKeys(ctx, ownerId, current));
  const next = entries.filter(({ key }) => {
    if (keys.has(key)) return false;
    keys.add(key);
    return true;
  });
  if (current?.groups.some(group => keys.has(group.key))) throw new ConvexError("INVALID_LIBRARY_LAYOUT");
  checkCapacity(keys.size);
  // Serialize concurrent inserts on the same owner row. A new piece by
  // itself does not change the revision of the user's outfit membership.
  if (next.length || !current?.itemKeys) {
    const index = { itemKeys: [...keys] };
    if (current) await ctx.db.patch(current._id, index);
    else await ctx.db.insert("libraryLayouts", { ownerId, groups: [], revision: 0, ...index });
    for (const entry of next) await ctx.db.insert("libraryItems", newItem(ownerId, entry));
  }
  return next.map(entry => entry.key);
}

function covers(ctx: QueryCtx, ownerId: Id<"users">) {
  return ctx.db.query("libraryCovers").withIndex("by_owner_key", q => q.eq("ownerId", ownerId));
}

// Keep the images out of the layout document and its subscription. A membership
// change should never require uploading or downloading all existing images.
export const listCovers = query({
  args: { paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(coverFields),
  handler: async (ctx, { paginationOpts }) => {
    const { userId } = await requireActiveBrowserSessionSubject(ctx);
    const page = await covers(ctx, userId).paginate({
      ...paginationOpts,
      numItems: Math.min(16, paginationOpts.numItems),
      maximumBytesRead: 1024 * 1024,
    });
    return { ...page, page: page.page.map(({ key, cover }) => ({ key, cover })) };
  },
});

async function updateCover(ctx: MutationCtx, ownerId: Id<"users">, key: string, cover: string) {
  const row = await ctx.db.query("libraryCovers")
    .withIndex("by_owner_key", q => q.eq("ownerId", ownerId).eq("key", key)).unique();
  if (row && !cover) await ctx.db.delete(row._id);
  else if (row) await ctx.db.patch(row._id, { cover });
  else if (cover) await ctx.db.insert("libraryCovers", { ownerId, key, cover });
}

async function storeLinks(ctx: MutationCtx, ownerId: Id<"users">, previous: LibraryGroup[], next: LibraryGroup[]) {
  const retained = new Set(next.map(g => g.key));
  for (const { key } of previous) {
    if (!retained.has(key)) await updateCover(ctx, ownerId, key, "");
  }
  const links = [];
  for (const { cover, ...group } of next) {
    // An omitted cover is unchanged. An empty string explicitly clears it.
    if (cover !== undefined) await updateCover(ctx, ownerId, group.key, cover);
    links.push(group);
  }
  return links;
}

export const listGroups = query({
  args: {},
  returns: layoutFields,
  handler: async ctx => {
    const { userId } = await requireActiveBrowserSessionSubject(ctx);
    const row = await layout(ctx, userId);
    return { revision: row?.revision ?? 0, groups: row?.groups ?? [] };
  },
});

async function writeLayout(
  ctx: MutationCtx, userId: Id<"users">, args: { groups: LibraryGroup[]; revision: number },
) {
  const current = await layout(ctx, userId);
  if ((current?.revision ?? 0) !== args.revision) throw new ConvexError("LIBRARY_CONFLICT");
  const pieces = await itemKeys(ctx, userId, current);
  let groups: LibraryGroup[];
  try {
    groups = readGroups(args.groups, pieces);
  } catch {
    throw new ConvexError("INVALID_LIBRARY_LAYOUT");
  }
  const links = await storeLinks(ctx, userId, current?.groups ?? [], groups);
  const data = { groups: links, revision: args.revision + 1, itemKeys: pieces };
  if (current) await ctx.db.patch(current._id, data);
  else await ctx.db.insert("libraryLayouts", { ...data, ownerId: userId });
}

// A single compare-and-swap lets a split or ungroup change several parents together.
export const saveGroups = mutation({
  args: { groups: v.array(groupFields), revision: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { userId } = await requireActiveBrowserSessionSubject(ctx);
    await writeLayout(ctx, userId, args);
    await markChange(ctx, userId, []);
    return null;
  },
});

async function unlinkPiece(ctx: MutationCtx, ownerId: Id<"users">, key: string) {
  const current = await layout(ctx, ownerId);
  if (!current) return;
  const keys = await itemKeys(ctx, ownerId, current);
  const linked = current.groups.some(g => g.items.includes(key));
  await ctx.db.patch(current._id, {
    itemKeys: keys.filter(id => id !== key),
    ...(linked ? {
      groups: current.groups.map(g => ({ ...g, items: g.items.filter(id => id !== key) })),
      revision: current.revision + 1,
    } : {}),
  });
}

export const listMine = query({
  args: { paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(itemFields),
  handler: async (ctx, { paginationOpts }) => {
    const { userId } = await requireActiveBrowserSessionSubject(ctx);
    const page = await owned(ctx, userId).paginate({
      ...paginationOpts,
      numItems: Math.min(72, paginationOpts.numItems),
      maximumBytesRead: 1024 * 1024,
    });
    return { ...page, page: page.page.map(view) };
  },
});

async function setMembership(
  ctx: MutationCtx, ownerId: Id<"users">, key: string, update: { groups: string[]; revision: number },
) {
  const row = await layout(ctx, ownerId);
  if (!row || row.revision !== update.revision) throw new ConvexError("LIBRARY_CONFLICT");
  const picked = new Set(update.groups);
  if (picked.size !== update.groups.length || row.groups.filter(g => picked.has(g.key)).length !== picked.size) {
    throw new ConvexError("INVALID_LIBRARY_LAYOUT");
  }
  const groups = row.groups.map(group => {
    const include = picked.has(group.key);
    if (include === group.items.includes(key)) return group;
    const items = include ? [...group.items, key] : group.items.filter(id => id !== key);
    return { ...group, items };
  });
  if (!withinLinkBudget(groups)) throw new ConvexError("INVALID_LIBRARY_LAYOUT");
  await ctx.db.patch(row._id, { groups, revision: row.revision + 1 });
}

async function replaceEntry(ctx: MutationCtx, current: Doc<"libraryItems">, entry: LibraryEntry) {
  await ctx.db.patch(current._id, {
    entry, revision: Math.max(current.revision + 1, Date.now()), updatedAt: Date.now(),
  });
}

export const save = mutation({
  args: {
    entry: entryFields, revision: v.union(v.null(), v.number()),
    membership: v.optional(v.object({ groups: v.array(v.string()), revision: v.number() })),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { userId } = await requireActiveBrowserSessionSubject(ctx);
    const entry = normalize(args.entry);
    const current = await find(ctx, userId, entry.key);
    if ((current?.revision ?? null) !== args.revision) throw new ConvexError("LIBRARY_CONFLICT");
    if (args.membership) await setMembership(ctx, userId, entry.key, args.membership);
    if (current) {
      await replaceEntry(ctx, current, entry);
    } else {
      const inserted = await insertMissing(ctx, userId, [entry]);
      if (!inserted.length) throw new ConvexError("LIBRARY_CONFLICT");
    }
    await markChange(ctx, userId, [entry.key]);
    return null;
  },
});

export const remove = mutation({
  args: { key: v.string(), revision: v.number() },
  returns: v.null(),
  handler: async (ctx, { key, revision }) => {
    const { userId } = await requireActiveBrowserSessionSubject(ctx);
    const current = await find(ctx, userId, key);
    if (!current || current.revision !== revision) throw new ConvexError("LIBRARY_CONFLICT");
    await unlinkPiece(ctx, userId, key);
    await ctx.db.delete(current._id);
    await markChange(ctx, userId, [], key);
    return null;
  },
});

export const importMissing = mutation({
  args: { entries: v.array(entryFields) },
  returns: v.object({ added: v.number(), skipped: v.number() }),
  handler: async (ctx, { entries }) => {
    const { userId } = await requireActiveBrowserSessionSubject(ctx);
    if (!entries.length || entries.length > LIBRARY_BATCH_SIZE) {
      throw new ConvexError("INVALID_LIBRARY_BATCH");
    }
    const inserted = await insertMissing(ctx, userId, entries.map(normalize));
    if (inserted.length) await markChange(ctx, userId, inserted);
    return { added: inserted.length, skipped: entries.length - inserted.length };
  },
});


function stateFor(ctx: QueryCtx, ownerId: Id<"users">) {
  return ctx.db.query("libraryChanges").withIndex("by_owner", q => q.eq("ownerId", ownerId)).unique();
}

// Keep the latest write per piece, bounded by the same limit as the collection.
// The layout revision alone misses thumbnail changes and loose item deletions.
async function markChange(ctx: MutationCtx, ownerId: Id<"users">, keys: string[], removed?: string) {
  const current = await stateFor(ctx, ownerId);
  const version = Math.max((current?.version ?? 0) + 1, Date.now());
  const index = new Map(current?.changes.map(row => [row.key, row.version]));
  for (const key of keys) index.set(key, version);
  if (removed !== undefined) index.delete(removed);
  const changes = Array.from(index, ([key, version]) => ({ key, version }));
  if (current) await ctx.db.patch(current._id, { version, changes });
  else await ctx.db.insert("libraryChanges", { ownerId, version, changes });
  return version;
}

function stale() {
  throw new ConvexError("LIBRARY_CONFLICT");
}

async function expectVersion(ctx: QueryCtx, ownerId: Id<"users">, version: number) {
  if (((await stateFor(ctx, ownerId))?.version ?? 0) !== version) stale();
}

// These functions are internal. The web server supplies the authenticated user's
// ID. Device commands never identify another account or gain browser authority.
const syncHeader = { account: v.id("users"), version: v.number() };

export const syncHead = internalQuery({
  returns: v.union(
    v.object(syncHeader),
    v.object({
      ...syncHeader, keys: v.array(v.string()), changed: v.array(v.string()),
      groups: v.array(groupLinks), layout: v.number(),
    }),
  ),
  args: { ownerId: v.id("users"), since: v.number() },
  handler: async (ctx, { ownerId, since }) => {
    const state = await stateFor(ctx, ownerId);
    const version = state?.version ?? 0;
    const header = { account: ownerId, version };
    if (since === version) return header;
    const row = await layout(ctx, ownerId);
    const keys = await itemKeys(ctx, ownerId, row);
    const changed = since < 0 || since > version ? keys
      : (state?.changes ?? []).filter(r => r.version > since).map(r => r.key);
    return { ...header, keys, changed, groups: row?.groups ?? [], layout: row?.revision ?? 0 };
  },
});

async function getCover(ctx: QueryCtx, ownerId: Id<"users">, key: string) {
  const row = await ctx.db.query("libraryCovers")
    .withIndex("by_owner_key", q => q.eq("ownerId", ownerId).eq("key", key)).unique();
  return { key, cover: row?.cover ?? "" };
}

export const syncPage = internalQuery({
  returns: v.union(v.array(entryFields), v.array(coverFields)),
  args: {
    ownerId: v.id("users"), version: v.number(), keys: v.array(v.string()),
    kind: v.union(v.literal("items"), v.literal("covers")),
  },
  handler: async (ctx, { ownerId, keys, version, kind }) => {
    await expectVersion(ctx, ownerId, version);
    if (keys.length > 40 || keys.some(k => k.length > 120)) throw new ConvexError("INVALID_LIBRARY_BATCH");
    if (kind === "covers") return Promise.all(keys.map(key => getCover(ctx, ownerId, key)));
    return Promise.all(keys.map(async key => {
      const row = await find(ctx, ownerId, key);
      if (!row) throw new ConvexError("LIBRARY_CONFLICT");
      return row.entry;
    }));
  },
});

async function upsertBatch(ctx: MutationCtx, ownerId: Id<"users">, entries: LibraryEntry[]) {
  const missing: LibraryEntry[] = [];
  for (const entry of entries) {
    const row = await find(ctx, ownerId, entry.key);
    if (row) await replaceEntry(ctx, row, entry);
    else missing.push(entry);
  }
  if (missing.length) await insertMissing(ctx, ownerId, missing);
}

export const syncWrite = internalMutation({
  returns: v.object({ version: v.number() }),
  args: {
    ownerId: v.id("users"), version: v.number(), items: v.array(entryFields),
    groups: v.optional(v.array(groupFields)),
  },
  handler: async (ctx, { ownerId, version, items, groups }) => {
    await expectVersion(ctx, ownerId, version);
    const keys = items.map(e => e.key);
    if ((!items.length && groups === undefined) || items.length > 48 || new Set(keys).size !== keys.length) {
      throw new ConvexError("INVALID_LIBRARY_BATCH");
    }
    await upsertBatch(ctx, ownerId, items.map(normalize));
    if (groups !== undefined) {
      const row = await layout(ctx, ownerId);
      // Desktop sync never implicitly deletes an outfit or its picture.
      const retained = new Set(groups.map(g => g.key));
      if (row?.groups.some(g => !retained.has(g.key))) {
        throw new ConvexError("LIBRARY_CONFLICT_MISSING_GROUP");
      }
      await writeLayout(ctx, ownerId, { groups, revision: row?.revision ?? 0 });
    }
    return { version: await markChange(ctx, ownerId, keys) };
  },
});

export async function clearTestLibrary(ctx: MutationCtx, ownerId: Id<"users">) {
  const current = await layout(ctx, ownerId);
  if (current) await ctx.db.delete(current._id);
  const sync = await stateFor(ctx, ownerId);
  if (sync) await ctx.db.delete(sync._id);
  const photos = await covers(ctx, ownerId).collect();
  await Promise.all(photos.map(row => ctx.db.delete(row._id)));
  const rows = await owned(ctx, ownerId).take(MAX_LIBRARY_ITEMS);
  await Promise.all(rows.map((row) => ctx.db.delete(row._id)));
}
