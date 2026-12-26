import { v } from "convex/values";
import { activeBrowserSessionSubjectOrNull, requireActiveBrowserSessionSubject } from "./_browserSessionAuthority";
import { requireVerifiedActiveBrowserSession } from "./_claimSession";
import { EVENT_PARTICIPANT_MAX_COUNT } from "./_eventInputs";
import { slotRoom } from "./_eventSetBilling";
import { clearEventRooms, currentRoomCredit, roomDeadline, roomLinks, roomsEnabled } from "./_eventSetRooms";
import { artistOwner, findEventSets, projectEventSets, type SetRow } from "./_eventSets";
import { getEventBySlug } from "./_eventSlugs";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { action, internalMutation, internalQuery, mutation, query, type QueryCtx } from "./_generated/server";
import { identityEmailVerified } from "./_identity";
import { getBrowserAdminMode } from "./adminMode";
import { canUpdateEvent } from "./events.access";
import { publicRooms, type ListedRoom } from "./_selecta";

type Actor = NonNullable<Awaited<ReturnType<typeof activeBrowserSessionSubjectOrNull>>>;
async function manager(ctx: QueryCtx, event: Doc<"events">, actor: Actor) {
  const activation = await getBrowserAdminMode(ctx, actor.userId);
  return canUpdateEvent(ctx.db, event, actor.subject, actor.userId, Boolean(activation));
}

type Access = { userId: Id<"users">; manages: boolean; verified: boolean };
async function roomControls(ctx: QueryCtx, row: SetRow, link: Doc<"eventSetRooms"> | undefined, access?: Access) {
  if (link && await currentRoomCredit(ctx.db, row, link)) {
    const self = access && (await ctx.db.get(link.ownershipId))?.userId === access.userId;
    return { ref: link._id, remove: !!(self || access?.manages), editors: [] };
  }
  if (!access?.verified) return;
  const editors = [];
  for (const { profile, label } of row.summary.artists) {
    if (!profile) continue;
    const owner = await artistOwner(ctx.db, profile.id);
    if (owner && (access.manages || owner.userId === access.userId)) editors.push({ artistId: profile.id, label });
  }
  if (editors.length) return { editors, expectedSlotUpdatedAt: row.slot.updatedAt };
}

export const forLineup = query({
  args: { slug: v.string() },
  handler: async (ctx, { slug }) => {
    if (process.env.VRDEX_SELECTA_ROOMS_ENABLED !== "true") return null;
    const event = await getEventBySlug(ctx.db, slug);
    if (!event || !roomsEnabled(event)) return null;
    const actor = await activeBrowserSessionSubjectOrNull(ctx);
    const links = await roomLinks(ctx.db, event._id).take(EVENT_PARTICIPANT_MAX_COUNT);
    if (!actor && !links.length) return null;
    const source = await projectEventSets(ctx.db, event);
    if (!source) return null;
    const access = actor ? {
      userId: actor.userId, manages: await manager(ctx, event, actor),
      verified: actor.user.email !== undefined && await identityEmailVerified(ctx),
    } : undefined;
    const rows = await Promise.all(source.rows.map(async row => {
      const setId = row.slot._id;
      const controls = await roomControls(ctx, row, links.find(link => link.slotId === setId), access);
      return controls ? { setId, ...controls } : null;
    }));
    return { eventId: event._id, endAt: roomDeadline(event), rows: rows.filter(row => row !== null) };
  },
});

const credit = {
  eventId: v.id("events"), setId: v.id("eventSlots"), artistId: v.id("profiles"), expectedSlotUpdatedAt: v.number(),
};

type Credit = {
  eventId: Id<"events">; setId: Id<"eventSlots">; artistId: Id<"profiles">; expectedSlotUpdatedAt: number;
};

async function attachTarget(ctx: QueryCtx, args: Credit) {
  const actor = await requireVerifiedActiveBrowserSession(ctx);
  const event = await ctx.db.get(args.eventId);
  const source = event && roomsEnabled(event) ? await projectEventSets(ctx.db, event) : null;
  const row = source?.rows.find(r => r.slot._id === args.setId);
  if (!event || !row || row.slot.updatedAt !== args.expectedSlotUpdatedAt ||
    !row.summary.artists.some(a => a.profile?.id === args.artistId)) throw Error("Set unavailable or changed.");
  const owner = await artistOwner(ctx.db, args.artistId);
  if (!owner || (owner.userId !== actor.userId && !await manager(ctx, event, actor))) throw Error("Room access required.");
  const previous = await slotRoom(ctx.db, event._id, args.setId);
  if (previous && await currentRoomCredit(ctx.db, row, previous)) throw Error("Room already attached.");
  return { event, ownershipId: owner._id, previous };
}

export const prepare = internalQuery({
  args: credit,
  handler: async (ctx, args) => (await attachTarget(ctx, args)).ownershipId,
});

export const choices = action({
  args: credit,
  handler: async (ctx, args): Promise<ListedRoom[]> => {
    await ctx.runQuery(internal.eventSetRooms.prepare, args);
    return publicRooms();
  },
});

export const attach = action({
  args: { ...credit, code: v.string(), expectedId: v.string() },
  handler: async (ctx, { code, expectedId, ...target }): Promise<null> => {
    if (!/^[A-F0-9]{6}$/i.test(code) || !/^[a-f0-9]{64}$/.test(expectedId)) throw Error("Invalid room.");
    const ownershipId = await ctx.runQuery(internal.eventSetRooms.prepare, target);
    const room = (await publicRooms()).find(r => r.code === code.toUpperCase());
    if (!room || room.id !== expectedId) throw Error("Room unavailable.");
    return ctx.runMutation(internal.eventSetRooms.save, { ...target, ownershipId, roomId: room.id });
  },
});

export const save = internalMutation({
  args: { ...credit, ownershipId: v.id("profileOwners"), roomId: v.string() },
  handler: async (ctx, args) => {
    // Recheck the credit, actor and grant in the write transaction after the network round trip.
    const { event, ownershipId, previous } = await attachTarget(ctx, args);
    if (ownershipId !== args.ownershipId) throw Error("Artist ownership changed.");
    if (previous) await ctx.db.delete(previous._id);
    const eventId = event._id;
    if (!await roomLinks(ctx.db, eventId).first()) {
      await ctx.scheduler.runAt(roomDeadline(event), internal.eventSetRooms.expire, { eventId });
    }
    await ctx.db.insert("eventSetRooms", {
      eventId, slotId: args.setId, artistId: args.artistId, ownershipId, roomId: args.roomId,
    });
    return null;
  },
});

export const remove = mutation({
  args: { ref: v.id("eventSetRooms") },
  handler: async (ctx, { ref }) => {
    const actor = await requireActiveBrowserSessionSubject(ctx);
    const link = await ctx.db.get(ref);
    if (!link) throw Error("Room unavailable.");
    const owner = await ctx.db.get(link.ownershipId);
    const self = owner?.state === "active" && owner.profileId === link.artistId && owner.userId === actor.userId;
    const event = await ctx.db.get(link.eventId);
    if (!self && !(event && await manager(ctx, event, actor))) throw Error("Room unavailable.");
    await ctx.db.delete(ref);
  },
});

export const expire = internalMutation({
  args: { eventId: v.id("events") },
  handler: async (ctx, { eventId }) => {
    const event = await ctx.db.get(eventId);
    if (!event || roomDeadline(event) <= Date.now()) return clearEventRooms(ctx, eventId);
    if (await roomLinks(ctx.db, eventId).first()) {
      await ctx.scheduler.runAt(roomDeadline(event), internal.eventSetRooms.expire, { eventId });
    }
  },
});

export const linked = internalQuery({
  args: { slug: v.string() },
  handler: async ({ db }, { slug }) => {
    const source = await findEventSets(db, slug);
    if (!source || !roomsEnabled(source.event)) return [];
    const links = await roomLinks(db, source.event._id).take(EVENT_PARTICIPANT_MAX_COUNT);
    const entries = [];
    for (const link of links) {
      const row = source.rows.find(r => r.slot._id === link.slotId);
      if (row && await currentRoomCredit(db, row, link)) entries.push({
        ref: link._id, setId: link.slotId, roomId: link.roomId, endAt: roomDeadline(source.event),
      });
    }
    return entries;
  },
});

type Listing = ListedRoom & { ref: Id<"eventSetRooms">; setId: Id<"eventSlots">; expiresAt: number };
// One directory read for the whole event. Never return the saved ID on a miss.
export const live = action({
  args: { slug: v.string() },
  handler: async (ctx, args): Promise<Listing[]> => {
    if (process.env.VRDEX_SELECTA_ROOMS_ENABLED !== "true") return [];
    const targets = await ctx.runQuery(internal.eventSetRooms.linked, args);
    if (!targets.length) return [];
    const expires = Date.now() + 15_000;
    const rooms = await publicRooms();
    if (!rooms.length) return [];
    const result: Listing[] = [];
    for (const { ref, setId, roomId, endAt } of await ctx.runQuery(internal.eventSetRooms.linked, args)) {
      const room = rooms.find(r => r.id === roomId);
      const expiresAt = Math.min(endAt, expires);
      if (room && targets.some(t => t.ref === ref) && expiresAt > Date.now()) result.push({ ...room, ref, setId, expiresAt });
    }
    return result;
  },
});
