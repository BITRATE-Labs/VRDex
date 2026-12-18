import { eventDateForInstant } from "../_eventSchedule";
import { connectorSeriesEnabled } from "../_eventSeriesModel";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { ActionCtx } from "../_generated/server";
import {
  GoogleApiError,
  deleteEvent,
  getEvent,
  googleTarget,
  listEvents,
  listInstances,
  patchEvent,
  withGoogleToken,
} from "../_googleCalendar";
import {
  addDays,
  clip,
  googleBodyFromEvent,
  isPrivateItem,
  itemDate,
  patchKeepingGoogle,
  patchTime,
} from "./googleCalendar.fields";
import type { ExportResult } from "./types";

export const isGone = (error: unknown) =>
  error instanceof GoogleApiError && (error.status === 404 || error.status === 410);

type NightLink = Doc<"eventSyncLinks">;

type GoogleConnector = Doc<"eventConnectors">;

type GoogleNight = Doc<"events">;

function knownInstanceId(own: NightLink | null, master: string) {
  // An ID named for the master is its instance whatever the link's tags say: a reconcile match carries none.
  return own && (own.externalSeriesId === master || own.externalId.startsWith(master + "_")) ? own.externalId : null;
}
async function resolveNightCopy(
  ctx: ActionCtx,
  connector: GoogleConnector,
  event: GoogleNight,
  own: NightLink | null,
  master: string,
): Promise<ExportResult | { instanceId: string | null; plain: boolean }> {
  const instanceId = knownInstanceId(own, master);
  if (own && !instanceId) {
    // A copy is retracted only when VRDex evidently made it; an organiser's own entry stays, and takes nothing.
    // ponytail: a hand-made copy plan 08's list match adopted looks VRDex-made and is deleted; an origin field on the link would tell them apart.
    if (own.lastImportedAt !== undefined || own.lastExportedHash === undefined || own.externalSeriesId !== undefined)
      return { externalId: own.externalId, unchanged: true };
    const { credentialId, calendarId } = googleTarget(connector);
    await withGoogleToken(ctx, credentialId, (token) => deleteEvent(token, calendarId, own.externalId));
  }
  // The master already says everything about a night with nothing of its own, unless VRDex wrote its instance (an exception, a cancel,
  // or a retraction): that one goes back to the night's values, which are the master's. An imported instance VRDex never wrote stays as it is.
  const plain = !(event.overrides ?? []).length && event.eventStatus !== "cancelled";
  const written = instanceId !== null && (own!.lastExportedHash !== undefined || own!.state === "vrdex_retracted");
  if (plain && !written)
    return instanceId ? { externalId: instanceId, unchanged: true } : { externalId: "none:" + event._id };
  return { instanceId, plain };
}

async function existingInstance(token: string, calendarId: string, instanceId: string | null) {
  if (!instanceId) return undefined;
  try {
    return await getEvent(token, calendarId, instanceId);
  } catch (error) {
    // A series time edit renames every instance; find this night's again.
    if (!isGone(error)) throw error;
    return undefined;
  }
}

type NightExport = {
  ctx: ActionCtx;
  connectorId: Id<"eventConnectors">;
  event: GoogleNight;
  seriesId: Id<"eventSeries">;
  master: string;
  own: NightLink | null;
  instanceId: string | null;
  plain: boolean;
  exportedHash: string;
};

async function writeNight({
  ctx,
  connectorId,
  event,
  seriesId,
  master,
  own,
  instanceId,
  plain,
  exportedHash,
}: NightExport): Promise<ExportResult> {
  const [{ eventUrl, siteUrl, credentialId, calendarId }, { series }] = await Promise.all([
    ctx.runQuery(internal.googleCalendarConnector.exportContext, { connectorId, eventId: event._id }),
    ctx.runQuery(internal.eventSeriesSync.seriesExportContext, { connectorId, seriesId }),
  ]);
  const body = googleBodyFromEvent(event, eventUrl);
  const patch = { ...body, start: patchTime(body.start), end: patchTime(body.end) };
  let kept = false;
  const savedId = await withGoogleToken(ctx, credentialId, async (token) => {
    let item = await existingInstance(token, calendarId, instanceId);
    if (!item) {
      const date = event.occurrenceDate ?? event.eventDate!;
      const instances = await listInstances(token, calendarId, master, {
        timeMin: `${addDays(date, -1)}T00:00:00Z`,
        timeMax: `${addDays(date, 2)}T00:00:00Z`,
      });
      item = instances.find(
        (instance) => itemDate({ ...instance, start: instance.originalStartTime }, series.timezone) === date,
      );
      // Another event's link holds it (a phase-one copy left for staff): external IDs stay unique.
      if (
        item &&
        (
          await ctx.runQuery(internal.googleCalendarConnector.linkedExternalIds, {
            connectorId,
            externalIds: [item.id],
          })
        ).length
      )
        item = undefined;
    }
    if (!item) return null;
    // Unchanged since VRDex last wrote it, and not cancelled on Google: a cancel is not in the hash, so the instance itself says.
    if (
      plain &&
      item.id === instanceId &&
      own!.state !== "vrdex_retracted" &&
      own!.lastExportedHash === exportedHash &&
      item.status !== "cancelled"
    ) {
      kept = true;
      return item.id;
    }
    // Patching an instance is how Google records one night's exception; a cancelled status cancels that night alone, and a confirmed one restores it.
    await patchEvent(token, calendarId, item.id, patchKeepingGoogle(patch, item, event, eventUrl, siteUrl));
    return item.id;
  });
  if (!savedId) {
    // Deleted on Google, or held by another event: nothing to write this night to.
    console.warn("GOOGLE_INSTANCE_MISSING", connectorId, event._id);
    return { externalId: "none:" + event._id };
  }
  if (kept) return { externalId: savedId, unchanged: true };
  await ctx.runMutation(internal.eventSeriesSync.tagNightLink, {
    connectorId,
    eventId: event._id,
    externalId: savedId,
    seriesId,
    externalSeriesId: master,
  });
  return { externalId: savedId };
}

/**
 * A night of a series, with the series gate on: the master carries every night, so a night writes only its own exception.
 * Returns the export's result, or, for a night that is not a series', the link plan 08 exports with.
 */
export async function exportSeriesNight(
  ctx: ActionCtx,
  connector: Doc<"eventConnectors">,
  event: Doc<"events">,
  link: Doc<"eventSyncLinks"> | null,
  exportedHash: string,
): Promise<ExportResult | { link: Doc<"eventSyncLinks"> | null }> {
  const connectorId = connector._id;
  // Detached by the series' end: UNTIL removed the instance the link named, so the night exports as a one-off.
  if (!event.seriesId) {
    if (link?.seriesId === undefined) return { link };
    await ctx.runMutation(internal.eventSeriesSync.tagNightLink, {
      connectorId,
      eventId: event._id,
      externalId: link.externalId,
    });
    return { link: null };
  }
  const none = { externalId: "none:" + event._id };
  const seriesLink = await ctx.runQuery(internal.eventSeriesSync.readSeriesLink, {
    connectorId,
    seriesId: event.seriesId,
  });
  const own = link && !link.externalId.startsWith("none:") ? link : null;
  // The night's own link, left as it is: the runner writes nothing to it, so R2's test below still reads it as it was.
  const keep = own && { externalId: own.externalId, unchanged: true as const };
  // No master yet (a night job can run before its series job): the series export queues this night again.
  // The night's own copy keeps its ID, so that follow-up still sees it and retracts or leaves it.
  if (!seriesLink || seriesLink.externalId.startsWith("none:")) {
    await ctx.runMutation(internal.eventSeriesSync.requestSeriesExport, { seriesId: event.seriesId });
    return keep || none;
  }
  // The organiser deleted the master: its nights have nothing to write to.
  if (seriesLink.state === "external_deleted") return keep || none;
  const master = seriesLink.externalId;
  const copy = await resolveNightCopy(ctx, connector, event, own, master);
  if ("externalId" in copy) return copy;
  return writeNight({ ctx, connectorId, event, seriesId: event.seriesId, master, own, exportedHash, ...copy });
}

export async function findSingleEvent(
  ctx: ActionCtx,
  connector: GoogleConnector,
  event: GoogleNight,
  token: string,
  calendarId: string,
) {
  // Link a copy the organiser already made by hand instead of adding a second one.
  const eventDate = event.eventDate ?? eventDateForInstant(event.startAt!, event.timezone);
  // ponytail: first page only (250 items over three days); page through if a calendar ever fills it.
  const page = await listEvents(token, calendarId, {
    timeMin: `${addDays(eventDate, -1)}T00:00:00Z`,
    timeMax: `${addDays(eventDate, 2)}T00:00:00Z`,
  });
  const title = clip(event.title, 120)?.toLowerCase();
  const timezone = event.timezone ?? "UTC";
  const candidates = page.items.filter(
    (item) =>
      !isPrivateItem(item) &&
      itemDate(item, timezone) === eventDate &&
      clip(item.summary, 120)?.toLowerCase() === title,
  );
  const linked = candidates.length
    ? await ctx.runQuery(internal.googleCalendarConnector.linkedExternalIds, {
        connectorId: connector._id,
        externalIds: candidates.map((item) => item.id),
      })
    : [];
  // An instance of a series linked here is that series' night, never a hand-made copy: a detached night must not adopt the one it replaces.
  const seriesMasters = new Set<string>();
  if (connectorSeriesEnabled()) {
    for (const masterId of new Set(
      candidates.flatMap((item) => (item.recurringEventId ? [item.recurringEventId] : [])),
    )) {
      if (
        await ctx.runQuery(internal.eventSeriesSync.readSeriesLink, {
          connectorId: connector._id,
          externalSeriesId: masterId,
        })
      )
        seriesMasters.add(masterId);
    }
  }
  return candidates.find(
    (item) => !linked.includes(item.id) && !(item.recurringEventId && seriesMasters.has(item.recurringEventId)),
  );
}
