import { resolveEventRecapWindow } from "./_eventRecapWindow";
import type { Doc, Id } from "./_generated/dataModel";
import { query, type QueryCtx } from "./_generated/server";
import { isManagedIntegrationSession, readIntegrationRollups } from "./_groupObservationPolicy";
import { base, checkedPagination, checkedRange, context, range, requireCategory } from "./clubAnalytics.policy";
import { paginationOptsValidator } from "convex/server";
import { v } from "convex/values";

export const listAssociationSuggestions = query({
  args: { ...base, paginationOpts: paginationOptsValidator },
  returns: v.object({
    page: v.array(
      v.object({
        id: v.id("eventInstanceAssociations"),
        eventTitle: v.union(v.string(), v.null()),
        sessionId: v.union(v.id("instanceSessions"), v.null()),
        worldName: v.union(v.string(), v.null()),
        openedAt: v.union(v.number(), v.null()),
        confidence: v.number(),
        canConfirm: v.boolean(),
      }),
    ),
    isDone: v.boolean(),
    continueCursor: v.string(),
  }),
  handler: async (ctx, args) => {
    const state = await context(ctx, args.communitySlug);
    if (state.actor.kind !== "owner" && !state.actor.permissions.includes("manage_events"))
      throw new Error("You do not have access to this action.");
    requireCategory(state, "event_recaps");
    if (
      !state.integration ||
      (state.integration.enabledFeatures && !state.integration.enabledFeatures.includes("analytics"))
    )
      return { page: [], isDone: true, continueCursor: "" };
    const result = await ctx.db
      .query("eventInstanceAssociations")
      .withIndex("by_communityProfileId_state", (q) =>
        q.eq("communityProfileId", state.community._id).eq("state", "suggested"),
      )
      .paginate(checkedPagination(args.paginationOpts));
    const page = await Promise.all(
      result.page.map(async (association) => {
        const [event, session] = await Promise.all([
          ctx.db.get(association.eventId),
          ctx.db.get(association.sessionId),
        ]);
        const world = session?.worldId ? await ctx.db.get(session.worldId) : null;
        const confirmed = session
          ? await ctx.db
              .query("eventInstanceAssociations")
              .withIndex("by_sessionId_state", (q) => q.eq("sessionId", session._id).eq("state", "confirmed"))
              .first()
          : null;
        const validSession = !!session && isManagedIntegrationSession(state.integration, state.community._id, session);
        const validEvent = !!event && event.communityProfileId === state.community._id;
        return {
          id: association._id,
          eventTitle: validEvent ? event.title : null,
          sessionId: validSession ? session._id : null,
          worldName: validSession ? (world?.displayName ?? null) : null,
          openedAt: validSession ? session.openedAt : null,
          confidence: association.confidence,
          canConfirm: validEvent && eventCanBeConfirmed(event) && validSession && !confirmed,
        };
      }),
    );
    return { page, isDone: result.isDone, continueCursor: result.continueCursor };
  },
});

export const listEventRecaps = query({
  args: { ...base, ...range, paginationOpts: paginationOptsValidator },
  returns: v.object({
    page: v.array(
      v.object({
        id: v.id("communityTelemetryRollups"),
        eventId: v.id("events"),
        title: v.string(),
        slug: v.union(v.string(), v.null()),
        startAt: v.number(),
        endAt: v.number(),
        peak: v.number(),
        playerHours: v.number(),
        scheduledStartAt: v.number(),
        scheduledEndAt: v.union(v.number(), v.null()),
        effectiveEndAt: v.union(v.number(), v.null()),
        recapEndAt: v.union(v.number(), v.null()),
        canEdit: v.boolean(),
        coverageRatio: v.number(),
        groupMemberCount: v.optional(v.number()),
        netChange: v.optional(v.number()),
      }),
    ),
    isDone: v.boolean(),
    continueCursor: v.string(),
  }),
  handler: async (ctx, args) => {
    checkedRange(args.startAt, args.endAt);
    const state = await context(ctx, args.communitySlug);
    requireCategory(state, "event_recaps");
    if (!state.integration || args.endAt <= state.epoch) return { page: [], isDone: true, continueCursor: "" };
    const opts = checkedPagination(args.paginationOpts);
    const managesEvents = state.actor.kind === "owner" || state.actor.permissions.includes("manage_events");
    const startAt = Math.max(args.startAt, state.epoch);
    return collectRecaps(ctx, state, state.integration, opts, startAt, args.endAt, managesEvents);
  },
});

function eventCanBeConfirmed(event: Doc<"events">) {
  return event.startAt !== undefined && event.scheduleKind !== "date_only";
}
function recapAnchor(
  ctx: QueryCtx,
  cursor: string | null,
  startAt: number,
  endAt: number,
): { at: number; createdAt: number; id: Id<"communityTelemetryRollups"> } | null {
  if (!cursor) return null;
  try {
    const parsed: unknown = JSON.parse(cursor);
    if (typeof parsed !== "object" || parsed === null) throw new Error();
    const fields = parsed as Record<string, unknown>;
    const id = typeof fields.id === "string" ? ctx.db.normalizeId("communityTelemetryRollups", fields.id) : null;
    if (
      !id ||
      !Number.isSafeInteger(fields.at) ||
      !Number.isFinite(fields.createdAt) ||
      (fields.at as number) < startAt ||
      (fields.at as number) >= endAt
    )
      throw new Error();
    return { at: fields.at as number, createdAt: fields.createdAt as number, id };
  } catch {
    throw new Error("InvalidCursor: recap cursor.");
  }
}

async function eventRecap(
  ctx: QueryCtx,
  row: Doc<"communityTelemetryRollups">,
  state: Awaited<ReturnType<typeof context>>,
  integration: Doc<"communityVrchatIntegrations">,
  managesEvents: boolean,
  remainingAssociations: number,
) {
  const skipped = { recap: null, associationCount: 0 };
  if (!row.eventId) return skipped;
  const event = await ctx.db.get(row.eventId);
  if (
    !event ||
    event.communityProfileId !== state.community._id ||
    (!managesEvents && event.publicationState !== "published")
  )
    return skipped;
  const window = await resolveEventRecapWindow(ctx.db, event, integration, Math.min(1000, remainingAssociations));
  if (!window) return skipped;
  const recap = {
    scheduledStartAt: window.startAt,
    scheduledEndAt: event.endAt ?? null,
    effectiveEndAt: window.rangeValid ? window.endAt : null,
    recapEndAt: event.recapEndAt ?? null,
    canEdit: managesEvents,
    id: row._id,
    eventId: event._id,
    title: event.title,
    slug: event.slug ?? null,
    startAt: row.bucketStartAt,
    endAt: row.bucketEndAt,
    peak: row.peakConcurrency,
    playerHours: row.playerMinutes / 60,
    coverageRatio: row.coverageRatio,
    ...recapMembership(state, row),
  };
  return { recap, associationCount: window.associationCount ?? 0 };
}

type RecapContext = Awaited<ReturnType<typeof context>>;
async function collectRecaps(
  ctx: QueryCtx,
  state: RecapContext,
  integration: Doc<"communityVrchatIntegrations">,
  opts: ReturnType<typeof checkedPagination>,
  startAt: number,
  endAt: number,
  managesEvents: boolean,
) {
  let anchor = recapAnchor(ctx, opts.cursor, startAt, endAt);
  const page = [];
  let scanned = 0;
  let remainingAssociations = 2500;
  let isDone = false;
  // Convex permits one .paginate() per query. Walk a bounded indexed range
  // with a row cursor so hidden event rollups cannot consume visible slots.
  while (page.length < opts.numItems && scanned < 1000 && !isDone) {
    const chunkSize = Math.min(100, Math.max(20, (opts.numItems - page.length) * 4), 1000 - scanned);
    const rows = await readIntegrationRollups(ctx.db, integration, {
      grain: "event",
      startAt,
      endAt: endAt,
      limit: chunkSize,
      before: anchor,
    });

    let consumed = 0;
    for (const row of rows) {
      anchor = { at: row.bucketStartAt, createdAt: row._creationTime, id: row._id };
      scanned++;
      consumed++;
      const result = await eventRecap(ctx, row, state, integration, managesEvents, remainingAssociations);
      remainingAssociations -= result.associationCount;
      if (!result.recap) continue;
      page.push(result.recap);
      if (page.length === opts.numItems) break;
    }
    if (consumed === rows.length && rows.length < chunkSize) isDone = true;
  }
  return {
    page,
    isDone,
    continueCursor: anchor ? JSON.stringify(anchor) : "",
  };
}
function recapMembership(state: RecapContext, row: Doc<"communityTelemetryRollups">) {
  return {
    ...(state.allowed("group_size") && row.groupMemberCount !== undefined
      ? { groupMemberCount: row.groupMemberCount }
      : {}),
    ...(state.allowed("membership_movement") && row.groupMemberGrowth !== undefined
      ? { netChange: row.groupMemberGrowth }
      : {}),
  };
}
