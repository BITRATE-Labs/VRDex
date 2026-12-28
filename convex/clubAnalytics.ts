import { MAX_OBSERVED_GAP_MS, summarizeSeries } from "./_clubAnalyticsMath";
import { CLUB_CATEGORIES, clubCategory } from "./_clubModel";
import { membershipCoverage } from "./_collectionCoverage";
import { CURRENT_FRESHNESS_MS } from "./_communityTelemetry";
import { mutation, query, type QueryCtx } from "./_generated/server";
import {
  DEFAULTS,
  base,
  checkedPagination,
  checkedRange,
  context,
  memberPoint,
  pageReturn,
  populationPoint,
  preferences,
  preferencesFor,
  projectPopulationPoints,
  range,
  requireCategory,
  requirePopulationPoints,
  summary,
} from "./clubAnalytics.policy";
import { paginationOptsValidator } from "convex/server";
import { v } from "convex/values";

export {
  getInstanceListClock,
  listInstances,
  getInstance,
  getInstanceSeries,
  getInstanceSummaryPage,
} from "./clubAnalytics.instances";
export { listAssociationSuggestions, listEventRecaps } from "./clubAnalytics.recaps";

export const getContext = query({
  args: { ...base, freshnessNonce: v.optional(v.string()) },
  returns: v.object({
    epochStartedAt: v.union(v.number(), v.null()),
    groupCreatedAt: v.optional(v.number()),
    now: v.number(),
    current: v.object({
      population: v.optional(v.number()),
      activeInstances: v.optional(v.number()),
      groupMemberCount: v.optional(v.number()),
      groupMemberObservedAt: v.optional(v.number()),
      observedAt: v.optional(v.number()),
    }),
    readableCategories: v.array(clubCategory),
    preferences,
    clubDefaults: preferences,
    savedPersonal: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const state = await context(ctx, args.communitySlug);
    const defaults = await preferencesFor(ctx, state.community._id, "", "club");
    const personal = await preferencesFor(ctx, state.community._id, state.actor.subject!.tokenIdentifier, "personal");
    const clubDefaults = defaults ? { widgets: defaults.widgets, rangeDays: defaults.rangeDays } : DEFAULTS;
    const now = Date.now();
    const { population, members, groupMetadata } = await latestCounts(ctx, state);
    const fresh = population && isFreshPopulation(state, population, now);
    return {
      epochStartedAt: state.integration ? state.epoch : null,
      ...(groupMetadata?.groupCreatedAt === undefined ? {} : { groupCreatedAt: groupMetadata.groupCreatedAt }),
      now,
      current: {
        ...(fresh
          ? {
              population: population.totalPopulation,
              activeInstances: population.activeInstanceCount,
              observedAt: population.observedAt,
            }
          : {}),
        ...(members ? { groupMemberCount: members.memberCount, groupMemberObservedAt: members.observedAt } : {}),
      },
      readableCategories: CLUB_CATEGORIES.filter(state.allowed),
      preferences: personal ? { widgets: personal.widgets, rangeDays: personal.rangeDays } : clubDefaults,
      clubDefaults,
      savedPersonal: !!personal,
    };
  },
});

export const getBucket = query({
  args: { ...base, ...range, freshnessNonce: v.optional(v.string()) },
  returns: v.object({
    ...range,
    now: v.number(),
    complete: v.boolean(),
    population: v.union(summary, v.null()),
    membership: v.union(
      v.null(),
      v.object({
        lastValue: v.union(v.number(), v.null()),
        observedAt: v.union(v.number(), v.null()),
        netChange: v.union(v.number(), v.null()),
        continuous: v.boolean(),
        continuousUntil: v.union(v.number(), v.null()),
      }),
    ),
  }),
  handler: async (ctx, args) => {
    checkedRange(args.startAt, args.endAt, 26 / 24);
    const now = Date.now();
    const state = await context(ctx, args.communitySlug);
    if (!state.integration || args.endAt <= state.epoch)
      return {
        now,
        startAt: args.startAt,
        endAt: args.endAt,
        complete: true,
        population: null,
        membership: null,
      };
    const integrationId = state.integration._id,
      startAt = Math.max(state.epoch, args.startAt),
      endAt = args.endAt;
    const bucket = { state, integrationId, startAt, endAt, requestedStartAt: args.startAt, now };
    const { population, complete: populationComplete } = await bucketPopulation(ctx, bucket);
    const { membership, complete: membershipComplete } = await bucketMembership(ctx, bucket);
    const complete = populationComplete && membershipComplete;
    return {
      now,
      startAt: args.startAt,
      endAt: args.endAt,
      complete,
      population,
      membership,
    };
  },
});

export const getMembershipCoverage = query({
  args: { ...base, ...range },
  returns: v.object({ complete: v.boolean(), intervals: v.array(v.object(range)) }),
  handler: async (ctx, args) => {
    checkedRange(args.startAt, args.endAt, 26 / 24);
    const state = await context(ctx, args.communitySlug);
    requireCategory(state, "group_size");
    if (!state.integration || args.endAt <= state.epoch) return { complete: true, intervals: [] };
    return membershipCoverage(ctx, state.integration._id, Math.max(args.startAt, state.epoch), args.endAt, state.epoch);
  },
});

export const getSeries = query({
  args: {
    ...base,
    ...range,
    kind: v.union(v.literal("population"), v.literal("members")),
    paginationOpts: paginationOptsValidator,
  },
  returns: pageReturn,
  handler: async (ctx, args) => {
    checkedRange(args.startAt, args.endAt);
    const state = await context(ctx, args.communitySlug);
    requireCategory(state, args.kind === "population" ? "population_history" : "group_size");
    if (!state.integration || args.endAt <= state.epoch)
      return {
        page: [],
        isDone: true,
        continueCursor: "",
        before: null,
        after: null,
      };
    const integrationId = state.integration._id,
      startAt = Math.max(state.epoch, args.startAt),
      endAt = args.endAt,
      opts = checkedPagination(args.paginationOpts);
    if (args.kind === "population") {
      const result = await ctx.db
        .query("communityPopulationObservations")
        .withIndex("by_integrationId_observedAt", (q) =>
          q.eq("integrationId", integrationId).gte("observedAt", startAt).lt("observedAt", endAt),
        )
        .paginate(opts);
      const { before, after } = await populationBoundaries(ctx, { state, integrationId, startAt, endAt });
      return {
        page: requirePopulationPoints(
          await projectPopulationPoints(ctx, integrationId, state.epoch, result.page.map(populationPoint)),
        ),
        isDone: result.isDone,
        continueCursor: result.continueCursor,
        before: before ? populationPoint(before) : null,
        after: after
          ? requirePopulationPoints(
              await projectPopulationPoints(ctx, integrationId, state.epoch, [populationPoint(after)]),
            )[0]!
          : null,
      };
    }
    const result = await ctx.db
      .query("communityMemberCountObservations")
      .withIndex("by_integrationId_observedAt", (q) =>
        q.eq("integrationId", integrationId).gte("observedAt", startAt).lt("observedAt", endAt),
      )
      .paginate(opts);
    const before = await precedingCount(ctx, { state, integrationId, startAt });
    return {
      page: result.page.map(memberPoint),
      isDone: result.isDone,
      continueCursor: result.continueCursor,
      before: before ? memberPoint(before) : null,
      after: null,
    };
  },
});

export const savePreferences = mutation({
  args: {
    ...base,
    scope: v.union(v.literal("club"), v.literal("personal")),
    ...preferences.fields,
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const state = await context(ctx, args.communitySlug);
    if (args.scope === "club" && state.actor.kind !== "owner")
      throw new Error("Only the club owner can change the default dashboard.");
    if (
      args.widgets.length > DEFAULTS.widgets.length ||
      new Set(args.widgets).size !== args.widgets.length ||
      args.widgets.some((id) => !DEFAULTS.widgets.includes(id))
    )
      throw new Error("Invalid dashboard widgets.");
    const subjectTokenIdentifier = args.scope === "club" ? "" : state.actor.subject!.tokenIdentifier;
    const saved = await preferencesFor(ctx, state.community._id, subjectTokenIdentifier, args.scope);
    const values = {
      communityProfileId: state.community._id,
      scope: args.scope,
      subjectTokenIdentifier,
      widgets: args.widgets,
      rangeDays: args.rangeDays,
      updatedAt: Date.now(),
    };
    if (saved) await ctx.db.patch(saved._id, values);
    else await ctx.db.insert("communityDashboardPreferences", values);
    return null;
  },
});

export const resetPersonalPreferences = mutation({
  args: base,
  returns: v.null(),
  handler: async (ctx, args) => {
    const state = await context(ctx, args.communitySlug);
    const saved = await preferencesFor(ctx, state.community._id, state.actor.subject!.tokenIdentifier, "personal");
    if (saved) await ctx.db.delete(saved._id);
    return null;
  },
});

type ClubContext = Awaited<ReturnType<typeof context>>;
type Bucket = {
  state: ClubContext;
  integrationId: NonNullable<ClubContext["integration"]>["_id"];
  startAt: number;
  endAt: number;
  requestedStartAt: number;
  now: number;
};
async function populationBoundaries(
  ctx: QueryCtx,
  { state, integrationId, startAt, endAt }: Pick<Bucket, "state" | "integrationId" | "startAt" | "endAt">,
) {
  const before = await ctx.db
    .query("communityPopulationObservations")
    .withIndex("by_integrationId_observedAt", (q) =>
      q.eq("integrationId", integrationId).gte("observedAt", state.epoch).lt("observedAt", startAt),
    )
    .order("desc")
    .first();
  const after = await ctx.db
    .query("communityPopulationObservations")
    .withIndex("by_integrationId_observedAt", (q) =>
      q
        .eq("integrationId", integrationId)
        .gte("observedAt", endAt)
        .lte("observedAt", endAt + MAX_OBSERVED_GAP_MS),
    )
    .first();
  return { before, after };
}

async function precedingCount(
  ctx: QueryCtx,
  { state, integrationId, startAt }: Pick<Bucket, "state" | "integrationId" | "startAt">,
) {
  return ctx.db
    .query("communityMemberCountObservations")
    .withIndex("by_integrationId_observedAt", (q) =>
      q.eq("integrationId", integrationId).gte("observedAt", state.epoch).lt("observedAt", startAt),
    )
    .order("desc")
    .first();
}

async function latestCounts(ctx: QueryCtx, state: ClubContext) {
  const population =
    state.integration && state.allowed("current_population")
      ? await ctx.db
          .query("communityPopulationObservations")
          .withIndex("by_integrationId_observedAt", (q) =>
            q.eq("integrationId", state.integration!._id).gte("observedAt", state.epoch),
          )
          .order("desc")
          .first()
      : null;
  const members =
    state.integration && state.allowed("group_size")
      ? await ctx.db
          .query("communityMemberCountObservations")
          .withIndex("by_integrationId_observedAt", (q) =>
            q.eq("integrationId", state.integration!._id).gte("observedAt", state.epoch),
          )
          .order("desc")
          .first()
      : null;
  const groupMetadata =
    state.integration && state.allowed("group_size")
      ? await ctx.db
          .query("vrchatGroupMemberMetadata")
          .withIndex("by_vrchatGroupId", (q) => q.eq("vrchatGroupId", state.integration!.vrchatGroupId))
          .unique()
      : null;
  return { population, members, groupMetadata };
}
function isFreshPopulation(
  state: ClubContext,
  population: Awaited<ReturnType<typeof latestCounts>>["population"],
  now: number,
) {
  return (
    population &&
    (!state.integration?.enabledFeatures || state.integration.enabledFeatures.includes("analytics")) &&
    population.coverageState === "observed" &&
    now - population.observedAt <= CURRENT_FRESHNESS_MS &&
    state.integration?.state !== "disconnected" &&
    state.integration?.state !== "disconnecting"
  );
}

async function bucketPopulation(ctx: QueryCtx, { state, integrationId, startAt, endAt, requestedStartAt }: Bucket) {
  if (!state.allowed("population_history")) return { population: null, complete: true };
  const rows = await ctx.db
    .query("communityPopulationObservations")
    .withIndex("by_integrationId_observedAt", (q) =>
      q.eq("integrationId", integrationId).gte("observedAt", startAt).lt("observedAt", endAt),
    )
    .take(5001);
  const { before, after } = await populationBoundaries(ctx, { state, integrationId, startAt, endAt });
  if (rows.length > 5000) return { population: null, complete: false };
  const points = await projectPopulationPoints(
    ctx,
    integrationId,
    state.epoch,
    [...(before ? [before] : []), ...rows, ...(after ? [after] : [])].map(populationPoint),
  );
  if (!points) return { population: null, complete: false };
  return { population: summarizeSeries(points, requestedStartAt, endAt), complete: true };
}

function membershipContinuity(
  coverage: Awaited<ReturnType<typeof membershipCoverage>> | null,
  { startAt, endAt, now }: Bucket,
) {
  const coveringInterval =
    startAt <= now
      ? coverage?.intervals.find((interval) => interval.startAt <= startAt && interval.endAt >= Math.min(endAt, now))
      : undefined;
  const continuous = !!coveringInterval;
  // Fully covered historical days never age out. Open-day continuity keeps
  // the original collection deadline, independently of query rerenders.
  const continuousUntil = coveringInterval && coveringInterval.endAt < endAt ? coveringInterval.endAt : null;
  return { continuous, continuousUntil };
}

async function groupFoundedInBucket(ctx: QueryCtx, { state, requestedStartAt, endAt }: Bucket) {
  const groupMetadata =
    state.integration && state.allowed("membership_movement") && state.allowed("group_size")
      ? await ctx.db
          .query("vrchatGroupMemberMetadata")
          .withIndex("by_vrchatGroupId", (q) => q.eq("vrchatGroupId", state.integration!.vrchatGroupId))
          .unique()
      : null;
  const groupCreatedAt = groupMetadata?.groupCreatedAt;
  const foundingInRange = groupCreatedAt !== undefined && groupCreatedAt >= requestedStartAt && groupCreatedAt < endAt;
  return foundingInRange;
}

async function bucketMembership(ctx: QueryCtx, bucket: Bucket) {
  const { state, integrationId, startAt, endAt } = bucket;
  if (!state.allowed("group_size") && !state.allowed("membership_movement"))
    return { membership: null, complete: true };
  const before = await precedingCount(ctx, { state, integrationId, startAt });
  const latest = await ctx.db
    .query("communityMemberCountObservations")
    .withIndex("by_integrationId_observedAt", (q) =>
      q.eq("integrationId", integrationId).gte("observedAt", state.epoch).lt("observedAt", endAt),
    )
    .order("desc")
    .first();
  const coverage = state.allowed("group_size")
    ? await membershipCoverage(ctx, integrationId, startAt, endAt, state.epoch)
    : null;
  const { continuous, continuousUntil } = membershipContinuity(coverage, bucket);
  const visibleLatest =
    latest?.coverageState === "observed" && (latest.observedAt >= startAt || continuous) ? latest : null;
  const foundingInRange = await groupFoundedInBucket(ctx, bucket);
  const membership = membershipSummary(
    state,
    continuous,
    continuousUntil,
    visibleLatest,
    before,
    latest,
    foundingInRange,
  );
  return { membership, complete: !coverage || coverage.complete };
}

type MemberCount = import("./_generated/dataModel").Doc<"communityMemberCountObservations"> | null;
function membershipSummary(
  state: ClubContext,
  continuous: boolean,
  continuousUntil: number | null,
  visibleLatest: MemberCount,
  before: MemberCount,
  latest: MemberCount,
  foundingInRange: boolean,
) {
  return {
    continuous,
    continuousUntil,
    lastValue: state.allowed("group_size") ? (visibleLatest?.memberCount ?? null) : null,
    observedAt: state.allowed("group_size") ? (visibleLatest?.observedAt ?? null) : null,
    netChange:
      state.allowed("membership_movement") && latest && (before || foundingInRange)
        ? latest.memberCount - (before?.memberCount ?? 1)
        : null,
  };
}
