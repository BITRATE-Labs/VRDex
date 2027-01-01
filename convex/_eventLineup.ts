import { authoredBroadcastInput, resetSlotAssignmentForPerformerChange } from "./_eventBroadcastSources";
import type { Doc, Id } from "./_generated/dataModel";
import type { DatabaseWriter, DatabaseReader } from "./_generated/server";
import { EVENT_PARTICIPANT_MAX_COUNT, sanitizeEventLineupInput, type EventLineupInput } from "./_eventInputs";
import { deleteEventSlot, dropReplacedRecordings } from "./_eventSetBilling";
import { eventSortAt, eventSortEndAt } from "./_eventSchedule";
import { canReadProfile } from "./_profilePermissions";
import { eventProfileStreamChoices } from "./_eventPlayback";

export type { EventLineupInput } from "./_eventInputs";

export const LEGACY_LINEUP_CREDIT_KEY = "00000000-0000-0000-0000-000000000000";

export function eventLineupCreditKey(person: { creditKey?: string } | undefined, index: number) {
  return person?.creditKey ?? `00000000-0000-4000-8000-${index.toString(16).padStart(12, "0")}`;
}

export function eventLineupPersonIds(row?: {
  performers?: Doc<"eventSlots">["performers"];
  personProfileId?: Id<"profiles">;
}) {
  return (
    row?.performers?.flatMap((person) => (person.personProfileId ? [person.personProfileId] : [])) ??
    (row?.personProfileId ? [row.personProfileId] : [])
  );
}

/** Only public bookings and independent credits fill places on the roster.
 * A disputed association can still be billed on a confirmed slot. */
export function activeEventPeople(
  participants: Doc<"eventParticipants">[],
  lineup: (Doc<"eventSlots"> | Doc<"eventLineupEntries">)[],
) {
  const people = new Set(lineup
    .filter(row => !("reviewState" in row) || row.reviewState === "confirmed")
    .flatMap(eventLineupPersonIds));
  for (const participant of participants) {
    if (!participant.slotOnlyCredit && participant.confirmationState !== "disputed") people.add(participant.personProfileId);
  }
  return people;
}

type LineupOptions = {
  preserveSlotAssociationIds?: Id<"eventSlots">[];
  preserveParticipantAssociationIds?: Id<"eventParticipants">[];
  confirmPersonLinks?: boolean;
  sharedLineup?: boolean;
  preservePersonConfirmation?: boolean;
  acceptPublicKeys?: boolean;
  retainedAssociations?: { participantIds: Id<"eventParticipants">[]; slotIds: Id<"eventSlots">[] };
};
type Entry = ReturnType<typeof sanitizeEventLineupInput>[number];
type Performer = NonNullable<Entry["performers"]>[number];
type Slot = Doc<"eventSlots">;
type Untimed = Doc<"eventLineupEntries">;

// Owner API clients may refer to a public row ID. Resolve it inside this
// event before preserving people, feeds or recordings by the stable editor key.
function lineupKeys(slots: Slot[], untimed: Untimed[], normalized: Entry[], acceptPublicKeys?: boolean) {
  const keyedSlots = new Map<string, Slot>(slots.map((slot) => [slot.clientKey ?? slot._id, slot]));
  const requestedKeys = new Set<string>();
  const publicKeys = acceptPublicKeys
    ? new Map<string, string>([...slots, ...untimed].map((row) => [row._id, row.clientKey ?? row._id]))
    : undefined;
  for (const entry of normalized) {
    const storedKey = publicKeys?.get(entry.clientKey);
    if (storedKey && storedKey !== entry.clientKey) {
      if (keyedSlots.has(entry.clientKey) || untimed.some((row) => row.clientKey === entry.clientKey)) {
        throw new Error("Lineup key matches more than one row.");
      }
      entry.clientKey = storedKey;
    }
    if (requestedKeys.has(entry.clientKey)) throw new Error("Lineup keys must be unique.");
    requestedKeys.add(entry.clientKey);
  }
  return { keyedSlots, requestedKeys };
}

async function lineupSnapshot(
  db: DatabaseWriter, event: Doc<"events">, options: LineupOptions, now: number, normalized: Entry[],
) {
  const [[slots, untimed], participants] = await Promise.all([
    authoredLineup(db, event._id),
    db
      .query("eventParticipants")
      .withIndex("by_eventId", (q) => q.eq("eventId", event._id))
      .collect(),
  ]);
  // Stable participant keys are editor-only identities, authorized by the loaded
  // snapshot and scoped again to the event rows fetched above.
  const previousParticipant = (key: string) =>
    participants.find((row) => row._id === key && options.preserveParticipantAssociationIds?.includes(row._id));
  const previousRows = [...slots, ...untimed];
  const keys = lineupKeys(slots, untimed, normalized, options.acceptPublicKeys);
  return { db, event, options, now, slots, untimed, participants, previousParticipant, previousRows, ...keys };
}
type Snapshot = Awaited<ReturnType<typeof lineupSnapshot>>;
type History = {
  previousSlot: Slot | undefined;
  previousUntimed: Untimed | undefined;
  previousRow: Slot | Untimed | undefined;
};
function checkSchedule(event: Doc<"events">, entry: Entry) {
  if (entry.startAt !== undefined) {
    if (event.scheduleKind === "date_only" || event.startAt === undefined)
      throw new Error("Timed sets require a timed event.");
    if (entry.startAt < event.startAt || (event.endAt !== undefined && (entry.endAt ?? entry.startAt) > event.endAt)) {
      throw new Error("Set times must be within the event schedule.");
    }
  }
}

function entryHistory({ keyedSlots, untimed, options }: Snapshot, entry: Entry) {
  // Editor projections omit private profiles. Only preserve a current event
  // association that was included in the editor's authorized readback.
  const previousSlot = keyedSlots.get(entry.clientKey);
  const previousUntimed = untimed.find((row) => row.clientKey === entry.clientKey);
  const previousRow = previousSlot ?? previousUntimed;
  if (!options.sharedLineup && previousRow?.performers !== undefined && entry.performers === undefined) {
    throw new Error("Reload the lineup before editing a shared set.");
  }
  return { previousSlot, previousUntimed, previousRow };
}

function mayPreserveCredits({ options, participants }: Snapshot, { previousSlot, previousUntimed }: History) {
  const mayPreserve =
    (previousSlot && options.preserveSlotAssociationIds?.includes(previousSlot._id)) ||
    (previousUntimed &&
      eventLineupPersonIds(previousUntimed).some((id) =>
        participants.some(
          (row) => row.personProfileId === id && options.preserveParticipantAssociationIds?.includes(row._id),
        ),
      ));
  return Boolean(mayPreserve);
}

const labelKey = (label: string) => label.trim().toLowerCase();
function findCredit(previousRow: History["previousRow"], previousCreditKey: string | undefined) {
  const previousCredit =
    previousCreditKey !== undefined
      ? (previousRow?.performers?.find((person, index) => eventLineupCreditKey(person, index) === previousCreditKey) ??
        (previousRow?.performers === undefined && previousCreditKey === LEGACY_LINEUP_CREDIT_KEY
          ? { personProfileId: previousRow?.personProfileId }
          : undefined))
      : undefined;
  return previousCredit;
}

type SharedSet = History & {
  db: DatabaseWriter;
  performers: Performer[];
  submittedKeys: Set<string | undefined>;
  mayPreserve: boolean;
};
function sameBillingLabel({ performers, previousRow, submittedKeys }: SharedSet, label: string) {
  const uniqueLabel = performers.filter((person) => labelKey(person.label) === labelKey(label)).length === 1;
  const priorMatches = uniqueLabel
    ? (previousRow?.performers?.filter(
        (person, index) =>
          !submittedKeys.has(eventLineupCreditKey(person, index)) && labelKey(person.label) === labelKey(label),
      ) ?? [])
    : [];
  return { uniqueLabel, priorMatches };
}
function previousPerformer(set: SharedSet, performer: Performer, previousCredit: ReturnType<typeof findCredit>) {
  const { mayPreserve, previousRow, previousSlot, previousUntimed, submittedKeys } = set;
  const { label, previousCreditKey } = performer;
  if (!mayPreserve) return;
  const { uniqueLabel, priorMatches } = sameBillingLabel(set, label);
  const priorLabel = previousSlot?.displayLabel ?? previousUntimed?.performerLabel;
  if (
    previousRow?.performers === undefined &&
    priorLabel === label &&
    uniqueLabel &&
    !submittedKeys.has(LEGACY_LINEUP_CREDIT_KEY)
  )
    return previousRow?.personProfileId;
  if (previousCreditKey !== undefined) return previousCredit?.personProfileId;
  if (priorMatches.length === 1) return priorMatches[0]?.personProfileId;
}
async function performerBySlug(
  { db, mayPreserve, previousRow }: SharedSet,
  label: string,
  personSlug: string,
): Promise<Person> {
  const profile = await db
    .query("profiles")
    .withIndex("by_slug", (q) => q.eq("slug", personSlug))
    .unique();
  if (!profile || profile.profileType !== "person" || !canReadProfile("public", profile)) {
    if (profile && mayPreserve && eventLineupPersonIds(previousRow).includes(profile._id))
      return { label, id: profile._id, profile: undefined, preservedSlug: profile.slug };
    throw new Error("Lineup match must be a published public person.");
  }
  return { label, id: profile._id, profile };
}
async function resolvePerformer(set: SharedSet, performer: Performer): Promise<Person> {
  const { db, mayPreserve, previousRow } = set;
  const { label, personSlug, previousCreditKey } = performer;
  const previousCredit = findCredit(previousRow, previousCreditKey);
  const prior = previousPerformer(set, performer, previousCredit);
  if (personSlug === undefined) {
    if (mayPreserve && previousCredit?.personProfileId)
      return { label, id: previousCredit.personProfileId, profile: undefined };
    const profile = prior ? await db.get(prior) : null;
    return {
      label,
      id: prior && (!profile || !canReadProfile("public", profile)) ? prior : undefined,
      profile: undefined,
      manualKey: previousCredit && !previousCredit.personProfileId ? previousCreditKey : undefined,
    };
  }
  return performerBySlug(set, label, personSlug);
}
type Person = {
  label: string;
  id: Id<"profiles"> | undefined;
  profile: Doc<"profiles"> | undefined;
  manualKey?: string;
  preservedSlug?: string;
};
function previousPerformerKey(person: Person, previousRow: History["previousRow"]) {
  const previousIndex = person.id
    ? (previousRow?.performers?.findIndex((prior) => prior.personProfileId === person.id) ?? -1)
    : -1;
  const previousKey =
    previousIndex >= 0
      ? eventLineupCreditKey(previousRow?.performers?.[previousIndex], previousIndex)
      : person.id && previousRow?.performers === undefined && previousRow?.personProfileId === person.id
        ? LEGACY_LINEUP_CREDIT_KEY
        : person.manualKey;
  return previousKey;
}

function resolveFeed(entry: Entry, people: Person[], previousRow: History["previousRow"]) {
  const requestedFeed = entry.feedPersonSlug;
  const feed =
    requestedFeed === null
      ? undefined
      : requestedFeed !== undefined
        ? people.find(
            (person) =>
              person.profile?.slug === requestedFeed ||
              (person.id === previousRow?.personProfileId && person.preservedSlug === requestedFeed),
          )
        : people.find((person) => person.id && person.id === previousRow?.personProfileId);
  if (requestedFeed && !feed) throw new Error("Choose a feed from a performer in this set.");
  return feed;
}

async function resolveShared(snapshot: Snapshot, entry: Entry, performers: Performer[], history: History) {
  const { previousRow } = history;
  const set: SharedSet = {
    ...history,
    db: snapshot.db,
    performers,
    mayPreserve: mayPreserveCredits(snapshot, history),
    submittedKeys: new Set(performers.map((person) => person.previousCreditKey)),
  };
  const people = await Promise.all(performers.map((person) => resolvePerformer(set, person)));
  const ids = people.flatMap((person) => (person.id ? [person.id] : []));
  if (ids.length !== new Set(ids).size) throw new Error("A performer can only appear once in a set.");
  const feed = resolveFeed(entry, people, previousRow);
  const usedKeys = new Set<string>();
  return {
    entry,
    profile: feed?.profile,
    personProfileId: feed?.id,
    performers: people.map((person) => {
      const previousKey = previousPerformerKey(person, previousRow);
      const creditKey = previousKey && !usedKeys.has(previousKey) ? previousKey : crypto.randomUUID();
      usedKeys.add(creditKey);
      return { label: person.label, ...(person.id ? { personProfileId: person.id } : {}), creditKey };
    }),
    creditedIds: ids,
    explicitIds: people.flatMap((person) => (person.profile ? [person.profile._id] : [])),
  };
}

function retainedPerson(
  { participants, options, previousParticipant }: Snapshot,
  entry: Entry,
  { previousSlot, previousUntimed }: History,
) {
  const preservedPersonId =
    previousSlot !== undefined && options.preserveSlotAssociationIds?.includes(previousSlot._id)
      ? previousSlot.personProfileId
      : previousUntimed?.personProfileId !== undefined &&
          participants.some(
            (row) =>
              row.personProfileId === previousUntimed.personProfileId &&
              options.preserveParticipantAssociationIds?.includes(row._id),
          )
        ? previousUntimed.personProfileId
        : previousParticipant(entry.clientKey)?.personProfileId;
  return preservedPersonId;
}

async function resolveEntry(snapshot: Snapshot, entry: Entry): Promise<Resolved> {
  const { db, event } = snapshot;
  checkSchedule(event, entry);
  const history = entryHistory(snapshot, entry);
  if (entry.performers !== undefined) return resolveShared(snapshot, entry, entry.performers, history);
  const preservedPersonId = retainedPerson(snapshot, entry, history);
  if (preservedPersonId !== undefined) {
    const previousProfile = await db.get(preservedPersonId);
    if (
      (previousProfile === null || !canReadProfile("public", previousProfile)) &&
      (entry.personSlug === undefined || entry.personSlug === previousProfile?.slug)
    ) {
      return {
        entry,
        profile: previousProfile ?? undefined,
        personProfileId: preservedPersonId,
        creditedIds: [preservedPersonId],
        explicitIds: [],
      };
    }
  }
  if (entry.personSlug === undefined)
    return { entry, profile: undefined, personProfileId: undefined, creditedIds: [], explicitIds: [] };
  const profile = await db
    .query("profiles")
    .withIndex("by_slug", (q) => q.eq("slug", entry.personSlug!))
    .unique();
  if (profile === null || profile.profileType !== "person" || !canReadProfile("public", profile)) {
    throw new Error("Lineup match must be a published public person.");
  }
  return { entry, profile, personProfileId: profile._id, creditedIds: [profile._id], explicitIds: [profile._id] };
}
type Resolved = {
  entry: Entry;
  profile: Doc<"profiles"> | undefined;
  personProfileId: Id<"profiles"> | undefined;
  performers?: Awaited<ReturnType<typeof resolveShared>>["performers"];
  creditedIds: Id<"profiles">[];
  explicitIds: Id<"profiles">[];
};

function creditState(
  previous: Doc<"eventParticipants"> | undefined,
  options: LineupOptions,
  preserve: boolean,
) {
  if (options.confirmPersonLinks === false && previous?.confirmationState === "disputed") return "disputed";
  if (previous && preserve) return previous.confirmationState ?? "confirmed";
  return options.confirmPersonLinks === false ? "unconfirmed" : "confirmed";
}

function confirmations(
  { keyedSlots, untimed, participants, previousParticipant, previousRows, options, now }: Snapshot,
  resolved: Resolved[],
) {
  // A new explicit match confirms that person even if another unchanged row for
  // them appears first. Timing and order changes never count as match approval.
  const authoredMatches = new Set<Id<"profiles">>();
  for (const { entry, explicitIds } of resolved) {
    const previous =
      keyedSlots.get(entry.clientKey) ??
      untimed.find((row) => row.clientKey === entry.clientKey) ??
      previousParticipant(entry.clientKey);
    for (const id of explicitIds) if (!eventLineupPersonIds(previous).includes(id)) authoredMatches.add(id);
  }
  const hasSharedRows =
    previousRows.some((row) => row.performers !== undefined) || resolved.some((row) => row.performers !== undefined);
  const sharedPeople = new Set(resolved.flatMap((row) => (row.performers === undefined ? [] : row.creditedIds)));
  const personConfirmations = new Map(
    resolved.flatMap(({ creditedIds }) =>
      creditedIds.map((personProfileId) => {
        const previous = participants.find((row) => row.personProfileId === personProfileId);
        const confirmationState = creditState(
          previous,
          options,
          !authoredMatches.has(personProfileId) && (options.preservePersonConfirmation || sharedPeople.has(personProfileId)),
        );
        return [
          personProfileId,
          {
            previous,
            confirmationState,
            confirmedAt: confirmationState === "confirmed" ? (previous?.confirmedAt ?? now) : undefined,
          },
        ] as const;
      }),
    ),
  );
  return { hasSharedRows, sharedPeople, personConfirmations };
}

function retainedRows(snapshot: Snapshot, resolved: Resolved[]) {
  const { participants, slots, options, previousRows } = snapshot;
  const previousRoster = new Set(previousRows.flatMap(eventLineupPersonIds));
  const { hasSharedRows, sharedPeople, personConfirmations } = confirmations(snapshot, resolved);
  const keptParticipants = new Set<Id<"eventParticipants">>();
  for (const row of participants) {
    const preserveDispute = options.confirmPersonLinks === false && row.confirmationState === "disputed";
    const retain = options.retainedAssociations
      ? options.retainedAssociations.participantIds.includes(row._id)
      : hasSharedRows && !previousRoster.has(row.personProfileId);
    if (preserveDispute || retain) keptParticipants.add(row._id);
  }
  const retainedSlots = slots.filter((row) => options.retainedAssociations?.slotIds.includes(row._id));
  const linked = activeEventPeople(participants.filter(row => keptParticipants.has(row._id)), retainedSlots);
  for (const id of personConfirmations.keys()) linked.add(id);
  if (linked.size > EVENT_PARTICIPANT_MAX_COUNT) {
    throw new Error("Lineup can include at most 80 linked performers.");
  }
  const keptSlots = new Set(retainedSlots.map(row => row._id));
  for (const slot of retainedSlots) {
    if (slot.reviewState !== "confirmed" || !slot.performers) continue;
    for (const id of eventLineupPersonIds(slot)) sharedPeople.add(id);
  }
  return { keptParticipants, keptSlots, sharedPeople, personConfirmations };
}
type Retained = ReturnType<typeof retainedRows>;

function existingSlot(
  { slots, keyedSlots, requestedKeys }: Snapshot,
  { entry, personProfileId }: Resolved,
  keptSlots: Retained["keptSlots"],
) {
  // An earlier new booking must not take a recording from a later, explicitly keyed set.
  const existing = keyedSlots.get(entry.clientKey) ?? slots.find((slot) =>
    slot.clientKey === undefined &&
    !requestedKeys.has(slot._id) &&
    !keptSlots.has(slot._id) &&
    slot.startAt === entry.startAt &&
    slot.personProfileId === personProfileId &&
    (personProfileId !== undefined || slot.displayLabel === entry.performerLabel)
  );
  if (existing && keptSlots.has(existing._id)) throw new Error("Lineup keys must be unique.");
  return existing;
}

function streamForSlot({ entry, profile, personProfileId }: Resolved, existing: Slot | undefined) {
  const selectedStreamId =
    entry.selectedStreamId === undefined
      ? existing?.personProfileId === personProfileId
        ? existing?.selectedStreamId
        : undefined
      : (entry.selectedStreamId ?? undefined);
  if (
    selectedStreamId !== undefined &&
    !(existing?.personProfileId === personProfileId && existing?.selectedStreamId === selectedStreamId) &&
    (profile === undefined ||
      !canReadProfile("public", profile) ||
      !eventProfileStreamChoices(profile).some((choice) => choice.streamId === selectedStreamId))
  ) {
    throw new Error("Selected stream must belong to the performer's public streams.");
  }
  return selectedStreamId;
}
function retainedReview(existing: Slot | undefined, personProfileId: Id<"profiles"> | undefined) {
  if (existing && existing.personProfileId === personProfileId)
    return { confidence: existing.confidence, reviewState: existing.reviewState };
  return { confidence: 1, reviewState: "confirmed" as const };
}
function slotFields(
  { untimed, previousParticipant, event, now }: Snapshot,
  resolved: Resolved,
  existing: Slot | undefined,
  startAt: number,
) {
  const { entry, personProfileId, profile, performers } = resolved;
  const previousInput = existing ?? untimed.find((row) => row.clientKey === entry.clientKey);
  const broadcastInput = authoredBroadcastInput({
    value: entry.broadcastInput,
    previous: previousInput?.broadcastInput,
    samePerson: previousInput?.personProfileId === personProfileId,
    profile,
  });
  const selectedStreamId = streamForSlot(resolved, existing);
  const source = previousInput ?? previousParticipant(entry.clientKey);
  const fields = {
    selectedStreamId,
    broadcastInput,
    performers,
    eventId: event._id,
    clientKey: entry.clientKey,
    position: entry.position,
    eventStartAt: event.startAt,
    eventSortAt: eventSortAt(event),
    startAt,
    endAt: entry.endAt,
    personProfileId,
    displayLabel: entry.performerLabel,
    roleLabel: entry.roleLabel ?? "",
    sourceType: source?.sourceType ?? event.sourceType,
    sourceLabel: source?.sourceLabel ?? event.sourceLabel,
    sourceUrl: source?.sourceUrl,
    notes: source?.notes,
    ...retainedReview(existing, personProfileId),
    updatedAt: now,
  };
  return fields;
}

async function preserveAssignment({ db, now }: Snapshot, existing: Slot, fields: ReturnType<typeof slotFields>) {
  const { performers, personProfileId } = fields;
  if (performers === undefined) {
    await resetSlotAssignmentForPerformerChange(db, existing, fields, now);
  } else {
    const priorBilling = existing.performers ?? [
      { label: existing.displayLabel, personProfileId: existing.personProfileId, creditKey: LEGACY_LINEUP_CREDIT_KEY },
    ];
    const overlap = performers.some((person) =>
      priorBilling.some((prior, index) =>
        person.personProfileId && prior.personProfileId
          ? person.personProfileId === prior.personProfileId
          : (!person.personProfileId &&
              !prior.personProfileId &&
              person.creditKey === eventLineupCreditKey(prior, index)) ||
            person.label.trim().toLowerCase() === prior.label.trim().toLowerCase(),
      ),
    );
    if (existing.personProfileId !== personProfileId || (!personProfileId && !overlap && priorBilling.length > 0)) {
      await resetSlotAssignmentForPerformerChange(db, existing, fields, now, { billingReplaced: !overlap });
    }
  }
}

async function writeTimedSlot(
  snapshot: Snapshot,
  resolved: Resolved,
  keptSlots: Retained["keptSlots"],
  startAt: number,
) {
  const { db, now } = snapshot;
  const existing = existingSlot(snapshot, resolved, keptSlots);
  const fields = slotFields(snapshot, resolved, existing, startAt);
  if (existing !== undefined) {
    keptSlots.add(existing._id);
    await preserveAssignment(snapshot, existing, fields);
    await dropReplacedRecordings(db, existing, fields);
    await db.patch(existing._id, fields);
  } else await db.insert("eventSlots", { ...fields, createdAt: now });
}

async function writeUntimedEntry(
  { db, event, keyedSlots, untimed, previousParticipant, now }: Snapshot,
  { entry, personProfileId, profile, performers }: Resolved,
) {
  const source =
    untimed.find((row) => row.clientKey === entry.clientKey) ??
    keyedSlots.get(entry.clientKey) ??
    previousParticipant(entry.clientKey);
  const broadcastInput = authoredBroadcastInput({
    value: entry.broadcastInput,
    previous: source && "broadcastInput" in source ? source.broadcastInput : undefined,
    samePerson: source?.personProfileId === personProfileId,
    profile,
  });
  await db.insert("eventLineupEntries", {
    broadcastInput,
    ...(performers === undefined ? {} : { performers }),
    eventId: event._id,
    clientKey: entry.clientKey,
    position: entry.position,
    performerLabel: entry.performerLabel,
    personProfileId,
    roleLabel: entry.roleLabel,
    updatedAt: now,
    sourceType: source?.sourceType ?? event.sourceType,
    sourceLabel: source?.sourceLabel ?? event.sourceLabel,
    sourceUrl: source?.sourceUrl,
    notes: source?.notes,
  });
}

async function writeCredits(
  { db, event, now }: Snapshot,
  { entry, creditedIds }: Resolved,
  { keptParticipants, personConfirmations, sharedPeople }: Retained,
  matchedPeople: Set<Id<"profiles">>,
) {
  for (const personProfileId of creditedIds) {
    if (matchedPeople.has(personProfileId)) continue;
    matchedPeople.add(personProfileId);
    const { previous, confirmationState, confirmedAt } = personConfirmations.get(personProfileId)!;
    const fields = {
      eventId: event._id,
      personProfileId,
      roleLabel: entry.roleLabel ?? "",
      eventStartAt: event.startAt,
      eventEndAt: event.endAt ?? event.startAt,
      eventSortAt: eventSortAt(event),
      eventSortEndAt: eventSortEndAt(event),
      eventPublicationState: event.publicationState,
      eventStatus: event.eventStatus,
      confirmationState,
      confirmedAt,
      updatedAt: now,
      sharedLineupCredit: sharedPeople.has(personProfileId) ? (true as const) : undefined,
      slotOnlyCredit: undefined,
    };
    if (previous !== undefined) {
      keptParticipants.add(previous._id);
      await db.patch(previous._id, fields);
    } else
      await db.insert("eventParticipants", {
        ...fields,
        sourceType: event.sourceType,
        sourceLabel: event.sourceLabel,
      });
  }
}

/** Replaces the whole authored lineup. Call inside the authorized event mutation. */
export async function replaceEventLineup(
  db: DatabaseWriter,
  event: Doc<"events">,
  entries: EventLineupInput,
  now: number,
  options: LineupOptions = {},
): Promise<void> {
  const normalized = sanitizeEventLineupInput(entries);
  const snapshot = await lineupSnapshot(db, event, options, now, normalized);
  const { previousRows } = snapshot;
  if (
    !options.sharedLineup &&
    previousRows.some(
      (row) =>
        row.performers !== undefined &&
        !normalized.some((entry) => entry.clientKey === (row.clientKey ?? row._id) && entry.performers !== undefined),
    )
  ) {
    throw new Error("Reload the lineup before editing a shared set.");
  }
  const resolved = await Promise.all(normalized.map((entry) => resolveEntry(snapshot, entry)));
  const kept = retainedRows(snapshot, resolved);
  const { keptSlots } = kept;
  const matchedPeople = new Set<Id<"profiles">>();
  for (const row of resolved) {
    if (row.entry.startAt !== undefined) await writeTimedSlot(snapshot, row, keptSlots, row.entry.startAt);
    else await writeUntimedEntry(snapshot, row);
    await writeCredits(snapshot, row, kept, matchedPeople);
  }
  await removeReplacedRows(snapshot, kept);
}

async function removeReplacedRows(
  { db, slots, untimed, participants, now }: Snapshot,
  { keptSlots, keptParticipants, sharedPeople, personConfirmations }: Retained,
) {
  for (const slot of slots) {
    if (!keptSlots.has(slot._id)) await deleteEventSlot(db, slot);
  }
  for (const row of untimed) await db.delete(row._id);
  for (const row of participants) {
    if (!keptParticipants.has(row._id)) await db.delete(row._id);
    else if (row.sharedLineupCredit && !personConfirmations.has(row.personProfileId) && !sharedPeople.has(row.personProfileId)) {
      await db.patch(row._id, { sharedLineupCredit: undefined, updatedAt: now });
    }
  }
}

export function authoredLineup(db: DatabaseReader, eventId: Id<"events">, slots?: Slot[]) {
  return Promise.all([
    slots ??
      db
        .query("eventSlots")
        .withIndex("by_eventId", (q) => q.eq("eventId", eventId))
        .collect(),
    db
      .query("eventLineupEntries")
      .withIndex("by_eventId_position", (q) => q.eq("eventId", eventId))
      .collect(),
  ]);
}
