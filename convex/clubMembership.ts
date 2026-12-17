import { canReadCategory, clubContextBySlug, readClubVisibility } from "./_clubAccess";
import { DAY_MS, checkedMembershipRange, membershipMovement, mergeCoverage } from "./_clubMembership";
import { validUserId } from "./_clubMembershipRecovery";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { internalMutation, internalQuery, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { readManagedIntegration, resolveGroupObservationPolicy } from "./_groupObservationPolicy";
import { membershipActivityIdentities, membershipIdentity } from "./_membershipActivityIdentity";
import { membershipRecoveryProjection, recoveryProvenance } from "./_membershipRecoveryProjection";
import { canReadProfile } from "./_profilePermissions";
import { event, scope } from "./clubMembership.scans";
import { paginationOptsValidator } from "convex/server";
import { ConvexError, type ObjectType, v } from "convex/values";

export {
  event,
  scope,
  workerScope,
  authorizeWorker,
  active,
  beginScan,
  ingestBatch,
  finalizeScanPage,
  resumeScan,
} from "./clubMembership.scans";

function publiclyActive(integration: Doc<"communityVrchatIntegrations">) {
  return (
    integration.state === "active" &&
    !integration.killSwitchEnabled &&
    (integration.enabledFeatures === undefined || integration.enabledFeatures.includes("analytics"))
  );
}

async function publicHistory(
  ctx: QueryCtx,
  community: Doc<"profiles">,
  integration: Doc<"communityVrchatIntegrations">,
) {
  const policy = await resolveGroupObservationPolicy(ctx.db, {
    vrchatGroupId: integration.vrchatGroupId,
    profileId: community._id,
    now: Date.now(),
  });
  if (
    policy.kind !== "managed" ||
    policy.integration._id !== integration._id ||
    policy.categories.membership_movement.audience !== "public"
  )
    return null;
  return policy.historyStartAt;
}
async function readContext(ctx: QueryCtx, slug: string, individual: boolean) {
  const { community, actor } = await clubContextBySlug(ctx, slug);
  if (actor.kind === "none" && !canReadProfile("public", community)) return null;
  const visibility = await readClubVisibility(ctx.db, community._id);
  if (
    (individual && actor.kind === "none") ||
    !canReadCategory(actor, visibility, individual ? "individual_membership_history" : "membership_movement")
  )
    throw new Error("You do not have access to this category.");
  const integration = await readManagedIntegration(ctx.db, community._id);
  if (!integration || (actor.kind === "none" && !publiclyActive(integration))) return null;
  let historyStartAt = integration.telemetryEpochStartedAt ?? integration.createdAt;
  if (actor.kind === "none") {
    const publicSince = await publicHistory(ctx, community, integration);
    if (publicSince === null) return null;
    historyStartAt = Math.max(historyStartAt, publicSince);
  }
  return {
    integrationId: integration._id,
    historyStartAt,
    epochStartedAt: integration.telemetryEpochStartedAt ?? integration.createdAt,
  };
}

export const getMovementBucket = query({
  args: { communitySlug: v.string(), startAt: v.number(), endAt: v.number() },
  returns: v.object({
    joins: v.union(v.number(), v.null()),
    departures: v.union(v.number(), v.null()),
    complete: v.boolean(),
  }),
  handler: async (ctx, args) => {
    checkedMembershipRange(args.startAt, args.endAt, 25 * 3600_000);
    const state = await readContext(ctx, args.communitySlug, false);
    const unknown = { joins: null, departures: null, complete: false };
    if (!state || args.startAt < state.historyStartAt) return unknown;
    const intervals = [];
    for (let day = Math.floor(args.startAt / DAY_MS) * DAY_MS; day < args.endAt; day += DAY_MS) {
      const coverage = await ctx.db
        .query("communityMembershipCoverage")
        .withIndex("by_day", (q) =>
          q.eq("integrationId", state.integrationId).eq("epochStartedAt", state.epochStartedAt).eq("day", day),
        )
        .unique();
      intervals.push(
        ...(coverage?.intervals ?? []).map((interval) => ({
          startAt: Math.max(interval.startAt, state.historyStartAt),
          endAt: interval.endAt,
        })),
      );
    }
    if (!mergeCoverage(intervals).some((i) => i.startAt <= args.startAt && i.endAt >= args.endAt)) return unknown;
    const rows = await verifiedEvents(ctx, state, args).take(5001);
    if (rows.length > 5000) return unknown;
    return {
      joins: rows.filter((r) => membershipMovement(r.eventType) === "join").length,
      departures: rows.filter((r) => membershipMovement(r.eventType) === "departure").length,
      complete: true,
    };
  },
});

const activityArgs = {
  communitySlug: v.string(),
  startAt: v.number(),
  endAt: v.number(),
  paginationOpts: paginationOptsValidator,
  targetUserId: v.optional(v.string()),
  eventType: v.optional(v.string()),
};

type Activity = ObjectType<typeof activityArgs>;

type ActivityContext = NonNullable<Awaited<ReturnType<typeof readContext>>>;

function validateActivity(args: Activity) {
  checkedMembershipRange(args.startAt, args.endAt, 366 * DAY_MS);
  if (
    (args.targetUserId !== undefined && !validUserId(args.targetUserId)) ||
    (args.eventType !== undefined && (!args.eventType || args.eventType.length > 200))
  )
    throw new Error("Invalid membership filter.");
  if (
    !Number.isInteger(args.paginationOpts.numItems) ||
    args.paginationOpts.numItems < 1 ||
    args.paginationOpts.numItems > 100
  )
    throw new Error("Invalid membership page size.");
}

async function membershipPage(ctx: QueryCtx, args: Activity, state: ActivityContext) {
  const targetUserId = args.targetUserId?.toLowerCase();
  // Missing projections must not turn retained history into an apparently empty result.
  if (
    targetUserId !== undefined &&
    (await ctx.db
      .query("communityMembershipEvents")
      .withIndex("by_canonical_target_time", (q) =>
        q
          .eq("integrationId", state.integrationId)
          .eq("epochStartedAt", state.epochStartedAt)
          .eq("canonicalTargetUserId", undefined)
          .eq("verified", true)
          .gte("occurredAt", args.startAt)
          .lt("occurredAt", args.endAt),
      )
      .first())
  ) {
    throw new ConvexError({ code: "MEMBERSHIP_ACTIVITY_INDEX_PENDING" });
  }
  const events = ctx.db.query("communityMembershipEvents");
  const filtered =
    args.targetUserId !== undefined && args.eventType !== undefined
      ? events.withIndex("by_canonical_target_type_time", (q) =>
          q
            .eq("integrationId", state.integrationId)
            .eq("epochStartedAt", state.epochStartedAt)
            .eq("canonicalTargetUserId", targetUserId!)
            .eq("verified", true)
            .eq("eventType", args.eventType!)
            .gte("occurredAt", args.startAt)
            .lt("occurredAt", args.endAt),
        )
      : args.targetUserId !== undefined
        ? events.withIndex("by_canonical_target_time", (q) =>
            q
              .eq("integrationId", state.integrationId)
              .eq("epochStartedAt", state.epochStartedAt)
              .eq("canonicalTargetUserId", targetUserId!)
              .eq("verified", true)
              .gte("occurredAt", args.startAt)
              .lt("occurredAt", args.endAt),
          )
        : args.eventType !== undefined
          ? events.withIndex("by_verified_type_time", (q) =>
              q
                .eq("integrationId", state.integrationId)
                .eq("epochStartedAt", state.epochStartedAt)
                .eq("verified", true)
                .eq("eventType", args.eventType!)
                .gte("occurredAt", args.startAt)
                .lt("occurredAt", args.endAt),
            )
          : verifiedEvents(ctx, state, args);
  return filtered.order("desc").paginate(args.paginationOpts);
}

type ProjectedEvent = Awaited<ReturnType<typeof membershipRecoveryProjection>>;

type Identities = Awaited<ReturnType<typeof membershipActivityIdentities>>;

async function activityIdentities(ctx: QueryCtx, projectedRows: ProjectedEvent[]) {
  let identities: Awaited<ReturnType<typeof membershipActivityIdentities>> = new Map();
  try {
    identities = await membershipActivityIdentities(
      ctx,
      projectedRows.flatMap((row) => [row.targetUserId, row.actorUserId].filter((id): id is string => !!id)),
    );
  } catch (error) {
    console.error("Membership activity identity enrichment failed", error);
  }
  return identities;
}

function evidenceFields(row: ProjectedEvent) {
  return {
    ...(row.roleId ? { roleId: row.roleId } : {}),
    ...(row.roleName ? { roleName: row.roleName } : {}),
    ...(row.roleNameSource ? { roleNameSource: row.roleNameSource } : {}),
    ...(row.roleNameObservedAt !== undefined ? { roleNameObservedAt: row.roleNameObservedAt } : {}),
    ...(row.evidenceRecoveredAt !== undefined ? { evidenceRecoveredAt: row.evidenceRecoveredAt } : {}),
  };
}

function activityItem(row: ProjectedEvent, identities: Identities) {
  return {
    auditId: row.auditId,
    eventType: row.eventType,
    occurredAt: row.occurredAt,
    ...(row.targetUserId ? { targetUserId: row.targetUserId } : {}),
    ...(row.targetDisplayName ? { targetDisplayName: row.targetDisplayName } : {}),
    ...(row.actorUserId ? { actorUserId: row.actorUserId } : {}),
    ...(row.actorDisplayName ? { actorDisplayName: row.actorDisplayName } : {}),
    ...(row.actorNameSource ? { actorNameSource: row.actorNameSource } : {}),
    ...evidenceFields(row),
    ...(row.targetUserId && identities.has(row.targetUserId.toLowerCase())
      ? { targetIdentity: identities.get(row.targetUserId.toLowerCase()) }
      : {}),
    ...(row.actorUserId && identities.has(row.actorUserId.toLowerCase())
      ? { actorIdentity: identities.get(row.actorUserId.toLowerCase()) }
      : {}),
  };
}

function activityError(error: unknown): never {
  if (
    (error instanceof Error && error.message.includes("InvalidCursor")) ||
    (error instanceof ConvexError && typeof error.data === "object" && error.data?.paginationError === "InvalidCursor")
  ) {
    throw new ConvexError({ code: "MEMBERSHIP_ACTIVITY_CURSOR_INVALID" });
  }
  if (
    error instanceof ConvexError &&
    typeof error.data === "object" &&
    error.data?.code === "MEMBERSHIP_ACTIVITY_INDEX_PENDING"
  )
    throw error;
  console.error("Membership activity page failed", error);
  throw new ConvexError({ code: "MEMBERSHIP_ACTIVITY_PAGE_FAILED" });
}

export const listActivity = query({
  args: activityArgs,
  returns: v.object({
    page: v.array(
      v.object({
        ...event.fields,
        ...recoveryProvenance,
        targetIdentity: v.optional(membershipIdentity),
        actorIdentity: v.optional(membershipIdentity),
      }),
    ),
    isDone: v.boolean(),
    continueCursor: v.string(),
    scopeUnavailable: v.optional(v.literal(true)),
  }),
  handler: async (ctx, args) => {
    validateActivity(args);
    const state = await readContext(ctx, args.communitySlug, true);
    if (!state) return { page: [], isDone: true, continueCursor: "", scopeUnavailable: true as const };
    try {
      const result = await membershipPage(ctx, args, state);
      const projectedRows = await Promise.all(result.page.map((row) => membershipRecoveryProjection(ctx, row)));
      const identities = await activityIdentities(ctx, projectedRows);
      return {
        isDone: result.isDone,
        continueCursor: result.continueCursor,
        page: projectedRows.map((row) => activityItem(row, identities)),
      };
    } catch (error) {
      return activityError(error);
    }
  },
});

async function missingTargetIdentities(ctx: QueryCtx | MutationCtx, args: ObjectType<typeof scope>) {
  const integration = await ctx.db.get(args.integrationId);
  if (
    !integration ||
    integration.vrchatGroupId !== args.groupId ||
    (integration.telemetryEpochStartedAt ?? integration.createdAt) !== args.epochStartedAt
  ) {
    throw new Error("Inactive membership projection scope.");
  }
  return ctx.db
    .query("communityMembershipEvents")
    .withIndex("by_canonical_target_time", (q) =>
      q
        .eq("integrationId", args.integrationId)
        .eq("epochStartedAt", args.epochStartedAt)
        .eq("canonicalTargetUserId", undefined),
    );
}

/** Bounded completion probe for the same operator-authorized projection scope. */
export const targetIdentityBackfillStatus = internalQuery({
  args: scope,
  returns: v.object({ complete: v.boolean() }),
  handler: async (ctx, args) => ({ complete: (await (await missingTargetIdentities(ctx, args)).first()) === null }),
});

/** Local derived projection only; each scheduled page rechecks the exact current scope. */
export const backfillTargetIdentities = internalMutation({
  args: scope,
  returns: v.object({ updated: v.number(), complete: v.boolean() }),
  handler: async (ctx, args) => {
    const rows = await (await missingTargetIdentities(ctx, args)).take(101);
    for (const row of rows.slice(0, 100)) {
      if (row.groupId !== args.groupId) throw new Error("Membership projection scope mismatch.");
      await ctx.db.patch(row._id, {
        canonicalTargetUserId: row.targetUserId && validUserId(row.targetUserId) ? row.targetUserId.toLowerCase() : "",
      });
    }
    const complete = rows.length <= 100;
    if (!complete) await ctx.scheduler.runAfter(0, internal.clubMembership.backfillTargetIdentities, args);
    return { updated: Math.min(rows.length, 100), complete };
  },
});

function verifiedEvents(ctx: QueryCtx, state: ActivityContext, args: { startAt: number; endAt: number }) {
  return ctx.db
    .query("communityMembershipEvents")
    .withIndex("by_verified_time", (q) =>
      q
        .eq("integrationId", state.integrationId)
        .eq("epochStartedAt", state.epochStartedAt)
        .eq("verified", true)
        .gte("occurredAt", args.startAt)
        .lt("occurredAt", args.endAt),
    );
}
