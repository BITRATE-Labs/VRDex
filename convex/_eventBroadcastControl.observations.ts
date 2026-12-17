import { availableSource, type Session } from "./_eventBroadcastControl.targets";
import type { ControlTarget } from "./_eventMediaControl";
import type { Id } from "./_generated/dataModel";
import type { DatabaseReader, DatabaseWriter } from "./_generated/server";

export function sameTarget(a: ControlTarget, b: ControlTarget) {
  return (
    a.kind === b.kind &&
    a.mode === b.mode &&
    (a.kind === "slate" ||
      (b.kind === "source" &&
        a.source.sourceId === b.source.sourceId &&
        a.source.revision === b.source.revision &&
        a.source.slotKey === b.source.slotKey))
  );
}

// Policy mode is independent of rendered slate (automatic gaps/manual fallback).
export const broadcastModeForIntent = (intent: Session["committedIntent"]) =>
  intent?.kind === "slate" ? "hold" : intent?.kind;

export type RenderedEvidence = {
  mode?: Session["broadcastMode"];
  intentSequence?: number;
  outputMs?: number;
  sourceId?: Id<"eventMediaSources"> | null;
  sourceRevision?: number;
  slotKey?: string;
  outputId?: Id<"eventMediaOutputs"> | null;
  state?: string;
  openingSource?: NonNullable<Session["openingReady"]>["source"];
};

function consistentObservation(session: Session, e: RenderedEvidence) {
  if (!["live", "hold", "fallback"].includes(e.state ?? "")) return false;
  if (
    e.outputMs === session.observedOutputMs &&
    ((e.sourceId !== session.currentSourceId && !(e.sourceId == null && session.currentSourceId === undefined)) ||
      e.sourceRevision !== session.observedSourceRevision ||
      e.slotKey !== session.observedSlotKey)
  )
    return false;
  return true;
}

function currentOutput(session: Session, e: RenderedEvidence) {
  if (
    !Number.isSafeInteger(e.intentSequence) ||
    e.intentSequence !== session.intentSequence ||
    !Number.isFinite(e.outputMs) ||
    e.outputMs! <= 0 ||
    e.outputMs! < (session.observedOutputMs ?? 0) ||
    e.outputId !== session.outputId
  )
    return false;
  return true;
}

async function matchesRenderedSource(
  db: DatabaseReader,
  session: Session,
  e: RenderedEvidence,
  sourceId: Id<"eventMediaSources">,
  target?: ControlTarget,
) {
  if (e.state !== "live" || e.sourceRevision === undefined || !e.slotKey) return false;
  const actual: ControlTarget = {
    kind: "source",
    mode: "manual",
    source: {
      sourceId,
      revision: e.sourceRevision,
      slotKey: e.slotKey,
    },
  };
  if (!(await availableSource(db, session, actual))) return false;
  if (session.committedIntent?.kind === "slate") return false;
  if (
    session.committedIntent?.kind === "manual" &&
    (session.committedIntent.sourceId !== e.sourceId || session.committedIntent.revision !== e.sourceRevision)
  )
    return false;
  if (
    target &&
    (target.kind !== "source" || !sameTarget({ ...actual, mode: target.mode as "manual" | "automatic" }, target))
  )
    return false;
  return true;
}

export async function coherentEvidence(
  db: DatabaseReader,
  session: Session,
  e: RenderedEvidence,
  target?: ControlTarget,
) {
  if (!consistentObservation(session, e) || !currentOutput(session, e)) return false;
  if (e.sourceId) {
    if (!(await matchesRenderedSource(db, session, e, e.sourceId, target))) return false;
  } else if (
    e.sourceRevision !== undefined ||
    e.slotKey !== undefined ||
    e.state === "live" ||
    target?.kind === "source"
  )
    return false;
  const mode = broadcastModeForIntent(session.committedIntent);
  return mode !== undefined && (e.mode === undefined || e.mode === mode);
}

export async function writeControlObservation(db: DatabaseWriter, session: Session, e: RenderedEvidence) {
  const now = Date.now();
  const state = e.state as "live" | "hold" | "fallback";
  const source = e.sourceId ? await db.get(e.sourceId) : null;
  await db.patch(session._id, {
    ...(source?.eventSlotId && e.sourceRevision !== undefined && e.slotKey === source.eventSlotId
      ? { lineupCursor: { sourceId: source._id, revision: e.sourceRevision, slotKey: e.slotKey } }
      : {}),
    broadcastMode: broadcastModeForIntent(session.committedIntent),
    currentSourceId: e.sourceId ?? undefined,
    observedSourceRevision: e.sourceRevision,
    observedSlotKey: e.slotKey,
    observedOutputMs: e.outputMs,
    programObservedAt: now,
    openingReady: state === "hold" && e.openingSource ? { source: e.openingSource, expiresAt: now + 8_000 } : undefined,
    status: state,
    health: { lastHeartbeatAt: now },
    updatedAt: now,
  });
  await db.patch(session.programId, {
    currentSourceId: e.sourceId ?? undefined,
    currentOutputId: session.outputId,
    state,
    updatedAt: now,
  });
  if (session.outputId && ["live", "hold"].includes(state)) {
    const output = await db.get(session.outputId);
    if (output?.state !== "active") await db.patch(session.outputId, { state: "active", updatedAt: now });
  }
}
