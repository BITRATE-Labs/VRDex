import { worldDisplayKeyPattern } from "@vrdex/api-contracts";
import { release, sha256, type Channel } from "./release";
import { render, type ReadPoster } from "./render";

type Source = {
  slots: (args: { display: string; mirror: boolean }) => Promise<number[] | null>;
  channel: (args: { display: string; slot: number; mirror: boolean; part?: "artwork" | "lineup" }) => Promise<Channel | null>;
  read: ReadPoster;
};

function unavailable(status: number) {
  return new Response(null, { status, headers: { "Cache-Control": "private, no-store" } });
}

export async function serveDisplay(request: Request, display: string, path: string[], source: Source) {
  const mirror = path.length === 2 && path[0] === "pages";
  const name = path.at(-1) ?? "";
  const image = /^(?:featured|gallery)-(0[1-9]|1[0-6])\.png$/.exec(name);
  const lineup = /^lineup-(0[1-9]|1[0-6])\.json$/.exec(name);
  if (!worldDisplayKeyPattern.test(display) || (!mirror && path.length !== 1) ||
      (name !== "display.json" && !lineup &&
        (mirror || !image))) return unavailable(404);
  const args = { display, mirror };
  try {
    // Only a directory or the common Pages digest needs every club.
    const bank = image?.[1] ?? lineup?.[1];
    const single = !mirror && bank ? {
      ...args, slot: Math.ceil(Number(bank) / 2), part: image ? "artwork" as const : "lineup" as const,
    } : null;
    const slots = single ? [single.slot] : await source.slots(args);
    if (!slots) return unavailable(404);
    const channels = await Promise.all(slots.map(slot => source.channel(single ?? { ...args, slot })));
    const { files, digest } = release(display, channels.filter((c): c is Channel => c !== null), mirror);
    const file = files.get(name);
    if (!file) return unavailable(404);
    // A PNG can be encoded differently from identical approved inputs. A weak
    // validator covers the full layout, source hashes and rendering version.
    // The current grant check above always precedes a conditional response.
    const etag = Buffer.isBuffer(file) ? '"' + sha256(file) + '"'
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
    const body = Buffer.isBuffer(file) ? file : await render(file, source.read);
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
