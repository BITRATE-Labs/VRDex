import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, type DatabaseReader, type DatabaseWriter } from "./_generated/server";
import { getOrCreateEventMediaProgram } from "./events";
import {
  args,
  guard,
  lookup,
  marker,
  owned,
  publicManifest,
  type Manifest,
} from "./localEventBroadcastRehearsal.fixture";

async function assertFresh(db: DatabaseReader, runId: string) {
  for (const table of [
    "localEventBroadcastRehearsals",
    "eventMediaPrograms",
    "eventMediaSources",
    "eventMediaSessions",
    "eventMediaCommands",
    "eventMediaOutputs",
  ] as const) {
    if (await db.query(table).first()) throw Error("Rehearsal requires fresh isolated broadcast state.");
  }
  const slug = `rehearsal-${runId}`;
  const eventSlug = `rehearsal-event-${runId}`;
  for (const name of ["removed-link", "hidden-link", "hidden-profile"]) {
    if (
      await db
        .query("profiles")
        .withIndex("by_slug", (q) => q.eq("slug", `${slug}-${name}`))
        .first()
    )
      throw Error("Rehearsal name has nonfixture ownership.");
  }
  if (
    (await db
      .query("profiles")
      .withIndex("by_slug", (q) => q.eq("slug", slug))
      .first()) ||
    (await db
      .query("events")
      .withIndex("by_slug", (q) => q.eq("slug", eventSlug))
      .first()) ||
    (await db
      .query("users")
      .withIndex("clerkUserId", (q) => q.eq("clerkUserId", `user_rehearsal_${runId}`))
      .first())
  )
    throw Error("Rehearsal name has nonfixture ownership.");
  return { slug, eventSlug };
}

async function createProgram(db: DatabaseWriter, runId: string) {
  const { slug, eventSlug } = await assertFresh(db, runId);
  const now = Date.now();
  const userId = await db.insert("users", {
    clerkUserId: `user_rehearsal_${runId}`,
    name: "Local rehearsal owner",
    emailVerificationTime: now,
  });
  const profileBase = {
    displayName: "Local rehearsal",
    sortName: "local rehearsal",
    aliases: [],
    tags: [],
    claimState: "claimed_verified" as const,
    publicationState: "published" as const,
    publicSurfacingState: "public" as const,
    publicSurfacingReason: marker(runId),
    creationSource: "self" as const,
    updatedAt: now,
  };
  const communityId = await db.insert("profiles", {
    ...profileBase,
    slug,
    profileType: "community",
    community: { categoryTags: [] },
  });
  const ownerId = await db.insert("profileOwners", {
    profileId: communityId,
    userId,
    roleKey: "owner",
    state: "active",
    grantedAt: now,
    updatedAt: now,
  });
  // Historical event has no short-link/search/dispatch effects. New sessions are scheduled only via events handlers.
  const eventId = await db.insert("events", {
    slug: eventSlug,
    title: "Local migration history",
    sortTitle: "local migration history",
    startAt: now + 600_000,
    sortAt: now + 600_000,
    scheduleKind: "timed",
    timezone: "UTC",
    communityProfileId: communityId,
    sourceType: "community",
    sourceLabel: "Local rehearsal",
    eventStatus: "scheduled",
    publicationState: "draft_private",
    notes: marker(runId),
    updatedAt: now,
  });
  const event = await db.get(eventId);
  if (!event) throw Error("Historical event missing.");
  const programId = await getOrCreateEventMediaProgram(db, event, now);
  return { now, runId, slug, profileBase, userId, communityId, eventId, ownerId, programId };
}

type RehearsalProgram = Awaited<ReturnType<typeof createProgram>>;

type Projection = Pick<
  Doc<"eventMediaSources">,
  "eventSlotId" | "sourceProfileId" | "profileProjection" | "projectionAvailable"
>;

async function createProjection(
  db: DatabaseWriter,
  program: RehearsalProgram,
  name: string,
  profileIds: Id<"profiles">[],
  slotIds: Id<"eventSlots">[],
): Promise<Projection> {
  if (!["removed-link", "hidden-link", "hidden-profile"].includes(name)) return {};
  const { profileBase, slug, eventId, now } = program;
  const profileId = await db.insert("profiles", {
    ...profileBase,
    slug: `${slug}-${name}`,
    profileType: "person",
    person: { roleTags: [] },
    publicationState: name === "hidden-profile" ? "draft_private" : "published",
    ...(name === "hidden-link" ? { fieldVisibility: { outboundLinks: "private" as const } } : {}),
    outboundLinks:
      name === "removed-link"
        ? []
        : [
            {
              type: "other",
              label: "Stream",
              source: "owner_authored",
              url: "vrcdn:rehearsal_input",
            },
          ],
  });
  profileIds.push(profileId);
  const slotId = await db.insert("eventSlots", {
    eventId,
    position: slotIds.length,
    startAt: now,
    personProfileId: profileId,
    selectedStreamId: "rehearsal_input",
    displayLabel: name,
    roleLabel: "DJ",
    sourceType: "manual",
    sourceLabel: "Local rehearsal",
    confidence: 1,
    reviewState: "confirmed",
    updatedAt: now,
  });
  slotIds.push(slotId);
  return {
    eventSlotId: slotId,
    sourceProfileId: profileId,
    profileProjection: true,
    projectionAvailable: true,
  };
}

async function createSources(db: DatabaseWriter, program: RehearsalProgram) {
  const { programId, eventId, now, runId } = program;
  const sources: Doc<"localEventBroadcastRehearsals">["sources"] = [];
  const profileIds: Id<"profiles">[] = [],
    slotIds: Id<"eventSlots">[] = [];
  for (const name of [
    "manual-one",
    "manual-ambiguous",
    "manual-observed",
    "manual-stale",
    "disabled",
    "removed-link",
    "hidden-link",
    "hidden-profile",
    "internal",
    "foreign",
  ] as const) {
    const projection = await createProjection(db, program, name, profileIds, slotIds);
    const id = await db.insert("eventMediaSources", {
      programId,
      eventId,
      key: projection.eventSlotId ? `slot-${projection.eventSlotId}` : name,
      position: sources.length,
      type: name === "internal" ? "rtmp_source" : "vrcdn_link",
      purpose: "program",
      state: name === "disabled" ? "disabled" : "ready",
      label: name,
      publicUrl: "https://stream.vrcdn.live/live/rehearsal_input.live.ts",
      ...(name === "manual-ambiguous" || name === "manual-observed" || name === "manual-stale" ? { revision: 2 } : {}),
      ...projection,
      notes: marker(runId),
      createdAt: now,
      updatedAt: now,
    });
    sources.push({ case: name, id });
  }
  // An unavailable historical foreign program reference, never an allocatable session.
  const foreignProgramId = await db.insert("eventMediaPrograms", {
    eventId,
    state: "draft",
    publicLinks: [],
    directFallbackLinks: [],
    createdAt: now,
    updatedAt: now,
  });
  const foreign = sources.find((r) => r.case === "foreign");
  if (!foreign) throw Error("Foreign history missing.");
  await db.patch(foreign.id, { programId: foreignProgramId });
  await db.delete(foreignProgramId);
  return { sources, slotIds, profileIds };
}

async function createSessions(db: DatabaseWriter, program: RehearsalProgram, sources: Manifest["sources"]) {
  const { programId, eventId, now } = program;
  const sessions: Doc<"localEventBroadcastRehearsals">["sessions"] = [];
  for (const name of [
    "automatic",
    "hold",
    "manual-one",
    "manual-ambiguous",
    "manual-observed",
    "manual-stale",
    "disabled",
    "removed-link",
    "hidden-link",
    "hidden-profile",
    "explicit",
    "internal",
    "missing",
    "foreign",
  ]) {
    const source = sources.find((r) => r.case === name);
    const id = await db.insert("eventMediaSessions", {
      programId,
      eventId,
      status: "ended",
      broadcastMode: name === "automatic" || name === "explicit" ? "automatic" : name === "hold" ? "hold" : "manual",
      ...(source ? { currentSourceId: source.id } : {}),
      ...(name === "manual-observed"
        ? { observedSourceRevision: 2 }
        : name === "manual-stale"
          ? { observedSourceRevision: 1 }
          : {}),
      ...(name === "explicit"
        ? {
            committedIntent: { kind: "automatic" as const },
            intentSequence: 99,
          }
        : {}),
      lastAcknowledgedSequence: 7,
      createdAt: now,
      updatedAt: now,
    });
    sessions.push({ case: name, id });
  }
  return sessions;
}

async function createCommands(db: DatabaseWriter, program: RehearsalProgram, sessions: Manifest["sessions"]) {
  const { programId, eventId, now } = program;
  const commands: Doc<"localEventBroadcastRehearsals">["commands"] = [];
  for (const commandType of ["switch_source", "switch_hold", "set_automatic_mode", "preview_source"] as const) {
    for (const status of ["queued", "claimed"] as const) {
      const id = await db.insert("eventMediaCommands", {
        programId,
        eventId,
        sessionId: sessions[0].id,
        commandType,
        status,
        sequence: commands.length + 1,
        actorSurface: "worker",
        publicFallbackLinks: [],
        createdAt: now,
        updatedAt: now,
      });
      commands.push({ case: `pending-${commandType}-${status}`, id });
    }
  }
  for (const status of ["succeeded", "cancelled"] as const) {
    const id = await db.insert("eventMediaCommands", {
      programId,
      eventId,
      sessionId: sessions[0].id,
      commandType: "switch_source",
      status,
      sequence: 77,
      observedState: "live",
      actorSurface: "worker",
      publicFallbackLinks: [],
      createdAt: now,
      updatedAt: now,
    });
    commands.push({
      case: status === "succeeded" ? "completed" : "cancelled",
      id,
    });
  }
  await db.patch(sessions[0].id, { pendingControlCommandId: commands[0].id });
  return commands;
}

export const seed = internalMutation({
  args,
  handler: async ({ db }, { runId }) => {
    guard(runId);
    const prior = await lookup(db, runId);
    if (prior) return publicManifest(await owned(db, runId));
    const program = await createProgram(db, runId);
    const { userId, communityId, eventId, ownerId, programId } = program;
    const { sources, slotIds, profileIds } = await createSources(db, program);
    const sessions = await createSessions(db, program, sources);
    const commands = await createCommands(db, program, sessions);
    const id = await db.insert("localEventBroadcastRehearsals", {
      runId,
      userId,
      ownerId,
      communityId,
      eventId,
      programId,
      profileIds,
      slotIds,
      sources,
      sessions,
      commands,
    });
    const manifest = await db.get(id);
    if (!manifest) throw Error("Manifest missing.");
    return publicManifest(manifest);
  },
});
