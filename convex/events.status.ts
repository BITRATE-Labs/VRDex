import type { ObjectType } from "convex/values";
import {
  optionalPositiveTimestamp,
  optionalTrimmedText,
  type eventMediaWorkerTaskStatusArgs,
  type eventMediaWorkerBridgeTaskStatusArgs,
} from "./events.inputs";
import { parseMediaSettings } from "../workers/restream/broadcast-profiles.mjs";
import { sanitizeEventMediaWorkerArtifactLinks } from "./_eventMediaControl";
import { eventOutputIsAuthorized } from "./_eventOutputSetup";
import type { Doc, Id } from "./_generated/dataModel";
import type { DatabaseReader, DatabaseWriter } from "./_generated/server";
import { insertEventMediaCommand, settleEventMediaSessionCommands } from "./events.commands";
import { recordEventMediaAuditEvent } from "./events.program";

export function workerSessionStatus(session: Doc<"eventMediaSessions">) {
  return {
    resumeSource: session.resumeSource,
    committedIntent: session.committedIntent,
    intentSequence: session.intentSequence,
    pendingControlCommandId: session.pendingControlCommandId,
    mediaSettings: parseMediaSettings(session.mediaSettings),
    controlProtocolVersion: session.controlProtocolVersion,
    destinationProfiles: session.destinationProfiles ?? [],
    allocation: session.allocation,
    connectionTest: session.connectionTest,
    currentSourceId: session.currentSourceId,
    programObservedAt: session.programObservedAt,
    observedSourceRevision: session.observedSourceRevision,
    observedSlotKey: session.observedSlotKey,
    observedOutputMs: session.observedOutputMs,
    lastAcknowledgedSequence: session.lastAcknowledgedSequence,
    epoch: session.epoch,
    launchProtocol: session.launchProtocol,
    launchAttemptedAt: session.launchAttemptedAt,
    dispatchId: session.dispatchId,
    dispatchStopConfirmedAt: session.dispatchStopConfirmedAt,
    workerTaskCleanupPending: session.workerTaskCleanupPending,
    broadcastMode: session.broadcastMode,
    runtimeDeadlineAt: session.runtimeDeadlineAt,
    sessionId: session._id,
    status: session.status,
    ...(session.outputId === undefined ? {} : { outputId: session.outputId }),
    ...workerIdentity(session),
    artifactLinks: session.artifactLinks ?? [],
    outputHealth: session.outputHealth ?? [],
    outputHealthObservedAt: session.outputHealthObservedAt,
    ...(session.leaseExpiresAt === undefined ? {} : { leaseExpiresAt: session.leaseExpiresAt }),
    ...(session.readyDeadlineAt === undefined ? {} : { readyDeadlineAt: session.readyDeadlineAt }),
    ...(session.scheduledStartAt === undefined ? {} : { scheduledStartAt: session.scheduledStartAt }),
    ...(session.startedAt === undefined ? {} : { startedAt: session.startedAt }),
    ...(session.stopRequestedAt === undefined ? {} : { stopRequestedAt: session.stopRequestedAt }),
    ...(session.stoppedAt === undefined ? {} : { stoppedAt: session.stoppedAt }),
    ...(session.health === undefined ? {} : { health: session.health }),
    updatedAt: session.updatedAt,
  };
}

function workerCommandOutput(output: Doc<"eventMediaOutputs"> | null) {
  if (output === null) {
    return undefined;
  }

  return {
    outputId: output._id,
    key: output.key,
    type: output.type,
    state: output.state,
    label: output.label,
    playbackLinks: output.playbackLinks,
    ...(output.credential?.secretRef === undefined ? {} : { credentialRef: output.credential.secretRef }),
  };
}

export function isWorkerCommandType(
  commandType: Doc<"eventMediaCommands">["commandType"],
): commandType is "start_program" | "stop_program" {
  return commandType === "start_program" || commandType === "stop_program";
}

export async function createWorkerBridgeCommandPayload(db: DatabaseReader, command: Doc<"eventMediaCommands">) {
  if (command.sessionId === undefined || !isWorkerCommandType(command.commandType)) {
    return null;
  }

  const session = await db.get(command.sessionId);

  if (session === null) {
    return null;
  }

  const [program, output] = await Promise.all([
    db.get(session.programId),
    session.outputId === undefined ? Promise.resolve(null) : db.get(session.outputId),
  ]);

  if (program === null) {
    return null;
  }

  const event = await db.get(command.eventId);
  if (command.commandType === "start_program" && (!event || !output || !eventOutputIsAuthorized(event, output)))
    return null;

  return {
    commandId: command._id,
    commandType: command.commandType,
    createdAt: command.createdAt,
    ...(command.targetOutputId === undefined ? {} : { targetOutputId: command.targetOutputId }),
    eventId: command.eventId,
    program: {
      programId: program._id,
      state: program.state,
      publicLinks: program.publicLinks,
    },
    session: workerSessionStatus(session),
    optionalOutputs: (
      await db
        .query("eventMediaOutputs")
        .withIndex("by_programId_key", (q) => q.eq("programId", program._id))
        .take(9)
    )
      .filter(
        (o) =>
          o._id !== session.outputId &&
          o.eventId === command.eventId &&
          (session.destinationProfiles
            ? session.destinationProfiles.some((d) => d.outputId === o._id)
            : o.simulcastEnabled === true) &&
          event &&
          eventOutputIsAuthorized(event, o) &&
          o.type === "external_rtmp" &&
          o.twitchSetup &&
          ["ready", "active"].includes(o.state),
      )
      .map((o) => workerCommandOutput(o)),
    ...(workerCommandOutput(output) === undefined ? {} : { output: workerCommandOutput(output) }),
  };
}

type WorkerStatusUpdate = {
  workerId?: string;
  session: Doc<"eventMediaSessions">;
  program: Doc<"eventMediaPrograms">;
  commandId?: Id<"eventMediaCommands">;
  status?: Doc<"eventMediaSessions">["status"];
  workerRuntime?: string;
  workerProvider?: "aws_ecs";
  workerTaskDefinitionArn?: string;
  workerTaskId?: string;
  workerTaskStatus?: "queued" | "starting" | "running" | "stopping" | "stopped" | "failed";
  workerTaskStatusReason?: string;
  leaseExpiresAt?: number;
  health?: {
    outputBitrateKbps?: number;
    audioPresent?: boolean;
    droppedSegmentCount?: number;
    commandFailureCount?: number;
  };
  artifactLinks?: ReturnType<typeof sanitizeEventMediaWorkerArtifactLinks>;
  now: number;
};
type SessionStatus = Doc<"eventMediaSessions">["status"];

function effectiveWorkerStatus(input: WorkerStatusUpdate) {
  const requestedStatus = input.status ?? input.session.status;
  const cancellationPending =
    input.session.stopRequestedAt !== undefined && !["ended", "error"].includes(requestedStatus);
  const status = cancellationPending ? "stopping" : requestedStatus;
  const workerTaskStatus =
    cancellationPending && input.workerTaskStatus !== "stopped" && input.workerTaskStatus !== "failed"
      ? "stopping"
      : input.workerTaskStatus;
  const shouldSetStartedAt =
    input.session.startedAt === undefined && ["starting", "live", "hold", "fallback"].includes(status);
  const shouldSetStoppedAt = input.session.stoppedAt === undefined && ["ended", "error"].includes(status);
  return { status, workerTaskStatus, cancellationPending, shouldSetStartedAt, shouldSetStoppedAt };
}

function heartbeatPatch(input: WorkerStatusUpdate) {
  return {
    ...(input.health === undefined
      ? {}
      : {
          health: {
            lastHeartbeatAt: input.now,
            ...(input.health.outputBitrateKbps === undefined
              ? {}
              : { outputBitrateKbps: input.health.outputBitrateKbps }),
            ...(input.health.audioPresent === undefined ? {} : { audioPresent: input.health.audioPresent }),
            ...(input.health.droppedSegmentCount === undefined
              ? {}
              : { droppedSegmentCount: input.health.droppedSegmentCount }),
            ...(input.health.commandFailureCount === undefined
              ? {}
              : { commandFailureCount: input.health.commandFailureCount }),
          },
        }),
  };
}

async function patchWorkerSession(
  db: DatabaseWriter,
  input: WorkerStatusUpdate,
  { status, workerTaskStatus, shouldSetStartedAt, shouldSetStoppedAt }: ReturnType<typeof effectiveWorkerStatus>,
) {
  await db.patch(input.session._id, {
    status,
    ...(input.workerId === undefined ? {} : { workerId: input.workerId }),
    ...(input.workerRuntime === undefined ? {} : { workerRuntime: input.workerRuntime }),
    ...(input.workerProvider === undefined ? {} : { workerProvider: input.workerProvider }),
    ...(input.workerTaskDefinitionArn === undefined ? {} : { workerTaskDefinitionArn: input.workerTaskDefinitionArn }),
    ...(input.workerTaskId === undefined ? {} : { workerTaskId: input.workerTaskId }),
    ...(workerTaskStatus === undefined ? {} : { workerTaskStatus }),
    ...(input.workerTaskStatusReason === undefined ? {} : { workerTaskStatusReason: input.workerTaskStatusReason }),
    ...(input.leaseExpiresAt === undefined ? {} : { leaseExpiresAt: input.leaseExpiresAt }),
    ...(input.artifactLinks === undefined ? {} : { artifactLinks: input.artifactLinks }),
    ...heartbeatPatch(input),
    ...(shouldSetStartedAt ? { startedAt: input.now } : {}),
    ...(shouldSetStoppedAt ? { stoppedAt: input.now } : {}),
    updatedAt: input.now,
  });
}

async function patchOwnedProgram(db: DatabaseWriter, input: WorkerStatusUpdate, status: SessionStatus) {
  if (
    status === "starting" ||
    status === "live" ||
    status === "hold" ||
    status === "fallback" ||
    status === "stopping" ||
    status === "ended" ||
    status === "error"
  ) {
    await db.patch(input.program._id, {
      state: status,
      activeSessionId: ["ended", "error"].includes(status) ? undefined : input.session._id,
      updatedAt: input.now,
    });
  }
}

async function stopCancelledWorker(db: DatabaseWriter, input: WorkerStatusUpdate) {
  const pendingStops = await Promise.all(
    (["queued", "claimed"] as const).map((commandStatus) =>
      db
        .query("eventMediaCommands")
        .withIndex("by_sessionId_status_createdAt", (query) =>
          query.eq("sessionId", input.session._id).eq("status", commandStatus),
        )
        .filter((query) => query.eq(query.field("commandType"), "stop_program"))
        .first(),
    ),
  );
  if (pendingStops.every((command) => command === null)) {
    const commandId = await insertEventMediaCommand(db, {
      program: input.program,
      commandType: "stop_program",
      sessionId: input.session._id,
      outputId: input.session.outputId,
      actorSurface: "worker",
      idempotencyKey: `cancel-stop:${input.session._id}:${input.session.stopRequestedAt}`,
      note: "Stop the event media worker because the event was cancelled.",
      now: input.now,
    });
    await recordEventMediaAuditEvent(db, {
      programId: input.program._id,
      eventId: input.session.eventId,
      sessionId: input.session._id,
      commandId,
      actorSurface: "worker",
      action: "worker_stop_requested_for_cancelled_event",
      publicSummary: "Event media worker stop requested with event cancellation.",
      createdAt: input.now,
    });
  }
}

async function reconcilePublishedOutput(db: DatabaseWriter, input: WorkerStatusUpdate, status: SessionStatus) {
  if (status === "live" && input.session.outputId !== undefined) {
    const output = await db.get(input.session.outputId);

    if (output !== null) {
      await Promise.all([
        db.patch(output._id, { state: "active", updatedAt: input.now }),
        db.patch(input.program._id, {
          currentOutputId: output._id,
          publicLinks: output.playbackLinks,
          updatedAt: input.now,
        }),
        settleEventMediaSessionCommands(db, {
          sessionId: input.session._id,
          commandTypes: ["start_program"],
          status: "succeeded",
          now: input.now,
        }),
      ]);
    }
  }

  if (["ended", "error"].includes(status) && input.session.outputId !== undefined) {
    await releaseActiveOutput(db, input.session.outputId, input.now);
  }
}

export async function applyEventMediaWorkerTaskStatus(db: DatabaseWriter, input: WorkerStatusUpdate) {
  if (input.session.epoch !== undefined) {
    throw new Error("Fenced event media sessions require eventMediaWorker mutations.");
  }
  const effective = effectiveWorkerStatus(input);
  const { status, cancellationPending } = effective;
  await patchWorkerSession(db, input, effective);

  // Process cleanup may outlive publication ownership. Only the currently
  // selected session can update shared program/destination presentation.
  const ownsPublication = input.program.activeSessionId === input.session._id;
  if (ownsPublication) await patchOwnedProgram(db, input, status);

  const workerTaskId = input.workerTaskId ?? input.session.workerTaskId;
  if (cancellationPending && workerTaskId !== undefined) {
    await stopCancelledWorker(db, input);
  }

  if (ownsPublication) await reconcilePublishedOutput(db, input, status);

  if (["ended", "error"].includes(status)) {
    await settleEventMediaSessionCommands(db, {
      sessionId: input.session._id,
      commandTypes: ["start_program", "stop_program"],
      status: status === "error" ? "failed" : "succeeded",
      ...(status === "error" ? { errorSummary: input.workerTaskStatusReason ?? "Worker ended with an error." } : {}),
      now: input.now,
    });
  }

  if (input.commandId !== undefined) {
    const command = await db.get(input.commandId);

    if (command !== null && command.status === "claimed" && status === "stopping") {
      await db.patch(command._id, { status: "succeeded", completedAt: input.now, updatedAt: input.now });
    }
  }

  return status;
}

function workerIdentity(session: Doc<"eventMediaSessions">) {
  return {
    ...(session.workerId === undefined ? {} : { workerId: session.workerId }),
    ...(session.workerRuntime === undefined ? {} : { workerRuntime: session.workerRuntime }),
    ...(session.workerProvider === undefined ? {} : { workerProvider: session.workerProvider }),
    ...(session.workerTaskDefinitionArn === undefined
      ? {}
      : { workerTaskDefinitionArn: session.workerTaskDefinitionArn }),
    ...(session.workerTaskId === undefined ? {} : { workerTaskId: session.workerTaskId }),
    ...(session.workerTaskStatus === undefined ? {} : { workerTaskStatus: session.workerTaskStatus }),
    ...(session.workerTaskStatusReason === undefined ? {} : { workerTaskStatusReason: session.workerTaskStatusReason }),
  };
}

export async function releaseActiveOutput(db: DatabaseWriter, outputId: Id<"eventMediaOutputs">, now: number) {
  const output = await db.get(outputId);
  if (output !== null && output.state === "active") {
    await db.patch(output._id, { state: "ready", updatedAt: now });
  }
}

export function workerTaskPatch(
  args: ObjectType<typeof eventMediaWorkerTaskStatusArgs> | ObjectType<typeof eventMediaWorkerBridgeTaskStatusArgs>,
) {
  const workerRuntime = optionalTrimmedText(args.workerRuntime, "Worker runtime", 80);
  const workerTaskDefinitionArn = optionalTrimmedText(args.workerTaskDefinitionArn, "Worker task definition ARN", 512);
  const workerTaskId = optionalTrimmedText(args.workerTaskId, "Worker task id", 512);
  const workerTaskStatusReason = optionalTrimmedText(args.workerTaskStatusReason, "Worker task status reason", 500);
  const leaseExpiresAt = optionalPositiveTimestamp(args.leaseExpiresAt, "Worker lease expiration");
  const artifactLinks =
    args.artifactLinks === undefined ? undefined : sanitizeEventMediaWorkerArtifactLinks(args.artifactLinks);
  return {
    ...(workerRuntime === undefined ? {} : { workerRuntime }),
    ...(args.workerProvider === undefined ? {} : { workerProvider: args.workerProvider }),
    ...(workerTaskDefinitionArn === undefined ? {} : { workerTaskDefinitionArn }),
    ...(workerTaskId === undefined ? {} : { workerTaskId }),
    ...(args.workerTaskStatus === undefined ? {} : { workerTaskStatus: args.workerTaskStatus }),
    ...(workerTaskStatusReason === undefined ? {} : { workerTaskStatusReason }),
    ...(leaseExpiresAt === undefined ? {} : { leaseExpiresAt }),
    ...(args.health === undefined ? {} : { health: args.health }),
    ...(artifactLinks === undefined ? {} : { artifactLinks }),
  };
}
