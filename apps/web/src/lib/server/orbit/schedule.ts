import { createHash } from "node:crypto";
import { PublicEventSchema } from "@vrdex/api-contracts";

export const sandboxHost = "sandbox.vrdex.net";

// Deliberately one public sandbox record. Never select an event by request input
// or use a club's latest event if the approved one has been withdrawn.
export const pilot = {
  community: "orbit-board-test",
  slug: "bf2x9fa",
  id: "yn7dxgregejpjk7pxsy2jrs0fd8m3t4a",
} as const;

export const width = 1088;
export const height = 1530;

export type Schedule = {
  title: string;
  community: string;
  link: string;
  date: string | null;
  start: number | null;
  end: number | null;
  rows: { name: string; start: number | null }[];
  more: number;
};

function label(value: string) {
  // Collapse layout controls and directional overrides in user-supplied names.
  const clean = value.replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069\s]+/gu, " ").trim();
  if (!clean || clean.length > 512) throw new Error("Invalid display label");
  return clean;
}

export function publicSchedule(value: unknown, now: number): Schedule | null {
  if (value === null) return null;
  const event = PublicEventSchema.parse(value);
  if (event.id !== pilot.id || event.slug !== pilot.slug ||
      event.communitySlug !== pilot.community || event.status === "cancelled") return null;

  // The public calendar's fallback windows are expiry rules only. Never print
  // an inferred event time when the organizer published just a date.
  const date = event.scheduleKind === "date_only" ? event.eventDate : null;
  const start = event.startAt ?? null;
  const end = event.endAt ?? null;
  const hour = 3_600_000;
  const expiry = date ? Date.parse(date) + 36 * hour : end ?? Number(start) + 6 * hour;
  if (!Number.isFinite(expiry) || now >= expiry || (end !== null && end <= Number(start))) return null;

  // One entry per billed set. Keep shared billing and untimed entries together,
  // and never append the playback slots to an already populated lineup.
  const entries = event.lineup?.length ? event.lineup : (event.slots ?? []);
  const rows = [...entries].sort((a, b) => a.position - b.position).slice(0, 10)
    .map((row) => ({ name: label(row.displayLabel), start: date ? null : row.startAt ?? null }));
  return {
    community: label(event.communityName ?? pilot.community),
    title: label(event.title),
    link: `https://${sandboxHost}/${pilot.community}/events/${pilot.slug}`,
    date, start, end, rows, more: entries.length - rows.length,
  };
}

export function digest(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex").toUpperCase();
}

export function directory(revision: string | null) {
  // Derive the address identically on independent serverless workers. The
  // receiver compares revisions even when two edits land in the same bank.
  const bank = revision ? 1 + (parseInt(revision[0], 16) % 2) : 0;
  return {
    version: 1,
    display: "orbit-spawn",
    groups: revision ? [{
      code: "BITR8", name: "Orbit Sandbox", slot: 1, revision,
      featured: [bank, width, height], gallery: [0, 0, 0],
      prints: Array<number>(12 * 4).fill(0),
    }] : [],
  };
}
