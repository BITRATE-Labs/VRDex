import { eventLineupPersonIds } from "./_eventLineup";
import { eventOutputIsAuthorized } from "./_eventOutputSetup";
import {
  EVENT_ASSOCIATION_LIMIT,
  sessionLabel,
  type PublicEventLineupRecord,
  type PublicEventParticipantRecord,
  type PublicEventRecord,
  type PublicEventSlotRecord,
} from "./_eventPublic.model";
import { isPublicEventPerformer, publicEventCommunityImage, publicProfileCardImage } from "./_eventPublic.projection";
import type { Doc, Id } from "./_generated/dataModel";
import type { DatabaseReader } from "./_generated/server";
import { getPublicProfileMediaKit } from "./_profileAssets";
import { canReadProfile } from "./_profilePermissions";
import { optionalField } from "./_publicFields";

export type EventPreviewCache = {
  profiles: Map<Id<"profiles">, Promise<Doc<"profiles"> | null>>;
  worlds: Map<Id<"worlds">, Promise<Doc<"worlds"> | null>>;
  staleLineupRows: number;
};

export async function getPublishedCommunity(
  db: DatabaseReader,
  event: Pick<Doc<"events">, "communityProfileId">,
  profileCache?: EventPreviewCache["profiles"],
) {
  if (event.communityProfileId === undefined) {
    return undefined;
  }

  let pending = profileCache?.get(event.communityProfileId);
  if (pending === undefined) {
    pending = db.get(event.communityProfileId);
    profileCache?.set(event.communityProfileId, pending);
  }
  const community = await pending;

  if (community === null || community.profileType !== "community" || !canReadProfile("public", community)) {
    return undefined;
  }

  return community;
}

async function getPublicEventWorldRecords(db: DatabaseReader, event: Doc<"events">, cache?: EventPreviewCache) {
  const associations = await db
    .query("eventWorlds")
    .withIndex("by_eventId", (query) => query.eq("eventId", event._id))
    .take(EVENT_ASSOCIATION_LIMIT);

  const records = await Promise.all(
    associations
      .filter(
        (association) =>
          association.confirmationState === "confirmed" ||
          (event.sourceType === "contributor" &&
            association.sourceType === "contributor" &&
            association.confirmationState === "unconfirmed"),
      )
      .map(async (association) => {
        const pending = cache?.worlds.get(association.worldId) ?? db.get(association.worldId);
        cache?.worlds.set(association.worldId, pending);
        const world = await pending;

        if (world === null || world.publicationState !== "published") {
          return null;
        }

        return { association, world };
      }),
  );

  return records.filter(
    (record): record is { association: Doc<"eventWorlds">; world: Doc<"worlds"> } => record !== null,
  );
}

type RosterLoadOptions = {
  includeMediaKit?: boolean;
  onlyArtistId?: Id<"profiles">;
  profileCache?: EventPreviewCache["profiles"];
  mediaKitCache?: Map<Id<"profiles">, ReturnType<typeof getPublicProfileMediaKit>>;
};

function loadRosterProfile(
  db: DatabaseReader,
  id: Id<"profiles">,
  options: RosterLoadOptions,
  slot?: Doc<"eventSlots">,
) {
  const artist = options.onlyArtistId;
  if (artist && id !== artist) {
    // A generic shared set takes its public label from the selected feed.
    // Only that slot may use the feed profile, never the rest of the roster.
    if (
      slot?.personProfileId !== id ||
      !sessionLabel.test(slot.displayLabel) ||
      !slot.performers?.some((person) => person.personProfileId === artist)
    ) return Promise.resolve(null);
  }
  const existing = options.profileCache?.get(id);
  if (existing !== undefined) return existing;
  const pending = db.get(id);
  options.profileCache?.set(id, pending);
  return pending;
}

function loadRosterMediaKit(db: DatabaseReader, profile: Doc<"profiles">, options: RosterLoadOptions) {
  const existing = options.mediaKitCache?.get(profile._id);
  if (existing !== undefined) return existing;
  const pending = getPublicProfileMediaKit(db, profile, { surface: "discovery" });
  options.mediaKitCache?.set(profile._id, pending);
  return pending;
}

async function rosterAppearance(db: DatabaseReader, profile: Doc<"profiles">, options: RosterLoadOptions) {
  if (options.includeMediaKit === false) return { imageUrl: publicProfileCardImage(profile) };
  const mediaKit = await loadRosterMediaKit(db, profile, options);
  return {
    imageUrl:
      mediaKit.profileImage?.imageUrl ??
      mediaKit.primaryLogo?.imageUrl ??
      publicProfileCardImage(profile, mediaKit.automaticAvatarImageUrl),
    avatarAppearance: mediaKit.avatarAppearance,
  };
}

export function rosterAssociationReads(db: DatabaseReader, eventId: Id<"events">) {
  return [
    db
      .query("eventParticipants")
      .withIndex("by_eventId", (query) => query.eq("eventId", eventId))
      .collect(),
    db
      .query("eventSlots")
      .withIndex("by_eventId", (query) => query.eq("eventId", eventId))
      .collect(),
  ] as const;
}

async function getPublicEventParticipantRecords(
  db: DatabaseReader,
  event: Doc<"events">,
  options: RosterLoadOptions = {},
) {
  const associations = await db
    .query("eventParticipants")
    .withIndex("by_eventId", (query) => query.eq("eventId", event._id))
    .filter((query) => query.eq(query.field("confirmationState"), "confirmed"))
    .take(EVENT_ASSOCIATION_LIMIT);

  const records: Array<PublicEventParticipantRecord | null> = await Promise.all(
    associations.map(async (association) => {
      const profile = await loadRosterProfile(db, association.personProfileId, options);

      if (!isPublicEventPerformer(profile)) {
        return null;
      }

      return { association, profile, ...(await rosterAppearance(db, profile, options)) };
    }),
  );

  return records.filter((record): record is PublicEventParticipantRecord => record !== null);
}

async function readLineupRows(db: DatabaseReader, event: Doc<"events">) {
  const [slots, entries] = await Promise.all([
    db.query("eventSlots")
      .withIndex("by_eventId_reviewState_startAt", q => q.eq("eventId", event._id).eq("reviewState", "confirmed"))
      .take(EVENT_ASSOCIATION_LIMIT),
    db.query("eventLineupEntries")
      .withIndex("by_eventId_position", q => q.eq("eventId", event._id))
      .take(EVENT_ASSOCIATION_LIMIT),
  ]);
  return { slots, entries };
}

function hasLineupCredit(
  event: Doc<"events">, rows: Awaited<ReturnType<typeof readLineupRows>>, personId: Id<"profiles">,
  cache?: EventPreviewCache,
) {
  const matches = (row: Doc<"eventSlots"> | Doc<"eventLineupEntries">) => eventLineupPersonIds(row).includes(personId);
  if (rows.entries.some(matches) || (event.scheduleKind !== "date_only" && rows.slots.some(matches))) return true;
  if (cache) cache.staleLineupRows += rows.slots.length + rows.entries.length;
  return false;
}

async function getPublicEventSlotRecords(db: DatabaseReader, slots: Doc<"eventSlots">[], options: RosterLoadOptions) {
  const records: Array<PublicEventSlotRecord | null> = await Promise.all(
    slots.map(async (slot) => {
      if (slot.personProfileId === undefined) {
        return { slot };
      }

      const profile = await loadRosterProfile(db, slot.personProfileId, options, slot);

      if (!isPublicEventPerformer(profile)) {
        return { slot };
      }

      return { slot, profile, ...(await rosterAppearance(db, profile, options)) };
    }),
  );

  return records.filter((record): record is PublicEventSlotRecord => record !== null);
}

async function getPublicEventLineupRecords(
  db: DatabaseReader,
  entries: Doc<"eventLineupEntries">[],
  options: RosterLoadOptions,
): Promise<PublicEventLineupRecord[]> {
  return Promise.all(
    entries.map(async (entry) => {
      if (entry.personProfileId === undefined) return { entry };
      const profile = await loadRosterProfile(db, entry.personProfileId, options);
      if (!isPublicEventPerformer(profile)) return { entry };
      return { entry, profile, ...(await rosterAppearance(db, profile, options)) };
    }),
  );
}

export async function getPublicEventMediaRecord(db: DatabaseReader, event: Doc<"events">) {
  if (event.eventStatus === "cancelled") {
    return { mediaOutputs: [] };
  }

  const programs = await db
    .query("eventMediaPrograms")
    .withIndex("by_eventId", (query) => query.eq("eventId", event._id))
    .take(10);
  const mediaProgram = programs
    .filter((program) => new Set(["ready", "starting", "live", "hold", "fallback"]).has(program.state))
    .sort((first, second) => second.updatedAt - first.updatedAt)[0];

  if (mediaProgram === undefined) {
    return { mediaOutputs: [] };
  }

  const outputs = await db
    .query("eventMediaOutputs")
    .withIndex("by_programId_state", (query) => query.eq("programId", mediaProgram._id))
    .take(20);
  const currentOutput =
    mediaProgram.currentOutputId === undefined ? undefined : await db.get(mediaProgram.currentOutputId);
  // Registry revocation removes managed destinations from public watch metadata,
  // including the program's cached links. Authored event/DJ links are independent.
  const canProjectOutput = (output: Doc<"eventMediaOutputs">) =>
    output.eventId === event._id &&
    output.programId === mediaProgram._id &&
    (output._id === mediaProgram.currentOutputId ||
      (output.type === "external_rtmp" && !!output.twitchSetup && output.simulcastEnabled === true)) &&
    (!["vrcdn", "external_rtmp"].includes(output.type) || eventOutputIsAuthorized(event, output));
  const mediaOutputs = [...(currentOutput === null || currentOutput === undefined ? [] : [currentOutput]), ...outputs]
    .filter((output) => canProjectOutput(output) && new Set(["ready", "active"]).has(output.state))
    .sort((first, second) => {
      if (first._id === mediaProgram.currentOutputId) {
        return -1;
      }

      if (second._id === mediaProgram.currentOutputId) {
        return 1;
      }

      return second.updatedAt - first.updatedAt;
    });
  const seen = new Set<Id<"eventMediaOutputs">>();

  return {
    mediaProgram:
      currentOutput && canProjectOutput(currentOutput) && ["ready", "active"].includes(currentOutput.state)
        ? mediaProgram
        : { ...mediaProgram, publicLinks: [] },
    mediaOutputs: mediaOutputs.filter((output) => {
      if (seen.has(output._id)) {
        return false;
      }

      seen.add(output._id);
      return true;
    }),
  };
}

async function getVisibleLineupPeople(
  db: DatabaseReader, slots: PublicEventSlotRecord[], lineupEntries: PublicEventLineupRecord[],
  rosterOptions: RosterLoadOptions, includeLineupPeople?: boolean,
) {
  const visibleLineupPeople = new Map<Id<"profiles">, Doc<"profiles">>();
  if (includeLineupPeople) {
    const lineupPersonIds = new Set(
      [...slots.map((row) => row.slot), ...lineupEntries.map((row) => row.entry)].flatMap((row) =>
        row.performers === undefined ? [] : eventLineupPersonIds(row),
      ),
    );
    await Promise.all(
      [...lineupPersonIds].map(async (id) => {
        const person = await loadRosterProfile(db, id, rosterOptions);
        if (isPublicEventPerformer(person)) visibleLineupPeople.set(id, person);
      }),
    );
  }
  return visibleLineupPeople;
}

type EventRecordOptions = {
  includeAssociationMediaKits?: boolean;
  includeUnpublished?: boolean;
  includeLineupPeople?: boolean;
  requireLineupPersonId?: Id<"profiles">;
  previewCache?: EventPreviewCache;
  onlyArtistId?: Id<"profiles">;
  lineupOnly?: boolean;
  playbackOnly?: boolean;
};

function rosterLoadOptions(options: EventRecordOptions): RosterLoadOptions {
  return {
    includeMediaKit: options.includeAssociationMediaKits,
    onlyArtistId: options.onlyArtistId,
    profileCache: options.previewCache?.profiles ?? new Map(),
    mediaKitCache: new Map(),
  };
}

export async function getPublicEventRecord(
  db: DatabaseReader,
  event: Doc<"events">,
  options: EventRecordOptions = {},
): Promise<PublicEventRecord | null> {
  if (event.publicationState !== "published" && options.includeUnpublished !== true) {
    return null;
  }

  // A stale contributor link needs only the raw lineup. Reuse those rows
  // on a match and let the public projection check performer visibility.
  const rows = readLineupRows(db, event);
  if (options.requireLineupPersonId && !hasLineupCredit(event, await rows, options.requireLineupPersonId, options.previewCache)) {
    return null;
  }

  const rosterOptions = rosterLoadOptions(options);
  const [community, worlds, participants, slots, media, lineupEntries] = await Promise.all([
    getPublishedCommunity(db, event, rosterOptions.profileCache),
    options.playbackOnly || options.lineupOnly
      ? Promise.resolve([])
      : getPublicEventWorldRecords(db, event, options.previewCache),
    options.playbackOnly || options.onlyArtistId
      ? Promise.resolve([])
      : getPublicEventParticipantRecords(db, event, rosterOptions),
    rows.then(({ slots }) => getPublicEventSlotRecords(db, slots, rosterOptions)),
    options.lineupOnly ? Promise.resolve({}) : getPublicEventMediaRecord(db, event),
    rows.then(({ entries }) => getPublicEventLineupRecords(db, entries, rosterOptions)),
  ]);

  if (options.includeUnpublished !== true && event.communityProfileId !== undefined && community === undefined) {
    return null;
  }

  const visibleLineupPeople = await getVisibleLineupPeople(
    db, slots, lineupEntries, rosterOptions, options.includeLineupPeople,
  );
  const { communityMediaKit, communityImageUrl } = await communityPresentation(db, community, options);

  return {
    event,
    worlds,
    participants,
    slots,
    lineupEntries,
    visibleLineupPeople,
    ...media,
    ...optionalField("community", community),
    ...optionalField("communityImageUrl", communityImageUrl),
    ...optionalField("communityAvatarAppearance", communityMediaKit?.avatarAppearance),
  };
}

async function communityPresentation(
  db: DatabaseReader,
  community: Awaited<ReturnType<typeof getPublishedCommunity>>,
  options: { playbackOnly?: boolean; lineupOnly?: boolean },
) {
  const communityMediaKit =
    community === undefined || options.playbackOnly || options.lineupOnly
      ? undefined
      : await getPublicProfileMediaKit(db, community, { surface: "discovery" });
  const communityImageUrl = options.playbackOnly
    ? community === undefined
      ? undefined
      : publicProfileCardImage(community)
    : community === undefined || communityMediaKit === undefined
      ? undefined
      : publicEventCommunityImage(community, communityMediaKit);
  return { communityMediaKit, communityImageUrl };
}
