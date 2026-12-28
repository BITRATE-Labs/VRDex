import { MAX_OBSERVED_GAP_MS, summarizeSeriesSegment } from "./_clubAnalyticsMath";
import { CURRENT_FRESHNESS_MS } from "./_communityTelemetry";
import { query, type QueryCtx } from "./_generated/server";
import { isManagedIntegrationSession, resolveManagedIntegrationSession } from "./_groupObservationPolicy";
import {
  base,
  checkedPagination,
  checkedRange,
  context,
  instancePoint,
  instanceSeriesPoint,
  instanceSeriesPointValidator,
  pageReturn,
  point,
  projectPopulationPoints,
  projectSession,
  range,
  requireCategory,
  requirePopulationPoints,
  requireSession,
  sessionLiveness,
  sessionView,
} from "./clubAnalytics.policy";
import { paginationOptsValidator } from "convex/server";
import { v } from "convex/values";

// Empty filtered pages still need a clock without changing pagination arguments.
export const getInstanceListClock = query({
  args: { ...base, freshnessNonce: v.string() },
  returns: v.number(),
  handler: async (ctx, args) => {
    const state = await context(ctx, args.communitySlug);
    requireCategory(state, "instance_history");
    return Date.now();
  },
});

export const listInstances = query({
  args: {
    ...base,
    kind: v.union(v.literal("live"), v.literal("past"), v.literal("history")),
    freshnessNonce: v.optional(v.string()),
    paginationOpts: paginationOptsValidator,
  },
  returns: v.object({
    page: v.array(sessionView),
    isDone: v.boolean(),
    continueCursor: v.string(),
  }),
  handler: async (ctx, args) => {
    const state = await context(ctx, args.communitySlug);
    requireCategory(state, "instance_history");
    if (!state.integration) return { page: [], isDone: true, continueCursor: "" };
    const now = Date.now();
    const liveness = await sessionLiveness(ctx, state, now);
    const liveObservedAt = liveness.observedAt;
    const opts = checkedPagination(args.paginationOpts);
    if (args.kind === "live") {
      if (!Number.isFinite(liveness.stoppedAt)) return { page: [], isDone: true, continueCursor: "" };
      const result = await ctx.db
        .query("instanceSessions")
        .withIndex("by_integration_canonical_state_lastObservedAt", (q) =>
          q
            .eq("integrationId", state.integration!._id)
            .eq("mergedIntoSessionId", undefined)
            .eq("state", "open")
            .gte("lastObservedAt", Math.max(now - CURRENT_FRESHNESS_MS, liveness.stoppedAt))
            .lte("lastObservedAt", now),
        )
        .filter((q) =>
          q.and(q.gte(q.field("openedAt"), state.epoch), q.gte(q.field("lastObservedAt"), q.field("openedAt"))),
        )
        .order("desc")
        .paginate(opts);
      return {
        page: await Promise.all(
          result.page
            .filter((session) => isManagedIntegrationSession(state.integration, state.community._id, session))
            .map((session) => projectSession(ctx, session, now, liveObservedAt(session))),
        ),
        isDone: result.isDone,
        continueCursor: result.continueCursor,
      };
    }
    const sessions =
      args.kind === "past"
        ? ctx.db
            .query("instanceSessions")
            .withIndex("by_integration_canonical_state_openedAt", (q) =>
              q
                .eq("integrationId", state.integration!._id)
                .eq("mergedIntoSessionId", undefined)
                .eq("state", "closed")
                .gte("openedAt", state.epoch),
            )
        : ctx.db
            .query("instanceSessions")
            .withIndex("by_integration_canonical_openedAt", (q) =>
              q
                .eq("integrationId", state.integration!._id)
                .eq("mergedIntoSessionId", undefined)
                .gte("openedAt", state.epoch),
            );
    const result = await sessions.order("desc").paginate(opts);
    return {
      page: await Promise.all(
        result.page
          .filter(
            (session) =>
              isManagedIntegrationSession(state.integration, state.community._id, session) &&
              (args.kind === "live"
                ? liveObservedAt(session) !== null
                : args.kind === "past"
                  ? session.state === "closed"
                  : true),
          )
          .map((session) => projectSession(ctx, session, now, liveObservedAt(session))),
      ),
      isDone: result.isDone,
      continueCursor: result.continueCursor,
    };
  },
});

export const getInstance = query({
  args: { ...base, sessionId: v.string(), freshnessNonce: v.optional(v.string()) },
  returns: v.union(v.object({ ...sessionView.fields, androidSupported: v.optional(v.boolean()) }), v.null()),
  handler: async (ctx, args) => {
    const state = await context(ctx, args.communitySlug);
    if (!state.allowed("instance_history")) return null;
    const sessionId = ctx.db.normalizeId("instanceSessions", args.sessionId);
    if (!sessionId) return null;
    const session = await resolveManagedIntegrationSession(ctx.db, state.integration, state.community._id, sessionId);
    if (!session) return null;
    const now = Date.now();
    const liveObservedAt = (await sessionLiveness(ctx, state, now)).observedAt;
    const [view, world] = await Promise.all([
      projectSession(ctx, session, now, liveObservedAt(session)),
      ctx.db
        .query("worlds")
        .withIndex("by_vrchatWorldId", (q) => q.eq("vrchatWorldId", session.vrchatWorldId))
        .first(),
    ]);
    const platforms = world?.platformCompatibility;
    return { ...view, ...(platforms?.length ? { androidSupported: platforms.includes("android") } : {}) };
  },
});

const instanceHistoryArgs = {
  ...base,
  ...range,
  sessionId: v.id("instanceSessions"),
  paginationOpts: paginationOptsValidator,
};
export const getInstanceSeries = query({
  args: instanceHistoryArgs,
  returns: v.object({
    ...pageReturn.fields,
    page: v.array(instanceSeriesPointValidator),
    before: v.union(instanceSeriesPointValidator, v.null()),
    after: v.union(instanceSeriesPointValidator, v.null()),
  }),
  handler: async (ctx, args) => {
    checkedRange(args.startAt, args.endAt, Infinity);
    const { state, session } = await requireSession(ctx, args.communitySlug, args.sessionId);
    const startAt = Math.max(state.epoch, session.openedAt, args.startAt),
      endAt = args.endAt;
    if (endAt <= startAt)
      return {
        page: [],
        isDone: true,
        continueCursor: "",
        before: null,
        after: null,
      };
    const result = await observationPage(ctx, session, startAt, endAt, checkedPagination(args.paginationOpts));
    const before = await previousObservation(ctx, state, session, startAt);
    const after = await nextObservation(ctx, session, endAt, endAt + MAX_OBSERVED_GAP_MS);
    return {
      page: requirePopulationPoints(
        await projectPopulationPoints(
          ctx,
          session.integrationId,
          Math.max(state.epoch, session.openedAt),
          result.page.map(instanceSeriesPoint),
          session._id,
        ),
      ),
      isDone: result.isDone,
      continueCursor: result.continueCursor,
      before: before ? instanceSeriesPoint(before) : null,
      after: after
        ? requirePopulationPoints(
            await projectPopulationPoints(
              ctx,
              session.integrationId,
              Math.max(state.epoch, session.openedAt),
              [instanceSeriesPoint(after)],
              session._id,
            ),
          )[0]!
        : null,
    };
  },
});

/** Lifetime list metrics without downloading lifetime observations to the browser. */
export const getInstanceSummaryPage = query({
  args: instanceHistoryArgs,
  returns: v.object({
    page: v.array(
      v.object({
        peak: v.union(v.number(), v.null()),
        area: v.number(),
        observedDuration: v.number(),
        first: v.union(point, v.null()),
        last: v.union(point, v.null()),
      }),
    ),
    isDone: v.boolean(),
    continueCursor: v.string(),
  }),
  handler: async (ctx, args) => {
    checkedRange(args.startAt, args.endAt, Infinity);
    const { state, session } = await requireSession(ctx, args.communitySlug, args.sessionId);
    const startAt = Math.max(state.epoch, session.openedAt, args.startAt);
    const historyEndAt = Math.max(session.lastObservedAt + 1, session.closedAt ?? 0);
    const endAt = Math.min(args.endAt, historyEndAt);
    const opts = checkedPagination(args.paginationOpts);
    if (endAt <= startAt) return { page: [], isDone: true, continueCursor: "" };
    const result = await observationPage(ctx, session, startAt, endAt, opts);
    const points = result.page.map(instancePoint);
    if (opts.cursor === null) {
      const before = await previousObservation(ctx, state, session, startAt);
      if (before) points.unshift(instancePoint(before));
    }
    if (result.isDone) {
      const after = await nextObservation(ctx, session, endAt, Math.min(endAt + MAX_OBSERVED_GAP_MS, historyEndAt));
      if (after) points.push(instancePoint(after));
    }
    const projected = requirePopulationPoints(
      await projectPopulationPoints(
        ctx,
        session.integrationId,
        Math.max(state.epoch, session.openedAt),
        points,
        session._id,
      ),
    );
    // Boundary samples close real observed intervals, never an invented tail.
    return {
      page: points.length ? [summarizeSeriesSegment(projected, startAt, endAt)] : [],
      isDone: result.isDone,
      continueCursor: result.continueCursor,
    };
  },
});

type InstanceHistory = Awaited<ReturnType<typeof requireSession>>;
async function observationPage(
  ctx: QueryCtx,
  session: InstanceHistory["session"],
  startAt: number,
  endAt: number,
  opts: ReturnType<typeof checkedPagination>,
) {
  return await ctx.db
    .query("instancePopulationObservations")
    .withIndex("by_sessionId_observedAt", (q) =>
      q.eq("sessionId", session._id).gte("observedAt", startAt).lt("observedAt", endAt),
    )
    .paginate(opts);
}
async function previousObservation(
  ctx: QueryCtx,
  state: InstanceHistory["state"],
  session: InstanceHistory["session"],
  startAt: number,
) {
  return await ctx.db
    .query("instancePopulationObservations")
    .withIndex("by_sessionId_observedAt", (q) =>
      q
        .eq("sessionId", session._id)
        .gte("observedAt", Math.max(state.epoch, session.openedAt))
        .lt("observedAt", startAt),
    )
    .order("desc")
    .first();
}
async function nextObservation(ctx: QueryCtx, session: InstanceHistory["session"], endAt: number, until: number) {
  return await ctx.db
    .query("instancePopulationObservations")
    .withIndex("by_sessionId_observedAt", (q) =>
      q.eq("sessionId", session._id).gte("observedAt", endAt).lte("observedAt", until),
    )
    .first();
}
