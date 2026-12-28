import {
  RECONCILE_HORIZON_MS,
  parseScheduledEvent,
  scheduledEventCandidateFields,
  scheduledEventOccurrences,
  scheduledEventToFields,
  type DiscordScheduledEvent,
  type ScheduledEventSource,
} from "../_discordScheduledEventMap";
import { applyEventCandidate, candidateFromConnectorFields } from "../_eventCandidateApply";
import { carriedFieldsHash, discordScheduledEventsEnabled, pendingLinkDraft, sha256Hex } from "../_eventConnectors";
import { seriesEnded } from "../_eventSeries";
import { connectorSeriesEnabled } from "../_eventSeriesModel";
import { enqueueSyncJob } from "../_eventSync";
import type { Doc } from "../_generated/dataModel";
import { internalMutation, type DatabaseWriter, type MutationCtx } from "../_generated/server";
import { EventIntakeLocalTimeSchema } from "../../packages/api-contracts/src/event-intake";
import { correctionFields } from "../eventCorrections";
import { applyExternalSeriesFor } from "../eventSeriesSync";
import {
  carriedOnDiscord,
  iso,
  linkByExternalId,
  linkTitleDateMatch,
  loadScheduledEventSource,
  loadSeriesExportState,
  seriesFromScheduledEvent,
  seriesLinkByExternalId,
  type Connector,
  type Occurrence,
  type SyncLink,
} from "./discordScheduledEvents.projections";
import { v } from "convex/values";

// `externalIds` limits a reconcile's job to the nights it could not place. A relayed job has none and walks every night.
export type ScheduledEventJobPayload = {
  action: "create" | "update" | "delete";
  event: DiscordScheduledEvent;
  receivedAt: number;
  externalIds?: string[];
};

// String.fromCharCode's spread overflows the stack on a whole image.
const KIND = "discord_scheduled_events";

// Wide enough for any zone's local date around an instant.
export const importing = (connector: Connector) =>
  connector.state === "active" && (connector.direction === "import" || connector.direction === "bidirectional");

async function linkedSeriesSource(
  db: DatabaseWriter,
  connector: Connector,
  link: SyncLink | null,
  deleted: boolean,
  action: ScheduledEventJobPayload["action"],
  receivedAt: number,
) {
  let linked: ScheduledEventSource | null = null;
  if (link?.seriesId) {
    // The export context throws without these, and a retry cannot bring them back: leave the packet, as an export would fail it.
    const series = await db.get(link.seriesId);
    const community = series && (await db.get(series.communityProfileId));
    if (!series || !community?.slug || !process.env.SITE_URL) {
      console.warn("DISCORD_SERIES_CONTEXT_MISSING", connector._id, link.seriesId);
      return { handled: true } as const;
    }
    const { today, source } = await loadSeriesExportState(db, connector._id, link.seriesId);
    // VRDex's own cancel coming back, possibly before completeJob has recorded the export that sent it.
    if (deleted && action !== "delete" && (seriesEnded(series, today) || !carriedOnDiscord(series.rule))) {
      const now = Date.now();
      await db.patch(link._id, {
        lastImportedAt: now,
        externalUpdatedAt: Math.max(link.externalUpdatedAt ?? 0, receivedAt),
        updatedAt: now,
      });
      return { handled: true } as const;
    }
    linked = source;
  }
  return { handled: false, linked } as const;
}

function shouldImportSeries(
  link: SyncLink | null,
  item: DiscordScheduledEvent,
  connector: Connector,
  externalIds: string[] | undefined,
) {
  if (!link && !item.recurrence_rule) return false;
  // A held connector keeps phase one until a series is linked, then leaves that series alone, cancellations included (R3).
  // A reconcile's receipt time is always newer than a VRDex edit, so its job never replays over a linked series.
  if (link) {
    if (connector.mode === "hold" || externalIds) return true;
  } else if (connector.mode === "hold") return false;
}

/**
 * With the series gate on, a recurring item or one whose series is linked here is a series. Returns whether it took the item;
 * when it does not, phase one runs: an unlinked item outside the fixed set, or on a held connector.
 */
async function importScheduledEventSeries(
  ctx: MutationCtx,
  connector: Connector,
  { action, receivedAt, externalIds }: ScheduledEventJobPayload,
  item: DiscordScheduledEvent,
): Promise<boolean> {
  const { db } = ctx;
  const link = await seriesLinkByExternalId(db, connector._id, item.id);
  const handled = shouldImportSeries(link, item, connector, externalIds);
  if (handled !== undefined) return handled;
  // A rule removed on Discord leaves no series: staff decide, as for a deletion.
  const deleted = action === "delete" || item.status === 4 || !item.recurrence_rule;
  if (!deleted && item.status === 3) return true;
  const source = await linkedSeriesSource(db, connector, link, deleted, action, receivedAt);
  if (source.handled) return true;
  const linked = source.linked;
  const external = deleted ? null : seriesFromScheduledEvent(item, linked);
  const { outcome } = await applyExternalSeriesFor(ctx, {
    connectorId: connector._id,
    externalSeriesId: item.id,
    externalUpdatedAt: receivedAt,
    deleted: deleted || external!.deleted,
    fields: external?.fields ?? undefined,
  });
  return outcome !== "skipped";
}

type Packet = {
  ctx: MutationCtx;
  connector: Connector;
  item: DiscordScheduledEvent;
  receivedAt: number;
  now: number;
  externalIds?: string[];
  seen: { lastImportedAt: number; externalUpdatedAt: number; updatedAt: number };
  settled: (link: SyncLink) => boolean;
};

async function cancelPacket(
  { ctx: { db }, connector, item, seen }: Packet,
  action: ScheduledEventJobPayload["action"],
) {
  // `;` sorts just after `:`, but a longer ID sorts inside the range too, so it still needs the filter.
  const links = await db
    .query("eventSyncLinks")
    .withIndex("by_connectorId_externalId", (q) =>
      q.eq("connectorId", connector._id).gte("externalId", item.id).lt("externalId", `${item.id};`),
    )
    .collect();
  for (const link of links) {
    if (link.externalId !== item.id && !link.externalId.startsWith(`${item.id}:`)) continue;
    // VRDex's own write coming back. A held draft's link has no event: staff see the flag and the draft stays theirs.
    const own =
      action === "delete"
        ? link.state === "vrdex_retracted"
        : link.eventId && (await db.get(link.eventId))?.eventStatus === "cancelled";
    await db.patch(link._id, own ? seen : { ...seen, state: "external_deleted" });
  }
}

async function occurrenceMatch(
  { ctx: { db }, connector, item, now, settled, externalIds }: Packet,
  occurrence: Occurrence,
) {
  const { externalId, startAt } = occurrence;
  // A reconcile's receipt time is always newer than a VRDex edit, so a linked night it reached would lose that edit with no Discord change behind it.
  if (externalIds && !externalIds.includes(externalId)) return null;
  let link = await linkByExternalId(db, connector._id, externalId);
  if (link && settled(link)) return null;
  if (!link?.eventId && startAt <= now) return null;
  link ??= await linkTitleDateMatch(db, connector, item.name, occurrence);
  const event = link?.eventId ? await db.get(link.eventId) : null;
  const source = event && (await loadScheduledEventSource(db, event));
  if (link?.eventId && !source) return null;
  return { link, event, source };
}

type MatchedOccurrence = NonNullable<Awaited<ReturnType<typeof occurrenceMatch>>>;

async function changedFieldsForNight(
  { ctx: { db }, item, now, seen }: Packet,
  { link, event, source }: MatchedOccurrence,
  { startAt, endAt, externalSeriesId }: Occurrence,
) {
  const night = { ...item, scheduled_start_time: iso(startAt), scheduled_end_time: endAt === null ? null : iso(endAt) };
  // Any packet for a series walks every night, a status change included. A night Discord states as it did last time has no edit to carry, and a VRDex edit would read as one.
  const nightHash = externalSeriesId ? carriedFieldsHash(KIND, scheduledEventToFields(night, null)) : undefined;
  if (link && nightHash && link.lastImportedHash === nightHash) {
    await db.patch(link._id, seen);
    return null;
  }
  const fields = scheduledEventToFields(night, source);
  // A span past the intake's day range can never import, and would only burn the job's attempts.
  if ([fields.start, fields.end].some((time) => time && !EventIntakeLocalTimeSchema.safeParse(time).success))
    return null;
  const hash = carriedFieldsHash(KIND, fields);
  // The gateway pushes our PATCH back, possibly before completeJob has written lastExportedHash, so compare with the event itself. Google polls and never hit this.
  // ponytail: correctionFields throws on an 81-row lineup or a time past the day range, and that fails the whole walk through its attempts; skip the night in a try/catch if it ever fires.
  // Exports wait on a pending draft, so nothing can echo there: this is an edit back to the event, and the draft must take it.
  if (
    link &&
    event &&
    !(await pendingLinkDraft(db, link, now)) &&
    hash === carriedFieldsHash(KIND, await correctionFields(db, event))
  ) {
    await db.patch(link._id, { ...seen, lastImportedHash: nightHash });
    return null;
  }
  return { fields, nightHash, hash };
}

async function applyOccurrence(packet: Packet, occurrence: Occurrence) {
  const { ctx, connector, now, receivedAt } = packet;
  const { db } = ctx;
  const { externalId, externalSeriesId } = occurrence;
  const matched = await occurrenceMatch(packet, occurrence);
  if (!matched) return;
  const { link, event } = matched;
  const incoming = await changedFieldsForNight(packet, matched, occurrence);
  if (!incoming) return;
  const { fields, nightHash, hash } = incoming;
  await applyEventCandidate(ctx, {
    connector,
    candidate: candidateFromConnectorFields(
      KIND,
      scheduledEventCandidateFields(fields),
      event?.slug ? { kind: "update", slug: event.slug } : { kind: "new" },
    ),
    actorUserId: connector.authorityUserId,
    link: link ?? undefined,
    externalId,
    externalUpdatedAt: receivedAt,
    expectedUpdatedAt: event?.updatedAt,
    // Hashed: publishing caps a key at 128 characters, and this one spells out a 64-character hash.
    idempotencyKey: sha256Hex(`${KIND}:${connector._id}:${externalId}:${hash}`),
  });
  const after = await linkByExternalId(db, connector._id, externalId);
  if (after)
    await db.patch(after._id, {
      ...(externalSeriesId ? { externalSeriesId } : {}),
      lastImportedHash: nightHash,
      lastImportedAt: now,
      updatedAt: now,
    });
}

async function flagOmittedNights(
  { ctx: { db }, connector, externalIds, item, settled, now, seen }: Packet,
  occurrences: Occurrence[],
) {
  // A moved or shortened series leaves its old nights public, so staff get the same flag as a delete. Only a relayed job has walked the whole rule.
  if (externalIds || !item.recurrence_rule) return;
  const nights = new Set(occurrences.map((occurrence) => occurrence.externalId));
  const today = iso(now).slice(0, 10);
  const links = await db
    .query("eventSyncLinks")
    .withIndex("by_connectorId_externalId", (q) =>
      q.eq("connectorId", connector._id).gte("externalId", `${item.id}:`).lt("externalId", `${item.id};`),
    )
    .collect();
  for (const link of links) {
    if (!settled(link) && link.externalId.slice(item.id.length + 1) > today && !nights.has(link.externalId))
      await db.patch(link._id, { ...seen, state: "external_deleted" });
  }
}

export const applyScheduledEventImport = internalMutation({
  args: { connectorId: v.id("eventConnectors"), payload: v.any() },
  handler: async (ctx, { connectorId, payload }): Promise<void> => {
    const { db } = ctx;
    const { action, event: raw, receivedAt, externalIds } = payload as ScheduledEventJobPayload;
    const connector = await db.get(connectorId);
    const item = parseScheduledEvent(raw);
    if (!connector || !importing(connector) || !item || item.guild_id !== connector.target.guildId) return;
    if (
      connectorSeriesEnabled() &&
      (await importScheduledEventSeries(ctx, connector, payload as ScheduledEventJobPayload, item))
    )
      return;
    const now = Date.now();
    const seen = { lastImportedAt: now, externalUpdatedAt: receivedAt, updatedAt: now };
    // Discord's cancel and delete are terminal, so nothing restores those links. Relay jobs are not serialised, so an older one can run last.
    const settled = (link: Doc<"eventSyncLinks">) =>
      link.state !== "linked" || (link.externalUpdatedAt !== undefined && link.externalUpdatedAt >= receivedAt);
    const packet = { ctx, connector, item, receivedAt, externalIds, now, seen, settled };
    // Discord's cancel and delete never touch a VRDex event; staff see the flag instead.
    if (action === "delete" || item.status === 4) {
      await cancelPacket(packet, action);
      return;
    }
    if (item.status === 3) return;
    const occurrences = scheduledEventOccurrences(item, now);
    // ponytail: every night runs in this one mutation and each match reads up to 150 events; split the walk into a job per night if a daily series outgrows a mutation.
    for (const occurrence of occurrences) await applyOccurrence(packet, occurrence);
    await flagOmittedNights(packet, occurrences);
  },
});

async function reconcileItem(
  ctx: MutationCtx,
  connector: Connector,
  raw: unknown,
  receivedAt: number,
  now: number,
  counts: { linked: number; imports: number },
) {
  const { db } = ctx;
  const connectorId = connector._id;
  const item = parseScheduledEvent(raw);
  if (!item || item.guild_id !== connector.target.guildId || item.status > 2) return;
  // A series linked here owns its nights: the series export carries them, so a phase-one match would only rewrite their links.
  if (connectorSeriesEnabled() && (await seriesLinkByExternalId(db, connectorId, item.id))) return;
  const unmatched: string[] = [];
  for (const occurrence of scheduledEventOccurrences(item, now)) {
    if (
      occurrence.startAt < now ||
      occurrence.startAt > now + RECONCILE_HORIZON_MS ||
      (await linkByExternalId(db, connectorId, occurrence.externalId))
    )
      continue;
    if (await linkTitleDateMatch(db, connector, item.name, occurrence)) counts.linked++;
    else unmatched.push(occurrence.externalId);
  }
  if (unmatched.length === 0 || !importing(connector)) return;
  const job: ScheduledEventJobPayload = { action: "create", event: item, receivedAt, externalIds: unmatched };
  await enqueueSyncJob(db, ctx.scheduler, { connectorId, kind: "import_item", payload: job });
  counts.imports++;
}

// Links matches without applying them and queues the rest for import, one job per item. The runner already queued exports for unlinked events.
// ponytail: a link missing from the list stays as it is, so a delete made while the gateway was down goes unflagged; compare the list with the window's links if that matters.
export const applyReconcile = internalMutation({
  args: { connectorId: v.id("eventConnectors"), items: v.array(v.any()), receivedAt: v.number() },
  returns: v.object({ linked: v.number(), imports: v.number() }),
  handler: async (ctx, { connectorId, items, receivedAt }) => {
    const { db } = ctx;
    const counts = { linked: 0, imports: 0 };
    const connector = await db.get(connectorId);
    if (connector?.state !== "active" || connector.direction === "off") return counts;
    const now = Date.now();
    for (const raw of items) await reconcileItem(ctx, connector, raw, receivedAt, now, counts);
    return counts;
  },
});

/** The daily cron: one reconcile per active connector, which the runner retries and alarms on. */
export const enqueueReconciles = internalMutation({
  args: {},
  returns: v.number(),
  handler: async (ctx) => {
    if (!discordScheduledEventsEnabled()) return 0;
    let enqueued = 0;
    // ponytail: one mutation walks every connector of this kind; paginate if they reach the thousands.
    for await (const connector of ctx.db
      .query("eventConnectors")
      .withIndex("by_kind_target_guildId", (q) => q.eq("kind", KIND))) {
      if (connector.state !== "active" || connector.direction === "off") continue;
      // Collected, not taken: import jobs share this range and arrive in bursts, so a capped read could miss the reconcile.
      const pending = await ctx.db
        .query("eventSyncJobs")
        .withIndex("by_connectorId_eventId_state", (q) =>
          q.eq("connectorId", connector._id).eq("eventId", undefined).eq("state", "pending"),
        )
        .collect();
      if (pending.some((job) => job.kind === "reconcile")) continue;
      await enqueueSyncJob(ctx.db, ctx.scheduler, { connectorId: connector._id, kind: "reconcile" });
      enqueued++;
    }
    return enqueued;
  },
});
