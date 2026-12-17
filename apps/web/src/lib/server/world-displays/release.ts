import { createHash } from "node:crypto";
import { WorldDisplayEventSchema } from "@vrdex/api-contracts";
import type { FunctionReturnType } from "convex/server";
import type { api } from "@convex-generated-api";

export type Channel = NonNullable<FunctionReturnType<typeof api.worldDisplays.publicChannel>>;
export type Poster = NonNullable<Channel["prints"][number]>;
type Program = Channel["events"][number];
type FileRef = [number, number, number];

export const sha256 = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
const revision = (value: unknown) => sha256(JSON.stringify(value)).slice(0, 24).toUpperCase();
const safeId = (v: string) => /^[A-Za-z0-9_-]{1,128}$/.test(v);
// Select fields before validating. A malformed event must not prevent
// the rest of a club's public schedule from loading in the receiver.
function program(e: Program, slug: string) {
  if (e.communitySlug !== slug) return null;
  const result = WorldDisplayEventSchema.safeParse({
    id: e.id, slug: e.slug, communitySlug: slug, communityName: groupName(e.communityName, 160),
    title: displayText(e.title, 256), status: e.status,
    scheduleKind: e.scheduleKind,
    ...(e.scheduleKind === "timed" ? { startAt: e.startAt, endAt: e.endAt } : { eventDate: e.eventDate }),
    lineup: e.lineup.map(({ displayLabel, position, startAt, endAt }) => ({
      displayLabel: displayText(displayLabel, 256), position, startAt, endAt,
    })),
  });
  return result.success ? result.data : null;
}

// Two preconfigured addresses per channel. A hash can choose the same bank
// on consecutive edits, so the receiver must also match displayRevision.
const bankFor = (slot: number, rev: string) => 2 * slot - 1 + parseInt(rev[0], 16) % 2;
const filename = (kind: string, bank: number) =>
  kind + "-" + String(bank).padStart(2, "0") + (kind === "lineup" ? ".json" : ".png");

function groupName(raw: string, maxUnits: number) {
  return displayText(raw.replace(/[<>]/g, " "), maxUnits);
}

// Udon limits labels by UTF-16 units. Keep whole characters at each boundary.
export function displayText(raw: string, maxUnits: number) {
  let name = "";
  for (const character of raw.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ").trim()) {
    if (name.length + character.length > maxUnits) break;
    name += character;
  }
  return name.trimEnd();
}

function lineupFile(display: string, channel: Channel) {
  const { code, slot, communitySlug } = channel;
  const base = { version: 1, display, code, slot, communitySlug };
  const events: NonNullable<ReturnType<typeof program>>[] = [];
  let size = Buffer.byteLength(JSON.stringify({ ...base, displayRevision: "0".repeat(24), events: [] }));
  for (const event of channel.events) {
    const record = program(event, communitySlug);
    if (!record || events.some(r => r.id === record.id || r.slug === record.slug)) continue;
    const addition = Buffer.byteLength(JSON.stringify(record)) + Number(events.length > 0);
    if (size + addition > 256 * 1024) break;
    size += addition;
    events.push(record);
    if (events.length === 32) break;
  }
  if (!events.length) return null;
  const displayRevision = revision({ ...base, events });
  const bank = bankFor(slot, displayRevision);
  return {
    reference: { bank, communitySlug, revision: displayRevision },
    bytes: Buffer.from(JSON.stringify({ ...base, displayRevision, events })),
  };
}

export type Tile = { poster: Poster; x: number; y: number; width: number; height: number; inset: number };
export type Sheet = { tiles: Tile[]; width: number; height: number };

function featured(poster: Poster): Sheet {
  const scale = Math.min(1, 1536 / Math.max(poster.width, poster.height));
  const width = Math.max(1, Math.round(poster.width * scale));
  const height = Math.max(1, Math.round(poster.height * scale));
  return { width, height, tiles: [{ poster, x: 0, y: 0, width, height, inset: 0 }] };
}

function gallery(artwork: Channel["prints"], prints: number[]): Sheet | null {
  const count = artwork.filter(Boolean).length;
  if (!count) return null;
  const columns = Math.ceil(Math.sqrt(count));
  const rows = Math.ceil(count / columns);
  const w = Math.min(1024, Math.floor(2048 / columns));
  const h = Math.min(1024, Math.floor(2048 / rows));
  const inset = 8;
  const tiles: Tile[] = [];
  artwork.forEach((poster, index) => {
    if (!poster) return;
    const scale = Math.min(1, (w - 2 * inset) / poster.width, (h - 2 * inset) / poster.height);
    const width = Math.max(1, Math.round(poster.width * scale));
    const height = Math.max(1, Math.round(poster.height * scale));
    const x = (tiles.length % columns) * w + Math.floor((w - width) / 2);
    const y = Math.floor(tiles.length / columns) * h + Math.floor((h - height) / 2);
    tiles.push({ poster, x, y, width, height, inset });
    // Sharp measures y from the top. Unity's UV rectangles start at the bottom.
    prints.splice(4 * index, 4, x, rows * h - y - height, width, height);
  });
  return { tiles, width: columns * w, height: rows * h };
}

function validDisplayChannel({ slot, code, communitySlug }: Channel) {
  if (
    !safeId(communitySlug) ||
    !/^[A-Z0-9]{4,10}$/.test(code) ||
    !Number.isInteger(slot) ||
    slot < 1 ||
    slot > 8
  )
    return false;
  return true;
}

function channelArtwork(
  files: Map<string, Buffer | Sheet>,
  slot: number,
  posters: Channel["prints"],
) {
  const artRevision = revision(
    posters.some(Boolean) ? posters.map((p) => p && [p.sha256, p.width, p.height]) : [],
  );
  const bank = bankFor(slot, artRevision);
  const prints = Array<number>(48).fill(0);
  const image = (kind: string, sheet: Sheet | null): FileRef => {
    if (!sheet) return [0, 0, 0];
    files.set(filename(kind, bank), sheet);
    return [bank, sheet.width, sheet.height];
  };
  return {
    revision: artRevision,
    featured: image("featured", posters[0] ? featured(posters[0]) : null),
    gallery: image("gallery", gallery(posters.slice(1), prints)),
    prints,
  };
}

function lineupReference(
  lineup: ReturnType<typeof lineupFile>,
  mirror: boolean,
  options?: { observed: boolean },
) {
  if (!lineup) return {};
  if (mirror || !options?.observed) return { lineup: lineup.reference };
  return { lineup: { ...lineup.reference, observed: true as const } };
}

export function release(display: string, channels: Channel[], mirror: boolean, options?: { observed: boolean }) {
  const files = new Map<string, Buffer | Sheet>();
  const groups: Array<{ code: string; slot: number; name: string; revision: string;
    featured: FileRef; gallery: FileRef; prints: number[];
    lineup?: { bank: number; communitySlug: string; revision: string; observed?: true } }> = [];
  for (const c of [...channels].sort((a, b) => a.slot - b.slot)) {
    const { slot, code } = c;
    if (!validDisplayChannel(c) || groups.some(g => g.code === code || g.slot === slot)) continue;
    const name = groupName(c.name, 48);
    if (!name) continue;
    const lineup = lineupFile(display, c);
    const posters = mirror && !c.mirrorArt ? [] : c.prints;
    if (!lineup && !posters.some(Boolean)) continue;
    if (lineup) files.set(filename("lineup", lineup.reference.bank), lineup.bytes);
    groups.push({
      code, name, slot, ...channelArtwork(files, slot, posters),
      ...lineupReference(lineup, mirror, options),
    });
  }
  const directory = Buffer.from(JSON.stringify({ version: 1, display, groups }));
  files.set("display.json", directory);
  return { files, digest: sha256(directory) };
}
