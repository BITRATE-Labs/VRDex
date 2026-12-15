import { worldDisplayKeyPattern } from "@vrdex/api-contracts";
import { release, sha256, type Channel } from "./release";
import { render, type ReadPoster } from "./render";

type DirectoryArgs = { display: string; mirror: boolean; scheduleMinute: number };
export type DirectoryReads = Map<string, Promise<ReturnType<typeof release> | null>>;
type Source = {
  pendingDirectories?: DirectoryReads;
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
    return release(display, channels.filter((c): c is Channel => c !== null), mirror);
  })().finally(() => pending?.delete(key));
  pending?.set(key, read);
  return read;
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
    const single = !mirror && bank ? {
      ...(image ? args : schedule), slot: Math.ceil(Number(bank) / 2), part: image ? "artwork" as const : "lineup" as const,
    } : null;
    const channel = single ? await source.channel(single) : null;
    const result = single ? (channel && release(display, [channel], false)) : await readDirectory(source, schedule);
    if (!result) return unavailable(404);
    const { files, digest } = result;
    const file = files.get(name);
    if (!file) return unavailable(404);
    // Mirror exports promise a strong byte digest, even on HEAD or 304.
    // Never combine an old render with a newly edited directory or grant.
    const exported = mirror && !Buffer.isBuffer(file) ? await render(file, source.read) : null;
    if (mirror && !Buffer.isBuffer(file)) {
      if (!exported) return unavailable(404);
      const fresh = await readDirectory({ ...source, pendingDirectories: undefined }, {
        ...args, scheduleMinute: Math.floor(Date.now() / 60_000),
      });
      if (!fresh || JSON.stringify(fresh.files.get(name)) !== JSON.stringify(file)) return unavailable(404);
      if (fresh.digest !== digest) return unavailable(503);
    }
    // Direct images can use a weak input validator to avoid redundant renders.
    const bytes = Buffer.isBuffer(file) ? file : exported;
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
    const body = Buffer.isBuffer(file) ? file : exported ?? await render(file, source.read);
    if (!body) return unavailable(404);
    if (image && single) {
      // Recheck the exact print list after potentially slow storage reads.
      const current = await source.channel(single);
      if (!current || JSON.stringify(release(display, [current], false).files.get(name)) !== JSON.stringify(file))
        return unavailable(404);
    }
    headers.set("Content-Length", String(body.byteLength));
    return new Response(request.method === "HEAD" ? null : new Uint8Array(body), { headers });
  } catch {
    // Readers distinguish a temporary outage from authoritative withdrawal.
    return unavailable(503);
  }
}
