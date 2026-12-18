import {
  assignedEventMediaSource,
  eventMediaSourceProjectionAvailable,
  eventMediaSourceWorkerDescriptor,
} from "./_eventBroadcastSources";
import type { CommittedIntent, ControlTarget, SanitizedEventMediaCommand } from "./_eventMediaControl";
import type { Doc, Id } from "./_generated/dataModel";
import type { DatabaseReader } from "./_generated/server";

export type Session = Doc<"eventMediaSessions">;

export type Command = Doc<"eventMediaCommands">;

export type ControlRequest = {
  eventId: Id<"events">;
  sessionId: Id<"eventMediaSessions">;
  workerId: string;
  epoch: number;
  protocolVersion?: number;
};

export const isControl = (type: string) =>
  [
    "switch_source",
    "switch_next",
    "switch_previous",
    "next_slot",
    "previous_slot",
    "resume_previous",
    "hold_current",
    "switch_hold",
    "show_hold_scene",
    "set_automatic_mode",
    "go_opening",
  ].includes(type);

export const isCut = (type: string) => type === "switch_hold" || type === "show_hold_scene";

export function assertWorkerProtocol(session: Session, args: { protocolVersion?: number }) {
  if (session.controlProtocolVersion === 2 && args.protocolVersion !== 2)
    throw Error("Worker control protocol 2 is required.");
}

export const intentForTarget = (target: ControlTarget): CommittedIntent =>
  target.mode === "automatic"
    ? { kind: "automatic" }
    : target.kind === "slate"
      ? { kind: "slate" }
      : {
          kind: "manual",
          sourceId: target.source.sourceId,
          revision: target.source.revision,
        };

export const stopped = (s: Session) =>
  s.stopRequestedAt !== undefined || ["stopping", "ended", "error"].includes(s.status);

export function requireControllable(session: Session | null, event: Doc<"events">) {
  if (!session || session.controlProtocolVersion !== 2) throw Error("An active protocol 2 session is required.");
  if (stopped(session) || event.eventStatus !== "scheduled") throw Error("Session is stopped or stopping.");
}

type Source = Doc<"eventMediaSources">;

function validSource(
  source: Source | null,
  session: Pick<Session, "eventId" | "programId">,
  revision: number,
): source is Source {
  if (
    !source ||
    source.eventId !== session.eventId ||
    source.programId !== session.programId ||
    source.state === "disabled" ||
    source.projectionAvailable === false ||
    (source.revision ?? 1) !== revision ||
    !eventMediaSourceWorkerDescriptor(source)
  )
    return false;
  return true;
}

export async function availableSource(
  db: DatabaseReader,
  session: Pick<Session, "eventId" | "programId">,
  target: ControlTarget,
  purpose: "playback" | "public_credit" = "playback",
) {
  if (target.kind === "slate") return true;
  if (!Number.isSafeInteger(target.source.revision) || target.source.revision < 1) return false;
  const source = await db.get(target.source.sourceId);
  if (!validSource(source, session, target.source.revision)) return false;
  const key = source.eventSlotId ?? `manual-${source._id}`;
  if (target.source.slotKey !== key) return false;
  if (source.eventSlotId) {
    const slot = await db.get(source.eventSlotId);
    if (!slot || slot.eventId !== session.eventId) return false;
  }
  // Legacy inputs can play while refreshConfiguration repairs their projection.
  // A URL match alone does not establish which performer should get credit.
  if (purpose === "public_credit" && source.profileProjection && !source.sourceProfileId) return false;
  return eventMediaSourceProjectionAvailable(db, source);
}

function sourceTarget(source: Doc<"eventMediaSources">, mode: "manual" | "automatic"): ControlTarget {
  return {
    kind: "source",
    mode,
    source: {
      sourceId: source._id,
      revision: source.revision ?? 1,
      slotKey: source.eventSlotId ?? `manual-${source._id}`,
    },
  };
}

export async function sourceForSlot(db: DatabaseReader, session: Session, slot: Doc<"eventSlots">) {
  // Match configuration's projection/manual distinction. A detached profile
  // projection must not hide the separate, authored manual source for a slot.
  const source =
    (await assignedEventMediaSource(db, session.programId, slot)) ??
    (slot.personProfileId
      ? await db
          .query("eventMediaSources")
          .withIndex("by_programId_key", (q) => q.eq("programId", session.programId).eq("key", `slot-${slot._id}`))
          .first()
      : (
          await db
            .query("eventMediaSources")
            .withIndex("by_programId_eventSlotId", (q) =>
              q.eq("programId", session.programId).eq("eventSlotId", slot._id),
            )
            .take(65)
        ).find(
          (s) =>
            !s.profileProjection &&
            !(s.sourceProfileId && s.key === `slot-${slot._id}`) &&
            s.state !== "disabled" &&
            s.projectionAvailable !== false,
        ));
  return source && (await availableSource(db, session, sourceTarget(source, "automatic"))) ? source : null;
}

function openingReady(session: Session, now: number) {
  const ready = session.openingReady;
  if (
    !ready ||
    ready.expiresAt <= now ||
    (session.leaseExpiresAt ?? 0) <= now ||
    session.connectionTest ||
    session.status !== "hold" ||
    stopped(session) ||
    session.committedIntent?.kind !== "automatic" ||
    session.lineupCursor ||
    session.currentSourceId ||
    session.pendingControlCommandId
  )
    return null;
  return ready;
}

export async function openingGoTarget(db: DatabaseReader, session: Session, now: number) {
  const ready = openingReady(session, now);
  if (!ready) return null;
  const first = await db
    .query("eventSlots")
    .withIndex("by_eventId_startAt", (q) => q.eq("eventId", session.eventId))
    .first();
  if (!first || first.startAt <= now || first._id !== ready.source.slotKey) return null;
  const source = await sourceForSlot(db, session, first);
  if (!source || source._id !== ready.source.sourceId || (source.revision ?? 1) !== ready.source.revision) return null;
  return { source, startAt: first.startAt, expiresAt: Math.min(first.startAt, ready.expiresAt) };
}

export type InputCommand = SanitizedEventMediaCommand;

async function cutTarget(db: DatabaseReader, session: Session, command: InputCommand): Promise<ControlTarget> {
  if (command.targetSceneKey) {
    const scene = await db
      .query("eventMediaScenes")
      .withIndex("by_programId_key", (q) => q.eq("programId", session.programId).eq("key", command.targetSceneKey!))
      .unique();
    if (!scene || scene.type !== "hold_slate" || scene.sourceId) throw Error("Hold scene is unavailable.");
  }
  return { kind: "slate", mode: "slate" };
}

async function resumeTarget(db: DatabaseReader, session: Session) {
  const source = session.resumeSource;
  if (!source) throw Error("Previous source is unavailable.");
  const target: ControlTarget = { kind: "source", mode: "manual", source };
  if (!(await availableSource(db, session, target))) throw Error("Previous source is unavailable.");
  return target;
}

async function openingTarget(db: DatabaseReader, session: Session, command: InputCommand) {
  const opening = await openingGoTarget(db, session, Date.now());
  if (!opening || command.targetSourceKey !== opening.source.key) throw Error("The opening feed is no longer ready.");
  return sourceTarget(opening.source, "automatic");
}

async function currentOrFutureSource(
  db: DatabaseReader,
  session: Session,
  slots: Doc<"eventSlots">[],
  now: number,
  automatic: boolean,
) {
  const active = slots.filter((s, i) => s.startAt <= now && now < (s.endAt ?? slots[i + 1]?.startAt ?? Infinity));
  if (active.length === 1) {
    const source = await sourceForSlot(db, session, active[0]);
    if (source) return source;
  }
  if (automatic) return null;
  for (const future of slots.filter((s) => s.startAt > now)) {
    const source = await sourceForSlot(db, session, future);
    if (source) return source;
  }
  return null;
}

async function scheduledSource(db: DatabaseReader, session: Session, command: InputCommand) {
  const slots = await db
    .query("eventSlots")
    .withIndex("by_eventId_startAt", (q) => q.eq("eventId", session.eventId))
    .take(65);
  if (slots.length > 64) throw Error("Event schedule exceeds worker limits.");
  const now = Date.now();
  const currentIndex = slots.findIndex((s) => s._id === (session.lineupCursor?.slotKey ?? session.observedSlotKey));
  const automatic = command.type === "set_automatic_mode";
  const previous = ["switch_previous", "previous_slot"].includes(command.type);
  if (automatic || (currentIndex < 0 && !previous)) return currentOrFutureSource(db, session, slots, now, automatic);
  const slot = slots[currentIndex + (previous ? -1 : 1)];
  return slot ? sourceForSlot(db, session, slot) : null;
}

async function resolveSource(db: DatabaseReader, session: Session, command: InputCommand) {
  if (command.type === "switch_source") {
    return db
      .query("eventMediaSources")
      .withIndex("by_programId_key", (q) => q.eq("programId", session.programId).eq("key", command.targetSourceKey!))
      .unique();
  }
  if (command.type === "hold_current") return session.currentSourceId ? db.get(session.currentSourceId) : null;
  return scheduledSource(db, session, command);
}

async function verifyTarget(
  db: DatabaseReader,
  session: Session,
  command: InputCommand,
  source: Source | null,
): Promise<ControlTarget> {
  if (!source && command.type === "set_automatic_mode") return { kind: "slate", mode: "automatic" };
  if (!source && command.type === "hold_current") return { kind: "slate", mode: "slate" };
  if (!source) throw Error("Event media source is unavailable.");
  const target = sourceTarget(
    source,
    command.type === "set_automatic_mode" ||
      (["switch_next", "next_slot"].includes(command.type) && session.committedIntent?.kind === "automatic")
      ? "automatic"
      : "manual",
  );
  if (!(await availableSource(db, session, target))) throw Error("Event media source is unavailable.");
  if (command.type === "hold_current" && session.observedSourceRevision !== (source.revision ?? 1))
    throw Error("Observed source revision is unavailable.");
  return target;
}

export async function resolveControlTarget(
  db: DatabaseReader,
  session: Session,
  command: SanitizedEventMediaCommand,
): Promise<ControlTarget> {
  if (command.type === "go_opening") return openingTarget(db, session, command);
  if (command.type === "resume_previous") return resumeTarget(db, session);
  if (isCut(command.type)) return cutTarget(db, session, command);
  return verifyTarget(db, session, command, await resolveSource(db, session, command));
}
