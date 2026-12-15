import { worldDisplayKeyPattern } from "@vrdex/api-contracts";
import { release, sha256, type Channel, type Sheet } from "./release";
import { render, type ReadPoster } from "./render";

type DirectoryArgs = { display: string; mirror: boolean; scheduleMinute: number };
export type DirectoryReads = Map<string, Promise<ReturnType<typeof release> | null>>;
export type MirrorDigests = Map<string, { scheduleMinute: number; digest: string; images: Map<string, string> }>;
type Source = {
  pendingDirectories?: DirectoryReads;
  mirrorDigests?: MirrorDigests;
  slots: (args: { display: string; mirror: boolean }) => Promise<number[] | null>;
  channel: (args: { display: string; slot: number; mirror: boolean; part?: "artwork" | "lineup";
    scheduleMinute?: number }) => Promise<Channel | null>;
  read: ReadPoster;
};

async function readDirectory(source: Source, args: DirectoryArgs) {
  const { display, mirror, scheduleMinute } = args;
  const key = [display, mirror, scheduleMinute].join(":");
  const pending = source.pendingDirectories;
  const existing = pending?.get(key);
  if (existing) return existing;
  // Combine concurrent anonymous polls, never retain a completed response
  // across a possible edit, moderation change or withdrawal.
  const read = (async () => {
    const slots = await source.slots({ display, mirror });
    if (!slots) return null;
    const channels = await Promise.all(slots.map(slot => source.channel({ ...args, slot })));
    const result = release(display, channels.filter((c): c is Channel => c !== null), mirror);
    // Keep only a bounded index of snapshot labels, never grants, source IDs or bytes.
    const cache = source.mirrorDigests;
    if (mirror && cache) {
      const images = new Map<string, string>();
      for (const [name, file] of result.files) {
        if (!Buffer.isBuffer(file)) images.set(name, sha256(JSON.stringify(file)));
      }
      cache.delete(display);
      if (cache.size >= 16) cache.delete(cache.keys().next().value!);
      cache.set(display, { scheduleMinute, digest: result.digest, images });
    }
    return result;
  })().finally(() => pending?.delete(key));
  pending?.set(key, read);
  return read;
}

async function lookup(source: Source, args: DirectoryArgs, name: string, single: Parameters<Source["channel"]>[0] | null) {
  const { display, mirror, scheduleMinute } = args;
  const snapshot = mirror && single?.part === "artwork" ? source.mirrorDigests?.get(display) : undefined;
  if (single && (!mirror || snapshot?.scheduleMinute === scheduleMinute)) {
    const channel = await source.channel(single);
    const file = channel && release(display, [channel], mirror).files.get(name);
    if (!file) return null;
    if (!mirror) return { file, digest: "" };
    // A Pages image can reuse a release label only if its current, opted-in
    // sheet is identical. A new or changed sheet needs a new full snapshot.
    if (snapshot && snapshot.images.get(name) === sha256(JSON.stringify(file)))
      return { file, digest: snapshot.digest };
  }
  const result = await readDirectory(source, args);
  const file = result?.files.get(name);
  return result && file ? { file, digest: result.digest } : null;
}

function unavailable(status: number) {
  return new Response(null, { status, headers: { "Cache-Control": "private, no-store" } });
}

export async function serveDisplay(request: Request, display: string, path: string[], source: Source) {
  const mirror = path.length === 2 && path[0] === "pages";
  const name = path.at(-1) ?? "";
  const image = /^(?:featured|gallery)-(0[1-9]|1[0-6])\.png$/.exec(name);
  const lineup = /^lineup-(0[1-9]|1[0-6])\.json$/.exec(name);
  if (!worldDisplayKeyPattern.test(display) || (!mirror && path.length !== 1) ||
      (name !== "display.json" && !lineup && !image)) return unavailable(404);
  const args = { display, mirror };
  try {
    // Only a directory or the common Pages digest needs every club.
    const schedule = { ...args, scheduleMinute: Math.floor(Date.now() / 60_000) };
    const bank = image?.[1] ?? lineup?.[1];
    const single = bank ? {
      ...(image ? args : schedule), slot: Math.ceil(Number(bank) / 2), part: image ? "artwork" as const : "lineup" as const,
    } : null;
    const result = await lookup(source, schedule, name, single);
    if (!result) return unavailable(404);
    const { file, digest } = result;
    // Keep the directory snapshot for the release header. After fetching the
    // images, recheck just their owner's current grant, bank and sources. A
    // minute change in another club's schedule cannot invalidate this artwork.
    async function renderCurrent(sheet: Sheet) {
      if (!single || !image) return null;
      const body = await render(sheet, source.read);
      if (!body) return null;
      const current = await source.channel(single);
      const fresh = current && release(display, [current], mirror).files.get(name);
      return JSON.stringify(fresh) === JSON.stringify(sheet) ? body : null;
    }
    // Verify mirror bytes even on HEAD and 304. Direct images can use a weak
    // input validator to avoid redundant renders.
    const bytes = Buffer.isBuffer(file) ? file : mirror ? await renderCurrent(file) : null;
    if (mirror && !bytes) return unavailable(404);
    const etag = bytes ? '"' + sha256(bytes) + '"'
      : 'W/"' + sha256("png-v1:" + JSON.stringify(file)) + '"';
    const headers = new Headers({
      "Content-Type": image ? "image/png" : "application/json; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": mirror ? "public, max-age=0, must-revalidate" : "private, no-store",
      ETag: etag,
    });
    if (mirror) {
      headers.set("X-VRDex-Public-Mirror", "approved");
      headers.set("X-VRDex-Release", digest);
    }
    const validators = request.headers.get("if-none-match")?.split(",").map(t => t.trim().replace(/^W\//, ""));
    if (validators?.includes(etag.replace(/^W\//, "")) || validators?.includes("*"))
      return new Response(null, { status: 304, headers });
    const body = Buffer.isBuffer(file) ? file : bytes ?? await renderCurrent(file);
    if (!body) return unavailable(404);
    headers.set("Content-Length", String(body.byteLength));
    return new Response(request.method === "HEAD" ? null : new Uint8Array(body), { headers });
  } catch {
    // Readers distinguish a temporary outage from authoritative withdrawal.
    return unavailable(503);
  }
}
