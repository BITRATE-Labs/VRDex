import { eventDateForInstant } from "../_eventSchedule";
import { seriesEnded } from "../_eventSeries.calendar";
import { connectorSeriesEnabled } from "../_eventSeriesModel";
import { seriesHash, seriesSyncFields } from "../_eventSeriesSync";
import { internal } from "../_generated/api";
import {
  GoogleApiError,
  deleteEvent,
  ensureWatch,
  getEvent,
  googleTarget,
  insertEvent,
  listEvents,
  patchEvent,
  requireGoogleCalendarEnabled,
  type GoogleCalendarEvent,
  withGoogleToken,
} from "../_googleCalendar";
import { exportSeriesNight, findSingleEvent, isGone } from "./googleCalendar.exports";
import {
  addDays,
  fieldsFromGoogleEvent,
  googleBodyFromEvent,
  googleSeriesBody,
  outsideImportWindow,
  patchKeepingGoogle,
  patchTime,
} from "./googleCalendar.fields";
import { importGoogleItem } from "./googleCalendar.imports";
import type { SyncKindHandler } from "./types";

export {
  googleBodyFromEvent,
  googleSeriesBody,
  fieldsFromGoogleEvent,
  isPrivateItem,
  outsideImportWindow,
} from "./googleCalendar.fields";
export { fetchExternalSeries } from "./googleCalendar.imports";

const MAX_PAGES = 200;

// Every page of one list; the last page carries the sync token.
async function listAll(
  token: string,
  calendarId: string,
  params: { syncToken?: string; timeMin?: string; timeMax?: string; showDeleted?: boolean },
) {
  const items: GoogleCalendarEvent[] = [];
  let pageToken: string | undefined;
  let page: Awaited<ReturnType<typeof listEvents>>;
  let pages = 0;
  do {
    // 50,000 items; fail with a code well before the action time limit does it without one.
    if (++pages > MAX_PAGES) throw new Error("GOOGLE_PAGE_LIMIT");
    page = await listEvents(token, calendarId, { ...params, pageToken });
    items.push(...page.items);
    pageToken = page.nextPageToken;
  } while (pageToken);
  return { items, nextSyncToken: page.nextSyncToken, timeZone: page.timeZone };
}

export const googleCalendarHandler: SyncKindHandler = {
  async importItem(ctx, connector, payload) {
    requireGoogleCalendarEnabled();
    const { item, calendarTimeZone } = payload as { item: GoogleCalendarEvent; calendarTimeZone: string };
    await importGoogleItem(ctx, connector, { connectorId: connector._id, item, calendarTimeZone }, new Map());
  },

  async importPoll(ctx, connector) {
    requireGoogleCalendarEnabled();
    const { credentialId, calendarId } = googleTarget(connector);
    const { syncToken } = connector.target;
    const list = await withGoogleToken(ctx, credentialId, async (token) => {
      try {
        return await listAll(token, calendarId, { syncToken, showDeleted: true });
      } catch (error) {
        if (!(syncToken && error instanceof GoogleApiError && error.status === 410)) throw error;
      }
      // Google forbids timeMin and timeMax alongside a sync token, so the list that seeds the next one has no bounds either.
      // ponytail: full resync pages the whole calendar in one action; split by page into jobs if a calendar outgrows the action time limit.
      // showDeleted so a deletion in the gap still flags its link; a full list hides tombstones by default.
      return await listAll(token, calendarId, { showDeleted: true });
    });
    // One read per master for the whole poll: a series edit arrives as every one of its instances.
    const masters = new Map<string, GoogleCalendarEvent | null>();
    for (const item of list.items) {
      const args = { connectorId: connector._id, item, calendarTimeZone: list.timeZone };
      try {
        // A full list holds the calendar's whole past; skip it here instead of one mutation per old item.
        if (
          item.status !== "cancelled" &&
          outsideImportWindow(item, fieldsFromGoogleEvent(item, list.timeZone, ""), list.timeZone)
        )
          continue;
        await importGoogleItem(ctx, connector, args, masters);
      } catch {
        // One bad item retries on its own job, and its final failure shows in lastError until the next successful job; the calendar's sync token still moves.
        await ctx.runMutation(internal.googleCalendarConnector.enqueueImportItem, args);
      }
    }
    await ctx.runMutation(internal.googleCalendarConnector.patchGoogleTarget, {
      connectorId: connector._id,
      target: { syncToken: list.nextSyncToken },
      syncedAt: Date.now(),
    });
  },

  async reconcile(ctx, connector) {
    requireGoogleCalendarEnabled();
    const { credentialId, calendarId } = googleTarget(connector);
    const today = new Date(Date.now()).toISOString().slice(0, 10);
    const list = await withGoogleToken(ctx, credentialId, (token) =>
      listAll(token, calendarId, { timeMin: `${today}T00:00:00Z`, timeMax: `${addDays(today, 90)}T00:00:00Z` }),
    );
    await ctx.runMutation(internal.googleCalendarConnector.reconcileItems, {
      connectorId: connector._id,
      items: list.items,
      calendarTimeZone: list.timeZone,
    });
    // ponytail: a rejected watch must not fail a reconcile whose imports committed; the 15-minute poll, daily renewal, and stale alert cover it.
    await ensureWatch(ctx, connector, false).catch(() => undefined);
  },

  async exportUpsert(ctx, connector, event, link, _job, exportedHash) {
    requireGoogleCalendarEnabled();
    // The organiser deleted the copy in Google; never bring it back.
    if (link?.state === "external_deleted") return { externalId: link.externalId };
    if (connectorSeriesEnabled()) {
      const night = await exportSeriesNight(ctx, connector, event, link, exportedHash);
      if ("externalId" in night) return night;
      link = night.link;
    }
    // A none: link names no Google item: a series night the master carried.
    if (link?.externalId.startsWith("none:")) link = null;
    const { eventUrl, siteUrl, credentialId, calendarId } = await ctx.runQuery(
      internal.googleCalendarConnector.exportContext,
      { connectorId: connector._id, eventId: event._id },
    );
    const body = googleBodyFromEvent(event, eventUrl);
    const patch = { ...body, start: patchTime(body.start), end: patchTime(body.end) };
    return await withGoogleToken(ctx, credentialId, async (token) => {
      if (link) {
        try {
          const item = await getEvent(token, calendarId, link.externalId);
          return {
            externalId: (
              await patchEvent(
                token,
                calendarId,
                link.externalId,
                patchKeepingGoogle(patch, item, event, eventUrl, siteUrl),
              )
            ).id,
          };
        } catch (error) {
          if (!(error instanceof GoogleApiError && (error.status === 404 || error.status === 410))) throw error;
        }
      } else {
        const match = await findSingleEvent(ctx, connector, event, token, calendarId);
        if (match)
          return {
            externalId: (
              await patchEvent(token, calendarId, match.id, patchKeepingGoogle(patch, match, event, eventUrl, siteUrl))
            ).id,
          };
      }
      return { externalId: (await insertEvent(token, calendarId, body)).id };
    });
  },

  async exportSeries(ctx, connector, series, link) {
    requireGoogleCalendarEnabled();
    // The organiser deleted the master in Google; never bring it back, and write nothing to its link.
    if (link?.state === "external_deleted") return { externalId: link.externalId, unchanged: true };
    const linkedId = link && !link.externalId.startsWith("none:") ? link.externalId : null;
    if (linkedId && link!.lastExportedHash === seriesHash(seriesSyncFields(series)))
      return { externalId: linkedId, unchanged: true };
    const { seriesUrl, phaseOneExternalSeriesId } = await ctx.runQuery(internal.eventSeriesSync.seriesExportContext, {
      connectorId: connector._id,
      seriesId: series._id,
    });
    const body = googleSeriesBody(series, seriesUrl);
    const { credentialId, calendarId } = googleTarget(connector);
    // A master phase one imported nights from becomes the series' master rather than a second one beside it.
    const masterId = linkedId ?? phaseOneExternalSeriesId;
    return await withGoogleToken(ctx, credentialId, async (token) => {
      if (masterId) {
        try {
          const item = await getEvent(token, calendarId, masterId);
          // seriesExportContext has already checked SITE_URL.
          const patch = patchKeepingGoogle(
            { ...body, start: patchTime(body.start), end: patchTime(body.end) },
            item,
            series,
            seriesUrl,
            process.env.SITE_URL!,
          );
          // An ended or removed series is the same patch: its endsOn is the UNTIL that ends it.
          return {
            externalId: (await patchEvent(token, calendarId, masterId, { ...patch, recurrence: body.recurrence })).id,
          };
        } catch (error) {
          // Gone on Google: post a new master, as plan 08 does for a one-off.
          if (!isGone(error)) throw error;
        }
      }
      // A new master for a series with nothing ahead would only add past nights to the calendar.
      if (seriesEnded(series, eventDateForInstant(Date.now(), series.timezone)))
        return { externalId: "none:" + series._id };
      return { externalId: (await insertEvent(token, calendarId, body)).id };
    });
  },

  async exportDelete(ctx, connector, link) {
    requireGoogleCalendarEnabled();
    // A none: link names no Google item.
    if (link.externalId.startsWith("none:")) return;
    const { credentialId, calendarId } = googleTarget(connector);
    await withGoogleToken(ctx, credentialId, (token) => deleteEvent(token, calendarId, link.externalId));
  },
};
