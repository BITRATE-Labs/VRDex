import type { AuthSubject } from "./_communityAuthority";
import { EVENT_PARTICIPANT_MAX_COUNT, sanitizeEventDraftInput } from "./_eventInputs";
import { activeEventPeople, authoredLineup, eventLineupPersonIds } from "./_eventLineup";
import { eventSortAt, eventSortEndAt } from "./_eventSchedule";
import type { Doc, Id } from "./_generated/dataModel";
import type { DatabaseReader, DatabaseWriter } from "./_generated/server";
import { canReadProfile } from "./_profilePermissions";
import { firstSafePublicImageUrl } from "./_publicFields";
import { reindexEventSearchDocument } from "./_searchDocuments";
import { getPublishedPersonBySlug } from "./events.access";
import { optionalValue } from "./events.inputs";

export async function recordEventAuditEvent(
  db: DatabaseWriter,
  input: {
    eventId: Id<"events">;
    actorUserId?: Id<"users">;
    actor?: AuthSubject;
    actorSurface: Doc<"eventAuditEvents">["actorSurface"];
    action: Doc<"eventAuditEvents">["action"];
    changedFields?: string[];
    reason?: string;
    now: number;
  },
) {
  await db.insert("eventAuditEvents", {
    eventId: input.eventId,
    ...(input.actorUserId === undefined ? {} : { actorUserId: input.actorUserId }),
    ...(input.actor === undefined ? {} : { actor: input.actor }),
    actorSurface: input.actorSurface,
    action: input.action,
    ...(input.changedFields === undefined ? {} : { changedFields: input.changedFields }),
    ...(input.reason === undefined ? {} : { reason: input.reason }),
    createdAt: input.now,
  });
}

function associationSchedule(event: Doc<"events">, now: number) {
  return {
    eventStartAt: event.startAt,
    eventSortAt: eventSortAt(event),
    eventEndAt: event.endAt ?? event.startAt,
    eventSortEndAt: eventSortEndAt(event),
    eventPublicationState: event.publicationState,
    eventStatus: event.eventStatus,
    updatedAt: now,
  };
}

export async function replaceEventWorldLink(
  db: DatabaseWriter,
  event: Doc<"events">,
  world: Doc<"worlds"> | undefined,
  now: number,
  options: {
    preserveNonPublic?: boolean;
    preserveAssociationIds?: Id<"eventWorlds">[];
    confirmationState?: "confirmed" | "unconfirmed";
  } = {},
) {
  const existing = await db
    .query("eventWorlds")
    .withIndex("by_eventId", (query) => query.eq("eventId", event._id))
    .take(20);
  const preserveAssociationIds = new Set(options.preserveAssociationIds);
  const preserved = (
    await Promise.all(
      existing.map(async (association) => ({
        association,
        world: await db.get(association.worldId),
      })),
    )
  ).filter(
    ({ association, world: linkedWorld }) =>
      preserveAssociationIds.has(association._id) ||
      (options.preserveNonPublic === true && linkedWorld?.publicationState !== "published"),
  );
  const preservedIds = new Set(preserved.map(({ association }) => association._id));

  await Promise.all([
    ...existing
      .filter((association) => !preservedIds.has(association._id))
      .map((association) => db.delete(association._id)),
    ...preserved.map(({ association }) => db.patch(association._id, associationSchedule(event, now))),
  ]);

  if (world === undefined || preserved.some(({ association }) => association.worldId === world._id)) {
    return;
  }

  await db.insert("eventWorlds", {
    eventId: event._id,
    worldId: world._id,
    ...associationSchedule(event, now),
    sourceType: event.sourceType,
    confidence: 1,
    confirmationState: options.confirmationState ?? "confirmed",
    ...(options.confirmationState === "unconfirmed" ? {} : { confirmedAt: now }),
  });
}

export async function replaceEventParticipants(
  db: DatabaseWriter,
  event: Doc<"events">,
  participants: ReturnType<typeof sanitizeEventDraftInput>["participantLinks"],
  now: number,
  options: {
    preserveNonPublic?: boolean;
    preserveAssociationIds?: Id<"eventParticipants">[];
    retainedLineup?: (Doc<"eventSlots"> | Doc<"eventLineupEntries">)[];
  } = {},
) {
  const existing = await db
    .query("eventParticipants")
    .withIndex("by_eventId", (query) => query.eq("eventId", event._id))
    .collect();
  const preservedAssociationIds = new Set(options.preserveAssociationIds);
  const loadedAssociations = await Promise.all(
    existing
      .filter((association) => preservedAssociationIds.has(association._id))
      .map(async (association) => ({
        association,
        profile: await db.get(association.personProfileId),
      })),
  );
  const resolvedParticipants = await Promise.all(
    participants.map(async (participant) => {
      const loaded = loadedAssociations.find(({ profile }) => profile?.slug === participant.personSlug);
      return loaded === undefined
        ? {
            participant,
            profile: await getPublishedPersonBySlug(db, participant.personSlug),
          }
        : { participant, profile: loaded.profile!, association: loaded.association };
    }),
  );
  const submittedProfileIds = new Set(resolvedParticipants.map(({ profile }) => profile._id));
  const nonPublic = (
    options.preserveAssociationIds !== undefined
      ? loadedAssociations
      : options.preserveNonPublic === true
        ? await Promise.all(
            existing.map(async (association) => ({
              association,
              profile: await db.get(association.personProfileId),
            })),
          )
        : []
  ).filter(({ profile }) => profile === null || !canReadProfile("public", profile));
  // Editing the other participants cannot reset a retained booking's decision.
  const retained = activeEventPeople([], options.retainedLineup ?? []);
  for (const { association } of nonPublic) retained.add(association.personProfileId);
  const preserved = existing.filter(row =>
    retained.has(row.personProfileId) && !submittedProfileIds.has(row.personProfileId),
  );
  const preservedIds = new Set([
    ...preserved.map(row => row._id),
    ...resolvedParticipants.flatMap(({ association }) => (association === undefined ? [] : [association._id])),
  ]);
  const personProfileIds = activeEventPeople(preserved, options.retainedLineup ?? []);
  for (const id of submittedProfileIds) personProfileIds.add(id);

  if (personProfileIds.size > EVENT_PARTICIPANT_MAX_COUNT) {
    throw new Error(
      `Participant links can include at most ${EVENT_PARTICIPANT_MAX_COUNT} unique profiles including linked slot performers.`,
    );
  }

  await Promise.all([
    ...existing
      .filter((participant) => !preservedIds.has(participant._id))
      .map((participant) => db.delete(participant._id)),
    ...preserved.map(row => db.patch(row._id, associationSchedule(event, now))),
  ]);

  for (const { participant, profile, association } of resolvedParticipants) {
    const fields = {
      eventId: event._id,
      personProfileId: profile._id,
      ...associationSchedule(event, now),
      roleLabel: participant.roleLabel,
      sourceType: "community" as const,
      sourceLabel: participant.sourceLabel,
      ...optionalValue("sourceUrl", participant.sourceUrl),
      confirmationState: "confirmed" as const,
      confirmedAt: now,
      ...optionalValue("notes", participant.notes),
    };
    if (association === undefined) {
      await db.insert("eventParticipants", fields);
    } else {
      await db.patch(association._id, { ...fields, slotOnlyCredit: undefined });
    }
  }
}

export function participantLinksWithSlotPerformers(input: ReturnType<typeof sanitizeEventDraftInput>) {
  const links = [...input.participantLinks];
  const seenSlugs = new Set(links.map((link) => link.personSlug.toLowerCase()));

  for (const slot of input.slotLinks) {
    if (slot.personSlug === undefined) {
      continue;
    }

    const key = slot.personSlug.toLowerCase();
    if (seenSlugs.has(key)) {
      continue;
    }

    seenSlugs.add(key);
    links.push({
      personSlug: slot.personSlug,
      roleLabel: slot.roleLabel,
      sourceLabel: slot.sourceLabel,
      ...(slot.sourceUrl ? { sourceUrl: slot.sourceUrl } : {}),
      ...(slot.notes ? { notes: slot.notes } : {}),
    });
  }

  return links;
}

type SlotCredits =
  | { submitted: ReturnType<typeof sanitizeEventDraftInput>["slotLinks"] }
  | { converted: Doc<"eventSlots">[] };

// Only an explicit booking confirms a new credit. When the clock is removed,
// the old slot index disappears, so retain the link to each billed artist.
function slotArtists(slots: Doc<"eventSlots">[], change: SlotCredits) {
  const artists = new Map<Id<"profiles">, Doc<"eventSlots">>();
  const source = "converted" in change
    ? change.converted
    : slots.filter(slot => change.submitted[slot.position]?.personSlug);
  for (const slot of source) {
    if (slot.reviewState !== "confirmed") continue;
    for (const id of eventLineupPersonIds(slot)) {
      if (slot.performers || !artists.has(id)) artists.set(id, slot);
    }
  }
  return artists;
}

async function syncSlotOnlyParticipants(
  db: DatabaseWriter, event: Doc<"events">, participants: Doc<"eventParticipants">[], now: number,
  change: SlotCredits,
) {
  // Time TBA has already moved every confirmed slot into the untimed lineup.
  const [slots, entries] = await authoredLineup(db, event._id, "converted" in change ? [] : undefined);
  const lineup = [...slots, ...entries];
  const billed = activeEventPeople([], lineup);
  const kept = participants.filter(row =>
    !row.slotOnlyCredit || row.confirmationState === "disputed" || billed.has(row.personProfileId),
  );
  if (activeEventPeople(kept, lineup).size > EVENT_PARTICIPANT_MAX_COUNT) {
    throw new Error("Event participant limit reached.");
  }
  for (const row of participants) {
    if (!kept.includes(row)) await db.delete(row._id);
  }
  const linked = new Set(kept.map(row => row.personProfileId));
  const decision = "submitted" in change
    ? { confirmationState: "confirmed" as const, confirmedAt: now }
    : { confirmationState: "unconfirmed" as const };
  for (const [personProfileId, slot] of slotArtists(slots, change)) {
    if (linked.has(personProfileId)) continue;
    const { roleLabel, sourceType, sourceLabel } = slot;
    await db.insert("eventParticipants", {
      eventId: event._id, personProfileId, roleLabel, sourceType, sourceLabel,
      ...associationSchedule(event, now), ...decision, slotOnlyCredit: true,
      ...(slot.performers ? { sharedLineupCredit: true as const } : {}),
    });
  }
  return kept;
}

export async function syncPreservedEventAssociations(
  db: DatabaseWriter,
  event: Doc<"events">,
  now: number,
  options: {
    preserveParticipants: boolean;
    slotCredits?: SlotCredits;
    preserveSlots: boolean;
    preserveWorld: boolean;
  },
) {
  const [worlds, participants, slots] = await Promise.all([
    options.preserveWorld
      ? db
          .query("eventWorlds")
          .withIndex("by_eventId", (query) => query.eq("eventId", event._id))
          .collect()
      : Promise.resolve([]),
    options.preserveParticipants || options.slotCredits
      ? db
          .query("eventParticipants")
          .withIndex("by_eventId", (query) => query.eq("eventId", event._id))
          .collect()
      : Promise.resolve([]),
    options.preserveSlots
      ? db
          .query("eventSlots")
          .withIndex("by_eventId", (query) => query.eq("eventId", event._id))
          .collect()
      : Promise.resolve([]),
  ]);

  const eventAssociationPatch = associationSchedule(event, now);
  const retained = options.slotCredits
    ? await syncSlotOnlyParticipants(db, event, participants, now, options.slotCredits)
    : participants;
  await Promise.all([
    ...worlds.map((association) => db.patch(association._id, eventAssociationPatch)),
    ...retained.map((participant) => db.patch(participant._id, eventAssociationPatch)),
    ...slots.map((slot) =>
      db.patch(slot._id, {
        eventStartAt: event.startAt,
        eventSortAt: eventSortAt(event),
        updatedAt: now,
      }),
    ),
  ]);
}

export async function eventParticipantRoleLabels(db: DatabaseReader, eventId: Id<"events">) {
  const participants = await db
    .query("eventParticipants")
    .withIndex("by_eventId", (query) => query.eq("eventId", eventId))
    .filter((query) => query.eq(query.field("confirmationState"), "confirmed"))
    .collect();

  return participants.map((participant) => participant.roleLabel);
}

export async function linkedPublishedEventWorld(db: DatabaseReader, eventId: Id<"events">, includeUnconfirmed = false) {
  const associations = await db
    .query("eventWorlds")
    .withIndex("by_eventId", (query) => query.eq("eventId", eventId))
    .take(20);
  const association =
    associations.find((row) => row.confirmationState === "confirmed") ??
    (includeUnconfirmed ? associations.find((row) => row.confirmationState === "unconfirmed") : undefined);
  const world = association === undefined ? null : await db.get(association.worldId);

  return world?.publicationState === "published" ? world : undefined;
}

export async function retireConfirmedEventInstanceAssociations(db: DatabaseWriter, eventId: Id<"events">, now: number) {
  const confirmed = await db
    .query("eventInstanceAssociations")
    .withIndex("by_eventId_state", (query) => query.eq("eventId", eventId).eq("state", "confirmed"))
    .collect();
  await Promise.all(confirmed.map((association) => db.patch(association._id, { state: "suggested", updatedAt: now })));
}

export function contributionAssociations(db: DatabaseReader, eventId: Id<"events">) {
  return Promise.all([
    linkedPublishedEventWorld(db, eventId, true),
    db
      .query("eventSlots")
      .withIndex("by_eventId", (q) => q.eq("eventId", eventId))
      .take(81),
    db
      .query("eventLineupEntries")
      .withIndex("by_eventId_position", (q) => q.eq("eventId", eventId))
      .take(81),
  ]);
}
export async function eventSearchAssociations(db: DatabaseReader, event: Doc<"events">) {
  if (event.sourceType !== "contributor") {
    const [world, roleLabels] = await Promise.all([
      linkedPublishedEventWorld(db, event._id),
      eventParticipantRoleLabels(db, event._id),
    ]);
    return { world, roleLabels };
  }
  const [world, slots, untimed] = await contributionAssociations(db, event._id);
  return { world, roleLabels: [...slots, ...untimed].map((row) => row.roleLabel ?? "").filter(Boolean) };
}

export async function refreshEventArtworkSearch(db: DatabaseWriter, event: Doc<"events">, now: number) {
  const document = await db
    .query("searchDocuments")
    .withIndex("by_eventId", (q) => q.eq("eventId", event._id))
    .unique();
  if (document) {
    await db.patch(document._id, {
      imageUrl: firstSafePublicImageUrl(event.thumbnailImageUrl, event.posterImageUrl, event.bannerImageUrl),
      updatedAt: event.updatedAt,
    });
    return;
  }
  const community = event.communityProfileId ? await db.get(event.communityProfileId) : null;
  await reindexEventSearchDocument(
    db,
    event,
    { community: community ?? undefined, ...(await eventSearchAssociations(db, event)) },
    now,
  );
}

export async function syncEventPublication(db: DatabaseWriter, eventId: Id<"events">, now: number) {
  const updated = await db.get(eventId);
  if (updated !== null) {
    await syncPreservedEventAssociations(db, updated, now, {
      preserveParticipants: true,
      preserveSlots: false,
      preserveWorld: true,
    });
    const [community, associations] = await Promise.all([
      updated.communityProfileId === undefined ? undefined : db.get(updated.communityProfileId),
      eventSearchAssociations(db, updated),
    ]);
    await reindexEventSearchDocument(
      db,
      updated,
      {
        community: community?.profileType === "community" ? community : undefined,
        ...associations,
      },
      now,
    );
  }
}
