import { type ObjectType, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, mutation, query, type DatabaseReader, type MutationCtx } from "./_generated/server";
import { queuePagesRefresh } from "./worldDisplayPages";
import { manager, reservationWindow, selectedPoster } from "./worldDisplayPosters";
import { getDisplayLineup, getPublishedCommunity, getPublicSetRows } from "./_eventPublic";
import { observedPublicSet } from "./_eventSets";
import { isInScheduledWatchWindow } from "./_eventRuntime";
import { dateOnlyEventsEnabled, eventSortEndAt } from "./_eventSchedule";
import { artworkGrant, print, printCount, slotCount } from "./_worldDisplayModel";

type Channel = Doc<"worldDisplayConnections">;
type Grant = Channel["grants"][number];

type PrintId = NonNullable<Channel["prints"][number]>;

async function updateSelections(ctx: Pick<MutationCtx, "db">, channel: Channel, prints: Channel["prints"]) {
  const selected = new Set(prints);
  for (const id of new Set([...channel.prints, ...prints])) {
    const posterId = id && ctx.db.normalizeId("worldDisplayPosters", id);
    if (!posterId) continue;
    if (selected.has(id)) {
      if (!channel.prints.includes(id)) await ctx.db.patch(posterId, { state: "selected", cleanupAt: undefined });
    } else {
      // Revoke immediately, but keep the reservation for the full hourly quota.
      const old = await ctx.db.get(posterId);
      if (old?.channelId === channel._id) {
        await ctx.db.patch(posterId, {
          state: "retired",
          cleanupAt: Math.max(Date.now(), old._creationTime + reservationWindow),
        });
      }
    }
  }
}

async function channels(db: DatabaseReader, display: string) {
  return db
    .query("worldDisplayConnections")
    .withIndex("by_display_slot", (q) => q.eq("display", display))
    .take(slotCount);
}

async function publicPoster(db: DatabaseReader, communityProfileId: Id<"profiles">, grant: Grant) {
  const art = await db.get(grant.artworkId);
  if (!art?.eventId || !art.storageKey || art.state !== "published" || art.sha256 !== grant.sha256) return null;
  const event = await db.get(art.eventId);
  const path = `/api/v0/events/${art.eventId}/artwork/${art._id}`;
  if (
    !event ||
    event.communityProfileId !== communityProfileId ||
    event.publicationState !== "published" ||
    event.moderationRemovedAt !== undefined ||
    event.eventStatus !== "scheduled" ||
    event.posterImageUrl !== path
  )
    return null;
  return { ...grant, eventId: art.eventId, title: event.title, path };
}

async function resolvePoster(db: DatabaseReader, channel: Channel, id: PrintId, subject?: string) {
  const posterId = db.normalizeId("worldDisplayPosters", id);
  if (posterId) return selectedPoster(db, channel, posterId, subject);
  const grant = channel.grants.find((g) => g.artworkId === id);
  return grant ? publicPoster(db, channel.communityProfileId, grant) : null;
}

const configurationArgs = {
  display: v.string(),
  name: v.string(),
  slot: v.number(),
  code: v.string(),
  communityProfileId: v.id("profiles"),
  expectedCommunitySlug: v.string(),
  enabled: v.boolean(),
  mirrorApproved: v.boolean(),
  grants: v.array(artworkGrant),
  initialLineups: v.boolean(),
  initialPages: v.optional(v.boolean()),
  expectedVersion: v.number(),
};
type Configuration = ObjectType<typeof configurationArgs>;
function validateConfiguration(args: Configuration) {
  const { display, name, slot, code, grants } = args;
  if (
    !/^[a-z0-9][a-z0-9-]{0,47}$/.test(display) ||
    !/^[A-Z0-9]{4,10}$/.test(code) ||
    !name.trim() ||
    name.length > 64 ||
    !Number.isInteger(slot) ||
    slot < 1 ||
    slot > slotCount ||
    grants.length > 48 ||
    new Set(grants.map((g) => g.artworkId)).size !== grants.length
  )
    throw new Error("Invalid display configuration");
}
async function configuredChannel(db: DatabaseReader, args: Configuration) {
  const { display, slot, code, communityProfileId, mirrorApproved } = args;
  const records = await channels(db, display);
  const old = records.find((row) => row.slot === slot);
  if (
    (old && (old.code !== code || old.communityProfileId !== communityProfileId)) ||
    records.some((row) => row.slot !== slot && (row.code === code || row.communityProfileId === communityProfileId))
  )
    throw new Error("Display channel is reserved");
  if ((old?.version ?? 0) !== args.expectedVersion) throw new Error("Display changed");
  if (!old && args.initialPages && (!args.initialLineups || !mirrorApproved))
    throw new Error("Pages requires approved public lineups");
  return old;
}
async function checkArtwork(db: DatabaseReader, args: Configuration) {
  const { communityProfileId, grants } = args;
  for (const g of grants) {
    if (
      !/^[a-f0-9]{64}$/.test(g.sha256) ||
      !Number.isSafeInteger(g.width) ||
      !Number.isSafeInteger(g.height) ||
      g.width < 1 ||
      g.height < 1 ||
      g.width * g.height > 50_000_000 ||
      !(await publicPoster(db, communityProfileId, g))
    )
      throw new Error("Unavailable poster");
  }
}
function retainedPrints(db: DatabaseReader, old: Channel | undefined, { enabled, grants }: Configuration) {
  return old && enabled
    ? old.prints.map((id) =>
        id &&
        (db.normalizeId("worldDisplayPosters", id) ||
          grants.some(
            (g) =>
              g.artworkId === id && old.grants.some((prior) => prior.artworkId === id && prior.sha256 === g.sha256),
          ))
          ? id
          : null,
      )
    : Array<PrintId | null>(printCount).fill(null);
}
function configuredState(
  db: DatabaseReader,
  old: Channel | undefined,
  args: Configuration,
  version: number,
): Omit<Channel, "_id" | "_creationTime"> {
  const { display, name, slot, code, communityProfileId, enabled, grants, mirrorApproved } = args;
  return {
    display,
    name,
    slot,
    code,
    communityProfileId,
    enabled,
    mirrorApproved,
    grants,
    version,
    lineups: enabled && (old?.lineups ?? args.initialLineups),
    // Enabling or restoring venue approval cannot opt an existing club in.
    shareOnPages: enabled && mirrorApproved && (old ? old.shareOnPages === true : args.initialPages === true),
    sharePostersOnPages: enabled && mirrorApproved && old?.sharePostersOnPages === true,
    prints: retainedPrints(db, old, args),
    updatedAt: Date.now(),
  };
}
// Provisioning is operator-only. Existing native grants remain valid by digest.
export const configure = internalMutation({
  args: configurationArgs,
  handler: async (ctx, args) => {
    const { db } = ctx;
    const { display, slot, enabled, grants, mirrorApproved } = args;
    validateConfiguration(args);
    const old = await configuredChannel(db, args);
    if (enabled && (await getPublishedCommunity(db, args))?.slug !== args.expectedCommunitySlug)
      throw new Error("Public community required");
    if (!enabled && (!old || grants.length || mirrorApproved)) throw new Error("Revoke all grants when disconnecting");
    await checkArtwork(db, args);
    const version = args.expectedVersion + 1;
    const state = configuredState(db, old, args, version);
    state.pagesRefreshJob = await queuePagesRefresh(ctx, old, state);
    if (old) {
      await updateSelections({ db }, old, state.prints);
      await db.replace(old._id, state);
    } else await db.insert("worldDisplayConnections", state);
    return { display, slot, version };
  },
});

async function editorState(db: DatabaseReader, channel: Channel) {
  const ids = new Set<PrintId>(channel.grants.map((g) => g.artworkId));
  for (const id of channel.prints) if (id) ids.add(id);
  const current = await Promise.all([...ids].map((id) => resolvePoster(db, channel, id)));
  const assets = current.flatMap((p) =>
    p
      ? [
          {
            id: p.artworkId,
            title: p.title,
            url: "path" in p ? p.path : `/api/account/world-displays/posters/${p.artworkId}`,
          },
        ]
      : [],
  );
  const prints = channel.prints.map((id) => (assets.some((p) => p.id === id) ? id : null));
  return {
    display: channel.display,
    sharePostersOnPages: channel.sharePostersOnPages === true && prints.some(Boolean),
    id: channel._id,
    version: channel.version,
    name: channel.name,
    code: channel.code,
    lineups: channel.lineups,
    mirrorApproved: channel.mirrorApproved,
    shareOnPages: channel.shareOnPages === true,
    assets,
    prints,
    unavailable: channel.prints.flatMap((id, i) => (id && !prints[i] ? [i] : [])),
  };
}

export const forCommunity = query({
  args: { communityProfileId: v.id("profiles") },
  handler: async (ctx, { communityProfileId }) => {
    await manager(ctx, communityProfileId);
    // Never offer a blank, saveable layout in place of a temporarily hidden one.
    if (!(await getPublishedCommunity(ctx.db, { communityProfileId }))) return [];
    const rows = await ctx.db
      .query("worldDisplayConnections")
      .withIndex("by_community_enabled", (q) => q.eq("communityProfileId", communityProfileId).eq("enabled", true))
      .take(16);
    return Promise.all(rows.map((row) => editorState(ctx.db, row)));
  },
});

async function unavailablePrint(db: DatabaseReader, channel: Channel, prints: Channel["prints"], subject: string) {
  for (const id of new Set(prints)) {
    if (!id || (await resolvePoster(db, channel, id, subject))) continue;
    const staged = db.normalizeId("worldDisplayPosters", id);
    const record = staged && (await db.get(staged));
    if (record && record.channelId === channel._id && record.state === "ready" && record.subject === subject)
      return { saved: false as const, unavailable: id };
    throw new Error("Unavailable poster");
  }
  return null;
}
export const save = mutation({
  args: {
    channelId: v.id("worldDisplayConnections"),
    expectedVersion: v.number(),
    lineups: v.boolean(),
    shareOnPages: v.boolean(),
    sharePostersOnPages: v.optional(v.boolean()),
    prints: v.array(print),
  },
  handler: async (ctx, args) => {
    const channel = await ctx.db.get(args.channelId);
    if (!channel?.enabled) throw new Error("Connection unavailable");
    const actor = await manager(ctx, channel.communityProfileId);
    if (channel.version !== args.expectedVersion) return { saved: false as const };
    if (args.shareOnPages && (!args.lineups || !channel.mirrorApproved))
      throw new Error("Pages requires approved public lineups");
    if (args.prints.length !== printCount) throw new Error("Invalid print count");
    if (!(await getPublishedCommunity(ctx.db, channel))) throw new Error("Community unavailable");
    const sharePostersOnPages = args.sharePostersOnPages === true;
    if (sharePostersOnPages && (!channel.mirrorApproved || !args.prints.some(Boolean)))
      throw new Error("Pages requires selected posters");
    const unavailable = await unavailablePrint(ctx.db, channel, args.prints, actor.subject.tokenIdentifier);
    if (unavailable) return unavailable;
    await updateSelections(ctx, channel, args.prints);
    const version = channel.version + 1;
    const now = Date.now();
    const selection = { prints: args.prints, shareOnPages: args.shareOnPages, sharePostersOnPages };
    const pagesRefreshJob = await queuePagesRefresh(ctx, channel, { display: channel.display, ...selection });
    await ctx.db.patch(channel._id, { ...selection, lineups: args.lineups, pagesRefreshJob, version, updatedAt: now });
    await ctx.db.insert("communityActionLog", {
      communityProfileId: channel.communityProfileId,
      actorSubject: actor.subject,
      action: "world_display_updated",
      createdAt: now,
      details: {
        targetId: channel._id,
        version: String(version),
        adminModeActivationId: actor.adminModeActivationId ?? null,
      },
    });
    return { saved: true as const, version };
  },
});

async function publicPrograms(db: DatabaseReader, communityProfileId: Id<"profiles">, scheduleMinute?: number) {
  // The route changes the Convex query key once per minute, even in a quiet
  // club. Allow clock skew at the boundary, never a caller-selected archive.
  const current = Math.floor(Date.now() / 60_000);
  const minute = scheduleMinute ?? current;
  if (!Number.isSafeInteger(minute) || Math.abs(minute - current) > 1) throw new Error("Invalid schedule minute");
  const now = minute * 60_000;
  const byDate = dateOnlyEventsEnabled();
  const index = byDate
    ? "by_communityProfileId_publicationState_eventStatus_sortAt"
    : "by_communityProfileId_publicationState_eventStatus_startAt";
  const field = byDate ? "sortAt" : "startAt";
  const [started, future] = await Promise.all([
    db
      .query("events")
      .withIndex(index, (q) =>
        q
          .eq("communityProfileId", communityProfileId)
          .eq("publicationState", "published")
          .eq("eventStatus", "scheduled")
          .lt(field, now),
      )
      .order("desc")
      .take(16),
    db
      .query("events")
      .withIndex(index, (q) =>
        q
          .eq("communityProfileId", communityProfileId)
          .eq("publicationState", "published")
          .eq("eventStatus", "scheduled")
          .gte(field, now),
      )
      .take(32),
  ]);
  const available = (event: Doc<"events">) =>
    event.moderationRemovedAt === undefined &&
    !!event.slug &&
    (event.scheduleKind === "date_only"
      ? byDate && !!event.eventDate && event.sortAt !== undefined
      : event.startAt !== undefined);
  const visibleStarted = started.filter(available);
  const active = visibleStarted.filter((event) => eventSortEndAt(event) >= now);
  const recent = visibleStarted.filter((event) => eventSortEndAt(event) < now).slice(0, 3);
  const visible = [...active, ...future.filter(available), ...recent];
  const events = await Promise.all(visible.slice(0, 32).map((e) => getDisplayLineup(db, e)));
  // Never present a truncated lineup as complete.
  return events.flatMap((e) => (e && e.lineup.length <= 64 ? [e] : []));
}

// Keep each club's work bounded in a separate transaction. Every channel read
// checks its current grant, even when the caller already has a directory.
function visibleChannel(row: Channel | null, mirror: boolean): row is Channel {
  return !!row?.enabled && (!mirror || (row.mirrorApproved && !!(row.shareOnPages || row.sharePostersOnPages)));
}
export const publicSlots = query({
  args: { display: v.string(), mirror: v.boolean() },
  handler: async ({ db }, { display, mirror }) => {
    const rows = await channels(db, display);
    return rows.length ? rows.filter((row) => visibleChannel(row, mirror)).map((row) => row.slot) : null;
  },
});

export const publicChannel = query({
  args: {
    display: v.string(),
    slot: v.number(),
    mirror: v.boolean(),
    part: v.optional(v.union(v.literal("artwork"), v.literal("lineup"))),
    scheduleMinute: v.optional(v.number()),
  },
  handler: async ({ db }, { display, slot, mirror, part, scheduleMinute }) => {
    const row = await db
      .query("worldDisplayConnections")
      .withIndex("by_display_slot", (q) => q.eq("display", display).eq("slot", slot))
      .unique();
    if (!visibleChannel(row, mirror)) return null;
    const club = await getPublishedCommunity(db, row);
    if (!club) return null;
    const events =
      row.lineups && (!mirror || row.shareOnPages) && part !== "artwork"
        ? await publicPrograms(db, club._id, scheduleMinute)
        : [];
    const mirrorArt = row.mirrorApproved && row.sharePostersOnPages === true;
    const prints = await Promise.all(
      row.prints.map(async (id) => {
        if (!id || (mirror && !mirrorArt) || part === "lineup") return null;
        const poster = await resolvePoster(db, row, id);
        if (!poster) return null;
        const { artworkId, eventId, sha256, width, height } = poster;
        return { artworkId, eventId, sha256, width, height };
      }),
    );
    if (!events.length && !prints.some(Boolean)) return null;
    return {
      code: row.code,
      name: club.displayName,
      slot,
      communitySlug: club.slug,
      events,
      prints,
      ...(mirror && mirrorArt ? { mirrorArt: true as const } : {}),
    };
  },
});

// One fixed address per enrolled channel. Never load the club's full calendar,
// poster grants or recordings on an observation read.
export const publicObservation = query({
  args: { display: v.string(), slot: v.number() },
  handler: async ({ db }, { display, slot }) => {
    if (!Number.isInteger(slot) || slot < 1 || slot > slotCount) return null;
    const row = await db.query("worldDisplayConnections")
      .withIndex("by_display_slot", q => q.eq("display", display).eq("slot", slot)).unique();
    if (!row?.enabled || !row.lineups) return null;
    const club = await getPublishedCommunity(db, row);
    if (!club) return null;
    const channel = { version: 1 as const, display, slot, code: row.code, communitySlug: club.slug };
    const current = await observedClubSet(db, club._id);
    return { ...channel, current };
  },
});

async function observedClubSet(db: DatabaseReader, communityProfileId: Id<"profiles">) {
  const programs = await db.query("eventMediaPrograms")
    .withIndex("by_communityProfileId_state", q => q.eq("communityProfileId", communityProfileId).eq("state", "live"))
    .take(2);
  // There is no authoritative choice between two independent club outputs.
  if (programs.length !== 1 || !programs[0].activeSessionId) return null;
  const event = await db.get(programs[0].eventId);
  const now = Date.now();
  if (!event?.watchSurfaceEnabled || event.communityProfileId !== communityProfileId || event.startAt === undefined ||
      !isInScheduledWatchWindow({ ...event, startAt: event.startAt, now })) return null;
  const rows = await getPublicSetRows(db, event);
  if (!rows?.length || rows.length > 64) return null;
  const observed = await observedPublicSet(db, event, rows, now);
  if (!observed) return null;
  const set = rows.find(candidate => candidate.slot._id === observed.setId);
  if (!set) return null;
  const { setId, observedAt, expiresAt } = observed;
  const labels = set.summary.artists.map(artist => artist.label);
  return { eventId: event._id, setId, labels, observedAt, expiresAt };
}
