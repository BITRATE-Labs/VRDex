import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { convexTest } from "convex-test";

import { api, internal } from "../../convex/_generated/api";
import { readEntry, type LibraryEntry, MAX_LIBRARY_ITEMS, LIBRARY_BATCH_SIZE } from "../../convex/_libraryEntry";
import schemaModule from "../../convex/schema";
import { clerkTestIdentity } from "./_clerkTestIdentity";

const schema = (schemaModule as unknown as { default?: typeof schemaModule }).default ?? schemaModule;
const modules = {
  "../../convex/_generated/api.ts": () => import("../../convex/_generated/api"),
  "../../convex/itemLibrary.ts": () => import("../../convex/itemLibrary"),
  "../../convex/apiTokens.ts": () => import("../../convex/apiTokens"),
};
const library = api.itemLibrary;
const page = { paginationOpts: { cursor: null, numItems: 24 } };

function sample(key = "acme.cool-coat"): LibraryEntry {
  return {
    key, title: "Cool coat", category: "Coats", creator: "Example",
    sourceUrl: "https://example.org/coat", stockVersion: "1.0", notes: "Two buttons",
    thumbnail: "", fits: [{ base: "Example body", revision: "2", status: "tested", notes: "Shorter hem" }],
  };
}

async function fixture() {
  const t = convexTest({ schema, modules });
  await t.run(async (ctx) => {
    for (const clerkUserId of ["first-owner", "second-owner"]) {
      await ctx.db.insert("users", { clerkUserId });
    }
  });
  return {
    t,
    first: t.withIdentity(clerkTestIdentity("first-owner")),
    second: t.withIdentity(clerkTestIdentity("second-owner")),
  };
}

describe("account item library", () => {
  it("requires a provisioned, signed-in account on every operation", async () => {
    const { t } = await fixture();
    for (const guest of [t, t.withIdentity(clerkTestIdentity("not-provisioned"))]) {
      const entry = sample();
      await assert.rejects(guest.query(library.listMine, page));
      await assert.rejects(guest.mutation(library.save, { entry, revision: null }));
      await assert.rejects(guest.mutation(library.importMissing, { entries: [entry] }));
      await assert.rejects(guest.mutation(library.remove, { key: entry.key, revision: 123 }));
    }
  });

  it("isolates matching keys, including guessed edit and removal requests", async () => {
    const { first, second } = await fixture();
    const entry = sample();
    await first.mutation(library.save, { entry, revision: null });
    const [item] = (await first.query(library.listMine, page)).page;
    assert.deepEqual(item.entry, entry);
    assert.deepEqual(Object.keys(item).sort(), ["entry", "revision", "updatedAt"]);
    assert.deepEqual((await second.query(library.listMine, page)).page, []);
    const replacement = { ...entry, title: "Changed" };
    await assert.rejects(second.mutation(library.save, { entry: replacement, revision: item.revision }), /LIBRARY_CONFLICT/);
    await assert.rejects(second.mutation(library.remove, { key: entry.key, revision: item.revision }), /LIBRARY_CONFLICT/);
    assert.deepEqual(await second.mutation(library.importMissing, { entries: [replacement] }), { added: 1, skipped: 0 });
    assert.deepEqual((await first.query(library.listMine, page)).page[0].entry, entry);
    assert.deepEqual((await second.query(library.listMine, page)).page[0].entry, replacement);
  });

  it("rejects stale edits and deletes and preserves a manual fit when reimporting", async () => {
    const { first } = await fixture();
    const entry = sample();
    const payload = { entries: [entry, entry] };
    assert.deepEqual(await first.mutation(library.importMissing, payload), { added: 1, skipped: 1 });
    const previous = (await first.query(library.listMine, page)).page[0];
    const updated = { ...entry, fits: [...entry.fits, { ...entry.fits[0], revision: "3" }] };
    await first.mutation(library.save, { entry: updated, revision: previous.revision });
    await assert.rejects(first.mutation(library.save, { entry, revision: null }), /LIBRARY_CONFLICT/);
    await assert.rejects(first.mutation(library.save, { entry, revision: previous.revision }), /LIBRARY_CONFLICT/);
    await assert.rejects(first.mutation(library.remove, { key: entry.key, revision: previous.revision }), /LIBRARY_CONFLICT/);
    assert.deepEqual(await first.mutation(library.importMissing, payload), { added: 0, skipped: 2 });
    const [fresh] = (await first.query(library.listMine, page)).page;
    assert.deepEqual(fresh.entry, updated);
    await first.mutation(library.remove, { key: entry.key, revision: fresh.revision });
    assert.deepEqual((await first.query(library.listMine, page)).page, []);
  });

  it("rejects unsupported URLs, photos, and invalid batches without a partial write", async () => {
    const { first } = await fixture();
    for (const bad of [
      { title: "  " }, { sourceUrl: "file:///unavailable" }, { sourceUrl: "https://user@example.org/" },
      { notes: "x".repeat(1201) }, { thumbnail: "https://example.org/track" }, { thumbnail: "data:text/html,hello" },
      { fits: [{ ...sample().fits[0], base: "" }] }, { fits: Array(13).fill(sample().fits[0]) },
    ]) {
      const entries = [sample("first"), { ...sample("second"), ...bad }];
      await assert.rejects(first.mutation(library.importMissing, { entries }), /INVALID_LIBRARY_ITEM/);
    }
    await assert.rejects(first.mutation(library.importMissing, { entries: Array(LIBRARY_BATCH_SIZE + 1).fill(sample()) }));
    assert.deepEqual((await first.query(library.listMine, page)).page, []);
  });

  it("indexes a pre-existing library without dropping edits, exposing keys, or changing outfit revisions", async () => {
    const { t, first, second } = await fixture();
    const piece = sample("archive.coat");
    const groups = [{ key: "look", title: "Snow", items: [piece.key], groups: [] }];
    const id = await t.run(async ctx => {
      const owner = (await ctx.db.query("users").collect()).find(row => row.clerkUserId === "first-owner")!;
      await ctx.db.insert("libraryItems", { ownerId: owner._id, entry: piece, revision: 20, updatedAt: 12 });
      return ctx.db.insert("libraryLayouts", { ownerId: owner._id, groups, revision: 7 });
    });
    const readIndex = () => t.run(async ctx => (await ctx.db.get(id))?.itemKeys ?? null);
    assert.equal(await readIndex(), null);
    const added = sample("lamp");
    const entries = [{ ...piece, title: "Another name" }, added, added];
    assert.deepEqual(await first.mutation(library.importMissing, { entries }), { added: 1, skipped: 2 });
    assert.deepEqual(await readIndex(), [piece.key, added.key]);
    assert.deepEqual(await first.query(library.listGroups, {}), { groups, revision: 7 });
    assert.deepEqual(await second.query(library.listGroups, {}), { groups: [], revision: 0 });
    assert.equal((await first.query(library.listMine, page)).page[0].entry.title, piece.title);
    const other = sample("different");
    await second.mutation(library.save, { entry: other, revision: null });
    const invalid = [{ ...groups[0], items: [other.key] }];
    await assert.rejects(first.mutation(library.saveGroups, { groups: invalid, revision: 7 }), /INVALID_LIBRARY_LAYOUT/);
    await first.mutation(library.remove, { key: piece.key, revision: 20 });
    assert.deepEqual(await readIndex(), [added.key]);
    const after = await first.query(library.listGroups, {});
    assert.deepEqual(after, { revision: 8, groups: [{ ...groups[0], items: [] }] });
    await first.mutation(library.save, { entry: piece, revision: null, membership: { groups: ["look"], revision: 8 } });
    assert.deepEqual(await readIndex(), [added.key, piece.key]);
    assert.deepEqual(await first.query(library.listGroups, {}), { groups, revision: 9 });
  });

  it("bounds a collection per owner and lets a full library reimport safely", async () => {
    const { first, second } = await fixture();
    const rows = Array.from({ length: MAX_LIBRARY_ITEMS }, (_, index) => sample("example." + index));
    for (let i = 0; i < rows.length; i += LIBRARY_BATCH_SIZE) {
      await first.mutation(library.importMissing, { entries: rows.slice(i, i + LIBRARY_BATCH_SIZE) });
    }
    assert.deepEqual(await first.mutation(library.importMissing, { entries: [rows[0]] }), { added: 0, skipped: 1 });
    await assert.rejects(first.mutation(library.save, { entry: sample("more"), revision: null }), /LIBRARY_FULL/);
    await assert.rejects(first.mutation(library.importMissing, { entries: [sample("more")] }), /LIBRARY_FULL/);
    const firstPage = await first.query(library.listMine, page);
    assert.equal(firstPage.page.length, 24);
    const last = rows.at(-1)!;
    const group = { key: "winter", title: "Winter", items: [last.key], groups: [] };
    await first.mutation(library.saveGroups, { groups: [group], revision: 0 });
    const [removable] = firstPage.page;
    await first.mutation(library.remove, { key: removable.entry.key, revision: removable.revision });
    assert.deepEqual(await first.query(library.listGroups, {}), { groups: [group], revision: 1 });
    await first.mutation(library.save, { entry: sample("replacement"), revision: null });
    await assert.rejects(first.mutation(library.save, { entry: sample("full"), revision: null }), /LIBRARY_FULL/);
    assert.equal(firstPage.isDone, false);
    const next = await first.query(library.listMine, { paginationOpts: { cursor: firstPage.continueCursor, numItems: 24 } });
    assert.notEqual(firstPage.page[0].entry.key, next.page[0].entry.key);
    await second.mutation(library.save, { entry: sample(), revision: null });
  });
});

describe("outfit and group ownership", () => {
  const firstGroup = { key: "look", title: "Layered", groups: ["pair"], items: ["coat"] };
  const pair = { key: "pair", title: "Two layers", groups: [], items: ["blouse", "tee"] };
  const outfit = { groups: [firstGroup, pair], revision: 0 };
  const entries = ["coat", "blouse", "tee"].map(sample);

  it("rejects guests, unowned items and stale layout revisions", async () => {
    const { t, first, second } = await fixture();
    await assert.rejects(t.query(library.listGroups));
    await assert.rejects(t.mutation(library.saveGroups, outfit));
    await first.mutation(library.importMissing, { entries });
    await first.mutation(library.saveGroups, outfit);
    assert.deepEqual(await first.query(library.listGroups), { ...outfit, revision: 1 });
    assert.deepEqual(await second.query(library.listGroups), { groups: [], revision: 0 });
    await assert.rejects(second.mutation(library.saveGroups, outfit), /INVALID_LIBRARY_LAYOUT/);
    await assert.rejects(first.mutation(library.saveGroups, outfit), /LIBRARY_CONFLICT/);
    await second.mutation(library.importMissing, { entries });
    await second.mutation(library.saveGroups, { ...outfit, groups: [pair] });
    assert.deepEqual((await first.query(library.listGroups)).groups, outfit.groups);
  });

  it("separates outfit images by owner and removes them on request or when ungrouped", async () => {
    const { t, first, second } = await fixture();
    const cover = "data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvB0ACAAdQvs51sv+BiOh/AAA=";
    await assert.rejects(t.query(library.listCovers, page));
    for (const person of [first, second]) await person.mutation(library.importMissing, { entries });
    const illustrated = { ...firstGroup, cover };
    await first.mutation(library.saveGroups, { groups: [illustrated, pair], revision: 0 });
    await second.mutation(library.saveGroups, outfit);
    const saved = () => first.query(library.listCovers, page).then(result => result.page);
    const expected = [{ key: firstGroup.key, cover }];
    assert.deepEqual(await saved(), expected);
    assert.deepEqual((await second.query(library.listCovers, page)).page, []);
    assert.deepEqual((await first.query(library.listGroups)).groups, outfit.groups);
    for (const bad of ["https://example.org/watch", "data:image/svg+xml,hello", cover + "A".repeat(48000)]) {
      await assert.rejects(first.mutation(library.saveGroups, {
        groups: [{ ...firstGroup, cover: bad }, pair], revision: 1,
      }), /INVALID_LIBRARY_LAYOUT/);
    }
    await first.mutation(library.saveGroups, { groups: [{ ...firstGroup, title: "Winter" }, pair], revision: 1 });
    await assert.rejects(first.mutation(library.saveGroups, { groups: [], revision: 1 }), /LIBRARY_CONFLICT/);
    assert.deepEqual(await saved(), expected);
    await first.mutation(library.saveGroups, { groups: [{ ...firstGroup, cover: "" }, pair], revision: 2 });
    assert.deepEqual(await saved(), []);
    await first.mutation(library.saveGroups, { groups: [illustrated, pair], revision: 3 });
    await second.mutation(library.saveGroups, { groups: [illustrated, pair], revision: 1 });
    await first.mutation(library.saveGroups, { groups: [pair], revision: 4 });
    assert.deepEqual(await saved(), []);
    assert.deepEqual((await second.query(library.listCovers, page)).page, expected);
  });

  it("rejects cycles and broken or duplicated links without changing the saved graph", async () => {
    const { first } = await fixture();
    await first.mutation(library.importMissing, { entries });
    await first.mutation(library.saveGroups, outfit);
    for (const groups of [
      [firstGroup], [pair, pair], [firstGroup, { ...pair, groups: ["look"] }],
      [{ ...pair, groups: ["pair"] }], [{ ...pair, items: ["blouse", "blouse"] }],
      [{ ...firstGroup, groups: ["pair", "pair"] }, pair],
      [{ ...pair, title: "  " }], [{ ...pair, key: "a/b" }], [{ ...pair, items: ["missing"] }],
    ]) {
      await assert.rejects(first.mutation(library.saveGroups, { groups, revision: 1 }), /INVALID_LIBRARY_LAYOUT/);
    }
    assert.deepEqual(await first.query(library.listGroups), { ...outfit, revision: 1 });
  });

  it("assigns shared pieces and unlinks them on deletion without losing the enclosing groups", async () => {
    const { first } = await fixture();
    await first.mutation(library.importMissing, { entries });
    await first.mutation(library.saveGroups, outfit);
    const entry = sample("shared");
    const save = { entry, revision: null, membership: { revision: 1, groups: ["pair", "look"] } };
    await first.mutation(library.save, save);
    const both = await first.query(library.listGroups);
    assert.equal(both.revision, 2);
    assert.ok(both.groups.every(g => g.items.includes("shared")));
    const added = (await first.query(library.listMine, page)).page.find(i => i.entry.key === entry.key)!;
    await first.mutation(library.remove, { key: entry.key, revision: added.revision });
    assert.deepEqual(await first.query(library.listGroups), { ...outfit, revision: 3 });
    await assert.rejects(first.mutation(library.save, save), /LIBRARY_CONFLICT/);
    await assert.rejects(first.mutation(library.save, {
      ...save, membership: { revision: 3, groups: ["nonexistent"] },
    }), /INVALID_LIBRARY_LAYOUT/);
    assert.equal((await first.query(library.listMine, page)).page.length, 3);
    await first.mutation(library.saveGroups, { groups: [], revision: 3 });
    assert.equal((await first.query(library.listMine, page)).page.length, 3);
  });
});

describe("Wardrobe desktop sync", () => {
  const sync = internal.itemLibrary;
  async function connected() {
    const { t, first } = await fixture();
    const [ownerId, other] = await t.run(async ctx =>
      (await ctx.db.query("users").collect()).map(u => u._id));
    return { t, first, ownerId, other };
  }

  it("requires a signed-in owner to grant sync, keeps it separate and supports revocation", async () => {
    const { t, first, ownerId } = await connected();
    const credential = {
      tokenPrefix: "vrdx_" + "e".repeat(24), verifierHash: "a".repeat(64),
      scopes: ["wardrobe:sync" as const], label: "Wardrobe desktop",
    };
    await assert.rejects(t.mutation(api.apiTokens.createPersonalToken, credential));
    await assert.rejects(t.mutation(internal.apiTokens.createDeveloperTokenForApiOwner,
      { ...credential, ownerUserId: ownerId }), /Connect Wardrobe/);
    await assert.rejects(first.mutation(api.apiTokens.createPersonalToken,
      { ...credential, scopes: ["wardrobe:sync", "developer:write"] }), /separate personal token/);
    const token = await first.mutation(api.apiTokens.createPersonalToken, credential);
    const validate = (scope: "wardrobe:sync" | "profile:read") => t.mutation(internal.apiTokens.validateBearerTokenHash, {
      tokenPrefix: credential.tokenPrefix, verifierHash: credential.verifierHash,
      routeClass: "authenticated_public_read", requiredScopes: [scope],
    });
    assert.equal(token.expiresAt, token.createdAt + 180_000);
    assert.equal((await validate("profile:read")).ok, false);
    const list = async () => (await first.query(api.apiTokens.listPersonalTokens, {}))?.find(row => row.id === token.id);
    assert.equal((await list())?.expiresAt, token.expiresAt);
    assert.equal((await validate("wardrobe:sync")).ok, true);
    assert.equal((await list())?.expiresAt, undefined);
    assert.equal((await validate("profile:read")).ok, false);
    await first.mutation(api.apiTokens.revokePersonalToken, { tokenId: token.id });
    assert.equal((await validate("wardrobe:sync")).ok, false);
  });

  it("pins pages, tracks edits and unlinked removals, and isolates identical keys", async () => {
    const { t, first, ownerId, other } = await connected();
    const entry = sample();
    const keys = [entry.key];
    const wrote = await t.mutation(sync.syncWrite, { ownerId, version: 0, items: [entry] });
    const pageArgs = { ownerId, keys, ...wrote, kind: "items" as const };
    assert.deepEqual(await t.query(sync.syncPage, pageArgs), [entry]);
    const second = await t.query(sync.syncHead, { ownerId: other, since: -1 });
    assert.deepEqual(second, { account: other, version: 0, layout: 0, groups: [], changed: [], keys: [] });
    await assert.rejects(t.query(sync.syncPage, { ...pageArgs, ownerId: other, version: 0 }), /CONFLICT/);
    assert.deepEqual(await t.query(sync.syncHead, { ownerId, since: wrote.version }), { account: ownerId, ...wrote });
    const before = (await first.query(library.listMine, page)).page[0];
    await first.mutation(library.save, { entry: { ...entry, title: "New title" }, revision: before.revision });
    const after = await t.query(sync.syncHead, { ownerId, since: wrote.version });
    assert.deepEqual("changed" in after && after.changed, keys);
    await assert.rejects(t.query(sync.syncPage, pageArgs), /CONFLICT/);
    await assert.rejects(t.mutation(sync.syncWrite, { ownerId, ...wrote, items: [entry] }), /CONFLICT/);
    const saved = (await first.query(library.listMine, page)).page[0];
    assert.equal(saved.entry.title, "New title");
    await first.mutation(library.remove, { key: entry.key, revision: saved.revision });
    const removed = await t.query(sync.syncHead, { ownerId, since: after.version });
    assert.deepEqual("keys" in removed && removed.keys, []);
    assert.deepEqual("changed" in removed && removed.changed, []);
    assert.ok(removed.version > after.version);
  });

  it("requires an explicit thumbnail even when a desktop clears a picture", async () => {
    const { t, ownerId } = await connected();
    const thumbnail = "data:image/webp;base64,UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==";
    const original = { ...sample(), thumbnail };
    const first = await t.mutation(sync.syncWrite, { ownerId, version: 0, items: [original] });
    const missing: Partial<LibraryEntry> = { ...sample() };
    delete missing.thumbnail;
    assert.throws(() => readEntry(missing), /Invalid library entry/);
    await assert.rejects(t.mutation(sync.syncWrite, { ownerId, ...first, items: [missing as LibraryEntry] }));
    const opts = { ownerId, keys: [original.key], kind: "items" as const };
    assert.deepEqual(await t.query(sync.syncPage, { ...opts, ...first }), [original]);
    const cleared = await t.mutation(sync.syncWrite, { ownerId, ...first, items: [sample()] });
    assert.deepEqual(await t.query(sync.syncPage, { ...opts, ...cleared }), [sample()]);
  });

  it("commits a layout with its item, preserves covers, and rejects collisions atomically", async () => {
    const { t, first, ownerId } = await connected();
    const cover = "data:image/webp;base64,UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==";
    const group = { key: "dusk", title: "Dusk", items: ["boots"], groups: [] };
    const firstWrite = await t.mutation(sync.syncWrite, {
      ownerId, version: 0, items: [sample("boots")], groups: [{ ...group, cover }],
    });
    const write = await t.mutation(sync.syncWrite, {
      ownerId, ...firstWrite, items: [], groups: [{ ...group, title: "Evening" }],
    });
    const read = await t.query(sync.syncPage, { ownerId, ...write, keys: ["dusk"], kind: "covers" });
    assert.deepEqual(read, [{ key: "dusk", cover }]);
    await assert.rejects(t.mutation(sync.syncWrite, { ownerId, ...write, items: [sample("dusk")] }), /LAYOUT/);
    await assert.rejects(t.mutation(sync.syncWrite, { ownerId, ...write, items: [sample("new")], groups: [] }), /LIBRARY_CONFLICT_MISSING_GROUP/);
    await assert.rejects(t.mutation(sync.syncWrite, {
      ownerId, ...write, items: [sample("new")], groups: [group, { ...group, key: "new" }],
    }), /LAYOUT/);
    assert.deepEqual((await first.query(library.listMine, page)).page.map(row => row.entry.key), ["boots"]);
    const upload = { ownerId, ...write, items: [sample("cuff"), sample("cuff")] };
    await assert.rejects(t.mutation(sync.syncWrite, upload), /BATCH/);
    const entries = [sample("boots"), sample("hat"), sample("hat")];
    assert.deepEqual(await first.mutation(library.importMissing, { entries }), { added: 1, skipped: 2 });
    const diff = await t.query(sync.syncHead, { ownerId, since: write.version });
    assert.deepEqual("changed" in diff && diff.changed, ["hat"]);
    const layout = await first.query(library.listGroups, {});
    await first.mutation(library.saveGroups, { revision: layout.revision, groups: [] });
    const final = await t.query(sync.syncHead, { ownerId, since: diff.version });
    assert.deepEqual("groups" in final && final.groups, []);
  });
});
