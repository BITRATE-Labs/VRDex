import type { AuthSubject } from "./_communityAuthority";
import { supersedePending } from "./_eventBroadcastControl";
import { allocateSessionCommandSequence } from "./_eventBroadcastInputs";
import { sanitizeEventMediaCommandInput } from "./_eventMediaControl";
import type { Doc, Id } from "./_generated/dataModel";
import type { DatabaseReader, DatabaseWriter } from "./_generated/server";
import { getLatestEventMediaProgram, getOpenEventMediaSession, recordEventMediaAuditEvent } from "./events.program";

export async function resolveEventMediaCommandTargets(
  db: DatabaseReader,
  program: Doc<"eventMediaPrograms">,
  command: ReturnType<typeof sanitizeEventMediaCommandInput>,
) {
  const [source, scene, output] = await Promise.all([
    command.targetSourceKey === undefined
      ? Promise.resolve(null)
      : db
          .query("eventMediaSources")
          .withIndex("by_programId_key", (query) =>
            query.eq("programId", program._id).eq("key", command.targetSourceKey ?? ""),
          )
          .unique(),
    command.targetSceneKey === undefined
      ? Promise.resolve(null)
      : db
          .query("eventMediaScenes")
          .withIndex("by_programId_key", (query) =>
            query.eq("programId", program._id).eq("key", command.targetSceneKey ?? ""),
          )
          .unique(),
    command.targetOutputKey === undefined
      ? Promise.resolve(null)
      : db
          .query("eventMediaOutputs")
          .withIndex("by_programId_key", (query) =>
            query.eq("programId", program._id).eq("key", command.targetOutputKey ?? ""),
          )
          .unique(),
  ]);

  if (command.targetSourceKey !== undefined && source === null) {
    throw new Error("Event media source was not found.");
  }

  if (command.targetSceneKey !== undefined && scene === null) {
    throw new Error("Event media scene was not found.");
  }

  if (command.targetOutputKey !== undefined && output === null) {
    throw new Error("Event media output was not found.");
  }

  return { source, scene, output };
}

export async function insertEventMediaCommand(
  db: DatabaseWriter,
  input: {
    program: Doc<"eventMediaPrograms">;
    commandType: "start_program" | "stop_program";
    sessionId: Id<"eventMediaSessions">;
    outputId?: Id<"eventMediaOutputs">;
    actor?: AuthSubject;
    actorSurface?: "web" | "discord" | "worker" | "system";
    idempotencyKey: string;
    availableAt?: number;
    note?: string;
    now: number;
  },
): Promise<Id<"eventMediaCommands">> {
  return db.insert("eventMediaCommands", {
    programId: input.program._id,
    eventId: input.program.eventId,
    sessionId: input.sessionId,
    sequence: await allocateSessionCommandSequence(db, input.sessionId),
    commandType: input.commandType,
    status: "queued",
    ...(input.actor === undefined ? {} : { actor: input.actor }),
    actorSurface: input.actorSurface ?? "web",
    ...(input.outputId === undefined ? {} : { targetOutputId: input.outputId }),
    publicFallbackLinks: [],
    ...(input.note === undefined ? {} : { note: input.note }),
    idempotencyKey: input.idempotencyKey,
    availableAt: input.availableAt ?? input.now,
    createdAt: input.now,
    updatedAt: input.now,
  });
}

export async function settleEventMediaSessionCommands(
  db: DatabaseWriter,
  input: {
    sessionId: Id<"eventMediaSessions">;
    commandTypes: Array<"start_program" | "stop_program">;
    status: "succeeded" | "failed" | "cancelled";
    errorSummary?: string;
    now: number;
  },
) {
  const pendingStatuses: Array<"queued" | "claimed"> = ["queued", "claimed"];
  const pendingCommands = await Promise.all(
    pendingStatuses.map((status) =>
      db
        .query("eventMediaCommands")
        .withIndex("by_sessionId_status_createdAt", (query) =>
          query.eq("sessionId", input.sessionId).eq("status", status),
        )
        .take(50),
    ),
  );
  const targetTypes = new Set(input.commandTypes);

  await Promise.all(
    pendingCommands
      .flat()
      .filter((command) => targetTypes.has(command.commandType as "start_program" | "stop_program"))
      .map((command) =>
        db.patch(command._id, {
          status: input.status,
          ...(input.errorSummary === undefined ? {} : { errorSummary: input.errorSummary }),
          completedAt: input.now,
          updatedAt: input.now,
        }),
      ),
  );
}

export async function settleEventMediaForCancellation(
  db: DatabaseWriter,
  event: Doc<"events">,
  actor: AuthSubject | undefined,
  now: number,
) {
  const program = await getLatestEventMediaProgram(db, event._id);
  if (program === null) return;

  const session = await getOpenEventMediaSession(db, program);
  if (session === null) {
    const [readyOutputs, activeOutputs] = await Promise.all([
      db
        .query("eventMediaOutputs")
        .withIndex("by_programId_state", (query) => query.eq("programId", program._id).eq("state", "ready"))
        .take(50),
      db
        .query("eventMediaOutputs")
        .withIndex("by_programId_state", (query) => query.eq("programId", program._id).eq("state", "active"))
        .take(50),
    ]);
    await Promise.all([
      ...readyOutputs.map((output) => db.patch(output._id, { state: "disabled", updatedAt: now })),
      ...activeOutputs.map((output) => db.patch(output._id, { state: "disabled", updatedAt: now })),
      db.patch(program._id, {
        state: "ended",
        currentOutputId: undefined,
        publicLinks: [],
        updatedAt: now,
      }),
    ]);
    return;
  }

  const claimedStarts = await db
    .query("eventMediaCommands")
    .withIndex("by_sessionId_status_createdAt", (query) => query.eq("sessionId", session._id).eq("status", "claimed"))
    .filter((query) => query.eq(query.field("commandType"), "start_program"))
    .take(1);
  await settleEventMediaSessionCommands(db, {
    sessionId: session._id,
    commandTypes: ["start_program"],
    status: "cancelled",
    errorSummary: "Event cancelled before media startup completed.",
    now,
  });

  if (session.status === "scheduled" && claimedStarts.length === 0) {
    await Promise.all([
      db.patch(session._id, {
        status: "ended",
        workerTaskStatus: "stopped",
        stoppedAt: now,
        updatedAt: now,
      }),
      db.patch(program._id, {
        state: "ended",
        activeSessionId: undefined,
        publicLinks: [],
        updatedAt: now,
      }),
    ]);
    await recordEventMediaAuditEvent(db, {
      programId: program._id,
      eventId: event._id,
      sessionId: session._id,
      actor,
      actorSurface: actor ? "web" : "system",
      action: "worker_schedule_cancelled_with_event",
      publicSummary: "Event media worker schedule cancelled with the event.",
      createdAt: now,
    });
    return;
  }

  if (session.status !== "stopping") {
    return requestCancellationStop(db, event, actor, program, session, claimedStarts.length > 0, now);
  }

  if (program.publicLinks.length > 0) {
    await db.patch(program._id, { publicLinks: [], updatedAt: now });
  }
}

export async function reconcileEventMediaScheduleChange(
  db: DatabaseWriter,
  event: Doc<"events">,
  startAt: number | undefined,
  actor: AuthSubject | undefined,
  now: number,
) {
  if (startAt === undefined) return settleEventMediaForCancellation(db, event, actor, now);
  if (event.startAt === undefined) return;
  const program = await getLatestEventMediaProgram(db, event._id);
  if (!program) return;
  const session = await getOpenEventMediaSession(db, program);
  if (session?.status !== "scheduled") return;
  const startCommand = await db
    .query("eventMediaCommands")
    .withIndex("by_sessionId_status_createdAt", (q) => q.eq("sessionId", session._id).eq("status", "queued"))
    .filter((q) => q.eq(q.field("commandType"), "start_program"))
    .first();
  if (!startCommand || session.scheduledStartAt === undefined || session.readyDeadlineAt === undefined) {
    return settleEventMediaForCancellation(db, event, actor, now);
  }
  const delta = startAt - event.startAt;
  await Promise.all([
    db.patch(session._id, {
      scheduledStartAt: session.scheduledStartAt + delta,
      readyDeadlineAt: session.readyDeadlineAt + delta,
      updatedAt: now,
    }),
    db.patch(startCommand._id, {
      availableAt: (startCommand.availableAt ?? session.scheduledStartAt) + delta,
      updatedAt: now,
    }),
  ]);
}

async function requestCancellationStop(
  db: DatabaseWriter,
  event: Doc<"events">,
  actor: AuthSubject | undefined,
  program: Doc<"eventMediaPrograms">,
  session: Doc<"eventMediaSessions">,
  hasClaimedStart: boolean,
  now: number,
) {
  await supersedePending(db, session);
  await Promise.all([
    db.patch(session._id, {
      status: "stopping",
      workerTaskStatus: session.workerTaskStatus === "failed" ? "failed" : "stopping",
      pendingControlCommandId: undefined,
      stopRequestedAt: now,
      updatedAt: now,
    }),
    db.patch(program._id, {
      state: "stopping",
      activeSessionId: session._id,
      publicLinks: [],
      updatedAt: now,
    }),
  ]);
  if (hasClaimedStart && session.workerTaskId === undefined && session.epoch === undefined) {
    return;
  }

  const commandId = await insertEventMediaCommand(db, {
    program,
    commandType: "stop_program",
    sessionId: session._id,
    outputId: session.outputId,
    actor,
    actorSurface: actor ? "web" : "system",
    idempotencyKey: `cancel-stop:${session._id}:${now}`,
    note: "Stop the event media worker because the event was cancelled.",
    now,
  });
  await recordEventMediaAuditEvent(db, {
    programId: program._id,
    eventId: event._id,
    sessionId: session._id,
    commandId,
    actor,
    actorSurface: actor ? "web" : "system",
    action: "worker_stop_requested_for_cancelled_event",
    publicSummary: "Event media worker stop requested with event cancellation.",
    createdAt: now,
  });
}
