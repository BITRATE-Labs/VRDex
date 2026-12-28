import { syncClubEventOperations } from "./_clubOperationEvents";
import type { AuthSubject } from "./_communityAuthority";
import { eventContributionFingerprint } from "./_eventContributionPreflight";
import { createEventSortTitle, sanitizeEventDraftInput } from "./_eventInputs";
import { eventDateForInstant, normalizeEventSchedule } from "./_eventSchedule";
import { occurrenceTimes } from "./_eventSeries.calendar";
import { reconcileRoomLifetime } from "./_eventSetRooms";
import { SERIES_OWNED_EVENT_FIELDS, type SeriesOwnedEventField } from "./_eventSeriesModel";
import type { Doc } from "./_generated/dataModel";
import type { DatabaseReader, DatabaseWriter, MutationCtx } from "./_generated/server";
import { reindexEventSearchDocument } from "./_searchDocuments";
import { getWorldBySlug, validateWorldSlug } from "./_worldSlugs";
import {
  eventSearchAssociations,
  linkedPublishedEventWorld,
  replaceEventWorldLink,
  syncPreservedEventAssociations,
} from "./events.associations";
import { reconcileEventMediaScheduleChange } from "./events.commands";

export function seriesAuthSubject(series: Doc<"eventSeries">): AuthSubject {
  return {
    tokenIdentifier: "series:" + series._id,
    issuer: "vrdex-series",
    subject: series.authorityUserId,
    displayName: "VRDex",
  };
}

export type SeriesFieldValues = Partial<Record<SeriesOwnedEventField, unknown>>;

const FIELD_DEFAULTS: SeriesFieldValues = { mediaLinks: [], watchMode: "event_stream", watchSurfaceEnabled: false };

export const NUMBER_FIELDS = new Set<SeriesOwnedEventField>(["startAt", "doorsOpenAt", "endAt"]);

function comparable(field: SeriesOwnedEventField, value: unknown): unknown {
  const filled = value ?? FIELD_DEFAULTS[field] ?? (NUMBER_FIELDS.has(field) ? undefined : "");
  // Key-order-insensitive so stored links and series links compare by content.
  return field === "mediaLinks"
    ? JSON.stringify((filled as object[]).map((link) => Object.entries(link).sort(([a], [b]) => (a < b ? -1 : 1))))
    : filled;
}

/** Whether two values of a series-owned field are the same once missing values take their defaults. */
export function sameSeriesFieldValue(field: SeriesOwnedEventField, a: unknown, b: unknown): boolean {
  return comparable(field, a) === comparable(field, b);
}

/** Sorted series-owned fields where `event` differs from what the series would give it on `date`. */
export async function seriesOverridesFor(
  db: DatabaseReader,
  series: Doc<"eventSeries">,
  event: Doc<"events">,
  date: string,
): Promise<SeriesOwnedEventField[]> {
  // A start that does not exist on `date` leaves the series times undefined, so any event time is an override.
  const fromSeries: SeriesFieldValues = { ...series, ...occurrenceTimes(series, date) };
  const fromEvent: SeriesFieldValues = { ...event, worldSlug: (await linkedPublishedEventWorld(db, event._id))?.slug };
  return SERIES_OWNED_EVENT_FIELDS.filter(
    (field) => !sameSeriesFieldValue(field, fromEvent[field], fromSeries[field]),
  ).sort();
}

// Never throws: an unpublished world must not fail the series every day, so the night goes unlinked.
export async function publishedWorldOrUndefined(db: DatabaseReader, series: Doc<"eventSeries">) {
  if (series.worldSlug === undefined) return undefined;
  const validation = validateWorldSlug(series.worldSlug);
  const world = validation.ok ? await getWorldBySlug(db, validation.slug) : null;
  if (world?.publicationState === "published") return world;
  console.warn("series world not published", { seriesId: series._id, worldSlug: series.worldSlug });
  return undefined;
}

type TimeField = "startAt" | "doorsOpenAt" | "endAt";

const TIME_FIELDS = ["startAt", "doorsOpenAt", "endAt"] as const;

/** Whether a night's times and slots pass the editor's own checks: doors at or before start, end after start, slots inside. */
function timesFit(
  title: string,
  times: { startAt: number; doorsOpenAt?: number; endAt?: number },
  timezone: string,
  slots: { startAt: number; endAt?: number }[],
): boolean {
  try {
    sanitizeEventDraftInput({
      title,
      ...times,
      timezone,
      slotLinks: slots.map((slot) => ({ displayLabel: "", ...slot })),
    });
    return true;
  } catch {
    return false;
  }
}

type TimePatch = Partial<Record<TimeField, number | undefined>>;

function adjustedTimes(event: Doc<"events">, changed: SeriesOwnedEventField[], fromSeries: SeriesFieldValues) {
  const pick = (field: TimeField) =>
    changed.includes(field) ? (fromSeries[field] as number | undefined) : event[field];
  const startAt = pick("startAt")!;
  const delta = startAt - event.startAt!;
  // An overridden doors or end time rides along with the start, like the slots, so the night keeps its shape.
  const ride = (field: "doorsOpenAt" | "endAt") => {
    const value = pick(field);
    return value !== undefined && !changed.includes(field) && (event.overrides ?? []).includes(field)
      ? value + delta
      : value;
  };
  const next = { startAt, doorsOpenAt: ride("doorsOpenAt"), endAt: ride("endAt") };
  return { next, delta };
}

async function occurrenceTimeChanges(
  db: DatabaseWriter,
  series: Doc<"eventSeries">,
  event: Doc<"events">,
  changed: SeriesOwnedEventField[],
  fromSeries: SeriesFieldValues,
  now: number,
): Promise<TimePatch> {
  const timePatch: TimePatch = {};
  const { next, delta } = adjustedTimes(event, changed, fromSeries);
  const slots = await db
    .query("eventSlots")
    .withIndex("by_eventId", (q) => q.eq("eventId", event._id))
    .collect();
  const fits = timesFit(
    changed.includes("title") ? series.title : event.title,
    next,
    (changed.includes("timezone") ? series.timezone : event.timezone) ?? "UTC",
    slots.map((slot) => ({
      startAt: slot.startAt + delta,
      endAt: slot.endAt === undefined ? undefined : slot.endAt + delta,
    })),
  );
  if (fits) {
    for (const field of TIME_FIELDS) if (next[field] !== event[field]) timePatch[field] = next[field];
  } else {
    console.warn("series times do not fit this night; its times are left unchanged", {
      eventId: event._id,
      seriesId: series._id,
    });
    const skipped = changed.filter((field) => NUMBER_FIELDS.has(field));
    await db.patch(event._id, {
      overrides: [...new Set([...(event.overrides ?? []), ...skipped])].sort(),
      updatedAt: now,
    });
  }
  return timePatch;
}

function seriesEventPatch(
  series: Doc<"eventSeries">,
  event: Doc<"events">,
  changed: SeriesOwnedEventField[],
  fromSeries: SeriesFieldValues,
  timePatch: TimePatch,
  now: number,
) {
  const patch: Record<string, unknown> = { updatedAt: now, ...timePatch };
  for (const field of changed) if (field !== "worldSlug") patch[field] = fromSeries[field];
  if ("title" in patch) patch.sortTitle = createEventSortTitle(series.title);
  if ("startAt" in patch || "timezone" in patch) {
    const startAt = (patch.startAt as number | undefined) ?? event.startAt!;
    const timeZone = (patch.timezone as string | undefined) ?? event.timezone;
    Object.assign(
      patch,
      normalizeEventSchedule({ kind: "timed", startAt, date: eventDateForInstant(startAt, timeZone), timeZone }),
    );
  }
  if (event.contributionFingerprint !== undefined && event.communityProfileId !== undefined) {
    patch.contributionFingerprint = eventContributionFingerprint(
      event.communityProfileId,
      (patch.eventDate as string | undefined) ?? event.eventDate!,
      (patch.title as string | undefined) ?? event.title,
    );
  }
  return patch as Partial<Doc<"events">>;
}

async function shiftEventSlots(
  ctx: MutationCtx,
  series: Doc<"eventSeries">,
  event: Doc<"events">,
  updated: Doc<"events">,
  now: number,
) {
  const { db } = ctx;
  const delta = updated.startAt! - event.startAt!;
  const slots = await db
    .query("eventSlots")
    .withIndex("by_eventId", (q) => q.eq("eventId", event._id))
    .collect();
  for (const slot of slots) {
    await db.patch(slot._id, {
      startAt: slot.startAt + delta,
      ...(slot.endAt === undefined ? {} : { endAt: slot.endAt + delta }),
      updatedAt: now,
    });
  }
  await syncClubEventOperations(ctx, event._id);
  await reconcileEventMediaScheduleChange(db, event, updated.startAt, seriesAuthSubject(series), now);
}

/**
 * Copies `fields` from the series onto one night and never touches `overrides`. Time fields are skipped on a
 * date-only night and on a date where the rule start does not exist. Slots, and overridden doors and end times,
 * move by the same delta as the start; when the result still fails the editor's checks the night's times stay as they
 * were and the skipped fields become overrides, so the night shows a Reset and later edits stop targeting it.
 */
export async function applySeriesFields(
  ctx: MutationCtx,
  series: Doc<"eventSeries">,
  event: Doc<"events">,
  fields: readonly SeriesOwnedEventField[],
  now: number,
): Promise<boolean> {
  const { db } = ctx;
  const times = event.startAt === undefined ? null : occurrenceTimes(series, event.occurrenceDate!);
  const wanted = fields.filter((field) => times !== null || !NUMBER_FIELDS.has(field));
  const withWorld = wanted.includes("worldSlug");
  const world = withWorld ? await publishedWorldOrUndefined(db, series) : undefined;
  const fromSeries: SeriesFieldValues = { ...series, ...times, worldSlug: world?.slug };
  const fromEvent: SeriesFieldValues = {
    ...event,
    worldSlug: withWorld ? (await linkedPublishedEventWorld(db, event._id))?.slug : undefined,
  };
  let changed = wanted.filter((field) => !sameSeriesFieldValue(field, fromEvent[field], fromSeries[field]));
  let timePatch: TimePatch = {};
  if (changed.some((field) => NUMBER_FIELDS.has(field))) {
    timePatch = await occurrenceTimeChanges(db, series, event, changed, fromSeries, now);
    changed = changed.filter((field) => !NUMBER_FIELDS.has(field));
  }
  if (changed.length === 0 && Object.keys(timePatch).length === 0) return false;

  await db.patch(event._id, seriesEventPatch(series, event, changed, fromSeries, timePatch, now));
  const updated = (await db.get(event._id))!;
  await reconcileRoomLifetime(ctx, event, updated);

  if (updated.startAt !== event.startAt) {
    await shiftEventSlots(ctx, series, event, updated, now);
    // ponytail: no telemetry rollup recompute; it needs a confirmed instance association, which only a started night has.
  }
  if (changed.includes("worldSlug")) await replaceEventWorldLink(db, updated, world, now, { preserveNonPublic: true });
  await syncPreservedEventAssociations(db, updated, now, {
    preserveParticipants: true,
    preserveSlots: true,
    preserveWorld: true,
  });
  const community = updated.communityProfileId === undefined ? null : await db.get(updated.communityProfileId);
  await reindexEventSearchDocument(
    db,
    updated,
    {
      community: community?.profileType === "community" ? community : undefined,
      ...(await eventSearchAssociations(db, updated)),
    },
    now,
  );
  return true;
}

/** Adds to `after.overrides` every series-owned field a night edit changed, plus worldSlug when the linked world changed. */
export async function recordOccurrenceOverrides(
  db: DatabaseWriter,
  before: Doc<"events">,
  after: Doc<"events">,
  worldChanged: boolean,
): Promise<void> {
  const was: SeriesFieldValues = before;
  const is: SeriesFieldValues = after;
  const current = after.overrides ?? [];
  const added = SERIES_OWNED_EVENT_FIELDS.filter(
    (field) =>
      !current.includes(field) &&
      (field === "worldSlug" ? worldChanged : !sameSeriesFieldValue(field, was[field], is[field])),
  );
  if (added.length > 0) await db.patch(after._id, { overrides: [...current, ...added].sort() });
}
