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

it("advertises live reads only with a direct observer without disturbing the schedule or mirror", async () => {
  const { f, source, fetch } = await setup();
  await f.approve();
  const before = await (await fetch("display.json")).text();
  const [group] = WorldDisplayDirectorySchema.parse(JSON.parse(before)).groups;
  assert.ok(group?.lineup);
  assert.equal(group.lineup.observed, undefined);
  const path = filename(group.lineup.bank);
  const schedule = await (await fetch(path)).text();
  source.observed = async () => { throw new Error("Directory reads must not poll a live worker."); };
  const [direct] = WorldDisplayDirectorySchema.parse(await (await fetch("display.json")).json()).groups;
  assert.deepEqual(direct, { ...group, lineup: { ...group.lineup, observed: true } });
  assert.equal(await (await fetch(path)).text(), schedule);
  assert.equal(await (await fetch("pages/display.json")).text(), before);
  assert.equal(await (await fetch("pages/" + path)).text(), schedule);
});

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

it("refreshes cached public event windows each minute on both origins without any edits", async t => {
  let now = Date.UTC(2030, 0, 1);
  t.mock.method(Date, "now", () => now);
  const { f, fetch, source } = await setup();
  await f.approve();
  const query = source.channel;
  const cached = new Map<string, ReturnType<typeof query>>();
  source.channel = args => {
    const key = JSON.stringify(args);
    if (!cached.has(key)) cached.set(key, query(args));
    return cached.get(key)!;
  };
  async function read(prefix: string) {
    const directory = WorldDisplayDirectorySchema.parse(await (await fetch(prefix + "display.json")).json());
    const group = directory.groups[0];
    assert.ok(group.lineup);
    const response = await fetch(prefix + filename(group.lineup.bank));
    const file = WorldDisplayLineupSchema.parse(await response.json());
    assert.equal(file.displayRevision, group.lineup.revision);
    return { art: group.revision, schedule: file.displayRevision, order: file.events.map(e => e.slug) };
  }
  const first = await read("");
  assert.deepEqual(first.order, ["firstnight", "dawn"]);
  assert.deepEqual(await read("pages/"), first);
  assert.equal(cached.size, 3);
  now += 59_999;
  assert.deepEqual(await read(""), first);
  assert.deepEqual(await read("pages/"), first);
  assert.equal(cached.size, 3);
  now++;
  assert.deepEqual(await read(""), first);
  assert.deepEqual(await read("pages/"), first);
  assert.equal(cached.size, 6);
  now += 3 * 3_600_000;
  const after = await read("");
  assert.deepEqual(after.order, ["dawn", "firstnight"]);
  assert.deepEqual(await read("pages/"), after);
  assert.equal(after.art, first.art);
  assert.notEqual(after.schedule, first.schedule);
  await assert.rejects(query({ display, mirror: false, slot: 1, scheduleMinute: 0 }), /Invalid schedule minute/);
});

it("shares only overlapping directory work and rechecks after failure or withdrawal", async t => {
  t.mock.method(Date, "now", () => Date.UTC(2030, 0, 1));
  const { source, f, fetch } = await setup();
  await f.approve();
  source.pendingDirectories = new Map();
  const channel = source.channel;
  let reads = 0;
  source.channel = args => { reads++; return channel(args); };
  const polls = Array.from({ length: 40 }, () => fetch("display.json"));
  const responses = await Promise.all([...polls, fetch("pages/display.json")]);
  assert.equal(reads, 2);
  assert.equal(source.pendingDirectories.size, 0);
  const etag = responses[0].headers.get("etag")!;
  assert.ok(responses.every(r => r.status === 200 && r.headers.get("etag") === etag));
  assert.equal(responses[0].headers.has("x-vrdex-public-mirror"), false);
  assert.equal(responses[40].headers.get("x-vrdex-public-mirror"), "approved");
  const conditional = { headers: { "If-None-Match": etag } };
  const [match, full] = await Promise.all([fetch("display.json", conditional), fetch("display.json")]);
  assert.deepEqual([reads, match.status, full.status], [3, 304, 200]);
  source.channel = async () => { throw new Error("Transient outage"); };
  assert.equal((await fetch("display.json", conditional)).status, 503);
  assert.equal(source.pendingDirectories.size, 0);
  source.channel = channel;
  const [c] = await f.edit();
  await f.as("owner").mutation(api.worldDisplays.save, {
    channelId: c.id, prints: c.prints, expectedVersion: c.version, lineups: false, shareOnPages: false,
  });
  for (const prefix of ["", "pages/"]) {
    const empty = await fetch(prefix + "display.json", conditional);
    assert.equal(empty.status, 200);
    assert.deepEqual((await empty.json()).groups, []);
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

it("keeps every public event when the club name needs cleanup or exceeds the lineup limit", async () => {
  const { f, fetch } = await setup();
  await f.approve();
  const name = "Club\tNight\n" + "A".repeat(148) + "🌙";
  await f.t.run(ctx => ctx.db.patch(f.communityProfileId, { displayName: name }));
  for (const prefix of ["", "pages/"]) {
    const { groups: [group] } = WorldDisplayDirectorySchema.parse(await (await fetch(prefix + "display.json")).json());
    assert.equal(group.name, "Club Night " + "A".repeat(37));
    assert.ok(group.lineup);
    const file = await fetch(prefix + filename(group.lineup.bank));
    const { events } = WorldDisplayLineupSchema.parse(await file.json());
    assert.deepEqual(events.map(e => e.id), [f.eventId, f.laterId]);
    for (const event of events) assert.equal(event.communityName, "Club Night " + "A".repeat(148));
  }
});

it("keeps multiline titles and shared sets on both feeds without editing the event", async () => {
  const { f, fetch } = await setup();
  await f.approve();
  const title = "Neon Nights\nVol. 3";
  const displayLabel = "Violet\tb2b\r\nCyan <3";
  await f.t.run(async ({ db }) => {
    await db.patch(f.eventId, { title });
    await db.patch(f.slotId, { displayLabel });
  });
  for (const prefix of ["", "pages/"]) {
    const { groups: [group] } = WorldDisplayDirectorySchema.parse(await (await fetch(prefix + "display.json")).json());
    assert.ok(group.lineup);
    const file = await fetch(prefix + filename(group.lineup.bank));
    const { events } = WorldDisplayLineupSchema.parse(await file.json());
    assert.deepEqual(events.map(e => e.id), [f.eventId, f.laterId]);
    assert.equal(events[0].title, "Neon Nights Vol. 3");
    assert.deepEqual(events[0].lineup.map(s => s.displayLabel), ["Violet b2b Cyan <3", "Amber"]);
  }
  const original = await f.read();
  assert.equal(original?.events[0].title, title);
  assert.equal(original?.events[0].lineup[0].displayLabel, displayLabel);
});

it("bounds projected labels at whole characters and never drops just one unrenderable set", async () => {
  const { f } = await setup();
  await f.approve();
  const channel = (await f.read())!;
  const [first, later] = channel.events;
  for (const [label, expected] of [
    ["A".repeat(254) + "🌙 X", "A".repeat(254) + "🌙"],
    ["A".repeat(255) + "🌙", "A".repeat(255)],
    ["\t\n", ""],
  ]) {
    const lineup = first.lineup.map((s, i) => i ? { ...s, displayLabel: label } : s);
    const { files } = release(display, [{ ...channel, events: [
      { ...first, title: "B".repeat(255) + "🌙", lineup }, later,
    ] }], false);
    const file = files.get("lineup-01.json") ?? files.get("lineup-02.json");
    assert.ok(Buffer.isBuffer(file));
    const { events } = WorldDisplayLineupSchema.parse(JSON.parse(file.toString()));
    if (!expected) {
      assert.deepEqual(events.map(e => e.id), [f.laterId]);
      continue;
    }
    assert.deepEqual(events.map(e => e.id), [f.eventId, f.laterId]);
    assert.equal(events[0].title, "B".repeat(255));
    assert.equal(events[0].lineup[1].displayLabel, expected);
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
  for (const path of ["no.json", "lineup-0.json", "lineup-17.json", "pages/featured-17.png", "pages/gallery-00.png", "a/display.json"]) {
    assert.equal((await request(source, path)).status, 404);
  }
  const outage = await request(source, "pages/display.json");
  assert.equal(outage.status, 503);
  assert.equal(outage.headers.get("cache-control"), "private, no-store");
  assert.equal(outage.headers.has("x-vrdex-public-mirror"), false);
});
