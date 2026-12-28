import type { AuthSubject } from "./_communityAuthority";
import {
  isCut,
  requireControllable,
  resolveControlTarget,
  stopped,
  type Command,
  type InputCommand,
  type Session,
} from "./_eventBroadcastControl.targets";
import { allocateSessionCommandSequence } from "./_eventBroadcastInputs";
import type { ControlResult, ControlTarget, SanitizedEventMediaCommand } from "./_eventMediaControl";
import type { Doc, Id } from "./_generated/dataModel";
import type { DatabaseReader, DatabaseWriter } from "./_generated/server";

const actorKey = (actor: AuthSubject) => JSON.stringify([actor.issuer, actor.subject]);

export async function findControlRequest(
  db: DatabaseReader,
  session: Pick<Session, "eventId"> & { _id?: Id<"eventMediaSessions"> },
  actor: AuthSubject,
  key: string,
  payload: string,
) {
  if (!key.trim() || key.length > 128 || key !== key.trim()) throw Error("Invalid idempotency key.");
  const receipt = await db
    .query("eventMediaControlRequests")
    .withIndex("by_scope_key", (q) =>
      q.eq("eventId", session.eventId).eq("sessionId", session._id).eq("actorKey", actorKey(actor)).eq("key", key),
    )
    .unique();
  if (receipt && receipt.payload !== payload) throw Error("Idempotency key was used for a different payload.");
  return receipt;
}

export async function recordControlRequest(
  db: DatabaseWriter,
  session: Pick<Session, "eventId"> & { _id?: Id<"eventMediaSessions"> },
  actor: AuthSubject,
  key: string,
  payload: string,
  commandId: Id<"eventMediaCommands">,
) {
  await db.insert("eventMediaControlRequests", {
    eventId: session.eventId,
    sessionId: session._id,
    actorKey: actorKey(actor),
    key,
    payload,
    commandId,
    createdAt: Date.now(),
  });
}

export async function settleControl(
  db: DatabaseWriter,
  session: Session,
  command: Command,
  result: Exclude<ControlResult, { kind: "fenced" } | { kind: "ok" }>,
) {
  const now = Date.now();
  await db.patch(command._id, {
    status: result.kind === "failed" ? "failed" : "cancelled",
    controlOutcome: result.kind,
    controlFailure: result.kind === "failed" ? result.reason : undefined,
    completedAt: now,
    updatedAt: now,
  });
  await db.insert("eventMediaAuditEvents", {
    programId: session.programId,
    eventId: session.eventId,
    sessionId: session._id,
    commandId: command._id,
    actor: command.actor,
    actorSurface: "system",
    action: `control_${result.kind}`,
    privateSummary: result.kind === "failed" ? result.reason : undefined,
    createdAt: now,
  });
  if (session.pendingControlCommandId === command._id)
    await db.patch(session._id, {
      pendingControlCommandId: undefined,
      updatedAt: now,
    });
  return result;
}

export async function supersedePending(db: DatabaseWriter, session: Session) {
  const c = session.pendingControlCommandId ? await db.get(session.pendingControlCommandId) : null;
  if (c && ["queued", "claimed"].includes(c.status)) await settleControl(db, session, c, { kind: "superseded" });
  else if (session.pendingControlCommandId) await db.patch(session._id, { pendingControlCommandId: undefined });
}

function requireExpectedIntent(s: Session, command: InputCommand) {
  if (command.expectedSessionId !== undefined && command.expectedSessionId !== s._id)
    throw Error("Broadcast session changed. Confirm the action again.");
  if (command.expectedIntentSequence !== undefined && command.expectedIntentSequence !== (s.intentSequence ?? 0))
    throw Error("Broadcast changed. Confirm the action again.");
  if (s.pendingControlCommandId && !isCut(command.type)) throw Error("An operation is already pending.");
}

async function requireExpectedTarget(db: DatabaseReader, target: ControlTarget, command: InputCommand) {
  if (
    command.expectedSourceRevision !== undefined &&
    (target.kind !== "source" || target.source.revision !== command.expectedSourceRevision)
  )
    throw Error("Source changed. Confirm the action again.");
  if (
    ["switch_next", "next_slot"].includes(command.type) &&
    command.targetSourceKey !== undefined &&
    (target.kind !== "source" || (await db.get(target.source.sourceId))?.key !== command.targetSourceKey)
  )
    throw Error("Next source changed. Confirm the action again.");
  if (
    command.type === "hold_current" &&
    command.targetSourceKey !== undefined &&
    (target.kind === "source" ? (await db.get(target.source.sourceId))?.key : "hold-slate") !== command.targetSourceKey
  )
    throw Error("Current source changed. Confirm the action again.");
}

function resumableSource(s: Session, command: InputCommand, now: number) {
  return isCut(command.type) &&
    s.currentSourceId &&
    s.observedSourceRevision !== undefined &&
    s.observedSlotKey &&
    s.programObservedAt !== undefined &&
    now - s.programObservedAt < 15000 &&
    s.programObservedAt <= now &&
    (s.leaseExpiresAt ?? 0) > now
    ? { sourceId: s.currentSourceId, revision: s.observedSourceRevision, slotKey: s.observedSlotKey }
    : undefined;
}

export async function admitControlOperation(
  db: DatabaseWriter,
  event: Doc<"events">,
  session: Session | null,
  actor: AuthSubject,
  key: string,
  command: SanitizedEventMediaCommand,
  adminModeActivationId?: Id<"adminModeActivations">,
) {
  requireControllable(session, event);
  const s = session!;
  if ((await db.get(s.programId))?.activeSessionId !== s._id) throw Error("An active protocol 2 session is required.");
  const payload = JSON.stringify(command);
  const retry = await findControlRequest(db, s, actor, key, payload);
  if (retry) return (await db.get(retry.commandId))!;
  requireExpectedIntent(s, command);
  const target = await resolveControlTarget(db, s, command);
  await requireExpectedTarget(db, target, command);
  const sequence = (await allocateSessionCommandSequence(db, s._id))!;
  const now = Date.now();
  const resumeSource = resumableSource(s, command, now);
  if (isCut(command.type)) await supersedePending(db, s);
  const commandId = await db.insert("eventMediaCommands", {
    programId: s.programId,
    eventId: s.eventId,
    sessionId: s._id,
    sequence,
    commandType: command.type,
    status: "queued",
    actor,
    actorSurface: "web",
    adminModeActivationId,
    idempotencyKey: key,
    targetSourceKey: command.targetSourceKey,
    targetSourceId: target.kind === "source" ? target.source.sourceId : undefined,
    targetSceneKey: command.targetSceneKey,
    publicFallbackLinks: command.publicFallbackLinks,
    note: command.note,
    controlTarget: target,
    priorIntent: s.committedIntent ?? { kind: "automatic" },
    priorIntentSequence: s.intentSequence ?? 0,
    controlPhase: isCut(command.type) ? "promoting" : "preparing",
    availableAt: now,
    createdAt: now,
    updatedAt: now,
  });
  await db.patch(s._id, {
    pendingControlCommandId: commandId,
    ...(resumeSource ? { resumeSource } : {}),
    ...(isCut(command.type)
      ? {
          committedIntent: { kind: "slate" } as const,
          intentSequence: sequence,
        }
      : {}),
    updatedAt: now,
  });
  await recordControlRequest(db, s, actor, key, payload, commandId);
  await db.insert("eventMediaAuditEvents", {
    programId: s.programId,
    eventId: s.eventId,
    sessionId: s._id,
    commandId,
    actor,
    actorSurface: "web",
    action: isCut(command.type) ? "control_cut_committed" : "control_admitted",
    createdAt: now,
  });
  return (await db.get(commandId))!;
}

export async function cancelControlOperation(
  db: DatabaseWriter,
  event: Doc<"events">,
  session: Session,
  actor: AuthSubject,
  key: string,
  commandId: Id<"eventMediaCommands">,
): Promise<ControlResult> {
  requireControllable(session, event);
  const payload = JSON.stringify({ cancel: commandId });
  if (await findControlRequest(db, session, actor, key, payload)) return { kind: "cancelled" };
  const c = await db.get(commandId);
  if (!c || c.sessionId !== session._id || c.eventId !== event._id || !c.controlTarget)
    throw Error("Operation was not found.");
  if (c.controlOutcome !== "cancelled" && (c.controlPhase !== "preparing" || session.pendingControlCommandId !== c._id))
    throw Error("Only a preparing operation can be cancelled.");
  if (c.controlOutcome !== "cancelled") await settleControl(db, session, c, { kind: "cancelled" });
  await recordControlRequest(db, session, actor, key, payload, c._id);
  return { kind: "cancelled" };
}

export async function disableSourceControl(
  db: DatabaseWriter,
  source: Doc<"eventMediaSources">,
  program: Doc<"eventMediaPrograms">,
) {
  const s = program.activeSessionId ? await db.get(program.activeSessionId) : null;
  if (!s || stopped(s)) return;
  const pending = s.pendingControlCommandId ? await db.get(s.pendingControlCommandId) : null;
  const desired = s.committedIntent?.kind === "manual" && s.committedIntent.sourceId === source._id;
  if (desired || s.currentSourceId === source._id) {
    await supersedePending(db, s);
    const sequence = await allocateSessionCommandSequence(db, s._id);
    await db.patch(s._id, {
      committedIntent: { kind: "slate" },
      intentSequence: sequence,
      pendingControlCommandId: undefined,
      updatedAt: Date.now(),
    });
  } else if (pending?.controlTarget?.kind === "source" && pending.controlTarget.source.sourceId === source._id)
    await settleControl(db, s, pending, {
      kind: "failed",
      reason: "source_unavailable",
    });
}
