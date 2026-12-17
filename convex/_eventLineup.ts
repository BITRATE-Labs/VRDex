import { authoredBroadcastInput, resetSlotAssignmentForPerformerChange } from "./_eventBroadcastSources";
import type { Doc, Id } from "./_generated/dataModel";
import type { DatabaseWriter } from "./_generated/server";
import { EVENT_PARTICIPANT_MAX_COUNT, sanitizeEventLineupInput, type EventLineupInput } from "./_eventInputs";
import { dropReplacedRecordings } from "./_eventSetBilling";
import { eventSortAt, eventSortEndAt } from "./_eventSchedule";
import { canReadProfile } from "./_profilePermissions";
import { eventProfileStreamChoices } from "./_eventPlayback";

export type { EventLineupInput } from "./_eventInputs";

export const LEGACY_LINEUP_CREDIT_KEY = "00000000-0000-0000-0000-000000000000";

export function eventLineupCreditKey(person: { creditKey?: string } | undefined, index: number) {
  return person?.creditKey ?? `00000000-0000-4000-8000-${index.toString(16).padStart(12, "0")}`;
}

export function eventLineupPersonIds(row?: { performers?: Doc<"eventSlots">["performers"]; personProfileId?: Id<"profiles"> }) {
  return row?.performers?.flatMap(person => person.personProfileId ? [person.personProfileId] : [])
    ?? (row?.personProfileId ? [row.personProfileId] : []);
}

/** Replaces the whole authored lineup. Call inside the authorized event mutation. */
export async function replaceEventLineup(
  db: DatabaseWriter, event: Doc<"events">, entries: EventLineupInput, now: number,
  options: {
    preserveSlotAssociationIds?: Id<"eventSlots">[];
    preserveParticipantAssociationIds?: Id<"eventParticipants">[];
    confirmPersonLinks?: boolean;
    sharedLineup?: boolean;
    preservePersonConfirmation?: boolean;
    acceptPublicKeys?: boolean;
    retainedAssociations?: { participantIds: Id<"eventParticipants">[]; slotIds: Id<"eventSlots">[] };
  } = {},
): Promise<void> {
  const normalized = sanitizeEventLineupInput(entries);
  const [slots, untimed, participants] = await Promise.all([
    db.query("eventSlots").withIndex("by_eventId", q => q.eq("eventId", event._id)).collect(),
    db.query("eventLineupEntries").withIndex("by_eventId_position", q => q.eq("eventId", event._id)).collect(),
    db.query("eventParticipants").withIndex("by_eventId", q => q.eq("eventId", event._id)).collect(),
  ]);
  // Stable participant keys are editor-only identities, authorized by the loaded
  // snapshot and scoped again to the event rows fetched above.
  const previousParticipant = (key: string) => participants.find(row => row._id === key && options.preserveParticipantAssociationIds?.includes(row._id));
  const previousRows = [...slots, ...untimed];
  const keyedSlots = new Map<string, Doc<"eventSlots">>(slots.map(slot => [slot.clientKey ?? slot._id, slot]));
  const requestedKeys = new Set<string>();
  // Owner API clients can use the public row ID. Resolve it within this event
  // before matching people, feeds or recordings, keeping the editor key stable.
  const publicKeys = options.acceptPublicKeys
    ? new Map<string, string>(previousRows.map(row => [row._id, row.clientKey ?? row._id]))
    : undefined;
  for (const entry of normalized) {
    const storedKey = publicKeys?.get(entry.clientKey);
    if (storedKey && storedKey !== entry.clientKey) {
      if (keyedSlots.has(entry.clientKey) || untimed.some(row => row.clientKey === entry.clientKey)) {
        throw new Error("Lineup key matches more than one row.");
      }
      entry.clientKey = storedKey;
    }
    if (requestedKeys.has(entry.clientKey)) throw new Error("Lineup keys must be unique.");
    requestedKeys.add(entry.clientKey);
  }
  if (!options.sharedLineup && previousRows.some(row => row.performers !== undefined &&
      !normalized.some(entry => entry.clientKey === (row.clientKey ?? row._id) && entry.performers !== undefined))) {
    throw new Error("Reload the lineup before editing a shared set.");
  }
  const previousRoster = new Set(previousRows.flatMap(eventLineupPersonIds));
  const resolved = await Promise.all(normalized.map(async entry => {
    if (entry.startAt !== undefined) {
      if (event.scheduleKind === "date_only" || event.startAt === undefined) throw new Error("Timed sets require a timed event.");
      if (entry.startAt < event.startAt || (event.endAt !== undefined && (entry.endAt ?? entry.startAt) > event.endAt)) {
        throw new Error("Set times must be within the event schedule.");
      }
    }
    // Editor projections omit private profiles. Only preserve a current event
    // association that was included in the editor's authorized readback.
    const previousSlot = keyedSlots.get(entry.clientKey);
    const previousUntimed = untimed.find(row => row.clientKey === entry.clientKey);
    const previousRow = previousSlot ?? previousUntimed;
    if (!options.sharedLineup && previousRow?.performers !== undefined && entry.performers === undefined) {
      throw new Error("Reload the lineup before editing a shared set.");
    }
    if (entry.performers !== undefined) {
      const mayPreserve = previousSlot && options.preserveSlotAssociationIds?.includes(previousSlot._id)
        || previousUntimed && eventLineupPersonIds(previousUntimed).some(id => participants.some(row =>
          row.personProfileId === id && options.preserveParticipantAssociationIds?.includes(row._id)));
      const submittedKeys = new Set(entry.performers.map(person => person.previousCreditKey));
      const labelKey = (label: string) => label.trim().toLowerCase();
      const people = await Promise.all(entry.performers.map(async ({ label, personSlug, previousCreditKey }) => {
        const uniqueLabel = entry.performers!.filter(person => labelKey(person.label) === labelKey(label)).length === 1;
        const priorMatches = uniqueLabel ? previousRow?.performers?.filter((person, index) =>
          !submittedKeys.has(eventLineupCreditKey(person, index)) && labelKey(person.label) === labelKey(label)) ?? [] : [];
        const priorLabel = previousSlot?.displayLabel ?? previousUntimed?.performerLabel;
        const previousCredit = previousCreditKey !== undefined
          ? previousRow?.performers?.find((person, index) => eventLineupCreditKey(person, index) === previousCreditKey)
            ?? (previousRow?.performers === undefined && previousCreditKey === LEGACY_LINEUP_CREDIT_KEY
              ? { personProfileId: previousRow?.personProfileId } : undefined)
          : undefined;
        const prior = !mayPreserve ? undefined : previousRow?.performers === undefined && priorLabel === label && uniqueLabel && !submittedKeys.has(LEGACY_LINEUP_CREDIT_KEY)
          ? previousRow?.personProfileId
          : previousCreditKey !== undefined ? previousCredit?.personProfileId
            : priorMatches.length === 1 ? priorMatches[0]?.personProfileId : undefined;
        if (personSlug === undefined) {
          if (mayPreserve && previousCredit?.personProfileId) return { label, id: previousCredit.personProfileId, profile: undefined };
          const profile = prior ? await db.get(prior) : null;
          return { label, id: prior && (!profile || !canReadProfile("public", profile)) ? prior : undefined, profile: undefined,
            manualKey: previousCredit && !previousCredit.personProfileId ? previousCreditKey : undefined };
        }
        const profile = await db.query("profiles").withIndex("by_slug", q => q.eq("slug", personSlug)).unique();
        if (!profile || profile.profileType !== "person" || !canReadProfile("public", profile)) {
          if (profile && mayPreserve && eventLineupPersonIds(previousRow).includes(profile._id)) return { label, id: profile._id, profile: undefined, preservedSlug: profile.slug };
          throw new Error("Lineup match must be a published public person.");
        }
        return { label, id: profile._id, profile };
      }));
      const ids = people.flatMap(person => person.id ? [person.id] : []);
      if (ids.length !== new Set(ids).size) throw new Error("A performer can only appear once in a set.");
      const requestedFeed = entry.feedPersonSlug;
      const feed = requestedFeed === null ? undefined : requestedFeed !== undefined
        ? people.find(person => person.profile?.slug === requestedFeed ||
          (person.id === previousRow?.personProfileId && person.preservedSlug === requestedFeed))
        : people.find(person => person.id && person.id === previousRow?.personProfileId);
      if (requestedFeed && !feed) throw new Error("Choose a feed from a performer in this set.");
      const usedKeys = new Set<string>();
      return {
        entry, profile: feed?.profile, personProfileId: feed?.id,
        performers: people.map(person => {
          const previousIndex = person.id ? previousRow?.performers?.findIndex(prior => prior.personProfileId === person.id) ?? -1 : -1;
          const previousKey = previousIndex >= 0 ? eventLineupCreditKey(previousRow?.performers?.[previousIndex], previousIndex)
            : person.id && previousRow?.performers === undefined && previousRow?.personProfileId === person.id
              ? LEGACY_LINEUP_CREDIT_KEY : person.manualKey;
          const creditKey = previousKey && !usedKeys.has(previousKey) ? previousKey : crypto.randomUUID();
          usedKeys.add(creditKey);
          return { label: person.label, ...(person.id ? { personProfileId: person.id } : {}), creditKey };
        }),
        creditedIds: ids, explicitIds: people.flatMap(person => person.profile ? [person.profile._id] : []),
      };
    }
    const preservedPersonId = previousSlot !== undefined && options.preserveSlotAssociationIds?.includes(previousSlot._id)
      ? previousSlot.personProfileId
      : previousUntimed?.personProfileId !== undefined && participants.some(row =>
        row.personProfileId === previousUntimed.personProfileId && options.preserveParticipantAssociationIds?.includes(row._id))
        ? previousUntimed.personProfileId : previousParticipant(entry.clientKey)?.personProfileId;
    if (preservedPersonId !== undefined) {
      const previousProfile = await db.get(preservedPersonId);
      if ((previousProfile === null || !canReadProfile("public", previousProfile)) &&
          (entry.personSlug === undefined || entry.personSlug === previousProfile?.slug)) {
        return { entry, profile: previousProfile ?? undefined, personProfileId: preservedPersonId, creditedIds: [preservedPersonId], explicitIds: [] };
      }
    }
    if (entry.personSlug === undefined) return { entry, profile: undefined, personProfileId: undefined, creditedIds: [], explicitIds: [] };
    const profile = await db.query("profiles").withIndex("by_slug", q => q.eq("slug", entry.personSlug!)).unique();
    if (profile === null || profile.profileType !== "person" || !canReadProfile("public", profile)) {
      throw new Error("Lineup match must be a published public person.");
    }
    return { entry, profile, personProfileId: profile._id, creditedIds: [profile._id], explicitIds: [profile._id] };
  }));
  // A new explicit match confirms that person even if another unchanged row for
  // them appears first. Timing and order changes never count as match approval.
  const authoredMatches = new Set<Id<"profiles">>();
  for (const { entry, explicitIds } of resolved) {
    const previous = keyedSlots.get(entry.clientKey)
      ?? untimed.find(row => row.clientKey === entry.clientKey)
      ?? previousParticipant(entry.clientKey);
    for (const id of explicitIds) if (!eventLineupPersonIds(previous).includes(id)) authoredMatches.add(id);
  }
  const hasSharedRows = previousRows.some(row => row.performers !== undefined) || resolved.some(row => row.performers !== undefined);
  const sharedPeople = new Set(resolved.flatMap(row => row.performers === undefined ? [] : row.creditedIds));
  const personConfirmations = new Map(resolved.flatMap(({ creditedIds }) => creditedIds.map(personProfileId => {
    const previous = participants.find(row => row.personProfileId === personProfileId);
    const confirmationState = previous && !authoredMatches.has(personProfileId) &&
      (options.preservePersonConfirmation || sharedPeople.has(personProfileId))
      ? previous.confirmationState ?? "confirmed" as const
      : options.confirmPersonLinks === false ? "unconfirmed" as const : "confirmed" as const;
    return [personProfileId, { previous, confirmationState,
      confirmedAt: confirmationState === "confirmed" ? previous?.confirmedAt ?? now : undefined,
    }] as const;
  })));
  const keptParticipants = new Set(participants.filter(row => options.retainedAssociations?.participantIds.includes(row._id)).map(row => row._id));
  const keptSlots = new Set(slots.filter(row => options.retainedAssociations?.slotIds.includes(row._id)).map(row => row._id));
  if (hasSharedRows) {
    if (options.retainedAssociations === undefined) {
      for (const row of participants) if (!previousRoster.has(row.personProfileId)) keptParticipants.add(row._id);
    }
    const linked = new Set([...personConfirmations.keys(), ...participants.filter(row => keptParticipants.has(row._id)).map(row => row.personProfileId)]);
    if (linked.size > EVENT_PARTICIPANT_MAX_COUNT) throw new Error("Lineup can include at most 80 linked performers.");
  }
  const matchedPeople = new Set<Id<"profiles">>();
  for (const { entry, profile, personProfileId, performers, creditedIds } of resolved) {
    if (entry.startAt !== undefined) {
      // A new row at a legacy slot's old time must not take the recording
      // from an explicitly keyed set appearing later in the replacement.
      const existing = keyedSlots.get(entry.clientKey) ?? slots.find(slot =>
        slot.clientKey === undefined && !requestedKeys.has(slot._id) && !keptSlots.has(slot._id)
        && slot.startAt === entry.startAt && slot.personProfileId === personProfileId
        && (personProfileId !== undefined || slot.displayLabel === entry.performerLabel));
      if (existing && keptSlots.has(existing._id)) throw new Error("Lineup keys must be unique.");
      const previousInput = existing ?? untimed.find(row => row.clientKey === entry.clientKey);
      const broadcastInput = authoredBroadcastInput({ value: entry.broadcastInput, previous: previousInput?.broadcastInput, samePerson: previousInput?.personProfileId === personProfileId, profile });
      const selectedStreamId = entry.selectedStreamId === undefined
        ? (existing?.personProfileId === personProfileId ? existing?.selectedStreamId : undefined)
        : entry.selectedStreamId ?? undefined;
      if (selectedStreamId !== undefined && !(existing?.personProfileId === personProfileId && existing?.selectedStreamId === selectedStreamId) &&
          (profile === undefined || !canReadProfile("public", profile) || !eventProfileStreamChoices(profile).some(choice => choice.streamId === selectedStreamId))) {
        throw new Error("Selected stream must belong to the performer's public streams.");
      }
      const source = existing ?? untimed.find(row => row.clientKey === entry.clientKey) ?? previousParticipant(entry.clientKey);
      const fields = {
        selectedStreamId, broadcastInput, performers,
        eventId: event._id, clientKey: entry.clientKey, position: entry.position,
        eventStartAt: event.startAt, eventSortAt: eventSortAt(event),
        startAt: entry.startAt, endAt: entry.endAt, personProfileId,
        displayLabel: entry.performerLabel, roleLabel: entry.roleLabel ?? "",
        sourceType: source?.sourceType ?? event.sourceType, sourceLabel: source?.sourceLabel ?? event.sourceLabel,
        sourceUrl: source?.sourceUrl, notes: source?.notes,
        confidence: existing !== undefined && existing.personProfileId === personProfileId ? existing.confidence : 1, reviewState: existing !== undefined && existing.personProfileId === personProfileId ? existing.reviewState : "confirmed" as const, updatedAt: now,
      };
      if (existing !== undefined) {
        keptSlots.add(existing._id);
        if (performers === undefined) {
          await resetSlotAssignmentForPerformerChange(db, existing, fields, now);
        } else {
          const priorBilling = existing.performers ?? [{ label: existing.displayLabel, personProfileId: existing.personProfileId, creditKey: LEGACY_LINEUP_CREDIT_KEY }];
          const overlap = performers.some(person => priorBilling.some((prior, index) =>
            person.personProfileId && prior.personProfileId
              ? person.personProfileId === prior.personProfileId
              : (!person.personProfileId && !prior.personProfileId && person.creditKey === eventLineupCreditKey(prior, index)) ||
                person.label.trim().toLowerCase() === prior.label.trim().toLowerCase()));
          if (existing.personProfileId !== personProfileId || (!personProfileId && !overlap && priorBilling.length > 0)) {
            await resetSlotAssignmentForPerformerChange(db, existing, fields, now, { billingReplaced: !overlap });
          }
        }
        await dropReplacedRecordings(db, existing, fields);
        await db.patch(existing._id, fields);
      } else await db.insert("eventSlots", { ...fields, createdAt: now });
    } else {
      const source = untimed.find(row => row.clientKey === entry.clientKey)
        ?? keyedSlots.get(entry.clientKey)
        ?? previousParticipant(entry.clientKey);
      const broadcastInput = authoredBroadcastInput({ value: entry.broadcastInput, previous: source && "broadcastInput" in source ? source.broadcastInput : undefined, samePerson: source?.personProfileId === personProfileId, profile });
      await db.insert("eventLineupEntries", {
        broadcastInput,
        ...(performers === undefined ? {} : { performers }),
        eventId: event._id, clientKey: entry.clientKey, position: entry.position,
        performerLabel: entry.performerLabel, personProfileId,
        roleLabel: entry.roleLabel, updatedAt: now,
        sourceType: source?.sourceType ?? event.sourceType, sourceLabel: source?.sourceLabel ?? event.sourceLabel,
        sourceUrl: source?.sourceUrl, notes: source?.notes,
      });
    }
    for (const personProfileId of creditedIds) {
      if (matchedPeople.has(personProfileId)) continue;
      matchedPeople.add(personProfileId);
      const { previous, confirmationState, confirmedAt } = personConfirmations.get(personProfileId)!;
      const fields = {
        eventId: event._id, personProfileId, roleLabel: entry.roleLabel ?? "",
        eventStartAt: event.startAt, eventEndAt: event.endAt ?? event.startAt,
        eventSortAt: eventSortAt(event), eventSortEndAt: eventSortEndAt(event),
        eventPublicationState: event.publicationState, eventStatus: event.eventStatus,
        confirmationState, confirmedAt, updatedAt: now,
        sharedLineupCredit: sharedPeople.has(personProfileId) ? true as const : undefined,
      };
      if (previous !== undefined) {
        keptParticipants.add(previous._id);
        await db.patch(previous._id, fields);
      } else await db.insert("eventParticipants", {
        ...fields, sourceType: event.sourceType, sourceLabel: event.sourceLabel,
      });
    }
  }
  for (const slot of slots) {
    if (keptSlots.has(slot._id)) continue;
    await dropReplacedRecordings(db, slot);
    await db.delete(slot._id);
  }
  for (const row of [...untimed, ...participants.filter(row => !keptParticipants.has(row._id))]) await db.delete(row._id);
}
