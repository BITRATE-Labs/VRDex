import { resolveClubActor } from "./_clubAccess";
import { clubSubject } from "./_clubModel";
import { syncClubEventOperationPage } from "./_clubOperationEvents";
import { clubOperationRequirement } from "./_clubOperationPolicy";
import {
  CALENDAR_OPERATION_KINDS,
  LATE_GRACE_MS,
  operationResult,
  operationSchedule,
  operationState,
  policyOperation,
  staffOperationPayload,
  type OperationPayload,
  type StaffOperationPayload,
  validatePayload,
} from "./_clubOperations";
import { assertAutomaticOperationAllowed } from "./_communityTelemetry";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, query, type MutationCtx } from "./_generated/server";
import { readCollectionSubject } from "./_groupObservationPolicy";
import { calendarConnectorSubject, vrchatCalendarReadiness } from "./_vrchatCalendarConnector";
import { currentSchedule, claimOwnedBy, calendarResultValid, patchOperation, worker } from "./clubOperations.policy";
import { paginationOptsValidator } from "convex/server";
import { v } from "convex/values";

export { canManageClubOperation } from "./clubOperations.policy";
export {
  enqueue,
  enqueueClubOperations,
  edit,
  cancel,
  cancelClubOperation,
  cancelLoadedClubOperation,
} from "./clubOperations.requests";
export { claim, authorizeSubmission, deferClaim, rejectClaim } from "./clubOperations.worker";

// A unique nonce prevents Convex from replaying a cached clock result when a
// composer checks a schedule immediately before submission.
export const getScheduleClock = query({
  args: { freshnessNonce: v.string() },
  returns: v.number(),
  handler: async () => Date.now(),
});

export type ConnectorOperationRefusal = "integration_unavailable" | "feature_disabled" | "staff_permission";

// A connector's operation runs as its authority user, now, with no event: event fanout must never cancel it.
export async function enqueueConnectorOperation(
  ctx: MutationCtx,
  args: {
    connector: Doc<"eventConnectors">;
    payload: OperationPayload;
    syncJobId: Id<"eventSyncJobs">;
  },
): Promise<{ operationId: Id<"clubOperations"> } | { refused: ConnectorOperationRefusal }> {
  const { connector, payload, syncJobId } = args;
  const subject = await calendarConnectorSubject(ctx.db, connector.communityProfileId, connector.authorityUserId);
  if (!subject) return { refused: "staff_permission" };
  const readiness = await vrchatCalendarReadiness(ctx.db, connector.communityProfileId);
  if (!readiness.ready)
    return { refused: readiness.code === "feature_disabled" ? "feature_disabled" : "integration_unavailable" };
  const { integration } = readiness;
  // The community swapped groups: this connector's links and target name the old one.
  if (integration.vrchatGroupId !== connector.target.groupId) return { refused: "integration_unavailable" };
  validatePayload(payload, integration.vrchatGroupId);
  const now = Date.now();
  const requestId = `sync_${syncJobId}_${now}`;
  const operationId = await ctx.db.insert("clubOperations", {
    communityProfileId: connector.communityProfileId,
    integrationId: integration._id,
    epochStartedAt: integration.telemetryEpochStartedAt ?? integration.createdAt,
    requestId,
    batchId: requestId,
    payload,
    schedule: { kind: "immediate" },
    dueAt: now,
    readyAt: now,
    actor: subject,
    createdBy: subject,
    revision: 1,
    state: "pending",
    connectorSync: { connectorId: connector._id, jobId: syncJobId },
    createdAt: now,
    updatedAt: now,
  });
  readCollectionSubject(integration);
  await ctx.db.patch(integration._id, { nextPollAt: Math.min(integration.nextPollAt ?? now, now) });
  return { operationId };
}

export async function rejectConnectionOperations(
  ctx: MutationCtx,
  args: {
    integrationId: Id<"communityVrchatIntegrations">;
    epochStartedAt: number;
    state: "pending" | "claimed";
    cursor?: string | null;
  },
) {
  const query = ctx.db
    .query("clubOperations")
    .withIndex("by_integration_state_dueAt", (q) => q.eq("integrationId", args.integrationId).eq("state", args.state));
  const initial = args.cursor === undefined ? await query.take(51) : null;
  const page = initial
    ? { page: initial.slice(0, 50), isDone: initial.length <= 50, continueCursor: null }
    : await query.paginate({ numItems: 50, cursor: args.cursor ?? null });
  const now = Date.now();
  for (const job of page.page) {
    if (job.epochStartedAt > args.epochStartedAt || job.submittedAt !== undefined) continue;
    await patchOperation(ctx, job._id, {
      state: "rejected",
      claim: undefined,
      code: "connection_changed",
      completedAt: now,
      updatedAt: now,
    });
  }
  if (!page.isDone)
    await ctx.scheduler.runAfter(0, internal.clubOperations.rejectConnectionOperationsPage, {
      ...args,
      cursor: page.continueCursor,
    });
}

export const rejectConnectionOperationsPage = internalMutation({
  args: {
    integrationId: v.id("communityVrchatIntegrations"),
    epochStartedAt: v.number(),
    state: v.union(v.literal("pending"), v.literal("claimed")),
    cursor: v.optional(v.union(v.null(), v.string())),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    await rejectConnectionOperations(ctx, args);
    return null;
  },
});

export const list = query({
  args: {
    communityProfileId: v.id("profiles"),
    view: v.optional(v.union(v.literal("all"), v.literal("pending"), v.literal("history"))),
    paginationOpts: paginationOptsValidator,
  },
  returns: v.object({
    page: v.array(
      v.object({
        id: v.id("clubOperations"),
        revision: v.number(),
        payload: staffOperationPayload,
        schedule: operationSchedule,
        state: operationState,
        dueAt: v.number(),
        actor: clubSubject,
        batchId: v.string(),
        code: v.union(v.null(), v.string()),
      }),
    ),
    isDone: v.boolean(),
    continueCursor: v.string(),
  }),
  handler: async (ctx, args) => {
    const actor = await resolveClubActor(ctx, args.communityProfileId);
    if (actor.kind === "none") throw new Error("Club access required.");
    if (args.paginationOpts.numItems < 1 || args.paginationOpts.numItems > 100) throw new Error("Invalid page size.");
    const visibleKinds = (
      [
        ["approve_request", "approve_join_requests"],
        ["reject_request", "approve_join_requests"],
        ["invite_member", "invite_group_members"],
        ["cancel_member_invite", "invite_group_members"],
        ["remove_member", "remove_group_members"],
        ["ban_member", "manage_bans"],
        ["unban_member", "manage_bans"],
        ["assign_role", "assign_vrchat_roles"],
        ["remove_role", "assign_vrchat_roles"],
        ["publish_post", "publish_posts"],
        ["edit_post", "publish_posts"],
        ["delete_post", "publish_posts"],
        ["create_instance", "manage_instances"],
        ["close_instance", "manage_instances"],
        ["invite_to_instance", "manage_instances"],
        ["invite_to_created_instance", "manage_instances"],
      ] as const
    )
      .filter(([, permission]) => actor.permissions.includes(permission))
      .map(([kind]) => kind);
    if (actor.kind !== "owner" && visibleKinds.length === 0) return { page: [], isDone: true, continueCursor: "" };
    const operationQuery = ctx.db
      .query("clubOperations")
      .withIndex("by_community_createdAt", (q) => q.eq("communityProfileId", args.communityProfileId))
      .order("desc");
    const allowed =
      actor.kind === "owner"
        ? operationQuery.filter((q) =>
            q.and(...CALENDAR_OPERATION_KINDS.map((kind) => q.neq(q.field("payload.kind"), kind))),
          )
        : operationQuery.filter((q) => q.or(...visibleKinds.map((kind) => q.eq(q.field("payload.kind"), kind))));
    const view = args.view ?? "all";
    const scoped =
      view === "all"
        ? allowed
        : allowed.filter((q) => {
            const pending = q.or(
              q.eq(q.field("state"), "pending"),
              q.eq(q.field("state"), "claimed"),
              q.eq(q.field("state"), "submitted"),
            );
            return view === "pending" ? pending : q.not(pending);
          });
    const page = await scoped.paginate(args.paginationOpts);
    return {
      isDone: page.isDone,
      continueCursor: page.continueCursor,
      page: page.page
        .filter(
          (j): j is typeof j & { payload: StaffOperationPayload } =>
            !(CALENDAR_OPERATION_KINDS as readonly string[]).includes(j.payload.kind) &&
            (actor.kind === "owner" ||
              actor.permissions.includes(clubOperationRequirement(policyOperation(j.payload, "unknown")).permission)),
        )
        .map((j) => ({
          id: j._id,
          revision: j.revision,
          payload: j.payload,
          schedule: j.schedule,
          state: j.state,
          dueAt: j.dueAt,
          actor: j.actor,
          batchId: j.batchId,
          code: j.code ?? null,
        })),
    };
  },
});

export const syncEventSchedule = internalMutation({
  args: {
    eventId: v.id("events"),
    forceCancel: v.boolean(),
    cursor: v.union(v.null(), v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    await syncClubEventOperationPage(ctx, args);
    return null;
  },
});

// Recovery must not depend on a disconnected or revoked worker claiming again.
export const expireSubmission = internalMutation({
  args: {
    operationId: v.id("clubOperations"),
    nonce: v.string(),
    expiresAt: v.number(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const job = await ctx.db.get(args.operationId);
    const now = Date.now();
    if (
      job?.state !== "submitted" ||
      job.claim?.nonce !== args.nonce ||
      job.claim.expiresAt !== args.expiresAt ||
      args.expiresAt > now
    )
      return null;
    await patchOperation(ctx, job._id, {
      state: "indeterminate",
      code: "submission_outcome_unknown",
      completedAt: now,
      updatedAt: now,
    });
    return null;
  },
});

export const complete = internalMutation({
  args: {
    ...worker,
    operationId: v.id("clubOperations"),
    nonce: v.string(),
    status: v.union(v.literal("succeeded"), v.literal("rejected"), v.literal("indeterminate")),
    code: v.optional(v.string()),
    result: v.optional(operationResult),
  },
  returns: v.object({ recorded: v.boolean() }),
  handler: async (ctx, args) => {
    // A submitted claim records a past attempt. Its epoch, generation and lease
    // are historical evidence, but the reporting worker key must still be current.
    // Recheck it in this transaction to close rotations after HTTP authentication.
    const account = await ctx.db.get(args.collectorAccountId);
    const integration = await ctx.db.get(args.integrationId);
    if (integration)
      assertAutomaticOperationAllowed({
        collectionMode: readCollectionSubject(integration).kind,
        operation: "club_operation_complete",
      });
    const job = await ctx.db.get(args.operationId);
    if (
      !account ||
      account.workerKeyHash !== args.workerKeyHash ||
      !job ||
      job.integrationId !== args.integrationId ||
      job.epochStartedAt !== args.epochStartedAt ||
      job.state !== "submitted" ||
      !claimOwnedBy(job, args)
    )
      return { recorded: false };
    if (args.code && args.code.length > 100) throw new Error("Invalid outcome code.");
    if (
      args.result &&
      (Object.values(args.result).some((x) => typeof x === "string" && x.length > 600) ||
        !calendarResultValid(job.payload.kind, args.result))
    )
      throw new Error("Invalid operation result.");
    await patchOperation(ctx, job._id, {
      state: args.status,
      code: args.code,
      result: args.result,
      completedAt: Date.now(),
      updatedAt: Date.now(),
    });
    return { recorded: true };
  },
});

// Independent of collector authorization and leases. Paginate in immutable
// creation order so future work cannot starve older overdue rows.
export const expireUnsent = internalMutation({
  args: {
    state: v.union(v.literal("pending"), v.literal("claimed")),
    cursor: v.optional(v.string()),
    scanStartedAt: v.optional(v.number()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const now = Date.now();
    const scanStartedAt = args.scanStartedAt ?? now;
    const page = await ctx.db
      .query("clubOperations")
      .withIndex("by_state_createdAt", (q) => q.eq("state", args.state).lte("createdAt", scanStartedAt))
      .paginate({ numItems: 100, cursor: args.cursor ?? null });
    for (const job of page.page) {
      // A submitted marker must never be treated as an unsent attempt, even if
      // a legacy row has an inconsistent state. Its uncertainty is separate.
      if (job.submittedAt !== undefined) continue;
      await expireOrReschedule(ctx, job, now);
    }
    if (!page.isDone)
      await ctx.scheduler.runAfter(0, internal.clubOperations.expireUnsent, {
        state: args.state,
        cursor: page.continueCursor,
        scanStartedAt,
      });
    return null;
  },
});

async function expireOrReschedule(ctx: MutationCtx, job: Doc<"clubOperations">, now: number) {
  const schedule = await currentSchedule(ctx, job);
  if (schedule.cancelled) {
    await patchOperation(ctx, job._id, {
      state: "cancelled",
      claim: undefined,
      code: schedule.code,
      completedAt: now,
      updatedAt: now,
    });
    return;
  }
  const { dueAt } = schedule;
  if (now - dueAt > LATE_GRACE_MS) {
    await patchOperation(ctx, job._id, {
      state: "missed",
      claim: undefined,
      dueAt,
      code: "late_window_elapsed",
      completedAt: now,
      updatedAt: now,
    });
  } else if (dueAt !== job.dueAt) {
    // Match the event fanout hook: a changed time invalidates old claims.
    await patchOperation(ctx, job._id, {
      state: "pending",
      claim: undefined,
      dueAt,
      readyAt: Math.max(dueAt, job.retryAt ?? 0),
      updatedAt: now,
    });
  }
}
