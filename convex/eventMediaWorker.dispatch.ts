import { requireEventMediaBridgeToken, settleTerminalSessionCommands } from "./_eventBroadcastInputs";
import { computeRuntimeValidator, trustedComputeRuntime } from "./_eventBroadcastResources";
import { eventOutputIsAuthorized } from "./_eventOutputSetup";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, type MutationCtx } from "./_generated/server";
import { finishConnectionTest } from "./eventBroadcastConnectionTests";
import { updateObservedOutput } from "./eventMediaWorker.session";
import { type ObjectType, v } from "convex/values";

type Session = Doc<"eventMediaSessions">;
async function availableDispatch(ctx: MutationCtx, session: Session | null, eventId: Id<"events">) {
  const program = session ? await ctx.db.get(session.programId) : null;
  if (
    !session ||
    session.eventId !== eventId ||
    program?.activeSessionId !== session._id ||
    session.stopRequestedAt !== undefined ||
    ["ended", "error"].includes(session.status)
  )
    return null;
  return session;
}

async function readyForDispatch(ctx: MutationCtx, session: Session) {
  const event = await ctx.db.get(session.eventId);
  const selectedOutput = session.outputId ? await ctx.db.get(session.outputId) : null;
  if (
    !event ||
    (session.outputId !== undefined && (!selectedOutput || !eventOutputIsAuthorized(event, selectedOutput)))
  )
    return false;
  if (
    (session.connectionTest && selectedOutput?.managedConnection?.revision !== session.connectionTest.revision) ||
    session.dispatchStopConfirmedAt !== undefined ||
    (session.runtimeDeadlineAt ?? Infinity) <= Date.now()
  )
    return false;
  return true;
}

async function hasCapacity(ctx: MutationCtx) {
  const cap = Number(process.env.VRDEX_EVENT_BROADCAST_MAX_CONCURRENT ?? 1);
  if (!Number.isSafeInteger(cap) || cap < 1 || cap > 100) throw new Error("Invalid broadcast concurrency limit.");
  const managed = await ctx.db
    .query("eventMediaSessions")
    .withIndex("by_dispatchStopConfirmedAt_dispatchId", (q) =>
      q.eq("dispatchStopConfirmedAt", undefined).gt("dispatchId", undefined),
    )
    .take(101);
  if (managed.length > 100) return false;
  const legacy = await ctx.db
    .query("eventMediaSessions")
    .withIndex("by_workerTaskStatus", (q) => q.eq("workerTaskStatus", undefined))
    .filter((q) => q.or(q.neq(q.field("workerTaskId"), undefined), q.neq(q.field("dispatchId"), undefined)))
    .take(101);
  if (legacy.length > 100) return false;
  let count = managed.length + legacy.filter((s) => s.dispatchId === undefined).length;
  for (const status of ["starting", "running", "stopping"] as const) {
    const sessions = await ctx.db
      .query("eventMediaSessions")
      .withIndex("by_workerTaskStatus", (q) => q.eq("workerTaskStatus", status))
      .take(101);
    if (sessions.length > 100) return false;
    count += sessions.filter(
      (s) => s.dispatchId === undefined && (s.workerTaskId !== undefined || s.epoch !== undefined),
    ).length;
  }
  return count < cap;
}
/** Reserve capacity transactionally before any ECS call. Ambiguous dispatches retain
 * capacity until an operator confirms the task stopped; never expire into duplicates. */
export const admitDispatch = mutation({
  args: {
    bridgeToken: v.string(),
    eventId: v.id("events"),
    sessionId: v.id("eventMediaSessions"),
    dispatchId: v.string(),
    launchProtocol: v.optional(v.literal("fenced-v1")),
  },
  handler: async (ctx, args) => {
    requireEventMediaBridgeToken(args.bridgeToken);
    const session = await availableDispatch(ctx, await ctx.db.get(args.sessionId), args.eventId);
    if (!session || !(await readyForDispatch(ctx, session))) return { granted: false };
    if (session.dispatchId) return { granted: session.dispatchId === args.dispatchId };
    if (!args.dispatchId || args.dispatchId.length > 128) throw new Error("Invalid dispatch identity.");
    if (!(await hasCapacity(ctx))) return { granted: false };
    await ctx.db.patch(session._id, {
      dispatchId: args.dispatchId,
      launchProtocol: args.launchProtocol,
      workerTaskStatus: "starting",
      updatedAt: Date.now(),
    });
    return { granted: true };
  },
});

const prelaunchArgs = {
  bridgeToken: v.string(),
  eventId: v.id("events"),
  sessionId: v.id("eventMediaSessions"),
  dispatchId: v.string(),
  commandId: v.id("eventMediaCommands"),
  workerId: v.string(),
};

async function reservedSession(
  ctx: MutationCtx,
  args: { sessionId: Id<"eventMediaSessions">; eventId: Id<"events">; dispatchId: string },
) {
  const session = await ctx.db.get(args.sessionId);
  if (
    !session ||
    session.eventId !== args.eventId ||
    session.dispatchId !== args.dispatchId ||
    session.launchProtocol !== "fenced-v1" ||
    session.launchAttemptedAt !== undefined ||
    session.epoch !== undefined ||
    session.workerTaskId !== undefined ||
    session.dispatchStopConfirmedAt !== undefined ||
    !["scheduled", "starting", "stopping"].includes(session.status)
  )
    return null;
  return session;
}
async function unlaunchedReservation(
  ctx: MutationCtx,
  args: {
    eventId: Id<"events">;
    sessionId: Id<"eventMediaSessions">;
    dispatchId: string;
    commandId: Id<"eventMediaCommands">;
    workerId: string;
  },
) {
  const session = await reservedSession(ctx, args);
  if (!session) return null;
  const [program, command] = await Promise.all([ctx.db.get(session.programId), ctx.db.get(args.commandId)]);
  if (
    program?.eventId !== args.eventId ||
    program.activeSessionId !== session._id ||
    command?.eventId !== args.eventId ||
    command.programId !== session.programId ||
    command.sessionId !== session._id ||
    command.commandType !== "start_program" ||
    command.status !== "claimed" ||
    command.claimedByWorkerId !== args.workerId
  )
    return null;
  return { session, program };
}

/** One durable winner before RunTask. Ambiguous marker responses retain capacity. */
export const markLaunchAttempt = mutation({
  args: { ...prelaunchArgs, taskDefinitionArn: v.string() },
  handler: async (ctx, args) => {
    requireEventMediaBridgeToken(args.bridgeToken);
    const found = await unlaunchedReservation(ctx, args);
    if (
      !found ||
      found.session.stopRequestedAt !== undefined ||
      !args.taskDefinitionArn ||
      args.taskDefinitionArn.length > 512
    ) {
      const session = await ctx.db.get(args.sessionId);
      return {
        accepted: false,
        cleanupUnused: !!session && session.workerTaskDefinitionArn !== args.taskDefinitionArn,
      };
    }
    await ctx.db.patch(found.session._id, {
      launchAttemptedAt: Date.now(),
      workerTaskDefinitionArn: args.taskDefinitionArn,
      updatedAt: Date.now(),
    });
    return { accepted: true };
  },
});

/** Atomic proof of no launch. Never used for a RunTask attempt or legacy reservation. */
export const releaseUnlaunchedDispatch = mutation({
  args: { ...prelaunchArgs, taskDefinitionArn: v.optional(v.string()) },
  handler: async (ctx, args) => {
    requireEventMediaBridgeToken(args.bridgeToken);
    const found = await unlaunchedReservation(ctx, args);
    if (
      !found ||
      (args.taskDefinitionArn !== undefined && (!args.taskDefinitionArn || args.taskDefinitionArn.length > 512))
    )
      return { accepted: false };
    const now = Date.now();
    await settleTerminalSessionCommands(ctx.db, found.session._id, "error", now);
    await ctx.db.patch(found.session._id, {
      dispatchId: undefined,
      launchProtocol: undefined,
      status: "error",
      workerTaskStatus: "failed",
      leaseExpiresAt: now,
      ...(args.taskDefinitionArn
        ? { workerTaskDefinitionArn: args.taskDefinitionArn, workerTaskCleanupPending: true }
        : {}),
      updatedAt: now,
    });
    await ctx.db.patch(found.program._id, { activeSessionId: undefined, state: "error", updatedAt: now });
    await ctx.db.insert("eventMediaAuditEvents", {
      eventId: args.eventId,
      programId: found.program._id,
      sessionId: args.sessionId,
      commandId: args.commandId,
      actorSurface: "worker",
      action: "worker_dispatch_unlaunched_released",
      createdAt: now,
    });
    if (!args.taskDefinitionArn) await finishConnectionTest(ctx, found.session);
    return { accepted: true };
  },
});

/** A losing registration can only record bounded private cleanup evidence. */
export const recordUnusedDefinitionCleanup = mutation({
  args: { bridgeToken: v.string(), sessionId: v.id("eventMediaSessions"), taskDefinitionArn: v.string() },
  handler: async (ctx, args) => {
    requireEventMediaBridgeToken(args.bridgeToken);
    const session = await ctx.db.get(args.sessionId);
    if (
      !session ||
      args.taskDefinitionArn.length > 512 ||
      !/^arn:(aws|aws-us-gov|aws-cn):ecs:[a-z0-9-]+:\d{12}:task-definition\/[A-Za-z0-9_-]+:\d+$/.test(
        args.taskDefinitionArn,
      ) ||
      session.workerTaskDefinitionArn === args.taskDefinitionArn
    )
      return { accepted: false };
    await ctx.db.insert("eventMediaAuditEvents", {
      eventId: session.eventId,
      programId: session.programId,
      sessionId: session._id,
      actorSurface: "worker",
      action: "worker_unused_definition_manual_cleanup",
      privateSummary: args.taskDefinitionArn,
      createdAt: Date.now(),
    });
    return { accepted: true };
  },
});

async function finishTaskCleanup(ctx: MutationCtx, session: Session) {
  await ctx.db.patch(session._id, { workerTaskCleanupPending: false, updatedAt: Date.now() });
  await finishConnectionTest(ctx, session);
  return { accepted: true };
}
export const completeUnlaunchedCleanup = mutation({
  args: { bridgeToken: v.string(), sessionId: v.id("eventMediaSessions"), taskDefinitionArn: v.string() },
  handler: async (ctx, args) => {
    requireEventMediaBridgeToken(args.bridgeToken);
    const session = await ctx.db.get(args.sessionId);
    if (
      !session ||
      session.dispatchId ||
      session.epoch !== undefined ||
      session.workerTaskId ||
      session.launchAttemptedAt !== undefined ||
      session.workerTaskDefinitionArn !== args.taskDefinitionArn ||
      !["ended", "error"].includes(session.status)
    )
      return { accepted: false };
    return finishTaskCleanup(ctx, session);
  },
});

export const recordDispatchedTask = mutation({
  args: {
    bridgeToken: v.string(),
    sessionId: v.id("eventMediaSessions"),
    dispatchId: v.string(),
    taskArn: v.string(),
    taskDefinitionArn: v.string(),
    computeRuntime: v.optional(computeRuntimeValidator),
  },
  handler: async (ctx, args) => {
    requireEventMediaBridgeToken(args.bridgeToken);
    const session = await ctx.db.get(args.sessionId);
    if (
      !session ||
      session.dispatchId !== args.dispatchId ||
      (session.launchProtocol === "fenced-v1" &&
        (session.launchAttemptedAt === undefined || session.workerTaskDefinitionArn !== args.taskDefinitionArn))
    )
      return { accepted: false };
    if (session.workerTaskId && session.workerTaskId !== args.taskArn) return { accepted: false };
    if (session.dispatchStopConfirmedAt !== undefined) return { accepted: true };
    await ctx.db.patch(session._id, {
      computeRuntime:
        trustedComputeRuntime(args.computeRuntime, args.taskArn, args.taskDefinitionArn) ?? session.computeRuntime,
      workerProvider: "aws_ecs",
      workerRuntime: "ecs-fargate",
      workerTaskId: args.taskArn,
      workerTaskDefinitionArn: args.taskDefinitionArn,
      workerTaskStatus: "starting",
      updatedAt: Date.now(),
    });
    return { accepted: true };
  },
});

async function recordWorkerStatus(ctx: MutationCtx, session: Session, stopped: boolean) {
  await ctx.db.patch(session._id, {
    ...(stopped
      ? { workerTaskCleanupPending: true, ...(session.dispatchId ? { dispatchStopConfirmedAt: Date.now() } : {}) }
      : {}),
    workerTaskStatus: stopped ? "stopped" : session.stopRequestedAt === undefined ? "running" : "stopping",
    ...(stopped && !["ended", "error"].includes(session.status)
      ? { status: "error" as const, leaseExpiresAt: Date.now() }
      : {}),
    updatedAt: Date.now(),
  });
}
function ownsPublishedOutput(session: Session, program: Doc<"eventMediaPrograms"> | null) {
  return (
    program?.activeSessionId === session._id ||
    (program?.activeSessionId === undefined && ["ended", "error"].includes(session.status))
  );
}
async function releasePublication(ctx: MutationCtx, session: Session) {
  const program = await ctx.db.get(session.programId);
  // Terminal media reports may already have cleared this pointer. A
  // different active session owns its destination even if this old
  // process has only now reached STOPPED.
  const ownsPublication = ownsPublishedOutput(session, program);
  if (program?.eventId === session.eventId && ownsPublication && session.outputId) {
    const [event, output] = await Promise.all([ctx.db.get(session.eventId), ctx.db.get(session.outputId)]);
    if (event && output?.programId === program._id && output.eventId === session.eventId)
      await updateObservedOutput(ctx, event, output, session.status === "ended" ? "ended" : "error", Date.now());
  }
  if (program?.activeSessionId === session._id)
    await ctx.db.patch(program._id, {
      activeSessionId: undefined,
      state: session.status === "ended" ? "ended" : "error",
      updatedAt: Date.now(),
    });
}
const taskArgs = { bridgeToken: v.string(), sessionId: v.id("eventMediaSessions"), taskArn: v.string() };
async function workerTaskSession(ctx: MutationCtx, args: ObjectType<typeof taskArgs>) {
  requireEventMediaBridgeToken(args.bridgeToken);
  const session = await ctx.db.get(args.sessionId);
  return session?.workerTaskId === args.taskArn ? session : null;
}
export const recordProcessStatus = mutation({
  args: { ...taskArgs, stopped: v.boolean() },
  handler: async (ctx, args) => {
    const session = await workerTaskSession(ctx, args);
    if (!session) return { accepted: false };
    if (args.stopped)
      await settleTerminalSessionCommands(
        ctx.db,
        session._id,
        session.status === "ended" ? "ended" : "error",
        Date.now(),
      );
    if (
      session.dispatchStopConfirmedAt !== undefined ||
      (!session.dispatchId && session.workerTaskStatus === "stopped" && session.workerTaskCleanupPending !== undefined)
    )
      return { accepted: args.stopped };
    await recordWorkerStatus(ctx, session, args.stopped);
    if (args.stopped) await releasePublication(ctx, session);
    return { accepted: true };
  },
});

/** Cleanup acknowledgement is separate from capacity release at confirmed STOPPED. */
export const completeTaskCleanup = mutation({
  args: taskArgs,
  handler: async (ctx, args) => {
    const session = await workerTaskSession(ctx, args);
    if (
      !session ||
      (session.dispatchId ? session.dispatchStopConfirmedAt === undefined : session.workerTaskStatus !== "stopped")
    )
      return { accepted: false };
    return finishTaskCleanup(ctx, session);
  },
});

/** ECS Stop request is process intent, never an observation or capacity release. */
export const recordTaskStopRequested = mutation({
  args: taskArgs,
  handler: async (ctx, args) => {
    const session = await workerTaskSession(ctx, args);
    if (!session || session.stopRequestedAt === undefined) return { accepted: false };
    if (session.dispatchStopConfirmedAt === undefined && session.workerTaskStatus !== "stopped")
      await ctx.db.patch(session._id, { workerTaskStatus: "stopping", updatedAt: Date.now() });
    return { accepted: true };
  },
});
