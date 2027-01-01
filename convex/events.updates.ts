import { syncClubEventOperations } from "./_clubOperationEvents";
import { eventContributionFingerprint } from "./_eventContributionPreflight";
import { contributorStaffLock } from "./_eventContributorLock";
import type { EventOwnerDraftInput, SanitizedEventOwnerDraftInput } from "./_eventInputs";
import { authoredLineup, replaceEventLineup } from "./_eventLineup";
import { eventPathForSlugs } from "./_eventPaths";
import { eventDateForInstant, normalizeEventSchedule } from "./_eventSchedule";
import { recordOccurrenceOverrides } from "./_eventSeries";
import { enqueueEventSync } from "./_eventSync";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { DatabaseWriter, MutationCtx } from "./_generated/server";
import { reindexEventSearchDocument } from "./_searchDocuments";
import {
  eventSearchAssociations,
  linkedPublishedEventWorld,
  participantLinksWithSlotPerformers,
  replaceEventParticipants,
  replaceEventWorldLink,
  retireConfirmedEventInstanceAssociations,
  syncPreservedEventAssociations,
} from "./events.associations";
import { reconcileEventMediaScheduleChange } from "./events.commands";
import { deleteEventSlot } from "./_eventSetBilling";
import { reconcileRoomLifetime } from "./_eventSetRooms";
import { moveUnusedDraftProgram } from "./events.program";
import { matchOwnerSlots, replaceEventSlots } from "./events.slots";
import { ConvexError } from "convex/values";

type CommunityEventUpdate = {
  event: Doc<"events">;
  input: SanitizedEventOwnerDraftInput;
  community: Doc<"profiles">;
  world?: Doc<"worlds">;
  publicationState?: Doc<"events">["publicationState"];
  preserveNonPublicAssociations?: boolean;
  preserveCommunityName?: boolean;
  preserveParticipantAssociationIds?: Id<"eventParticipants">[];
  preserveSlotAssociationIds?: Id<"eventSlots">[];
  ownerApiLineup?: boolean;
  storedSlots?: ReadonlyMap<number, Doc<"eventSlots">>;
  preserveWorldAssociationIds?: Id<"eventWorlds">[];
  preserveLineupConfirmation?: boolean;
  retainedLineupAssociations?: { participantIds: Id<"eventParticipants">[]; slotIds: Id<"eventSlots">[] };
  updateFields?: ReadonlySet<keyof EventOwnerDraftInput>;
};

type ShouldUpdate = (field: keyof EventOwnerDraftInput) => boolean;

export async function updateCommunityEventRecord(ctx: MutationCtx, options: CommunityEventUpdate) {
  const { db } = ctx;
  const { community, event, input, updateFields } = options;
  const now = Math.max(Date.now(), event.updatedAt + 1);
  const shouldUpdate = (field: keyof EventOwnerDraftInput) => updateFields === undefined || updateFields.has(field);
  if (event.moderationRemovedAt !== undefined) throw new ConvexError({ code: "REMOVED_EVENT" });
  const slug = event.slug;

  if (slug === undefined) {
    throw new Error("Event URL code is missing.");
  }

  const schedule =
    input.scheduleKind === "date_only"
      ? { ...normalizeEventSchedule({ kind: "date_only", date: input.eventDate! }), startAt: undefined }
      : normalizeEventSchedule({
          kind: "timed",
          startAt: input.startAt!,
          date: eventDateForInstant(input.startAt!, input.timezone),
          timeZone: input.timezone,
        });

  if (community._id !== event.communityProfileId) {
    const confirmed = await db
      .query("eventInstanceAssociations")
      .withIndex("by_eventId_state", (query) => query.eq("eventId", event._id).eq("state", "confirmed"))
      .first();
    if (confirmed) {
      throw new Error("You do not have permission to move this event to another community.");
    }
    await moveUnusedDraftProgram(db, event, community._id, now);
  }
  const previousWorldSlug =
    event.seriesId === undefined ? undefined : (await linkedPublishedEventWorld(db, event._id))?.slug;
  await db.patch(event._id, eventRecordPatch(options, schedule, shouldUpdate, now));
  const updatedEvent = await db.get(event._id);
  if (updatedEvent === null) {
    throw new Error("Event update did not persist.");
  }
  await reconcileUpdatedSchedule(ctx, event, updatedEvent, now);
  await updateAssociations(db, options, updatedEvent, shouldUpdate, previousWorldSlug, schedule.scheduleKind, now);

  const { world: indexedWorld, roleLabels } = await eventSearchAssociations(db, updatedEvent);
  await reindexEventSearchDocument(db, updatedEvent, { community, world: indexedWorld, roleLabels }, now);
  await enqueueEventSync(db, ctx.scheduler, event._id, "upsert", event);

  return {
    eventId: event._id,
    slug,
    eventPath: eventPathForSlugs(community.slug, slug),
  };
}

function eventRecordPatch(
  options: CommunityEventUpdate,
  schedule: ReturnType<typeof normalizeEventSchedule>,
  shouldUpdate: ShouldUpdate,
  now: number,
) {
  const { community, event, input, preserveCommunityName, publicationState } = options;
  return {
    title: input.title,
    sortTitle: input.sortTitle,
    ...schedule,
    ...(event.contributionFingerprint === undefined
      ? {}
      : { contributionFingerprint: eventContributionFingerprint(community._id, schedule.eventDate, input.title) }),
    ...(shouldUpdate("venueLabel") ? { venueLabel: input.venueLabel } : {}),
    ...eventTimingPatch(schedule.scheduleKind, input, shouldUpdate),
    communityProfileId: community?._id,
    communityName:
      preserveCommunityName === true && community !== undefined && community._id === event.communityProfileId
        ? event.communityName
        : community?.displayName,
    ...eventDescriptionPatch(input, shouldUpdate),
    ...(publicationState === undefined
      ? {}
      : {
          publicationState,
          ...(publicationState === "published"
            ? { publishedAt: event.publishedAt ?? now, seriesRetiredAt: undefined }
            : {}),
        }),
    updatedAt: now,
    // A series stays inside its community, so a moved night stops being one of its occurrences.
    ...(community._id === event.communityProfileId
      ? {}
      : { seriesId: undefined, occurrenceDate: undefined, overrides: undefined, seriesRetiredAt: undefined }),
    ...contributorStaffLock(event, now),
  };
}

function eventTimingPatch(
  kind: Doc<"events">["scheduleKind"],
  input: SanitizedEventOwnerDraftInput,
  shouldUpdate: ShouldUpdate,
) {
  if (kind === "date_only") return { doorsOpenAt: undefined, endAt: undefined, timezone: undefined };
  return {
    ...(shouldUpdate("doorsOpenAt") ? { doorsOpenAt: input.doorsOpenAt } : {}),
    ...(shouldUpdate("endAt") ? { endAt: input.endAt } : {}),
    ...(shouldUpdate("timezone") ? { timezone: input.timezone } : {}),
  };
}

function eventDescriptionPatch(input: SanitizedEventOwnerDraftInput, shouldUpdate: ShouldUpdate) {
  return {
    ...(shouldUpdate("summary") ? { summary: input.summary } : {}),
    ...(shouldUpdate("notes") ? { notes: input.notes } : {}),
    ...(shouldUpdate("posterImageUrl") ? { posterImageUrl: input.posterImageUrl } : {}),
    ...(shouldUpdate("bannerImageUrl") ? { bannerImageUrl: input.bannerImageUrl } : {}),
    ...(shouldUpdate("thumbnailImageUrl") ? { thumbnailImageUrl: input.thumbnailImageUrl } : {}),
    ...(shouldUpdate("watchMode") ? { watchMode: input.watchMode } : {}),
    ...(shouldUpdate("watchSurfaceEnabled") ? { watchSurfaceEnabled: input.watchSurfaceEnabled } : {}),
    ...(shouldUpdate("mediaLinks") ? { mediaLinks: input.mediaLinks } : {}),
    ...(shouldUpdate("sourceLabel") ? { sourceLabel: input.sourceLabel } : {}),
    ...(shouldUpdate("sourceUrl") ? { sourceUrl: input.sourceUrl } : {}),
  };
}

async function reconcileUpdatedSchedule(
  ctx: MutationCtx,
  event: Doc<"events">,
  updatedEvent: Doc<"events">,
  now: number,
) {
  const { db } = ctx;
  if (updatedEvent.startAt !== event.startAt || updatedEvent.communityProfileId !== event.communityProfileId) {
    await syncClubEventOperations(ctx, event._id);
  }
  if (updatedEvent.startAt !== event.startAt) {
    await reconcileEventMediaScheduleChange(db, event, updatedEvent.startAt, undefined, now);
  }
  await reconcileRoomLifetime(ctx, event, updatedEvent);
  await refreshInstanceRollup(ctx, event, updatedEvent, now);
  if (event.startAt !== undefined && updatedEvent.startAt === undefined) {
    await retireConfirmedEventInstanceAssociations(db, event._id, now);
  }
}

async function refreshInstanceRollup(ctx: MutationCtx, event: Doc<"events">, updatedEvent: Doc<"events">, now: number) {
  const { db } = ctx;
  if (
    updatedEvent.communityProfileId !== undefined &&
    (updatedEvent.startAt !== event.startAt || updatedEvent.endAt !== event.endAt)
  ) {
    const confirmed = await db
      .query("eventInstanceAssociations")
      .withIndex("by_eventId_state", (query) => query.eq("eventId", event._id).eq("state", "confirmed"))
      .first();
    const rollupStartAt = updatedEvent.startAt ?? event.startAt;
    if (confirmed?.communityProfileId === updatedEvent.communityProfileId && rollupStartAt !== undefined) {
      await ctx.scheduler.runAfter(0, internal.communityTelemetry.recomputeRollup, {
        communityProfileId: updatedEvent.communityProfileId,
        eventId: event._id,
        grain: "event",
        bucketStartAt: rollupStartAt,
        bucketEndAt: updatedEvent.endAt ?? event.endAt ?? rollupStartAt + 6 * 60 * 60_000,
        now,
      });
    }
  }
}

async function moveSlotsToUntimedLineup(db: DatabaseWriter, event: Doc<"events">, now: number) {
  const slots = await db
    .query("eventSlots")
    .withIndex("by_eventId", (q) => q.eq("eventId", event._id))
    .collect();
  for (const slot of slots) {
    // Untimed entries are public. Leave unreviewed slots in their private
    // review state, as the editor does for unrepresented slots.
    if (slot.reviewState !== "confirmed") continue;
    await db.insert("eventLineupEntries", {
      eventId: event._id,
      clientKey: slot.clientKey ?? slot._id,
      position: slot.position,
      performerLabel: slot.displayLabel,
      personProfileId: slot.personProfileId,
      broadcastInput: slot.broadcastInput,
      performers: slot.performers,
      roleLabel: slot.roleLabel,
      updatedAt: now,
      sourceType: slot.sourceType,
      sourceLabel: slot.sourceLabel,
      sourceUrl: slot.sourceUrl,
      notes: slot.notes,
    });
    await deleteEventSlot(db, slot);
  }
  return slots.length ? { converted: slots } : undefined;
}

async function legacyLineupUpdate(db: DatabaseWriter, options: CommunityEventUpdate, replaceSlots: boolean) {
  const { event, input, ownerApiLineup, storedSlots } = options;
  const [slots, untimed] = await authoredLineup(db, event._id);
  if ([...slots, ...untimed].some((row) => row.performers !== undefined)) {
    throw new Error("Use the lineup field to update an event with shared sets.");
  }
  return {
    storedSlots: replaceSlots && ownerApiLineup ? await matchOwnerSlots(db, slots, input.slotLinks) : storedSlots,
    retainedLineup: replaceSlots ? untimed : [...slots, ...untimed],
  };
}

async function updateEventWorld(
  db: DatabaseWriter,
  options: CommunityEventUpdate,
  updatedEvent: Doc<"events">,
  replaceWorld: boolean,
  previousWorldSlug: string | undefined,
  now: number,
) {
  const { event, world, preserveNonPublicAssociations, preserveWorldAssociationIds } = options;
  if (replaceWorld) {
    await replaceEventWorldLink(db, updatedEvent, world, now, {
      preserveNonPublic: preserveNonPublicAssociations,
      preserveAssociationIds: preserveWorldAssociationIds,
    });
  }
  if (updatedEvent.seriesId !== undefined) {
    // The browser passes no world when the chooser keeps it, so compare the linked worlds, not the argument.
    const worldChanged = replaceWorld && (await linkedPublishedEventWorld(db, event._id))?.slug !== previousWorldSlug;
    await recordOccurrenceOverrides(db, event, updatedEvent, worldChanged);
  }
}

async function updateAssociations(
  db: DatabaseWriter,
  options: CommunityEventUpdate,
  updatedEvent: Doc<"events">,
  shouldUpdate: ShouldUpdate,
  previousWorldSlug: string | undefined,
  scheduleKind: Doc<"events">["scheduleKind"],
  now: number,
) {
  const { event, input, preserveNonPublicAssociations, preserveParticipantAssociationIds, preserveSlotAssociationIds } =
    options;
  const replaceWorld = shouldUpdate("worldSlug");
  const replaceLineup = input.lineup !== undefined;
  const replaceSlots = !replaceLineup && shouldUpdate("slotLinks");
  const replaceParticipants = !replaceLineup && shouldUpdate("participantLinks");
  const { storedSlots, retainedLineup } = replaceSlots || replaceParticipants
    ? await legacyLineupUpdate(db, options, replaceSlots)
    : {};
  if (replaceLineup)
    await replaceEventLineup(db, updatedEvent, input.lineup!, now, {
      preserveSlotAssociationIds,
      preserveParticipantAssociationIds,
      sharedLineup: input.sharedLineup,
      preservePersonConfirmation: options.preserveLineupConfirmation,
      retainedAssociations: options.retainedLineupAssociations,
      acceptPublicKeys: options.ownerApiLineup,
    });
  const preserveSlots = !replaceLineup && !replaceSlots;
  const converted = preserveSlots && scheduleKind === "date_only"
    ? await moveSlotsToUntimedLineup(db, event, now)
    : undefined;
  await updateEventWorld(db, options, updatedEvent, replaceWorld, previousWorldSlug, now);
  if (replaceSlots) {
    await replaceEventSlots(db, event._id, input.startAt, input.slotLinks, now, {
      preserveNonPublic: preserveNonPublicAssociations,
      preserveAssociationIds: preserveSlotAssociationIds,
      previousEventStartAt: event.startAt,
      storedSlots,
    });
  }

  if (replaceParticipants) {
    const participantLinks = participantLinksWithSlotPerformers(input);
    await replaceEventParticipants(db, updatedEvent, participantLinks, now, {
      preserveNonPublic: preserveNonPublicAssociations,
      preserveAssociationIds: preserveParticipantAssociationIds,
      retainedLineup,
    });
  }

  await syncPreservedEventAssociations(db, updatedEvent, now, {
    preserveParticipants: !replaceParticipants && !replaceLineup,
    slotCredits: replaceSlots && !replaceParticipants ? { submitted: input.slotLinks } : converted,
    // Private review slots can survive a Time TBA conversion. Refresh their
    // event dates without changing the original slot times or review state.
    preserveSlots: preserveSlots || scheduleKind === "date_only",
    preserveWorld: !replaceWorld,
  });
}
