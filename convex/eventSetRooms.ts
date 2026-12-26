import { v } from "convex/values";
import { activeBrowserSessionSubjectOrNull, requireActiveBrowserSessionSubject } from "./_browserSessionAuthority";
import { requireVerifiedActiveBrowserSession } from "./_claimSession";
import { EVENT_PARTICIPANT_MAX_COUNT } from "./_eventInputs";
import { slotRooms } from "./_eventSetBilling";
import { clearEventRooms, currentLinks, currentRoomCredit, roomDeadline, roomLinks, roomsEnabled, roomWindow } from "./_eventSetRooms";
import { artistOwner, findEventSets, projectEventSets, type SetRow } from "./_eventSets";
import { getEventBySlug } from "./_eventSlugs";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { action, internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { identityEmailVerified } from "./_identity";
import { getBrowserAdminMode } from "./adminMode";
import { canUpdateEvent } from "./events.access";
import { publicRooms, type ListedRoom } from "./_selecta";

type Actor = NonNullable<Awaited<ReturnType<typeof activeBrowserSessionSubjectOrNull>>>;
async function manager(ctx: QueryCtx, event: Doc<"events">, actor: Actor) {
  const activation = await getBrowserAdminMode(ctx, actor.userId);
  if (!await canUpdateEvent(ctx.db, event, actor.subject, actor.userId, Boolean(activation))) return null;
  return { actorSubject: actor.subject, adminModeActivationId: activation?._id ?? null };
}

async function logStaffAction(
  ctx: MutationCtx, staff: Awaited<ReturnType<typeof manager>>, event: Doc<"events"> | null,
  action: "set_room_attached" | "set_room_removed", targetId: Id<"eventSetRooms">, slotId: Id<"eventSlots">,
) {
  if (!staff || !event?.communityProfileId) return;
  await ctx.db.insert("communityActionLog", {
    communityProfileId: event.communityProfileId, actorSubject: staff.actorSubject, action, createdAt: Date.now(),
    details: { targetId, slotId, eventId: event._id, adminModeActivationId: staff.adminModeActivationId },
  });
}

async function holdsGrant(ctx: QueryCtx, link: Doc<"eventSetRooms">, userId: Id<"users">) {
  const owner = await ctx.db.get(link.ownershipId);
  return owner?.state === "active" && owner.profileId === link.artistId && owner.userId === userId;
}

type Access = { userId: Id<"users">; manages: boolean; verified: boolean };
type RoomControls = {
  ref?: Id<"eventSetRooms">;
  removalRef?: Id<"eventSetRooms">;
  editors: { artistId: Id<"profiles">; label: string }[];
  expectedSlotUpdatedAt?: number;
};

async function linkedControls(ctx: QueryCtx, row: SetRow, link: Doc<"eventSetRooms">, access?: Access) {
  const remove = access && (access.manages || await holdsGrant(ctx, link, access.userId));
  const current = await currentRoomCredit(ctx.db, row, link);
  if (!current && !remove) return;
  return { ref: current ? link._id : undefined, removalRef: remove ? link._id : undefined, editors: [] };
}

async function roomEditors(ctx: QueryCtx, row: SetRow, access?: Access) {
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
      userId: actor.userId, manages: Boolean(await manager(ctx, event, actor)),
      verified: actor.user.email !== undefined && await identityEmailVerified(ctx),
    } : undefined;
    const rows = await Promise.all(source.rows.map(async row => {
      const setId = row.slot._id;
      const link = links.find(link => link.slotId === setId);
      const controls: RoomControls | undefined = link
        ? await linkedControls(ctx, row, link, access) : await roomEditors(ctx, row, access);
      return controls ? { setId, ...roomWindow(event, row), ...controls } : null;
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
  if (!event || !row || roomWindow(event, row).endAt <= Date.now() || row.slot.updatedAt !== args.expectedSlotUpdatedAt ||
    !row.summary.artists.some(a => a.profile?.id === args.artistId)) throw Error("Set unavailable or changed.");
  const owner = await artistOwner(ctx.db, args.artistId);
  if (!owner) throw Error("Room access required.");
  const self = owner.userId === actor.userId;
  const staff = self ? null : await manager(ctx, event, actor);
  if (!self && !staff) throw Error("Room access required.");
  // A revoked grant hides the link. It never gives a co-artist permission to replace it.
  if (await slotRooms(ctx.db, event._id, args.setId).first()) throw Error("Room already attached.");
  return { event, ownershipId: owner._id, staff };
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
    const { event, ownershipId, staff } = await attachTarget(ctx, args);
    if (ownershipId !== args.ownershipId) throw Error("Artist ownership changed.");
    const eventId = event._id;
    if (!await roomLinks(ctx.db, eventId).first()) {
      await ctx.scheduler.runAt(roomDeadline(event), internal.eventSetRooms.expire, { eventId });
    }
    const ref = await ctx.db.insert("eventSetRooms", {
      eventId, slotId: args.setId, artistId: args.artistId, ownershipId, roomId: args.roomId,
    });
    await logStaffAction(ctx, staff, event, "set_room_attached", ref, args.setId);
    return null;
  },
});

export const remove = mutation({
  args: { ref: v.id("eventSetRooms") },
  handler: async (ctx, { ref }) => {
    const actor = await requireActiveBrowserSessionSubject(ctx);
    const link = await ctx.db.get(ref);
    if (!link) throw Error("Room unavailable.");
    const self = await holdsGrant(ctx, link, actor.userId);
    const event = await ctx.db.get(link.eventId);
    const staff = !self && event ? await manager(ctx, event, actor) : null;
    if (!self && !staff) throw Error("Room unavailable.");
    await ctx.db.delete(ref);
    await logStaffAction(ctx, staff, event, "set_room_removed", ref, link.slotId);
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

// Only the web server may supply the current directory. Never return a saved
// ID, even internally: match it to a position in that verified list instead.
export const linked = internalQuery({
  args: { slug: v.string(), publicIds: v.array(v.string()) },
  handler: async ({ db }, { slug, publicIds }) => {
    if (process.env.VRDEX_SELECTA_ROOMS_ENABLED !== "true" || publicIds.length > 100) return [];
    const source = await findEventSets(db, slug);
    if (!source) return [];
    const links = await currentLinks(db, source.event, source.rows);
    return links.map(({ ref, setId, roomId, endAt }) => ({ ref, setId, endAt, index: publicIds.indexOf(roomId) }));
  },
});
