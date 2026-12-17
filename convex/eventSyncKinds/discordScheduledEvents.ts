import { requireActiveBrowserSessionSubject } from "../_browserSessionAuthority";
import { discordRequest } from "../_discordRest";
import { parseScheduledEvent } from "../_discordScheduledEventMap";
import { DISCORD_ID, discordScheduledEventsEnabled, requireConnectorAuthority } from "../_eventConnectors";
import type { SeriesRule } from "../_eventSeriesModel";
import { upcomingSeriesNights } from "../_eventSeriesSync";
import { linkForEvent, enqueueSyncJob } from "../_eventSync";
import {
  MINIMUM_COMMUNITY_CONTROL_LEVEL,
  listActiveControlProofsForUser,
  meetsControlLevel,
} from "../_externalControl";
import { internal } from "../_generated/api";
import type { Doc } from "../_generated/dataModel";
import { action, internalMutation, internalQuery, query } from "../_generated/server";
import { importing, type ScheduledEventJobPayload } from "./discordScheduledEvents.imports";
import { ConvexError, v } from "convex/values";

export {
  loadScheduledEventSource,
  getExportState,
  getExportLinks,
  findTitleDateMatch,
  linkTitleDateMatch,
  getSeriesExportState,
  seriesFromScheduledEvent,
} from "./discordScheduledEvents.projections";
export {
  type ScheduledEventJobPayload,
  applyScheduledEventImport,
  applyReconcile,
  enqueueReconciles,
} from "./discordScheduledEvents.imports";
export { fetchExternalSeries, artworkDataUri, discordScheduledEventsHandler } from "./discordScheduledEvents.exports";

export const isEnabled = query({ args: {}, handler: async (): Promise<boolean> => discordScheduledEventsEnabled() });

/** Guilds the signed-in staffer has a usable proof over, once they pass the community's connector authority. `create` re-checks the chosen one. */
export const provedGuildIds = internalQuery({
  args: { communityProfileId: v.id("profiles") },
  handler: async (ctx, { communityProfileId }): Promise<string[]> => {
    const { userId } = await requireActiveBrowserSessionSubject(ctx);
    await requireConnectorAuthority(ctx, communityProfileId, userId);
    const now = Date.now();
    return (await listActiveControlProofsForUser(ctx.db, userId))
      .filter(
        (proof) =>
          proof.assetType === "discord_guild" &&
          (proof.revalidateAfter === undefined || proof.revalidateAfter > now) &&
          meetsControlLevel(proof.controlLevel, MINIMUM_COMMUNITY_CONTROL_LEVEL),
      )
      .map((proof) => proof.assetExternalId);
  },
});

/** Servers the bot is in that the staffer has proved they manage, by name, for the connect picker. */
export const listConnectableGuilds = action({
  args: { communityProfileId: v.id("profiles") },
  handler: async (ctx, args): Promise<Array<{ id: string; name: string }>> => {
    if (!discordScheduledEventsEnabled()) throw new ConvexError({ code: "CONNECTOR_KIND_DISABLED" });
    const proved = new Set(await ctx.runQuery(internal.eventSyncKinds.discordScheduledEvents.provedGuildIds, args));
    // ponytail: one page of 200 bot guilds; paginate with `after` when the bot passes 200 servers.
    const response = await discordRequest({ method: "GET", path: "/users/@me/guilds?limit=200" });
    if (!response.ok) throw new ConvexError({ code: `discord_${response.status}` });
    const rows: unknown = await response.json().catch(() => null);
    if (!Array.isArray(rows)) throw new ConvexError({ code: "discord_bad_response" });
    return rows
      .filter((row): row is { id: string; name: string } => proved.has(row?.id) && typeof row.name === "string")
      .map(({ id, name }) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  },
});

/** One `import_item` job per active importing connector on the guild; returns how many were enqueued. */
export const relayScheduledEvent = internalMutation({
  args: {
    action: v.union(v.literal("create"), v.literal("update"), v.literal("delete")),
    guildId: v.string(),
    payload: v.any(),
    receivedAt: v.number(),
  },
  returns: v.number(),
  handler: async (ctx, { action, guildId, payload, receivedAt }) => {
    const event = parseScheduledEvent(payload);
    if (!discordScheduledEventsEnabled() || !DISCORD_ID.test(guildId) || event?.guild_id !== guildId) return 0;
    const connectors = await ctx.db
      .query("eventConnectors")
      .withIndex("by_kind_target_guildId", (q) =>
        q.eq("kind", "discord_scheduled_events").eq("target.guildId", guildId),
      )
      .collect();
    const targets = connectors.filter(importing);
    const job: ScheduledEventJobPayload = { action, event, receivedAt };
    for (const connector of targets)
      await enqueueSyncJob(ctx.db, ctx.scheduler, { connectorId: connector._id, kind: "import_item", payload: job });
    return targets.length;
  },
});

/** The nights of a series Discord cannot carry that have no copy yet; plan 07's export posts each one. */
export const enqueueOneOffNights = internalMutation({
  args: { connectorId: v.id("eventConnectors"), seriesId: v.id("eventSeries") },
  handler: async (ctx, { connectorId, seriesId }): Promise<void> => {
    const series = await ctx.db.get(seriesId);
    if (!series) return;
    for (const night of await upcomingSeriesNights(ctx.db, series, Date.now())) {
      const link = await linkForEvent(ctx.db, connectorId, night._id);
      if (!link || link.externalId.startsWith("none:"))
        await enqueueSyncJob(ctx.db, ctx.scheduler, { connectorId, eventId: night._id, kind: "export_upsert" });
    }
  },
});

export const getSeriesNightState = internalQuery({
  args: { connectorId: v.id("eventConnectors"), seriesId: v.id("eventSeries") },
  handler: async (
    ctx,
    { connectorId, seriesId },
  ): Promise<{ rule: SeriesRule | null; seriesLink: Doc<"eventSyncLinks"> | null }> => {
    const series = await ctx.db.get(seriesId);
    const seriesLink = await ctx.db
      .query("eventSyncLinks")
      .withIndex("by_connectorId_seriesId_eventId", (q) =>
        q.eq("connectorId", connectorId).eq("seriesId", seriesId).eq("eventId", undefined),
      )
      .unique();
    return { rule: series?.rule ?? null, seriesLink };
  },
});
