import type { Doc } from "./_generated/dataModel";
import { syncClubEventOperations } from "./_clubOperationEvents";
import { contributorStaffLock } from "./_eventContributorLock";
import { enqueueEventSync } from "./_eventSync";
import { clearEventRooms } from "./_eventSetRooms";
import { mutation, type DatabaseReader } from "./_generated/server";
import { canReadProfile } from "./_profilePermissions";

import { getEditableEventBySlug, requireAuthenticatedSubject } from "./events.access";
import { recordEventAuditEvent, syncEventPublication } from "./events.associations";
import { settleEventMediaForCancellation } from "./events.commands";
import { applyEventPublicationState } from "./events.creation";
import { optionalTrimmedText } from "./events.inputs";
import { ConvexError, v } from "convex/values";

export const setCommunityEventPublished = mutation({
  args: {
    currentSlug: v.string(),
    published: v.boolean(),
  },
  handler: async (ctx, args) => {
    const subject = await requireAuthenticatedSubject(ctx);
    const { event } = await getEditableEventBySlug(ctx, args.currentSlug, subject);
    if (event.moderationRemovedAt !== undefined) throw new ConvexError({ code: "REMOVED_EVENT" });
    const now = Date.now();
    const publicationState = args.published ? ("published" as const) : ("draft_private" as const);

    if (event.publicationState === publicationState) {
      return {
        eventId: event._id,
        slug: event.slug,
        publicationState,
        changed: false as const,
      };
    }

    if (args.published) {
      await requirePublishedCommunity(ctx.db, event);
    }

    await applyEventPublicationState(ctx, event, publicationState, subject, "browser", now);

    return {
      eventId: event._id,
      slug: event.slug,
      publicationState,
      changed: true as const,
    };
  },
});

export const setCommunityEventCancelled = mutation({
  args: {
    currentSlug: v.string(),
    cancelled: v.boolean(),
    reason: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const subject = await requireAuthenticatedSubject(ctx);
    const { event } = await getEditableEventBySlug(ctx, args.currentSlug, subject);
    if (event.moderationRemovedAt !== undefined) throw new ConvexError({ code: "REMOVED_EVENT" });
    const eventStatus = args.cancelled ? ("cancelled" as const) : ("scheduled" as const);
    const reason = optionalTrimmedText(args.reason, "Cancellation reason", 500);

    if (args.cancelled && reason === undefined) {
      throw new Error("A cancellation reason is required.");
    }

    if (event.eventStatus === eventStatus) {
      return {
        eventId: event._id,
        eventStatus,
        changed: false as const,
        previousUpdatedAt: event.updatedAt,
        updatedAt: event.updatedAt,
      };
    }

    if (!args.cancelled && event.publicationState === "published") {
      await requirePublishedCommunity(ctx.db, event);
    }

    const now = Date.now();
    await ctx.db.patch(event._id, { eventStatus, updatedAt: now, ...contributorStaffLock(event, now) });
    await syncClubEventOperations(ctx, event._id, args.cancelled);
    if (args.cancelled) {
      await clearEventRooms(ctx, event._id);
      await settleEventMediaForCancellation(ctx.db, event, subject, now);
    }
    await syncEventPublication(ctx.db, event._id, now);
    await recordEventAuditEvent(ctx.db, {
      eventId: event._id,
      actor: subject,
      actorSurface: "browser",
      action: args.cancelled ? "cancelled" : "restored",
      changedFields: ["eventStatus"],
      ...(reason === undefined ? {} : { reason }),
      now,
    });
    await enqueueEventSync(ctx.db, ctx.scheduler, event._id, "upsert");

    return {
      eventId: event._id,
      eventStatus,
      changed: true as const,
      previousUpdatedAt: event.updatedAt,
      updatedAt: now,
    };
  },
});

async function requirePublishedCommunity(db: DatabaseReader, event: Doc<"events">) {
  if (event.communityProfileId === undefined) {
    throw new Error("A community is required before publishing this event.");
  }
  const community = await db.get(event.communityProfileId);
  if (community === null || community.profileType !== "community" || !canReadProfile("public", community)) {
    throw new Error("The event community must be public before publishing.");
  }
}
