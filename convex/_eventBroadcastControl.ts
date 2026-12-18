import { canManageEventMedia } from "./_eventBroadcastAuthority";
import {
  coherentEvidence,
  sameTarget,
  type RenderedEvidence,
  writeControlObservation,
} from "./_eventBroadcastControl.observations";
import { settleControl } from "./_eventBroadcastControl.requests";
import {
  assertWorkerProtocol,
  availableSource,
  intentForTarget,
  stopped,
  type Command,
  type ControlRequest,
  type Session,
} from "./_eventBroadcastControl.targets";
import type { ControlResult, ControlTarget } from "./_eventMediaControl";
import { eventOutputIsAuthorized } from "./_eventOutputSetup";
import type { Doc, Id } from "./_generated/dataModel";
import type { DatabaseReader, DatabaseWriter } from "./_generated/server";
import { validAdminModeActivation } from "./adminMode";

export {
  type ControlRequest,
  isControl,
  isCut,
  assertWorkerProtocol,
  intentForTarget,
  availableSource,
  sourceForSlot,
  openingGoTarget,
  resolveControlTarget,
} from "./_eventBroadcastControl.targets";
export {
  findControlRequest,
  recordControlRequest,
  settleControl,
  supersedePending,
  admitControlOperation,
  cancelControlOperation,
  disableSourceControl,
} from "./_eventBroadcastControl.requests";
export {
  broadcastModeForIntent,
  type RenderedEvidence,
  coherentEvidence,
  writeControlObservation,
} from "./_eventBroadcastControl.observations";

function currentLease(s: Session | null, args: ControlRequest): s is Session {
  if (
    !s ||
    s.eventId !== args.eventId ||
    s.workerId !== args.workerId ||
    s.epoch !== args.epoch ||
    (s.leaseExpiresAt ?? 0) <= Date.now()
  )
    return false;
  return true;
}

async function authorizedDestination(db: DatabaseReader, s: Session, event: Doc<"events">) {
  if (s.outputId) {
    const output = await db.get(s.outputId);
    if (
      !output ||
      output.programId !== s.programId ||
      !["ready", "active"].includes(output.state) ||
      !eventOutputIsAuthorized(event, output)
    )
      return false;
  }
  return true;
}

export async function controlFence(
  db: DatabaseReader,
  args: ControlRequest,
  allowStopping = false,
): Promise<
  | {
      session: Session;
      event: Doc<"events">;
      program: Doc<"eventMediaPrograms">;
    }
  | { result: ControlResult }
> {
  const s = await db.get(args.sessionId);
  if (s) assertWorkerProtocol(s, args);
  if (!currentLease(s, args)) return { result: { kind: "fenced", reason: "lease" } };
  const [event, program] = await Promise.all([db.get(s.eventId), db.get(s.programId)]);
  if (!event || !program || program.activeSessionId !== s._id) return { result: { kind: "fenced", reason: "lease" } };
  const pendingStop = allowStopping && s.stopRequestedAt !== undefined && s.status === "stopping";
  if ((stopped(s) && !pendingStop) || event.eventStatus !== "scheduled")
    return { result: { kind: "fenced", reason: "stopped" } };
  if (!(await authorizedDestination(db, s, event))) return { result: { kind: "fenced", reason: "destination" } };
  return { session: s, event, program };
}

function settled(c: Command): ControlResult | undefined {
  if (c.controlOutcome === "failed") return { kind: "failed", reason: c.controlFailure! };
  if (c.controlOutcome === "cancelled" || c.controlOutcome === "superseded") return { kind: c.controlOutcome };
  return undefined;
}

async function loadOperation(
  db: DatabaseWriter,
  args: ControlRequest & {
    commandId: Id<"eventMediaCommands">;
    sequence: number;
  },
) {
  const found = await controlFence(db, args);
  if ("result" in found) return found;
  const c = await db.get(args.commandId);
  if (
    !c ||
    c.sessionId !== args.sessionId ||
    c.eventId !== args.eventId ||
    c.programId !== found.session.programId ||
    c.sequence !== args.sequence ||
    !c.controlTarget
  )
    return { result: { kind: "superseded" } as ControlResult };
  // A completed receipt cannot regain permission after a newer committed intent.
  if (c.controlPhase === "promoting" && found.session.intentSequence !== c.sequence)
    return { result: { kind: "superseded" } as ControlResult };
  const result = settled(c);
  if (result) return { result };
  return { ...found, command: c };
}

async function checkPreparation(
  db: DatabaseWriter,
  session: Session,
  command: Command,
  event: Doc<"events">,
): Promise<ControlResult | undefined> {
  if (command.preparationExpiresAt !== undefined && command.preparationExpiresAt <= Date.now())
    return settleControl(db, session, command, {
      kind: "failed",
      reason: "expired",
    });
  if (command.controlPhase === "preparing") {
    const user = command.actor
      ? await db
          .query("users")
          .withIndex("clerkUserId", (q) => q.eq("clerkUserId", command.actor!.subject))
          .unique()
      : null;
    const elevated =
      user && command.adminModeActivationId
        ? await validAdminModeActivation(db, await db.get(command.adminModeActivationId), user._id)
        : false;
    if (!command.actor || !(await canManageEventMedia(db, event, command.actor, user?._id, elevated)))
      return settleControl(db, session, command, {
        kind: "failed",
        reason: "actor_revoked",
      });
    if (session.intentSequence !== command.priorIntentSequence)
      return settleControl(db, session, command, { kind: "superseded" });
  }
  if (!(await availableSource(db, session, command.controlTarget!)))
    return settleControl(db, session, command, {
      kind: "failed",
      reason: "source_unavailable",
    });
}

export async function beginControlPreparation(
  db: DatabaseWriter,
  args: ControlRequest & {
    commandId: Id<"eventMediaCommands">;
    sequence: number;
  },
): Promise<ControlResult> {
  const found = await loadOperation(db, args);
  if ("result" in found) return found.result;
  const { session, command, event } = found;
  if (session.pendingControlCommandId !== command._id) return { kind: "superseded" };
  const failed = await checkPreparation(db, session, command, event);
  if (failed) return failed;
  const preparationExpiresAt = command.preparationExpiresAt ?? Date.now() + 15000;
  await db.patch(command._id, {
    preparationExpiresAt,
    status: "claimed",
    claimedByWorkerId: args.workerId,
    claimedEpoch: args.epoch,
    updatedAt: Date.now(),
  });
  return {
    kind: "ok",
    intentSequence: session.intentSequence,
    preparationExpiresAt,
  };
}

export async function promoteControlOperation(
  db: DatabaseWriter,
  args: ControlRequest & {
    commandId: Id<"eventMediaCommands">;
    sequence: number;
    target: ControlTarget;
  },
): Promise<ControlResult> {
  const found = await loadOperation(db, args);
  if ("result" in found) return found.result;
  const { session, command, event } = found;
  if (session.pendingControlCommandId !== command._id || !sameTarget(args.target, command.controlTarget!))
    return { kind: "superseded" };
  if (command.preparationExpiresAt === undefined) throw Error("Preparation has not begun.");
  const failed = await checkPreparation(db, session, command, event);
  if (failed) return failed;
  if (command.controlPhase === "preparing") {
    const target = command.controlTarget!;
    const source = target.kind === "source" ? await db.get(target.source.sourceId) : null;
    await db.patch(command._id, {
      controlPhase: "promoting",
      updatedAt: Date.now(),
    });
    await db.patch(session._id, {
      committedIntent: intentForTarget(command.controlTarget!),
      ...(source?.eventSlotId && target.kind === "source"
        ? { lineupCursor: target.source }
        : target.kind === "slate" && target.mode === "automatic"
          ? { lineupCursor: undefined }
          : {}),
      intentSequence: command.sequence,
      updatedAt: Date.now(),
    });
  }
  return {
    kind: "ok",
    intentSequence: command.sequence,
    preparationExpiresAt: command.preparationExpiresAt,
  };
}

type Completion = ControlRequest & {
  commandId: Id<"eventMediaCommands">;
  sequence: number;
  outcome: "succeeded" | "failed";
  failureReason?: "expired" | "source_unavailable" | "actor_revoked";
};

function completionPayload(args: Completion, e: RenderedEvidence) {
  return JSON.stringify([
    args.outcome,
    args.failureReason ?? null,
    e.intentSequence ?? null,
    e.outputMs ?? null,
    e.sourceId ?? null,
    e.sourceRevision ?? null,
    e.slotKey ?? null,
    e.outputId ?? null,
    e.state ?? null,
  ]);
}

export async function completeControlOperation(
  db: DatabaseWriter,
  args: Completion,
  e: RenderedEvidence,
): Promise<ControlResult> {
  const found = await loadOperation(db, args);
  if ("result" in found) return found.result;
  const { session, command } = found;
  const payload = completionPayload(args, e);
  if (command.controlOutcome === "ok")
    return command.completionPayload === payload ? { kind: "ok", duplicate: true } : { kind: "superseded" };
  if (session.pendingControlCommandId !== command._id) return { kind: "superseded" };
  if (command.preparationExpiresAt !== undefined && command.preparationExpiresAt <= Date.now())
    return settleControl(db, session, command, {
      kind: "failed",
      reason: "expired",
    });
  if (args.outcome === "failed")
    return settleControl(db, session, command, {
      kind: "failed",
      reason: args.failureReason ?? "source_unavailable",
    });
  if (
    command.controlPhase !== "promoting" ||
    command.preparationExpiresAt === undefined ||
    !(await coherentEvidence(db, session, e, command.controlTarget))
  )
    return { kind: "superseded" };
  await writeControlObservation(db, session, e);
  await db.patch(command._id, {
    status: "succeeded",
    controlOutcome: "ok",
    completionPayload: payload,
    acknowledgedEpoch: args.epoch,
    observedSourceId: e.sourceId ?? null,
    observedOutputId: e.outputId,
    observedState: e.state as "live" | "hold" | "fallback",
    completedAt: Date.now(),
    updatedAt: Date.now(),
  });
  await db.patch(session._id, {
    pendingControlCommandId: undefined,
    lastAcknowledgedSequence: Math.max(session.lastAcknowledgedSequence ?? 0, command.sequence!),
  });
  return { kind: "ok", duplicate: false };
}
