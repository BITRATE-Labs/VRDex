import type { AuthSubject } from "./_communityAuthority";
import {
  normalizeEventDraftUpdateInput,
  preserveOmittedEventDraftFields,
  sanitizeEventDraftInput,
  type EventDraftInput,
  type EventDraftUpdateInput,
  type EventOwnerDraftInput,
} from "./_eventInputs";
import { requireDateOnlyEventsEnabled } from "./_eventSchedule";
import { createSeriesFromEvent } from "./_eventSeries";
import type { SeriesRepeat } from "./_eventSeriesModel";
import { getEventBySlug, validateEventSlug } from "./_eventSlugs";
import type { Doc, Id } from "./_generated/dataModel";
import type { DatabaseReader, MutationCtx } from "./_generated/server";
import { userOwnsProfile } from "./_profileOwnership";
import { getPublishedCommunityBySlug, getPublishedWorldBySlug } from "./events.access";
import { linkedPublishedEventWorld, recordEventAuditEvent } from "./events.associations";
import { insertCommunityEventRecord } from "./events.creation";
import { suppliedEventDraftFields } from "./events.inputs";
import { updateCommunityEventRecord } from "./events.updates";

function apiOwnerAuthSubject(ownerUserId: Id<"users">): AuthSubject {
  return {
    tokenIdentifier: `api:user:${ownerUserId}`,
    issuer: "vrdex-api",
    subject: ownerUserId,
    displayName: "VRDex API",
  };
}

async function requireApiOwnedPublishedCommunity(
  db: DatabaseReader,
  communitySlug: string | undefined,
  ownerUserId: Id<"users">,
) {
  if (communitySlug === undefined) {
    throw new Error("Community slug is required for API event creation.");
  }

  const community = await getPublishedCommunityBySlug(db, communitySlug);

  if (community === undefined || !(await userOwnsProfile(db, community._id, ownerUserId))) {
    throw new Error("You do not have permission to create events for this community.");
  }

  return community;
}

export async function createCommunityEventForApiOwnerRecord(
  ctx: MutationCtx,
  args: EventDraftInput & {
    ownerUserId: Id<"users">;
    actorSurface?: "api" | "mcp";
    repeat?: SeriesRepeat;
  },
) {
  const input = sanitizeEventDraftInput(args);
  const community = await requireApiOwnedPublishedCommunity(ctx.db, input.communitySlug, args.ownerUserId);
  const world = await getPublishedWorldBySlug(ctx.db, input.worldSlug);
  const result = await insertCommunityEventRecord(ctx, {
    input,
    community,
    world,
    submitter: apiOwnerAuthSubject(args.ownerUserId),
    actorSurface: args.actorSurface ?? "api",
  });
  if (args.repeat === undefined) return { community, result };

  const event = (await ctx.db.get(result.eventId))!;
  const { seriesId } = await createSeriesFromEvent(ctx, event, args.repeat, args.ownerUserId, Date.now());
  return { community, result: { ...result, seriesId } };
}

export async function sanitizeOwnerEventInput(db: DatabaseReader, event: Doc<"events">, input: EventOwnerDraftInput) {
  const scheduleKind = input.scheduleKind ?? (input.startAt !== undefined ? "timed" : event.scheduleKind);
  if (scheduleKind === "date_only" && event.scheduleKind !== "date_only") requireDateOnlyEventsEnabled();
  const candidate = {
    ...input,
    scheduleKind,
    startAt: scheduleKind === "date_only" ? input.startAt : (input.startAt ?? event.startAt),
    eventDate: input.eventDate ?? event.eventDate,
  };
  const storedArtwork = await retainedPosterUrl(db, event, candidate.posterImageUrl);
  const sanitized = sanitizeEventDraftInput({ ...candidate, ...(storedArtwork ? { posterImageUrl: undefined } : {}) });
  return { ...sanitized, ...(storedArtwork ? { posterImageUrl: storedArtwork } : {}) };
}

export async function updateCommunityEventForApiOwnerRecord(
  ctx: MutationCtx,
  args: EventDraftUpdateInput & {
    currentSlug: string;
    ownerUserId: Id<"users">;
    actorSurface?: "api" | "mcp";
  },
) {
  const { db } = ctx;
  const validation = validateEventSlug(args.currentSlug);

  if (!validation.ok) {
    throw new Error("Current event code is invalid.");
  }

  const event = await getEventBySlug(db, validation.slug);

  if (event === null) {
    throw new Error("Event was not found.");
  }

  const communityProfileId = event.communityProfileId;

  if (communityProfileId === undefined || !(await userOwnsProfile(db, communityProfileId, args.ownerUserId))) {
    throw new Error("You do not have permission to update this event.");
  }

  const { community, result } = await applyOwnerEventUpdate(ctx, event, args, {
    kind: "api_owner",
    ownerUserId: args.ownerUserId,
    actorSurface: args.actorSurface ?? "api",
  });
  return { community, event, result };
}

type OwnerEventUpdateAuthority =
  | { kind: "api_owner"; ownerUserId: Id<"users">; actorSurface: "api" | "mcp" }
  | {
      kind: "staff";
      actorUserId: Id<"users">;
      preserveSlotAssociationIds?: Id<"eventSlots">[];
      preserveParticipantAssociationIds?: Id<"eventParticipants">[];
      preserveLineupConfirmation?: boolean;
      retainedLineupAssociations?: { participantIds: Id<"eventParticipants">[]; slotIds: Id<"eventSlots">[] };
    };

export async function applyOwnerEventUpdate(
  ctx: MutationCtx,
  event: Doc<"events">,
  args: EventDraftUpdateInput,
  authority: OwnerEventUpdateAuthority,
) {
  const { db } = ctx;
  const currentCommunity = event.communityProfileId === undefined ? null : await db.get(event.communityProfileId);

  if (currentCommunity === null) {
    throw new Error("Event community was not found.");
  }

  const updateFields = suppliedEventDraftFields(args);
  if (updateFields.size === 0) throw new Error("Invalid event update request");
  await validateTimezoneChange(db, event, args, updateFields);

  const normalizedUpdate = normalizeEventDraftUpdateInput(args);
  const input = await sanitizeOwnerEventInput(
    db,
    event,
    preserveOmittedEventDraftFields(normalizedUpdate, {
      title: event.title,
      startAt: event.startAt,
      eventDate: event.eventDate,
      venueLabel: event.venueLabel,
      communitySlug: currentCommunity.slug,
      doorsOpenAt: event.doorsOpenAt,
      endAt: event.endAt,
      timezone: event.timezone,
      summary: event.summary,
      notes: event.notes,
      sourceLabel: event.sourceLabel,
      sourceUrl: event.sourceUrl,
      posterImageUrl: event.posterImageUrl,
      bannerImageUrl: event.bannerImageUrl,
      thumbnailImageUrl: event.thumbnailImageUrl,
      watchMode: event.watchMode ?? "event_stream",
      watchSurfaceEnabled: event.watchSurfaceEnabled ?? false,
      mediaLinks: event.mediaLinks ?? [],
    }),
  );
  let community: Doc<"profiles">;
  if (authority.kind === "api_owner") {
    community = await requireApiOwnedPublishedCommunity(db, input.communitySlug, authority.ownerUserId);
  } else {
    if (input.communitySlug !== currentCommunity.slug)
      throw new Error("Staff updates cannot move an event to another community.");
    community = currentCommunity;
  }
  const world = updateFields.has("worldSlug")
    ? await getPublishedWorldBySlug(db, input.worldSlug)
    : await linkedPublishedEventWorld(db, event._id);
  const result = await updateCommunityEventRecord(ctx, {
    event,
    input,
    community,
    world,
    updateFields,
    ownerApiLineup: authority.kind === "api_owner",
    ...(authority.kind === "staff"
      ? {
          preserveSlotAssociationIds: authority.preserveSlotAssociationIds,
          preserveParticipantAssociationIds: authority.preserveParticipantAssociationIds,
          preserveLineupConfirmation: authority.preserveLineupConfirmation,
          retainedLineupAssociations: authority.retainedLineupAssociations,
        }
      : {}),
  });
  await recordEventAuditEvent(db, {
    eventId: event._id,
    ...(authority.kind === "api_owner"
      ? { actor: apiOwnerAuthSubject(authority.ownerUserId), actorSurface: authority.actorSurface }
      : { actorUserId: authority.actorUserId, actorSurface: "system" as const }),
    action: "updated",
    changedFields: [...updateFields],
    now: Date.now(),
  });

  return { community, result };
}

async function retainedPosterUrl(db: DatabaseReader, event: Doc<"events">, url: string | undefined) {
  if (!url?.startsWith("/")) return undefined;
  const match = url.match(/^\/api\/v0\/events\/([^/]+)\/artwork\/([^/]+)$/);
  const id = match && db.normalizeId("eventPosterArtwork", match[2]);
  const artwork = id ? await db.get(id) : null;
  if (
    !match ||
    match[1] !== event._id ||
    url !== event.posterImageUrl ||
    artwork?.state !== "published" ||
    artwork.eventId !== event._id
  ) {
    throw new Error("Poster image URL must be a valid URL.");
  }
  return url;
}

async function validateTimezoneChange(
  db: DatabaseReader,
  event: Doc<"events">,
  args: EventDraftUpdateInput,
  updateFields: ReadonlySet<keyof EventOwnerDraftInput>,
) {
  const clearsTimezone =
    args.timezone === null || (typeof args.timezone === "string" && args.timezone.trim().length === 0);
  if (clearsTimezone && args.scheduleKind !== "date_only" && !updateFields.has("slotLinks")) {
    const preservedSlot = await db
      .query("eventSlots")
      .withIndex("by_eventId_startAt", (query) => query.eq("eventId", event._id))
      .first();

    if (preservedSlot !== null) {
      throw new Error("Time zone cannot be cleared while event slots are preserved.");
    }
  }
}
