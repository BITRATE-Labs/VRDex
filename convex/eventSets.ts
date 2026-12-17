import { v } from "convex/values";
import type { PublicEventSet, PublicEventSets } from "../packages/api-contracts/src/event-sets";
import { mutation, query, type DatabaseReader } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { SetRecordingInputSchema, listeningPage, type SetTimeline } from "../packages/api-contracts/src/set-timeline";
import { getEventBySlug } from "./_eventSlugs";
import { activeBrowserSessionSubjectOrNull, requireActiveBrowserSessionSubject, requireActiveVerifiedEmailUser } from "./_browserSessionAuthority";
import { identityEmailVerified } from "./_identity";
import { getBrowserAdminMode } from "./adminMode";
import { canUpdateEvent } from "./events";
import { setBilling } from "./_eventSetBilling";
import { artistOwner, findEventSets, observedPublicSet, projectEventSets, readTimeline, visibleRecordings } from "./_eventSets";

export const listPublic = query({
  args: { slug: v.string() },
  handler: async ({ db }, { slug }): Promise<PublicEventSets | null> => {
    const source = await findEventSets(db, slug);
    if (!source) return null;
    const { event, header, rows } = source;
    const [visible, onAir] = await Promise.all([
      visibleRecordings(db, event._id, rows),
      observedPublicSet(db, event, rows, Date.now()),
    ]);
    const sets = rows.map(({ summary }) => ({
      ...summary,
      recordings: visible.filter(item => item.link.slotId === summary.id).map(item => item.summary),
    }));
    return { ...header, sets, ...(onAir ? { onAir } : {}) };
  },
});

export const getPublic = query({
  args: { slug: v.string(), setId: v.string() },
  handler: async ({ db }, { slug, setId }): Promise<PublicEventSet | null> => {
    const source = await findEventSets(db, slug);
    const row = source?.rows.find(item => item.slot._id === setId);
    if (!source || !row) return null;
    const visible = await visibleRecordings(db, source.event._id, [row], row.slot._id);
    const recordings = await Promise.all(visible.map(async ({ summary, link }) => {
      const timeline = await readTimeline(db, link);
      return { ...summary, ...(timeline ? { timeline } : {}) };
    }));
    return { ...source.header, set: { ...row.summary, recordings } };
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

// One subscription per event. Do not subscribe ordinary page visits to broadcast heartbeats.
export const forLineup = query({
  args: { slug: v.string() },
  handler: async (ctx, { slug }) => {
    const { db } = ctx;
    const actor = await activeBrowserSessionSubjectOrNull(ctx);
    const event = await getEventBySlug(db, slug);
    if (!event) return [];
    const verified = actor?.user.email !== undefined && await identityEmailVerified(ctx);
    if (!verified && !(await db.query("eventSetRecordings")
      .withIndex("by_event_slot_artist", q => q.eq("eventId", event._id)).first())) return [];
    const source = await projectEventSets(db, event);
    if (!source) return [];
    const visible = await visibleRecordings(db, event._id, source.rows);
    // Check each credited artist once. Withdrawal remains available without a verified email.
    const owned = new Set<Id<"profiles">>();
    if (actor) {
      const candidates = new Set(visible.map(({ link }) => link.artistId));
      if (verified) {
        for (const { summary } of source.rows) {
          for (const { profile } of summary.artists) if (profile) candidates.add(profile.id);
        }
      }
      await Promise.all([...candidates].map(async id => {
        if ((await artistOwner(db, id))?.userId === actor.userId) owned.add(id);
      }));
    }
    const manage = actor && visible.length > 0 && await canUpdateEvent(
      db, event, actor.subject, actor.userId, Boolean(await getBrowserAdminMode(ctx, actor.userId)),
    );
    const result = await Promise.all(source.rows.map(async ({ slot, summary }) => {
      const recordings = visible.filter(item => item.link.slotId === slot._id).map(({ summary: link, link: record }) => ({
        ...link, label: summary.artists.find(p => p.profile?.id === record.artistId)!.label,
        ...(manage || owned.has(record.artistId) ? { remove: { id: record._id, version: record.version } } : {}),
      }));
      const editors = (await Promise.all(summary.artists.map(async person => {
        const id = person.profile?.id;
        if (!verified || !id || !owned.has(id)) return null;
        const entry = await artistLink(db, slot, id);
        return {
          artistId: id, label: person.label, expectedVersion: entry?.version ?? 0,
          expectedSlotUpdatedAt: slot.updatedAt,
        };
      }))).filter(editor => editor !== null);
      if (!recordings.length && !editors.length) return null;
      return { eventId: event._id, setId: slot._id, recordings, editors };
    }));
    return result.filter(row => row !== null);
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

export const publish = mutation({
  args: {
    eventId: v.id("events"), setId: v.id("eventSlots"), artistId: v.id("profiles"),
    expectedSlotUpdatedAt: v.number(), expectedVersion: v.number(),
    recording: v.object({ url: v.string(), timeline: v.optional(timeline) }),
  },
  handler: async (ctx, args) => {
    const { db } = ctx;
    const user = await requireActiveVerifiedEmailUser(ctx);
    const owner = await artistOwner(db, args.artistId);
    if (!owner || owner.userId !== user._id) throw Error("Artist ownership required.");
    const event = await db.get(args.eventId);
    const source = event?.slug ? await findEventSets(db, event.slug) : null;
    const row = source?.rows.find(candidate => candidate.slot._id === args.setId);
    if (!row || row.slot.eventId !== args.eventId || row.slot.updatedAt !== args.expectedSlotUpdatedAt ||
        !row.summary.artists.some(credit => credit.profile?.id === args.artistId)) throw Error("Set unavailable or changed.");

    const parsed = SetRecordingInputSchema.safeParse(args.recording);
    if (!parsed.success) throw Error("Invalid recording.");
    const url = listeningPage(parsed.data.url)!;
    const previous = await artistLink(db, row.slot, args.artistId);
    const billing = setBilling(row.slot);
    const version = previous?.version ?? 0;
    if (previous && previous.ownershipId === owner._id && previous.url === url && previous.billing === billing &&
        sameTimeline(await readTimeline(db, previous), parsed.data.timeline)) {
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

export const remove = mutation({
  args: { id: v.id("eventSetRecordings"), version: v.number() },
  handler: async (ctx, { id, version }) => {
    const { db } = ctx;
    const actor = await requireActiveBrowserSessionSubject(ctx);
    const link = await db.get(id);
    if (!link) throw Error("Recording unavailable.");
    const owner = await db.get(link.ownershipId);
    const event = await db.get(link.eventId);
    const activation = await getBrowserAdminMode(ctx, actor.userId);
    const self = owner?.state === "active" && owner.userId === actor.userId && owner.profileId === link.artistId;
    if (!self && !(event && await canUpdateEvent(db, event, actor.subject, actor.userId, Boolean(activation)))) {
      throw Error("Recording unavailable.");
    }
    if (!link.url) return;
    if (version !== link.version) throw Error("Recording changed.");
    if (link.timelineId) await db.delete(link.timelineId);
    // Retain only the version guard so a delayed save cannot resurrect a withdrawn link.
    await db.patch(id, { url: undefined, timelineId: undefined, entryCount: 0, version: version + 1 });
    if (!self && event?.communityProfileId) {
      await db.insert("communityActionLog", {
        communityProfileId: event.communityProfileId, actorSubject: actor.subject,
        action: "set_recording_removed", createdAt: Date.now(),
        details: { targetId: id, eventId: event._id, adminModeActivationId: activation?._id ?? null },
      });
    }
  },
});
