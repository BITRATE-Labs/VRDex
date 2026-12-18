import { NEW_PROGRAM_MEDIA_SETTINGS } from "../workers/restream/broadcast-profiles.mjs";
import type { AuthSubject } from "./_communityAuthority";
import { eventOutputIsAuthorized } from "./_eventOutputSetup";
import type { Doc, Id } from "./_generated/dataModel";
import type { DatabaseReader, DatabaseWriter, MutationCtx } from "./_generated/server";
import { getMediaManageableEventBySlug, requireAuthenticatedSubject } from "./events.access";
import { optionalValue } from "./events.inputs";

export async function getOrCreateEventMediaProgram(
  db: DatabaseWriter,
  event: Doc<"events">,
  now: number,
): Promise<Id<"eventMediaPrograms">> {
  const program = await db
    .query("eventMediaPrograms")
    .withIndex("by_eventId_updatedAt", (query) => query.eq("eventId", event._id))
    .order("desc")
    .first();

  if (program !== null) {
    return program._id;
  }

  return db.insert("eventMediaPrograms", {
    mediaSettings: NEW_PROGRAM_MEDIA_SETTINGS,
    eventId: event._id,
    ...optionalValue("communityProfileId", event.communityProfileId),
    state: "draft",
    publicLinks: [],
    directFallbackLinks: [],
    createdAt: now,
    updatedAt: now,
  });
}

export async function requireManagedProgram(ctx: MutationCtx, currentSlug: string) {
  const subject = await requireAuthenticatedSubject(ctx);
  const { event, slug } = await getMediaManageableEventBySlug(ctx, currentSlug, subject);
  const program = await getLatestEventMediaProgram(ctx.db, event._id);

  if (program === null) {
    throw new Error("Event media program was not found.");
  }
  return { subject, event, slug, program };
}

export async function getLatestEventMediaProgram(
  db: DatabaseReader,
  eventId: Id<"events">,
): Promise<Doc<"eventMediaPrograms"> | null> {
  return db
    .query("eventMediaPrograms")
    .withIndex("by_eventId_updatedAt", (query) => query.eq("eventId", eventId))
    .order("desc")
    .first();
}

export async function getReadyEventMediaOutput(
  db: DatabaseReader,
  program: Doc<"eventMediaPrograms">,
  outputKey: string | undefined,
): Promise<Doc<"eventMediaOutputs">> {
  const output =
    outputKey === undefined
      ? program.currentOutputId === undefined
        ? null
        : await db.get(program.currentOutputId)
      : await db
          .query("eventMediaOutputs")
          .withIndex("by_programId_key", (query) => query.eq("programId", program._id).eq("key", outputKey))
          .unique();

  if (output === null || output.eventId !== program.eventId || output.state !== "ready") {
    throw new Error("A ready event media output is required before scheduling a worker.");
  }

  const event = await db.get(program.eventId);
  if (!event || !eventOutputIsAuthorized(event, output))
    throw new Error("Output account is not authorized for this community.");
  return output;
}

export async function getWritableEventMediaSession(
  db: DatabaseReader,
  program: Doc<"eventMediaPrograms">,
  sessionId: Id<"eventMediaSessions">,
): Promise<Doc<"eventMediaSessions">> {
  const session = await db.get(sessionId);

  if (session === null || session.programId !== program._id || session.eventId !== program.eventId) {
    throw new Error("Event media worker session was not found.");
  }

  return session;
}

export async function getOpenEventMediaSession(
  db: DatabaseReader,
  program: Doc<"eventMediaPrograms">,
): Promise<Doc<"eventMediaSessions"> | null> {
  const openStatuses = ["scheduled", "starting", "live", "hold", "fallback", "stopping"] as const;
  if (program.activeSessionId !== undefined) {
    const active = await db.get(program.activeSessionId);
    if (
      active !== null &&
      active.programId === program._id &&
      openStatuses.includes(active.status as (typeof openStatuses)[number])
    ) {
      return active;
    }
  }
  const sessions = await Promise.all(
    openStatuses.map((status) =>
      db
        .query("eventMediaSessions")
        .withIndex("by_programId_status", (query) => query.eq("programId", program._id).eq("status", status))
        .order("desc")
        .first(),
    ),
  );

  return (
    sessions
      .filter((session): session is Doc<"eventMediaSessions"> => session !== null)
      .sort((first, second) => second.updatedAt - first.updatedAt)[0] ?? null
  );
}

/** Configuration is immutable until every session has stopped or released admission. */
export async function eventOutputConfigurationLocked(db: DatabaseReader, program: Doc<"eventMediaPrograms">) {
  if (await getOpenEventMediaSession(db, program)) return true;

  for (const status of ["ended", "error"] as const) {
    const cleaning = await db
      .query("eventMediaSessions")
      .withIndex("by_programId_status", (q) => q.eq("programId", program._id).eq("status", status))
      .filter((q) =>
        q.and(q.neq(q.field("connectionTest"), undefined), q.eq(q.field("workerTaskCleanupPending"), true)),
      )
      .first();
    if (cleaning) return true;
  }
  for (const status of ["ended", "error"] as const) {
    const held = await db
      .query("eventMediaSessions")
      .withIndex("by_programId_status", (q) => q.eq("programId", program._id).eq("status", status))
      .filter((q) =>
        q.and(
          q.eq(q.field("dispatchStopConfirmedAt"), undefined),
          q.or(
            q.neq(q.field("dispatchId"), undefined),
            q.and(
              q.neq(q.field("workerTaskStatus"), "stopped"),
              q.or(q.neq(q.field("workerTaskId"), undefined), q.neq(q.field("epoch"), undefined)),
            ),
          ),
        ),
      )
      .first();
    if (held) return true;
  }
  return false;
}

export async function requireStoppedOutputSessions(db: DatabaseReader, programId: Id<"eventMediaPrograms">) {
  const program = await db.get(programId);
  if (program && (await eventOutputConfigurationLocked(db, program))) {
    throw new Error("An event media worker session is already active for this event.");
  }
}

export async function recordEventMediaAuditEvent(
  db: DatabaseWriter,
  input: {
    programId: Id<"eventMediaPrograms">;
    eventId: Id<"events">;
    sessionId?: Id<"eventMediaSessions">;
    commandId?: Id<"eventMediaCommands">;
    outputId?: Id<"eventMediaOutputs">;
    sourceId?: Id<"eventMediaSources">;
    actor?: AuthSubject;
    actorSurface?: "web" | "discord" | "worker" | "system";
    action: string;
    publicSummary?: string;
    privateSummary?: string;
    createdAt: number;
  },
) {
  await db.insert("eventMediaAuditEvents", {
    programId: input.programId,
    eventId: input.eventId,
    ...(input.sessionId === undefined ? {} : { sessionId: input.sessionId }),
    ...(input.commandId === undefined ? {} : { commandId: input.commandId }),
    ...(input.sourceId === undefined ? {} : { sourceId: input.sourceId }),
    ...(input.outputId === undefined ? {} : { outputId: input.outputId }),
    ...(input.actor === undefined ? {} : { actor: input.actor }),
    actorSurface: input.actorSurface ?? "web",
    action: input.action,
    ...(input.publicSummary === undefined ? {} : { publicSummary: input.publicSummary }),
    ...(input.privateSummary === undefined ? {} : { privateSummary: input.privateSummary }),
    createdAt: input.createdAt,
  });
}

function unusedDraft(program: Doc<"eventMediaPrograms">, event: Doc<"events">) {
  return program.communityProfileId === event.communityProfileId &&
    program.state === "draft" && !program.activeSessionId && !program.currentOutputId &&
    !program.currentSourceId && !program.currentSceneId && !program.publicLinks.length && !program.directFallbackLinks.length;
}

// Displays find live programs by club. Never carry a club's setup or history across a move.
export async function moveUnusedDraftProgram(
  db: DatabaseWriter, event: Doc<"events">, communityProfileId: Id<"profiles">, now: number,
) {
  const [program, another] = await db.query("eventMediaPrograms")
    .withIndex("by_eventId", (q) => q.eq("eventId", event._id)).take(2);
  if (!program || another || !unusedDraft(program, event)) return;

  const attached = await Promise.all([
    db.query("eventMediaOutputs").withIndex("by_programId_key", (q) => q.eq("programId", program._id)).first(),
    db.query("eventMediaSources").withIndex("by_programId_key", (q) => q.eq("programId", program._id)).first(),
    db.query("eventMediaScenes").withIndex("by_programId_key", (q) => q.eq("programId", program._id)).first(),
    db.query("eventMediaSessions").withIndex("by_programId_status", (q) => q.eq("programId", program._id)).first(),
    db.query("eventBroadcastConnectionGrants").withIndex("by_event_request", (q) => q.eq("eventId", event._id)).first(),
  ]);
  if (!attached.some(Boolean)) await db.patch(program._id, { communityProfileId, updatedAt: now });
}
