import { rosterAssociationReads } from "./_eventPublic.roster";
import { requireActiveBrowserSessionSubject } from "./_browserSessionAuthority";
import { contributorStaffLock } from "./_eventContributorLock";
import {
  EVENT_PARTICIPANT_MAX_COUNT,
  normalizeEventDraftUpdateInput,
  sanitizeEventDraftInput,
  type EventOwnerDraftInput,
} from "./_eventInputs";
import { activeEventPeople, authoredLineup, eventLineupCreditKey } from "./_eventLineup";
import { eventSortAt, eventSortEndAt } from "./_eventSchedule";
import { getEventBySlug, validateEventSlug } from "./_eventSlugs";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, type DatabaseReader } from "./_generated/server";
import { requireUser } from "./_identity";
import { canReadProfile } from "./_profilePermissions";
import { reindexEventSearchDocument } from "./_searchDocuments";
import { getBrowserAdminMode } from "./adminMode";
import {
  canUpdateEvent,
  getEditableEventBySlug,
  getPublishedCommunityBySlug,
  getPublishedPersonBySlug,
  getPublishedWorldBySlug,
  requireAuthenticatedSubject,
  requireBrowserManagedCommunity,
} from "./events.access";
import { eventSearchAssociations, recordEventAuditEvent } from "./events.associations";
import { insertCommunityEventRecord } from "./events.creation";
import { eventDraftArgs, eventDraftUpdateArgs, suppliedEventDraftFields } from "./events.inputs";
import { sanitizeOwnerEventInput } from "./events.owner";
import { updateCommunityEventRecord } from "./events.updates";
import { ConvexError, v, type ObjectType } from "convex/values";

async function savedLineupCreditKeys(db: DatabaseReader, eventId: Id<"events">, slots?: Doc<"eventSlots">[]) {
  const [timed, untimed] = await authoredLineup(db, eventId, slots);
  return [...timed, ...untimed].flatMap((row) =>
    row.performers === undefined
      ? []
      : [
          {
            clientKey: row.clientKey ?? row._id,
            creditKeys: row.performers.map(eventLineupCreditKey),
          },
        ],
  );
}

export const createCommunityEvent = mutation({
  args: {
    published: v.optional(v.boolean()),
    ...eventDraftArgs,
    lineup: eventDraftUpdateArgs.lineup,
    venueLabel: eventDraftUpdateArgs.venueLabel,
  },
  handler: async (ctx, args) => {
    const subject = await requireAuthenticatedSubject(ctx);
    const { userId } = await requireUser(ctx);
    const ownerInput: EventOwnerDraftInput = args;
    const input = { ...sanitizeEventDraftInput(ownerInput), startAt: args.startAt };
    const community = await requireBrowserManagedCommunity(
      ctx.db,
      input.communitySlug,
      subject,
      userId,
      Boolean(await getBrowserAdminMode(ctx, userId)),
    );
    const world = await getPublishedWorldBySlug(ctx.db, input.worldSlug);

    const result = await insertCommunityEventRecord(ctx, {
      input,
      community,
      world,
      submitter: subject,
      publicationState: args.published ? "published" : "draft_private",
      actorSurface: "browser",
    });
    return {
      ...result,
      updatedAt: (await ctx.db.get(result.eventId))!.updatedAt,
      ...(args.lineup?.some((row) => row.performers !== undefined)
        ? { savedCreditKeys: await savedLineupCreditKeys(ctx.db, result.eventId) }
        : {}),
    };
  },
});

const browserUpdateArgs = {
  currentSlug: v.string(),
  expectedUpdatedAt: v.optional(v.number()),
  published: v.optional(v.boolean()),
  preservedCommunityProfileId: v.optional(v.id("profiles")),
  preservedParticipantAssociationIds: v.optional(v.array(v.id("eventParticipants"))),
  preservedSlotAssociationIds: v.optional(v.array(v.id("eventSlots"))),
  preservedWorldAssociationIds: v.optional(v.array(v.id("eventWorlds"))),
  preserveLineupConfirmation: v.optional(v.boolean()),
  retainedLineupAssociations: v.optional(
    v.object({ participantIds: v.array(v.id("eventParticipants")), slotIds: v.array(v.id("eventSlots")) }),
  ),
  storedSlotAssociations: v.optional(v.array(v.object({ position: v.number(), slotId: v.id("eventSlots") }))),
  ...eventDraftUpdateArgs,
};
type BrowserUpdate = ObjectType<typeof browserUpdateArgs>;

async function validateRetainedLineup(db: DatabaseReader, event: Doc<"events">, args: BrowserUpdate) {
  if (args.retainedLineupAssociations !== undefined) {
    if (args.lineup === undefined) throw new Error("Retained lineup associations require a lineup update.");
    for (const [ids, snapshot] of [
      [args.retainedLineupAssociations.participantIds, args.preservedParticipantAssociationIds],
      [args.retainedLineupAssociations.slotIds, args.preservedSlotAssociationIds],
    ] as const) {
      for (const id of ids) {
        const row = await db.get(id);
        if (!snapshot?.some((loaded) => loaded === id) || row === null || row.eventId !== event._id)
          throw new Error("Retained lineup association is invalid.");
      }
    }
  }
}

function checkSlotIdentity(
  args: BrowserUpdate,
  association: NonNullable<BrowserUpdate["storedSlotAssociations"]>[number],
  seenIds: Set<Id<"eventSlots">>,
  seenPositions: Set<number>,
  slotCount: number,
) {
  if (
    !Number.isInteger(association.position) ||
    association.position < 0 ||
    association.position >= slotCount ||
    seenIds.has(association.slotId) ||
    seenPositions.has(association.position) ||
    !args.preservedSlotAssociationIds?.includes(association.slotId)
  )
    throw new Error("Stored slot association is invalid.");
}

async function resolveSubmittedSlots(db: DatabaseReader, event: Doc<"events">, args: BrowserUpdate) {
  // Browser update-only identities refer to the submitted (pre-sort) positions.
  // Snapshot membership is necessary, but the current event remains the authority.
  const submittedSlots = args.slotLinks;
  const sortedPositions =
    submittedSlots
      ?.map((slot, position) => ({ startAt: slot.startAt, position }))
      .sort((a, b) => a.startAt - b.startAt || a.position - b.position)
      .map((slot) => slot.position) ?? [];
  let storedSlots: Map<number, Doc<"eventSlots">> | undefined;
  let slotLinks = submittedSlots;
  if (args.storedSlotAssociations !== undefined) {
    if (submittedSlots === undefined || args.lineup !== undefined || args.storedSlotAssociations.length > 80)
      throw new Error("Stored slot association is invalid.");
    storedSlots = new Map();
    const seenIds = new Set<Id<"eventSlots">>();
    const seenPositions = new Set<number>();
    slotLinks = [...submittedSlots];
    for (const association of args.storedSlotAssociations) {
      checkSlotIdentity(args, association, seenIds, seenPositions, submittedSlots.length);
      const stored = await db.get(association.slotId);
      if (stored === null || stored.eventId !== event._id) throw new Error("Stored slot association is invalid.");
      seenIds.add(association.slotId);
      seenPositions.add(association.position);
      storedSlots.set(sortedPositions.indexOf(association.position), stored);
      const submitted = submittedSlots[association.position]!;
      slotLinks[association.position] = {
        ...submitted,
        sourceLabel: submitted.sourceLabel ?? stored.sourceLabel,
        sourceUrl: submitted.sourceUrl ?? stored.sourceUrl,
        notes: submitted.notes ?? stored.notes,
      };
    }
  }
  return { slotLinks, storedSlots, sortedPositions };
}

function requirePublishableCommunity(
  args: BrowserUpdate,
  event: Doc<"events">,
  currentCommunity: Doc<"profiles"> | null,
) {
  if (
    args.published === true &&
    event.publicationState !== "published" &&
    event.communityProfileId !== undefined &&
    (currentCommunity === null ||
      currentCommunity.profileType !== "community" ||
      !canReadProfile("public", currentCommunity))
  ) {
    throw new Error("The event community must be public before publishing.");
  }
}

async function resolveBrowserCommunity(
  db: DatabaseReader,
  event: Doc<"events">,
  args: BrowserUpdate,
  input: { communitySlug?: string },
) {
  const currentCommunity = event.communityProfileId === undefined ? null : await db.get(event.communityProfileId);
  requirePublishableCommunity(args, event, currentCommunity);
  const preserveLoadedCommunity =
    args.preservedCommunityProfileId === event.communityProfileId &&
    currentCommunity !== null &&
    currentCommunity.profileType === "community" &&
    (input.communitySlug === undefined || input.communitySlug === currentCommunity.slug);
  const community = preserveLoadedCommunity
    ? currentCommunity
    : await getPublishedCommunityBySlug(db, input.communitySlug);

  if (community?._id !== event.communityProfileId) {
    throw new Error("You do not have permission to move this event to another community.");
  }
  if (community === undefined || community === null) {
    throw new Error("Event community was not found.");
  }
  return { community, preserveLoadedCommunity };
}

async function resolveBrowserWorld(
  db: DatabaseReader,
  event: Doc<"events">,
  args: BrowserUpdate,
  input: { worldSlug?: string },
) {
  const preservedWorldIds = new Set(args.preservedWorldAssociationIds);
  const loadedWorldAssociations = await Promise.all(
    (
      await db
        .query("eventWorlds")
        .withIndex("by_eventId", (query) => query.eq("eventId", event._id))
        .collect()
    )
      .filter((association) => preservedWorldIds.has(association._id))
      .map(async (association) => ({
        association,
        world: await db.get(association.worldId),
      })),
  );
  // IDs stay scoped to this event. Only the chooser's represented association
  // is omitted by an explicit client edit; other public and private rows stay.
  const preservedWorldAssociations = loadedWorldAssociations;
  const retainedSelection =
    input.worldSlug === undefined
      ? undefined
      : loadedWorldAssociations.find(({ world: linked }) => linked?.slug === input.worldSlug);
  const world =
    args.worldSlug === undefined || args.worldSlug === null || retainedSelection
      ? undefined
      : await getPublishedWorldBySlug(db, input.worldSlug);
  return { world, preservedWorldAssociations };
}

async function refreshedEditorAssociations(
  db: DatabaseReader,
  event: Doc<"events">,
  args: BrowserUpdate,
  storedSlots: Map<number, Doc<"eventSlots">> | undefined,
  sortedPositions: number[],
) {
  const [participantAssociations, slotAssociations, worldAssociations] = await Promise.all([
    ...rosterAssociationReads(db, event._id),
    db
      .query("eventWorlds")
      .withIndex("by_eventId", (query) => query.eq("eventId", event._id))
      .collect(),
  ]);
  // Return a fresh mapping only for an explicit chooser edit. An unrelated
  // update must not select a different first world for an already-open editor.
  const selectedWorldAssociations =
    args.worldSlug == null
      ? []
      : await Promise.all(
          worldAssociations.map(async (association) => {
            const linked = await db.get(association.worldId);
            return linked?.publicationState === "published" && linked.slug === args.worldSlug
              ? { associationId: association._id, worldSlug: linked.slug }
              : null;
          }),
        );
  const editableWorldAssociation = selectedWorldAssociations.find((association) => association !== null) ?? null;
  return {
    updatedAt: (await db.get(event._id))!.updatedAt,
    ...(args.lineup?.some((row) => row.performers !== undefined)
      ? { savedCreditKeys: await savedLineupCreditKeys(db, event._id, slotAssociations) }
      : {}),
    ...(args.worldSlug === undefined ? {} : { editableWorldAssociation }),
    preservedParticipantAssociationIds: participantAssociations.map((association) => association._id),
    preservedSlotAssociationIds: slotAssociations.map((association) => association._id),
    ...(storedSlots === undefined
      ? {}
      : {
          storedSlotAssociations: slotAssociations.map((slot) => ({
            position: sortedPositions[slot.position]!,
            slotId: slot._id,
          })),
        }),
    preservedWorldAssociationIds: worldAssociations.map((association) => association._id),
  };
}

export const updateCommunityEvent = mutation({
  args: browserUpdateArgs,
  handler: async (ctx, args) => {
    const subject = await requireAuthenticatedSubject(ctx);
    const { userId } = await requireUser(ctx);
    const validation = validateEventSlug(args.currentSlug);

    if (!validation.ok) {
      throw new Error("Current event code is invalid.");
    }

    const event = await getEventBySlug(ctx.db, validation.slug);

    if (event === null) {
      throw new Error("Event was not found.");
    }

    if (!(await canUpdateEvent(ctx.db, event, subject, userId, Boolean(await getBrowserAdminMode(ctx, userId))))) {
      throw new Error("You do not have permission to update this event.");
    }

    if ((args.sharedLineup || args.expectedUpdatedAt !== undefined) && args.expectedUpdatedAt !== event.updatedAt) {
      throw new ConvexError({ code: "VERSION_CONFLICT" });
    }
    await validateRetainedLineup(ctx.db, event, args);
    const { slotLinks, storedSlots, sortedPositions } = await resolveSubmittedSlots(ctx.db, event, args);
    const input = await sanitizeOwnerEventInput(ctx.db, event, {
      ...normalizeEventDraftUpdateInput({ ...args, slotLinks }),
      title: args.title ?? event.title,
    });
    const { community, preserveLoadedCommunity } = await resolveBrowserCommunity(ctx.db, event, args, input);
    const { world, preservedWorldAssociations } = await resolveBrowserWorld(ctx.db, event, args, input);

    const publicationState =
      args.published === undefined ? undefined : args.published ? ("published" as const) : ("draft_private" as const);
    const publicationChanged = publicationState !== undefined && publicationState !== event.publicationState;
    const result = await updateCommunityEventRecord(ctx, {
      event,
      input,
      community,
      world,
      updateFields: suppliedEventDraftFields(args),
      preserveCommunityName: preserveLoadedCommunity,
      preserveNonPublicAssociations: true,
      preserveParticipantAssociationIds: args.preservedParticipantAssociationIds,
      preserveSlotAssociationIds: args.preservedSlotAssociationIds,
      storedSlots,
      preserveWorldAssociationIds: preservedWorldAssociations.map(({ association }) => association._id),
      preserveLineupConfirmation: args.preserveLineupConfirmation,
      retainedLineupAssociations: args.retainedLineupAssociations,
      publicationState,
    });
    await recordEventAuditEvent(ctx.db, {
      eventId: event._id,
      actor: subject,
      actorSurface: "browser",
      action: publicationChanged ? (publicationState === "published" ? "published" : "unpublished") : "updated",
      changedFields: ["event", "slots", "participants", "world", ...(publicationChanged ? ["publicationState"] : [])],
      now: Date.now(),
    });
    return {
      ...result,
      ...(await refreshedEditorAssociations(ctx.db, event, args, storedSlots, sortedPositions)),
    };
  },
});

async function checkSlotLinkCapacity(db: DatabaseReader, eventId: Id<"events">, personId: Id<"profiles">) {
  const [participants, [slots, entries]] = await Promise.all([
    db.query("eventParticipants").withIndex("by_eventId", q => q.eq("eventId", eventId)).collect(),
    authoredLineup(db, eventId),
  ]);
  const people = activeEventPeople(participants, [...slots, ...entries]);
  if (people.add(personId).size > EVENT_PARTICIPANT_MAX_COUNT) {
    throw new Error("Event participant limit reached.");
  }
  return participants.find(row => row.personProfileId === personId);
}

/** Attach an identity to an existing set without replacing its performer or input. */
export const linkExistingSlotPerformer = mutation({
  args: { currentSlug: v.string(), slotKey: v.string(), expectedLabel: v.string(), personSlug: v.string() },
  handler: async (ctx, args) => {
    const { subject } = await requireActiveBrowserSessionSubject(ctx);
    const { event } = await getEditableEventBySlug(ctx, args.currentSlug, subject);
    const slotId = ctx.db.normalizeId("eventSlots", args.slotKey);
    const slot = slotId ? await ctx.db.get(slotId) : null;
    if (
      !slot ||
      slot.eventId !== event._id ||
      slot.reviewState !== "confirmed" ||
      event.scheduleKind === "date_only" ||
      slot.displayLabel !== args.expectedLabel ||
      slot.personProfileId !== undefined ||
      slot.performers !== undefined
    ) {
      throw new Error("Set changed. Reload before linking the profile.");
    }
    const person = await getPublishedPersonBySlug(ctx.db, args.personSlug);
    if (!person) throw new Error("Performer profile not found.");

    const now = Date.now();
    const existing = await checkSlotLinkCapacity(ctx.db, event._id, person._id);
    if (existing) {
      if (existing.confirmationState !== "confirmed") {
        await ctx.db.patch(existing._id, {
          confirmationState: "confirmed", confirmedAt: now, updatedAt: now, slotOnlyCredit: undefined,
        });
      }
    } else {
      await ctx.db.insert("eventParticipants", {
        eventId: event._id,
        personProfileId: person._id,
        eventStartAt: event.startAt,
        eventSortAt: eventSortAt(event),
        eventEndAt: event.endAt ?? event.startAt,
        eventSortEndAt: eventSortEndAt(event),
        eventPublicationState: event.publicationState,
        eventStatus: event.eventStatus,
        roleLabel: slot.roleLabel,
        sourceType: "community",
        sourceLabel: slot.sourceLabel,
        confirmationState: "confirmed",
        confirmedAt: now,
        updatedAt: now,
      });
    }
    await ctx.db.patch(slot._id, { personProfileId: person._id, updatedAt: now });
    const eventPatch = { updatedAt: now, ...contributorStaffLock(event, now) };
    await ctx.db.patch(event._id, eventPatch);
    const community = event.communityProfileId ? await ctx.db.get(event.communityProfileId) : null;
    await reindexEventSearchDocument(
      ctx.db,
      { ...event, ...eventPatch },
      {
        community: community ?? undefined,
        ...(await eventSearchAssociations(ctx.db, event)),
      },
      now,
    );
    await recordEventAuditEvent(ctx.db, {
      eventId: event._id,
      actor: subject,
      actorSurface: "browser",
      action: "updated",
      changedFields: ["lineup"],
      reason: "Linked existing slot performer",
      now,
    });
  },
});
