import {
  EventIntakeUpdatePatchSchema,
  canonicalIntakeValue,
  eventIntakeUpdatePatchValidator,
  userHasCommunityPermission,
} from "./_eventConnectors";
import { normalizeIntakePublication } from "./_eventContributionPreflight";
import type { EventDraftUpdateInput } from "./_eventInputs";
import { eventLineupPersonIds } from "./_eventLineup";
import { requireDateOnlyEventsEnabled } from "./_eventSchedule";
import { getEventBySlug } from "./_eventSlugs";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, type DatabaseReader, type MutationCtx } from "./_generated/server";
import { correctionFields } from "./eventCorrections";
import { applyOwnerEventUpdate } from "./events.owner";
import { ConvexError, v } from "convex/values";

const STAFF_SCHEDULE_KEYS = ["eventDate", "timeTba", "timezone", "start"] as const;

// Both validation steps run before any write, so a caller may catch INVALID_EVENT_PATCH and continue its mutation.
export function validStaffPatch<T>(validate: () => T): T {
  try {
    return validate();
  } catch (error) {
    throw new ConvexError({
      code: "INVALID_EVENT_PATCH",
      message: error instanceof Error ? error.message : String(error),
    });
  }
}

// Field-level: only the patch keys that differ from the canonical record reach the owner update path.
export async function patchCommunityEventFieldsAsStaffRecord(
  ctx: MutationCtx,
  args: {
    actorUserId: Id<"users">;
    slug: string;
    expectedUpdatedAt: number;
    patch: unknown;
    preserveUnchangedLineup?: boolean;
  },
  adminMode = false,
): Promise<{ eventId: Id<"events">; updatedAt: number; changed: boolean }> {
  const { db } = ctx;
  const event = await getEventBySlug(db, args.slug);
  const community = event?.communityProfileId === undefined ? null : await db.get(event.communityProfileId);
  if (event === null || community === null) throw new ConvexError({ code: "EVENT_NOT_FOUND" });
  if (
    !adminMode &&
    !(await userHasCommunityPermission(db, community._id, args.actorUserId, ["manage_events", "manage_integrations"]))
  ) {
    throw new ConvexError({ code: "EVENT_STAFF_REQUIRED" });
  }
  if (args.expectedUpdatedAt !== event.updatedAt) throw new ConvexError({ code: "VERSION_CONFLICT" });
  const parsed = validStaffPatch(() => EventIntakeUpdatePatchSchema.parse(args.patch));
  const current = await correctionFields(db, event);
  const same = (key: keyof typeof parsed) =>
    JSON.stringify(canonicalIntakeValue(key === "timeTba" ? (parsed.timeTba ?? false) : parsed[key])) ===
    JSON.stringify(canonicalIntakeValue(current[key]));
  const patch = Object.fromEntries(
    Object.entries(parsed).filter(([key]) => !same(key as keyof typeof parsed)),
  ) as typeof parsed;

  if (Object.keys(patch).length === 0) return { eventId: event._id, updatedAt: event.updatedAt, changed: false };

  const update = staffScheduleUpdate(patch, current, community, event);
  applyStaffDetails(update, patch);
  if (Object.keys(update).length === 0) return { eventId: event._id, updatedAt: event.updatedAt, changed: false };

  const retained =
    args.preserveUnchangedLineup && patch.lineup ? await retainedStaffLineup(db, event, current, patch.lineup) : {};
  await applyOwnerEventUpdate(ctx, event, update, {
    kind: "staff",
    actorUserId: args.actorUserId,
    ...retained,
    preserveLineupConfirmation: args.preserveUnchangedLineup,
  });
  const stored = (await db.get(event._id))!;
  return { eventId: event._id, updatedAt: stored.updatedAt, changed: true };
}

export const patchCommunityEventFieldsAsStaff = internalMutation({
  args: {
    actorUserId: v.id("users"),
    slug: v.string(),
    expectedUpdatedAt: v.number(),
    patch: eventIntakeUpdatePatchValidator,
  },
  handler: (ctx, args) => patchCommunityEventFieldsAsStaffRecord(ctx, args),
});

type StaffPatch = ReturnType<typeof EventIntakeUpdatePatchSchema.parse>;
type CurrentFields = Awaited<ReturnType<typeof correctionFields>>;

function staffScheduleUpdate(
  patch: StaffPatch,
  current: CurrentFields,
  community: Doc<"profiles">,
  event: Doc<"events">,
) {
  const has = (key: keyof StaffPatch) => Object.prototype.hasOwnProperty.call(patch, key);
  const touchesSchedule = STAFF_SCHEDULE_KEYS.some(has);
  const touchesTimes = touchesSchedule || has("end") || has("doors");
  const update: EventDraftUpdateInput = {};
  if (touchesTimes || has("lineup")) {
    // Normalize the schedule subset only: unrelated legacy data (doors, unlabeled lineup) must not block the patch.
    const dateOnly = has("timeTba") ? patch.timeTba === true : current.timeTba === true;
    const n = validStaffPatch(() => {
      const normalized = normalizeIntakePublication({
        communitySlug: community.slug,
        title: patch.title ?? current.title,
        eventDate: current.eventDate,
        timeTba: current.timeTba,
        timezone: current.timezone,
        ...(dateOnly
          ? {}
          : { start: current.start, ...(touchesTimes ? { end: current.end, doors: current.doors } : {}) }),
        ...Object.fromEntries(
          [...STAFF_SCHEDULE_KEYS, "end", "doors", "lineup"]
            .filter((key) => has(key as keyof StaffPatch))
            .map((key) => [key, patch[key as keyof StaffPatch]]),
        ),
      });
      // applyOwnerEventUpdate applies the same gate; checking it here first lets a caller catch it as INVALID_EVENT_PATCH.
      if (normalized.schedule.scheduleKind === "date_only" && event.scheduleKind !== "date_only")
        requireDateOnlyEventsEnabled();
      return normalized;
    });
    if (touchesSchedule) {
      Object.assign(
        update,
        n.schedule.scheduleKind === "date_only"
          ? { scheduleKind: "date_only", eventDate: n.schedule.eventDate, timezone: null }
          : {
              scheduleKind: "timed",
              eventDate: n.schedule.eventDate,
              startAt: n.schedule.startAt,
              timezone: n.fields.timezone,
            },
      );
    }
    if (touchesSchedule || has("end")) update.endAt = n.endAt ?? null;
    if (touchesSchedule || has("doors")) update.doorsOpenAt = n.doorsOpenAt ?? null;
    if (has("lineup")) {
      update.lineup = n.lineup;
      update.sharedLineup = patch.sharedLineup;
    }
  }
  return update;
}

function applyStaffDetails(update: EventDraftUpdateInput, patch: StaffPatch) {
  const has = (key: keyof StaffPatch) => Object.prototype.hasOwnProperty.call(patch, key);
  if (patch.title) update.title = patch.title;
  if (has("venueLabel")) update.venueLabel = patch.venueLabel ?? "";
  if (has("summary")) update.summary = patch.summary || null;
  if (has("sourceUrl")) update.sourceUrl = patch.sourceUrl || null;
  if (has("worldSlug")) update.worldSlug = patch.worldSlug || null;
}

async function retainedStaffLineup(
  db: DatabaseReader,
  event: Doc<"events">,
  current: CurrentFields,
  lineup: NonNullable<StaffPatch["lineup"]>,
) {
  const previousRows = new Map(current.lineup?.map((row) => [row.clientKey, row]));
  const retained = lineup.filter((row) => {
    const old = previousRows.get(row.clientKey);
    if (!old) return false;
    // A changed shared row may carry opaque credits from this exact event version.
    // The lineup writer scopes each retained token back to its original stored row.
    const previousKeys = new Set(old.performers?.map((person) => person.previousCreditKey) ?? [old.previousCreditKey]);
    if (row.performers?.some((person) => person.previousCreditKey && previousKeys.has(person.previousCreditKey)))
      return true;
    return (
      old.performerLabel === row.performerLabel &&
      old.personSlug === row.personSlug &&
      JSON.stringify(canonicalIntakeValue(old.performers)) === JSON.stringify(canonicalIntakeValue(row.performers))
    );
  });
  const keys = new Set(retained.map((row) => row.clientKey));
  const slots = await db
    .query("eventSlots")
    .withIndex("by_eventId", (q) => q.eq("eventId", event._id))
    .collect();
  const untimed = await db
    .query("eventLineupEntries")
    .withIndex("by_eventId_position", (q) => q.eq("eventId", event._id))
    .collect();
  const preserveSlotAssociationIds = slots.filter((row) => keys.has(row.clientKey ?? row._id)).map((row) => row._id);
  const retainedPeople = new Set(
    [
      ...slots.filter((row) => keys.has(row.clientKey ?? row._id)),
      ...untimed.filter((row) => keys.has(row.clientKey)),
    ].flatMap(eventLineupPersonIds),
  );
  const participants = await db
    .query("eventParticipants")
    .withIndex("by_eventId", (q) => q.eq("eventId", event._id))
    .collect();
  const preserveParticipantAssociationIds = participants
    .filter((row) => keys.has(row._id) || retainedPeople.has(row.personProfileId))
    .map((row) => row._id);
  const representedPeople = new Set([...slots, ...untimed].flatMap(eventLineupPersonIds));
  const retainedLineupAssociations = {
    participantIds: participants.filter((row) => !representedPeople.has(row.personProfileId)).map((row) => row._id),
    slotIds: [],
  };
  return { preserveSlotAssociationIds, preserveParticipantAssociationIds, retainedLineupAssociations };
}
