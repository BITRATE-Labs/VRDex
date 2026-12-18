import { resolveWorkerAllocation, validateMeasuredSnapshot } from "../workers/restream/broadcast-capacity.mjs";
import { parseMediaSettings, resolveDestinationProfile } from "../workers/restream/broadcast-profiles.mjs";
import { validateAllocationSnapshot } from "../workers/restream/worker-allocation.mjs";
import {
  EVENT_MEDIA_WORKER_READY_LEAD_MS,
  EVENT_MEDIA_WORKER_START_LEAD_MS,
  sanitizeEventMediaWorkerArtifactLinks,
  sanitizeEventMediaWorkerSchedule,
} from "./_eventMediaControl";
import { eventOutputIsAuthorized } from "./_eventOutputSetup";
import { eventPathForRecord } from "./_eventPaths";
import type { Doc } from "./_generated/dataModel";
import { mutation, type MutationCtx } from "./_generated/server";
import { getMediaManageableEventBySlug, requireAuthenticatedSubject } from "./events.access";
import { insertEventMediaCommand } from "./events.commands";
import { BROADCAST_PRE_SHOW_LEAD_MS, eventMediaWorkerScheduleArgs, optionalTrimmedText } from "./events.inputs";
import {
  getLatestEventMediaProgram,
  getOpenEventMediaSession,
  getReadyEventMediaOutput,
  recordEventMediaAuditEvent,
} from "./events.program";
import { type Infer, v } from "convex/values";

type WorkerScheduleInput = Infer<ReturnType<typeof workerScheduleValidator>>;

function workerSchedule(args: WorkerScheduleInput, event: Doc<"events">, now: number) {
  const explicitTimes = args.scheduledStartAt !== undefined || args.readyDeadlineAt !== undefined;
  if (args.startImmediately && explicitTimes) {
    throw new Error("Immediate start cannot include scheduled start or ready deadline fields.");
  }
  if (args.schedulePreShow && (args.startImmediately || explicitTimes)) {
    throw new Error("A pre-show uses the event start time.");
  }
  const preShowStartAt = args.schedulePreShow ? (event.startAt ?? now) - BROADCAST_PRE_SHOW_LEAD_MS : undefined;
  if (preShowStartAt !== undefined && preShowStartAt <= now) {
    throw new Error("The pre-show time has passed. Start the broadcast now.");
  }
  // Operator starts/recovery use server time and the same three-minute startup
  // allowance as T-5 -> T-2 scheduling, independent of the event calendar end.
  const startupAllowanceMs = EVENT_MEDIA_WORKER_START_LEAD_MS - EVENT_MEDIA_WORKER_READY_LEAD_MS;
  return args.startImmediately
    ? { scheduledStartAt: now, readyDeadlineAt: now + startupAllowanceMs }
    : sanitizeEventMediaWorkerSchedule({
        eventStartAt: event.startAt ?? now,
        scheduledStartAt: preShowStartAt ?? args.scheduledStartAt,
        readyDeadlineAt: preShowStartAt === undefined ? args.readyDeadlineAt : preShowStartAt + startupAllowanceMs,
      });
}

function workerTaskFields(args: WorkerScheduleInput) {
  const workerRuntime = optionalTrimmedText(args.workerRuntime, "Worker runtime", 80);
  const workerTaskDefinitionArn = optionalTrimmedText(args.workerTaskDefinitionArn, "Worker task definition ARN", 512);
  const workerTaskId = optionalTrimmedText(args.workerTaskId, "Worker task id", 512);
  const workerTaskStatusReason = optionalTrimmedText(args.workerTaskStatusReason, "Worker task status reason", 500);
  const artifactLinks = sanitizeEventMediaWorkerArtifactLinks(args.artifactLinks);
  return {
    ...(workerRuntime === undefined ? {} : { workerRuntime }),
    workerProvider: args.workerProvider ?? "aws_ecs",
    ...(workerTaskDefinitionArn === undefined ? {} : { workerTaskDefinitionArn }),
    ...(workerTaskId === undefined ? {} : { workerTaskId }),
    workerTaskStatus: args.workerTaskStatus ?? "queued",
    ...(workerTaskStatusReason === undefined ? {} : { workerTaskStatusReason }),
    artifactLinks,
  };
}

async function reschedulableSession(
  ctx: MutationCtx,
  program: Doc<"eventMediaPrograms">,
  output: Doc<"eventMediaOutputs">,
) {
  for (const status of ["ended", "error"] as const) {
    const cleaning = await ctx.db
      .query("eventMediaSessions")
      .withIndex("by_programId_status", (q) => q.eq("programId", program._id).eq("status", status))
      .filter((q) =>
        q.and(q.neq(q.field("connectionTest"), undefined), q.eq(q.field("workerTaskCleanupPending"), true)),
      )
      .first();
    if (cleaning) throw Error("The stream test is still cleaning up.");
  }
  const openSession = await getOpenEventMediaSession(ctx.db, program);

  if (openSession !== null && openSession.status !== "scheduled") {
    throw new Error("An event media worker session is already active for this event.");
  }

  if (openSession !== null) {
    const claimedStartCommand = await ctx.db
      .query("eventMediaCommands")
      .withIndex("by_sessionId_status_createdAt", (query) =>
        query.eq("sessionId", openSession._id).eq("status", "claimed"),
      )
      .filter((query) => query.eq(query.field("commandType"), "start_program"))
      .first();
    if (claimedStartCommand !== null) {
      throw new Error("An event media worker start is already in progress.");
    }
  }

  if (openSession && openSession.outputId !== output._id) {
    throw new Error("An existing session cannot change its destination.");
  }
  return openSession;
}

async function allocateWorkerSession(
  ctx: MutationCtx,
  event: Doc<"events">,
  program: Doc<"eventMediaPrograms">,
  output: Doc<"eventMediaOutputs">,
  openSession: Doc<"eventMediaSessions"> | null,
  connectionTest: boolean,
  resolveAllocation: typeof resolveWorkerAllocation,
) {
  const mediaSettings = parseMediaSettings(openSession ? openSession.mediaSettings : program.mediaSettings);
  const configuredOutputs = await ctx.db
    .query("eventMediaOutputs")
    .withIndex("by_programId_key", (q) => q.eq("programId", program._id))
    .take(9);
  const destinationProfiles = configuredOutputs
    .filter(
      (o) =>
        o.eventId === event._id &&
        (o._id === output._id ||
          (!connectionTest && o.type === "external_rtmp" && o.twitchSetup && o.simulcastEnabled)) &&
        ["ready", "active"].includes(o.state) &&
        eventOutputIsAuthorized(event, o),
    )
    .map((o) => {
      const destination =
        o.managedConnection?.provider ?? (o.type === "vrcdn" ? ("vrcdn" as const) : ("twitch" as const));
      return {
        outputId: o._id,
        destination,
        profile: resolveDestinationProfile({ settings: mediaSettings, destination }),
      };
    });
  const frozenDestinations = openSession?.destinationProfiles ?? destinationProfiles;
  const allocation = openSession
    ? openSession.allocation
    : resolveAllocation({
        videoPreset: mediaSettings.videoPreset,
        audioBitrateKbps: mediaSettings.audioBitrateKbps,
        simulcastEnabled: frozenDestinations.some((d) => d.destination === "twitch"),
      });
  validateMeasuredSnapshot(
    validateAllocationSnapshot({
      mediaSettings,
      allocation,
      outputId: output._id,
      destinationProfiles: frozenDestinations,
    }),
    resolveAllocation,
  );
  return { mediaSettings, allocation, destinationProfiles };
}

/** Shared transaction seam. Tests use the same measured allocation and scheduling authority. */
export async function scheduleEventMediaWorkerInContext(
  ctx: MutationCtx,
  args: WorkerScheduleInput,
  resolveAllocation: typeof resolveWorkerAllocation = resolveWorkerAllocation,
  connectionTest = false,
) {
  const { subject, event, slug, program, output } = await schedulingTarget(ctx, args, connectionTest);
  const now = Date.now();
  const schedule = workerSchedule(args, event, now);
  const task = workerTaskFields(args);
  const openSession = await reschedulableSession(ctx, program, output);
  const { mediaSettings, destinationProfiles, allocation } = await allocateWorkerSession(
    ctx,
    event,
    program,
    output,
    openSession,
    connectionTest,
    resolveAllocation,
  );
  const sessionRecord = {
    allocation,
    programId: program._id,
    eventId: event._id,
    outputId: output._id,
    mediaSettings,
    controlProtocolVersion: 2 as const,
    committedIntent: openSession?.committedIntent ?? { kind: "automatic" as const },
    intentSequence: openSession?.intentSequence ?? 0,
    destinationProfiles: openSession?.destinationProfiles ?? destinationProfiles,
    status: "scheduled" as const,
    ...task,
    scheduledStartAt: schedule.scheduledStartAt,
    readyDeadlineAt: schedule.readyDeadlineAt,
    updatedAt: now,
  };
  const sessionId =
    openSession === null
      ? await ctx.db.insert("eventMediaSessions", { ...sessionRecord, createdAt: now })
      : openSession._id;

  if (openSession !== null) {
    await ctx.db.patch(openSession._id, sessionRecord);
    const queuedStartCommand = await ctx.db
      .query("eventMediaCommands")
      .withIndex("by_sessionId_status_createdAt", (query) =>
        query.eq("sessionId", openSession._id).eq("status", "queued"),
      )
      .filter((query) => query.eq(query.field("commandType"), "start_program"))
      .first();

    if (queuedStartCommand !== null) {
      await ctx.db.patch(queuedStartCommand._id, {
        availableAt: schedule.scheduledStartAt,
        updatedAt: now,
      });
    }
  }

  const startCommandId =
    openSession === null
      ? await insertEventMediaCommand(ctx.db, {
          program,
          commandType: "start_program",
          sessionId,
          outputId: output._id,
          actor: subject,
          idempotencyKey: `start:${sessionId}`,
          availableAt: schedule.scheduledStartAt,
          note: "Start the event media worker at the scheduled start time.",
          now,
        })
      : undefined;

  await ctx.db.patch(program._id, {
    state: "ready",
    currentOutputId: output._id,
    activeSessionId: sessionId,
    publicLinks: output.playbackLinks,
    updatedAt: now,
  });

  await recordEventMediaAuditEvent(ctx.db, {
    programId: program._id,
    eventId: event._id,
    sessionId,
    ...(startCommandId === undefined ? {} : { commandId: startCommandId }),
    outputId: output._id,
    actor: subject,
    action: "worker_scheduled",
    publicSummary: "Event media worker scheduled.",
    privateSummary: `Scheduled start ${schedule.scheduledStartAt}; ready deadline ${schedule.readyDeadlineAt}.`,
    createdAt: now,
  });

  return {
    eventId: event._id,
    eventPath: await eventPathForRecord(ctx.db, event, slug),
    programId: program._id,
    outputId: output._id,
    sessionId,
    status: "scheduled" as const,
    workerTaskStatus: sessionRecord.workerTaskStatus,
    scheduledStartAt: schedule.scheduledStartAt,
    readyDeadlineAt: schedule.readyDeadlineAt,
    ...(startCommandId === undefined ? {} : { startCommandId }),
  };
}

function workerScheduleValidator() {
  return v.object(eventMediaWorkerScheduleArgs);
}

/** Bind capacity authority at construction; public callers cannot override it. */
export function createScheduleEventMediaWorker(resolveAllocation: typeof resolveWorkerAllocation) {
  return mutation({
    args: eventMediaWorkerScheduleArgs,
    handler: (ctx, args) => scheduleEventMediaWorkerInContext(ctx, args, resolveAllocation),
  });
}

export const scheduleEventMediaWorker = createScheduleEventMediaWorker(resolveWorkerAllocation);

async function schedulingTarget(ctx: MutationCtx, args: WorkerScheduleInput, connectionTest: boolean) {
  const subject = await requireAuthenticatedSubject(ctx);
  const { event, slug } = await getMediaManageableEventBySlug(ctx, args.currentSlug, subject);
  if (event.eventStatus !== "scheduled") {
    throw new Error("A cancelled event cannot schedule a media worker.");
  }
  const program = await getLatestEventMediaProgram(ctx.db, event._id);

  if (program === null) {
    throw new Error("Configure a ready event media output before scheduling a worker.");
  }

  const outputKey = optionalTrimmedText(args.outputKey, "Output key", 64)?.toLowerCase();
  const output = await getReadyEventMediaOutput(ctx.db, program, outputKey);
  if (!connectionTest && (event.startAt === undefined || event.scheduleKind === "date_only"))
    throw new Error("Set an event time before scheduling a media worker.");

  return { subject, event, slug, program, output };
}
