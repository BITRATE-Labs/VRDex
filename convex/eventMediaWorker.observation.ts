import { coherentEvidence, controlFence, writeControlObservation } from "./_eventBroadcastControl";
import {
  allocateSessionCommandSequence,
  observedBroadcastStateValidator,
  settleTerminalSessionCommands,
  workerSessionArgs,
} from "./_eventBroadcastInputs";
import { workerSourceTargetValidator } from "./_eventMediaControl";
import { eventOutputIsAuthorized, outputHealthValidator } from "./_eventOutputSetup";
import type { Doc } from "./_generated/dataModel";
import { mutation, type MutationCtx } from "./_generated/server";
import {
  authenticate,
  owns,
  records,
  reject,
  selectedObservationOutput,
  updateObservedOutput,
} from "./eventMediaWorker.session";
import { v, type ObjectType, type Infer } from "convex/values";
type Session = Doc<"eventMediaSessions">;
type Found = NonNullable<Awaited<ReturnType<typeof records>>>;

const completionArgs = {
  ...workerSessionArgs,
  intentSequence: v.number(),
  sourceId: v.id("eventMediaSources"),
  sourceRevision: v.number(),
  slotKey: v.string(),
};
type Completion = ObjectType<typeof completionArgs>;
function matchesSelection(session: Session, args: Completion) {
  const selected =
    session.committedIntent?.kind === "manual"
      ? session.committedIntent
      : session.committedIntent?.kind === "automatic"
        ? session.lineupCursor
        : undefined;
  return !(
    session.pendingControlCommandId ||
    session.intentSequence !== args.intentSequence ||
    selected?.sourceId !== args.sourceId ||
    selected.revision !== args.sourceRevision ||
    (session.committedIntent?.kind === "automatic" && session.lineupCursor?.slotKey !== args.slotKey)
  );
}

function matchesSource(session: Session, args: Completion, source: Doc<"eventMediaSources"> | null) {
  return !(
    source?.input?.kind !== "direct_media" ||
    (source.eventSlotId ?? `manual-${source._id}`) !== args.slotKey ||
    source.eventId !== args.eventId ||
    source.programId !== session.programId ||
    (source.revision ?? 1) !== args.sourceRevision ||
    source.state === "disabled" ||
    source.projectionAvailable === false
  );
}

export const completeSource = mutation({
  args: completionArgs,
  handler: async (ctx, args) => {
    authenticate(args);
    const found = await controlFence(ctx.db, args);
    if ("result" in found) return found.result;
    const { session } = found;
    const source = await ctx.db.get(args.sourceId);
    if (!matchesSelection(session, args) || !matchesSource(session, args, source))
      return { kind: "superseded" as const };
    const sequence = await allocateSessionCommandSequence(ctx.db, session._id);
    // Persist the return to hold before acknowledging EOF, so recovery cannot replay the file.
    await ctx.db.patch(session._id, {
      committedIntent: { kind: "slate" },
      intentSequence: sequence,
      resumeSource: undefined,
      updatedAt: Date.now(),
    });
    return { kind: "ok" as const, intentSequence: sequence };
  },
});

const programArgs = {
  ...workerSessionArgs,
  intentSequence: v.optional(v.number()),
  sourceRevision: v.optional(v.number()),
  slotKey: v.optional(v.string()),
  openingSource: v.optional(workerSourceTargetValidator),
  state: observedBroadcastStateValidator,
  outputMs: v.number(),
  publishing: v.boolean(),
  outputId: v.optional(v.id("eventMediaOutputs")),
  sourceId: v.optional(v.id("eventMediaSources")),
  mode: v.optional(v.union(v.literal("automatic"), v.literal("manual"), v.literal("hold"))),
};
type Observation = ObjectType<typeof programArgs>;

function requirePublishingProgress(args: Observation) {
  if (
    ["live", "hold"].includes(args.state) &&
    (!args.publishing || !Number.isFinite(args.outputMs) || args.outputMs <= 0)
  )
    throw new Error("Publishing progress is required.");
}

async function observeIntent(ctx: MutationCtx, session: Session, args: Observation) {
  const stopping = session.stopRequestedAt !== undefined && session.status === "stopping";
  const found = await controlFence(ctx.db, args, stopping);
  if ("result" in found) return found.result;
  // Stop supersedes in-flight output evidence; the owner must still acknowledge Stop.
  if (stopping) return { kind: "superseded" as const };
  requirePublishingProgress(args);
  const evidence = { ...args, state: args.state };
  // Committed intent can lead encoded output during Take/Cut. Completion
  // proves the pending target before periodic observations resume.
  if (!args.publishing || !(await coherentEvidence(ctx.db, found.session, evidence)))
    return { kind: "superseded" as const };
  if (found.session.pendingControlCommandId !== undefined) return { kind: "superseded" as const };
  await writeControlObservation(ctx.db, found.session, evidence);
  return { kind: "ok" as const };
}

async function availableSource(ctx: MutationCtx, found: Found, args: Observation) {
  if (!args.sourceId) return true;
  const source = await ctx.db.get(args.sourceId);
  return (
    !!source &&
    source.eventId === args.eventId &&
    source.programId === found.program._id &&
    source.state !== "disabled" &&
    source.projectionAvailable !== false
  );
}

export const observeProgram = mutation({
  args: programArgs,
  handler: async (ctx, args) => {
    authenticate(args);
    const session = await ctx.db.get(args.sessionId);
    if (session?.controlProtocolVersion === 2 && !["ended", "error"].includes(args.state)) {
      return observeIntent(ctx, session, args);
    }
    const found = await records(ctx, args, false, ["ended", "error"].includes(args.state));
    if (!found || !owns(found.session, args, Date.now()))
      return { ...(await reject(ctx, args, "Session ownership is stale or expired.")), accepted: false };
    requirePublishingProgress(args);
    if (!(await availableSource(ctx, found, args)))
      return { ...(await reject(ctx, args, "Observed source is unavailable.")), accepted: false };
    const selectedOutput = await selectedObservationOutput(ctx, found, args.outputId, args.state);
    if (selectedOutput === false)
      return { ...(await reject(ctx, args, "Observed output is unavailable.")), accepted: false };
    const terminal = ["ended", "error"].includes(args.state);
    if (args.state === "ended" || args.state === "error")
      await settleTerminalSessionCommands(ctx.db, args.sessionId, args.state, Date.now());
    if (found.session.status !== args.state || found.session.currentSourceId !== args.sourceId)
      await ctx.db.insert("eventMediaAuditEvents", {
        programId: found.program._id,
        eventId: args.eventId,
        sessionId: args.sessionId,
        actorSurface: "worker",
        action: "worker_program_observed",
        privateSummary: `${args.state}; encoded output ${args.outputMs}ms.`,
        createdAt: Date.now(),
      });
    await updateObservedOutput(ctx, found.event, selectedOutput, args.state, Date.now());
    await ctx.db.patch(args.sessionId, {
      status: args.state,
      programObservedAt: Date.now(),
      currentSourceId: args.sourceId,
      broadcastMode: args.mode ?? found.session.broadcastMode,
      health: { lastHeartbeatAt: Date.now() },
      updatedAt: Date.now(),
    });
    await ctx.db.patch(found.program._id, {
      state: args.state,
      currentSourceId: args.sourceId,
      ...(terminal ? { activeSessionId: undefined } : {}),
      updatedAt: Date.now(),
    });
    return { accepted: true };
  },
});

type Destination = Infer<typeof outputHealthValidator>;
function requireValidHealth(d: Destination) {
  if (
    !Number.isFinite(d.outputMs) ||
    d.outputMs < 0 ||
    !Number.isSafeInteger(d.queueBytes) ||
    d.queueBytes < 0 ||
    d.queueBytes > 524288 ||
    !Number.isSafeInteger(d.restarts) ||
    d.restarts < 0
  )
    throw Error("Invalid output health.");
}
async function validDestination(ctx: MutationCtx, found: Found, d: Destination) {
  const o = await ctx.db.get(d.outputId);
  return !(
    !o ||
    !eventOutputIsAuthorized(found.event, o) ||
    o.eventId !== found.event._id ||
    o.programId !== found.program._id ||
    !["ready", "active"].includes(o.state) ||
    (found.session.destinationProfiles
      ? !found.session.destinationProfiles.some(
          (profile) => profile.outputId === o._id && profile.destination === d.destination,
        )
      : o._id !== found.session.outputId && !o.simulcastEnabled) ||
    (o.managedConnection?.provider ?? (o.type === "vrcdn" ? "vrcdn" : "twitch")) !== d.destination
  );
}

export const observeOutputs = mutation({
  args: { ...workerSessionArgs, destinations: v.array(outputHealthValidator) },
  handler: async (ctx, args) => {
    authenticate(args);
    const found = await records(ctx, args);
    if (!found || !owns(found.session, args, Date.now())) return { accepted: false };
    if (
      args.destinations.length > 2 ||
      new Set(args.destinations.map((d) => d.outputId)).size !== args.destinations.length
    )
      throw Error("Invalid output health.");
    for (const d of args.destinations) {
      requireValidHealth(d);
      if (!(await validDestination(ctx, found, d))) return { accepted: false };
    }
    await ctx.db.patch(args.sessionId, { outputHealth: args.destinations, outputHealthObservedAt: Date.now() });
    return { accepted: true };
  },
});
