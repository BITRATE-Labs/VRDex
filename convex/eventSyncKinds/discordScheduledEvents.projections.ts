import {
  scheduledEventOccurrences,
  scheduledEventToFields,
  type DiscordScheduledEvent,
  type ScheduledEventSource,
} from "../_discordScheduledEventMap";
import { eventDateForInstant, readEventSchedule } from "../_eventSchedule";
import { occurrenceTimes } from "../_eventSeries";
import type { SeriesRule } from "../_eventSeriesModel";
import type { ExternalSeries } from "../_eventSeriesSync";
import { linkForEvent, eventIsSyncable } from "../_eventSync";
import type { Doc, Id } from "../_generated/dataModel";
import { internalQuery, type DatabaseReader, type DatabaseWriter } from "../_generated/server";
import { formatDiscordRecurrence, parseDiscordRecurrence } from "../_recurrenceRules";
import { seriesExportContextFor } from "../eventSeriesSync";
import { publicEventProjection } from "./discordBoard";
import { v } from "convex/values";

export type Connector = Doc<"eventConnectors">;

const MATCH_WINDOW_MS = 36 * 3_600_000;

/** The event as the export reads it, or null when it is not public. */
export async function loadScheduledEventSource(
  db: DatabaseReader,
  event: Doc<"events">,
): Promise<ScheduledEventSource | null> {
  const projection = await publicEventProjection(db, event);
  if (!projection) return null;
  const { title, summary, venueLabel, worlds, startAt, endAt, timezone, status, url, artworkImageUrl, scheduleKind } =
    projection;
  return {
    title,
    summary,
    venueLabel,
    worldNames: worlds.map((world) => world.displayName),
    startAt: scheduleKind === "date_only" ? undefined : startAt,
    endAt,
    timezone,
    status,
    url,
    artworkImageUrl,
  };
}

export const getExportState = internalQuery({
  args: { eventId: v.id("events") },
  handler: async (ctx, { eventId }): Promise<ScheduledEventSource | null> => {
    const event = await ctx.db.get(eventId);
    return event && (await loadScheduledEventSource(ctx.db, event));
  },
});

export const linkByExternalId = (db: DatabaseReader, connectorId: Id<"eventConnectors">, externalId: string) =>
  db
    .query("eventSyncLinks")
    .withIndex("by_connectorId_externalId", (q) => q.eq("connectorId", connectorId).eq("externalId", externalId))
    .unique();

export const seriesLinkByExternalId = async (
  db: DatabaseReader,
  connectorId: Id<"eventConnectors">,
  externalId: string,
) => {
  const link = await linkByExternalId(db, connectorId, externalId);
  return link?.seriesId !== undefined && link.eventId === undefined ? link : null;
};

// What the rows say after the guild list: a reconcile can link this event after the claim, and completeJob writes the export's answer over that row.
// ponytail: a link written between this read and completeJob is still overwritten; completeJob comparing the row with its claim would close that.
export const getExportLinks = internalQuery({
  args: { connectorId: v.id("eventConnectors"), eventId: v.id("events"), externalIds: v.array(v.string()) },
  handler: async (
    ctx,
    { connectorId, eventId, externalIds },
  ): Promise<{ current: Doc<"eventSyncLinks"> | null; taken: string[] }> => {
    const current = await linkForEvent(ctx.db, connectorId, eventId);
    const taken: string[] = [];
    for (const externalId of externalIds) {
      const row = await linkByExternalId(ctx.db, connectorId, externalId);
      // completeJob adopts a held draft's row only for an event with no row of its own; otherwise two rows share the ID and linkByExternalId throws on it from then on.
      if (row && (row.eventId ? row.eventId !== eventId : current)) taken.push(externalId);
    }
    return { current, taken };
  },
});

// A syncable community event on the item's local night, in the event's own zone, with the same title.
// Any link but a `none:` one means the event is taken: by another Discord event, a night of a series, or a copy staff were flagged about.
export async function findTitleDateMatch(
  db: DatabaseReader,
  connector: Connector,
  title: string,
  startAt: number,
): Promise<Doc<"events"> | null> {
  const name = title.trim().toLowerCase();
  const events = await db
    .query("events")
    .withIndex("by_communityProfileId_sortAt", (q) =>
      q
        .eq("communityProfileId", connector.communityProfileId)
        .gte("sortAt", startAt - MATCH_WINDOW_MS)
        .lte("sortAt", startAt + MATCH_WINDOW_MS),
    )
    .take(150);
  for (const event of events) {
    if (!event.slug || !eventIsSyncable(event) || event.title.trim().toLowerCase() !== name) continue;
    if (readEventSchedule(event).eventDate !== eventDateForInstant(startAt, event.timezone ?? "UTC")) continue;
    const link = await linkForEvent(db, connector._id, event._id);
    if (!link || link.externalId.startsWith("none:")) return event;
  }
  return null;
}

// One event, one link per connector: a `none:` row takes the ID and drops its export fields, since nothing was sent to this item.
// The series ID goes on here, not after the import: a matched night that imports nothing must still read as a night to exports.
export async function linkTitleDateMatch(
  db: DatabaseWriter,
  connector: Connector,
  title: string,
  occurrence: { externalId: string; externalSeriesId?: string; startAt: number },
): Promise<Doc<"eventSyncLinks"> | null> {
  const match = await findTitleDateMatch(db, connector, title, occurrence.startAt);
  if (!match) return null;
  const { externalId, externalSeriesId } = occurrence;
  const now = Date.now();
  const placeholder = await linkForEvent(db, connector._id, match._id);
  if (!placeholder)
    return await db.get(
      await db.insert("eventSyncLinks", {
        connectorId: connector._id,
        eventId: match._id,
        externalId,
        externalSeriesId,
        state: "linked",
        createdAt: now,
        updatedAt: now,
      }),
    );
  await db.patch(placeholder._id, {
    externalId,
    externalSeriesId,
    state: "linked",
    flagReviewedAt: undefined,
    lastExportedAt: undefined,
    lastExportedHash: undefined,
    updatedAt: now,
  });
  return await db.get(placeholder._id);
}

export const iso = (at: number) => new Date(at).toISOString();

/**
 * The series as its scheduled event carries it: the first night ahead lends its worlds and artwork, the series its own fields, times,
 * and URL. With no night ahead there is nothing to export, but an import still reads Discord's copy against it, in the series' zone.
 */
export async function loadSeriesExportState(
  db: DatabaseReader,
  connectorId: Id<"eventConnectors">,
  seriesId: Id<"eventSeries">,
) {
  const context = await seriesExportContextFor(db, connectorId, seriesId);
  const { series, firstNight, seriesUrl } = context;
  const night = firstNight && (await loadScheduledEventSource(db, firstNight));
  const times = occurrenceTimes(series, firstNight?.occurrenceDate ?? series.startsOn) ?? firstNight;
  const source: ScheduledEventSource = {
    title: series.title,
    summary: series.summary,
    venueLabel: series.venueLabel,
    worldNames: night?.worldNames ?? [],
    startAt: times?.startAt,
    endAt: times?.endAt,
    timezone: series.timezone,
    status: "scheduled",
    url: seriesUrl,
    artworkImageUrl: night?.artworkImageUrl,
  };
  return { ...context, source };
}

export const getSeriesExportState = internalQuery({
  args: { connectorId: v.id("eventConnectors"), seriesId: v.id("eventSeries") },
  handler: (ctx, { connectorId, seriesId }) => loadSeriesExportState(ctx.db, connectorId, seriesId),
});

// Discord cannot repeat on a last weekday: such a series goes out night by night, as plan 07 sends one-offs.
export const carriedOnDiscord = (rule: SeriesRule) => formatDiscordRecurrence(rule, "") !== null;

/**
 * A recurring scheduled event as one series, or null without a rule. `linked` is the series' own source when one is linked here, so
 * the export's echo reads back as the series (its URL line, venue fallback, and fallback end included); unlinked items read in UTC,
 * as phase one did. Discord sets `end` and `count` itself, and phase one honours them, so a rule with either is outside the set.
 */
export function seriesFromScheduledEvent(
  event: DiscordScheduledEvent,
  linked: ScheduledEventSource | null,
): ExternalSeries | null {
  const rule = event.recurrence_rule;
  if (!rule) return null;
  // Discord sends no update time; an import replaces this with the packet's receipt time.
  const external = {
    externalSeriesId: event.id,
    externalUpdatedAt: Date.now(),
    deleted: event.status === 4,
    fields: null,
  };
  if (rule.end || rule.count !== null) return external;
  const fields = scheduledEventToFields(event, linked);
  const timezone = fields.timezone ?? "UTC";
  if (!fields.title || !fields.start) return external;
  const parsed = parseDiscordRecurrence(rule, {
    date: eventDateForInstant(Date.parse(rule.start), timezone),
    timezone,
    startTime: fields.start.time,
    ...(fields.end ? { endTime: fields.end.time } : {}),
  });
  if (!parsed) return external;
  // endsOn and count stay undefined: Discord does not carry VRDex's, so the series keeps its own.
  return {
    ...external,
    fields: {
      title: fields.title,
      summary: fields.summary ?? null,
      venueLabel: fields.venueLabel ?? null,
      timezone,
      rule: parsed.rule,
      startsOn: parsed.startsOn,
    },
  };
}

export type SyncLink = Doc<"eventSyncLinks">;

export type Occurrence = ReturnType<typeof scheduledEventOccurrences>[number];
