import {
  parseBroadcastInputUrl,
  normalizeBroadcastInput,
  broadcastInputKey,
  broadcastInputPublicUrl,
} from "./_broadcastInputUrl";
import { v, type Infer } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { DatabaseReader, DatabaseWriter } from "./_generated/server";
import { eventMediaSourceStateValidator } from "./_eventMediaControl";
import { canReadProfile } from "./_profilePermissions";
import { publicProfileOutboundLinks } from "./_profilePublic";
import { parseVrcdnStreamLinks } from "./_vrcdnLinks";
import { twitchLoginFromUrl } from "./_twitchLinks";

export {
  parseBroadcastInputUrl,
  normalizeBroadcastInput,
  broadcastInputKey,
  broadcastInputPublicUrl,
} from "./_broadcastInputUrl";

export const broadcastInputValidator = v.union(
  v.object({ kind: v.literal("vrcdn"), streamId: v.string() }),
  v.object({ kind: v.literal("twitch"), channel: v.string() }),
  v.object({ kind: v.literal("direct_media"), url: v.string() }),
);
export type BroadcastInputRef = Infer<typeof broadcastInputValidator>;
export type BroadcastInputChoice = { input: BroadcastInputRef; key: string; label: string };

function linkedBroadcastInput(link: ReturnType<typeof publicProfileOutboundLinks>[number]) {
  const stream = parseVrcdnStreamLinks(link.url);
  const channel = link.type === "twitch" ? twitchLoginFromUrl(link.url) : null;
  const input: BroadcastInputRef | undefined =
    stream && !stream.directVideoUrl
      ? { kind: "vrcdn", streamId: stream.streamId }
      : channel
        ? { kind: "twitch", channel }
        : undefined;
  return input;
}

export function eventProfileBroadcastInputChoices(profile: Doc<"profiles">): BroadcastInputChoice[] {
  if (!canReadProfile("public", profile)) return [];
  const choices = new Map<string, BroadcastInputChoice>();
  for (const link of publicProfileOutboundLinks(profile, "discovery")) {
    const input = linkedBroadcastInput(link);
    if (input) {
      const key = broadcastInputKey(input);
      if (!choices.has(key))
        choices.set(key, { input, key, label: input.kind === "vrcdn" ? input.streamId : input.channel });
    }
  }
  return [...choices.values()].sort((a, b) => Number(a.input.kind === "twitch") - Number(b.input.kind === "twitch"));
}

export function resolveBroadcastInput({
  choices,
  explicitInput,
  legacySelectedStreamId,
}: {
  choices: readonly BroadcastInputChoice[];
  explicitInput?: BroadcastInputRef;
  legacySelectedStreamId?: string;
}): BroadcastInputRef | undefined {
  const explicitKey = explicitInput
    ? broadcastInputKey(explicitInput)
    : legacySelectedStreamId === undefined
      ? undefined
      : `vrcdn:${legacySelectedStreamId}`;
  if (explicitKey !== undefined) return choices.find((choice) => choice.key === explicitKey)?.input;
  const vrcdn = choices.filter((choice) => choice.input.kind === "vrcdn");
  return vrcdn.length === 0
    ? choices.find((choice) => choice.input.kind === "twitch")?.input
    : vrcdn.length === 1
      ? vrcdn[0]?.input
      : undefined;
}

/** Normalize legacy provider rows without interpreting unrelated asset kinds. */
export function eventMediaSourceBroadcastInput(
  source: Pick<Doc<"eventMediaSources">, "input" | "type" | "publicUrl">,
): BroadcastInputRef | undefined {
  if (source.input !== undefined) return normalizeBroadcastInput(source.input);
  if (!source.publicUrl || (source.type !== "vrcdn_link" && source.type !== "twitch_watch")) return undefined;
  try {
    const input = parseBroadcastInputUrl(source.publicUrl);
    return (source.type === "vrcdn_link" ? input.kind === "vrcdn" : input.kind === "twitch") ? input : undefined;
  } catch {
    return undefined;
  }
}

export function authoredBroadcastInput({
  value,
  previous,
  samePerson,
  profile,
}: {
  value?: BroadcastInputRef | null;
  previous?: BroadcastInputRef;
  samePerson: boolean;
  profile?: Doc<"profiles"> | null;
}): BroadcastInputRef | undefined {
  const input = value === undefined ? (samePerson ? previous : undefined) : (value ?? undefined);
  if (input === undefined) return undefined;
  normalizeBroadcastInput(input);
  if (
    !(samePerson && previous && broadcastInputKey(previous) === broadcastInputKey(input)) &&
    (!profile || !eventProfileBroadcastInputChoices(profile).some((choice) => choice.key === broadcastInputKey(input)))
  ) {
    throw new Error("Broadcast input must belong to the performer's public inputs.");
  }
  return input;
}

/** Internal descriptors still pass through the relay's deployment allowlist and
 * public-address checks. Public authoring accepts only BroadcastInputRef URLs.
 */
export function eventMediaSourceWorkerDescriptor(source: Doc<"eventMediaSources">) {
  const input = eventMediaSourceBroadcastInput(source);
  const descriptor = {
    id: source._id,
    key: source.key,
    type: source.type,
    eventId: source.eventId,
    eventSlotId: source.eventSlotId,
    revision: source.revision ?? 1,
    privateConfigRef: source.privateConfigRef,
  };
  if (input) return { ...descriptor, input, publicUrl: broadcastInputPublicUrl(input) };
  if (
    source.input === undefined &&
    source.publicUrl &&
    (source.type === "rtmp_source" || source.type === "vrcdn_link")
  ) {
    return { ...descriptor, input: undefined, publicUrl: source.publicUrl };
  }
  return undefined;
}

function isProfileProjection(source: Doc<"eventMediaSources">) {
  return (
    source.profileProjection ||
    (source.eventSlotId !== undefined &&
      source.sourceProfileId !== undefined &&
      source.key === `slot-${source.eventSlotId}`)
  );
}
async function overrideSlotAvailable(db: DatabaseReader, source: Doc<"eventMediaSources">) {
  if (!source.eventSlotId || !source.key.startsWith("override-")) return true;
  const slot = await db.get(source.eventSlotId);
  return slot?.eventId === source.eventId;
}

export async function eventMediaSourceProjectionAvailable(db: DatabaseReader, source: Doc<"eventMediaSources">) {
  if (!isProfileProjection(source)) return overrideSlotAvailable(db, source);
  const slot = source.eventSlotId === undefined ? null : await db.get(source.eventSlotId);
  if (!slot?.personProfileId || slot.eventId !== source.eventId) return false;
  // A replacement can use the same channel. Keep a legacy projection without
  // an ID playable, but never use a known previous artist's projection.
  if (source.sourceProfileId !== undefined && source.sourceProfileId !== slot.personProfileId) return false;
  if (await assignedEventMediaSource(db, source.programId, slot)) return false;
  const profile = await db.get(slot.personProfileId);
  if (!profile || !canReadProfile("public", profile)) return false;
  const input = resolveBroadcastInput({
    choices: eventProfileBroadcastInputChoices(profile),
    explicitInput: slot.broadcastInput,
    legacySelectedStreamId: slot.selectedStreamId,
  });
  return (
    input !== undefined && broadcastInputPublicUrl(input) === source.publicUrl && source.projectionAvailable !== false
  );
}

/** Event inputs assigned to a slot take precedence over its profile links. */
export async function assignedEventMediaSource(
  db: DatabaseReader,
  programId: Id<"eventMediaPrograms">,
  slot: Doc<"eventSlots">,
) {
  const source = await db
    .query("eventMediaSources")
    .withIndex("by_programId_key", (q) => q.eq("programId", programId).eq("key", `override-${slot._id}`))
    .unique();
  return source?.eventSlotId === slot._id &&
    source.eventId === slot.eventId &&
    source.state !== "disabled" &&
    source.projectionAvailable !== false &&
    eventMediaSourceWorkerDescriptor(source)
    ? source
    : null;
}

export async function resetSlotAssignmentForPerformerChange(
  db: DatabaseWriter,
  previous: Doc<"eventSlots">,
  next: Pick<Doc<"eventSlots">, "personProfileId" | "displayLabel">,
  now: number,
  options?: { billingReplaced: boolean },
) {
  if (
    !options?.billingReplaced &&
    previous.personProfileId === next.personProfileId &&
    (next.personProfileId !== undefined || previous.displayLabel === next.displayLabel)
  )
    return;
  for await (const source of db
    .query("eventMediaSources")
    .withIndex("by_eventSlotId", (q) => q.eq("eventSlotId", previous._id))) {
    if (source.eventId !== previous.eventId || source.key !== `override-${previous._id}` || source.state === "disabled")
      continue;
    await db.patch(source._id, { state: "disabled", updatedAt: now });
    const program = await db.get(source.programId);
    const session = program?.activeSessionId ? await db.get(program.activeSessionId) : null;
    if (session?.resumeSource?.sourceId === source._id) {
      await db.patch(session._id, { resumeSource: undefined });
    }
  }
}

/** Bound usable rows, not disabled history or unavailable profile projections. */
export async function listUsableEventMediaSources(
  db: DatabaseReader,
  programId: Id<"eventMediaPrograms">,
  limit: number,
) {
  if (limit <= 0) return [];
  const states = eventMediaSourceStateValidator.members
    .map((state) => state.value)
    .filter((state) => state !== "disabled");
  const rows = (
    await Promise.all(
      states.map(async (state) => {
        const usable: Doc<"eventMediaSources">[] = [];
        // Iterate the index so preexisting detached rows cannot exhaust a take(limit).
        // Retain at most limit rows per state instead of collecting source history.
        for await (const source of db
          .query("eventMediaSources")
          .withIndex("by_programId_state_position", (q) => q.eq("programId", programId).eq("state", state))) {
          if (await eventMediaSourceProjectionAvailable(db, source)) {
            usable.push(source);
            if (usable.length >= limit) break;
          }
        }
        return usable;
      }),
    )
  ).flat();
  return rows.sort((a, b) => a.position - b.position || a.key.localeCompare(b.key)).slice(0, limit);
}
