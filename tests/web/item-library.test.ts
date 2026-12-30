import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { makeLibraryThumbnail, pictureErrorMessage } from "../../apps/web/src/app/account/library/library-thumbnail";
import { applyTransfer, reviewTransfer, type LibraryActions } from "../../apps/web/src/app/account/library/library-review";
import {
  groupAncestors, groupItemKeys, groupRoots, layoutChanges, mergeGroups, saveGroup, ungroup, withCovers,
} from "../../apps/web/src/app/account/library/library-groups";
import {
  CATALOG_MB, exportLibrary, importProblem, parseLibraryFile, parseWardrobe, reviewLibrary, importLibrary,
} from "../../apps/web/src/app/account/library/library-transfer";
import {
  MAX_LIBRARY_ITEMS, LIBRARY_FORMAT, LIBRARY_BATCH_SIZE, type LibraryItem,
} from "../../apps/web/src/app/account/library/library-data";

import {
  categories, categoryMatches, categoryOptions, sectionOf, sectionValue,
} from "../../apps/web/src/app/account/library/library-categories";

function fixture(index: number): LibraryItem {
  return {
    entry: {
      key: "stock.coat-" + index,
      title: "Winter coat " + index,
      creator: "Example",
      sourceUrl: "https://example.org/coat",
      category: "Coats",
      stockVersion: "1",
      notes: "Stock collar",
      fits: [
        { base: "Example A", revision: "2.3", status: "tested", notes: "New collar" },
        { base: "Example B", revision: "", status: "planned", notes: "" },
      ],
      thumbnail: "",
    },
    revision: 200, updatedAt: 100,
  };
}

const makeFile = (value: unknown) => new Blob([JSON.stringify(value)]);

describe("private item library file transfer", () => {
  it("distinguishes invalid pictures from missing browser support and keeps native errors private", async () => {
    const reason = (type: string, size = 1) => makeLibraryThumbnail({ type, size } as File).catch(pictureErrorMessage);
    assert.match(await reason("text/plain"), /12 MB/);
    assert.match(await reason("image/jpeg", 13 * 1024 * 1024), /12 MB/);
    assert.match(await reason("image/png"), /browser.*WebP/);
    assert.doesNotMatch(pictureErrorMessage(new Error("sensitive name")), /sensitive/);
  });

  it("round trips fits without server timestamps or internal fields", async () => {
    const items = [fixture(0), fixture(1)];
    const result = exportLibrary(items);
    const entries = items.map(row => row.entry);
    assert.deepEqual(JSON.parse(result), { format: LIBRARY_FORMAT, items: entries });
    assert.deepEqual(await parseLibraryFile({ size: result.length, text: async () => "\uFEFF" + result }), entries);
  });

  it("round trips a library above the earlier size and item limits", async () => {
    const items = Array.from({ length: MAX_LIBRARY_ITEMS }, (_, i) => fixture(i));
    for (const row of items) row.entry.notes = "x".repeat(1200);
    const text = exportLibrary(items);
    const result = await parseLibraryFile({ size: 14 * 1024 * 1024, text: async () => text });
    assert.equal(result.length, MAX_LIBRARY_ITEMS);
    assert.deepEqual(result.at(-1), items.at(-1)!.entry);
  });

  it("refuses duplicate keys, unknown fields, paths and oversized exports before writing", async () => {
    const item = fixture(0).entry;
    const file = { format: LIBRARY_FORMAT, items: [item] };
    for (const bad of [
      { ...file, items: [item, item] }, { ...file, format: "editor/internal" }, { ...file, ownerId: "external" },
      { ...file, items: [{ ...item, originalPath: "package.zip" }] },
      { ...file, items: [{ ...item, sourceUrl: "file:///etc" }] },
      { ...file, items: [{ ...item, fits: [{ ...item.fits[0], localId: 3 }] }] },
      { ...file, items: Array.from({ length: MAX_LIBRARY_ITEMS + 1 }, (_, index) => fixture(index).entry) },
    ]) await assert.rejects(parseLibraryFile(makeFile(bad)));
    let read = false;
    await assert.rejects(parseLibraryFile({ size: CATALOG_MB * 1024 * 1024 + 1, text: async () => { read = true; return ""; } }));
    assert.equal(read, false);
  });

  it("counts only missing items against space, independent of edited titles", () => {
    const rows = Array.from({ length: MAX_LIBRARY_ITEMS - 1 }, (_, index) => fixture(index));
    const changed = { ...rows[0].entry, title: "Local title" };
    const missing = [fixture(MAX_LIBRARY_ITEMS).entry, fixture(MAX_LIBRARY_ITEMS + 1).entry];
    assert.deepEqual(reviewLibrary([changed, ...missing], rows), { missing, skipped: 1, excess: 1 });
  });

  it("retries an interrupted batch without replacing changes or counting concurrent inserts", async () => {
    const count = LIBRARY_BATCH_SIZE * 2 + 1;
    const rows = Array.from({ length: count }, (_, index) => fixture(index));
    const entries = rows.map(row => row.entry);
    const recorded: number[] = [];
    await assert.rejects(importLibrary(entries, async batch => {
      if (batch[0].key !== entries[0].key) throw new Error("offline");
      return { added: batch.length, skipped: 0 };
    }, n => recorded.push(n)), /offline/);
    assert.deepEqual(recorded, [LIBRARY_BATCH_SIZE]);
    const { missing } = reviewLibrary(entries, rows.slice(0, recorded[0]));
    const added = await importLibrary(missing, async batch => {
      const skipped = batch.length === 1 ? 1 : 0;
      return { added: batch.length - skipped, skipped };
    }, n => recorded.push(n));
    assert.equal(added, LIBRARY_BATCH_SIZE);
    assert.deepEqual(recorded, [LIBRARY_BATCH_SIZE, LIBRARY_BATCH_SIZE, missing.length]);
  });
});

describe("outfit navigation and transfer", () => {
  const [a, b, c] = [fixture(1), fixture(2), fixture(3)];
  const keys = [a.entry.key, b.entry.key, c.entry.key];
  const shared = { key: "pair", title: "Pair", items: keys.slice(1), groups: [] };
  const outfit = { key: "outfit", title: "Outfit", items: [keys[0]], groups: ["pair"] };
  const sibling = { ...outfit, key: "again", title: "Second" };
  const groups = [outfit, shared, sibling];

  it("can split a set, reuse it, ungroup it in both parents, and restore either parent", () => {
    const extra = { key: "sub", title: "Nested", items: [keys[2]], groups: [] };
    const split = saveGroup(groups, extra, "pair");
    assert.deepEqual(split[1].items, [keys[1]]);
    assert.deepEqual(groupAncestors(split, "sub"), new Set(["pair", "outfit", "again"]));
    assert.deepEqual(groupItemKeys(split, "outfit"), keys);
    assert.deepEqual(groupRoots(split), [outfit, sibling]);
    assert.deepEqual(ungroup(split, "sub"), groups);
    const both = ungroup(groups, "pair");
    assert.deepEqual(both.map(g => g.items), [keys, keys]);
    assert.deepEqual(ungroup(both, "outfit"), [both[1]]);
    assert.deepEqual(groupRoots(ungroup([outfit, shared], "outfit")), [shared]);
  });

  it("reads each piece once across overlapping paths and keeps direct cover order", () => {
    const combo = { key: "combo", title: "All", items: [keys[1]], groups: ["again", "outfit"] };
    assert.deepEqual(groupItemKeys([...groups, combo], "combo"), [keys[1], keys[0], keys[2]]);
    const edit = { ...shared, title: "Two" };
    assert.deepEqual(saveGroup(groups, edit), [outfit, edit, sibling]);
  });

  it("backs up covers once and uploads only changed images", async () => {
    const cover = "data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvB0ACAAdQvs51sv+BiOh/AAA=";
    const links = { groups, revision: 6 };
    const full = withCovers(links, [{ key: outfit.key, cover }, { key: "unrelated", cover }]);
    const portable = exportLibrary([a, b, c], full.groups);
    const parsed = await parseWardrobe(new Blob([portable]));
    assert.equal(parsed.groups[0].cover, cover);
    assert.deepEqual(parsed.groups, full.groups);
    assert.deepEqual(layoutChanges(links, full), full);
    assert.deepEqual(layoutChanges(full, full), links);
    assert.deepEqual(layoutChanges(full, links).groups[0], { ...outfit, cover: "" });
    assert.deepEqual(mergeGroups(full.groups, groups, keys), full.groups);
    await assert.rejects(parseWardrobe(new Blob([portable.replace(cover, "file:///private")])));
  });

  it("distinguishes a missing outfit member from file size, syntax and item errors", async () => {
    const file = makeFile({ format: "vrdex.library/2", items: [], groups: [shared] });
    await assert.rejects(parseWardrobe(file), error => /Include every piece/.test(importProblem(error, file.size)));
    assert.match(importProblem(new SyntaxError(), 50), /JSON/);
    assert.match(importProblem(new Error(), CATALOG_MB * 1024 * 1024 + 1), /MB/);
    await assert.rejects(parseWardrobe(makeFile({})), error => /item details/.test(importProblem(error, 2)));
  });

  it("round-trips a nested export and preserves edited groups on a second import", async () => {
    const portable = JSON.parse(exportLibrary([a, b, c], groups));
    assert.equal(portable.format, "vrdex.library/2");
    const saved = await parseWardrobe(makeFile(portable));
    assert.deepEqual(saved.groups, groups);
    assert.deepEqual(saved.entries.map(i => i.key), keys);
    const edited = { ...shared, title: "My title" };
    const merged = mergeGroups([edited], saved.groups, keys);
    assert.deepEqual(merged, [edited, outfit, sibling]);
    assert.deepEqual(mergeGroups(merged, saved.groups, keys), merged);
    assert.deepEqual((await parseWardrobe(makeFile(JSON.parse(exportLibrary([a]))))).groups, []);
    for (const invalid of [
      { ...portable, groups: [outfit] }, { ...portable, groups: [{ ...shared, path: "private" }] },
      { ...portable, groups: [{ ...shared, items: [null] }] }, { ...portable, ownerId: "outside" },
      { ...portable, groups: Array(121).fill(shared) },
    ]) await assert.rejects(parseWardrobe(makeFile(invalid)));
  });
});

describe("library filters", () => {
  it("distinguishes broad sections from same-named categories and preserves custom entries", () => {
    assert.equal(new Set(categories).size, categories.length);
    assert.equal(sectionOf("stage & dj"), "Worlds");
    assert.equal(sectionOf("Shaders"), "Resources");
    assert.equal(categoryMatches("Lighting", sectionValue("Worlds")), true);
    assert.equal(categoryMatches("Lighting", "Worlds"), false);
    assert.equal(categoryMatches("Glasses", sectionValue("Worlds")), false);
    assert.equal(categoryMatches("Tableware", sectionValue("Custom")), true);
    assert.deepEqual(categoryOptions(["Lighting", "Tableware", "Lighting", ""]), [
      { section: "Worlds", names: ["Lighting"] }, { section: "Custom", names: ["Tableware"] },
    ]);
  });
});

describe("missing images on a repeat import", () => {
  const image = "data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvB0ACAAdQvs51sv+BiOh/AAA=";
  const current = fixture(1);
  const entry = { ...current.entry, thumbnail: image };
  const set = { key: "outerwear", title: "Outerwear", items: [entry.key], groups: [] };
  const layout = { groups: [set], revision: 7 };
  const bundle = { entries: [entry], groups: [{ ...set, cover: image }] };

  it("requires an explicit choice and keeps existing images", () => {
    const untouched = reviewTransfer([current], layout, bundle, false);
    assert.equal(untouched.available, 2);
    assert.equal(untouched.total, 0);
    assert.deepEqual(untouched.groups, layout.groups);
    const filled = { ...current, entry };
    const again = reviewTransfer([filled], { ...layout, groups: bundle.groups }, bundle, true);
    assert.equal(again.available, 0);
    assert.equal(again.total, 0);
  });

  it("ignores changed metadata, fits and outfit members even when the key matches", () => {
    for (const edit of [{ title: "Different" }, { creator: "Someone" }, { notes: "Now fitted" }, { fits: [] }]) {
      const changed = [{ ...current, entry: { ...current.entry, ...edit } }];
      const modified = { ...layout, groups: [{ ...set, items: [] }] };
      assert.equal(reviewTransfer(changed, modified, bundle, true).available, 0);
    }
  });

  it("uses existing revisions and updates only the blanks, including an outfit-only repair", async () => {
    const changes = reviewTransfer([current], layout, bundle, true);
    const calls: string[] = [];
    const actions: LibraryActions = {
      write: async () => assert.fail("No inserts expected"),
      savePicture: async change => {
        assert.deepEqual(change, { entry, revision: current.revision });
        calls.push("piece");
      },
      saveGroups: async next => {
        assert.deepEqual(next, { revision: 7, groups: bundle.groups });
        calls.push("set");
      },
    };
    const progress: number[] = [];
    assert.equal(await applyTransfer(changes, actions, n => progress.push(n)), "Added 2 images");
    assert.deepEqual(progress, [1, changes.total]);
    assert.equal(changes.total, 2);
    const retry = reviewTransfer([{ ...current, entry }], layout, bundle, true);
    progress.length = 0;
    assert.equal(await applyTransfer(retry, actions, n => progress.push(n)), "Added 1 image");
    assert.deepEqual(progress, [1]);
    assert.deepEqual(calls, ["piece", "set", "set"]);
    assert.equal(current.entry.thumbnail, "");
  });

  it("advances once after the outfit commit and never reports a failed layout as saved", async () => {
    const extra = { ...set, key: "spare" };
    const incoming = { ...bundle, groups: [...bundle.groups, extra] };
    const change = reviewTransfer([{ ...current, entry }], layout, incoming, true);
    const steps: number[] = [];
    const actions: LibraryActions = {
      write: async () => assert.fail("unexpected items"),
      savePicture: async () => assert.fail("unexpected pictures"),
      saveGroups: async () => { throw new Error("revision conflict"); },
    };
    await assert.rejects(applyTransfer(change, actions, n => steps.push(n)), /revision conflict/);
    assert.deepEqual(steps, []);
    await applyTransfer(change, { ...actions, saveGroups: async () => {} }, n => steps.push(n));
    assert.deepEqual(steps, [2]);
    assert.equal(change.total, 2);
  });

  it("stops before touching the outfit on a concurrent edit", async () => {
    const changes = reviewTransfer([current], layout, bundle, true);
    await assert.rejects(applyTransfer(changes, {
      write: async () => assert.fail("No inserts expected"),
      savePicture: async () => { throw new Error("revision conflict"); },
      saveGroups: async () => assert.fail("Must stop on conflict"),
    }, () => {}), /revision conflict/);
  });
});
