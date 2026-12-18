import { supersedePending } from "./_eventBroadcastControl";
import { settleTerminalSessionCommands } from "./_eventBroadcastInputs";
import { sanitizeEventMediaWorkerArtifactLinks } from "./_eventMediaControl";
import { eventPathForRecord } from "./_eventPaths";
import { mutation, type MutationCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { insertEventMediaCommand, settleEventMediaSessionCommands } from "./events.commands";
import {
  eventMediaWorkerArtifactLinkInput,
  eventMediaWorkerSessionArgs,
  eventMediaWorkerTaskStatusArgs,
  optionalTrimmedText,
} from "./events.inputs";
import { requireManagedProgram, getWritableEventMediaSession, recordEventMediaAuditEvent } from "./events.program";
import {
  applyEventMediaWorkerTaskStatus,
  workerSessionStatus,
  workerTaskPatch,
  releaseActiveOutput,
} from "./events.status";
import { v } from "convex/values";

async function requireWorkerSession(
  ctx: MutationCtx,
  args: { currentSlug: string; sessionId: Id<"eventMediaSessions"> },
) {
  const { subject, event, slug, program } = await requireManagedProgram(ctx, args.currentSlug);
  const session = await getWritableEventMediaSession(ctx.db, program, args.sessionId);
  const now = Date.now();
  const audit = {
    programId: program._id,
    eventId: event._id,
    sessionId: session._id,
    ...(session.outputId === undefined ? {} : { outputId: session.outputId }),
    actor: subject,
  };
  return { subject, event, slug, program, session, now, audit };
}

export const recordEventMediaWorkerTaskStatus = mutation({
  args: eventMediaWorkerTaskStatusArgs,
  handler: async (ctx, args) => {
    const { event, slug, program, session, now, audit } = await requireWorkerSession(ctx, args);
    const workerId = optionalTrimmedText(args.workerId, "Worker id", 128);

    const status = await applyEventMediaWorkerTaskStatus(ctx.db, {
      session,
      program,
      ...(workerId === undefined ? {} : { workerId }),
      ...workerTaskPatch(args),
      ...(args.status === undefined ? {} : { status: args.status }),
      now,
    });

    await recordEventMediaAuditEvent(ctx.db, {
      ...audit,
      action: "worker_status_recorded",
      publicSummary: `Event media worker status is ${status}.`,
      ...(args.workerTaskStatus === undefined
        ? {}
        : { privateSummary: `Worker task status is ${args.workerTaskStatus}.` }),
      createdAt: now,
    });

    const updatedSession = await ctx.db.get(session._id);

    return {
      eventId: event._id,
      eventPath: await eventPathForRecord(ctx.db, event, slug),
      programId: program._id,
      session: updatedSession === null ? workerSessionStatus(session) : workerSessionStatus(updatedSession),
    };
  },
});

export const stopEventMediaWorker = mutation({
  args: eventMediaWorkerSessionArgs,
  handler: async (ctx, args) => {
    const { subject, event, slug, program, session, now, audit } = await requireWorkerSession(ctx, args);

    if (["ended", "error"].includes(session.status)) {
      throw new Error("Event media worker session has already ended.");
    }

    const queuedStart =
      session.status === "scheduled" &&
      session.connectionTest === undefined &&
      session.dispatchId === undefined &&
      session.epoch === undefined &&
      session.workerTaskId === undefined &&
      session.workerTaskDefinitionArn === undefined &&
      session.launchAttemptedAt === undefined
        ? await ctx.db
            .query("eventMediaCommands")
            .withIndex("by_sessionId_status_createdAt", (q) => q.eq("sessionId", session._id).eq("status", "queued"))
            .filter((q) => q.eq(q.field("commandType"), "start_program"))
            .first()
        : null;
    if (queuedStart) {
      await settleTerminalSessionCommands(ctx.db, session._id, "ended", now);
      await ctx.db.patch(session._id, { status: "ended", workerTaskStatus: "stopped", stoppedAt: now, updatedAt: now });
      await ctx.db.patch(program._id, { state: "ready", activeSessionId: undefined, updatedAt: now });
      await recordEventMediaAuditEvent(ctx.db, {
        programId: program._id,
        eventId: event._id,
        sessionId: session._id,
        actor: subject,
        action: "worker_schedule_cancelled",
        publicSummary: "Scheduled broadcast cancelled.",
        createdAt: now,
      });
      return {
        eventId: event._id,
        eventPath: await eventPathForRecord(ctx.db, event, slug),
        programId: program._id,
        sessionId: session._id,
        status: "ended" as const,
      };
    }

    await supersedePending(ctx.db, session);
    await ctx.db.patch(session._id, {
      status: "stopping",
      workerTaskStatus: session.workerTaskStatus === "failed" ? "failed" : "stopping",
      stopRequestedAt: now,
      updatedAt: now,
    });
    await ctx.db.patch(program._id, { state: "stopping", activeSessionId: session._id, updatedAt: now });
    const stopCommandId = await insertEventMediaCommand(ctx.db, {
      program,
      commandType: "stop_program",
      sessionId: session._id,
      outputId: session.outputId,
      actor: subject,
      idempotencyKey: `stop:${session._id}:${now}`,
      note: "Stop the event media worker.",
      now,
    });

    await recordEventMediaAuditEvent(ctx.db, {
      ...audit,
      commandId: stopCommandId,
      action: "worker_stop_requested",
      publicSummary: "Event media worker stop requested.",
      createdAt: now,
    });

    return {
      eventId: event._id,
      eventPath: await eventPathForRecord(ctx.db, event, slug),
      programId: program._id,
      sessionId: session._id,
      status: "stopping" as const,
      stopCommandId,
    };
  },
});

export const markEventMediaWorkerEnded = mutation({
  args: {
    ...eventMediaWorkerSessionArgs,
    status: v.optional(v.union(v.literal("ended"), v.literal("error"))),
    workerTaskStatusReason: v.optional(v.string()),
    artifactLinks: v.optional(v.array(eventMediaWorkerArtifactLinkInput)),
  },
  handler: async (ctx, args) => {
    const { event, slug, program, session, now, audit } = await requireWorkerSession(ctx, args);
    const status = args.status ?? "ended";
    const workerTaskStatusReason = optionalTrimmedText(args.workerTaskStatusReason, "Worker task status reason", 500);
    const artifactLinks =
      args.artifactLinks === undefined ? undefined : sanitizeEventMediaWorkerArtifactLinks(args.artifactLinks);

    await ctx.db.patch(session._id, {
      status,
      workerTaskStatus: status === "error" ? "failed" : "stopped",
      ...(workerTaskStatusReason === undefined ? {} : { workerTaskStatusReason }),
      ...(artifactLinks === undefined ? {} : { artifactLinks }),
      stoppedAt: now,
      updatedAt: now,
    });
    await ctx.db.patch(program._id, {
      state: status,
      activeSessionId: undefined,
      updatedAt: now,
    });

    if (session.outputId !== undefined) {
      await releaseActiveOutput(ctx.db, session.outputId, now);
    }

    await settleEventMediaSessionCommands(ctx.db, {
      sessionId: session._id,
      commandTypes: ["start_program", "stop_program"],
      status: status === "error" ? "failed" : "succeeded",
      ...(status === "error" ? { errorSummary: workerTaskStatusReason ?? "Worker ended with an error." } : {}),
      now,
    });

    await recordEventMediaAuditEvent(ctx.db, {
      ...audit,
      action: status === "error" ? "worker_failed" : "worker_ended",
      publicSummary: status === "error" ? "Event media worker ended with an error." : "Event media worker ended.",
      ...(workerTaskStatusReason === undefined ? {} : { privateSummary: workerTaskStatusReason }),
      createdAt: now,
    });

    return {
      eventId: event._id,
      eventPath: await eventPathForRecord(ctx.db, event, slug),
      programId: program._id,
      sessionId: session._id,
      status,
    };
  },
});
