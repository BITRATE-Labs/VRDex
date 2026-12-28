import type { AuthSubject } from "./_communityAuthority";
import { contributorStaffLock } from "./_eventContributorLock";
import type { SanitizedEventDraftInput, SanitizedEventOwnerDraftInput } from "./_eventInputs";
import { replaceEventLineup } from "./_eventLineup";
import { eventPathForSlugs } from "./_eventPaths";
import { eventDateForInstant, normalizeEventSchedule } from "./_eventSchedule";
import { enqueueEventSync } from "./_eventSync";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { reindexEventSearchDocument } from "./_searchDocuments";
import { ensureShortLinkForTarget } from "./_shortLinks";
import {
  participantLinksWithSlotPerformers,
  recordEventAuditEvent,
  replaceEventParticipants,
  replaceEventWorldLink,
  syncEventPublication,
} from "./events.associations";
import { optionalValue } from "./events.inputs";
import { replaceEventSlots } from "./events.slots";
import { ConvexError } from "convex/values";

export async function insertCommunityEventRecord(
  ctx: MutationCtx,
  options: {
    input: SanitizedEventDraftInput & Pick<SanitizedEventOwnerDraftInput, "lineup" | "venueLabel">;
    community: Doc<"profiles">;
    world?: Doc<"worlds">;
    submitter: AuthSubject;
    publicationState?: Doc<"events">["publicationState"];
    actorSurface?: Doc<"eventAuditEvents">["actorSurface"];
    occurrence?: { seriesId: Id<"eventSeries">; occurrenceDate: string };
  },
) {
  const { db } = ctx;
  const { community, input, submitter, world } = options;
  const now = Date.now();
  const publicationState = options.publicationState ?? "published";
  const eventId = await db.insert("events", {
    title: input.title,
    sortTitle: input.sortTitle,
    ...normalizeEventSchedule({
      kind: "timed",
      startAt: input.startAt,
      date: eventDateForInstant(input.startAt, input.timezone),
      timeZone: input.timezone,
    }),
    ...optionalValue("doorsOpenAt", input.doorsOpenAt),
    ...optionalValue("endAt", input.endAt),
    ...optionalValue("timezone", input.timezone),
    communityProfileId: community._id,
    communityName: community.displayName,
    ...optionalValue("venueLabel", input.venueLabel),
    ...optionalValue("summary", input.summary),
    ...optionalValue("notes", input.notes),
    ...optionalValue("posterImageUrl", input.posterImageUrl),
    ...optionalValue("bannerImageUrl", input.bannerImageUrl),
    ...optionalValue("thumbnailImageUrl", input.thumbnailImageUrl),
    watchMode: input.watchMode,
    watchSurfaceEnabled: input.watchSurfaceEnabled,
    mediaLinks: input.mediaLinks,
    sourceType: "community",
    sourceLabel: input.sourceLabel,
    ...optionalValue("sourceUrl", input.sourceUrl),
    submitter,
    eventStatus: "scheduled",
    publicationState,
    ...(publicationState === "published" ? { publishedAt: now } : {}),
    createdAt: now,
    updatedAt: now,
    ...(options.occurrence ? { ...options.occurrence, overrides: [] } : {}),
  });
  const shortLink = await ensureShortLinkForTarget(db, { targetType: "event", targetId: eventId }, now);
  const slug = shortLink.code;
  await db.patch(eventId, { slug });
  const event = await db.get(eventId);
  if (event === null) {
    throw new Error("Event creation did not persist.");
  }

  await replaceEventWorldLink(db, event, world, now);
  const participantLinks = participantLinksWithSlotPerformers(input);
  if (input.lineup !== undefined) await replaceEventLineup(db, event, input.lineup, now);
  else {
    await replaceEventSlots(db, eventId, input.startAt, input.slotLinks, now);
    await replaceEventParticipants(db, event, participantLinks, now);
  }

  await recordEventAuditEvent(db, {
    eventId,
    actor: submitter,
    actorSurface: options.actorSurface ?? "api",
    action: "created",
    changedFields: ["event", "slots", "participants", "world"],
    now,
  });

  if (publicationState === "published") {
    const roleLabels =
      input.lineup?.flatMap((row) => (row.roleLabel ? [row.roleLabel] : [])) ??
      participantLinks.map((participant) => participant.roleLabel);
    await reindexEventSearchDocument(db, event, { community, world, roleLabels }, now);
  }
  await enqueueEventSync(db, ctx.scheduler, eventId, "upsert");

  return {
    eventId,
    slug,
    eventPath: eventPathForSlugs(community.slug, slug),
    shortLinkCode: shortLink.code,
    shortLinkPath: shortLink.shortLinkPath,
  };
}

/** Writes a changed publication state with its search, audit, and sync side effects (one enqueue). */
export async function applyEventPublicationState(
  ctx: MutationCtx,
  event: Doc<"events">,
  publicationState: Doc<"events">["publicationState"],
  actor: AuthSubject,
  actorSurface: Doc<"eventAuditEvents">["actorSurface"],
  now: number,
): Promise<void> {
  if (event.draftDiscardedAt !== undefined) throw new ConvexError({ code: "REMOVED_EVENT" });
  const published = publicationState === "published";
  await ctx.db.patch(event._id, {
    publicationState,
    ...(published ? { publishedAt: event.publishedAt ?? now, seriesRetiredAt: undefined } : {}),
    updatedAt: now,
    ...contributorStaffLock(event, now),
  });
  await syncEventPublication(ctx.db, event._id, now);
  await recordEventAuditEvent(ctx.db, {
    eventId: event._id,
    actor,
    actorSurface,
    action: published ? "published" : "unpublished",
    changedFields: ["publicationState"],
    now,
  });
  await enqueueEventSync(ctx.db, ctx.scheduler, event._id, "upsert", event);
}
