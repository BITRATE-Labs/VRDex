import { v } from "convex/values";
import type { PublicEventSet, PublicEventSets } from "../packages/api-contracts/src/event-sets";
import { mutation, query, type DatabaseReader, type MutationCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { SetRecordingInputSchema, listeningPage, type SetTimeline } from "../packages/api-contracts/src/set-timeline";
import { getEventBySlug } from "./_eventSlugs";
import { activeBrowserSessionSubjectOrNull, requireActiveBrowserSessionSubject, requireActiveVerifiedEmailUser } from "./_browserSessionAuthority";
import { identityEmailVerified } from "./_identity";
import { getBrowserAdminMode } from "./adminMode";
import { canUpdateEvent } from "./events";
import { setBilling } from "./_eventSetBilling";
import { roomHints, type RoomHints } from "./_eventSetRooms";
import { type SetRow, artistOwner, findEventSets, observedPublicSet, projectEventSets, readRecordings, readTimeline } from "./_eventSets";

export const listPublic = query({
  args: { slug: v.string() },
  handler: async ({ db }, { slug }): Promise<(PublicEventSets & RoomHints) | null> => {
    const source = await findEventSets(db, slug);
    if (!source) return null;
    const { event, header, rows } = source;
    const [{ visible }, onAir, hints] = await Promise.all([
      readRecordings(db, event._id, rows),
      observedPublicSet(db, event, rows, Date.now()),
      roomHints(db, event, rows),
    ]);
    const sets = rows.map(({ summary }) => ({
      ...summary,
      recordings: visible.filter(item => item.link.slotId === summary.id).map(item => item.summary),
    }));
    return { ...header, sets, ...hints, ...(onAir ? { onAir } : {}) };
  },
});

export const getPublic = query({
  args: { slug: v.string(), setId: v.string() },
  handler: async ({ db }, { slug, setId }): Promise<(PublicEventSet & RoomHints) | null> => {
    const source = await findEventSets(db, slug);
    const row = source?.rows.find(item => item.slot._id === setId);
    if (!source || !row) return null;
    const { visible } = await readRecordings(db, source.event._id, [row], row.slot._id);
    const recordings = await Promise.all(visible.map(async ({ summary, link }) => {
      const timeline = await readTimeline(db, link);
      return { ...summary, ...(timeline ? { timeline } : {}) };
    }));
    return { ...source.header, ...await roomHints(db, source.event, [row]), set: { ...row.summary, recordings } };
  },
});

// Only watchable event pages need this subscription. Keep broadcast heartbeats
// separate from recordings, artist ownership and the public playback links.
export const publicOnAir = query({
  args: { slug: v.string() },
  handler: async ({ db }, { slug }) => {
    const source = await findEventSets(db, slug);
    if (!source) return null;
    const onAir = await observedPublicSet(db, source.event, source.rows, Date.now(), "event_page");
    if (!onAir) return null;
    const { setId, observedAt, expiresAt } = onAir;
    return { eventId: source.event._id, setId, observedAt, expiresAt };
  },
});

type Recording = Doc<"eventSetRecordings">;

async function ownedArtists(db: DatabaseReader, grants: Doc<"profileOwners">[], rows: SetRow[]) {
  const owned = new Set<Id<"profiles">>();
  if (grants.length) {
    const credits = new Set(rows.flatMap(row => row.summary.artists.map(a => a.profile?.id)));
    for (const { profileId, _id } of grants) {
      if (credits.has(profileId) && (await artistOwner(db, profileId))?._id === _id) owned.add(profileId);
    }
  }
  return owned;
}

function lineupActions(
  { slot, summary }: Pick<SetRow, "slot" | "summary">,
  links: Recording[],
  owned: Set<Id<"profiles">>,
  manage: boolean,
  verified: boolean,
) {
  const editors = [], paused = [];
  for (const { profile, label } of summary.artists) {
    const artistId = profile?.id;
    if (!artistId || !(manage || owned.has(artistId))) continue;
    const entry = links.find(l => l.slotId === slot._id && l.artistId === artistId);
    if (entry?.paused) {
      if (manage) paused.push({ artistId, label, id: entry._id, version: entry.version });
    } else if (verified && owned.has(artistId)) {
      editors.push({ artistId, label, expectedVersion: entry?.version ?? 0, expectedSlotUpdatedAt: slot.updatedAt });
    }
  }
  return { editors, paused };
}

// One subscription per event. Do not subscribe ordinary page visits to broadcast heartbeats.
export const forLineup = query({
  args: { slug: v.string() },
  handler: async (ctx, { slug }) => {
    const { db } = ctx;
    const actor = await activeBrowserSessionSubjectOrNull(ctx);
    const event = await getEventBySlug(db, slug);
    if (!event) return [];
    const grants = actor ? await db.query("profileOwners")
      .withIndex("by_userId_state", q => q.eq("userId", actor.userId).eq("state", "active")).collect() : [];
    const verified = grants.length > 0 && actor?.user.email !== undefined && await identityEmailVerified(ctx);
    if (!verified && !(await db.query("eventSetRecordings")
      .withIndex("by_event_slot_artist", q => q.eq("eventId", event._id)).first())) return [];
    const source = await projectEventSets(db, event);
    if (!source) return [];
    const { visible, links } = await readRecordings(db, event._id, source.rows);
    const owned = await ownedArtists(db, grants, source.rows);
    const manage = actor && links.some(l => l.url || l.paused) && await canUpdateEvent(
      db, event, actor.subject, actor.userId, Boolean(await getBrowserAdminMode(ctx, actor.userId)),
    );
    return source.rows.flatMap(({ slot, summary }) => {
      const recordings = visible.filter(item => item.link.slotId === slot._id).map(({ summary: link, link: record }) => ({
        ...link, label: summary.artists.find(p => p.profile?.id === record.artistId)!.label,
        ...(manage || owned.has(record.artistId) ? {
          remove: { id: record._id, version: record.version }, block: !owned.has(record.artistId),
        } : {}),
      }));
      const { editors, paused } = lineupActions({ slot, summary }, links, owned, !!manage, verified);
      return recordings.length || editors.length || paused.length
        ? [{ eventId: event._id, setId: slot._id, recordings, editors, paused }] : [];
    });
  },
});

function sameTimeline(a?: SetTimeline, b?: SetTimeline) {
  if (!a || !b) return a === b;
  return a.frames === b.frames && a.entries.length === b.entries.length && a.entries.every((entry, index) => {
    const other = b.entries[index]!;
    return entry.label === other.label && entry.start === other.start && entry.end === other.end;
  });
}

async function artistLink(db: DatabaseReader, slot: Doc<"eventSlots">, artistId: Id<"profiles">) {
  return db.query("eventSetRecordings").withIndex("by_event_slot_artist", q =>
    q.eq("eventId", slot.eventId).eq("slotId", slot._id).eq("artistId", artistId)).unique();
}

const timeline = v.object({
  version: v.literal(1), sampleRate: v.literal(48000), frames: v.number(),
  entries: v.array(v.object({ label: v.string(), start: v.number(), end: v.number() })),
});

type Credit = {
  eventId: Id<"events">;
  setId: Id<"eventSlots">;
  artistId: Id<"profiles">;
  expectedSlotUpdatedAt: number;
};

async function publishedCredit(db: DatabaseReader, args: Credit) {
  const event = await db.get(args.eventId);
  const source = event?.slug ? await findEventSets(db, event.slug) : null;
  const row = source?.rows.find(candidate => candidate.slot._id === args.setId);
  if (!row || row.slot.eventId !== args.eventId || row.slot.updatedAt !== args.expectedSlotUpdatedAt ||
      !row.summary.artists.some(credit => credit.profile?.id === args.artistId)) throw Error("Set unavailable or changed.");

  return row;
}

async function sameRecording(
  db: DatabaseReader, previous: Recording, ownershipId: Id<"profileOwners">, url: string,
  billing: string, next?: SetTimeline,
) {
  return previous.ownershipId === ownershipId && previous.url === url && previous.billing === billing &&
    sameTimeline(await readTimeline(db, previous), next);
}

async function requireArtistOwner(ctx: MutationCtx, artistId: Id<"profiles">) {
  const user = await requireActiveVerifiedEmailUser(ctx);
  const owner = await artistOwner(ctx.db, artistId);
  if (!owner || owner.userId !== user._id) throw Error("Artist ownership required.");
  return owner;
}

export const publish = mutation({
  args: {
    eventId: v.id("events"), setId: v.id("eventSlots"), artistId: v.id("profiles"),
    expectedSlotUpdatedAt: v.number(), expectedVersion: v.number(),
    recording: v.object({ url: v.string(), timeline: v.optional(timeline) }),
  },
  handler: async (ctx, args) => {
    const { db } = ctx;
    const owner = await requireArtistOwner(ctx, args.artistId);
    const row = await publishedCredit(db, args);
    const parsed = SetRecordingInputSchema.safeParse(args.recording);
    if (!parsed.success) throw Error("Invalid recording.");
    const url = listeningPage(parsed.data.url)!;
    const previous = await artistLink(db, row.slot, args.artistId);
    if (previous?.paused) throw Error("Recording unavailable.");
    const billing = setBilling(row.slot);
    const version = previous?.version ?? 0;
    if (previous && await sameRecording(db, previous, owner._id, url, billing, parsed.data.timeline)) {
      return { id: previous._id, version };
    }
    if (args.expectedVersion !== version) throw Error("Recording changed.");
    const next = parsed.data.timeline;
    const timelineId = next ? await db.insert("eventSetTimelines", next) : undefined;
    const fields = {
      eventId: args.eventId, slotId: row.slot._id, artistId: args.artistId, ownershipId: owner._id, billing,
      version: version + 1, url, entryCount: next?.entries.length ?? 0, timelineId,
    };
    if (previous?.timelineId) await db.delete(previous.timelineId);
    if (previous) {
      await db.patch(previous._id, fields);
      return { id: previous._id, version: fields.version };
    }
    return { id: await db.insert("eventSetRecordings", fields), version: fields.version };
  },
});

async function recordingAuthority(ctx: MutationCtx, id: Id<"eventSetRecordings">, allow: boolean) {
  const { db } = ctx;
  const actor = await requireActiveBrowserSessionSubject(ctx);
  const link = await db.get(id);
  if (!link) throw Error("Recording unavailable.");
  const owner = await db.get(link.ownershipId);
  const event = await db.get(link.eventId);
  const activation = await getBrowserAdminMode(ctx, actor.userId);
  const self = !allow && owner?.state === "active" && owner.userId === actor.userId && owner.profileId === link.artistId;
  if (!self && !(event && await canUpdateEvent(db, event, actor.subject, actor.userId, Boolean(activation)))) {
    throw Error("Recording unavailable.");
  }
  return { self, link, actor, event, activation };
}

function recordingChangeNeeded(link: Recording, version: number, self: boolean, allow: boolean) {
  if (!allow && !link.url && (self || link.paused)) return false;
  if (version !== link.version || (allow ? !link.paused : !link.url)) throw Error("Recording changed.");
  return true;
}

const recordingAction = (action: "remove" | "allow") => mutation({
  args: { id: v.id("eventSetRecordings"), version: v.number() },
  handler: async (ctx, { id, version }) => {
    const { db } = ctx;
    const allow = action === "allow";
    const { self, link, actor, event, activation } = await recordingAuthority(ctx, id, allow);
    if (!recordingChangeNeeded(link, version, self, allow)) return;
    if (link.timelineId) await db.delete(link.timelineId);
    await db.patch(id, {
      url: undefined, timelineId: undefined, entryCount: 0, version: version + 1,
      paused: !self && !allow ? true : undefined,
    });
    if (!self && event?.communityProfileId) {
      await db.insert("communityActionLog", {
        communityProfileId: event.communityProfileId, actorSubject: actor.subject,
        action: allow ? "set_recording_allowed" : "set_recording_removed", createdAt: Date.now(),
        details: { targetId: id, eventId: event._id, adminModeActivationId: activation?._id ?? null },
      });
    }
  },
});

export const remove = recordingAction("remove");
export const allow = recordingAction("allow");
