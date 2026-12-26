import { EVENT_PARTICIPANT_MAX_COUNT } from "./_eventInputs";
import { timedEventRuntimeEndAt } from "./_eventRuntime";
import { artistOwner, type SetRow } from "./_eventSets";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { DatabaseReader, MutationCtx } from "./_generated/server";

export function roomDeadline(event: Doc<"events">) {
  if (event.eventStatus !== "scheduled" || event.scheduleKind === "date_only" || event.startAt === undefined) return 0;
  return timedEventRuntimeEndAt({ startAt: event.startAt, endAt: event.endAt });
}

export function roomsEnabled(event: Doc<"events">) {
  return process.env.VRDEX_SELECTA_ROOMS_ENABLED === "true" && roomDeadline(event) > Date.now();
}

export function roomLinks(db: DatabaseReader, eventId: Id<"events">) {
  return db.query("eventSetRooms").withIndex("by_event_slot", q => q.eq("eventId", eventId));
}

// Public queries only expose opaque attachment references. A saved room ID
// might have become private since attachment. Only an action can recheck it.
export type RoomHints = { roomRefs?: Id<"eventSetRooms">[] };
export async function roomHints(db: DatabaseReader, event: Doc<"events">, rows: SetRow[]): Promise<RoomHints> {
  if (!roomsEnabled(event)) return {};
  const links = await roomLinks(db, event._id).take(EVENT_PARTICIPANT_MAX_COUNT);
  const roomRefs = links.filter(link => rows.some(row => row.slot._id === link.slotId)).map(link => link._id);
  return roomRefs.length ? { roomRefs } : {};
}

export async function currentRoomCredit(db: DatabaseReader, row: SetRow, link: Doc<"eventSetRooms">) {
  if (row.slot._id !== link.slotId || row.slot.eventId !== link.eventId ||
    !row.summary.artists.some(a => a.profile?.id === link.artistId)) return false;
  return (await artistOwner(db, link.artistId))?._id === link.ownershipId;
}

export async function clearEventRooms(ctx: MutationCtx, eventId: Id<"events">) {
  for (const link of await roomLinks(ctx.db, eventId).collect()) await ctx.db.delete(link._id);
}

// A pending job follows an extension. Move cleanup forward on a shorter night.
// Never revive expired links if a host reschedules before a delayed job runs.
export async function reconcileRoomLifetime(ctx: MutationCtx, before: Doc<"events">, after: Doc<"events">) {
  const previous = roomDeadline(before), deadline = roomDeadline(after);
  if (deadline === previous) return;
  if (Math.min(previous, deadline) <= Date.now()) return clearEventRooms(ctx, after._id);
  if (deadline < previous && await roomLinks(ctx.db, after._id).first()) {
    await ctx.scheduler.runAt(deadline, internal.eventSetRooms.expire, { eventId: after._id });
  }
}
