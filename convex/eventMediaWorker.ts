import { beginControlPreparation, isControl, isCut, promoteControlOperation } from "./_eventBroadcastControl";
import {
  EVENT_BROADCAST_COMMAND_BATCH,
  allocateSessionCommandSequence,
  workerSessionArgs,
} from "./_eventBroadcastInputs";
import { controlResultValidator, controlTargetValidator } from "./_eventMediaControl";
import { mutation } from "./_generated/server";
import { authenticate, pendingCommands, owns, records, reject } from "./eventMediaWorker.session";
import { v } from "convex/values";

export { acquireSession, renewSession } from "./eventMediaWorker.leases";
export { acknowledgeCommand } from "./eventMediaWorker.acknowledgement";
export { refreshConfiguration } from "./eventMediaWorker.configuration";
export { completeSource, observeProgram, observeOutputs } from "./eventMediaWorker.observation";
export {
  admitDispatch,
  markLaunchAttempt,
  releaseUnlaunchedDispatch,
  recordUnusedDefinitionCleanup,
  completeUnlaunchedCleanup,
  recordDispatchedTask,
  recordProcessStatus,
  completeTaskCleanup,
  recordTaskStopRequested,
} from "./eventMediaWorker.dispatch";

export const claimCommands = mutation({
  args: workerSessionArgs,
  handler: async (ctx, args) => {
    authenticate(args);
    const found = await records(ctx, args);
    const now = Date.now();
    if (found === null || !owns(found.session, args, now))
      return reject(ctx, args, "Session ownership is stale or expired.");
    // Number any legacy commands without consuming an unused sequence.
    await allocateSessionCommandSequence(ctx.db, args.sessionId, false);
    const batches = await Promise.all(
      (["queued", "claimed"] as const).map((status) =>
        pendingCommands(ctx, args, found.program._id, status).take(EVENT_BROADCAST_COMMAND_BATCH),
      ),
    );
    // Emergency controls must remain reachable even behind a full ordinary
    // batch. The pointer and indexed Stop lookups keep these reads bounded.
    const emergency = await Promise.all([
      found.session.pendingControlCommandId ? ctx.db.get(found.session.pendingControlCommandId) : null,
      ...(["queued", "claimed"] as const).map((status) =>
        ctx.db
          .query("eventMediaCommands")
          .withIndex("by_sessionId_commandType_status", (q) =>
            q.eq("sessionId", args.sessionId).eq("commandType", "stop_program").eq("status", status),
          )
          .first(),
      ),
    ]);
    const pending = [
      ...new Map(
        [
          ...batches.flat(),
          ...emergency.filter(
            (command) =>
              command !== null &&
              command.eventId === args.eventId &&
              command.programId === found.program._id &&
              command.sessionId === args.sessionId &&
              command.sequence !== undefined &&
              (command.status === "queued" || command.status === "claimed"),
          ),
        ].map((command) => [command!._id, command!]),
      ).values(),
    ].sort((a, b) =>
      a.commandType === "stop_program"
        ? -1
        : b.commandType === "stop_program"
          ? 1
          : isCut(a.commandType)
            ? -1
            : isCut(b.commandType)
              ? 1
              : a.sequence! - b.sequence!,
    );
    const commands = [];
    for (const command of pending.slice(0, EVENT_BROADCAST_COMMAND_BATCH)) {
      // An earlier future command must become eligible before later intent
      // can execute; otherwise its acknowledgement would be out of order.
      if (found.session.stopRequestedAt !== undefined && command.commandType !== "stop_program") continue;
      if (found.session.controlProtocolVersion === 2 && isControl(command.commandType) && !command.controlTarget)
        continue;
      if (command.controlTarget && command._id !== found.session.pendingControlCommandId) continue;
      if ((command.availableAt ?? command.createdAt) > now) break;
      commands.push(command);
    }
    for (const command of commands) {
      await ctx.db.patch(command._id, {
        status: "claimed",
        claimedByWorkerId: args.workerId,
        claimedEpoch: args.epoch,
        claimedAt: now,
        updatedAt: now,
      });
    }
    return {
      granted: true as const,
      epoch: args.epoch,
      commands: commands.map((c) => ({
        ...c,
        status: "claimed" as const,
        claimedEpoch: args.epoch,
        claimedByWorkerId: args.workerId,
      })),
    };
  },
});

export const beginPreparation = mutation({
  args: {
    ...workerSessionArgs,
    commandId: v.id("eventMediaCommands"),
    sequence: v.number(),
  },
  returns: controlResultValidator,
  handler: async (ctx, args) => {
    authenticate(args);
    return beginControlPreparation(ctx.db, args);
  },
});

export const promoteOperation = mutation({
  args: {
    ...workerSessionArgs,
    commandId: v.id("eventMediaCommands"),
    sequence: v.number(),
    target: controlTargetValidator,
  },
  returns: controlResultValidator,
  handler: async (ctx, args) => {
    authenticate(args);
    return promoteControlOperation(ctx.db, args);
  },
});

export { recordConnectionTestProof } from "./eventBroadcastConnectionTests";
