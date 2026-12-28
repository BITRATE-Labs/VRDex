import { v } from "convex/values";
import { selectaRoomCode } from "../packages/api-contracts/src/selecta-room";
import { activeBrowserSessionSubjectOrNull, requireActiveBrowserSessionSubject } from "./_browserSessionAuthority";
import { requireVerifiedActiveBrowserSession } from "./_claimSession";
import { EVENT_PARTICIPANT_MAX_COUNT } from "./_eventInputs";
import { slotRooms } from "./_eventSetBilling";
import { clearEventRooms, currentLinks, currentRoomCredit, roomDeadline, roomLinks, roomsEnabled, roomWindow } from "./_eventSetRooms";
import { artistOwner, projectEventSets, type SetRow } from "./_eventSets";
import { getEventBySlug, validateEventSlug } from "./_eventSlugs";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { action, internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { identityEmailVerified } from "./_identity";
import { getBrowserAdminMode } from "./adminMode";
import { canUpdateEvent } from "./events.access";
import { publicRooms, SELECTA_DIRECTORY_LIMIT, type ListedRoom } from "./_selecta";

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

async function lineupAccess(ctx: QueryCtx, event: Doc<"events">, actor: Actor) {
  const { userId } = actor;
  const manages = Boolean(await manager(ctx, event, actor));
  const verified = actor.user.email !== undefined && await identityEmailVerified(ctx);
  const grants = verified && !manages ? await ctx.db.query("profileOwners")
    .withIndex("by_userId_state", q => q.eq("userId", userId).eq("state", "active")).take(101) : [];
  // Only a complete inventory can rule out a credit. For larger accounts
  // check each distinct artist on this lineup instead of scanning more grants.
  const candidates = manages || grants.length > 100 ? null : new Set(grants.map(grant => grant.profileId));
  const owners = new Map<Id<"profiles">, ReturnType<typeof artistOwner>>();
  async function canEdit(id: Id<"profiles">) {
    if (!verified || (candidates && !candidates.has(id))) return false;
    const pending = owners.get(id) ?? artistOwner(ctx.db, id);
    owners.set(id, pending);
    const owner = await pending;
    return owner && (manages || owner.userId === userId);
  }
  return { userId, manages, canEdit, hasCandidates: verified && (manages || grants.length > 0) };
}

type Access = Awaited<ReturnType<typeof lineupAccess>>;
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

async function roomEditors(row: SetRow, access?: Access) {
  if (!access?.hasCandidates) return;
  const editors = [];
  for (const { profile, label } of row.summary.artists) {
    if (profile && await access.canEdit(profile.id)) editors.push({ artistId: profile.id, label });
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
    const access = actor ? await lineupAccess(ctx, event, actor) : undefined;
    if (!access?.hasCandidates && !links.length) return null;
    const source = await projectEventSets(ctx.db, event);
    if (!source) return null;
    const rows = await Promise.all(source.rows.map(async row => {
      const setId = row.slot._id;
      const link = links.find(link => link.slotId === setId);
      const controls: RoomControls | undefined = link
        ? await linkedControls(ctx, row, link, access) : await roomEditors(row, access);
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

async function attachTarget(ctx: QueryCtx, args: Credit, actor: Actor) {
  const event = await ctx.db.get(args.eventId);
  const source = event && roomsEnabled(event) ? await projectEventSets(ctx.db, event) : null;
  const row = source?.rows.find(r => r.slot._id === args.setId);
  if (!event || !row || roomWindow(event, row).endAt <= Date.now() || row.slot.updatedAt !== args.expectedSlotUpdatedAt ||
    !row.summary.artists.some(a => a.profile?.id === args.artistId)) return null;
  const owner = await artistOwner(ctx.db, args.artistId);
  if (!owner) return null;
  const self = owner.userId === actor.userId;
  const staff = self ? null : await manager(ctx, event, actor);
  if (!self && !staff) return null;
  // A revoked grant hides the link. It never gives a co-artist permission to replace it.
  if (await slotRooms(ctx.db, event._id, args.setId).first()) return null;
  return { event, ownershipId: owner._id, staff };
}

async function reserveRead(ctx: MutationCtx, limit: number, userId?: Id<"users">) {
  const prior = await ctx.db.query("eventRoomReadLimits").withIndex("by_user", q => q.eq("userId", userId)).unique();
  const now = Date.now();
  if (prior && prior.expiresAt > now) {
    if (prior.attempts >= limit) return false;
    await ctx.db.patch(prior._id, { attempts: prior.attempts + 1 });
    return true;
  }
  if (prior) await ctx.db.delete(prior._id);
  const expiresAt = now + 60_000;
  const id = await ctx.db.insert("eventRoomReadLimits", { userId, attempts: 1, expiresAt });
  await ctx.scheduler.runAt(expiresAt, internal.eventSetRooms.expireReadLimit, { id });
  return true;
}

export const expireReadLimit = internalMutation({
  args: { id: v.id("eventRoomReadLimits") },
  handler: async (ctx, { id }) => {
    const limit = await ctx.db.get(id);
    if (limit && limit.expiresAt <= Date.now()) await ctx.db.delete(id);
  },
});

// Charge both actions before fetch. Even provider failures spend relay quota.
export const prepare = internalMutation({
  args: credit,
  handler: async (ctx, args) => {
    const actor = await requireVerifiedActiveBrowserSession(ctx);
    if (process.env.VRDEX_SELECTA_ROOMS_ENABLED !== "true") return null;
    // Return denials rather than throwing so the actor's attempt commits.
    // Only authorized reads spend the shared directory budget.
    if (!await reserveRead(ctx, 10, actor.userId)) return null;
    const target = await attachTarget(ctx, args, actor);
    if (!target || !await reserveRead(ctx, 45)) return null;
    return target.ownershipId;
  },
});

export const choices = action({
  args: credit,
  handler: async (ctx, args): Promise<Omit<ListedRoom, "listeners">[]> => {
    if (!await ctx.runMutation(internal.eventSetRooms.prepare, args)) throw Error("Room unavailable.");
    const rooms = await publicRooms();
    if (!rooms) throw Error("Room unavailable.");
    return rooms.map(({ id, code, name, dj }) => ({ id, code, name, dj }));
  },
});

export const attach = action({
  args: { ...credit, code: v.string(), expectedId: v.string() },
  handler: async (ctx, { code, expectedId, ...target }): Promise<null> => {
    if (!/^[A-Z0-9]{6}$/i.test(code) || selectaRoomCode(expectedId) !== code.toUpperCase()) throw Error("Invalid room.");
    const ownershipId = await ctx.runMutation(internal.eventSetRooms.prepare, target);
    if (!ownershipId) throw Error("Room unavailable.");
    const room = (await publicRooms())?.find(r => r.id === expectedId);
    if (!room) throw Error("Room unavailable.");
    return ctx.runMutation(internal.eventSetRooms.save, { ...target, ownershipId, roomId: room.id });
  },
});

export const save = internalMutation({
  args: { ...credit, ownershipId: v.id("profileOwners"), roomId: v.string() },
  handler: async (ctx, args) => {
    // Recheck the credit, actor and grant in the write transaction after the network round trip.
    const target = await attachTarget(ctx, args, await requireVerifiedActiveBrowserSession(ctx));
    if (!target) throw Error("Room unavailable.");
    const { event, ownershipId, staff } = target;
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
    if (process.env.VRDEX_SELECTA_ROOMS_ENABLED !== "true" || publicIds.length > SELECTA_DIRECTORY_LIMIT) return [];
    const valid = validateEventSlug(slug);
    const event = valid.ok ? await getEventBySlug(db, valid.slug) : null;
    // Anonymous status checks on unlinked events only need indexed reads.
    if (!event || !roomsEnabled(event) || !await roomLinks(db, event._id).first()) return [];
    const source = await projectEventSets(db, event);
    if (!source) return [];
    const links = await currentLinks(db, event, source.rows);
    return links.map(({ ref, setId, roomId, endAt }) => ({ ref, setId, endAt, index: publicIds.indexOf(roomId) }));
  },
});
