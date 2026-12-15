import { worldDisplayKeyPattern } from "@vrdex/api-contracts";
import { release, sha256, type Channel } from "./release";
import { render, type ReadPoster } from "./render";

type Source = {
  slots: (args: { display: string; mirror: boolean }) => Promise<number[] | null>;
  channel: (args: { display: string; slot: number; mirror: boolean }) => Promise<Channel | null>;
  read: ReadPoster;
};

function unavailable(status: number) {
  return new Response(null, { status, headers: { "Cache-Control": "private, no-store" } });
}

export async function serveDisplay(request: Request, display: string, path: string[], source: Source) {
  const mirror = path.length === 2 && path[0] === "pages";
  const name = path.at(-1) ?? "";
  const image = /^(?:featured|gallery)-(0[1-9]|1[0-6])\.png$/.exec(name);
  if (!worldDisplayKeyPattern.test(display) || (!mirror && path.length !== 1) ||
      (name !== "display.json" && !/^lineup-(0[1-9]|1[0-6])\.json$/.test(name) &&
        (mirror || !image))) return unavailable(404);
  const args = { display, mirror };
  try {
    const slots = await source.slots(args);
    if (!slots) return unavailable(404);
    const channels = (await Promise.all(slots.map(slot => source.channel({ ...args, slot }))))
      .filter((c): c is Channel => c !== null);
    const { files, digest } = release(display, channels, mirror);
    const file = files.get(name);
    if (!file) return unavailable(404);
    const body = Buffer.isBuffer(file) ? file : await render(file, source.read);
    if (!body) return unavailable(404);
    if (image) {
      // A gallery may take several reads. Recheck the connection and the
      // exact print list before releasing the rendered pixels.
      const slot = Math.ceil(Number(image[1]) / 2);
      const current = await source.channel({ ...args, slot });
      if (!current || JSON.stringify(release(display, [current], false).files.get(name)) !== JSON.stringify(file))
        return unavailable(404);
    }
    const etag = '"' + sha256(body) + '"';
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
    if (validators?.includes(etag) || validators?.includes("*")) return new Response(null, { status: 304, headers });
    headers.set("Content-Length", String(body.byteLength));
    return new Response(request.method === "HEAD" ? null : new Uint8Array(body), { headers });
  } catch {
    // Readers distinguish a temporary outage from authoritative withdrawal.
    return unavailable(503);
  }
}
