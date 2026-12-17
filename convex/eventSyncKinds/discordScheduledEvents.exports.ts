import { discordRequest } from "../_discordRest";
import {
  DISCORD_IMAGE_MAX_BYTES,
  RECONCILE_HORIZON_MS,
  parseScheduledEvent,
  patchKeepingDescription,
  scheduledEventOccurrences,
  toScheduledEventBody,
  type DiscordScheduledEventBody,
  type ScheduledEventSource,
} from "../_discordScheduledEventMap";
import { DISCORD_ID, discordScheduledEventsEnabled } from "../_eventConnectors";
import { eventDateForInstant } from "../_eventSchedule";
import { seriesEnded } from "../_eventSeries";
import { connectorSeriesEnabled } from "../_eventSeriesModel";
import { seriesHash, seriesSyncFields, type ExternalSeries } from "../_eventSeriesSync";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { ActionCtx } from "../_generated/server";
import { formatDiscordRecurrence } from "../_recurrenceRules";
import { liveMessageId as liveExternalId, pause, readObject } from "./discordBoard";
import {
  carriedOnDiscord,
  seriesFromScheduledEvent,
  type Connector,
  type SyncLink,
} from "./discordScheduledEvents.projections";
import type { ExportResult, SyncKindHandler } from "./types";

const ARTWORK_TYPES = new Set(["image/png", "image/jpeg", "image/gif"]);

const BASE64_CHUNK = 0x8000;

/** The scheduled event as a series, read once by ID. A missing one is a deletion. */
export async function fetchExternalSeries(
  ctx: ActionCtx,
  connector: Connector,
  externalSeriesId: string,
): Promise<ExternalSeries> {
  const event = parseScheduledEvent(
    await liveEvent(
      ctx,
      connector,
      `/guilds/${scheduledEventsGuildId(connector)}/scheduled-events/${externalSeriesId}`,
    ),
  );
  // A missing event has no clock; 0 leaves the link's own, as Google's master read does.
  if (!event) return { externalSeriesId, externalUpdatedAt: 0, deleted: true, fields: null };
  return (
    seriesFromScheduledEvent(event, null) ?? {
      externalSeriesId,
      externalUpdatedAt: Date.now(),
      deleted: false,
      fields: null,
    }
  );
}

/** The artwork as a data URI; on any failure the export goes out without a cover. */
export async function artworkDataUri(url: string): Promise<string | undefined> {
  try {
    const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(10_000) });
    const type = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
    if (
      !response.ok ||
      !type ||
      !ARTWORK_TYPES.has(type) ||
      Number(response.headers.get("content-length")) > DISCORD_IMAGE_MAX_BYTES
    )
      return undefined;
    // ponytail: a body with no content-length is read whole before the size check; stream it with a running cap if artwork hosts ever turn hostile.
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length === 0 || bytes.length > DISCORD_IMAGE_MAX_BYTES) return undefined;
    let binary = "";
    for (let offset = 0; offset < bytes.length; offset += BASE64_CHUNK)
      binary += String.fromCharCode(...bytes.subarray(offset, offset + BASE64_CHUNK));
    return `data:${type};base64,${btoa(binary)}`;
  } catch {
    return undefined;
  }
}

// Every method checks the flag and the guild first, so no Discord path is built from a bad target.
function scheduledEventsGuildId(connector: Connector): string {
  if (!discordScheduledEventsEnabled()) throw new Error("CONNECTOR_KIND_DISABLED");
  const { guildId } = connector.target;
  if (!guildId || !DISCORD_ID.test(guildId)) throw new Error("SCHEDULED_EVENTS_TARGET_INVALID");
  return guildId;
}

// With `missingOk` a 404 returns null: the event is gone, which the caller handles. Any other 404 is a failure.
async function send(
  ctx: ActionCtx,
  connector: Connector,
  method: "GET" | "POST" | "PATCH" | "DELETE",
  path: string,
  body?: unknown,
  missingOk = false,
): Promise<Response | null> {
  const response = await discordRequest({ method, path, body });
  if (response.ok) return response;
  if (response.status === 403) return pause(ctx, connector, "discord_forbidden");
  if (response.status === 404 && missingOk) return null;
  throw new Error(`discord_${response.status}`);
}

// The Discord event, or null when it is gone.
async function liveEvent(ctx: ActionCtx, connector: Connector, path: string): Promise<Record<string, unknown> | null> {
  const response = await send(ctx, connector, "GET", path, undefined, true);
  return response && (await readObject(response));
}

const removeLive = (ctx: ActionCtx, connector: Connector, path: string) =>
  send(ctx, connector, "DELETE", path, undefined, true);

async function listGuildEvents(ctx: ActionCtx, connector: Connector, path: string): Promise<unknown[]> {
  const rows: unknown = await (await send(ctx, connector, "GET", path))!.json().catch(() => null);
  if (!Array.isArray(rows)) throw new Error("discord_bad_response");
  return rows;
}

// The event's link as it stands, a copy made by hand on the same local night, and whether a same-titled series already has that night.
// Nights read in the event's own zone, as an import does. Series and finished events are never adopted: a one-off must not rewrite them.
async function matchOnGuild(
  ctx: ActionCtx,
  connector: Connector,
  path: string,
  eventId: Id<"events">,
  body: DiscordScheduledEventBody,
  timezone: string,
) {
  const rows = await listGuildEvents(ctx, connector, path);
  const night = (at: number) => eventDateForInstant(at, timezone);
  const date = night(Date.parse(body.scheduled_start_time));
  const name = body.name.toLowerCase();
  const now = Date.now();
  const named = rows
    .flatMap((row) => parseScheduledEvent(row) ?? [])
    .filter((item) => item.status <= 2 && item.name.trim().toLowerCase() === name);
  const copies = named.filter((item) => !item.recurrence_rule && night(Date.parse(item.scheduled_start_time)) === date);
  const { current, taken } = await ctx.runQuery(internal.eventSyncKinds.discordScheduledEvents.getExportLinks, {
    connectorId: connector._id,
    eventId,
    externalIds: copies.map((item) => item.id),
  });
  // ponytail: an event past the 90-day horizon sees no series night, so it still POSTs and the night imports beside it; extend the horizon to the event's start if such events appear.
  // With the connector series gate on, a VRDex series night reaches this only as an overridden night's one-off, which ignores onSeries, or as a night of a series Discord cannot carry.
  const onSeries = named.some(
    (item) =>
      item.recurrence_rule &&
      scheduledEventOccurrences(item, now, RECONCILE_HORIZON_MS).some(
        (occurrence) => night(occurrence.startAt) === date,
      ),
  );
  return { current, copy: copies.find((item) => !taken.includes(item.id)), onSeries };
}

// A phase-one occurrence's ID is not a Discord event, and what Discord deleted is staff's call in My events.
const untouchable = (link: Doc<"eventSyncLinks"> | null): link is Doc<"eventSyncLinks"> =>
  link !== null && (link.externalSeriesId !== undefined || link.state === "external_deleted");

// Discord cannot cancel a started event, and a missing or cancelled one needs nothing, so only status 1 is patched.
async function cancelScheduled(ctx: ActionCtx, connector: Connector, path: string): Promise<void> {
  if ((await liveEvent(ctx, connector, path))?.status === 1) await send(ctx, connector, "PATCH", path, { status: 4 });
}

// A night's own one-off: what it states for itself is what the scheduled event cannot.
const ONE_OFF_FIELDS = new Set(["title", "summary", "venueLabel", "startAt", "endAt"]);

async function removeDuplicateNight(
  ctx: ActionCtx,
  connector: Connector,
  link: SyncLink | null,
  seriesLink: SyncLink,
  path: string,
  none: { externalId: string },
): Promise<ExportResult> {
  const liveId = liveExternalId(link);
  // A copy beside the series would show the night twice. Never the scheduled event itself: deleting that ends every night.
  if (!liveId || liveId === seriesLink.externalId) return none;
  const live = await liveEvent(ctx, connector, `${path}/${liveId}`);
  // An organiser who made the copy recurring owns a series now; it stays, and its import converts the link.
  if (live?.recurrence_rule) return { externalId: liveId, unchanged: true };
  if (!live) return none;
  // Only a one-off the bot posted goes: an organiser's own copy keeps its interested list, and the night shows twice.
  const bot = await botUserId();
  if (!bot || live.creator_id !== bot) return { externalId: liveId, unchanged: true };
  await removeLive(ctx, connector, `${path}/${liveId}`);
  return none;
}

/**
 * A night of a series, with the series gate on: the scheduled event carries every night, so a night writes only its own one-off.
 * Null for a series Discord cannot carry, whose nights export as plan 07's one-offs.
 */
async function exportSeriesNight(
  ctx: ActionCtx,
  connector: Connector,
  event: Doc<"events">,
  link: Doc<"eventSyncLinks"> | null,
  path: string,
): Promise<ExportResult | null> {
  const seriesId = event.seriesId!;
  const { rule, seriesLink } = await ctx.runQuery(internal.eventSyncKinds.discordScheduledEvents.getSeriesNightState, {
    connectorId: connector._id,
    seriesId,
  });
  if (!rule || !carriedOnDiscord(rule)) return null;
  if (link?.state === "external_deleted") return { externalId: link.externalId, unchanged: true };
  const none = { externalId: `none:${event._id}` };
  const own = link && !link.externalId.startsWith("none:") ? link : null;
  // The night's own copy, left as it is: the runner writes nothing to its link.
  const keep = own && { externalId: own.externalId, unchanged: true as const };
  // No scheduled event yet (a night job can run before its series job): the series export queues this night again.
  // The night's own copy keeps its ID, so that follow-up still sees it and retracts it.
  if (!seriesLink || seriesLink.externalId.startsWith("none:")) {
    await ctx.runMutation(internal.eventSeriesSync.requestSeriesExport, { seriesId });
    return keep || none;
  }
  // The organiser deleted the series on Discord: its nights have nothing to write to.
  if (seriesLink.state === "external_deleted") return keep || none;
  if ((event.overrides ?? []).some((field) => ONE_OFF_FIELDS.has(field)))
    return await exportOneOff(ctx, connector, event, link, path, seriesLink.externalId);
  // ponytail: a cancelled night with nothing of its own stays on the scheduled event; Discord has no per-night cancel through this export.
  return removeDuplicateNight(ctx, connector, link, seriesLink, path, none);
}

// The bot's own Discord user ID, or null when Discord does not answer with one. Rule 4 reads it at most once per night job.
async function botUserId(): Promise<string | null> {
  try {
    const response = await discordRequest({ method: "GET", path: "/users/@me" });
    const id = response.ok ? (await readObject(response)).id : null;
    return typeof id === "string" && DISCORD_ID.test(id) ? id : null;
  } catch {
    return null;
  }
}

type ScheduledEvent = Doc<"events">;

function ownNightLink(row: SyncLink | null, seriesExternalId?: string) {
  return !row || seriesExternalId === undefined
    ? row
    : row.externalId === seriesExternalId
      ? null
      : row.externalSeriesId === seriesExternalId
        ? { ...row, externalSeriesId: undefined }
        : row;
}

async function oneOffState(
  ctx: ActionCtx,
  connector: Connector,
  event: ScheduledEvent,
  claimed: SyncLink | null,
  path: string,
  seriesExternalId?: string,
) {
  const ownLink = (row: SyncLink | null) => ownNightLink(row, seriesExternalId);
  const link = ownLink(claimed);
  if (untouchable(link)) return { unchanged: true, externalId: link.externalId } as const;
  const source = await ctx.runQuery(internal.eventSyncKinds.discordScheduledEvents.getExportState, {
    eventId: event._id,
  });
  const liveId = liveExternalId(link);
  const livePath = `${path}/${liveId}`;
  const none = { externalId: `none:${event._id}` };
  // A none: answer overwrites the row, so a job that claimed no live link looks again before giving it.
  const kept = async () => {
    if (liveId) return { externalId: liveId };
    const current = ownLink(
      (
        await ctx.runQuery(internal.eventSyncKinds.discordScheduledEvents.getExportLinks, {
          connectorId: connector._id,
          eventId: event._id,
          externalIds: [],
        })
      ).current,
    );
    return current && (untouchable(current) || liveExternalId(current)) ? { externalId: current.externalId } : none;
  };
  return {
    unchanged: false,
    ctx,
    connector,
    event,
    path,
    source,
    liveId,
    livePath,
    ownLink,
    none,
    kept,
    seriesExternalId,
  } as const;
}

type OneOff = Extract<Awaited<ReturnType<typeof oneOffState>>, { unchanged: false }>;

async function postScheduledEvent(ctx: ActionCtx, connector: Connector, path: string, body: DiscordScheduledEventBody) {
  const { id } = await readObject((await send(ctx, connector, "POST", path, body))!);
  if (typeof id !== "string" || !DISCORD_ID.test(id)) throw new Error("discord_bad_response");
  return { externalId: id };
}

async function oneOffTarget(
  { ctx, connector, event, path, liveId, ownLink }: OneOff,
  source: ScheduledEventSource,
  body: DiscordScheduledEventBody,
) {
  const match = liveId ? null : await matchOnGuild(ctx, connector, path, event._id, body, source.timezone ?? "UTC");
  const current = ownLink(match?.current ?? null);
  if (untouchable(current)) return { kind: "kept" as const, externalId: current.externalId };
  const linkedId = liveId ?? liveExternalId(current);
  const targetId = linkedId ?? match?.copy?.id;
  const live: Record<string, unknown> | null | undefined = linkedId
    ? await liveEvent(ctx, connector, `${path}/${linkedId}`)
    : match?.copy;
  return { kind: "candidate" as const, match, targetId, live };
}
async function publishOneOff(state: OneOff, source: ScheduledEventSource, body: DiscordScheduledEventBody) {
  const target = await oneOffTarget(state, source, body);
  if (target.kind === "kept") return { externalId: target.externalId };
  const { match, targetId, live } = target;
  const { ctx, connector, path, none, seriesExternalId } = state;
  if (targetId && live && live.status !== 3 && live.status !== 4) {
    // ponytail: a one-off turned into a series on Discord stays as it is here; with the connector series gate on, its import converts it to a series.
    if (!live.recurrence_rule)
      await send(
        ctx,
        connector,
        "PATCH",
        `${path}/${targetId}`,
        patchKeepingDescription(body, typeof live.description === "string" ? live.description : null, source),
      );
    return { externalId: targetId };
  }
  // Reconcile's none: adoption claims the night once it enters the window. Patching or posting here would put a one-off over a series.
  if (match?.onSeries && seriesExternalId === undefined) return none;
  return postScheduledEvent(ctx, connector, path, body);
}

/**
 * Plan 07's export of one event. For an overridden night, `seriesExternalId` is the series' scheduled event: it and a phase-one
 * link to it are not this night's, so neither stops the one-off.
 */
async function exportOneOff(
  ctx: ActionCtx,
  connector: Connector,
  event: Doc<"events">,
  claimed: Doc<"eventSyncLinks"> | null,
  path: string,
  seriesExternalId?: string,
): Promise<{ externalId: string }> {
  const state = await oneOffState(ctx, connector, event, claimed, path, seriesExternalId);
  if (state.unchanged) return { externalId: state.externalId };
  const { source, liveId, livePath, kept, none } = state;
  if (!source) {
    if (!liveId) return kept();
    await removeLive(ctx, connector, livePath);
    return none;
  }
  if (source.status === "cancelled") {
    const live = liveId ? await liveEvent(ctx, connector, livePath) : null;
    // Discord cannot cancel a started event, and a missing one needs nothing, so only status 1 is patched. Cancelling a series would end every night.
    if (live?.status === 1 && !live.recurrence_rule) await send(ctx, connector, "PATCH", livePath, { status: 4 });
    return kept();
  }
  const { startAt } = source;
  // Discord refuses past starts.
  if (startAt === undefined || startAt <= Date.now()) return kept();
  // ponytail: the cover is re-fetched and re-sent on every PATCH; store the artwork URL on the link if Discord's rate limits ever bite.
  const body = toScheduledEventBody(
    { ...source, startAt },
    source.artworkImageUrl && (await artworkDataUri(source.artworkImageUrl)),
  );
  return publishOneOff(state, source, body);
}

async function publishSeries(
  ctx: ActionCtx,
  connector: Connector,
  path: string,
  source: ScheduledEventSource,
  startAt: number,
  recurrence_rule: NonNullable<ReturnType<typeof formatDiscordRecurrence>>,
  liveId: ReturnType<typeof liveExternalId>,
  phaseOneExternalSeriesId: string | null | undefined,
): Promise<ExportResult> {
  const body = {
    ...toScheduledEventBody(
      { ...source, startAt },
      source.artworkImageUrl && (await artworkDataUri(source.artworkImageUrl)),
    ),
    recurrence_rule,
  };
  // A recurring event phase one imported nights from becomes the series' scheduled event rather than a second one beside it.
  const targetId =
    liveId ?? (phaseOneExternalSeriesId && DISCORD_ID.test(phaseOneExternalSeriesId) ? phaseOneExternalSeriesId : null);
  const live = targetId ? await liveEvent(ctx, connector, `${path}/${targetId}`) : null;
  if (targetId && live && live.status !== 3 && live.status !== 4) {
    // ponytail: Discord refuses a PATCH while a night is live; the job retries for 15 minutes and then fails, so an edit made during the show can fail.
    await send(ctx, connector, "PATCH", `${path}/${targetId}`, {
      ...patchKeepingDescription(body, typeof live.description === "string" ? live.description : null, source),
      recurrence_rule,
    });
    return { externalId: targetId };
  }
  // Gone, or cancelled on Discord: post a new one, as plan 07 does for a one-off.
  return postScheduledEvent(ctx, connector, path, body);
}

export const discordScheduledEventsHandler: SyncKindHandler = {
  async exportUpsert(ctx, connector, event, link): Promise<ExportResult> {
    const path = `/guilds/${scheduledEventsGuildId(connector)}/scheduled-events`;
    if (connectorSeriesEnabled() && event.seriesId) {
      const night = await exportSeriesNight(ctx, connector, event, link, path);
      if (night) return night;
    }
    return await exportOneOff(ctx, connector, event, link, path);
  },
  async exportSeries(ctx, connector, series, link): Promise<ExportResult> {
    const path = `/guilds/${scheduledEventsGuildId(connector)}/scheduled-events`;
    // The organiser deleted the scheduled event; never bring it back, and write nothing to its link.
    if (link?.state === "external_deleted") return { externalId: link.externalId, unchanged: true };
    const liveId = liveExternalId(link);
    const none = { externalId: `none:${series._id}` };
    const { source, firstNight, today, phaseOneExternalSeriesId } = await ctx.runQuery(
      internal.eventSyncKinds.discordScheduledEvents.getSeriesExportState,
      { connectorId: connector._id, seriesId: series._id },
    );
    // Discord carries no end, so an ended series cancels its scheduled event. No night materialised is not an end: the first may be past the horizon.
    if (seriesEnded(series, today)) {
      if (!liveId) return none;
      await cancelScheduled(ctx, connector, `${path}/${liveId}`);
      return { externalId: liveId };
    }
    // No public night ahead yet (the first is past the horizon, or every one is private): nothing to send, and the link stays as it is.
    if (!firstNight || source.startAt === undefined)
      return link ? { externalId: link.externalId, unchanged: true } : none;
    const { startAt } = source;
    const recurrence_rule = formatDiscordRecurrence(series.rule, new Date(startAt).toISOString());
    if (!recurrence_rule) {
      // A scheduled event left from before the rule changed would hide every one-off: plan 07 never posts over a series.
      if (liveId) await cancelScheduled(ctx, connector, `${path}/${liveId}`);
      // A night the scheduled event carried has no copy and may see no edit to queue one.
      await ctx.runMutation(internal.eventSyncKinds.discordScheduledEvents.enqueueOneOffNights, {
        connectorId: connector._id,
        seriesId: series._id,
      });
      return none;
    }
    if (liveId && link!.lastExportedHash === seriesHash(seriesSyncFields(series)))
      return { externalId: liveId, unchanged: true };
    return publishSeries(ctx, connector, path, source, startAt, recurrence_rule, liveId, phaseOneExternalSeriesId);
  },
  async exportDelete(ctx, connector, link): Promise<void> {
    const path = `/guilds/${scheduledEventsGuildId(connector)}/scheduled-events`;
    const liveId = liveExternalId(link);
    if (liveId) await removeLive(ctx, connector, `${path}/${liveId}`);
  },
  async importItem(ctx, connector, payload): Promise<void> {
    scheduledEventsGuildId(connector);
    await ctx.runMutation(internal.eventSyncKinds.discordScheduledEvents.applyScheduledEventImport, {
      connectorId: connector._id,
      payload,
    });
  },
  async reconcile(ctx, connector): Promise<void> {
    const items = await listGuildEvents(
      ctx,
      connector,
      `/guilds/${scheduledEventsGuildId(connector)}/scheduled-events`,
    );
    await ctx.runMutation(internal.eventSyncKinds.discordScheduledEvents.applyReconcile, {
      connectorId: connector._id,
      items,
      receivedAt: Date.now(),
    });
  },
};
