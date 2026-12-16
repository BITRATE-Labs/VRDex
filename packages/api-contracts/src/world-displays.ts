import { z } from "zod";

export const worldDisplayKeyPattern = /^[a-z0-9][a-z0-9-]{0,47}$/;
const displayKey = z.string().regex(worldDisplayKeyPattern);
const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const code = z.string().regex(/^[A-Z0-9]{4,10}$/);
const revision = z.string().regex(/^[0-9A-F]{24}$/);
const slot = z.int().min(1).max(8);
const label = (max: number) => z.string().min(1).max(max).regex(/^[^\p{Cc}]+$/u).refine(s => !!s.trim());

// Udon rejects a whole catalogue for one unsupported date.
const instant = z.int().min(Date.UTC(2000, 0)).max(Date.UTC(2100, 0) - 1);
const ordered = (v: { startAt?: number; endAt?: number }) =>
  v.startAt === undefined || v.endAt === undefined || v.endAt > v.startAt;
const set = z.strictObject({
  displayLabel: label(256), position: z.int().nonnegative(),
  startAt: instant.optional(), endAt: instant.optional(),
}).refine(ordered).meta({ id: "WorldDisplaySet" });
const common = {
  id, slug: id, communitySlug: id, communityName: label(160), title: label(256),
  status: z.literal("scheduled"), lineup: z.array(set).max(64),
};

export const WorldDisplayEventSchema = z.discriminatedUnion("scheduleKind", [
  z.strictObject({ ...common, scheduleKind: z.literal("timed"), startAt: instant, endAt: instant.optional() }).refine(ordered),
  z.strictObject({ ...common, scheduleKind: z.literal("date_only"), eventDate: z.iso.date().refine(s => s.startsWith("20")) }),
]).meta({ id: "WorldDisplayEvent" });

const header = { version: z.literal(1), display: displayKey };
export const WorldDisplayLineupSchema = z.strictObject({
  ...header, code, slot, communitySlug: id, displayRevision: revision,
  events: z.array(WorldDisplayEventSchema).min(1).max(32),
}).meta({ id: "WorldDisplayLineup" });

// A current set is a short-lived observation, independent of the catalogue
// revision. Never carry it over to the next request or the static mirror.
export const WorldDisplayObservationSchema = z.strictObject({
  ...header, code, slot, communitySlug: id,
  current: z.strictObject({
    eventId: id, setId: id, labels: z.array(label(128)).min(1).max(8),
    observedAt: instant, expiresAt: instant,
  }).refine(({ observedAt, expiresAt }) => expiresAt > observedAt && expiresAt - observedAt <= 15_000).nullable(),
}).meta({ id: "WorldDisplayObservation" });

const image = z.array(z.int().min(0).max(2048)).length(3)
  .describe("Bank, width and height. All zero when empty.");
const group = z.strictObject({
  slot, code, name: label(48), revision, featured: image, gallery: image,
  prints: z.array(z.int().min(0).max(2048)).length(48)
    .describe("Twelve bottom-left x, y, width, height rectangles in gallery pixels."),
  lineup: z.strictObject({
    bank: z.int().min(1).max(16), communitySlug: id, revision, observed: z.literal(true).optional(),
  }).optional(),
});
export const WorldDisplayDirectorySchema = z.strictObject({
  ...header, groups: z.array(group).max(8),
}).meta({ id: "WorldDisplayDirectory" });
