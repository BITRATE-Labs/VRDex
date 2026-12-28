import type {
  EventIntakeDecision,
  EventIntakeFields,
  EventIntakeLocalTime,
} from "../packages/api-contracts/src/event-intake";
import {
  applyEventCandidate,
  candidateFromConnectorFields,
  type ApplyEventCandidateOutcome,
} from "./_eventCandidateApply";
import { eventDateForInstant, eventLocalTimeLenient } from "./_eventSchedule";
import { connectorSeriesEnabled } from "./_eventSeriesModel";
import { nightLinkFor, seriesLinkFor } from "./_eventSeriesSync";
import { enqueueSyncJob, eventIsPublic } from "./_eventSync";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, type DatabaseReader, type MutationCtx } from "./_generated/server";
import type { GoogleCalendarEvent, GoogleEventDateTime } from "./_googleCalendar";
import { fieldsFromGoogleEvent, isPrivateItem, outsideImportWindow } from "./eventSyncKinds/googleCalendar";
import { v } from "convex/values";

const siteUrl = () => {
  const url = process.env.SITE_URL;
  if (!url) throw new Error("SITE_URL_MISSING");
  return url;
};

const linkByExternalId = (db: DatabaseReader, connectorId: Doc<"eventConnectors">["_id"], externalId: string) =>
  db
    .query("eventSyncLinks")
    .withIndex("by_connectorId_externalId", (q) => q.eq("connectorId", connectorId).eq("externalId", externalId))
    .unique();

// Same community, local date, and trimmed title ignoring case; an event already linked on this connector belongs to another item.
async function matchEvent(db: DatabaseReader, connector: Doc<"eventConnectors">, fields: EventIntakeFields) {
  const title = fields.title?.toLowerCase();
  const eventDate = fields.eventDate;
  if (!title || !eventDate) return null;
  const events = await db
    .query("events")
    .withIndex("by_communityProfileId_eventDate", (q) =>
      q.eq("communityProfileId", connector.communityProfileId).eq("eventDate", eventDate),
    )
    .take(50);
  for (const event of events) {
    if (!event.slug || !eventIsPublic(event) || event.title.trim().slice(0, 120).trim().toLowerCase() !== title)
      continue;
    const links = await db
      .query("eventSyncLinks")
      .withIndex("by_eventId", (q) => q.eq("eventId", event._id))
      .take(100);
    if (!links.some((link) => link.connectorId === connector._id)) return event;
  }
  return null;
}

type Connector = Doc<"eventConnectors">;

type Link = Doc<"eventSyncLinks">;

type Night = Doc<"events">;

type Series = Doc<"eventSeries">;

async function cancelledItem(ctx: MutationCtx, link: Link | null, now: number, updatedMs: number) {
  const { db } = ctx;
  if (!link) return "skipped" as const;
  const seen = { lastImportedAt: now, externalUpdatedAt: updatedMs, updatedAt: now };
  // VRDex's own cancellation or retraction coming back. A held draft's link has no event: staff see the flag and the draft stays theirs.
  if ((link.eventId && (await db.get(link.eventId))?.eventStatus === "cancelled") || link.state === "vrdex_retracted") {
    await db.patch(link._id, seen);
    return "cancel_echo" as const;
  }
  await db.patch(link._id, { ...seen, state: "external_deleted" });
  return "flagged" as const;
}

async function importTarget(
  ctx: MutationCtx,
  connector: Connector,
  fields: EventIntakeFields,
  item: GoogleCalendarEvent,
  link: Link | null,
  now: number,
) {
  const { db } = ctx;
  let decision: EventIntakeDecision = { kind: "new" };
  const linked = link?.eventId ? await db.get(link.eventId) : null;
  if (linked?.slug) decision = { kind: "update", slug: linked.slug };
  else if (!link) {
    const match = await matchEvent(db, connector, fields);
    if (match) {
      link = (await db.get(
        await db.insert("eventSyncLinks", {
          connectorId: connector._id,
          eventId: match._id,
          externalId: item.id,
          state: "linked",
          createdAt: now,
          updatedAt: now,
        }),
      ))!;
      decision = { kind: "update", slug: match.slug! };
    }
  }
  return { decision, link };
}

function importingConnector(connector: Connector | null): connector is Connector {
  return connector?.state === "active" && connector.direction !== "export" && connector.direction !== "off";
}
export const applyImport = internalMutation({
  args: { connectorId: v.id("eventConnectors"), item: v.any(), calendarTimeZone: v.string() },
  handler: async (
    ctx,
    args,
  ): Promise<"skipped" | "unchanged" | "cancel_echo" | "flagged" | ApplyEventCandidateOutcome> => {
    const { db } = ctx;
    const item = args.item as GoogleCalendarEvent;
    const now = Date.now();
    const connector = await db.get(args.connectorId);
    if (!importingConnector(connector)) return "skipped";
    let link = await linkByExternalId(db, connector._id, item.id);
    // Incremental sync may send a cancelled item with only its id and status.
    const updatedMs = Date.parse(item.updated) || now;
    if (link?.externalUpdatedAt !== undefined && link.externalUpdatedAt >= updatedMs) return "unchanged";

    // Google's cancelled never cancels a VRDex event; staff see the flag instead.
    if (item.status === "cancelled") return cancelledItem(ctx, link, now, updatedMs);

    // The organiser restored it, so exports may touch it again.
    if (link?.state === "external_deleted") {
      await db.patch(link._id, { state: "linked", flagReviewedAt: undefined, updatedAt: now });
      link = { ...link, state: "linked" };
    }

    const fields = fieldsFromGoogleEvent(item, args.calendarTimeZone, siteUrl());
    if (outsideImportWindow(item, fields, args.calendarTimeZone)) return "skipped";
    const community = await db.get(connector.communityProfileId);
    if (!community?.slug) throw new Error("CONNECTOR_COMMUNITY");

    const target = await importTarget(ctx, connector, fields, item, link, now);

    // ponytail: a candidate time is "HH:MM" and cannot carry occurrence, so the echo of an event in the fall-back hour (one local
    // hour a year) misses the echo hash and files a held draft instead of skipped_echo; carry occurrence in the candidate contract if that hour matters.
    const { outcome } = await applyEventCandidate(ctx, {
      connector,
      candidate: candidateFromConnectorFields(
        "google_calendar",
        { ...fields, communitySlug: community.slug },
        target.decision,
      ),
      actorUserId: connector.authorityUserId,
      link: target.link ?? undefined,
      externalId: item.id,
      externalUpdatedAt: updatedMs,
      idempotencyKey: `google_calendar:${connector._id}:${item.id}:${updatedMs}`,
    });
    // applyEventCandidate records the import times itself.
    if (item.recurringEventId) {
      const after = await linkByExternalId(db, connector._id, item.id);
      if (after) await db.patch(after._id, { externalSeriesId: item.recurringEventId });
    }
    return outcome;
  },
});

// What an instance changes from its master: the carried fields of a Google exception, empty for a plain instance. Read against the
// master, not the series, so a master value that lost to VRDex at series level never lands night by night as an override.
function exceptionFields(
  item: GoogleCalendarEvent,
  master: GoogleCalendarEvent,
  date: string,
  calendarTimeZone: string,
  site: string,
): Partial<EventIntakeFields> {
  const instance = fieldsFromGoogleEvent(item, calendarTimeZone, site);
  const from = fieldsFromGoogleEvent(master, calendarTimeZone, site);
  const changes: Partial<EventIntakeFields> = {};
  for (const key of ["title", "summary", "venueLabel"] as const)
    if (instance[key] !== from[key]) changes[key] = instance[key];
  // The instance's clock on its own night's date, against the master's on the master's date.
  const zone = from.timezone ?? calendarTimeZone;
  const local = (time: GoogleEventDateTime | undefined, start?: GoogleEventDateTime) => {
    const at = Date.parse(time?.dateTime ?? "");
    return Number.isNaN(at) || (start && at === Date.parse(start.dateTime ?? ""))
      ? null
      : eventLocalTimeLenient(at, date, zone);
  };
  const same = (a: EventIntakeLocalTime | null | undefined, b: EventIntakeLocalTime | null | undefined) =>
    a?.time === b?.time && (a?.dayOffset ?? 0) === (b?.dayOffset ?? 0);
  if (!same(local(item.start), from.start) || !same(local(item.end, item.start), from.end)) {
    const { eventDate, timeTba, timezone, start, end } = instance;
    Object.assign(changes, { eventDate, timeTba, timezone, start, end });
  }
  return changes;
}

function originalDate(item: GoogleCalendarEvent, timeZone: string) {
  const original = item.originalStartTime;
  return (
    original?.date ??
    (original?.dateTime ? eventDateForInstant(Date.parse(original.dateTime), original.timeZone ?? timeZone) : null)
  );
}

async function occurrenceLink(
  ctx: MutationCtx,
  connector: Connector,
  series: Series,
  item: GoogleCalendarEvent,
  night: Night,
  now: number,
) {
  const { db } = ctx;
  // One link per night on this connector: the instance's own row, else the night's (a `none:` export or a flag placeholder) takes the ID.
  const byId = await linkByExternalId(db, connector._id, item.id);
  const own = await nightLinkFor(db, connector._id, night._id);
  const tags = { eventId: night._id, seriesId: series._id, externalSeriesId: item.recurringEventId, updatedAt: now };
  let link: Doc<"eventSyncLinks">;
  if (byId) {
    await db.patch(byId._id, tags);
    // The night's other row named nothing on Google that this instance does not.
    if (own && own._id !== byId._id) await db.delete(own._id);
    link = (await db.get(byId._id))!;
  } else if (own) {
    // Nothing was sent to this item, so a `none:` row's export fields go, as linkTitleDateMatch does.
    const exported = own.externalId.startsWith("none:")
      ? { lastExportedAt: undefined, lastExportedHash: undefined }
      : {};
    await db.patch(own._id, { ...tags, externalId: item.id, state: "linked", flagReviewedAt: undefined, ...exported });
    link = (await db.get(own._id))!;
  } else {
    link = (await db.get(
      await db.insert("eventSyncLinks", {
        connectorId: connector._id,
        externalId: item.id,
        state: "linked",
        createdAt: now,
        ...tags,
      }),
    ))!;
  }
  return link;
}

type OccurrenceImport = {
  ctx: MutationCtx;
  connector: Connector;
  series: Series;
  night: Night;
  item: GoogleCalendarEvent;
  link: Link;
  now: number;
  updatedMs: number;
};

async function importException(
  { ctx, connector, series, night, item, link, now, updatedMs }: OccurrenceImport,
  date: string,
  calendarTimeZone: string,
  master: GoogleCalendarEvent | null,
) {
  const { db } = ctx;
  const seen = { lastImportedAt: now, externalUpdatedAt: updatedMs, updatedAt: now };
  // A gone master leaves nothing to read the instance against; the series flag already shows staff.
  if (!master) return "skipped" as const;
  // Only what the exception changes applies: a plain instance is linked with nothing applied, so a VRDex override stays.
  const changes = exceptionFields(item, master, date, calendarTimeZone, siteUrl());
  if (!Object.keys(changes).length) {
    await db.patch(link._id, seen);
    return "unchanged" as const;
  }
  const community = await db.get(connector.communityProfileId);
  if (!community?.slug) throw new Error("CONNECTOR_COMMUNITY");
  // The stale guard protects a staff night edit. Fan-out stamps a night with the series write's own time, so a night equal to its
  // series holds a fanned edit that an exception arriving with it must still beat; a night the cron made has no overrides to protect.
  // ponytail: a staff edit followed by a series write that fans another field to the night loses this guard; a per-night edit clock fixes it.
  const nightEdited = (night.overrides ?? []).length > 0 && night.updatedAt !== series.updatedAt;
  const { outcome } = await applyEventCandidate(ctx, {
    connector,
    candidate: candidateFromConnectorFields(
      "google_calendar",
      { ...changes, communitySlug: community.slug },
      { kind: "update", slug: night.slug! },
    ),
    actorUserId: connector.authorityUserId,
    link,
    externalId: item.id,
    ...(nightEdited ? { externalUpdatedAt: updatedMs } : {}),
    idempotencyKey: `google_calendar:${connector._id}:${item.id}:${updatedMs}`,
  });
  // The staff patch records the night's overrides itself.
  await db.patch(link._id, seen);
  return outcome;
}

async function occurrenceTarget(
  ctx: MutationCtx,
  connectorId: Id<"eventConnectors">,
  seriesId: Id<"eventSeries">,
  item: GoogleCalendarEvent,
  calendarTimeZone: string,
) {
  const { db } = ctx;
  const connector = await db.get(connectorId);
  const series = await db.get(seriesId);
  // Hold leaves a linked series' items alone.
  if (
    connector?.state !== "active" ||
    connector.mode === "hold" ||
    connector.direction === "export" ||
    connector.direction === "off" ||
    !series ||
    !item.recurringEventId
  )
    return null;
  const date = originalDate(item, calendarTimeZone);
  if (!date) return null;
  const night = await db
    .query("events")
    .withIndex("by_seriesId_occurrenceDate", (q) => q.eq("seriesId", series._id).eq("occurrenceDate", date))
    .unique();
  if (!night) return null;
  const cancelled = item.status === "cancelled";
  // A retired or removed night takes no edit, and a series flagged as deleted only stores its instances' cancellations.
  if (
    !cancelled &&
    (!eventIsPublic(night) || (await seriesLinkFor(db, connector._id, series._id))?.state === "external_deleted")
  )
    return null;
  return { connector, series, night, date, cancelled };
}

/** One instance of a series linked on this connector, applied to its night as that night's own edit. */
export const applyGoogleOccurrence = internalMutation({
  args: {
    connectorId: v.id("eventConnectors"),
    seriesId: v.id("eventSeries"),
    item: v.any(),
    master: v.any(),
    calendarTimeZone: v.string(),
  },
  handler: async (
    ctx,
    args,
  ): Promise<"skipped" | "unchanged" | "flagged" | "cancel_echo" | ApplyEventCandidateOutcome> => {
    const { db } = ctx;
    const item = args.item as GoogleCalendarEvent;
    const now = Date.now();
    const target = await occurrenceTarget(ctx, args.connectorId, args.seriesId, item, args.calendarTimeZone);
    if (!target) return "skipped";
    const { connector, series, night, date, cancelled } = target;
    let link = await occurrenceLink(ctx, connector, series, item, night, now);

    // Incremental sync may send a cancelled item with only its id and status.
    const updatedMs = Date.parse(item.updated) || now;
    if (link.externalUpdatedAt !== undefined && link.externalUpdatedAt >= updatedMs) return "unchanged";
    const seen = { lastImportedAt: now, externalUpdatedAt: updatedMs, updatedAt: now };
    // Google's cancelled never cancels a VRDex night; staff see the flag instead.
    if (cancelled) {
      if (night.eventStatus === "cancelled" || link.state === "vrdex_retracted" || !eventIsPublic(night)) {
        await db.patch(link._id, seen);
        return "cancel_echo";
      }
      await db.patch(link._id, { ...seen, state: "external_deleted" });
      return "flagged";
    }
    // The organiser restored it, so exports may touch it again.
    if (link.state === "external_deleted") {
      await db.patch(link._id, { state: "linked", flagReviewedAt: undefined });
      link = { ...link, state: "linked", flagReviewedAt: undefined };
    }
    return importException(
      { ctx, connector, series, night, item, link, now, updatedMs },
      date,
      args.calendarTimeZone,
      args.master as GoogleCalendarEvent | null,
    );
  },
});

function itemFields(item: GoogleCalendarEvent, timeZone: string, site: string) {
  try {
    return fieldsFromGoogleEvent(item, timeZone, site);
  } catch {
    // It can never import, so a job from every daily sweep would only burn attempts. The poll that lists it queues it once;
    // there it retries on its own job, and its final failure shows in lastError until the next successful job.
    return null;
  }
}

async function findStandaloneMatch(
  db: DatabaseReader,
  connector: Connector,
  item: GoogleCalendarEvent,
  fields: EventIntakeFields,
  seriesSync: boolean,
) {
  const masterLink =
    seriesSync && item.recurringEventId ? await linkByExternalId(db, connector._id, item.recurringEventId) : null;
  // An instance of a series linked here belongs to its night, never a hand-made copy: the import below links it as the window rolls forward.
  const seriesLinked = masterLink?.seriesId !== undefined && masterLink.eventId === undefined;
  return seriesLinked ? null : await matchEvent(db, connector, fields);
}

// Links matches without applying them and queues the rest for import. The runner already queued exports for unlinked events.
export const reconcileItems = internalMutation({
  args: { connectorId: v.id("eventConnectors"), items: v.any(), calendarTimeZone: v.string() },
  handler: async (ctx, args) => {
    const { db } = ctx;
    const now = Date.now();
    const connector = await db.get(args.connectorId);
    if (connector?.state !== "active") return;
    const importing = connector.direction === "import" || connector.direction === "bidirectional";
    // Outside the loop's catch: a missing SITE_URL fails the job, it does not make every item unreadable.
    const site = siteUrl();
    const seriesSync = connectorSeriesEnabled();
    for (const item of args.items as GoogleCalendarEvent[]) {
      // A private item stays out of matching too: a link would let a bidirectional export patch it.
      if (item.status === "cancelled" || isPrivateItem(item) || (await linkByExternalId(db, connector._id, item.id)))
        continue;
      const fields = itemFields(item, args.calendarTimeZone, site);
      if (!fields) continue;
      const match = await findStandaloneMatch(db, connector, item, fields, seriesSync);
      // Tagged with its master, so an export never reads a matched instance as a standalone copy.
      const tag = seriesSync && item.recurringEventId ? { externalSeriesId: item.recurringEventId } : {};
      if (match)
        await db.insert("eventSyncLinks", {
          connectorId: connector._id,
          eventId: match._id,
          externalId: item.id,
          state: "linked",
          ...tag,
          createdAt: now,
          updatedAt: now,
        });
      else if (importing && !outsideImportWindow(item, fields, args.calendarTimeZone)) {
        await enqueueSyncJob(db, ctx.scheduler, {
          connectorId: connector._id,
          kind: "import_item",
          payload: { item, calendarTimeZone: args.calendarTimeZone },
        });
      }
    }
  },
});
