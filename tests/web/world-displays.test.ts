import assert from "node:assert/strict";
import { it } from "node:test";
import sharp from "sharp";
import { WorldDisplayDirectorySchema, WorldDisplayLineupSchema } from "../../packages/api-contracts/src/world-displays";
import { api } from "../../convex/_generated/api";
import { displayFixture } from "../backend/_worldDisplayFixture";
import { release, sha256, type Channel } from "../../apps/web/src/lib/server/world-displays/release";
import { serveDisplay } from "../../apps/web/src/lib/server/world-displays/serve";

const display = "orbit-spawn";
const origin = "https://example.org/api/v0/world-displays/" + display + "/";
const filename = (bank: number, kind = "lineup") =>
  kind + "-" + String(bank).padStart(2, "0") + (kind === "lineup" ? ".json" : ".png");
type Source = Parameters<typeof serveDisplay>[3];
function request(source: Source, path: string, init?: RequestInit) {
  return serveDisplay(new Request(origin + path, init), display, path.split("/"), source);
}

async function setup() {
  const f = await displayFixture();
  const store = new Map<string, Uint8Array>();
  const source: Source = {
    slots: args => f.t.query(api.worldDisplays.publicSlots, args),
    channel: args => f.t.query(api.worldDisplays.publicChannel, args),
    read: async p => store.get(p.artworkId) ?? null,
  };
  const fetch = (path: string, init?: RequestInit) => request(source, path, init);
  return { f, store, source, fetch };
}

it("reads updated public sets at fixed addresses, handles conditional requests and withdraws old content", async () => {
  const { f, fetch } = await setup();
  assert.equal((await fetch("display.json")).status, 404);
  await f.approve();
  const response = await fetch("display.json");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.equal(response.headers.has("x-vrdex-public-mirror"), false);
  const directory = await response.text();
  const mirror = await fetch("pages/display.json");
  assert.equal(await mirror.text(), directory);
  assert.equal(mirror.headers.get("x-vrdex-public-mirror"), "approved");
  assert.equal(mirror.headers.get("x-vrdex-release"), sha256(directory));
  assert.equal(mirror.headers.get("cache-control"), "public, max-age=0, must-revalidate");
  assert.equal(mirror.headers.get("etag"), '"' + sha256(directory) + '"');
  const [group] = WorldDisplayDirectorySchema.parse(JSON.parse(directory)).groups;
  assert.ok(group?.lineup);
  assert.deepEqual(group.featured, [0, 0, 0]);
  assert.deepEqual(group.gallery, [0, 0, 0]);
  assert.deepEqual(group.prints, Array(48).fill(0));
  const file = filename(group.lineup.bank);
  const lineup = await fetch("pages/" + file);
  assert.equal(lineup.headers.get("x-vrdex-release"), sha256(directory));
  const text = await lineup.text();
  assert.doesNotMatch(text, /Internal|Private|Hidden|artwork|roleLabel|performers|profile|broadcast|publicLinks/i);
  const data = WorldDisplayLineupSchema.parse(JSON.parse(text));
  assert.equal(data.displayRevision, group.lineup.revision);
  assert.deepEqual(data.events[0].lineup.map((s: { displayLabel: string }) => s.displayLabel), ["Violet b2b Cyan", "Amber"]);
  assert.equal(data.events[0].id, f.eventId);
  const options = { headers: { "If-None-Match": "W/" + lineup.headers.get("etag") } };
  assert.equal((await fetch(file, options)).status, 304);
  const head = await fetch(file, { method: "HEAD" });
  assert.equal(head.headers.get("content-length"), String(Buffer.byteLength(text)));
  assert.equal(await head.text(), "");
  await f.t.run(ctx => ctx.db.patch(f.slotId, { displayLabel: "Amber & Dawn" }));
  const [after] = (await (await fetch("display.json")).json()).groups;
  assert.equal(after.revision, group.revision);
  assert.notEqual(after.lineup.revision, group.lineup.revision);
  const changedFile = filename(after.lineup.bank);
  const changed = await fetch(changedFile, options);
  assert.equal(changed.status, 200);
  assert.equal((await changed.json()).events[0].lineup[0].displayLabel, "Amber & Dawn");
  const [c] = await f.edit();
  await f.as("owner").mutation(api.worldDisplays.save, {
    channelId: c.id, prints: c.prints, expectedVersion: c.version, lineups: false, shareOnPages: false,
  });
  for (const prefix of ["", "pages/"]) {
    assert.deepEqual((await (await fetch(prefix + "display.json")).json()).groups, []);
    assert.equal((await fetch(prefix + changedFile, { headers: { "If-None-Match": "*" } })).status, 404);
  }
});

it("serves only the assigned bytes, verifies UVs and rechecks publication before sending a rendered image", async () => {
  const { f, store, source, fetch } = await setup();
  const bytes = await sharp({ create: { width: 99, height: 160, channels: 3, background: "#ef476f" } }).webp().toBuffer();
  const poster = await f.addPoster(f.eventId, sha256(bytes), 99, 160);
  store.set(poster.artworkId, bytes);
  await f.approve(0, [poster]);
  const [c] = await f.edit();
  const prints = c.prints.map((_, i) => [0, 1, 4, 12].includes(i) ? poster.artworkId : null);
  const [before] = (await (await fetch("display.json")).json()).groups;
  await f.as("owner").mutation(api.worldDisplays.save, { channelId: c.id, prints, lineups: true, shareOnPages: true, expectedVersion: 1 });
  const [group] = (await (await fetch("display.json")).json()).groups;
  assert.deepEqual(before.lineup, group.lineup);
  assert.notEqual(before.revision, group.revision);
  assert.deepEqual((await (await fetch("pages/display.json")).json()).groups, [before]);
  const featured = filename(group.featured[0], "featured");
  const gallery = filename(group.gallery[0], "gallery");
  for (const path of [featured, gallery]) assert.equal((await fetch("pages/" + path)).status, 404);
  const image = await fetch(featured);
  assert.equal(image.headers.get("content-type"), "image/png");
  const meta = await sharp(await image.arrayBuffer()).metadata();
  assert.deepEqual([meta.format, meta.width, meta.height], ["png", 99, 160]);
  let reads = 0;
  const get = source.read;
  source.read = p => { reads++; return get(p); };
  const sheet = await fetch(gallery);
  assert.equal(reads, 1);
  const etag = sheet.headers.get("etag")!;
  assert.match(etag, /^W\/"[a-f0-9]{64}"$/);
  const conditional = { headers: { "If-None-Match": '"other", ' + etag } };
  assert.equal((await fetch(gallery, conditional)).status, 304);
  assert.equal(reads, 1);
  assert.equal((await fetch(featured, conditional)).status, 200);
  const { data, info } = await sharp(await sheet.arrayBuffer()).raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([info.width, info.height], group.gallery.slice(1));
  for (let i = 0; i < 12; i++) {
    const [x, y, w, h] = group.prints.slice(i * 4, (i + 1) * 4);
    if (![0, 3, 11].includes(i)) {
      assert.deepEqual([x, y, w, h], [0, 0, 0, 0]);
      continue;
    }
    assert.deepEqual([w, h], [99, 160]);
    const offset = ((info.height - y - h) * info.width + x) * info.channels;
    assert.ok(data[offset] > 220 && data[offset + 1] < 90);
  }
  store.set(poster.artworkId, new Uint8Array(512));
  assert.equal((await fetch(featured)).status, 404);
  source.read = async () => {
    await f.t.run(ctx => ctx.db.patch(f.eventId, { publicationState: "draft_private" }));
    return bytes;
  };
  assert.equal((await fetch(featured)).status, 404);
  assert.equal((await fetch(gallery)).status, 404);
  assert.equal((await fetch(gallery, conditional)).status, 404);
});

it("limits direct file reads to their owner and retains the release digest for mirrored files", async () => {
  const { f, source, fetch } = await setup();
  await f.approve();
  const direct = (await (await fetch("display.json")).json()).groups[0];
  const file = filename(direct.lineup.bank);
  const queries: Array<[number, string | undefined]> = [];
  let listings = 0;
  source.slots = async () => { listings++; return [1, 2]; };
  const channel = source.channel;
  source.channel = args => { queries.push([args.slot, args.part]); return channel(args); };
  const result = await fetch(file);
  assert.equal(result.status, 200);
  const text = await result.text();
  assert.equal(result.headers.get("etag"), '"' + sha256(text) + '"');
  assert.equal((await fetch("gallery-15.png")).status, 404);
  assert.deepEqual(queries, [[1, "lineup"], [8, "artwork"]]);
  assert.equal(listings, 0);
  const pages = await fetch("pages/" + file);
  assert.equal(listings, 1);
  assert.deepEqual(queries.slice(-2), [[1, undefined], [2, undefined]]);
  assert.equal(await pages.text(), text);
  assert.equal(pages.headers.get("x-vrdex-release"), sha256(await (await fetch("pages/display.json")).text()));
});

it("keeps long Unicode club names in the directory without splitting characters at 48 units", async () => {
  const { f } = await setup();
  await f.approve();
  const channel = (await f.read())!;
  for (const [name, expected] of [
    ["A".repeat(47) + "🌙 Club", "A".repeat(47)],
    ["A".repeat(46) + "🌙 Club", "A".repeat(46) + "🌙"],
    ["🌙".repeat(48), "🌙".repeat(24)],
  ]) {
    const { files } = release(display, [{ ...channel, name }], false);
    const [group] = WorldDisplayDirectorySchema.parse(JSON.parse(files.get("display.json")!.toString())).groups;
    assert.equal(group.name, expected);
    assert.ok(group.lineup && files.has(filename(group.lineup.bank)));
  }
});

it("omits incompatible events individually and respects both Udon date boundaries and the wire size budget", async () => {
  const { f } = await setup();
  await f.approve();
  const channel = (await f.read())!;
  const anchor = channel.events[0];
  const timed = (slug: string, startAt: number) => ({
    ...anchor, slug, id: slug as typeof anchor.id, scheduleKind: "timed" as const, startAt, endAt: undefined, lineup: [],
  });
  const day = (slug: string, eventDate: string) => ({ ...timed(slug, 1), scheduleKind: "date_only" as const, eventDate });
  const first = Date.UTC(2000, 0);
  const last = Date.UTC(2100, 0) - 1;
  function read(events: Channel["events"]) {
    const { files } = release(display, [{ ...channel, events }], false);
    const file = files.get("lineup-01.json") ?? files.get("lineup-02.json");
    assert.ok(Buffer.isBuffer(file) && file.byteLength <= 256 * 1024);
    return JSON.parse(file.toString()).events as Channel["events"];
  }
  const set = { displayLabel: "DJ", position: 1 };
  const valid = read([timed("before", first - 1), timed("start", first), timed("after", last + 1), timed("end", last),
    day("new", "2000-01-01"), day("old", "1999-12-31"), day("last", "2099-12-31"), day("bad", "2027-02-29"),
    day("too-late", "2100-01-01"), { ...timed("bad-set", first), lineup: [{ ...set, endAt: last + 1 }] },
    { ...timed("oversize", first), lineup: Array(65).fill(set) }, anchor]);
  assert.deepEqual(valid.map(e => e.slug), ["start", "end", "new", "last", "firstnight"]);
  assert.ok(!("startAt" in valid[2]));
  const many = Array.from({ length: 40 }, (_, i) => timed("event-" + i, first));
  assert.equal(read(many).length, 32);
  const large = read(many.map(e => ({ ...e, lineup: Array.from({length: 64}, (_, position) =>
    ({ position, displayLabel: "音".repeat(256) })) })));
  assert.ok(large.length > 1 && large.length < 32 && large.every(e => e.lineup.length === 64));
});

it("rejects unknown filenames without reads and keeps temporary failures distinct from empty feeds", async () => {
  const down = async () => { throw new Error("Backend unavailable"); };
  const source: Source = { read: down, slots: down, channel: down };
  for (const path of ["no.json", "lineup-0.json", "lineup-17.json", "pages/featured-02.png", "a/display.json"]) {
    assert.equal((await request(source, path)).status, 404);
  }
  const outage = await request(source, "pages/display.json");
  assert.equal(outage.status, 503);
  assert.equal(outage.headers.get("cache-control"), "private, no-store");
  assert.equal(outage.headers.has("x-vrdex-public-mirror"), false);
});
