import { digest, directory, publicSchedule } from "./schedule";
import { renderSchedule } from "./render";

// Only cache the last generated print in a warm worker. Always read the
// anonymous event again before using it, even for a conditional image GET.
let lastPrint: { key: string; png: Buffer; revision: string } | undefined;

function currentPrint(value: unknown, now: number) {
  const event = publicSchedule(value, now);
  if (!event) {
    lastPrint = undefined;
    return null;
  }
  const key = JSON.stringify(event);
  if (lastPrint?.key !== key) {
    const png = renderSchedule(event);
    lastPrint = { key, png, revision: digest(png).slice(0, 24) };
  }
  return lastPrint;
}

export function displayResponse(request: Request, file: string, value: unknown, now: number) {
  const print = currentPrint(value, now);
  const doc = directory(print?.revision ?? null);
  const index = file === "display.json";
  const activeImage = print && "featured-0" + doc.groups[0].featured[0] + ".png";
  if (!index && file !== activeImage) return unavailable(404);

  const bytes = index ? Buffer.from(JSON.stringify(doc)) : print!.png;
  const etag = '"' + digest(bytes) + '"';
  const headers = {
    "Cache-Control": "private, no-cache, max-age=0, must-revalidate",
    "Vercel-CDN-Cache-Control": "no-store",
    "Content-Type": index ? "application/json; charset=utf-8" : "image/png",
    "X-Content-Type-Options": "nosniff",
    ETag: etag,
  };
  if (request.headers.get("if-none-match")?.split(",").some(tag => {
    const match = tag.trim().replace(/^W\//, "");
    return match === "*" || match === etag;
  })) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(request.method === "HEAD" ? null : new Uint8Array(bytes), {
    headers: { ...headers, "Content-Length": String(bytes.length) },
  });
}

export function unavailable(status: 404 | 503) {
  return new Response(null, {
    status,
    headers: { "Cache-Control": "no-store", ...(status === 503 ? { "Retry-After": "15" } : {}) },
  });
}
