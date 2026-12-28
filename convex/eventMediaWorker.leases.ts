import { supersedePending } from "./_eventBroadcastControl";
import {
  EVENT_BROADCAST_LEASE_MS,
  EVENT_BROADCAST_RENEW_AFTER_MS,
  EVENT_BROADCAST_STOP_GRACE_MS,
  allocateSessionCommandSequence,
  workerSessionArgs,
} from "./_eventBroadcastInputs";
import { recordResourceSnapshot } from "./_eventBroadcastResources";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { mutation, type MutationCtx } from "./_generated/server";
import { configuration } from "./eventMediaWorker.configuration";
import { authenticate, owns, records, reject, type Request as WorkerRequest } from "./eventMediaWorker.session";
import { v } from "convex/values";

function lease(session: Doc<"eventMediaSessions">, epoch: number, acquiredAt: number, expiresAt: number) {
  return {
    granted: true as const,
    sessionId: session._id,
    epoch,
    acquiredAt,
    expiresAt,
    serverNow: Date.now(),
    renewAfterMs: EVENT_BROADCAST_RENEW_AFTER_MS,
  };
}

function acquisition(session: Doc<"eventMediaSessions">, args: WorkerRequest, now: number) {
  const currentEpoch = session.epoch ?? 0;
  const active = (session.leaseExpiresAt ?? 0) > now;
  if (
    active &&
    !(
      session.workerId === args.workerId &&
      session.epoch !== undefined &&
      (args.epoch === currentEpoch || args.epoch === currentEpoch - 1)
    )
  ) {
    return "Session already has an unexpired owner.";
  }
  if (!active && args.epoch !== currentEpoch) return "Session epoch is stale.";
  const epoch = active ? currentEpoch : currentEpoch + 1;
  const acquiredAt = active ? (session.acquiredAt ?? now) : now;
  const expiresAt = active ? session.leaseExpiresAt! : now + EVENT_BROADCAST_LEASE_MS;
  return { currentEpoch, active, epoch, acquiredAt, expiresAt };
}
async function beginTest(ctx: MutationCtx, session: Doc<"eventMediaSessions">, now: number) {
  if (!session.connectionTest) return true;
  const job = await ctx.db.get(session.connectionTest.jobId);
  if (!job || job.cancelRequestedAt !== undefined || now >= job.deadlineAt) return false;
  if (job.startedAt === undefined) {
    const deadlineAt = now + 60000;
    await ctx.db.patch(job._id, { startedAt: now, deadlineAt, state: "running", updatedAt: now });
    await ctx.db.patch(session._id, {
      connectionTest: { ...session.connectionTest, deadlineAt },
      runtimeDeadlineAt: deadlineAt,
      readyDeadlineAt: deadlineAt,
    });
    await ctx.scheduler.runAt(deadlineAt, internal.eventBroadcastConnectionTests.expireConnectionTest, {
      jobId: job._id,
    });
  }
  return true;
}
async function holdInterruptedMedia(
  ctx: MutationCtx,
  { event, program, session }: NonNullable<Awaited<ReturnType<typeof records>>>,
  currentEpoch: number,
  now: number,
) {
  const selectedId =
    session.committedIntent?.kind === "manual"
      ? session.committedIntent.sourceId
      : session.committedIntent?.kind === "automatic"
        ? session.lineupCursor?.sourceId
        : undefined;
  const interrupted = currentEpoch > 0 && selectedId ? await ctx.db.get(selectedId) : null;
  if (interrupted?.input?.kind === "direct_media") {
    // A lost EOF receipt must not turn process recovery into a replay.
    await supersedePending(ctx.db, session);
    const sequence = await allocateSessionCommandSequence(ctx.db, session._id);
    await ctx.db.patch(session._id, {
      committedIntent: { kind: "slate" },
      intentSequence: sequence,
      resumeSource: undefined,
      updatedAt: now,
    });
    await ctx.db.insert("eventMediaAuditEvents", {
      programId: program._id,
      eventId: event._id,
      sessionId: session._id,
      sourceId: interrupted._id,
      actorSurface: "worker",
      action: "direct_media_recovery_held",
      createdAt: now,
    });
  }
}

export const acquireSession = mutation({
  args: workerSessionArgs,
  handler: async (ctx, args) => {
    authenticate(args);
    const found = await records(ctx, args);
    if (found === null) return reject(ctx, args, "Session is not the active event session.");
    const { session, program, event } = found;
    const now = Date.now();
    if (
      event.eventStatus !== "scheduled" ||
      (session.runtimeDeadlineAt ?? Infinity) <= now ||
      session.stopRequestedAt !== undefined ||
      session.status === "stopping"
    ) {
      return reject(ctx, args, "Session is stopping or the event is cancelled.");
    }
    if ((session.scheduledStartAt ?? 0) > now) return reject(ctx, args, "Session has not reached its scheduled start.");
    const ownership = acquisition(session, args, now);
    if (typeof ownership === "string") return reject(ctx, args, ownership);
    const { active, epoch, acquiredAt, expiresAt } = ownership;
    if (!active) {
      if (!(await beginTest(ctx, session, now))) return reject(ctx, args, "The stream test expired.");
      // Check even inconsistent legacy activeSessionId records before granting publication authority.
      const siblings = (
        await Promise.all(
          (["scheduled", "starting", "live", "hold", "fallback", "stopping"] as const).map((status) =>
            ctx.db
              .query("eventMediaSessions")
              .withIndex("by_eventId_status_leaseExpiresAt", (q) =>
                q.eq("eventId", args.eventId).eq("status", status).gt("leaseExpiresAt", now),
              )
              .take(2),
          ),
        )
      ).flat();
      if (siblings.some((s) => s._id !== session._id)) {
        return reject(ctx, args, "Another event session has an unexpired owner.");
      }
      await holdInterruptedMedia(ctx, found, ownership.currentEpoch, now);
      await ctx.db.patch(session._id, {
        workerId: args.workerId,
        epoch,
        acquiredAt,
        leaseExpiresAt: expiresAt,
        status: "starting",
        resourceSnapshot: undefined,
        resourceObservedAt: undefined,
        programObservedAt: undefined,
        openingReady: undefined,
        observedOutputMs: undefined,
        observedSourceRevision: undefined,
        observedSlotKey: undefined,
        outputHealthObservedAt: undefined,
        outputHealth: [],
        updatedAt: now,
      });
      await ctx.db.insert("eventMediaAuditEvents", {
        programId: program._id,
        eventId: args.eventId,
        sessionId: session._id,
        actorSurface: "worker",
        action: "worker_session_acquired",
        privateSummary: `Epoch ${epoch}.`,
        createdAt: now,
      });
    }
    return {
      ...lease(session, epoch, acquiredAt, expiresAt),
      configuration: await configuration(ctx, { ...found, session: (await ctx.db.get(session._id))! }),
    };
  },
});

export const renewSession = mutation({
  // Parse optional telemetry inside the handler so malformed samples cannot deny a valid lease.
  args: { ...workerSessionArgs, sample: v.optional(v.any()) },
  handler: async (ctx, args) => {
    authenticate(args);
    const found = await records(ctx, args);
    const now = Date.now();
    if (found === null || !owns(found.session, args, now))
      return reject(ctx, args, "Session ownership is stale or expired.");
    const stopDeadline =
      found.session.stopRequestedAt === undefined
        ? Infinity
        : found.session.stopRequestedAt + EVENT_BROADCAST_STOP_GRACE_MS;
    if (stopDeadline <= now) return reject(ctx, args, "Session stop grace period has expired.");
    const expiresAt = Math.min(now + EVENT_BROADCAST_LEASE_MS, stopDeadline);
    await recordResourceSnapshot(ctx, { ...args, sample: args.sample });
    await ctx.db.patch(args.sessionId, { leaseExpiresAt: expiresAt, updatedAt: now });
    return lease(found.session, args.epoch, found.session.acquiredAt ?? now, expiresAt);
  },
});
