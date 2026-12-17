import { parseMediaSettings } from "../workers/restream/broadcast-profiles.mjs";
import { canManageEventMedia } from "./_eventBroadcastAuthority";
import {
  admitControlOperation,
  cancelControlOperation,
  findControlRequest,
  isControl,
  openingGoTarget,
  recordControlRequest,
  resolveControlTarget,
} from "./_eventBroadcastControl";
import { allocateSessionCommandSequence } from "./_eventBroadcastInputs";
import { projectSessionResources } from "./_eventBroadcastResources";
import {
  broadcastInputPublicUrl,
  eventMediaSourceBroadcastInput,
  eventMediaSourceProjectionAvailable,
  listUsableEventMediaSources,
} from "./_eventBroadcastSources";
import { sanitizeEventMediaCommandInput } from "./_eventMediaControl";
import { findEventOperationSlots } from "./_eventOperations";
import { eventOutputIsAuthorized, listTwitchOutputAccounts } from "./_eventOutputSetup";
import { eventPathForRecord } from "./_eventPaths";
import type { Doc } from "./_generated/dataModel";
import { mutation, query, type DatabaseReader } from "./_generated/server";
import { requireUser } from "./_identity";
import { getBrowserAdminMode } from "./adminMode";
import {
  getMediaManageableEventBySlug,
  getOperationsReadableEventBySlug,
  requireAuthenticatedSubject,
} from "./events.access";
import { resolveEventMediaCommandTargets } from "./events.commands";
import { BROADCAST_PRE_SHOW_LEAD_MS, eventMediaCommandArgs } from "./events.inputs";
import {
  eventOutputConfigurationLocked,
  requireManagedProgram,
  getLatestEventMediaProgram,
  getOpenEventMediaSession,
  recordEventMediaAuditEvent,
} from "./events.program";
import { workerSessionStatus } from "./events.status";
import { v } from "convex/values";

function sourceStatusSummary(sources: Doc<"eventMediaSources">[]) {
  return sources.reduce(
    (summary, source) => ({
      ...summary,
      [source.state]: (summary[source.state] ?? 0) + 1,
    }),
    {} as Partial<Record<Doc<"eventMediaSources">["state"], number>>,
  );
}

function commandStatusSummary(commands: Doc<"eventMediaCommands">[]) {
  return commands.reduce(
    (summary, command) => ({
      ...summary,
      [command.status]: (summary[command.status] ?? 0) + 1,
    }),
    {} as Partial<Record<Doc<"eventMediaCommands">["status"], number>>,
  );
}

export const getNextEventMediaSource = query({
  args: { currentSlug: v.string() },
  returns: v.union(
    v.null(),
    v.object({ sourceId: v.id("eventMediaSources"), key: v.string(), label: v.string(), revision: v.number() }),
  ),
  handler: async (ctx, args) => {
    const subject = await requireAuthenticatedSubject(ctx);
    const { event } = await getOperationsReadableEventBySlug(ctx, args.currentSlug, subject);
    const program = await getLatestEventMediaProgram(ctx.db, event._id);
    if (!program) return null;
    const session = await getOpenEventMediaSession(ctx.db, program);
    if (
      !session ||
      session.controlProtocolVersion !== 2 ||
      session.stopRequestedAt !== undefined ||
      ["stopping", "ended", "error"].includes(session.status)
    )
      return null;
    try {
      const target = await resolveControlTarget(ctx.db, session, { type: "switch_next", publicFallbackLinks: [] });
      if (target.kind !== "source") return null;
      const source = await ctx.db.get(target.source.sourceId);
      return source
        ? { sourceId: source._id, key: source.key, label: source.label, revision: target.source.revision }
        : null;
    } catch {
      return null;
    }
  },
});

export const getEventMediaControlStatus = query({
  args: {
    currentSlug: v.string(),
    now: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const subject = await requireAuthenticatedSubject(ctx);
    const { event, slug } = await getOperationsReadableEventBySlug(ctx, args.currentSlug, subject);
    const { userId } = await requireUser(ctx);
    const canControl = await canManageEventMedia(
      ctx.db,
      event,
      subject,
      userId,
      Boolean(await getBrowserAdminMode(ctx, userId)),
    );
    const serverNow = Date.now();
    const program = await getLatestEventMediaProgram(ctx.db, event._id);
    const slots = await ctx.db
      .query("eventSlots")
      .withIndex("by_eventId_startAt", (query) => query.eq("eventId", event._id))
      .take(100);
    const slotState = {
      ...findEventOperationSlots(slots, args.now ?? Date.now()),
      preShowStartAt:
        canControl &&
        event.eventStatus === "scheduled" &&
        event.scheduleKind !== "date_only" &&
        event.startAt !== undefined
          ? event.startAt - BROADCAST_PRE_SHOW_LEAD_MS
          : undefined,
      lineupSlots: slots.map((slot) => ({ id: slot._id, label: slot.displayLabel, startAt: slot.startAt })),
    };

    if (program === null) {
      return {
        openingSource: undefined,
        twitchAccounts: canControl ? listTwitchOutputAccounts(event.communityProfileId) : [],
        eventTitle: event.title,
        serverNow,
        canControl,
        eventId: event._id,
        eventPath: await eventPathForRecord(ctx.db, event, slug),
        program: null,
        outputConfigurationLocked: false,
        sources: [],
        outputs: [],
        sessions: [],
        commands: [],
        queuedCommandCount: 0,
        operationReadiness: {
          hasMediaProgram: false,
          readyOutputCount: 0,
          activeOutputCount: 0,
          sourceStates: {},
          commandStates: {},
          openSessionCount: 0,
        },
        ...slotState,
      };
    }

    const [sources, outputs, sessions, commands, queuedCommands] = await Promise.all([
      listUsableEventMediaSources(ctx.db, program._id, 100),
      ctx.db
        .query("eventMediaOutputs")
        .withIndex("by_programId_key", (query) => query.eq("programId", program._id))
        .take(50),
      ctx.db
        .query("eventMediaSessions")
        .withIndex("by_programId_status", (query) => query.eq("programId", program._id))
        .take(50),
      ctx.db
        .query("eventMediaCommands")
        .withIndex("by_eventId_createdAt", (query) => query.eq("eventId", event._id))
        .order("desc")
        .take(50),
      ctx.db
        .query("eventMediaCommands")
        .withIndex("by_programId_status_createdAt", (query) =>
          query.eq("programId", program._id).eq("status", "queued"),
        )
        .take(100),
    ]);
    const programCommands = commands.filter((command) => command.programId === program._id);
    const activeSession = sessions.find((session) => session._id === program.activeSessionId);
    const opening = canControl && activeSession ? await openingGoTarget(ctx.db, activeSession, serverNow) : null;

    return {
      ...(opening
        ? {
            openingSource: {
              key: opening.source.key,
              revision: opening.source.revision ?? 1,
              expiresAt: opening.expiresAt,
            },
          }
        : {}),
      twitchAccounts: canControl ? listTwitchOutputAccounts(event.communityProfileId) : [],
      eventTitle: event.title,
      serverNow,
      canControl,
      eventId: event._id,
      eventPath: await eventPathForRecord(ctx.db, event, slug),
      outputConfigurationLocked: await eventOutputConfigurationLocked(ctx.db, program),
      program: {
        broadcastPolicy: program.broadcastPolicy,
        mediaSettings: parseMediaSettings(program.mediaSettings),
        currentSourceId: program.currentSourceId,
        programId: program._id,
        state: program.state,
        ...(program.currentOutputId === undefined ? {} : { currentOutputId: program.currentOutputId }),
        ...(program.activeSessionId === undefined ? {} : { activeSessionId: program.activeSessionId }),
        publicLinkCount: program.publicLinks.length,
        directFallbackLinkCount: program.directFallbackLinks.length,
        updatedAt: program.updatedAt,
      },
      sources: sources
        .sort((first, second) => first.position - second.position || first.key.localeCompare(second.key))
        .map((source) => {
          const input = eventMediaSourceBroadcastInput(source);
          return {
            sourceId: source._id,
            key: source.key,
            position: source.position,
            type: source.type,
            input,
            revision: source.revision ?? 1,
            assignedFromSourceId: source.assignedFromSourceId,
            assignable:
              !source.profileProjection &&
              !source.sourceProfileId &&
              !source.eventSlotId &&
              source.temporaryExpiresAt === undefined &&
              input !== undefined,
            editable:
              !source.profileProjection &&
              !source.sourceProfileId &&
              !source.eventSlotId &&
              source.state !== "disabled",
            publicUrl: input ? broadcastInputPublicUrl(input) : undefined,
            purpose: source.purpose,
            state: source.state,
            label: source.label,
            ...(source.eventSlotId === undefined ? {} : { eventSlotId: source.eventSlotId }),
            ...(source.sourceProfileId === undefined ? {} : { sourceProfileId: source.sourceProfileId }),
            hasPublicUrl: source.publicUrl !== undefined && source.projectionAvailable !== false,
            hasPrivateConfig: source.privateConfigRef !== undefined,
            updatedAt: source.updatedAt,
          };
        }),
      outputs: outputs
        .sort((first, second) => first.key.localeCompare(second.key))
        .map((output) => ({
          outputId: output._id,
          key: output.key,
          type: output.type,
          state: output.state,
          label: output.label,
          hasCredential: output.credential !== undefined,
          authorized: eventOutputIsAuthorized(event, output),
          simulcastEnabled: output.simulcastEnabled ?? false,
          twitchSetup: output.twitchSetup,
          playbackLinkCount: output.playbackLinks.length,
          ...(output.managedConnection ? { testState: output.managedConnection.testState } : {}),
          playbackLinks: eventOutputIsAuthorized(event, output) ? output.playbackLinks : [],
          updatedAt: output.updatedAt,
        })),
      sessions: await Promise.all(
        sessions
          .sort((first, second) => second.updatedAt - first.updatedAt)
          .map(async (session) => {
            const pending = session.pendingControlCommandId ? await ctx.db.get(session.pendingControlCommandId) : null;
            return {
              ...workerSessionStatus(session),
              resources: projectSessionResources(session, Date.now()),
              pendingOperation: pending
                ? {
                    commandId: pending._id,
                    sequence: pending.sequence,
                    target: pending.controlTarget,
                    phase: pending.controlPhase,
                    preparationExpiresAt: pending.preparationExpiresAt,
                  }
                : null,
            };
          }),
      ),
      commands: programCommands.map((command) => ({
        sessionId: command.sessionId,
        sequence: command.sequence,
        controlTarget: command.controlTarget,
        controlPhase: command.controlPhase,
        preparationExpiresAt: command.preparationExpiresAt,
        controlOutcome: command.controlOutcome,
        controlFailure: command.controlFailure,
        acknowledgedEpoch: command.acknowledgedEpoch,
        commandId: command._id,
        commandType: command.commandType,
        status: command.status,
        actorSurface: command.actorSurface,
        ...(command.actor?.displayName === undefined ? {} : { actorDisplayName: command.actor.displayName }),
        ...(command.targetSourceId === undefined ? {} : { targetSourceId: command.targetSourceId }),
        ...(command.targetSourceKey === undefined ? {} : { targetSourceKey: command.targetSourceKey }),
        ...(command.targetSceneId === undefined ? {} : { targetSceneId: command.targetSceneId }),
        ...(command.targetSceneKey === undefined ? {} : { targetSceneKey: command.targetSceneKey }),
        ...(command.targetOutputId === undefined ? {} : { targetOutputId: command.targetOutputId }),
        ...(command.targetOutputKey === undefined ? {} : { targetOutputKey: command.targetOutputKey }),
        fallbackLinkCount: command.publicFallbackLinks.length,
        ...(command.note === undefined ? {} : { note: command.note }),
        ...(command.errorSummary === undefined ? {} : { errorSummary: command.errorSummary }),
        createdAt: command.createdAt,
        updatedAt: command.updatedAt,
      })),
      queuedCommandCount: queuedCommands.length,
      operationReadiness: {
        hasMediaProgram: true,
        readyOutputCount: outputs.filter((output) => output.state === "ready").length,
        activeOutputCount: outputs.filter((output) => output.state === "active").length,
        sourceStates: sourceStatusSummary(sources),
        commandStates: commandStatusSummary(programCommands),
        openSessionCount: sessions.filter((session) =>
          ["scheduled", "starting", "live", "hold", "fallback", "stopping"].includes(session.status),
        ).length,
      },
      ...slotState,
    };
  },
});

export const queueEventMediaCommand = mutation({
  args: eventMediaCommandArgs,
  handler: async (ctx, args) => {
    const { subject, event, slug, program } = await requireManagedProgram(ctx, args.currentSlug);
    async function commandReceipt(receipt: Doc<"eventMediaCommands">) {
      return {
        eventId: event._id,
        eventPath: await eventPathForRecord(ctx.db, event, slug),
        programId: program._id,
        commandId: receipt._id,
        status: receipt.status,
        commandType: receipt.commandType,
      };
    }

    const command = sanitizeEventMediaCommandInput(args);

    requireQueueableCommand(command);

    const session = await getOpenEventMediaSession(ctx.db, program);
    if (session?.connectionTest) throw Error("Connection test session cannot accept source commands.");
    if (command.type === "preview_source") throw Error("Preview is local and cannot queue a worker command.");
    if (isControl(command.type)) {
      const { userId } = await requireUser(ctx);
      const activation = await getBrowserAdminMode(ctx, userId);
      const receipt = await admitControlOperation(
        ctx.db,
        event,
        session,
        subject,
        args.idempotencyKey,
        command,
        activation?._id,
      );
      return commandReceipt(receipt);
    }
    const requestScope = { eventId: event._id, _id: session?._id };
    const requestPayload = JSON.stringify(command);
    const retry = await findControlRequest(ctx.db, requestScope, subject, args.idempotencyKey, requestPayload);
    if (retry) {
      const receipt = (await ctx.db.get(retry.commandId))!;
      return commandReceipt(receipt);
    }
    const targets = await resolveEventMediaCommandTargets(ctx.db, program, command);
    await validateCommandTarget(ctx.db, command, targets);
    const now = Date.now();
    const sequence = session === null ? undefined : await allocateSessionCommandSequence(ctx.db, session._id);
    const commandId = await ctx.db.insert("eventMediaCommands", {
      programId: program._id,
      eventId: event._id,
      ...(session === null ? {} : { sessionId: session._id, sequence }),
      commandType: command.type,
      status: "queued",
      actor: subject,
      actorSurface: "web",
      ...queuedCommandFields(command, targets),
      availableAt: now,
      createdAt: now,
      updatedAt: now,
    });

    await recordControlRequest(ctx.db, requestScope, subject, args.idempotencyKey, requestPayload, commandId);
    await recordEventMediaAuditEvent(ctx.db, {
      programId: program._id,
      eventId: event._id,
      commandId,
      ...(targets.source === null ? {} : { sourceId: targets.source._id }),
      ...(targets.output === null ? {} : { outputId: targets.output._id }),
      actor: subject,
      action: "media_command_queued",
      publicSummary: `Event media command queued: ${command.type}.`,
      ...(command.note === undefined ? {} : { privateSummary: command.note }),
      createdAt: now,
    });

    return {
      eventId: event._id,
      eventPath: await eventPathForRecord(ctx.db, event, slug),
      programId: program._id,
      commandId,
      status: "queued" as const,
      commandType: command.type,
    };
  },
});

export const cancelEventMediaOperation = mutation({
  args: {
    currentSlug: v.string(),
    commandId: v.id("eventMediaCommands"),
    idempotencyKey: v.string(),
  },
  handler: async (ctx, args) => {
    const subject = await requireAuthenticatedSubject(ctx);
    const { event } = await getMediaManageableEventBySlug(ctx, args.currentSlug, subject);
    const command = await ctx.db.get(args.commandId);
    const session = command?.sessionId ? await ctx.db.get(command.sessionId) : null;
    const program = session ? await ctx.db.get(session.programId) : null;
    if (!session || session.eventId !== event._id || program?.activeSessionId !== session._id)
      throw Error("Active operation was not found.");
    return cancelControlOperation(ctx.db, event, session, subject, args.idempotencyKey, args.commandId);
  },
});

type CommandInput = ReturnType<typeof sanitizeEventMediaCommandInput>;
type CommandTargets = Awaited<ReturnType<typeof resolveEventMediaCommandTargets>>;

async function validateCommandTarget(db: DatabaseReader, command: CommandInput, targets: CommandTargets) {
  if (
    command.type === "switch_source" &&
    targets.source !== null &&
    !(await eventMediaSourceProjectionAvailable(db, targets.source))
  )
    throw new Error("Event media source is unavailable.");
}

function queuedCommandFields(command: CommandInput, targets: CommandTargets) {
  return {
    ...(targets.source === null ? {} : { targetSourceId: targets.source._id }),
    ...(command.targetSourceKey === undefined ? {} : { targetSourceKey: command.targetSourceKey }),
    ...(targets.scene === null ? {} : { targetSceneId: targets.scene._id }),
    ...(command.targetSceneKey === undefined ? {} : { targetSceneKey: command.targetSceneKey }),
    ...(targets.output === null ? {} : { targetOutputId: targets.output._id }),
    ...(command.targetOutputKey === undefined ? {} : { targetOutputKey: command.targetOutputKey }),
    publicFallbackLinks: command.publicFallbackLinks,
    ...(command.note === undefined ? {} : { note: command.note }),
  };
}

function requireQueueableCommand(command: CommandInput) {
  if (command.type === "start_program" || command.type === "stop_program") {
    throw new Error("Use the worker lifecycle mutations for start_program and stop_program commands.");
  }
}
