import { authoredBroadcastInput, resetSlotAssignmentForPerformerChange } from "./_eventBroadcastSources";
import { sanitizeEventDraftInput } from "./_eventInputs";
import { deleteEventSlot, dropReplacedRecordings, setBilling, slotRecordings } from "./_eventSetBilling";
import { eventProfileStreamChoices } from "./_eventPlayback";
import type { Doc, Id } from "./_generated/dataModel";
import type { DatabaseReader, DatabaseWriter } from "./_generated/server";
import { canReadProfile } from "./_profilePermissions";
import { getPublishedPersonBySlug } from "./events.access";
import { optionalValue } from "./events.inputs";

type SlotInput = ReturnType<typeof sanitizeEventDraftInput>["slotLinks"][number];
type SlotPreservation = {
  preserveNonPublic?: boolean;
  preserveAssociationIds?: Id<"eventSlots">[];
  previousEventStartAt?: number;
  storedSlots?: ReadonlyMap<number, Doc<"eventSlots">>;
};

type Booking = { before: Doc<"eventSlots">[]; after: SlotInput[] };

async function ownerBookings(db: DatabaseReader, existing: Doc<"eventSlots">[], slots: SlotInput[]) {
  const bookings = new Map<string, Booking>();
  for (const slot of existing) {
    const key = setBilling(slot);
    const group = bookings.get(key);
    if (group) group.before.push(slot);
    else bookings.set(key, { before: [slot], after: [] });
  }
  const slugs = new Set(slots.flatMap((slot) => slot.personSlug ? [slot.personSlug] : []));
  const ids = new Map(await Promise.all([...slugs].map(async (slug) =>
    [slug, (await getPublishedPersonBySlug(db, slug))._id] as const)));
  for (const slot of slots) {
    const personProfileId = slot.personSlug ? ids.get(slot.personSlug) : undefined;
    bookings.get(setBilling({ personProfileId, displayLabel: slot.displayLabel }))?.after.push(slot);
  }
  return bookings;
}

async function matchRepeatedBookings(
  db: DatabaseReader, { before, after }: Booking, matched: Map<number, Doc<"eventSlots">>,
) {
  const unmatched = [];
  for (const previous of before) {
    const sameStart = after.filter((slot) => slot.startAt === previous.startAt);
    if (sameStart.length === 1 && !before.some((other) => other !== previous && other.startAt === previous.startAt)) {
      matched.set(sameStart[0].position, previous);
    } else {
      unmatched.push(previous);
    }
  }
  if (after.every((slot) => matched.has(slot.position))) return;
  for (const previous of unmatched) {
    const links = await slotRecordings(db, previous);
    if (links.some((link) => link.url || link.paused)) {
      throw new Error("Use the lineup field to reschedule repeated sets with recordings.");
    }
  }
}

// Legacy slotLinks have no row keys. A single booking follows the performer,
// while repeat bookings need a unique start time on both sides.
export async function matchOwnerSlots(db: DatabaseReader, existing: Doc<"eventSlots">[], slots: SlotInput[]) {
  const matched = new Map<number, Doc<"eventSlots">>();
  if (!existing.length || !slots.length) return matched;
  const bookings = await ownerBookings(db, existing, slots);
  for (const group of bookings.values()) {
    const { before, after } = group;
    if (before.length === 1 && after.length === 1) {
      matched.set(after[0].position, before[0]);
    } else if (after.length) {
      await matchRepeatedBookings(db, group, matched);
    }
  }
  return matched;
}

async function slotMatcher(
  db: DatabaseWriter,
  existing: Doc<"eventSlots">[],
  options: SlotPreservation,
  eventStartAt: number | undefined,
) {
  const preserveAssociationIds = new Set(options.preserveAssociationIds);
  const loadedExisting = await Promise.all(
    existing
      .filter((slot) => preserveAssociationIds.has(slot._id))
      .map(async (slot) => ({
        slot,
        profile: slot.personProfileId === undefined ? null : await db.get(slot.personProfileId),
      })),
  );
  const nonPublicExisting =
    options.preserveAssociationIds !== undefined
      ? loadedExisting.filter(
          ({ slot, profile }) =>
            slot.personProfileId !== undefined && (profile === null || !canReadProfile("public", profile)),
        )
      : options.preserveNonPublic === true
        ? (
            await Promise.all(
              existing.map(async (slot) => ({
                slot,
                profile: slot.personProfileId === undefined ? null : await db.get(slot.personProfileId),
              })),
            )
          ).filter(
            ({ slot, profile }) =>
              slot.personProfileId !== undefined && (profile === null || !canReadProfile("public", profile)),
          )
        : [];
  return (slot: SlotInput) =>
    options.storedSlots !== undefined
      ? options.storedSlots.get(slot.position)
      : slot.personSlug === undefined
        ? nonPublicExisting.find(
            ({ slot: existingSlot }) =>
              existingSlot.position === slot.position &&
              existingSlot.startAt - (options.previousEventStartAt ?? eventStartAt!) === slot.startAt - eventStartAt! &&
              (existingSlot.endAt === undefined ? undefined : existingSlot.endAt - existingSlot.startAt) ===
                (slot.endAt === undefined ? undefined : slot.endAt - slot.startAt) &&
              existingSlot.displayLabel === slot.displayLabel &&
              existingSlot.roleLabel === slot.roleLabel,
          )?.slot
        : loadedExisting.find(
            ({ slot: existingSlot, profile }) =>
              existingSlot.position === slot.position && profile?.slug === slot.personSlug,
          )?.slot;
}

async function resolvePerformer(db: DatabaseWriter, slot: SlotInput, preservedSlot: Doc<"eventSlots"> | undefined) {
  const previousProfile =
    preservedSlot?.personProfileId === undefined ? null : await db.get(preservedSlot.personProfileId);
  const samePerson =
    preservedSlot !== undefined &&
    (slot.personSlug === undefined
      ? preservedSlot.personProfileId === undefined ||
        previousProfile === null ||
        !canReadProfile("public", previousProfile)
      : previousProfile?.slug === slot.personSlug);
  const profile =
    slot.personSlug === undefined || samePerson ? undefined : await getPublishedPersonBySlug(db, slot.personSlug);
  const personProfileId = samePerson ? preservedSlot?.personProfileId : profile?._id;
  return { previousProfile, samePerson, profile, personProfileId };
}

function validateSelectedStream(
  slot: SlotInput,
  preservedSlot: Doc<"eventSlots"> | undefined,
  previousProfile: Doc<"profiles"> | null,
  samePerson: boolean,
  profile: Doc<"profiles"> | undefined,
) {
  // An unchanged stored choice may have become unavailable since authoring.
  // Retain it, but validate every new choice against discovery-visible links.
  if (
    slot.selectedStreamId !== undefined &&
    !(samePerson && slot.selectedStreamId === preservedSlot?.selectedStreamId)
  ) {
    const sourceProfile = profile ?? (samePerson ? previousProfile : null);
    if (
      sourceProfile == null ||
      !canReadProfile("public", sourceProfile) ||
      !eventProfileStreamChoices(sourceProfile).some((choice) => choice.streamId === slot.selectedStreamId)
    ) {
      throw new Error("Selected stream must belong to the performer's public streams.");
    }
  }
}

export async function replaceEventSlots(
  db: DatabaseWriter,
  eventId: Id<"events">,
  eventStartAt: number | undefined,
  slots: ReturnType<typeof sanitizeEventDraftInput>["slotLinks"],
  now: number,
  options: SlotPreservation = {},
) {
  const existing = await db
    .query("eventSlots")
    .withIndex("by_eventId", (query) => query.eq("eventId", eventId))
    .collect();
  const preservedSlotFor = await slotMatcher(db, existing, options, eventStartAt);
  const retainedIds = new Set(
    slots.flatMap((slot) => {
      const preservedSlot = preservedSlotFor(slot);
      return preservedSlot === undefined ? [] : [preservedSlot._id];
    }),
  );

  await Promise.all(existing.filter((slot) => !retainedIds.has(slot._id)).map((slot) => deleteEventSlot(db, slot)));

  for (const slot of slots) {
    const preservedSlot = preservedSlotFor(slot);
    const { previousProfile, samePerson, profile, personProfileId } = await resolvePerformer(db, slot, preservedSlot);
    validateSelectedStream(slot, preservedSlot, previousProfile, samePerson, profile);

    // Public API replacement writes have no browser association snapshot. The
    // old position can preserve input only when the resolved performer is equal.
    const previousInputSlot = preservedSlot ?? existing.find((previous) => previous.position === slot.position);
    const broadcastInput = authoredBroadcastInput({
      value: slot.broadcastInput,
      previous: previousInputSlot?.broadcastInput,
      samePerson: previousInputSlot !== undefined && previousInputSlot.personProfileId === personProfileId,
      profile: profile ?? previousProfile,
    });
    if (preservedSlot !== undefined) {
      await dropReplacedRecordings(db, preservedSlot, { ...preservedSlot, personProfileId, displayLabel: slot.displayLabel });
      await resetSlotAssignmentForPerformerChange(
        db,
        preservedSlot,
        { personProfileId, displayLabel: slot.displayLabel },
        now,
      );
      await db.patch(preservedSlot._id, {
        broadcastInput,
        selectedStreamId: slot.selectedStreamId,
        eventStartAt,
        eventSortAt: eventStartAt,
        position: slot.position,
        startAt: slot.startAt,
        endAt: slot.endAt,
        personProfileId,
        displayLabel: slot.displayLabel,
        roleLabel: slot.roleLabel,
        sourceType: options.storedSlots?.has(slot.position) ? preservedSlot.sourceType : "community",
        sourceLabel: slot.sourceLabel,
        sourceUrl: slot.sourceUrl,
        confidence: 1,
        reviewState: "confirmed",
        notes: slot.notes,
        updatedAt: now,
      });
      continue;
    }

    await db.insert("eventSlots", {
      broadcastInput,
      ...optionalValue("selectedStreamId", slot.selectedStreamId),
      eventId,
      eventStartAt,
      eventSortAt: eventStartAt,
      position: slot.position,
      startAt: slot.startAt,
      ...optionalValue("endAt", slot.endAt),
      ...optionalValue("personProfileId", profile?._id),
      displayLabel: slot.displayLabel,
      roleLabel: slot.roleLabel,
      sourceType: "community",
      sourceLabel: slot.sourceLabel,
      ...optionalValue("sourceUrl", slot.sourceUrl),
      confidence: 1,
      reviewState: "confirmed",
      ...optionalValue("notes", slot.notes),
      createdAt: now,
      updatedAt: now,
    });
  }
}
