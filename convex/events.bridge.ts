import { requireEventMediaBridgeToken, settleTerminalSessionCommands } from "./_eventBroadcastInputs";
import type { Doc } from "./_generated/dataModel";
import { mutation, query, type MutationCtx } from "./_generated/server";
import {
  eventMediaWorkerBridgeArgs,
  eventMediaWorkerBridgeTaskStatusArgs,
  requireBridgeWorkerId,
} from "./events.inputs";
import { recordEventMediaAuditEvent } from "./events.program";
import {
  applyEventMediaWorkerTaskStatus,
  createWorkerBridgeCommandPayload,
  isWorkerCommandType,
  workerTaskPatch,
  workerSessionStatus,
} from "./events.status";

export const claimEventMediaWorkerCommand = mutation({
  args: eventMediaWorkerBridgeArgs,
  handler: async (ctx, args) => {
    requireEventMediaBridgeToken(args.bridgeToken);
    const workerId = requireBridgeWorkerId(args.workerId);
    const now = Date.now();
    const workerCommandTypes = ["start_program", "stop_program"] as const;
    const queuedCommands = (
      await Promise.all(
        workerCommandTypes.map((commandType) =>
          ctx.db
            .query("eventMediaCommands")
            .withIndex("by_status_commandType_availableAt_createdAt", (query) =>
              query.eq("status", "queued").eq("commandType", commandType).lte("availableAt", now),
            )
            .take(50),
        ),
      )
    )
      .flat()
      .sort((first, second) => first.createdAt - second.createdAt);

    for (const command of queuedCommands) {
      if (!isWorkerCommandType(command.commandType) || command.sessionId === undefined) {
        continue;
      }

      if ((await ctx.db.get(command._id))?.status !== "queued") continue;
      const session = await ctx.db.get(command.sessionId);
      if (command.commandType === "start_program" && session?.epoch !== undefined) continue;

      const payload = await createWorkerBridgeCommandPayload(ctx.db, command);

      if (payload === null) {
        await failOrphanedCommand(ctx, command, session, now);
        continue;
      }

      await ctx.db.patch(command._id, {
        status: "claimed",
        claimedByWorkerId: workerId,
        claimedAt: now,
        updatedAt: now,
      });

      return payload;
    }

    return null;
  },
});

export const listEventMediaWorkerBridgeSessions = query({
  args: eventMediaWorkerBridgeArgs,
  handler: async (ctx, args) => {
    requireEventMediaBridgeToken(args.bridgeToken);
    requireBridgeWorkerId(args.workerId);
    const managed = await ctx.db
      .query("eventMediaSessions")
      .withIndex("by_dispatchStopConfirmedAt_dispatchId", (q) =>
        q.eq("dispatchStopConfirmedAt", undefined).gt("dispatchId", undefined),
      )
      .take(101);
    const taskGroups = await Promise.all(
      ["starting", "running", "stopping"].map((status) =>
        ctx.db
          .query("eventMediaSessions")
          .withIndex("by_workerTaskStatus", (q) =>
            q.eq("workerTaskStatus", status as "starting" | "running" | "stopping"),
          )
          .take(101),
      ),
    );
    const legacy = await ctx.db
      .query("eventMediaSessions")
      .withIndex("by_workerTaskStatus", (q) => q.eq("workerTaskStatus", undefined))
      .filter((q) => q.or(q.neq(q.field("workerTaskId"), undefined), q.neq(q.field("dispatchId"), undefined)))
      .take(101);
    const cleanup = await ctx.db
      .query("eventMediaSessions")
      .withIndex("by_workerTaskCleanupPending", (q) => q.eq("workerTaskCleanupPending", true))
      .take(101);
    // Include ambiguous dispatches without an ARN: they retain capacity and must
    // remain visible for operator investigation, even after media termination.
    return [
      ...new Map(
        [
          ...managed,
          ...taskGroups.flat().filter((s) => s.dispatchId === undefined),
          ...cleanup,
          ...legacy.filter((s) => s.dispatchId === undefined),
        ].map((session) => [session._id, session]),
      ).values(),
    ]
      .filter(
        (session) =>
          session.workerTaskCleanupPending === true ||
          session.dispatchId !== undefined ||
          (session.workerProvider === "aws_ecs" && session.workerTaskId !== undefined),
      )
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map(workerSessionStatus);
  },
});

export const recordEventMediaWorkerBridgeTaskStatus = mutation({
  args: eventMediaWorkerBridgeTaskStatusArgs,
  handler: async (ctx, args) => {
    requireEventMediaBridgeToken(args.bridgeToken);
    const workerId = requireBridgeWorkerId(args.workerId);
    const session = await ctx.db.get(args.sessionId);

    if (session === null) {
      throw new Error("Event media worker session was not found.");
    }

    const program = await ctx.db.get(session.programId);

    if (program === null) {
      throw new Error("Event media program was not found.");
    }

    const now = Date.now();

    await applyEventMediaWorkerTaskStatus(ctx.db, {
      workerId,
      session,
      program,
      ...(args.commandId === undefined ? {} : { commandId: args.commandId }),
      ...(args.status === undefined ? {} : { status: args.status }),
      ...workerTaskPatch(args),
      now,
    });

    await recordEventMediaAuditEvent(ctx.db, {
      programId: program._id,
      eventId: session.eventId,
      sessionId: session._id,
      ...(session.outputId === undefined ? {} : { outputId: session.outputId }),
      ...(args.commandId === undefined ? {} : { commandId: args.commandId }),
      actorSurface: "worker",
      action: "worker_bridge_status_recorded",
      publicSummary: `Event media worker status is ${args.status ?? session.status}.`,
      ...(args.workerTaskStatus === undefined
        ? {}
        : { privateSummary: `Worker task status is ${args.workerTaskStatus}.` }),
      createdAt: now,
    });

    const updatedSession = await ctx.db.get(session._id);

    return updatedSession === null ? workerSessionStatus(session) : workerSessionStatus(updatedSession);
  },
});

async function failOrphanedCommand(
  ctx: MutationCtx,
  command: Doc<"eventMediaCommands">,
  session: Doc<"eventMediaSessions"> | null,
  now: number,
) {
  await ctx.db.patch(command._id, {
    status: "failed",
    errorSummary: "Worker command references missing media-control records.",
    completedAt: now,
    updatedAt: now,
  });
  if (command.commandType === "start_program" && session) {
    await settleTerminalSessionCommands(ctx.db, session._id, "error", now);
    await ctx.db.patch(session._id, {
      status: "error",
      leaseExpiresAt: now,
      ...((session.dispatchId || session.workerTaskId) && session.dispatchStopConfirmedAt === undefined
        ? { stopRequestedAt: session.stopRequestedAt ?? now }
        : {}),
      updatedAt: now,
    });
    const program = await ctx.db.get(session.programId);
    if (program?.activeSessionId === session._id)
      await ctx.db.patch(program._id, { activeSessionId: undefined, state: "error", updatedAt: now });
    // Dispatch ownership is retained until exact-task STOPPED reconciliation.
  }
}
