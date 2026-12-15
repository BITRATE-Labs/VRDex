import assert from "node:assert/strict";
import { it } from "node:test";
import { ConvexError } from "convex/values";
import sharp from "sharp";
import { api, internal } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { displayFixture } from "../backend/_worldDisplayFixture";
import { ProfileAssetSourceHttpError } from "../../apps/web/src/lib/server/profile-asset-source-import";
import { displayPosterHandlers } from "../../apps/web/src/lib/server/world-displays/poster-session";
import { deleteExpiredPosters, posterKey, preparePoster, storePoster } from "../../apps/web/src/lib/server/world-displays/poster-storage";
import { release, sha256 } from "../../apps/web/src/lib/server/world-displays/release";
import { RecentMirrorPngs, serveDisplay } from "../../apps/web/src/lib/server/world-displays/serve";

const origin = "https://example.org";
const display = "orbit-spawn";
const prefix = origin + "/api/v0/world-displays/" + display + "/";
const png = (width = 480, height = 640) => sharp({ create: {
  width, height, channels: 3, background: "#0e4780",
} }).png().toBuffer();

async function setup(options: { withdrawDuringImport?: boolean; fail?: "fetch" | "write" | number | Error } = {}) {
  const f = await displayFixture();
  await f.approve();
  const [c] = await f.edit();
  const objects = new Map<string, Uint8Array>();
  const downloads: string[] = [];
  const handlers = (subject: string | null) => displayPosterHandlers({
    session: async () => subject && typeof subject === "string" ? {
      reserve: async args => {
        if (options.fail instanceof Error) throw options.fail;
        return f.as(subject).mutation(api.worldDisplayPosters.reserve, args);
      },
      preview: posterId => f.as(subject).query(api.worldDisplayPosters.preview, { posterId }),
    } : null,
    store: (reservation, file) => storePoster(reservation, file, {
      fromEvent: async source => {
        downloads.push(source.url);
        if (typeof options.fail === "number") throw new ProfileAssetSourceHttpError(options.fail);
        if (options.fail === "fetch") throw new Error("Temporary fetch error");
        if (options.withdrawDuringImport)
          await f.t.run(ctx => ctx.db.patch(source.eventId, { publicationState: "draft_private" }));
        return { body: await png(200, 300), mimeType: "image/png" };
      },
      put: async args => {
        if (options.fail === "write") throw new Error("Temporary storage error");
        assert.equal(args.contentType, "image/webp");
        assert.equal(args.cacheControl, "private, no-store");
        assert.equal(objects.has(args.storageKey), false);
        objects.set(args.storageKey, args.body);
      },
    }),
    complete: args => f.t.mutation(internal.worldDisplayPosters.complete, args),
    read: async id => objects.get(posterKey(id)) ?? null,
  });
  const post = (body: Buffer | string, subject: string | null = "owner", site = origin, type = "image/png") =>
    handlers(subject).upload(new Request(origin + "/api/account/world-displays/posters?channelId=" + c.id + "&version=1", {
      method: "POST", headers: { origin: site, "content-type": type }, body: typeof body === "string" ? body : new Uint8Array(body),
    }));
  const read = async (id: string) => objects.get(posterKey(id)) ?? null;
  const mirrorDigests = new Map();
  const recentPngs = new RecentMirrorPngs();
  const fetch = (path: string, init?: RequestInit, load = read) => serveDisplay(
    new Request(prefix + path, init), display, path.split("/"), {
      mirrorDigests, recentPngs,
      slots: args => f.t.query(api.worldDisplays.publicSlots, args),
      channel: args => f.t.query(api.worldDisplays.publicChannel, args),
      read: async p => load(p.artworkId),
    });
  const save = (expectedVersion: number, id: Id<"worldDisplayPosters"> | null, sharePostersOnPages: boolean) =>
    f.as("owner").mutation(api.worldDisplays.save, {
      channelId: c.id, expectedVersion, lineups: true, shareOnPages: true, sharePostersOnPages,
      prints: c.prints.map((_, i) => i === 0 || i === 9 ? id : null),
    });
  return { f, objects, handlers, downloads, post, read, fetch, save };
}

it("requires a same-origin manager, limits uploads and never retrieves a URL typed by a caller", async () => {
  const { f, post, downloads, objects } = await setup();
  const good = await png();
  assert.equal((await post(good, null)).status, 401);
  assert.equal((await post(good, "owner", "https://elsewhere.example")).status, 403);
  assert.equal((await post(good, "outsider")).status, 403);
  assert.equal((await post(good, "owner", origin, "image/svg+xml")).status, 415);
  assert.equal((await post(Buffer.alloc(4 * 1024 * 1024 + 1))).status, 413);
  assert.equal((await post("broken")).status, 422);
  assert.equal((await post(good, "owner", origin, "image/webp")).status, 422);
  const url = "https://example.org/event.png";
  const pick = (selected: string) => post(JSON.stringify({ id: f.eventId, url: selected }), "owner", origin, "application/json");
  await f.t.run(ctx => ctx.db.patch(f.eventId, { posterImageUrl: url }));
  assert.equal((await pick(url + "?replacement")).status, 409);
  assert.deepEqual(downloads, []);
  assert.equal(objects.size, 0);
  const imported = await pick(url);
  assert.equal(imported.status, 200);
  assert.deepEqual(downloads, [url]);
  const asset = await imported.json();
  assert.equal(asset.title, "First Night");
  assert.deepEqual(Object.keys(asset).sort(), ["id", "title", "url"]);
  assert.equal(objects.size, 1);
});

it("distinguishes a stale editor from reservation outages before storage", async () => {
  const image = await png();
  const { post, save, objects } = await setup();
  await save(1, null, false);
  assert.equal((await post(image)).status, 412);
  assert.equal(objects.size, 0);
  for (const fail of [new Error("Server restarting"), new TypeError("Fetch failed"), new ConvexError("Other")]) {
    const failed = await setup({ fail });
    const result = await failed.post(image);
    assert.equal(result.status, 503);
    assert.equal(await result.text(), "");
    assert.equal(failed.objects.size, 0);
  }
});

it("returns the channel limit without fetching or storing another poster", async () => {
  const { f, post, objects } = await setup();
  const [channel] = await f.edit();
  for (let i = 0; i < 52; i++)
    await f.as("owner").mutation(api.worldDisplayPosters.reserve, { channelId: channel.id, expectedVersion: 1 });
  const result = await post(await png());
  assert.equal(result.status, 429);
  assert.equal(objects.size, 0);
});

it("distinguishes withdrawn event artwork from a temporary origin outage", async () => {
  const url = "https://example.org/poster.png";
  for (const fail of [404, 410, 429, 503]) {
    const { f, post, objects } = await setup({ fail });
    await f.t.run(ctx => ctx.db.patch(f.eventId, { posterImageUrl: url }));
    const result = await post(JSON.stringify({ id: f.eventId, url }), "owner", origin, "application/json");
    assert.equal(result.status, fail === 404 || fail === 410 ? 409 : 503);
    assert.equal(objects.size, 0);
  }
});

it("reports temporary fetch and write failures as retryable without publishing a print", async () => {
  const url = "https://example.org/show.png";
  for (const fail of ["fetch", "write"] as const) {
    const { f, post, objects } = await setup({ fail });
    await f.t.run(ctx => ctx.db.patch(f.eventId, { posterImageUrl: url }));
    const result = await post(JSON.stringify({ id: f.eventId, url }), "owner", origin, "application/json");
    assert.equal(result.status, 503);
    assert.equal(await result.text(), "");
    if (fail === "write") assert.equal((await post(await png())).status, 503);
    assert.equal(objects.size, 0);
    const rows = await f.t.run(ctx => ctx.db.query("worldDisplayPosters").collect());
    assert.equal(rows.length, fail === "write" ? 2 : 1);
    assert.ok(rows.every(row => row.state === "pending" && row.cleanupAt));
    assert.ok(!(await f.read())?.prints.some(Boolean));
  }
});

it("reports a withdrawn event during import as unavailable and leaves the reservation for cleanup", async () => {
  const { f, post, objects, handlers } = await setup({ withdrawDuringImport: true });
  const url = "https://example.org/event.png";
  await f.t.run(ctx => ctx.db.patch(f.eventId, { posterImageUrl: url }));
  const result = await post(JSON.stringify({ id: f.eventId, url }), "owner", origin, "application/json");
  assert.equal(result.status, 409);
  assert.equal(objects.size, 1);
  const [record] = await f.t.run(ctx => ctx.db.query("worldDisplayPosters").collect());
  assert.equal(record.state, "pending");
  assert.ok(record.cleanupAt);
  assert.equal((await handlers("owner").preview(record._id)).status, 404);
});

it("confirms only successful poster deletions and retries only the failed object", async () => {
  const { f, post, objects } = await setup();
  const ids: Id<"worldDisplayPosters">[] = [];
  for (let i = 0; i < 3; i++) ids.push((await (await post(await png())).json()).id);
  const expire = () => f.t.run(async ({ db }) => {
    for (const id of ids) if (await db.get(id)) await db.patch(id, { cleanupAt: Date.now() - 1 });
  });
  const clean = async (fail?: string) => {
    const claimed = await f.t.mutation(internal.worldDisplayPosters.claimExpired, {});
    const removed = await deleteExpiredPosters(claimed, async ([key]) => {
      if (key === fail) throw new Error("Transient storage error");
      objects.delete(key);
    });
    await f.t.mutation(internal.worldDisplayPosters.confirmDeletion, { posterIds: removed });
    return removed;
  };
  await expire();
  const failed = posterKey(ids[1]);
  assert.deepEqual(new Set(await clean(failed)), new Set([ids[0], ids[2]]));
  assert.deepEqual([...objects.keys()], [failed]);
  assert.deepEqual(await clean(), []);
  await expire();
  assert.deepEqual(await clean(), [ids[1]]);
  assert.equal(objects.size, 0);
});

it("orients and bounds private poster derivatives, removes metadata and rejects invalid source dimensions", async () => {
  const jpeg = await sharp(await png(2700, 1800)).jpeg().withMetadata({ orientation: 6 }).toBuffer();
  const image = await preparePoster({ body: jpeg, mimeType: "image/jpeg" });
  assert.equal(image.width, 1024);
  assert.equal(image.height, 1536);
  const meta = await sharp(image.body).metadata();
  assert.equal(meta.format, "webp");
  assert.equal(meta.exif, undefined);
  assert.equal(meta.orientation, undefined);
  assert.throws(() => posterKey("missing/key"));
  await assert.rejects(preparePoster({ body: await png(8193, 100), mimeType: "image/png" }));
});

it("keeps the mirror snapshot across a minute boundary and rechecks only its owning artwork", async test => {
  const { f, post, save, read, fetch } = await setup();
  const { id } = await (await post(await png())).json();
  await save(1, id, true);
  const directory = await fetch("pages/display.json");
  const group = (await directory.json()).groups[0];
  const name = "featured-" + String(group.featured[0]).padStart(2, "0") + ".png";
  const calls: string[] = [];
  const channel = (await f.read(true))!;
  let now = Date.now();
  test.mock.method(Date, "now", () => now);
  const res = await serveDisplay(new Request(prefix + "pages/" + name), display, ["pages", name], {
    slots: async () => { calls.push("slots"); return [1, 2]; },
    channel: async args => {
      calls.push([args.slot, args.part ?? "all", args.scheduleMinute === undefined ? "untimed" : "timed"].join("/"));
      return args.slot === 1 ? channel : null;
    },
    read: async asset => {
      // An unrelated schedule update during rendering must not rewrite the
      // directory release header or make an unchanged print unavailable.
      now += 60_000;
      channel.events = [];
      return read(asset.artworkId);
    },
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("x-vrdex-release"), directory.headers.get("x-vrdex-release"));
  assert.deepEqual(calls, ["1/artwork/untimed", "slots", "1/all/timed", "2/all/timed", "1/artwork/untimed"]);
});

it("reuses a Pages label for unchanged images only and never caches consent", async t => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const { f, post, save, read } = await setup();
  const a = await (await post(await png(40, 60))).json();
  const b = await (await post(await png(75, 40))).json();
  await save(1, a.id, true);
  let directories = 0, ownerChecks = 0, downloads = 0;
  const source: Parameters<typeof serveDisplay>[3] = {
    mirrorDigests: new Map(),
    slots: async () => { directories++; return [1, 2]; },
    channel: args => {
      if (args.part === "artwork") ownerChecks++;
      return f.t.query(api.worldDisplays.publicChannel, args);
    },
    read: asset => { downloads++; return read(asset.artworkId); },
  };
  const get = (name: string, options?: RequestInit) =>
    serveDisplay(new Request(prefix + "pages/" + name, options), display, ["pages", name], source);
  const directory = await get("display.json");
  const group = (await directory.json()).groups[0];
  const name = "featured-" + String(group.featured[0]).padStart(2, "0") + ".png";
  const headers = { "X-VRDex-Release": directory.headers.get("x-vrdex-release")! };
  const encode = t.mock.method(sharp.prototype, "png");
  const image = await get(name, { headers });
  const conditional = { headers: { ...headers, "If-None-Match": image.headers.get("etag")! } };
  const head = await get(name, { method: "HEAD", headers });
  const match = await get(name, conditional);
  assert.equal(head.headers.get("content-length"), image.headers.get("content-length"));
  assert.equal(encode.mock.callCount(), 1);
  assert.deepEqual([image.status, head.status, match.status], [200, 200, 304]);
  for (const response of [image, head, match])
    assert.equal(response.headers.get("x-vrdex-release"), directory.headers.get("x-vrdex-release"));
  assert.deepEqual([directories, ownerChecks, downloads], [1, 6, 3]);
  await save(2, a.id, false);
  assert.equal((await get(name, conditional)).status, 404);
  assert.deepEqual([directories, ownerChecks, downloads], [1, 7, 3]);
  await save(3, b.id, true);
  const updated = release(display, [(await f.read(true))!], true);
  const next = [...updated.files.keys()].find(path => path.startsWith("featured-"))!;
  const changed = await get(next, conditional);
  assert.equal(changed.status, 200);
  assert.equal(changed.headers.get("x-vrdex-release"), updated.digest);
  assert.notEqual(changed.headers.get("etag"), image.headers.get("etag"));
  assert.equal(directories, 2);
  now += 60_000;
  assert.equal((await get(next, { headers: { "X-VRDex-Release": updated.digest } })).status, 200);
  assert.equal(directories, 3);
  await save(4, null, false);
  assert.equal((await (await get("display.json")).json()).groups[0].featured[0], 0);
  assert.equal(directories, 4);
});

it("checks the owner first, combines overlapping PNG work and keeps validators across schedule changes", async t => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const { f, post, save, read } = await setup();
  const { id } = await (await post(await png(100, 150))).json();
  await save(1, id, true);
  const channel = (await f.read(true))!;
  const name = [...release(display, [channel], true).files.keys()].find(n => n.startsWith("featured-"))!;
  let directories = 0, checks = 0, reads = 0;
  const source: Parameters<typeof serveDisplay>[3] = {
    pendingDirectories: new Map(),
    mirrorDigests: new Map(),
    slots: async () => { directories++; return [1]; },
    channel: async args => {
      if (args.part === "artwork") checks++;
      return args.slot === 1 ? channel : null;
    },
    read: async poster => { reads++; return read(poster.artworkId); },
  };
  const get = (file: string, options?: RequestInit) =>
    serveDisplay(new Request(prefix + "pages/" + file, options), display, ["pages", file], source);
  assert.equal((await get("gallery-16.png")).status, 404);
  assert.deepEqual([directories, checks, reads], [0, 1, 0]);
  const encode = t.mock.method(sharp.prototype, "png");
  const [a, b] = await Promise.all([get(name), get(name)]);
  assert.deepEqual([a.status, b.status], [200, 200]);
  assert.deepEqual(await a.arrayBuffer(), await b.arrayBuffer());
  assert.deepEqual([directories, checks, reads, encode.mock.callCount()], [1, 5, 2, 1]);
  assert.ok([...source.mirrorDigests!.get(display)!.images.values()].every(sheet => !sheet.rendering));

  now += 60_000;
  channel.events = [];
  const match = await get(name, { headers: { "If-None-Match": a.headers.get("etag")! } });
  assert.equal(match.status, 304);
  assert.equal(match.headers.get("x-vrdex-release"), release(display, [channel], true).digest);
  assert.notEqual(match.headers.get("x-vrdex-release"), a.headers.get("x-vrdex-release"));
  assert.deepEqual([directories, checks, reads, encode.mock.callCount()], [2, 7, 3, 1]);
  delete channel.mirrorArt;
  assert.equal((await get(name)).status, 404);
  assert.deepEqual([directories, checks, reads], [2, 8, 3]);
});

it("reuses only approved PNGs while rechecking the release, stored source and consent for every GET", async t => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const { f, post, save, fetch, read } = await setup();
  const { id } = await (await post(await png(72, 48))).json();
  await save(1, id, true);
  const first = release(display, [(await f.read(true))!], true);
  const file = "pages/" + [...first.files.keys()].find(path => path.startsWith("featured-"))!;
  const encode = t.mock.method(sharp.prototype, "png");
  const a = await fetch(file);
  assert.equal(a.status, 200);
  await f.t.run(ctx => ctx.db.patch(f.eventId, { title: "Updated lineup" }));
  const b = await fetch(file);
  assert.equal(b.status, 200);
  assert.notEqual(b.headers.get("x-vrdex-release"), a.headers.get("x-vrdex-release"));
  assert.equal(b.headers.get("x-vrdex-release"), release(display, [(await f.read(true))!], true).digest);
  assert.deepEqual(await a.arrayBuffer(), await b.arrayBuffer());
  assert.equal(encode.mock.callCount(), 1);
  assert.equal((await fetch(file, {}, async () => new Uint8Array())).status, 404);
  now += 30_001;
  assert.equal((await fetch(file)).status, 200);
  assert.equal(encode.mock.callCount(), 2);
  const revoked = await fetch(file, {}, async key => {
    await save(2, id, false);
    return read(key);
  });
  assert.equal(revoked.status, 404);
  assert.equal((await revoked.arrayBuffer()).byteLength, 0);
  assert.equal(encode.mock.callCount(), 2);
});

it("holds at most two recent response bodies and expires them even after a paused server resumes", t => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const cache = new RecentMirrorPngs();
  for (const key of ["a", "b", "c"]) cache.keep(key, Buffer.from(key));
  assert.equal(cache.get("a"), undefined);
  assert.equal(cache.get("b")?.toString(), "b");
  assert.equal(cache.get("c")?.toString(), "c");
  now += 30_000;
  assert.equal(cache.get("b"), undefined);
  assert.equal(cache.get("c"), undefined);
});

it("checks the release again when a different worker issued the directory or no hint was sent", async t => {
  const now = Date.now();
  t.mock.method(Date, "now", () => now);
  const { f, post, save, fetch } = await setup();
  const { id } = await (await post(await png(75, 40))).json();
  await save(1, id, true);
  const previous = await fetch("pages/display.json");
  const group = (await previous.json()).groups[0];
  const name = "pages/featured-" + String(group.featured[0]).padStart(2, "0") + ".png";
  let digest = previous.headers.get("x-vrdex-release");
  for (const hint of ["current", "absent", "invalid"]) {
    await f.t.run(ctx => ctx.db.patch(f.eventId, { title: "Different schedule " + hint }));
    const other = release(display, [(await f.read(true))!], true);
    assert.notEqual(other.digest, digest);
    const headers = new Headers();
    if (hint !== "absent") headers.set("X-VRDex-Release", hint === "current" ? other.digest : "invalid");
    const result = await fetch(name, { headers });
    assert.equal(result.status, 200);
    assert.equal(result.headers.get("x-vrdex-release"), other.digest);
    assert.equal(result.headers.get("vary"), "X-VRDex-Release");
    digest = other.digest;
  }
});

it("round trips an upload, preview, publication, mirror, conditional image request and withdrawal", async () => {
  const { post, fetch, save, handlers, read } = await setup();
  const upload = await post(await png());
  assert.equal(upload.status, 200);
  const { id } = await upload.json();
  assert.equal((await handlers("integrator").preview(id)).status, 404);
  assert.equal((await handlers(null).preview(id)).status, 401);
  const preview = await handlers("owner").preview(id);
  assert.equal(preview.status, 200);
  assert.equal(preview.headers.get("cache-control"), "private, no-store");
  assert.equal(preview.headers.get("content-type"), "image/webp");
  const directory = async (sub: string) => (await (await fetch(sub + "display.json")).json()).groups[0];
  const initial = await directory("");
  assert.equal(initial.featured[0], 0);
  await save(1, id, false);
  assert.equal((await handlers("integrator").preview(id)).status, 200);
  const direct = await directory("");
  assert.notEqual(direct.featured[0], 0);
  assert.deepEqual(await directory("pages/"), initial);
  const suffix = "-" + String(direct.featured[0]).padStart(2, "0") + ".png";
  assert.equal((await fetch("pages/featured" + suffix)).status, 404);
  await save(2, id, true);
  assert.deepEqual(await directory("pages/"), direct);
  const release = sha256(new Uint8Array(await (await fetch("pages/display.json")).arrayBuffer()));
  for (const file of ["featured", "gallery"]) {
    const path = file + suffix;
    const image = await fetch("pages/" + path);
    assert.equal(image.status, 200);
    const png = new Uint8Array(await image.arrayBuffer());
    assert.deepEqual(png, new Uint8Array(await (await fetch(path)).arrayBuffer()));
    assert.equal(image.headers.get("etag"), '"' + sha256(png) + '"');
    assert.equal(image.headers.get("x-vrdex-public-mirror"), "approved");
    assert.equal(image.headers.get("x-vrdex-release"), release);
    const head = await fetch("pages/" + path, { method: "HEAD" });
    assert.equal(head.headers.get("content-length"), String(png.byteLength));
    assert.equal(head.body, null);
    const init = { headers: { "if-none-match": image.headers.get("etag")! } };
    assert.equal((await fetch("pages/" + path, init)).status, 304);
    assert.equal((await fetch("pages/" + path, init, async () => new Uint8Array())).status, 404);
  }
  const file = "featured" + suffix;
  const etag = (await fetch("pages/" + file)).headers.get("etag")!;
  const old = { headers: { "if-none-match": etag } };
  const raced = await fetch("pages/" + file, old, async key => {
    await save(3, id, false);
    return read(key);
  });
  assert.equal(raced.status, 404);
  assert.equal(raced.headers.get("x-vrdex-public-mirror"), null);
  assert.equal((await fetch("pages/gallery" + suffix, old)).status, 404);
  assert.equal((await fetch(file)).status, 200);
  assert.deepEqual(await directory("pages/"), initial);
  await save(4, null, false);
  assert.equal((await fetch(file)).status, 404);
  assert.equal((await handlers("owner").preview(id)).status, 404);
  assert.deepEqual(await directory(""), initial);
});
