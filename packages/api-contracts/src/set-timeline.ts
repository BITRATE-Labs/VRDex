import { z } from "zod";

export const SET_SAMPLE_RATE = 48_000;
export const MAX_SET_FRAMES = 24 * 60 * 60 * SET_SAMPLE_RATE;
export const MAX_AUDIBLE_SPANS = 512;
export const MAX_TIMELINE_BYTES = 192 * 1024;

const frame = z.number().int().nonnegative().max(MAX_SET_FRAMES);
const publicLabel = z.string().min(1).max(160)
  .refine(value => value === value.trim() && !/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(value))
  .refine(value => !/(?:[a-z]:[\\/]|\\\\|(?:^|\s)\/[^/\s]+\/|[a-z]+:\/\/|\b[0-9a-f]{40,64}\b)/i.test(value));

export const AudibleSpanSchema = z.strictObject({
  label: publicLabel,
  start: frame,
  end: frame,
});

export const SetTimelineSchema = z.strictObject({
  version: z.literal(1),
  sampleRate: z.literal(SET_SAMPLE_RATE),
  frames: frame.positive(),
  entries: z.array(AudibleSpanSchema).min(1).max(MAX_AUDIBLE_SPANS),
}).refine(({ frames, entries }) => entries.every(({ start, end }, i) =>
  start < end && end <= frames && (i === 0 || start >= entries[i - 1]!.start)
)).refine(value => new TextEncoder().encode(JSON.stringify(value)).byteLength <= MAX_TIMELINE_BYTES)
  .meta({ id: "SetTimeline", description: "Selected public labels in audible [start, end) intervals at 48 kHz, relative to the shared recording. Entries can overlap or repeat." });

export type SetTimeline = z.infer<typeof SetTimelineSchema>;

/** Local export helper. The caller supplies opt-in public labels, never a recorder project. */
export function trimSetTimeline(
  entries: readonly z.infer<typeof AudibleSpanSchema>[],
  range: { start: number; end: number },
): SetTimeline {
  const start = frame.parse(range.start);
  const end = frame.parse(range.end);
  const clipped = entries.flatMap(entry => {
    const span = AudibleSpanSchema.parse(entry);
    if (span.start >= span.end) throw Error("Invalid audible span");
    const from = Math.max(span.start, start);
    const to = Math.min(span.end, end);
    return from < to ? [{ label: span.label, start: from - start, end: to - start }] : [];
  });
  return SetTimelineSchema.parse({
    version: 1, sampleRate: SET_SAMPLE_RATE, frames: end - start,
    entries: clipped.sort((a, b) => a.start - b.start),
  });
}

function allowedListeningQuery(query: URLSearchParams, video: boolean) {
  for (const name of query.keys()) {
    if (name !== "si" && !/^utm_(?:source|medium|campaign|content|term)$/.test(name)
        && !(video && name === "v")) return false;
  }
  return true;
}

const MAX_LISTENING_URL_LENGTH = 1024;

function listeningPath(host: string, path: string) {
  if (host === "archive.org" && /^\/details\/[\w.-]+$/.test(path)) return "https://archive.org" + path;
  if ((host === "soundcloud.com" || host === "mixcloud.com") && /^\/[\w.-]+\/[\w.-]+$/.test(path)) {
    return "https://" + host + path + (host === "mixcloud.com" ? "/" : "");
  }
  return null;
}

// Admit canonical listening pages. Never fetch a supplied URL, attach credentials,
// or copy an opaque query, playlist, private sharing token or fragment into the feed.
export function listeningPage(value: string): string | null {
  if (value.length > MAX_LISTENING_URL_LENGTH || !/^https:\/\/[a-z0-9.-]+\//i.test(value) ||
      /[\s\\#%]/.test(value) || /\/\.{1,2}(?:\/|$)/.test(value)) return null;
  let url: URL;
  try { url = new URL(value); } catch { return null; }
  const host = url.hostname.replace(/^www\./, "");
  const path = url.pathname.replace(/\/$/, "");
  const video = host === "youtube.com" && path === "/watch";
  const query = url.searchParams;
  if (!allowedListeningQuery(query, video)) return null;
  if (video || host === "youtu.be") {
    if (video && query.getAll("v").length !== 1) return null;
    const id = video ? query.get("v")! : path.slice(1);
    return /^[\w-]{11}$/.test(id) ? "https://www.youtube.com/watch?v=" + id : null;
  }
  // Normalizing a Mixcloud page can append a slash. Only save links we can read back.
  const canonical = listeningPath(host, path);
  return canonical && canonical.length <= MAX_LISTENING_URL_LENGTH ? canonical : null;
}

export const SetRecordingInputSchema = z.strictObject({
  url: z.string().max(MAX_LISTENING_URL_LENGTH).refine(value => listeningPage(value) !== null),
  timeline: SetTimelineSchema.optional(),
});
