import { worldDisplayKeyPattern, WorldDisplayObservationSchema } from "@vrdex/api-contracts";
import type { FunctionReturnType } from "convex/server";
import type { api } from "@convex-generated-api";
import { displayText, release, sha256, type Channel, type Sheet } from "./release";
import { render, verifySources, type ReadPoster } from "./render";

type DirectoryArgs = { display: string; mirror: boolean; scheduleMinute: number };
export type DirectoryReads = Map<string, Promise<ReturnType<typeof release> | null>>;
type SheetDigest = {
  fingerprint: string;
  validator?: { etag: string; length: number };
  rendering?: Promise<Buffer | null>;
};
export type MirrorDigests = Map<
  string,
  { scheduleMinute: number; digest: string; images: Map<string, SheetDigest> }
>;
// Two responses at most (8.6 MB). Only finished, public
// Pages PNGs live here, never source images or a club's permission decision.
export class RecentMirrorPngs {
  private files = new Map<string, { bytes: Buffer; until: number; timer: ReturnType<typeof setTimeout> }>();

  get(etag: string) {
    const file = this.files.get(etag);
    return file && Date.now() < file.until ? file.bytes : undefined;
  }

  keep(etag: string, bytes: Buffer) {
    if (this.get(etag)) return;
    this.remove(etag);
    if (this.files.size >= 2) this.remove(this.files.keys().next().value!);
    const timer = setTimeout(() => this.files.delete(etag), 30_000);
    timer.unref?.();
    this.files.set(etag, { bytes, until: Date.now() + 30_000, timer });
  }

  private remove(etag: string) {
    const file = this.files.get(etag);
    if (file) clearTimeout(file.timer);
    this.files.delete(etag);
  }
}

type Source = {
  recentPngs?: RecentMirrorPngs;
  pendingDirectories?: DirectoryReads;
  mirrorDigests?: MirrorDigests;
  slots: (args: { display: string; mirror: boolean }) => Promise<number[] | null>;
  channel: (args: {
    display: string;
    slot: number;
    mirror: boolean;
    part?: "artwork" | "lineup";
    scheduleMinute?: number;
  }) => Promise<Channel | null>;
  observed?: (args: { display: string; slot: number }) => Promise<FunctionReturnType<typeof api.worldDisplays.publicObservation>>;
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
    const channels = await Promise.all(slots.map((slot) => source.channel({ ...args, slot })));
    const result = release(
      display,
      channels.filter((c): c is Channel => c !== null),
      mirror,
      { observed: Boolean(source.observed) },
    );
    // Keep only a bounded index of snapshot labels, never grants, source IDs or bytes.
    const cache = source.mirrorDigests;
    if (mirror && cache) {
      const previous = cache.get(display);
      const images = new Map<string, SheetDigest>();
      for (const [name, file] of result.files) {
        if (Buffer.isBuffer(file)) continue;
        const fingerprint = sha256(JSON.stringify(file));
        // Lineup edits and clock ticks change the directory label but do not
        // invalidate the PNG validator for an identical sheet.
        const prior = previous?.images.get(name);
        images.set(name, prior?.fingerprint === fingerprint ? prior : { fingerprint });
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

type Single = Parameters<Source["channel"]>[0];

type MirrorSnapshot = NonNullable<ReturnType<MirrorDigests["get"]>>;

function matchesSnapshot(
  snapshot: MirrorSnapshot | undefined,
  scheduleMinute: number,
  expected: string | null,
  name: string,
  file: Buffer | Sheet,
): snapshot is MirrorSnapshot {
  return (
    snapshot?.scheduleMinute === scheduleMinute &&
    snapshot.digest === expected &&
    snapshot.images.get(name)?.fingerprint === sha256(JSON.stringify(file))
  );
}

async function lookup(
  source: Source,
  args: DirectoryArgs,
  name: string,
  single: Single | null,
  expected: string | null,
) {
  const { display, mirror, scheduleMinute } = args;
  const snapshot = mirror && single?.part === "artwork" ? source.mirrorDigests?.get(display) : undefined;
  // Rule out inactive banks and withdrawn artwork before reading any schedules,
  // even for ordinary requests with no publisher hint.
  if (single && (!mirror || single.part === "artwork")) {
    const channel = await source.channel(single);
    const file = channel && release(display, [channel], mirror).files.get(name);
    if (!file) return null;
    if (!mirror) return { file, digest: "" };
    // A Pages image can reuse a release label only if its current, opted-in
    // sheet is identical. A new or changed sheet needs a new full snapshot.
    if (matchesSnapshot(snapshot, scheduleMinute, expected, name, file)) {
      return { file, digest: snapshot.digest };
    }
  }
  const result = await readDirectory(source, args);
  const file = result?.files.get(name);
  return result && file ? { file, digest: result.digest } : null;
}

// Overlapping requests may share an encode, never an authorization decision.
// Each reader still checks its source objects and the current club after I/O.
async function renderOnce(entry: SheetDigest | undefined, file: Sheet, read: ReadPoster) {
  if (!entry) return render(file, read);
  if (entry.rendering) {
    const bytes = await entry.rendering;
    return bytes && (await verifySources(file, read)) ? bytes : null;
  }
  entry.rendering = render(file, read);
  try {
    return await entry.rendering;
  } finally {
    delete entry.rendering;
  }
}

function unavailable(status: number) {
  return new Response(null, { status, headers: { "Cache-Control": "private, no-store" } });
}

function displayPath(display: string, path: string[]) {
  const mirror = path.length === 2 && path[0] === "pages";
  const name = path.at(-1) ?? "";
  const observed = !mirror && /^observed-0([1-8])\.json$/.exec(name);
  const image = /^(?:featured|gallery)-(0[1-9]|1[0-6])\.png$/.exec(name);
  const lineup = /^lineup-(0[1-9]|1[0-6])\.json$/.exec(name);
  if (
    !worldDisplayKeyPattern.test(display) ||
    (!mirror && path.length !== 1) ||
    (name !== "display.json" && !lineup && !image && !observed)
  )
    return null;
  return { mirror, name, image, lineup, observed };
}

type PathInfo = NonNullable<ReturnType<typeof displayPath>>;

function singleChannel(schedule: DirectoryArgs, { image, lineup }: PathInfo): Single | null {
  const args = { display: schedule.display, mirror: schedule.mirror };
  const bank = image?.[1] ?? lineup?.[1];
  return bank
    ? {
        ...(image ? args : schedule),
        slot: Math.ceil(Number(bank) / 2),
        part: image ? ("artwork" as const) : ("lineup" as const),
      }
    : null;
}

function validatorFor(request: Request) {
  const validators = request.headers
    .get("if-none-match")
    ?.split(",")
    .map((t) => t.trim().replace(/^W\//, ""));
  return (tag: string) => validators?.includes(tag.replace(/^W\//, "")) || validators?.includes("*");
}

type DisplayRequest = {
  request: Request;
  mirror: boolean;
  image: boolean;
  digest: string;
  matches: ReturnType<typeof validatorFor>;
};

function sendFile(
  { request, mirror, image, digest, matches }: DisplayRequest,
  etag: string,
  bytes?: Buffer,
  length?: number,
) {
  const headers = new Headers({
    "Content-Type": image ? "image/png" : "application/json; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": mirror ? "public, max-age=0, must-revalidate" : "private, no-store",
    ETag: etag,
  });
  if (mirror) {
    if (image) headers.set("Vary", "X-VRDex-Release");
    headers.set("X-VRDex-Public-Mirror", "approved");
    headers.set("X-VRDex-Release", digest);
  }
  if (matches(etag)) return new Response(null, { status: 304, headers });
  headers.set("Content-Length", String(bytes?.byteLength ?? length));
  return new Response(request.method === "HEAD" ? null : new Uint8Array(bytes!), { headers });
}

function matchingSheet(source: Source, schedule: DirectoryArgs, name: string, serialized: string) {
  const { display, mirror } = schedule;
  const snapshot = mirror ? source.mirrorDigests?.get(display) : undefined;
  const entry = snapshot?.scheduleMinute === schedule.scheduleMinute ? snapshot.images.get(name) : undefined;
  return entry?.fingerprint === sha256(serialized) ? entry : undefined;
}

function reusableImage({ request, matches }: DisplayRequest, source: Source, sheet: SheetDigest | undefined) {
  const prior = sheet?.validator;
  const cached = prior && source.recentPngs?.get(prior.etag);
  if (prior && (cached || request.method === "HEAD" || matches(prior.etag))) {
    return { prior, cached };
  }
}

function rememberImage(
  { request, matches }: DisplayRequest,
  source: Source,
  sheet: SheetDigest,
  etag: string,
  bytes: Buffer,
) {
  sheet.validator = { etag, length: bytes.byteLength };
  if (request.method === "GET" && !matches(etag)) source.recentPngs?.keep(etag, bytes);
}

async function sendImage(
  response: DisplayRequest,
  source: Source,
  schedule: DirectoryArgs,
  name: string,
  single: Single,
  file: Sheet,
) {
  const { mirror, matches } = response;
  const { display } = schedule;
  const serialized = JSON.stringify(file);
  const weak = 'W/"' + sha256("png-v1:" + serialized) + '"';
  if (!mirror && matches(weak)) return sendFile(response, weak);

  const sheet = matchingSheet(source, schedule, name, serialized);
  let bytes: Buffer | undefined;
  let length: number | undefined;
  let etag: string;
  const reusable = reusableImage(response, source, sheet);
  if (reusable) {
    if (!(await verifySources(file, source.read))) return unavailable(404);
    ({ etag, length } = reusable.prior);
    bytes = reusable.cached;
  } else {
    const rendered = await renderOnce(sheet, file, source.read);
    if (!rendered) return unavailable(404);
    bytes = rendered;
    etag = mirror ? '"' + sha256(bytes) + '"' : weak;
  }
  // A sharing or source change during a read also invalidates HEAD and 304.
  const current = await source.channel(single);
  const fresh = current && release(display, [current], mirror).files.get(name);
  if (JSON.stringify(fresh) !== serialized) return unavailable(404);
  if (!reusable && sheet && bytes) rememberImage(response, source, sheet, etag, bytes);
  return sendFile(response, etag, bytes, length);
}

async function observation(request: Request, source: Source, display: string, slot: number) {
  const result = await source.observed?.({ display, slot });
  if (!result || result.display !== display || result.slot !== slot) return unavailable(404);
  // A response can age out in transit, including during a cached Convex read.
  const { current, ...channel } = result;
  const now = Date.now();
  const fresh = current && current.observedAt <= now && now < current.expiresAt
    ? { ...current, labels: current.labels.map(label => displayText(label, 128)) } : null;
  const data = WorldDisplayObservationSchema.parse({ ...channel, current: fresh });
  const body = JSON.stringify(data);
  if (Buffer.byteLength(body) > 8192) return unavailable(503);
  return new Response(request.method === "HEAD" ? null : body, { headers: {
    "Content-Type": "application/json; charset=utf-8", "X-Content-Type-Options": "nosniff",
    "Cache-Control": "private, no-store", "Content-Length": String(Buffer.byteLength(body)),
  } });
}

export async function serveDisplay(request: Request, display: string, path: string[], source: Source) {
  const target = displayPath(display, path);
  if (!target) return unavailable(404);
  const { mirror, name, image, observed } = target;
  const args = { display, mirror };
  try {
    if (observed) return await observation(request, source, display, Number(observed[1]));
    // Only a directory or the common Pages digest needs every club.
    const schedule = { ...args, scheduleMinute: Math.floor(Date.now() / 60_000) };
    const single = singleChannel(schedule, target);
    const result = await lookup(source, schedule, name, single, request.headers.get("X-VRDex-Release"));
    if (!result) return unavailable(404);
    const { file, digest } = result;
    const response = { request, mirror, image: Boolean(image), digest, matches: validatorFor(request) };
    if (Buffer.isBuffer(file)) return sendFile(response, '"' + sha256(file) + '"', file);
    if (!single || !image) return unavailable(404);
    return await sendImage(response, source, schedule, name, single, file);
  } catch {
    // Readers distinguish a temporary outage from authoritative withdrawal.
    return unavailable(503);
  }
}
