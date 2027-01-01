import { eventProfileBroadcastInputChoices } from "./_eventBroadcastSources";
import { LEGACY_LINEUP_CREDIT_KEY, eventLineupCreditKey, eventLineupPersonIds } from "./_eventLineup";
import { eventProfileStreamChoices } from "./_eventPlayback";
import {
  EVENT_ASSOCIATION_LIMIT,
  EVENT_ASSOCIATION_SCAN_LIMIT,
  EVENT_PREVIEW_DEFAULT_LIMIT,
  EVENT_PREVIEW_MAX_LIMIT,
  eventEndsAt,
  type PublicEvent,
  type PublicEventLineupEntry,
  type PublicEventPreview,
  type PublicEventRecord,
  type PublicEventSlotRecord,
} from "./_eventPublic.model";
import {
  publicLineup,
  safePublicEventMediaLink,
  toPublicEvent,
  toPublicEventPreviewFromRecord,
} from "./_eventPublic.projection";
import {
  getPublicEventRecord, getPublishedCommunity, rosterAssociationReads, type EventPreviewCache,
} from "./_eventPublic.roster";
import { UNKNOWN_EVENT_END_WINDOW_MS } from "./_eventRuntime";
import { compareCurrentFirstEvents, dateOnlyEventsEnabled, eventSortAt, linkedAppearancesEnabled } from "./_eventSchedule";
import type { Doc, Id } from "./_generated/dataModel";
import type { DatabaseReader } from "./_generated/server";
import { optionalField } from "./_publicFields";

export {
  type PublicEventRecord,
  type PublicEventPreview,
  type PublicEvent,
  type PublicEventLineupEntry,
} from "./_eventPublic.model";
export {
  toPublicEventPreviewFromRecord,
  toPublicEvent,
  isPublicEventPerformer,
  createOutputEventMediaLinks,
  createPublicEventMediaLinks,
  safePublicEventMediaLink,
  getPublicEventCommunityImage,
} from "./_eventPublic.projection";
export { getPublishedCommunity, getPublicEventMediaRecord } from "./_eventPublic.roster";

/** Only timed, confirmed slots are sets. Keep participant fallbacks and untimed
 * entries in the event lineup, including their effect on inferred end times. */
export async function getPublicSetRows(db: DatabaseReader, event: Doc<"events">) {
  return (await getPublicSetContext(db, event))?.rows ?? null;
}

export async function getPublicSetContext(db: DatabaseReader, event: Doc<"events">, onlyArtistId?: Id<"profiles">) {
  if (!event.slug || event.draftDiscardedAt !== undefined || event.moderationRemovedAt !== undefined ||
      event.eventStatus !== "scheduled") return null;
  const record = await getPublicEventRecord(db, event, {
    // History needs every timing barrier, but only profiles that supply the requested credit or label.
    includeAssociationMediaKits: false, lineupOnly: true, includeLineupPeople: true, onlyArtistId,
  });
  if (!record) return null;
  const community = record.community && { slug: record.community.slug, name: record.community.displayName };
  return { community, rows: publicSetRows(record) };
}

function publicSetRows(record: PublicEventRecord) {
  if (record.event.scheduleKind === "date_only") return [];
  const byId = new Map<string, PublicEventSlotRecord>(record.slots.map(row => [row.slot._id, row]));
  return publicLineup(record).flatMap(row => {
    const original = byId.get(row.key);
    if (!original || row.startAt === undefined) return [];
    const { slot, profile } = original;
    const credit = (label: string, person?: Doc<"profiles">) => person
      ? { label, profile: { id: person._id, slug: person.slug } } : { label };
    const artists = slot.performers?.map(person => credit(person.label,
      person.personProfileId ? record.visibleLineupPeople?.get(person.personProfileId) : undefined))
      ?? [credit(row.displayLabel, profile)];
    return [{ slot, summary: {
      id: slot._id, position: row.position, displayLabel: row.displayLabel,
      ...optionalField("roleLabel", row.roleLabel), startAt: row.startAt,
      ...(row.endAt !== undefined ? { endAt: row.endAt } : {}), artists,
    } }];
  });
}

// Use the same confirmed slots, shared billing and participant fallbacks as the
// public event page. No playback, media kit, world or outbound link is exported.
export async function getDisplayLineup(db: DatabaseReader, event: Doc<"events">) {
  if (!event.slug || event.moderationRemovedAt !== undefined || event.eventStatus !== "scheduled") return null;
  const record = await getPublicEventRecord(db, event, {
    includeAssociationMediaKits: false,
    lineupOnly: true,
    includeLineupPeople: true,
  });
  if (!record?.community) return null;
  const lineup = publicLineup(record).map(({ displayLabel, position, startAt, endAt }) => ({
    displayLabel,
    position,
    ...(startAt === undefined ? {} : { startAt }),
    ...(endAt === undefined ? {} : { endAt }),
  }));
  return {
    id: event._id,
    slug: event.slug,
    communitySlug: record.community.slug,
    communityName: record.community.displayName,
    title: event.title,
    status: event.eventStatus,
    ...(event.scheduleKind === "date_only"
      ? { scheduleKind: "date_only" as const, eventDate: event.eventDate }
      : {
          scheduleKind: "timed" as const,
          startAt: event.startAt,
          ...(event.endAt === undefined ? {} : { endAt: event.endAt }),
        }),
    lineup,
  };
}

export type ReusableLineupRow = Pick<PublicEventLineupEntry, "displayLabel" | "roleLabel" | "performers"> & {
  personSlug?: string;
  offsetMs?: number;
  durationMs?: number;
};

/** Reuse only public billing and authored timings. Inferred ends belong to the old event. */
export async function getReusableLineup(db: DatabaseReader, event: Doc<"events">): Promise<ReusableLineupRow[] | null> {
  const record = await getPublicEventRecord(db, event, {
    includeAssociationMediaKits: false, lineupOnly: true, includeLineupPeople: true,
  });
  if (!record?.community) return null;

  // Public billing may mention a contributed match that staff have never confirmed.
  const confirmed = new Set(record.participants.map(({ profile }) => profile.slug));
  const credit = (slug?: string) => slug && confirmed.has(slug) ? { personSlug: slug } : {};
  return publicLineup(record, false).map(row => ({
    displayLabel: row.displayLabel,
    ...optionalField("roleLabel", row.roleLabel),
    ...(row.performers === undefined
      ? credit(row.performer?.slug)
      : { performers: row.performers.map(({ label, personSlug }) => ({ label, ...credit(personSlug) })) }),
    ...(row.startAt === undefined || event.startAt === undefined ? {} : {
      offsetMs: row.startAt - event.startAt,
      ...(row.endAt === undefined ? {} : { durationMs: row.endAt - row.startAt }),
    }),
  }));
}

export async function getPublicEventBySlug(
  db: DatabaseReader,
  event: Doc<"events"> | null,
  options: { includeAssociationMediaKits?: boolean; playbackOnly?: boolean } = {},
): Promise<PublicEvent | null> {
  if (event === null) {
    return null;
  }

  // Only eventLive discovery uses playbackOnly. It selects sources from timed slots and media links.
  const record = await getPublicEventRecord(db, event, { ...options, includeLineupPeople: !options.playbackOnly });
  const projected = record === null ? null : toPublicEvent(record, true, options.playbackOnly);
  if (projected === null || event.seriesId === undefined) {
    return projected;
  }

  const series = await db.get(event.seriesId);

  return series === null || series.state === "removed" ? projected : { ...projected, seriesId: series._id };
}

/** Caller must authorize event operations before requesting unpublished content. */
export async function getEventForHost(db: DatabaseReader, event: Doc<"events">): Promise<PublicEvent | null> {
  const record = await getPublicEventRecord(db, event, { includeUnpublished: true, includeLineupPeople: true });
  const projected = record === null ? null : toPublicEvent(record, false);
  return (
    projected && {
      ...projected,
      lineup: projected.lineup.map((row) =>
        row.performers === undefined
          ? row
          : {
              ...row,
              ...optionalField("performer", projected.slots.find((slot) => slot.playbackKey === row.key)?.performer),
            },
      ),
    }
  );
}

export async function getEventForEditor(db: DatabaseReader, event: Doc<"events">) {
  const record = await getPublicEventRecord(db, event, {
    includeAssociationMediaKits: false,
    includeUnpublished: true,
    includeLineupPeople: true,
  });
  const projected = record === null ? null : toPublicEvent(record, false);
  const authoredMediaLinks = (event.mediaLinks ?? []).flatMap(safePublicEventMediaLink);
  const [community, worldAssociations, participantAssociations, slotAssociations] = await Promise.all([
    event.communityProfileId === undefined ? null : db.get(event.communityProfileId),
    db
      .query("eventWorlds")
      .withIndex("by_eventId", (query) => query.eq("eventId", event._id))
      .collect(),
    ...rosterAssociationReads(db, event._id),
  ]);
  // These IDs are an opaque snapshot, not client authority. The update path
  // scopes them back to this event and uses the submitted slug/row to tell an
  // unchanged association from a replacement. Capturing every loaded row also
  // covers a profile or world becoming private after the editor rendered.
  const preservedWorldAssociationIds = worldAssociations.map((association) => association._id);
  const editableWorldAssociation = editableWorld(projected, record);
  const preservedParticipantAssociationIds = participantAssociations.map((association) => association._id);
  const preservedSlotAssociationIds = slotAssociations.map((association) => association._id);
  const representedPersonIds = representedPeople(record);
  function editableBilling(
    projectedBilling: PublicEventLineupEntry["performers"],
    stored: Doc<"eventSlots">["performers"],
  ) {
    return projectedBilling?.map((person, index) => ({
      ...person,
      previousCreditKey: eventLineupCreditKey(stored?.[index], index),
    }));
  }
  const series = event.seriesId === undefined ? null : await db.get(event.seriesId);
  const retainedLineupAssociations = {
    participantIds: participantAssociations
      .filter((row) => !representedPersonIds.has(row.personProfileId))
      .map((row) => row._id),
    slotIds: slotAssociations
      .filter((row) => !projected?.slots.some((slot) => slot.playbackKey === row._id))
      .map((row) => row._id),
  };
  return projected === null
    ? null
    : {
        ...projected,
        updatedAt: event.updatedAt,
        usesCanonicalLineup:
          event.sourceType === "contributor" ||
          Boolean(record?.lineupEntries?.length) ||
          slotAssociations.some((slot) => slot.clientKey !== undefined),
        lineup: projected.lineup.map((row) => {
          const { untimed, timed, input, profile } = editorLineupSource(record, row);
          return {
            ...row,
            key: untimed?.entry.clientKey ?? row.key,
            ...optionalField(
              "performers",
              editableBilling(row.performers, untimed?.entry.performers ?? timed?.slot.performers),
            ),
            ...optionalField("broadcastInput", input),
            ...optionalField("feedPersonSlug", profile?.slug),
            ...optionalField(
              "previousCreditKey",
              (untimed || timed) && row.performers === undefined ? LEGACY_LINEUP_CREDIT_KEY : undefined,
            ),
            broadcastInputChoices: profile === undefined ? [] : eventProfileBroadcastInputChoices(profile),
          };
        }),
        slots: projected.slots.map((slot) => {
          const source = record?.slots.find((entry) => entry.slot._id === slot.playbackKey);
          return {
            ...slot,
            ...(source?.slot.clientKey !== undefined ? { clientKey: source.slot.clientKey } : {}),
            ...optionalField(
              "previousCreditKey",
              source && source.slot.performers === undefined ? LEGACY_LINEUP_CREDIT_KEY : undefined,
            ),
            ...optionalField(
              "performers",
              editableBilling(
                projected.lineup.find((row) => row.key === slot.playbackKey)?.performers,
                source?.slot.performers,
              ),
            ),
            ...(source?.slot.selectedStreamId !== undefined ? { selectedStreamId: source.slot.selectedStreamId } : {}),
            ...optionalField("broadcastInput", source?.slot.broadcastInput),
            broadcastInputChoices:
              source?.profile === undefined ? [] : eventProfileBroadcastInputChoices(source.profile),
            streamChoices: source?.profile === undefined ? [] : eventProfileStreamChoices(source.profile),
          };
        }),
        ...(community?.profileType === "community"
          ? {
              communityName: community.displayName,
              communitySlug: community.slug,
            }
          : {}),
        authoredMediaLinks,
        ...optionalField("notes", event.notes),
        retainedLineupAssociations,
        preservedParticipantAssociationIds,
        preservedSlotAssociationIds,
        preservedWorldAssociationIds,
        ...(editableWorldAssociation === undefined ? {} : { editableWorldAssociation }),
        preservedCommunityProfileId: event.communityProfileId,
        publicationState: event.publicationState,
        series:
          series === null
            ? null
            : {
                id: series._id as string,
                title: series.title,
                ...optionalField("summary", series.summary),
                timezone: series.timezone,
                ...optionalField("venueLabel", series.venueLabel),
                ...optionalField("worldSlug", series.worldSlug),
                ...optionalField("sourceUrl", series.sourceUrl),
                ...optionalField("bannerImageUrl", series.bannerImageUrl),
                ...optionalField("thumbnailImageUrl", series.thumbnailImageUrl),
                ...optionalField("mediaLinks", series.mediaLinks),
                ...optionalField("watchMode", series.watchMode),
                ...optionalField("watchSurfaceEnabled", series.watchSurfaceEnabled),
                rule: series.rule,
                startsOn: series.startsOn,
                ...optionalField("endsOn", series.endsOn),
                ...optionalField("count", series.count),
                state: series.state,
              },
        overrides: event.overrides ?? [],
      };
}

/** Match the full public lineup, including shared billing outside the three preview slots. */
function previewProfileIds(record: PublicEventRecord, includeCommunity: boolean) {
  const ids = new Set(record.participants.map(({ profile }) => profile._id));
  if (includeCommunity && record.community) ids.add(record.community._id);
  const rows = [
    ...(record.event.scheduleKind === "date_only" ? [] : record.slots.map(({ slot, profile }) => ({ entry: slot, profile }))),
    ...(record.lineupEntries ?? []),
  ];
  for (const { entry, profile } of rows) {
    for (const id of eventLineupPersonIds(entry)) {
      if (profile?._id === id || record.visibleLineupPeople?.has(id)) ids.add(id);
    }
  }
  return ids;
}

type PreviewOptions = {
  now?: number;
  limit?: number;
  order?: "start" | "input";
  includeDiscoveryCredits?: boolean;
  includeClubCredits?: boolean;
  person?: {
    id: Id<"profiles">;
    confirmedEventIds: ReadonlySet<Id<"events">>;
    rosterLimit: number;
    staleRowLimit: number;
  };
};

function previewLimit(limit = EVENT_PREVIEW_DEFAULT_LIMIT) {
  return Math.max(1, Math.min(Math.floor(limit) || 1, EVENT_PREVIEW_MAX_LIMIT));
}

type EventCard = PublicEventPreview & { discoveryProfileIds?: string[] };

function readPreviewRecord(
  db: DatabaseReader, event: Doc<"events">, options: PreviewOptions, previewCache: EventPreviewCache,
) {
  const { person, includeClubCredits, includeDiscoveryCredits } = options;
  return getPublicEventRecord(db, event, {
    includeAssociationMediaKits: false,
    includeLineupPeople: includeDiscoveryCredits || includeClubCredits || !!person,
    requireLineupPersonId: person?.confirmedEventIds.has(event._id) ? undefined : person?.id,
    previewCache,
  });
}

function previewCard(record: PublicEventRecord, options: PreviewOptions): EventCard | null {
  const { person, now, includeClubCredits, includeDiscoveryCredits } = options;
  if (person) {
    const artists = previewProfileIds(record, false);
    if (!artists.has(person.id)) return null;
    return {
      ...toPublicEventPreviewFromRecord(record, { now }),
      appearanceConfirmed: person.confirmedEventIds.has(record.event._id),
      performerCount: artists.size,
    };
  }
  const preview = toPublicEventPreviewFromRecord(record, { now, includeClubCredits });
  return includeDiscoveryCredits ? { ...preview, discoveryProfileIds: [...previewProfileIds(record, true)] } : preview;
}

// Reserve both tables' full limits before starting each parallel lookup.
const LINEUP_PROBE_ROWS = 2 * EVENT_ASSOCIATION_LIMIT;

function remainingLineupProbes(cache: EventPreviewCache, staleRowLimit: number) {
  return Math.floor((staleRowLimit - cache.staleLineupRows) / LINEUP_PROBE_ROWS);
}

async function previewCards(
  db: DatabaseReader, events: Doc<"events">[], limit: number, options: PreviewOptions, cache: EventPreviewCache,
) {
  const cards: EventCard[] = [];
  const staleLinks = new Set<Id<"events">>();
  const { person } = options;
  async function fill(candidates: Doc<"events">[], remaining: number, staleRowLimit?: number) {
    let offset = 0;
    while (cards.length < limit && remaining > 0 && offset < candidates.length) {
      const probes = staleRowLimit === undefined ? limit : remainingLineupProbes(cache, staleRowLimit);
      if (probes < 1) break;
      const batch = candidates.slice(offset, offset + Math.min(probes, remaining, limit - cards.length));
      offset += batch.length;
      const records = await Promise.all(batch.map(event => readPreviewRecord(db, event, options, cache)));
      for (const [index, record] of records.entries()) {
        // Stale links stop at the raw lineup and consume no full roster read.
        if (!record) {
          staleLinks.add(batch[index]._id);
          continue;
        }
        remaining--;
        const card = previewCard(record, options);
        if (card) cards.push(card);
      }
    }
    return { offset, remaining };
  }
  const { offset, remaining } = await fill(
    person ? events : events.slice(0, limit), person?.rosterLimit ?? limit, person?.staleRowLimit,
  );
  if (person && cards.length < limit && offset < events.length) {
    const fallback = events.slice(offset).filter(event => person.confirmedEventIds.has(event._id));
    await fill(fallback, limit);
  }
  return { cards, staleLinks, remaining };
}

export async function getPublicEventPreviews(
  db: DatabaseReader,
  events: Doc<"events">[],
  options: PreviewOptions = {},
): Promise<EventCard[]> {
  return (await readEventPreviews(db, events, options)).cards;
}

function previewCache(): EventPreviewCache {
  return { profiles: new Map(), worlds: new Map(), staleLineupRows: 0 };
}

async function readEventPreviews(db: DatabaseReader, events: Doc<"events">[], options: PreviewOptions, cache = previewCache()) {
  const readable = await readablePreviewEvents(db, events, options, cache);
  return previewCards(db, readable, previewLimit(options.limit), options, cache);
}

async function readablePreviewEvents(
  db: DatabaseReader, events: Doc<"events">[], options: PreviewOptions, cache: EventPreviewCache,
) {
  const now = options.now;
  const eligibleEvents = events.filter(
    (event) =>
      event.publicationState === "published" &&
      event.eventStatus === "scheduled" &&
      (now === undefined || eventEndsAt(event) >= now),
  );
  const orderedEvents =
    options.order === "input"
      ? eligibleEvents
      : eligibleEvents.sort((first, second) => eventSortAt(first) - eventSortAt(second));
  // Deduplicate reads within this query. Each event still checks its own associations.
  return (
    await Promise.all(
      orderedEvents.map(async (event) => ({
        event,
        communityIsReadable:
          event.communityProfileId === undefined || (await getPublishedCommunity(db, event, cache.profiles)) !== undefined,
      })),
    )
  )
    .filter(({ communityIsReadable }) => communityIsReadable)
    .map(({ event }) => event);
}

export async function getPublicCommunityHostedEvents(
  db: DatabaseReader,
  communityProfileId: Id<"profiles">,
  now: number,
  limit = EVENT_PREVIEW_DEFAULT_LIMIT,
): Promise<PublicEventPreview[]> {
  return (await getPublicCommunityEventContext(db, communityProfileId, now, false, limit)).hostedEvents;
}

export type RecentClubSlot = PublicEventPreview["nextSlots"][number] & Pick<PublicEventLineupEntry, "performers">;

export async function getPublicCommunityEventContext(
  db: DatabaseReader,
  communityProfileId: Id<"profiles">,
  now: number,
  includeRecent: boolean,
  limit = EVENT_PREVIEW_DEFAULT_LIMIT,
): Promise<{
  hostedEvents: PublicEventPreview[];
  recentEvents?: Array<Omit<PublicEventPreview, "nextSlots"> & { nextSlots: RecentClubSlot[] }>;
}> {
  const [startedCandidates, upcoming] = await Promise.all([
    db
      .query("events")
      .withIndex(
        dateOnlyEventsEnabled()
          ? "by_communityProfileId_publicationState_eventStatus_sortAt"
          : "by_communityProfileId_publicationState_eventStatus_startAt",
        (query) =>
          query
            .eq("communityProfileId", communityProfileId)
            .eq("publicationState", "published")
            .eq("eventStatus", "scheduled")
            .lt(dateOnlyEventsEnabled() ? "sortAt" : "startAt", now),
      )
      .order("desc")
      .take(EVENT_ASSOCIATION_SCAN_LIMIT),
    db
      .query("events")
      .withIndex(
        dateOnlyEventsEnabled()
          ? "by_communityProfileId_publicationState_eventStatus_sortAt"
          : "by_communityProfileId_publicationState_eventStatus_startAt",
        (query) =>
          query
            .eq("communityProfileId", communityProfileId)
            .eq("publicationState", "published")
            .eq("eventStatus", "scheduled")
            .gte(dateOnlyEventsEnabled() ? "sortAt" : "startAt", now),
      )
      .take(EVENT_ASSOCIATION_SCAN_LIMIT),
  ]);
  const started = startedCandidates
    .filter((event) => eventEndsAt(event) >= now)
    .sort((first, second) => compareCurrentFirstEvents(first, second, now));
  // The index scopes every candidate to this one club. Use the same past
  // scan for current and recent events, and expand only the visible rows.
  const count = Math.max(1, Math.min(limit, EVENT_PREVIEW_MAX_LIMIT));
  const [hostedEvents, recentEvents] = await Promise.all([
    getPublicEventPreviews(db, [...started, ...upcoming].slice(0, count), { now, limit, order: "input" }),
    includeRecent
      ? getPublicEventPreviews(db, startedCandidates.filter(event => eventEndsAt(event) < now).slice(0, 6), {
          limit: 6, order: "input", includeClubCredits: true,
        })
      : undefined,
  ]);
  return { hostedEvents, ...(recentEvents ? { recentEvents } : {}) };
}

export async function getPublicPersonUpcomingEvents(
  db: DatabaseReader,
  personProfileId: Id<"profiles">,
  now: number,
  limit = EVENT_PREVIEW_DEFAULT_LIMIT,
): Promise<PublicEventPreview[]> {
  return (await getPublicPersonEventContext(db, personProfileId, now, limit)).upcomingEvents;
}

function personSlots(db: DatabaseReader, personId: Id<"profiles">, now: number, started: boolean, limit: number) {
  return db.query("eventSlots")
    .withIndex("by_personProfileId_reviewState_startAt", q => {
      const slots = q.eq("personProfileId", personId).eq("reviewState", "confirmed");
      return started ? slots.lt("startAt", now) : slots.gte("startAt", now);
    })
    .order(started ? "desc" : "asc")
    .take(limit);
}

// A public slot predating participant synchronization can supply a link,
// never confirmation. Any existing decision (including a dispute) wins.
async function slotOnlyEvents(
  db: DatabaseReader, personId: Id<"profiles">, slots: Doc<"eventSlots">[], known: Doc<"eventParticipants">[],
) {
  const ids = new Set(slots.filter(slot => eventLineupPersonIds(slot).includes(personId)).map(slot => slot.eventId));
  for (const link of known) ids.delete(link.eventId);
  const events = await Promise.all([...ids].map(async eventId => {
    const credit = await db.query("eventParticipants")
      .withIndex("by_eventId_personProfileId_confirmationState", q =>
        q.eq("eventId", eventId).eq("personProfileId", personId))
      .first();
    if (credit) return null;
    const event = await db.get(eventId);
    if (!event || event.scheduleKind === "date_only" || event.startAt === undefined ||
        event.publicationState !== "published" || event.eventStatus !== "scheduled" ||
        event.moderationRemovedAt !== undefined || event.draftDiscardedAt !== undefined) return null;
    return event;
  }));
  return events.filter(event => event !== null);
}

async function personEventSources(
  db: DatabaseReader, personProfileId: Id<"profiles">, now: number, pageSize: number,
) {
  // ponytail: Current events use a bounded started-candidate scan. If real volume
  // can hide a valid multi-day event, replace this with indexed active state.
  const useSortAt = dateOnlyEventsEnabled();
  const index: "eventSortAt" | "eventStartAt" = useSortAt ? "eventSortAt" : "eventStartAt";
  function participants(state: "confirmed" | "unconfirmed", started: boolean) {
    return db
      .query("eventParticipants")
      .withIndex(
        useSortAt
          ? "by_person_confirmation_publication_status_sort"
          : "by_person_confirmation_publication_status_start",
        (query) => {
          const links = query
            .eq("personProfileId", personProfileId)
            .eq("confirmationState", state)
            .eq("eventPublicationState", "published")
            .eq("eventStatus", "scheduled");
          return started ? links.lt(index, now) : links.gte(index, now);
        },
      )
      .order(started ? "desc" : "asc")
      // Keep a second page of keys in index order, including timestamp ties.
      // Only expand it if there is still room in the preview and read budget.
      .take(state === "confirmed" ? EVENT_ASSOCIATION_SCAN_LIMIT : 2 * pageSize);
  }
  // These links find candidates only. Neither profile visibility nor a shared
  // stream selection changes the club's confirmation decision.
  const includeLinked = linkedAppearancesEnabled();
  const [started, linkedStarted, upcoming, linkedUpcoming, pastSlots, futureSlots] = await Promise.all([
    participants("confirmed", true),
    includeLinked ? participants("unconfirmed", true) : [],
    participants("confirmed", false),
    includeLinked ? participants("unconfirmed", false) : [],
    includeLinked ? personSlots(db, personProfileId, now, true, pageSize) : [],
    includeLinked ? personSlots(db, personProfileId, now, false, pageSize) : [],
  ]);
  const legacy = await slotOnlyEvents(
    db, personProfileId, [...pastSlots, ...futureSlots], [...started, ...upcoming, ...linkedStarted, ...linkedUpcoming],
  );
  return { started, linkedStarted, upcoming, linkedUpcoming, legacy, index };
}

async function creditEvents(db: DatabaseReader, links: Doc<"eventParticipants">[]) {
  const ids = new Set(links.map(link => link.eventId));
  const events = await Promise.all([...ids].map(id => db.get(id)));
  return events.filter((event): event is Doc<"events"> =>
    event !== null && event.moderationRemovedAt === undefined && event.draftDiscardedAt === undefined);
}

// Future confirmations are indexed in schedule order. Stop once the main
// and fallback rosters both have room to fill, continuing past hidden hosts.
async function confirmedFutureEvents(
  db: DatabaseReader, now: number, links: Doc<"eventParticipants">[], cache: EventPreviewCache, limit: number,
) {
  const visible: Doc<"events">[] = [];
  for (let offset = 0; offset < links.length && visible.length < limit; offset += EVENT_ASSOCIATION_LIMIT) {
    const page = await creditEvents(db, links.slice(offset, offset + EVENT_ASSOCIATION_LIMIT));
    visible.push(...await readablePreviewEvents(db, page, { now, order: "input" }, cache));
  }
  return visible;
}

async function personPreviewEvents(
  db: DatabaseReader, now: number, started: Doc<"eventParticipants">[], upcoming: Doc<"eventParticipants">[],
  legacy: Doc<"events">[] = [], confirmed: Doc<"events">[] = [],
) {
  // Current caches retain long events. Recent starts recover old no-end caches.
  const current = started.filter(link => {
    const start = link.eventSortAt ?? link.eventStartAt;
    return Math.max(link.eventSortEndAt ?? 0, link.eventEndAt ?? 0) >= now ||
      (start !== undefined && start >= now - UNKNOWN_EVENT_END_WINDOW_MS);
  });
  const events = await creditEvents(db, [...current, ...upcoming]);
  const distinct = new Map([...confirmed, ...events, ...legacy].map(event => [event._id, event]));
  return [...distinct.values()].sort((first, second) => compareCurrentFirstEvents(first, second, now));
}

export async function getPublicPersonEventContext(
  db: DatabaseReader, personProfileId: Id<"profiles">, now: number, limit = EVENT_PREVIEW_DEFAULT_LIMIT,
) {
  // Person profiles have a six-card read budget. Callers can request fewer,
  // but the larger general event limit must not expand either scan or fallback.
  const count = Math.min(previewLimit(limit), EVENT_PREVIEW_DEFAULT_LIMIT);
  const pageSize = 3 * count;
  const { started, upcoming, linkedStarted, linkedUpcoming, legacy, index } =
    await personEventSources(db, personProfileId, now, pageSize);
  const confirmations = [...started, ...upcoming];
  // Both pages share one allowance for stale rows. Smaller confirmed
  // scans leave more room to check older or later links.
  const spare = 2 * EVENT_ASSOCIATION_SCAN_LIMIT - confirmations.length;
  const staleRowLimit = EVENT_PREVIEW_DEFAULT_LIMIT * LINEUP_PROBE_ROWS + spare;
  const confirmedEventIds = new Set(confirmations.map(link => link.eventId));
  const person = { id: personProfileId, confirmedEventIds, rosterLimit: 2 * count, staleRowLimit };
  const cache = previewCache();
  const history = [...started, ...linkedStarted.slice(0, pageSize)];
  const future = await confirmedFutureEvents(db, now, upcoming, cache, person.rosterLimit + count);
  const events = await personPreviewEvents(db, now, history, linkedUpcoming.slice(0, pageSize), legacy, future);
  const { cards, staleLinks, remaining } = await readEventPreviews(db, events, {
    now, order: "input", limit: count, person,
  }, cache);
  if (cards.length < count && remaining > 0 && remainingLineupProbes(cache, staleRowLimit) > 0) {
    // A cancelled or ended event can leave a gap before any roster is read.
    // Share both budgets across pages and keep ended events eligible for history.
    const older = linkedStarted.slice(pageSize);
    const later = linkedUpcoming.slice(pageSize);
    if (older.length || later.length) {
      history.push(...older);
      const more = await personPreviewEvents(db, now, older, later);
      const seen = new Set(events.map(event => event._id));
      const extra = await readEventPreviews(db, more.filter(event => !seen.has(event._id)), {
        now, order: "input", limit: count - cards.length, person: { ...person, rosterLimit: remaining },
      }, cache);
      for (const id of extra.staleLinks) staleLinks.add(id);
      cards.push(...extra.cards);
      cards.sort((a, b) => compareCurrentFirstEvents(a, b, now));
    }
  }
  const slotHistory = legacy.filter(event => event.startAt !== undefined && event.startAt < now).map(event => ({
    eventId: event._id, confirmationState: "unconfirmed" as const, _creationTime: event._creationTime,
    eventStartAt: event.startAt, eventSortAt: eventSortAt(event),
  }));
  // A current event with no matching public lineup row cannot supply a completed set either.
  return {
    upcomingEvents: cards,
    startedCandidates: [...history, ...slotHistory].filter(link => !staleLinks.has(link.eventId)).sort(
      (a, b) => (b[index] ?? 0) - (a[index] ?? 0) || b._creationTime - a._creationTime,
    ),
  };
}

function editableWorld(projected: PublicEvent | null, record: PublicEventRecord | null) {
  const representedSlug = projected?.worlds[0]?.slug;
  const representedWorld =
    representedSlug === undefined ? undefined : record?.worlds.find((entry) => entry.world.slug === representedSlug);
  return representedWorld === undefined
    ? undefined
    : {
        associationId: representedWorld.association._id,
        worldSlug: representedWorld.world.slug,
      };
}
function representedPeople(record: PublicEventRecord | null) {
  return new Set([
    ...(record?.slots.flatMap((row) => eventLineupPersonIds(row.slot)) ?? []),
    ...(record?.lineupEntries?.flatMap((row) => eventLineupPersonIds(row.entry)) ?? []),
    ...(record?.participants.map((row) => row.profile._id) ?? []),
  ]);
}
function editorLineupSource(record: PublicEventRecord | null, row: PublicEventLineupEntry) {
  const untimed = record?.lineupEntries?.find((entry) => entry.entry._id === row.key);
  const timed = record?.slots.find((entry) => entry.slot._id === row.key);
  const input = untimed?.entry.broadcastInput ?? timed?.slot.broadcastInput;
  const profile = untimed?.profile ?? timed?.profile;
  return { untimed, timed, input, profile };
}
