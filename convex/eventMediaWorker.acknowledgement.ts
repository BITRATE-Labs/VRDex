import {
  broadcastModeForIntent,
  coherentEvidence,
  completeControlOperation,
  controlFence,
  isControl,
  settleControl,
} from "./_eventBroadcastControl";
import {
  observedBroadcastStateValidator,
  settleTerminalSessionCommands,
  workerSessionArgs,
} from "./_eventBroadcastInputs";
import { controlFailureValidator } from "./_eventMediaControl";
import { eventOutputIsAuthorized } from "./_eventOutputSetup";
import type { Doc } from "./_generated/dataModel";
import { mutation, type MutationCtx } from "./_generated/server";
import {
  authenticate,
  pendingCommands,
  owns,
  records,
  reject,
  selectedObservationOutput,
  updateObservedOutput,
} from "./eventMediaWorker.session";
import { v, type ObjectType } from "convex/values";

const acknowledgementArgs = {
  ...workerSessionArgs,
  commandId: v.id("eventMediaCommands"),
  sequence: v.number(),
  intentSequence: v.optional(v.number()),
  outputMs: v.optional(v.number()),
  sourceRevision: v.optional(v.number()),
  slotKey: v.optional(v.string()),
  failureReason: v.optional(controlFailureValidator),
  outcome: v.union(v.literal("succeeded"), v.literal("failed")),
  observedSourceId: v.optional(v.union(v.id("eventMediaSources"), v.null())),
  observedSceneId: v.optional(v.union(v.id("eventMediaScenes"), v.null())),
  observedOutputId: v.optional(v.union(v.id("eventMediaOutputs"), v.null())),
  observedState: v.optional(observedBroadcastStateValidator),
};
type Acknowledgement = ObjectType<typeof acknowledgementArgs>;
type Command = Doc<"eventMediaCommands">;

type Found = NonNullable<Awaited<ReturnType<typeof records>>>;
type ReceiptContext = {
  ctx: MutationCtx;
  args: Acknowledgement;
  command: Command;
  found: Found;
  now: number;
  denied: (reason: string) => Promise<Awaited<ReturnType<typeof reject>> & { accepted: false }>;
};

function belongsToLease(command: Command | null, found: Found, args: Acknowledgement): command is Command {
  return (
    command !== null &&
    command.sessionId === args.sessionId &&
    command.eventId === args.eventId &&
    command.programId === found.program._id &&
    command.sequence === args.sequence
  );
}
function completionPayloadFor(args: Acknowledgement) {
  return JSON.stringify([
    args.outcome,
    args.intentSequence ?? null,
    args.outputMs ?? null,
    args.sourceRevision ?? null,
    args.slotKey ?? null,
    args.observedSourceId ?? null,
    args.observedSceneId ?? null,
    args.observedOutputId ?? null,
    args.observedState ?? null,
  ]);
}
function replay({ args, command }: ReceiptContext, completionPayload: string) {
  if (
    command.completionPayload !== undefined &&
    command.status === args.outcome &&
    command.completionPayload !== completionPayload
  )
    return { kind: "superseded" as const };
  if (
    command.status === args.outcome &&
    command.acknowledgedEpoch === args.epoch &&
    command.observedSourceId === args.observedSourceId &&
    command.observedSceneId === args.observedSceneId &&
    command.observedOutputId === args.observedOutputId &&
    command.observedState === args.observedState
  ) {
    return { accepted: true as const, duplicate: true };
  }
}

async function validateClaim({ ctx, args, found, command, denied }: ReceiptContext) {
  if (["ended", "error"].includes(found.session.status)) return denied("Session has already ended.");
  const obsoleteReceipt =
    found.session.controlProtocolVersion === 2 &&
    command.commandType !== "stop_program" &&
    args.sequence <= (found.session.lastAcknowledgedSequence ?? 0);
  if (obsoleteReceipt) {
    // A prioritized control can finish before an older Start/admin receipt.
    // Retire that receipt without applying its evidence or fencing a healthy
    // publisher. Authority loss still wins, including on duplicate retries.
    const authority = await controlFence(ctx.db, args);
    if ("result" in authority) return authority.result;
    if (command.status === "cancelled" && command.controlOutcome === "superseded")
      return { kind: "superseded" as const };
  }
  if (
    command.status !== "claimed" ||
    command.claimedByWorkerId !== args.workerId ||
    command.claimedEpoch !== args.epoch
  )
    return denied("Command was not claimed by this owner.");
  if (args.sequence <= (found.session.lastAcknowledgedSequence ?? 0)) {
    if (obsoleteReceipt) return settleControl(ctx.db, found.session, command, { kind: "superseded" });
    return denied("Command sequence has already been superseded.");
  }
}
async function checkEarlierCommands({ ctx, args, found, command, denied }: ReceiptContext) {
  const earlier = await Promise.all(
    (["queued", "claimed"] as const).map((status) =>
      pendingCommands(ctx, args, found.program._id, status, args.sequence).first(),
    ),
  );
  if (
    command.commandType !== "stop_program" &&
    earlier.some(
      (c) => c && !(found.session.controlProtocolVersion === 2 && isControl(c.commandType) && !c.controlTarget),
    )
  )
    return denied("An earlier command is still pending.");
}
async function checkObservationTargets({ ctx, args, found, command, denied }: ReceiptContext) {
  for (const [id, table] of [
    [args.observedSourceId, "source"],
    [args.observedSceneId, "scene"],
  ] as const) {
    if (id === undefined || id === null) continue;
    const record = await ctx.db.get(id);
    if (
      record === null ||
      record.programId !== found.program._id ||
      record.eventId !== args.eventId ||
      ("state" in record && record.state === "disabled") ||
      ("projectionAvailable" in record && record.projectionAvailable === false)
    ) {
      return denied(`Observed ${table} does not belong to this event program.`);
    }
  }
  if (args.outcome === "succeeded" && command.commandType === "switch_source" && args.observedSourceId == null) {
    return denied("A successful source switch requires the actual observed source.");
  }
}

function acknowledgementMode(found: Found, command: Command, hasV2Observation: boolean) {
  if (hasV2Observation) return broadcastModeForIntent(found.session.committedIntent);
  if (command.commandType === "set_automatic_mode") return "automatic";
  if (["switch_next", "next_slot"].includes(command.commandType)) {
    const mode = found.session.broadcastMode;
    return mode === "automatic" || mode === undefined ? "automatic" : "manual";
  }
  if (["switch_hold", "show_hold_scene"].includes(command.commandType)) return "hold";
  if (["hold_current", "switch_source", "switch_previous", "previous_slot"].includes(command.commandType))
    return "manual";
}
function successfulObservation(args: Acknowledgement) {
  return args.outcome === "succeeded"
    ? {
        ...(args.observedSourceId === undefined ? {} : { currentSourceId: args.observedSourceId ?? undefined }),
        ...(args.observedSceneId === undefined ? {} : { currentSceneId: args.observedSceneId ?? undefined }),
      }
    : {};
}
async function updateProgram(
  { ctx, args, found, now }: ReceiptContext,
  observed: ReturnType<typeof successfulObservation>,
  observedState: Acknowledgement["observedState"],
) {
  if (args.outcome === "succeeded")
    await ctx.db.patch(found.program._id, {
      ...observed,
      ...(args.observedOutputId === undefined ? {} : { currentOutputId: args.observedOutputId ?? undefined }),
      ...(observedState === undefined ? {} : { state: observedState }),
      ...(["ended", "error"].includes(observedState ?? "") ? { activeSessionId: undefined } : {}),
      updatedAt: now,
    });
}
async function recordObservation(
  receipt: ReceiptContext,
  selectedOutput: Doc<"eventMediaOutputs"> | null,
  completionPayload: string,
  hasV2Observation: boolean,
) {
  const { ctx, args, command, found, now } = receipt;
  await ctx.db.patch(command._id, {
    completionPayload,
    status: args.outcome,
    acknowledgedEpoch: args.epoch,
    observedSourceId: args.observedSourceId,
    observedSceneId: args.observedSceneId,
    observedOutputId: args.observedOutputId,
    observedState: args.observedState,
    completedAt: now,
    updatedAt: now,
  });
  const observed = successfulObservation(args);
  const observedState = args.outcome === "succeeded" ? args.observedState : undefined;
  const mode = acknowledgementMode(found, command, hasV2Observation);
  await ctx.db.patch(args.sessionId, {
    ...(hasV2Observation
      ? { observedOutputMs: args.outputMs, observedSourceRevision: args.sourceRevision, observedSlotKey: args.slotKey }
      : {}),
    ...(args.outcome === "succeeded" && mode ? { broadcastMode: mode } : {}),
    ...observed,
    ...(args.outcome === "succeeded" && (mode || observedState || args.observedSourceId !== undefined)
      ? { programObservedAt: now }
      : {}),
    ...(observedState === undefined ? {} : { status: observedState }),
    lastAcknowledgedSequence: args.sequence,
    updatedAt: now,
  });
  await updateProgram(receipt, observed, observedState);
  await updateObservedOutput(ctx, found.event, selectedOutput, observedState, now);
  if (observedState === "ended" || observedState === "error")
    await settleTerminalSessionCommands(ctx.db, args.sessionId, observedState, now);
  await ctx.db.insert("eventMediaAuditEvents", {
    programId: found.program._id,
    eventId: args.eventId,
    sessionId: args.sessionId,
    commandId: command._id,
    actorSurface: "worker",
    action: "worker_command_acknowledged",
    privateSummary: `Sequence ${args.sequence}: ${args.outcome}.`,
    createdAt: now,
  });
  return { accepted: true as const, duplicate: false };
}

async function validateEvidence(
  receipt: ReceiptContext,
  selectedOutput: Doc<"eventMediaOutputs"> | null,
  completionPayload: string,
) {
  const { ctx, args, found } = receipt;
  const hasV2Observation =
    found.session.controlProtocolVersion === 2 &&
    args.outcome === "succeeded" &&
    !["ended", "error"].includes(args.observedState ?? "") &&
    (args.observedState !== undefined || args.observedSourceId !== undefined);
  if (
    hasV2Observation &&
    !(await coherentEvidence(ctx.db, found.session, {
      intentSequence: args.intentSequence,
      outputMs: args.outputMs,
      sourceId: args.observedSourceId,
      sourceRevision: args.sourceRevision,
      slotKey: args.slotKey,
      outputId: args.observedOutputId,
      state: args.observedState,
    }))
  )
    return { kind: "superseded" as const };
  if (hasV2Observation && found.session.pendingControlCommandId !== undefined) return { kind: "superseded" as const };
  return recordObservation(receipt, selectedOutput, completionPayload, hasV2Observation);
}

async function acknowledgeClaim(receipt: ReceiptContext) {
  const { args, ctx, found, denied } = receipt;
  const completionPayload = completionPayloadFor(args);
  const previous =
    replay(receipt, completionPayload) ?? (await validateClaim(receipt)) ?? (await checkEarlierCommands(receipt));
  if (previous) return previous;
  const selectedOutput = await selectedObservationOutput(
    ctx,
    found,
    args.observedOutputId,
    args.outcome === "succeeded" ? args.observedState : undefined,
  );
  if (selectedOutput === false) return denied("Observed output is unavailable.");
  const invalid = await checkObservationTargets(receipt);
  if (invalid) return invalid;
  return validateEvidence(receipt, selectedOutput, completionPayload);
}

async function validateCommand(
  ctx: MutationCtx,
  args: Acknowledgement,
  found: Found,
  now: number,
  denied: ReceiptContext["denied"],
) {
  const command = await ctx.db.get(args.commandId);
  if (found.session.controlProtocolVersion === 2 && command && isControl(command.commandType))
    return { kind: "superseded" as const };
  if (
    args.outcome === "succeeded" &&
    !["ended", "error"].includes(args.observedState ?? "") &&
    found.session.outputId
  ) {
    const selectedOutput = await ctx.db.get(found.session.outputId);
    if (!selectedOutput || !eventOutputIsAuthorized(found.event, selectedOutput))
      return denied("Destination authority was revoked.");
  }
  if (!belongsToLease(command, found, args)) {
    return denied("Command does not belong to this session and sequence.");
  }
  return acknowledgeClaim({ ctx, args, found, command, now, denied });
}

export const acknowledgeCommand = mutation({
  args: acknowledgementArgs,
  handler: async (ctx, args) => {
    authenticate(args);
    const controlCommand = await ctx.db.get(args.commandId);
    if (controlCommand?.controlTarget)
      return completeControlOperation(ctx.db, args, {
        intentSequence: args.intentSequence,
        outputMs: args.outputMs,
        sourceId: args.observedSourceId,
        sourceRevision: args.sourceRevision,
        slotKey: args.slotKey,
        outputId: args.observedOutputId,
        state: args.observedState,
      });
    const denied = async (reason: string) => ({ ...(await reject(ctx, args, reason)), accepted: false as const });
    if (!Number.isSafeInteger(args.sequence) || args.sequence < 1) return denied("Command sequence is invalid.");
    const found = await records(ctx, args, true, ["ended", "error"].includes(args.observedState ?? ""));
    const now = Date.now();
    if (found === null || !owns(found.session, args, now)) return denied("Session ownership is stale or expired.");
    return validateCommand(ctx, args, found, now, denied);
  },
});
