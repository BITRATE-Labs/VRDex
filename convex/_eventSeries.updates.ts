import { sanitizeEventDraftInput, type EventOwnerDraftInput } from "./_eventInputs";
import { type SeriesBounds, validateSeriesRule } from "./_eventSeries.calendar";
import { NUMBER_FIELDS, sameSeriesFieldValue, type SeriesFieldValues } from "./_eventSeries.projection";
import { SERIES_OWNED_EVENT_FIELDS, type SeriesOwnedEventField, type SeriesRule } from "./_eventSeriesModel";
import type { Doc } from "./_generated/dataModel";
import type { DatabaseReader } from "./_generated/server";
import { getWorldBySlug, validateWorldSlug } from "./_worldSlugs";

export type SeriesUpdate = {
  title?: string;
  summary?: string | null;
  timezone?: string;
  venueLabel?: string | null;
  worldSlug?: string | null;
  mediaLinks?: EventOwnerDraftInput["mediaLinks"];
  watchMode?: EventOwnerDraftInput["watchMode"];
  watchSurfaceEnabled?: boolean;
  bannerImageUrl?: string | null;
  thumbnailImageUrl?: string | null;
  sourceUrl?: string | null;
  rule?: SeriesRule;
  endsOn?: string | null;
  count?: number | null;
};

type EditableSeriesField = Exclude<SeriesOwnedEventField, "startAt" | "doorsOpenAt" | "endAt">;

const EDITABLE_SERIES_FIELDS = SERIES_OWNED_EVENT_FIELDS.filter(
  (field) => !NUMBER_FIELDS.has(field),
) as EditableSeriesField[];

const RULE_KEYS = ["frequency", "weekday", "ordinal", "startTime", "doorsTime", "endTime"] as const;

const RULE_TIME_FIELDS: Partial<Record<(typeof RULE_KEYS)[number], SeriesOwnedEventField>> = {
  startTime: "startAt",
  doorsTime: "doorsOpenAt",
  endTime: "endAt",
};

const DAY_MINUTES = 24 * 60;

const MAX_DOORS_LEAD_MINUTES = 12 * 60;

const minutesOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));

async function updatedSeriesFields(db: DatabaseReader, series: Doc<"eventSeries">, update: SeriesUpdate, now: number) {
  const merged = Object.fromEntries(
    EDITABLE_SERIES_FIELDS.map((field) => [
      field,
      update[field] === undefined ? series[field] : (update[field] ?? undefined),
    ]),
  );
  // The start instant is a placeholder: only the string, link and watch fields are read back.
  const clean: SeriesFieldValues = sanitizeEventDraftInput({
    ...merged,
    title: merged.title as string,
    startAt: now,
  } as EventOwnerDraftInput);
  clean.timezone ??= series.timezone;
  const patch: Record<string, unknown> = {};
  const changed = new Set<SeriesOwnedEventField>();
  for (const field of EDITABLE_SERIES_FIELDS) {
    if (update[field] === undefined || sameSeriesFieldValue(field, series[field], clean[field])) continue;
    patch[field] = clean[field];
    changed.add(field);
  }
  if (typeof patch.worldSlug === "string") {
    const validation = validateWorldSlug(patch.worldSlug);
    const world = validation.ok ? await getWorldBySlug(db, validation.slug) : null;
    if (world?.publicationState !== "published") throw new Error("World profile was not found or is not published.");
    patch.worldSlug = world.slug;
  }
  if (changed.has("timezone")) for (const field of ["startAt", "doorsOpenAt", "endAt"] as const) changed.add(field);
  return { patch, changed };
}

function updateRule(
  series: Doc<"eventSeries">,
  rule: SeriesRule | undefined,
  patch: Record<string, unknown>,
  changed: Set<SeriesOwnedEventField>,
) {
  if (rule === undefined) return false;
  const ruleDiff = RULE_KEYS.filter((key) => rule[key] !== series.rule[key]);
  if (!ruleDiff.length) return false;
  patch.rule = rule;
  for (const key of ruleDiff) {
    const field = RULE_TIME_FIELDS[key];
    if (field) changed.add(field);
  }
  // Only on this edit: a doors time past the start is the previous day, so a stale one reads as hours early.
  const lead = (minutesOf(rule.startTime) - minutesOf(rule.doorsTime ?? rule.startTime) + DAY_MINUTES) % DAY_MINUTES;
  if ((ruleDiff.includes("startTime") || ruleDiff.includes("doorsTime")) && lead > MAX_DOORS_LEAD_MINUTES) {
    throw new Error("Doors-open time must be within 12 hours of the start time.");
  }
  return true;
}

/**
 * The series patch for an edit and the event fields it changes. String fields go through the event sanitiser so
 * series values match stored event values. Bounds are validated only for the parts being changed, so an ended
 * series (whose endsOn can precede startsOn) stays editable.
 */
export async function seriesUpdatePatch(
  db: DatabaseReader,
  series: Doc<"eventSeries">,
  update: SeriesUpdate,
  now: number,
): Promise<{ patch: Partial<Doc<"eventSeries">>; changed: SeriesOwnedEventField[]; datesChanged: boolean }> {
  const { patch, changed } = await updatedSeriesFields(db, series, update, now);
  let datesChanged = updateRule(series, update.rule, patch, changed);
  const bounds: SeriesBounds = { startsOn: series.startsOn };
  if (update.endsOn !== undefined && (update.endsOn ?? undefined) !== series.endsOn) {
    patch.endsOn = bounds.endsOn = update.endsOn ?? undefined;
    datesChanged = true;
  }
  if (update.count !== undefined && (update.count ?? undefined) !== series.count) {
    patch.count = bounds.count = update.count ?? undefined;
    datesChanged = true;
  }
  if (update.rule !== undefined || datesChanged) validateSeriesRule(update.rule ?? series.rule, bounds);
  return { patch: patch as Partial<Doc<"eventSeries">>, changed: [...changed].sort(), datesChanged };
}
