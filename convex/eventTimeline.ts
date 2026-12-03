import type { Doc } from "./_generated/dataModel";
import { v } from "convex/values";
import { query } from "./_generated/server";
import { encodeTimelineCursor, readTimelineCursor, timelineDateBounds, timelineEventIdentity, timelineLimit, timelinePerformer, timelineSchedule, timelineSlot, touchesTimeline, validateTimelineRange } from "./_eventTimeline";
import type { EventPhase, RosterPhase } from "./_eventTimeline";
import type { SavedResolution, TimelinePage, TimelineRosterPage } from "./_eventTimelineTypes";

const rangeValidator = v.object({ startAt: v.number(), endAt: v.number(), timeZone: v.string() });
const referenceValidator = v.union(
  v.object({ kind: v.literal("event"), eventId: v.string() }),
  v.object({ kind: v.literal("set"), eventId: v.string(), slotId: v.string() }),
);
const eventPhases: readonly EventPhase[] = ["starts", "ongoing", "dates", "lineupStarts", "lineupEnds"];
const rosterPhases: readonly RosterPhase[] = ["slots", "lineup", "participants"];
// Native pagination is shared with nested queries. Read rosters in separate client calls.

export const listPublic = query({
  args: { range: rangeValidator, cursor: v.optional(v.string()), limit: v.optional(v.number()) },
  handler: async (ctx, args): Promise<TimelinePage> => {
    validateTimelineRange(args.range);
    const limit = timelineLimit(args.limit);
    const state = readTimelineCursor(args.cursor, "events", args.range, eventPhases, "starts");
    const next = eventPhases[eventPhases.indexOf(state.phase) + 1] ?? null;
    if (state.phase === "lineupStarts" || state.phase === "lineupEnds") {
      const starts = state.phase === "lineupStarts";
      const source = starts
        ? ctx.db.query("eventSlots").withIndex("by_reviewState_startAt", q => q.eq("reviewState", "confirmed").gte("startAt", args.range.startAt).lt("startAt", args.range.endAt))
        : ctx.db.query("eventSlots").withIndex("by_reviewState_endAt", q => q.eq("reviewState", "confirmed").gte("endAt", args.range.startAt).lt("endAt", args.range.endAt));
      const page = await source.paginate({ numItems: limit, cursor: state.databaseCursor, maximumRowsRead: limit });
      const items: TimelinePage["items"] = [];
      for (const slot of page.page) {
        const event = await ctx.db.get(slot.eventId);
        if (event === null || event.scheduleKind === "date_only") continue;
        const identity = await timelineEventIdentity(ctx.db, event);
        if (identity === null || touchesTimeline(identity.schedule, args.range)) continue;
        // Each event appears once, even with tied times or timestamps in both phases.
        const startsInRange = ctx.db.query("eventSlots").withIndex("by_eventId_reviewState_startAt", q =>
          q.eq("eventId", event._id).eq("reviewState", "confirmed").gte("startAt", args.range.startAt).lt("startAt", args.range.endAt));
        if (!starts && await startsInRange.first() !== null) continue;
        const representative = starts
          ? await startsInRange.order("desc").first()
          : await ctx.db.query("eventSlots").withIndex("by_eventId_reviewState_endAt", q => q.eq("eventId", event._id).eq("reviewState", "confirmed").gte("endAt", args.range.startAt).lt("endAt", args.range.endAt)).order("desc").first();
        if (representative?._id !== slot._id) continue;
        items.push({ ...identity, slots: [], performers: [],
          rosterCursor: encodeTimelineCursor(`roster:${event._id}`, args.range, { phase: "slots", databaseCursor: null }) });
      }
      const cursor = page.isDone
        ? next === null ? null : encodeTimelineCursor("events", args.range, { phase: next, databaseCursor: null })
        : encodeTimelineCursor("events", args.range, { phase: state.phase, databaseCursor: page.continueCursor });
      return { items, cursor, complete: cursor === null };
    }
    const { first, last } = timelineDateBounds(args.range);
    const source = state.phase === "starts"
      ? ctx.db.query("events").withIndex("by_publicationState_eventStatus_startAt", q => q.eq("publicationState", "published").eq("eventStatus", "scheduled").gte("startAt", args.range.startAt).lt("startAt", args.range.endAt))
      : state.phase === "ongoing"
        ? ctx.db.query("events").withIndex("by_publicationState_eventStatus_endAt", q => q.eq("publicationState", "published").eq("eventStatus", "scheduled").gte("endAt", args.range.startAt))
        : ctx.db.query("events").withIndex("by_publicationState_eventStatus_eventDate", q => q.eq("publicationState", "published").eq("eventStatus", "scheduled").gte("eventDate", first).lte("eventDate", last));
    const page = await source.paginate({ numItems: limit, cursor: state.databaseCursor, maximumRowsRead: limit });
    const items: TimelinePage["items"] = [];
    for (const event of page.page) {
      const schedule = timelineSchedule(event);
      if (schedule === null) continue;
      // Phases are disjoint even when a record has both an authored date and start.
      if (state.phase === "dates" ? schedule.kind !== "date_only"
        : schedule.kind === "date_only" || (state.phase === "ongoing" && schedule.startAt >= args.range.startAt)) continue;
      const identity = await timelineEventIdentity(ctx.db, event);
      if (identity === null || !touchesTimeline(identity.schedule, args.range)) continue;
      items.push({
        ...identity,
        slots: [],
        performers: [],
        rosterCursor: encodeTimelineCursor(`roster:${event._id}`, args.range, { phase: "slots", databaseCursor: null }),
      });
    }
    const cursor = page.isDone
      ? next === null ? null : encodeTimelineCursor("events", args.range, { phase: next, databaseCursor: null })
      : encodeTimelineCursor("events", args.range, { phase: state.phase, databaseCursor: page.continueCursor });
    return { items, cursor, complete: cursor === null };
  },
});

export const listPublicRoster = query({
  args: { eventId: v.string(), range: rangeValidator, cursor: v.optional(v.string()), detail: v.optional(v.literal(true)) },
  handler: async (ctx, args): Promise<TimelineRosterPage> => {
    validateTimelineRange(args.range);
    const eventId = ctx.db.normalizeId("events", args.eventId);
    if (eventId === null) throw new Error("Invalid timeline event ID");
    const scope = `${args.detail ? "detail-roster" : "roster"}:${eventId}`;
    const state = readTimelineCursor(args.cursor, scope, args.range, rosterPhases, "slots");
    const event = await ctx.db.get(eventId);
    const empty: TimelineRosterPage = { items: [], performers: [], cursor: null, complete: true };
    const identity = event === null ? null : await timelineEventIdentity(ctx.db, event, { includeHostImage: false, includeCancelled: args.detail });
    if (identity === null || event === null) return args.detail ? {...empty, detail: {kind: "unavailable"}} : empty;
    const rows: import("./_eventTimelineTypes").TimelineDetailRow[] = [];
    const options = { numItems: 80, cursor: state.databaseCursor, maximumRowsRead: 80 };
    const items: TimelineRosterPage["items"] = [];
    const people = new Map<string, TimelineRosterPage["performers"][number]>();
    const profileCache = new Map<string, ReturnType<typeof timelinePerformer>>();
    function readPerformer(id: Doc<"eventSlots">["personProfileId"]) {
      if (id === undefined) return Promise.resolve(undefined);
      const cached = profileCache.get(id) ?? timelinePerformer(ctx.db, id);
      profileCache.set(id, cached);
      return cached;
    }
    function preload(page: Array<Pick<Doc<"eventSlots">, "personProfileId" | "performers">>) {
      return Promise.all(page.flatMap(row => [readPerformer(row.personProfileId), ...(row.performers ?? []).map(credit => readPerformer(credit.personProfileId))]));
    }
    async function billing(row: { performers?: Doc<"eventSlots">["performers"] }) {
      if (row.performers === undefined) return {};
      const performers = await Promise.all(row.performers.map(async entry => {
        const person = await readPerformer(entry.personProfileId);
        if (person) people.set(person.id, person);
        return { label: entry.label, ...(person ? { person } : {}) };
      }));
      return { performers };
    }
    let continuation: { isDone: boolean; continueCursor: string };
    switch (state.phase) {
      case "slots": {
        const page = await ctx.db.query("eventSlots").withIndex("by_eventId_reviewState_startAt", q => q.eq("eventId", eventId).eq("reviewState", "confirmed")).paginate(options);
        continuation = page;
        await preload(page.page);
        for (const row of page.page) {
          if (event.scheduleKind === "date_only") continue;
          const slot = await timelineSlot(ctx.db, row, readPerformer);
          if (slot === null) continue;
          if (slot.performer !== undefined) people.set(slot.performer.id, slot.performer);
          if (args.detail || touchesTimeline(slot.schedule, args.range)) items.push(slot);
          const shared = await billing(row);
          if (args.detail) rows.push({kind: "slot", key: slot.id, position: row.position, displayLabel: slot.displayLabel,
            roleLabel: row.roleLabel || undefined, startAt: slot.schedule.startAt,
            ...(slot.schedule.kind === "timed" ? {endAt: slot.schedule.endAt} : {}),
            ...(slot.performer ? {performer: slot.performer} : {}), ...shared});
        }
        break;
      }
      case "lineup": {
        const page = await ctx.db.query("eventLineupEntries").withIndex("by_eventId_position", q => q.eq("eventId", eventId)).paginate(options);
        continuation = page;
        await preload(page.page);
        for (const row of page.page) {
          const person = await readPerformer(row.personProfileId);
          if (person !== undefined) people.set(person.id, person);
          const shared = await billing(row);
          if (args.detail) rows.push({kind: "lineup", key: row._id, position: row.position, displayLabel: row.performerLabel,
            roleLabel: row.roleLabel, ...(person ? {performer: person} : {}), ...shared});
        }
        break;
      }
      case "participants": {
        const page = await ctx.db.query("eventParticipants").withIndex("by_eventId", q => q.eq("eventId", eventId)).paginate(options);
        continuation = page;
        for (const row of page.page) {
          if (row.confirmationState !== "confirmed") continue;
          const person = await readPerformer(row.personProfileId);
          if (person !== undefined) people.set(person.id, person);
          if (args.detail && person) rows.push({kind: "participant", key: row._id, position: 0, displayLabel: person.displayName,
            roleLabel: row.roleLabel || undefined, performer: person});
        }
        break;
      }
    }
    const next = state.phase === "slots" ? "lineup" : state.phase === "lineup" ? "participants" : null;
    const cursor = continuation.isDone
      ? next === null ? null : encodeTimelineCursor(scope, args.range, { phase: next, databaseCursor: null })
      : encodeTimelineCursor(scope, args.range, { phase: state.phase, databaseCursor: continuation.continueCursor });
    return { items, performers: [...people.values()], cursor, complete: cursor === null, ...(args.detail ? {detail: {kind: "available" as const, host: identity.host, rows}} : {}) };
  },
});

export const resolveSaved = query({
  args: { references: v.array(referenceValidator) },
  handler: async (ctx, args): Promise<SavedResolution[]> => {
    if (args.references.length > 50) throw new Error("Too many saved references");
    const results: SavedResolution[] = [];
    for (const reference of args.references) {
      const unavailable = { reference, kind: "unavailable" } satisfies SavedResolution;
      const eventId = ctx.db.normalizeId("events", reference.eventId);
      const record = eventId === null ? null : await ctx.db.get(eventId);
      const event = record === null ? null : await timelineEventIdentity(ctx.db, record, { includeCancelled: true });
      if (event === null) { results.push(unavailable); continue; }
      if (reference.kind === "event") {
        results.push({ reference, kind: "available", event, status: event.status });
        continue;
      }
      const slotId = ctx.db.normalizeId("eventSlots", reference.slotId);
      const row = slotId === null ? null : await ctx.db.get(slotId);
      if (row === null || row.eventId !== eventId || event.schedule.kind === "date_only") { results.push(unavailable); continue; }
      const slot = await timelineSlot(ctx.db, row);
      results.push(slot === null ? unavailable : { reference, kind: "available", event, status: event.status, slot });
    }
    return results;
  },
});
