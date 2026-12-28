import { assertWorkerProtocol } from "./_eventBroadcastControl";
import { requireEventMediaBridgeToken } from "./_eventBroadcastInputs";
import { eventOutputIsAuthorized } from "./_eventOutputSetup";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";

export type Request = {
  protocolVersion?: number;
  bridgeToken: string;
  eventId: Id<"events">;
  sessionId: Id<"eventMediaSessions">;
  workerId: string;
  epoch: number;
};

export function authenticate(args: Request) {
  requireEventMediaBridgeToken(args.bridgeToken);
  if (!args.workerId.trim() || args.workerId.length > 128 || args.workerId !== args.workerId.trim()) {
    throw new Error("Worker id must contain 1 to 128 characters without surrounding whitespace.");
  }
  if (!Number.isSafeInteger(args.epoch) || args.epoch < 0)
    throw new Error("Worker epoch must be a nonnegative integer.");
}

export async function records(ctx: MutationCtx, args: Request, allowTerminal = false, allowRevokedDestination = false) {
  const session = await ctx.db.get(args.sessionId);
  if (session === null || session.eventId !== args.eventId) return null;
  assertWorkerProtocol(session, args);
  const program = await ctx.db.get(session.programId);
  const event = await ctx.db.get(args.eventId);
  const terminal = ["ended", "error"].includes(session.status);
  if (
    program === null ||
    event === null ||
    program.eventId !== args.eventId ||
    (program.activeSessionId !== session._id && !(allowTerminal && terminal))
  )
    return null;
  if (terminal && !allowTerminal) return null;
  if (!(await authorizedSessionOutput(ctx, event, session, allowRevokedDestination))) return null;
  return { session, program, event };
}

export async function selectedObservationOutput(
  ctx: MutationCtx,
  found: NonNullable<Awaited<ReturnType<typeof records>>>,
  observedId: Id<"eventMediaOutputs"> | null | undefined,
  state: string | undefined,
) {
  if (observedId != null && observedId !== found.session.outputId) return false;
  const output = found.session.outputId ? await ctx.db.get(found.session.outputId) : null;
  if (
    found.session.outputId &&
    (!output || output.programId !== found.program._id || output.eventId !== found.event._id)
  )
    return false;
  if (
    output &&
    ["live", "hold"].includes(state ?? "") &&
    (!eventOutputIsAuthorized(found.event, output) || !["ready", "active"].includes(output.state))
  )
    return false;
  return output;
}

export async function updateObservedOutput(
  ctx: MutationCtx,
  event: Doc<"events">,
  output: Doc<"eventMediaOutputs"> | null,
  state: string | undefined,
  now: number,
) {
  if (!output || !eventOutputIsAuthorized(event, output) || !["ready", "active"].includes(output.state)) return;
  const next =
    state === "live" || state === "hold" ? "active" : state === "ended" || state === "error" ? "ready" : undefined;
  if (next && output.state !== next) await ctx.db.patch(output._id, { state: next, updatedAt: now });
}

export async function reject(ctx: MutationCtx, args: Request, reason: string) {
  // Persist rejection instead of throwing, which would roll back the audit write.
  const session = await ctx.db.get(args.sessionId);
  if (session !== null) {
    await ctx.db.insert("eventMediaAuditEvents", {
      programId: session.programId,
      eventId: session.eventId,
      sessionId: session._id,
      actorSurface: "worker",
      action: "worker_request_rejected",
      privateSummary: reason,
      createdAt: Date.now(),
    });
  }
  return { granted: false as const, reason };
}

export function owns(session: Doc<"eventMediaSessions">, args: Request, now: number) {
  return session.workerId === args.workerId && session.epoch === args.epoch && (session.leaseExpiresAt ?? 0) > now;
}

async function authorizedSessionOutput(
  ctx: MutationCtx,
  event: Doc<"events">,
  session: Doc<"eventMediaSessions">,
  allowRevokedDestination: boolean,
) {
  if (allowRevokedDestination || !session.outputId) return true;
  const selectedOutput = await ctx.db.get(session.outputId);
  return (
    !!selectedOutput &&
    eventOutputIsAuthorized(event, selectedOutput) &&
    (!session.connectionTest || selectedOutput.managedConnection?.revision === session.connectionTest.revision)
  );
}

export function pendingCommands(
  ctx: MutationCtx,
  args: Request,
  programId: Id<"eventMediaPrograms">,
  status: "queued" | "claimed",
  before?: number,
) {
  return ctx.db.query("eventMediaCommands").withIndex("by_session_scope_status_sequence", (q) => {
    const commands = q
      .eq("sessionId", args.sessionId)
      .eq("eventId", args.eventId)
      .eq("programId", programId)
      .eq("status", status)
      .gt("sequence", undefined);
    return before === undefined ? commands : commands.lt("sequence", before);
  });
}
