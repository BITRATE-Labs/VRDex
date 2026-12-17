import type { Doc } from "./_generated/dataModel";
import type { DatabaseReader, DatabaseWriter } from "./_generated/server";

type Billing = Pick<Doc<"eventSlots">, "performers" | "personProfileId" | "displayLabel">;

// A move, a B2B reorder or a spelling correction for a linked performer preserves the recording.
export function setBilling(slot: Billing) {
  const credits = slot.performers ?? [{ personProfileId: slot.personProfileId, label: slot.displayLabel }];
  return JSON.stringify(credits.map(credit =>
    credit.personProfileId ? "person:" + credit.personProfileId : "guest:" + credit.label.trim()
  ).sort());
}

/** A set that was removed or re-cast must stay unlinked if a former artist comes back. */
export async function dropReplacedRecordings(db: DatabaseWriter, slot: Doc<"eventSlots">, next?: Billing) {
  if (next && setBilling(slot) === setBilling(next)) return;
  const links = await slotRecordings(db, slot);
  for (const link of links) {
    if (link.timelineId) await db.delete(link.timelineId);
    await db.delete(link._id);
  }
}

export function slotRecordings(db: DatabaseReader, slot: Doc<"eventSlots">) {
  return db
    .query("eventSetRecordings")
    .withIndex("by_event_slot_artist", (q) => q.eq("eventId", slot.eventId).eq("slotId", slot._id))
    .collect();
}

export async function deleteEventSlot(db: DatabaseWriter, slot: Doc<"eventSlots">) {
  await dropReplacedRecordings(db, slot);
  await db.delete(slot._id);
}
