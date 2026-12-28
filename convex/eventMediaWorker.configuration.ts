import { parseMediaSettings, resolveDestinationProfile } from "../workers/restream/broadcast-profiles.mjs";
import {
  EVENT_BROADCAST_MAX_OUTPUTS,
  EVENT_BROADCAST_MAX_SCENES,
  EVENT_BROADCAST_MAX_SOURCES,
  effectiveBroadcastPolicy,
  workerSessionArgs,
} from "./_eventBroadcastInputs";
import {
  assignedEventMediaSource,
  broadcastInputPublicUrl,
  eventMediaSourceWorkerDescriptor,
  eventProfileBroadcastInputChoices,
  resolveBroadcastInput,
} from "./_eventBroadcastSources";
import { eventOutputIsAuthorized } from "./_eventOutputSetup";
import type { Doc } from "./_generated/dataModel";
import { mutation, type MutationCtx } from "./_generated/server";
import { canReadProfile } from "./_profilePermissions";
import { authenticate, owns, records, reject } from "./eventMediaWorker.session";

function posterForWorker(event: Doc<"events">): string | undefined {
  if (!event.posterImageUrl?.startsWith(`/api/v0/events/${event._id}/artwork/`)) return event.posterImageUrl;
  try {
    return new URL(event.posterImageUrl, process.env.SITE_URL ?? "https://vrdex.net").href;
  } catch {
    return undefined;
  }
}

type WorkerRecords = NonNullable<Awaited<ReturnType<typeof records>>>;
type Slot = Doc<"eventSlots">;
type Source = Doc<"eventMediaSources">;

async function profileInput(ctx: MutationCtx, slot: Slot, profileId: NonNullable<Slot["personProfileId"]>) {
  const profile = await ctx.db.get(profileId);
  return profile && canReadProfile("public", profile)
    ? resolveBroadcastInput({
        choices: eventProfileBroadcastInputChoices(profile),
        explicitInput: slot.broadcastInput,
        legacySelectedStreamId: slot.selectedStreamId,
      })
    : undefined;
}

async function projectProfile(
  ctx: MutationCtx,
  { program, event }: WorkerRecords,
  slot: Slot,
  profileId: NonNullable<Slot["personProfileId"]>,
  source: Source | null,
) {
  const input = await profileInput(ctx, slot, profileId);
  const publicUrl = input ? broadcastInputPublicUrl(input) : undefined;
  if (input && !source) {
    const id = await ctx.db.insert("eventMediaSources", {
      programId: program._id,
      eventId: event._id,
      key: `slot-${slot._id}`,
      position: slot.position,
      type: input.kind === "vrcdn" ? "vrcdn_link" : "twitch_watch",
      input,
      revision: 1,
      purpose: "program",
      state: "ready",
      label: slot.displayLabel,
      eventSlotId: slot._id,
      sourceProfileId: profileId,
      profileProjection: true,
      projectionAvailable: true,
      publicUrl,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    source = await ctx.db.get(id);
  } else if (
    source &&
    (source.publicUrl !== publicUrl ||
      source.profileProjection !== true ||
      source.projectionAvailable !== !!input ||
      source.sourceProfileId !== profileId)
  ) {
    await ctx.db.patch(source._id, {
      publicUrl,
      input,
      revision: (source.revision ?? 1) + 1,
      ...(input ? { type: input.kind === "vrcdn" ? ("vrcdn_link" as const) : ("twitch_watch" as const) } : {}),
      profileProjection: true,
      projectionAvailable: !!input,
      sourceProfileId: profileId,
      updatedAt: Date.now(),
    });
    source = await ctx.db.get(source._id);
  }
  return source;
}

async function revokeProjection(ctx: MutationCtx, source: Source) {
  if (source.profileProjection !== true || source.projectionAvailable !== false || source.publicUrl !== undefined)
    await ctx.db.patch(source._id, {
      profileProjection: true,
      projectionAvailable: false,
      publicUrl: undefined,
      input: undefined,
      revision: (source.revision ?? 1) + 1,
      updatedAt: Date.now(),
    });
}

async function sourceForSlot(ctx: MutationCtx, found: WorkerRecords, slot: Slot) {
  const { program } = found;
  let source = await ctx.db
    .query("eventMediaSources")
    .withIndex("by_programId_key", (q) => q.eq("programId", program._id).eq("key", `slot-${slot._id}`))
    .first();
  if (slot.personProfileId) return projectProfile(ctx, found, slot, slot.personProfileId, source);
  if (source && (source.profileProjection || source.sourceProfileId)) {
    await revokeProjection(ctx, source);
    source = null;
  }
  if (source) return source;
  return (
    (
      await ctx.db
        .query("eventMediaSources")
        .withIndex("by_programId_eventSlotId", (q) => q.eq("programId", program._id).eq("eventSlotId", slot._id))
        .take(EVENT_BROADCAST_MAX_SOURCES + 1)
    ).find(
      (s) =>
        s.eventSlotId === slot._id &&
        !s.profileProjection &&
        s.state !== "disabled" &&
        s.projectionAvailable !== false &&
        !(s.sourceProfileId && s.key === `slot-${slot._id}`),
    ) ?? null
  );
}

async function schedule(ctx: MutationCtx, found: WorkerRecords) {
  const { program, event } = found;
  const authored = await ctx.db
    .query("eventSlots")
    .withIndex("by_eventId_startAt", (q) => q.eq("eventId", event._id))
    .take(65);
  if (authored.length > 64) throw new Error("Event schedule exceeds worker limits.");
  const slots = [];
  const assignedSlots = new Set<string>();
  for (const slot of authored) {
    const assigned = await assignedEventMediaSource(ctx.db, program._id, slot);
    if (assigned) assignedSlots.add(slot._id);
    // Refresh projections even when an assignment overrides the projected source.
    const projected = await sourceForSlot(ctx, found, slot);
    const source = assigned ?? projected;
    slots.push({
      slotKey: slot._id,
      sourceId: source?._id,
      startAt: slot.startAt,
      endAt: slot.endAt,
      available:
        source !== null &&
        source.state !== "disabled" &&
        source.projectionAvailable !== false &&
        eventMediaSourceWorkerDescriptor(source) !== undefined,
    });
  }
  return { slots, authored, assignedSlots };
}

async function configurationRecords(
  ctx: MutationCtx,
  { program, event }: WorkerRecords,
  { authored, assignedSlots }: Awaited<ReturnType<typeof schedule>>,
) {
  // Index each current slot plus unbound manual sources. Detached projections
  // cannot consume the bound or hide later authored/manual sources.
  const sources = [];
  for (const slotId of [undefined, ...authored.map((slot) => slot._id)]) {
    const eligible = await ctx.db
      .query("eventMediaSources")
      .withIndex("by_programId_eventSlotId", (q) => q.eq("programId", program._id).eq("eventSlotId", slotId))
      .filter((q) =>
        q.and(
          q.eq(q.field("eventId"), event._id),
          q.neq(q.field("state"), "disabled"),
          q.neq(q.field("projectionAvailable"), false),
          q.neq(q.field("key"), slotId && assignedSlots.has(slotId) ? `slot-${slotId}` : null),
        ),
      )
      .take(EVENT_BROADCAST_MAX_SOURCES + 1 - sources.length);
    sources.push(...eligible);
    if (sources.length > EVENT_BROADCAST_MAX_SOURCES)
      throw new Error("Event broadcast configuration exceeds worker limits.");
  }
  const [scenes, outputs] = await Promise.all([
    ctx.db
      .query("eventMediaScenes")
      .withIndex("by_programId_position", (q) => q.eq("programId", program._id))
      .take(EVENT_BROADCAST_MAX_SCENES + 1),
    ctx.db
      .query("eventMediaOutputs")
      .withIndex("by_programId_key", (q) => q.eq("programId", program._id))
      .take(EVENT_BROADCAST_MAX_OUTPUTS + 1),
  ]);
  if (
    sources.length > EVENT_BROADCAST_MAX_SOURCES ||
    scenes.length > EVENT_BROADCAST_MAX_SCENES ||
    outputs.length > EVENT_BROADCAST_MAX_OUTPUTS
  ) {
    throw new Error("Event broadcast configuration exceeds worker limits.");
  }
  return { sources, scenes, outputs };
}

function descriptors(sources: Source[], event: WorkerRecords["event"], authored: Slot[]) {
  return sources
    .filter(
      (s) =>
        s.eventId === event._id &&
        s.state !== "disabled" &&
        s.projectionAvailable !== false &&
        (!s.eventSlotId || authored.some((slot) => slot._id === s.eventSlotId)),
    )
    .flatMap((source) => {
      const descriptor = eventMediaSourceWorkerDescriptor(source);
      return descriptor ? [descriptor] : [];
    });
}
function destinations({ session, event }: WorkerRecords, outputs: Doc<"eventMediaOutputs">[]) {
  return outputs
    .filter(
      (o) =>
        o.eventId === event._id &&
        eventOutputIsAuthorized(event, o) &&
        ["ready", "active"].includes(o.state) &&
        (!session.destinationProfiles || session.destinationProfiles.some((d) => d.outputId === o._id)),
    )
    .map((o) => ({
      id: o._id,
      key: o.key,
      type: o.type,
      playbackLinks: o.playbackLinks,
      credential: o.credential,
      vrcdnSetup: o.vrcdnSetup,
      twitchSetup: o.twitchSetup,
      managedConnection: o.managedConnection,
      profile:
        session.destinationProfiles?.find((d) => d.outputId === o._id)?.profile ??
        resolveDestinationProfile({
          settings: session.mediaSettings,
          destination: o.managedConnection?.provider ?? (o.type === "vrcdn" ? "vrcdn" : "twitch"),
        }),
      simulcastEnabled: session.destinationProfiles ? o._id !== session.outputId : (o.simulcastEnabled ?? false),
      compliance: o.compliance,
    }));
}
export async function configuration(ctx: MutationCtx, found: WorkerRecords) {
  const { session, program, event } = found;
  const timeline = await schedule(ctx, found);
  const { slots, authored } = timeline;
  const { sources, scenes, outputs } = await configurationRecords(ctx, found, timeline);
  const deadline = session.runtimeDeadlineAt ?? Date.now() + 43200000;
  if (session.runtimeDeadlineAt === undefined) await ctx.db.patch(session._id, { runtimeDeadlineAt: deadline });
  return {
    connectionTest: session.connectionTest,
    posterImageUrl: posterForWorker(event),
    programId: program._id,
    eventId: event._id,
    outputId: session.outputId,
    committedIntent: session.committedIntent,
    intentSequence: session.intentSequence,
    lineupCursor: session.lineupCursor,
    pendingOperation: session.pendingControlCommandId ? await ctx.db.get(session.pendingControlCommandId) : null,
    allocation: session.allocation,
    destinationProfiles: session.destinationProfiles,
    mediaSettings: parseMediaSettings(session.mediaSettings),
    controlProtocolVersion: session.controlProtocolVersion,
    currentSourceId: session.currentSourceId ?? program.currentSourceId,
    currentSceneId: session.currentSceneId ?? program.currentSceneId,
    sessionDeadline: deadline,
    stopped: event.eventStatus !== "scheduled" || session.stopRequestedAt !== undefined,
    mode: session.committedIntent
      ? session.committedIntent.kind === "slate"
        ? "hold"
        : session.committedIntent.kind
      : (session.broadcastMode ?? "automatic"),
    policy: effectiveBroadcastPolicy(program.broadcastPolicy),
    slots,
    sources: descriptors(sources, event, authored),
    scenes: scenes
      .filter((s) => s.eventId === event._id)
      .map((s) => ({ id: s._id, key: s.key, type: s.type, sourceId: s.sourceId })),
    outputs: destinations(found, outputs),
  };
}

export const refreshConfiguration = mutation({
  args: workerSessionArgs,
  handler: async (ctx, args) => {
    authenticate(args);
    const found = await records(ctx, args);
    if (!found || !owns(found.session, args, Date.now()))
      return reject(ctx, args, "Session ownership is stale or expired.");
    return { granted: true as const, serverNow: Date.now(), configuration: await configuration(ctx, found) };
  },
});
