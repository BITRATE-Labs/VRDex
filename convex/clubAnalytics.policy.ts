import { canReadCategory, readClubVisibility, clubContextBySlug } from "./_clubAccess";
import { MAX_OBSERVED_GAP_MS, markPopulationBreaks, type SeriesPoint } from "./_clubAnalyticsMath";
import type { ClubCategory } from "./_clubModel";
import { readPopulationGaps } from "./_collectionCoverage";
import { CURRENT_FRESHNESS_MS } from "./_communityTelemetry";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { readManagedIntegration, resolveManagedIntegrationSession } from "./_groupObservationPolicy";
import { v } from "convex/values";

export const base = { communitySlug: v.string() };

export const range = { startAt: v.number(), endAt: v.number() };

export const point = v.object({
  at: v.number(),
  value: v.number(),
  coverage: v.string(),
  breakBefore: v.optional(v.boolean()),
});

export const instanceSeriesPointValidator = v.object({
  ...point.fields,
  userCount: v.optional(v.number()),
  queueSize: v.optional(v.number()),
  platforms: v.optional(v.record(v.string(), v.number())),
});

export const summary = v.object({
  peak: v.union(v.number(), v.null()),
  average: v.union(v.number(), v.null()),
  playerHours: v.union(v.number(), v.null()),
  lastValue: v.union(v.number(), v.null()),
  coverageRatio: v.number(),
});

export const preferences = v.object({
  widgets: v.array(v.string()),
  rangeDays: v.union(v.literal(7), v.literal(30), v.literal(90)),
});

export const sessionView = v.object({
  id: v.id("instanceSessions"),
  worldId: v.string(),
  worldName: v.union(v.string(), v.null()),
  providerInstanceId: v.string(),
  openedAt: v.number(),
  closedAt: v.union(v.number(), v.null()),
  lastObservedAt: v.number(),
  state: v.union(v.literal("open"), v.literal("closed")),
  now: v.number(),
  liveObservedAt: v.union(v.number(), v.null()),
});

export const pageReturn = v.object({
  page: v.array(point),
  isDone: v.boolean(),
  continueCursor: v.string(),
  before: v.union(point, v.null()),
  after: v.union(point, v.null()),
});

export const DEFAULTS = {
  widgets: ["current", "activity", "membership", "instances", "recaps"],
  rangeDays: 30 as const,
};

export async function context(ctx: QueryCtx | MutationCtx, slug: string) {
  const { community, actor } = await clubContextBySlug(ctx, slug);
  if (actor.kind === "none" || !actor.subject) throw new Error("You do not have access to this page.");
  const visibility = await readClubVisibility(ctx.db, community._id);
  const integration = await readManagedIntegration(ctx.db, community._id);
  return {
    community,
    actor,
    integration,
    epoch: integration?.telemetryEpochStartedAt ?? integration?.createdAt ?? 0,
    allowed: (category: ClubCategory) => canReadCategory(actor, visibility, category),
  };
}

export function requireCategory(state: Awaited<ReturnType<typeof context>>, category: ClubCategory) {
  if (!state.allowed(category)) throw new Error("You do not have access to this category.");
}

export function checkedRange(startAt: number, endAt: number, maxDays = 93) {
  if (
    !Number.isSafeInteger(startAt) ||
    !Number.isSafeInteger(endAt) ||
    startAt >= endAt ||
    endAt - startAt > maxDays * 86400_000
  )
    throw new Error("Invalid analytics range.");
}

export function checkedPagination(opts: { numItems: number; cursor: string | null }) {
  if (!Number.isInteger(opts.numItems) || opts.numItems < 1 || opts.numItems > 500)
    throw new Error("Choose a page size between 1 and 500.");
  return opts;
}

export function populationPoint(row: Doc<"communityPopulationObservations">): SeriesPoint {
  return {
    at: row.observedAt,
    value: row.totalPopulation,
    coverage: row.coverageState,
  };
}

export function memberPoint(row: Doc<"communityMemberCountObservations">): SeriesPoint {
  return {
    at: row.observedAt,
    value: row.memberCount,
    coverage: row.coverageState,
  };
}

export function instancePoint(row: Doc<"instancePopulationObservations">): SeriesPoint {
  return {
    at: row.observedAt,
    value: row.population,
    coverage: row.coverageState,
  };
}

export function instanceSeriesPoint(row: Doc<"instancePopulationObservations">) {
  return {
    ...instancePoint(row),
    ...(row.userCount !== undefined ? { userCount: row.userCount } : {}),
    ...(row.queueSize !== undefined ? { queueSize: row.queueSize } : {}),
    ...(row.platforms !== undefined ? { platforms: row.platforms } : {}),
  };
}

export async function preferencesFor(
  ctx: QueryCtx | MutationCtx,
  communityProfileId: Id<"profiles">,
  subjectTokenIdentifier: string,
  scope: "club" | "personal",
) {
  return ctx.db
    .query("communityDashboardPreferences")
    .withIndex("by_communityProfileId_scope_subject", (q) =>
      q
        .eq("communityProfileId", communityProfileId)
        .eq("scope", scope)
        .eq("subjectTokenIdentifier", subjectTokenIdentifier),
    )
    .unique();
}

export async function sessionLiveness(ctx: QueryCtx, state: Awaited<ReturnType<typeof context>>, now: number) {
  const integration = state.integration;
  if (
    !integration ||
    integration.killSwitchEnabled ||
    !["active", "degraded"].includes(integration.state) ||
    (integration.enabledFeatures && !integration.enabledFeatures.includes("analytics"))
  )
    return {
      stoppedAt: Infinity,
      observedAt: (_session: Doc<"instanceSessions">): number | null => null,
    };
  // A later group success cannot renew an unseen session. Retain the most
  // recent explicit stop even when collection has since resumed.
  const stops = await Promise.all(
    (["estimated", "stale", "unknown", "degraded"] as const).map((coverage) =>
      ctx.db
        .query("collectionCoverageWindows")
        .withIndex("by_integrationId_state_startedAt", (q) =>
          q
            .eq("integrationId", integration._id)
            .eq("state", coverage)
            .gte("startedAt", state.epoch)
            .lte("startedAt", now),
        )
        .order("desc")
        .first(),
    ),
  );
  const stoppedAt = Math.max(
    state.epoch,
    // Repeated failures coalesce into updatedAt. Closing a stop window sets it
    // to the recovery time, a conservative bound for late session evidence.
    // An observation at or after recovery can still establish current liveness.
    ...stops.map((row) => row?.updatedAt ?? state.epoch),
  );
  return {
    stoppedAt,
    observedAt: (session: Doc<"instanceSessions">): number | null =>
      session.state === "open" &&
      session.openedAt >= state.epoch &&
      session.lastObservedAt >= Math.max(session.openedAt, stoppedAt) &&
      session.lastObservedAt <= now &&
      now - session.lastObservedAt <= CURRENT_FRESHNESS_MS
        ? session.lastObservedAt
        : null,
  };
}

export async function projectSession(
  ctx: QueryCtx,
  session: Doc<"instanceSessions">,
  now: number,
  liveObservedAt: number | null,
) {
  const world = session.worldId ? await ctx.db.get(session.worldId) : null;
  return {
    id: session._id,
    worldId: session.vrchatWorldId,
    worldName: world?.displayName ?? null,
    providerInstanceId: session.providerInstanceId,
    openedAt: session.openedAt,
    closedAt: session.closedAt ?? null,
    lastObservedAt: session.lastObservedAt,
    state: session.state,
    now,
    liveObservedAt,
  };
}

export async function requireSession(ctx: QueryCtx, communitySlug: string, sessionId: Id<"instanceSessions">) {
  const state = await context(ctx, communitySlug);
  requireCategory(state, "instance_history");
  const session = await resolveManagedIntegrationSession(ctx.db, state.integration, state.community._id, sessionId);
  if (!session) throw new Error("Instance not found.");
  return { state, session };
}

export function requirePopulationPoints(points: SeriesPoint[] | null): SeriesPoint[] {
  if (!points) throw new Error("STATISTICS_RANGE_LIMIT: population coverage exceeds the read limit.");
  return points;
}

export async function projectPopulationPoints(
  ctx: QueryCtx,
  integrationId: Id<"communityVrchatIntegrations">,
  epoch: number,
  points: SeriesPoint[],
  sessionId?: Id<"instanceSessions">,
): Promise<SeriesPoint[] | null> {
  if (!points.length) return [];
  const sorted = [...points].sort((a, b) => a.at - b.at);
  const first = sorted[0]!,
    last = sorted[sorted.length - 1]!;
  const floor = Math.max(epoch, first.at - MAX_OBSERVED_GAP_MS);
  const before = sessionId
    ? await ctx.db
        .query("instancePopulationObservations")
        .withIndex("by_sessionId_observedAt", (q) =>
          q.eq("sessionId", sessionId).gte("observedAt", floor).lt("observedAt", first.at),
        )
        .order("desc")
        .first()
    : await ctx.db
        .query("communityPopulationObservations")
        .withIndex("by_integrationId_observedAt", (q) =>
          q.eq("integrationId", integrationId).gte("observedAt", floor).lt("observedAt", first.at),
        )
        .order("desc")
        .first();
  const coverage = await readPopulationGaps(ctx, {
    integrationId,
    epochStartedAt: epoch,
    startAt: before?.observedAt ?? first.at,
    endAt: last.at,
  });
  if (!coverage.complete) return null;
  const predecessor: SeriesPoint[] = before ? [{ at: before.observedAt, value: 0, coverage: "unknown" }] : [];
  return markPopulationBreaks([...predecessor, ...sorted], coverage.gaps).slice(predecessor.length);
}
