import { connectorSeriesEnabled } from "../_eventSeriesModel";
import type { ExternalSeries, SeriesSyncFields } from "../_eventSeriesSync";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { ActionCtx } from "../_generated/server";
import { GoogleApiError, getEvent, googleTarget, type GoogleCalendarEvent, withGoogleToken } from "../_googleCalendar";
import { parseGoogleRecurrence } from "../_recurrenceRules";
import type { EventIntakeFields } from "../../packages/api-contracts/src/event-intake";
import { fieldsFromGoogleEvent, isPrivateItem, outsideImportWindow } from "./googleCalendar.fields";

function masterSchedule(master: GoogleCalendarEvent, fields: EventIntakeFields) {
  if (!fields.title || !fields.eventDate || !fields.timezone || !fields.start || !master.recurrence) return null;
  const parsed = parseGoogleRecurrence(master.recurrence, {
    date: fields.eventDate,
    timezone: fields.timezone,
    startTime: fields.start.time,
    ...(fields.end ? { endTime: fields.end.time } : {}),
  });
  // A BYDAY that is not the master's own weekday would lose the master's night; phase one keeps it.
  if (!parsed || parsed.rule.weekday !== new Date(`${fields.eventDate}T00:00:00Z`).getUTCDay()) return null;
  return { title: fields.title, timezone: fields.timezone, parsed };
}

// A master's series fields, or null when it cannot be one: private, no title, all-day, a rule outside the fixed set, or a zone Intl refuses.
// A private master's instances fall back to phase one, which skips them; a cancelled instance carries no visibility of its own.
function seriesFieldsFromMaster(master: GoogleCalendarEvent, siteUrl: string): SeriesSyncFields | null {
  if (isPrivateItem(master)) return null;
  try {
    // A recurring master always carries start.timeZone, so the fallback zone never applies.
    const fields = fieldsFromGoogleEvent(master, "UTC", siteUrl);
    const schedule = masterSchedule(master, fields);
    if (!schedule) return null;
    const { title, timezone, parsed } = schedule;
    return {
      title,
      summary: fields.summary ?? null,
      venueLabel: fields.venueLabel ?? null,
      timezone,
      rule: parsed.rule,
      startsOn: parsed.startsOn,
      endsOn: parsed.endsOn ?? null,
      count: parsed.count ?? null,
    };
  } catch (error) {
    // Only bad source data reads as outside the set; anything else is a bug that must fail the job, not flag every night.
    if (error instanceof RangeError && /time zone/i.test(error.message)) return null;
    throw error;
  }
}

/** The master an instance names, read once per poll through `masters`. A missing or cancelled master is a deletion. */
export async function fetchExternalSeries(
  ctx: ActionCtx,
  connector: Doc<"eventConnectors">,
  externalSeriesId: string,
  masters = new Map<string, GoogleCalendarEvent | null>(),
): Promise<ExternalSeries> {
  const siteUrl = process.env.SITE_URL;
  if (!siteUrl) throw new Error("SITE_URL_MISSING");
  let master = masters.get(externalSeriesId);
  if (master === undefined) {
    const { credentialId, calendarId } = googleTarget(connector);
    master = await withGoogleToken(ctx, credentialId, async (token) => {
      try {
        return await getEvent(token, calendarId, externalSeriesId);
      } catch (error) {
        if (!(error instanceof GoogleApiError && (error.status === 404 || error.status === 410))) throw error;
        return null;
      }
    });
    masters.set(externalSeriesId, master);
  }
  // A missing master has no clock; 0 leaves the link's own, so a later restore still reads as newer.
  if (!master) return { externalSeriesId, externalUpdatedAt: 0, deleted: true, fields: null };
  const externalUpdatedAt = Date.parse(master.updated) || Date.now();
  if (master.status === "cancelled") return { externalSeriesId, externalUpdatedAt, deleted: true, fields: null };
  return { externalSeriesId, externalUpdatedAt, deleted: false, fields: seriesFieldsFromMaster(master, siteUrl) };
}

type ImportArgs = { connectorId: Id<"eventConnectors">; item: GoogleCalendarEvent; calendarTimeZone: string };

async function importSeriesItem(
  ctx: ActionCtx,
  connector: Doc<"eventConnectors">,
  args: ImportArgs,
  masters: Map<string, GoogleCalendarEvent | null>,
  masterId: string,
) {
  const { item } = args;
  const readLink = () =>
    ctx.runQuery(internal.eventSeriesSync.readSeriesLink, { connectorId: connector._id, externalSeriesId: masterId });
  let link = await readLink();
  // A held connector keeps phase one until a series is linked, then leaves that series' items alone, cancellations included.
  if (connector.mode === "hold") return !!link;
  // Every instance is read against its master, so the master is read once per poll, or once per item job.
  const external = await fetchExternalSeries(ctx, connector, masterId, masters);
  if (!link || (Date.parse(item.updated) || Date.now()) > (link.externalUpdatedAt ?? 0)) {
    const series = {
      connectorId: connector._id,
      externalSeriesId: masterId,
      externalUpdatedAt: external.externalUpdatedAt,
    };
    // A master that left the fixed set reads as a deletion of the linked series: staff decide.
    if (external.deleted || !external.fields) {
      if (link) {
        await ctx.runMutation(internal.eventSeriesSync.applyExternalSeries, { ...series, deleted: true });
        return true;
      }
    } else {
      await ctx.runMutation(internal.eventSeriesSync.applyExternalSeries, {
        ...series,
        deleted: false,
        fields: external.fields,
      });
      link = await readLink();
    }
  }
  // A flagged series link still takes its instances: applyGoogleOccurrence stores a cancellation and ignores the rest.
  if (link?.seriesId) {
    const master = external.deleted ? null : (masters.get(masterId) ?? null);
    await ctx.runMutation(internal.googleCalendarConnector.applyGoogleOccurrence, {
      connectorId: connector._id,
      seriesId: link.seriesId,
      item,
      master,
      calendarTimeZone: args.calendarTimeZone,
    });
    return true;
  }
  return false;
}

// An instance of a series linked here applies to its night; everything else is plan 08's import.
export async function importGoogleItem(
  ctx: ActionCtx,
  connector: Doc<"eventConnectors">,
  args: ImportArgs,
  masters: Map<string, GoogleCalendarEvent | null>,
): Promise<void> {
  const { item } = args;
  const masterId = item.recurringEventId;
  // The window check applyImport would make comes first, as the poll's does; a cancelled item is exempt so its flag lands.
  if (
    masterId &&
    connectorSeriesEnabled() &&
    (item.status === "cancelled" ||
      !outsideImportWindow(item, fieldsFromGoogleEvent(item, args.calendarTimeZone, ""), args.calendarTimeZone))
  ) {
    if (await importSeriesItem(ctx, connector, args, masters, masterId)) return;
  }
  await ctx.runMutation(internal.googleCalendarConnector.applyImport, args);
}
