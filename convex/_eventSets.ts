import type { PublicEventSets, SetRecordingSummary } from "../packages/api-contracts/src/event-sets";
import { listeningPage } from "../packages/api-contracts/src/set-timeline";
import type { Doc, Id } from "./_generated/dataModel";
import type { DatabaseReader } from "./_generated/server";
import { availableSource } from "./_eventBroadcastControl";
import { eventOutputIsAuthorized } from "./_eventOutputSetup";
import { createOutputEventMediaLinks, createPublicEventMediaLinks, safePublicEventMediaLink, getPublicEventMediaRecord, getPublicSetContext, getPublicSetRows, isPublicEventPerformer } from "./_eventPublic";
import { parseVrcdnStreamLinks } from "./_vrcdnLinks";
import { isInScheduledWatchWindow, preferredWatchLink, timedEventRuntimeEndAt } from "./_eventRuntime";
import { getEventBySlug, validateEventSlug } from "./_eventSlugs";
import { setBilling } from "./_eventSetBilling";
import { getActiveProfileOwner } from "./_profileOwnership";
import { EVENT_PARTICIPANT_MAX_COUNT } from "./_eventInputs";

export type SetRow = NonNullable<Awaited<ReturnType<typeof getPublicSetRows>>>[number];
type Link = Doc<"eventSetRecordings">;

export async function findEventSets(db: DatabaseReader, slug: string) {
  const valid = validateEventSlug(slug);
  if (!valid.ok) return null;
  const event = await getEventBySlug(db, valid.slug);
  if (!event?.slug) return null;
  return projectEventSets(db, event);
}

export async function projectEventSets(db: DatabaseReader, event: Doc<"events">) {
  if (!event.slug) return null;
  const rows = await getPublicSetRows(db, event);
  if (!rows) return null;
  return { event, rows, header: { eventId: event._id, slug: event.slug, title: event.title } };
}

export async function artistOwner(db: DatabaseReader, id: Id<"profiles">) {
  const artist = await db.get(id);
  if (!isPublicEventPerformer(artist) || artist.claimState === "unclaimed") return null;
  return getActiveProfileOwner(db, id);
}

export async function readRecordings(
  db: DatabaseReader, eventId: Id<"events">, rows: SetRow[], only?: Id<"eventSlots">, artistId?: Id<"profiles">,
) {
  const slots = new Map(rows.map(row => [row.slot._id, row]));
  const owners = new Map<Id<"profiles">, ReturnType<typeof artistOwner>>();
  const links = await db.query("eventSetRecordings").withIndex("by_event_slot_artist", q => {
    const eventLinks = q.eq("eventId", eventId);
    if (!only) return eventLinks;
    const setLinks = eventLinks.eq("slotId", only);
    return artistId ? setLinks.eq("artistId", artistId) : setLinks;
  }).take(only ? 8 : EVENT_PARTICIPANT_MAX_COUNT * 8);
  const visible = await Promise.all(links.map(async link => {
    const row = slots.get(link.slotId);
    if (!row || link.paused || !link.url || listeningPage(link.url) !== link.url ||
        link.billing !== setBilling(row.slot) ||
        !row.summary.artists.some(person => person.profile?.id === link.artistId)) return null;
    let owner = owners.get(link.artistId);
    if (!owner) owners.set(link.artistId, owner = artistOwner(db, link.artistId));
    if ((await owner)?._id !== link.ownershipId) return null;
    const summary: SetRecordingSummary = {
      id: link._id, artistId: link.artistId, url: link.url, entryCount: link.entryCount,
    };
    return { summary, link };
  }));
  return { links, visible: visible.filter(item => item !== null) };
}

const HISTORY_EVENT_LIMIT = 8;
const HISTORY_SET_LIMIT = 16;

type HistoryCandidate = Pick<Doc<"eventParticipants">, "eventId" | "confirmationState">;

function historyEventIds(candidates: HistoryCandidate[]) {
  const confirmed = new Set<Id<"events">>();
  const linked = new Set<Id<"events">>();
  for (const { eventId, confirmationState } of candidates) {
    if (confirmationState === "confirmed") confirmed.add(eventId);
    if (confirmationState === "unconfirmed") linked.add(eventId);
  }
  const reserved = [...confirmed].slice(0, HISTORY_EVENT_LIMIT);
  return {
    confirmed: reserved,
    linked: [...linked].filter(id => !confirmed.has(id)).slice(0, 2 * HISTORY_EVENT_LIMIT - reserved.length),
  };
}

/** Reuse the profile's indexed appearance scans. A second B2B credit need
 * not be the slot's primary person, and an event-wide credit isn't a set. */
export async function recentPerformerSets(
  db: DatabaseReader, artistId: Id<"profiles">, candidates: HistoryCandidate[], now: number,
) {
  const { confirmed, linked } = historyEventIds(candidates);
  const completedSets = async (id: Id<"events">) => {
    const event = await db.get(id);
    if (!event?.slug || !event.communityProfileId || event.scheduleKind === "date_only" ||
        event.startAt === undefined || event.startAt >= now) return [];
    const source = await getPublicSetContext(db, event, artistId);
    if (!source?.community) return [];
    const { community, rows } = source;
    const { slug, title } = event;
    const eventEnd = timedEventRuntimeEndAt({ startAt: event.startAt, endAt: event.endAt });
    return rows.filter(({ summary }) =>
      summary.startAt < now && (summary.endAt ?? eventEnd) < now &&
      summary.artists.some(artist => artist.profile?.id === artistId)
    ).map(row => ({ row, community, slug, title }));
  };

  // Apply both limits separately so neither a run of linked events nor
  // repeat sets at one event can crowd out the artist's own recording.
  const recentRows = async (ids: Id<"events">[]) => {
    const events = await Promise.all(ids.slice(0, HISTORY_EVENT_LIMIT).map(completedSets));
    if (ids.length > HISTORY_EVENT_LIMIT && events.some(rows => rows.length === 0)) {
      const extra = await Promise.all(ids.slice(HISTORY_EVENT_LIMIT).map(completedSets));
      events.push(...extra);
    }
    return events
      .filter(rows => rows.length > 0)
      .slice(0, HISTORY_EVENT_LIMIT)
      .flat()
      .sort((a, b) => b.row.summary.startAt - a.row.summary.startAt)
      .slice(0, HISTORY_SET_LIMIT);
  };
  const groups = await Promise.all([recentRows(confirmed), recentRows(linked)]);
  const sets = await Promise.all(groups.flat().map(async ({ row, community, slug, title }) => {
    const { id, displayLabel, startAt } = row.summary;
    const { visible: [recording] } = await readRecordings(db, row.slot.eventId, [row], id, artistId);
    return {
      slug, title, communitySlug: community.slug, communityName: community.name,
      appearanceConfirmed: confirmed.includes(row.slot.eventId),
      setId: id, displayLabel, startAt, ...(recording ? { recordingUrl: recording.summary.url } : {}),
    };
  }));
  return sets.sort((a, b) =>
    Number(Boolean(b.recordingUrl)) - Number(Boolean(a.recordingUrl)) || b.startAt - a.startAt
  ).slice(0, 4);
}

export async function readTimeline(db: DatabaseReader, link: Link) {
  if (!link.timelineId) return undefined;
  const stored = await db.get(link.timelineId);
  if (!stored) return undefined;
  const { version, sampleRate, frames, entries } = stored;
  return { version, sampleRate, frames, entries };
}

type Program = Doc<"eventMediaPrograms">;
type Output = Doc<"eventMediaOutputs">;
type Session = Doc<"eventMediaSessions">;

function matchesEventPage(
  event: Doc<"events">,
  program: Program,
  mediaOutputs: Output[],
  playbackLinks: ReturnType<typeof createOutputEventMediaLinks>,
) {
  // An authored Watch link can point at a different broadcast. Keep the
  // program observation available to clients that play its explicit links.
  const links = createPublicEventMediaLinks((event.mediaLinks ?? []).flatMap(safePublicEventMediaLink), program, mediaOutputs);
  const watch = preferredWatchLink(links);
  if (!watch) return false;
  const stream = parseVrcdnStreamLinks(watch.url);
  return playbackLinks.some(link => link.url === watch.url ||
    (stream && !stream.directVideoUrl && parseVrcdnStreamLinks(link.url)?.streamId === stream.streamId));
}

async function liveDestination(db: DatabaseReader, event: Doc<"events">, target: "event_page" | "program") {
  const { mediaProgram: program, mediaOutputs } = await getPublicEventMediaRecord(db, event);
  if (program?.state !== "live" || !program.activeSessionId || !program.currentSourceId) return;
  const output = mediaOutputs.find(item => item._id === program.currentOutputId);
  if (output?.state !== "active" || !eventOutputIsAuthorized(event, output)) return;
  const playbackLinks = createOutputEventMediaLinks(output);
  if (playbackLinks.length === 0) return;
  if (target === "event_page" && !matchesEventPage(event, program, mediaOutputs, playbackLinks)) return;
  return { program, output, playbackLinks, sessionId: program.activeSessionId, sourceId: program.currentSourceId };
}

function encodedSlot(session: Session | null, event: Doc<"events">, program: Program, output: Output) {
  if (!session || session.eventId !== event._id || session.programId !== program._id ||
      session.connectionTest || session.controlProtocolVersion !== 2 || session.status !== "live" ||
      session.stopRequestedAt !== undefined || session.outputId !== output._id ||
      session.currentSourceId !== program.currentSourceId || !session.observedSlotKey ||
      session.observedSourceRevision === undefined || !(Number(session.observedOutputMs) > 0) ||
      session.programObservedAt === undefined) return;
  return {
    session,
    slotKey: session.observedSlotKey,
    revision: session.observedSourceRevision,
    programObservedAt: session.programObservedAt,
  };
}

function publishingOutput(session: Session, output: Output) {
  const health = session.outputHealth?.filter((item) => item.outputId === output._id);
  return health?.length === 1 && health[0]?.publishing &&
    health[0].status === "publishing" && health[0].outputMs > 0;
}

function observationWindow(
  session: Session, programObservedAt: number, startAt: number, endAt: number | undefined, now: number,
) {
  const { outputHealthObservedAt, leaseExpiresAt } = session;
  if (outputHealthObservedAt === undefined || leaseExpiresAt === undefined ||
      programObservedAt > now || outputHealthObservedAt > now) return;
  const observedAt = Math.min(programObservedAt, outputHealthObservedAt);
  const expiresAt = Math.min(observedAt + 15_000, leaseExpiresAt, session.runtimeDeadlineAt ?? Infinity,
    timedEventRuntimeEndAt({ startAt, endAt }));
  if (!Number.isSafeInteger(observedAt) || !Number.isSafeInteger(expiresAt) || expiresAt <= now) return;
  return { observedAt, expiresAt };
}

/** A clock, a pending take and a healthy DJ input are all insufficient.
 * Require independent recent evidence for the encoded set and its public destination. */
export async function observedPublicSet(
  db: DatabaseReader, event: Doc<"events">, rows: SetRow[], now: number,
  target: "program" | "event_page" = "program",
): Promise<PublicEventSets["onAir"]> {
  if (!event.watchSurfaceEnabled || event.watchMode === "performer_sequence" ||
      event.scheduleKind === "date_only" || event.startAt === undefined ||
      !isInScheduledWatchWindow({ ...event, startAt: event.startAt, now })) return;
  const destination = await liveDestination(db, event, target);
  if (!destination) return;
  const { program, output, playbackLinks, sessionId, sourceId } = destination;
  const evidence = encodedSlot(await db.get(sessionId), event, program, output);
  if (!evidence) return;
  const { session, slotKey, revision, programObservedAt } = evidence;
  const observed = rows.find((row) => row.slot._id === slotKey);
  // A new credit must not inherit an earlier observation while a replacement is being prepared.
  if (!observed || observed.slot.updatedAt > programObservedAt) return;
  if (!publishingOutput(session, output)) return;
  const window = observationWindow(session, programObservedAt, event.startAt, event.endAt, now);
  if (!window) return;
  if (!(await availableSource(db, session, {
    kind: "source", mode: "automatic", source: { sourceId, revision, slotKey },
  }, "public_credit"))) return;
  return { setId: slotKey, ...window, playbackLinks };
}
