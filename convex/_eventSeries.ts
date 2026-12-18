import { sanitizeEventDraftInput, type EventOwnerDraftInput } from "./_eventInputs";
import { eventOutputIsAuthorized } from "./_eventOutputSetup";
import { eventDateForInstant } from "./_eventSchedule";
import { DAY_MS, fromDay, occurrenceDates, occurrenceTimes, seriesRuleFor, toDay } from "./_eventSeries.calendar";
import {
  applySeriesFields,
  publishedWorldOrUndefined,
  seriesAuthSubject,
  seriesOverridesFor,
} from "./_eventSeries.projection";
import {
  SERIES_HORIZON_DAYS,
  SERIES_OWNED_EVENT_FIELDS,
  type SeriesOwnedEventField,
  type SeriesRepeat,
} from "./_eventSeriesModel";
import { enqueueSeriesSync } from "./_eventSeriesSync";
import { enqueueEventSync } from "./_eventSync";
import type { Doc, Id } from "./_generated/dataModel";
import type { DatabaseReader, DatabaseWriter, MutationCtx } from "./_generated/server";
import { canReadProfile } from "./_profilePermissions";
import { linkedPublishedEventWorld } from "./events.associations";
import { applyEventPublicationState, insertCommunityEventRecord } from "./events.creation";

export {
  occurrenceDates,
  seriesEnded,
  validateSeriesRule,
  occurrenceTimes,
  seriesRuleFor,
  requireRepeatableDraft,
} from "./_eventSeries.calendar";
export {
  seriesAuthSubject,
  sameSeriesFieldValue,
  seriesOverridesFor,
  applySeriesFields,
  recordOccurrenceOverrides,
} from "./_eventSeries.projection";
export { type SeriesUpdate, seriesUpdatePatch } from "./_eventSeries.updates";

/**
 * Links the first upcoming, published, scheduled, unowned event of the series' community on
 * `date` whose title matches, recording the fields it differs on as overrides. Started nights are never changed; a date-only event on an upcoming date is not started.
 */
async function adoptStandaloneEvent(
  db: DatabaseWriter,
  series: Doc<"eventSeries">,
  date: string,
): Promise<Id<"events"> | null> {
  const title = series.title.trim().toLowerCase();
  const now = Date.now();
  const candidates = db
    .query("events")
    .withIndex("by_communityProfileId_eventDate", (q) =>
      q.eq("communityProfileId", series.communityProfileId).eq("eventDate", date),
    );
  for await (const event of candidates) {
    if (
      event.seriesId !== undefined ||
      event.moderationRemovedAt !== undefined ||
      event.publicationState !== "published" ||
      event.eventStatus !== "scheduled" ||
      (event.startAt !== undefined && event.startAt <= now) ||
      event.title.trim().toLowerCase() !== title
    )
      continue;
    await db.patch(event._id, {
      seriesId: series._id,
      occurrenceDate: date,
      overrides: await seriesOverridesFor(db, series, event, date),
      updatedAt: now,
    });
    return event._id;
  }
  return null;
}

/** The programme of the latest occurrence that has one. */
async function templateProgram(db: DatabaseReader, seriesId: Id<"eventSeries">) {
  const nights = db
    .query("events")
    .withIndex("by_seriesId_occurrenceDate", (q) => q.eq("seriesId", seriesId))
    .order("desc");
  for await (const night of nights) {
    const program = await db
      .query("eventMediaPrograms")
      .withIndex("by_eventId_updatedAt", (q) => q.eq("eventId", night._id))
      .order("desc")
      .first();
    if (program !== null) return program;
  }
  return null;
}

// Programme settings and authorized outputs only; sources, scenes, sessions and commands are night-owned.
// Copied once at creation; later template edits are not fanned out (spec ceiling).
async function copyProgram(db: DatabaseWriter, template: Doc<"eventMediaPrograms">, event: Doc<"events">, now: number) {
  const programId = await db.insert("eventMediaPrograms", {
    mediaSettings: template.mediaSettings,
    broadcastPolicy: template.broadcastPolicy,
    eventId: event._id,
    communityProfileId: template.communityProfileId,
    state: "draft",
    publicLinks: template.publicLinks,
    directFallbackLinks: template.directFallbackLinks,
    createdAt: now,
    updatedAt: now,
  });
  const outputs = await db
    .query("eventMediaOutputs")
    .withIndex("by_programId_key", (q) => q.eq("programId", template._id))
    .collect();
  for (const output of outputs) {
    if (!eventOutputIsAuthorized(event, output)) continue;
    const state = output.state === "active" ? "ready" : output.state;
    const outputId = await db.insert("eventMediaOutputs", {
      programId,
      eventId: event._id,
      key: output.key,
      type: output.type,
      accountModel: output.accountModel,
      state,
      label: output.label,
      region: output.region,
      credential: output.credential,
      vrcdnSetup: output.vrcdnSetup,
      twitchSetup: output.twitchSetup,
      simulcastEnabled: output.simulcastEnabled,
      compliance: output.compliance,
      playbackLinks: output.playbackLinks,
      createdAt: now,
      updatedAt: now,
    });
    if (output._id === template.currentOutputId) {
      await db.patch(programId, { currentOutputId: outputId, state: state === "ready" ? "ready" : "draft" });
    }
  }
}

/** Brings back a night an edit retired, now the rule holds it again. Started and moderation-removed nights stay down. */
async function republishRetiredNight(
  ctx: MutationCtx,
  series: Doc<"eventSeries">,
  night: Doc<"events">,
  now: number,
): Promise<void> {
  const times = occurrenceTimes(series, night.occurrenceDate!);
  if (
    times === null ||
    times.startAt <= now ||
    (night.startAt ?? Infinity) <= now ||
    night.moderationRemovedAt !== undefined
  )
    return;
  const overrides = new Set(night.overrides ?? []);
  await applySeriesFields(
    ctx,
    series,
    night,
    SERIES_OWNED_EVENT_FIELDS.filter((field) => !overrides.has(field)),
    now,
  );
  // The helper enqueues the sync itself.
  await applyEventPublicationState(
    ctx,
    (await ctx.db.get(night._id))!,
    "published",
    seriesAuthSubject(series),
    "system",
    now,
  );
}

type Materialization = { created: Id<"events">[]; adopted: Id<"events">[]; skipped: string[] };

async function materializeNight(
  ctx: MutationCtx,
  series: Doc<"eventSeries">,
  date: string,
  now: number,
  community: Doc<"profiles">,
  world: Awaited<ReturnType<typeof publishedWorldOrUndefined>>,
  template: Awaited<ReturnType<typeof templateProgram>>,
  result: Materialization,
) {
  const { db } = ctx;
  const seriesId = series._id;
  const existing = await db
    .query("events")
    .withIndex("by_seriesId_occurrenceDate", (q) => q.eq("seriesId", seriesId).eq("occurrenceDate", date))
    .first();
  if (existing !== null) {
    if (existing.seriesRetiredAt !== undefined) await republishRetiredNight(ctx, series, existing, now);
    return;
  }

  const adopted = await adoptStandaloneEvent(db, series, date);
  if (adopted !== null) {
    // Patched directly, so no record helper enqueued it.
    await enqueueEventSync(db, ctx.scheduler, adopted, "upsert");
    result.adopted.push(adopted);
    return;
  }

  const times = occurrenceTimes(series, date);
  if (times === null) {
    console.warn("series occurrence skipped", { seriesId, date });
    result.skipped.push(date);
    return;
  }
  if (times.startAt <= now) return;

  const ownerInput: EventOwnerDraftInput = {
    title: series.title,
    ...times,
    timezone: series.timezone,
    communitySlug: community.slug,
    summary: series.summary,
    venueLabel: series.venueLabel,
    mediaLinks: series.mediaLinks,
    watchMode: series.watchMode,
    watchSurfaceEnabled: series.watchSurfaceEnabled,
    bannerImageUrl: series.bannerImageUrl,
    thumbnailImageUrl: series.thumbnailImageUrl,
    sourceUrl: series.sourceUrl,
    sourceLabel: series.sourceLabel,
  };
  const { eventId } = await insertCommunityEventRecord(ctx, {
    input: { ...sanitizeEventDraftInput(ownerInput), startAt: times.startAt },
    community,
    world,
    submitter: seriesAuthSubject(series),
    publicationState: "published",
    actorSurface: "system",
    occurrence: { seriesId, occurrenceDate: date },
  });
  result.created.push(eventId);

  const event = template && (await db.get(eventId));
  if (template && event) await copyProgram(db, template, event, now);
}

/** Creates the series' missing nights up to its horizon, keyed by seriesId plus occurrenceDate, and returns retired nights the rule holds again. */
export async function materializeSeries(
  ctx: MutationCtx,
  seriesId: Id<"eventSeries">,
  now: number,
): Promise<Materialization> {
  const result: Materialization = { created: [], adopted: [], skipped: [] };
  const { db } = ctx;
  const series = await db.get(seriesId);
  if (series === null || series.state !== "active") return result;

  const today = eventDateForInstant(now, series.timezone);
  const from = series.startsOn > today ? series.startsOn : today;
  const to = eventDateForInstant(now + series.horizonDays * DAY_MS, series.timezone);
  const dates = occurrenceDates(series, from, to);
  if (dates.length === 0) return result;

  const community = await db.get(series.communityProfileId);
  if (community === null || community.profileType !== "community" || !canReadProfile("public", community)) {
    console.warn("series community not published", { seriesId });
    return result;
  }
  const world = await publishedWorldOrUndefined(db, series);
  const template = await templateProgram(db, seriesId);

  for (const date of dates) {
    await materializeNight(ctx, series, date, now, community, world, template, result);
  }
  return result;
}

/**
 * Turns a published timed event into the first occurrence of a new series, then materialises the rest.
 * The event is linked even when it is already past (the one exception to "past nights are never changed");
 * materialisation still starts from today, so nothing earlier is backfilled.
 */
export async function createSeriesFromEvent(
  ctx: MutationCtx,
  event: Doc<"events">,
  repeat: SeriesRepeat,
  authorityUserId: Id<"users">,
  now: number,
): Promise<{ seriesId: Id<"eventSeries">; created: number }> {
  const { startAt, timezone, communityProfileId } = event;
  if (
    event.publicationState !== "published" ||
    event.scheduleKind === "date_only" ||
    startAt === undefined ||
    !timezone ||
    communityProfileId === undefined ||
    event.seriesId !== undefined
  ) {
    throw new Error("Only a published timed event can repeat.");
  }

  const { rule, startsOn } = seriesRuleFor({ ...event, startAt, timezone }, repeat);

  // Copied from the stored (already sanitised) event so adoption and override checks see no spurious differences.
  const world = await linkedPublishedEventWorld(ctx.db, event._id);
  const seriesId = await ctx.db.insert("eventSeries", {
    summary: event.summary,
    venueLabel: event.venueLabel,
    worldSlug: world?.slug,
    mediaLinks: event.mediaLinks,
    watchMode: event.watchMode,
    watchSurfaceEnabled: event.watchSurfaceEnabled,
    bannerImageUrl: event.bannerImageUrl,
    thumbnailImageUrl: event.thumbnailImageUrl,
    sourceUrl: event.sourceUrl,
    sourceLabel: event.sourceLabel,
    endsOn: repeat.endsOn,
    count: repeat.count,
    communityProfileId,
    title: event.title,
    timezone,
    rule,
    startsOn,
    horizonDays: SERIES_HORIZON_DAYS,
    authorityUserId,
    state: "active",
    createdAt: now,
    updatedAt: now,
  });
  await ctx.db.patch(event._id, { seriesId, occurrenceDate: startsOn, overrides: [], updatedAt: now });
  // The link is a direct patch, so it needs its own enqueue. On create with `repeat`, the record helper already queued
  // this event and this replaces that pending job. Materialised nights enqueue inside insertCommunityEventRecord.
  await enqueueEventSync(ctx.db, ctx.scheduler, event._id, "upsert");
  const { created } = await materializeSeries(ctx, seriesId, now);
  await enqueueSeriesSync(ctx.db, ctx.scheduler, seriesId);
  return { seriesId, created: created.length };
}

/**
 * Retires the series' upcoming published nights it no longer schedules, or all of them once it is not active.
 * A bare night is unpublished and keeps its key, so materialisation never creates that date again; on an active
 * series it is also marked, so it returns if the rule comes to hold it. A night with overrides, a lineup, or slots
 * is detached and stays published. Started nights are never touched.
 */
export async function retireOccurrences(
  ctx: MutationCtx,
  series: Doc<"eventSeries">,
  now: number,
): Promise<{ unpublished: Id<"events">[]; detached: Id<"events">[] }> {
  const result = { unpublished: [] as Id<"events">[], detached: [] as Id<"events">[] };
  const { db } = ctx;
  for (const night of await upcomingPublishedNights(db, series, now)) {
    const date = night.occurrenceDate!;
    if (series.state === "active" && occurrenceDates(series, date, date).length > 0) continue;
    const customised =
      (night.overrides ?? []).length > 0 ||
      (await db
        .query("eventLineupEntries")
        .withIndex("by_eventId_position", (q) => q.eq("eventId", night._id))
        .first()) !== null ||
      (await db
        .query("eventSlots")
        .withIndex("by_eventId", (q) => q.eq("eventId", night._id))
        .first()) !== null;
    if (customised) {
      await db.patch(night._id, {
        seriesId: undefined,
        occurrenceDate: undefined,
        overrides: undefined,
        updatedAt: now,
      });
      await enqueueEventSync(db, ctx.scheduler, night._id, "upsert");
      result.detached.push(night._id);
    } else {
      // The helper enqueues the sync itself, which exports the unpublish as a delete.
      await applyEventPublicationState(ctx, night, "draft_private", seriesAuthSubject(series), "system", now);
      if (series.state === "active") await db.patch(night._id, { seriesRetiredAt: now });
      result.unpublished.push(night._id);
    }
  }
  return result;
}

/** Whether a night has not started; a date-only night counts as upcoming through its own date. */
export function isUpcomingNight(
  series: Pick<Doc<"eventSeries">, "timezone">,
  night: Doc<"events">,
  now: number,
): boolean {
  return night.startAt === undefined
    ? night.occurrenceDate! >= eventDateForInstant(now, series.timezone)
    : night.startAt > now;
}

async function upcomingPublishedNights(
  db: DatabaseReader,
  series: Doc<"eventSeries">,
  now: number,
): Promise<Doc<"events">[]> {
  const today = eventDateForInstant(now, series.timezone);
  // A day early, so a night whose own timezone differs from the series' is still seen; startAt decides.
  const nights = await db
    .query("events")
    .withIndex("by_seriesId_occurrenceDate", (q) =>
      q.eq("seriesId", series._id).gte("occurrenceDate", fromDay(toDay(today) - 1)),
    )
    .collect();
  return nights.filter((night) => night.publicationState === "published" && isUpcomingNight(series, night, now));
}

/** Applies a series edit to every upcoming published night, minus that night's overrides. The caller enqueues each returned ID. */
export async function fanOutSeriesEdit(
  ctx: MutationCtx,
  series: Doc<"eventSeries">,
  changedFields: readonly SeriesOwnedEventField[],
): Promise<Id<"events">[]> {
  if (changedFields.length === 0) return [];
  const now = Date.now();
  const changed: Id<"events">[] = [];
  for (const night of await upcomingPublishedNights(ctx.db, series, now)) {
    if (night.moderationRemovedAt !== undefined) continue;
    const overrides = new Set(night.overrides ?? []);
    const fields = changedFields.filter((field) => !overrides.has(field));
    if (fields.length > 0 && (await applySeriesFields(ctx, series, night, fields, now))) changed.push(night._id);
  }
  return changed;
}

export function isSeriesOwnedEventField(field: string): field is SeriesOwnedEventField {
  return (SERIES_OWNED_EVENT_FIELDS as readonly string[]).includes(field);
}
