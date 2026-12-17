import { canReadCategory, readClubVisibility, requireClubPermission, resolveClubActor } from "./_clubAccess";
import { eventInstanceAssociationStateValidator } from "./_communityTelemetry";
import { resolveEventRecapWindow, validateRecapRange } from "./_eventRecapWindow";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { isManagedIntegrationSession, readCollectionSubject, readManagedIntegration } from "./_groupObservationPolicy";
import { requireSubject } from "./communityTelemetry.policy";
import { invalidateEventRecapJob } from "./communityTelemetry.recap";
import { v } from "convex/values";

function eventCommunity(ctx: MutationCtx, slug: string) {
  return ctx.db.query("profiles").withIndex("by_slug", (q) => q.eq("slug", slug.trim().toLowerCase()));
}
function requireCommunity(
  profile: Doc<"profiles"> | null,
): asserts profile is Doc<"profiles"> & { profileType: "community" } {
  if (!profile || profile.profileType !== "community") throw new Error("You do not have access to this action.");
}
async function requireRecapManagement(ctx: QueryCtx | MutationCtx, profile: Doc<"profiles">) {
  const actor = await resolveClubActor(ctx, profile._id);
  requireClubPermission(actor, "manage_events");
  const visibility = await readClubVisibility(ctx.db, profile._id);
  if (!canReadCategory(actor, visibility, "event_recaps")) throw new Error("You do not have access to this category.");
}
async function scheduleEventRollup(
  ctx: MutationCtx,
  communityProfileId: Id<"profiles">,
  event: Doc<"events">,
  startAt: number,
  now: number,
) {
  await ctx.scheduler.runAfter(0, internal.communityTelemetry.recomputeRollup, {
    communityProfileId,
    eventId: event._id,
    grain: "event",
    bucketStartAt: startAt,
    bucketEndAt: event.endAt ?? startAt + 6 * 60 * 60_000,
    now,
  });
}

export const setEventRecapEnd = mutation({
  args: { communitySlug: v.string(), eventId: v.id("events"), endAt: v.union(v.number(), v.null()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const profile = await eventCommunity(ctx, args.communitySlug).unique();
    requireCommunity(profile);
    await requireRecapManagement(ctx, profile);
    const event = await ctx.db.get(args.eventId);
    const integration = await readManagedIntegration(ctx.db, profile._id);
    if (
      !event ||
      event.communityProfileId !== profile._id ||
      event.startAt === undefined ||
      event.scheduleKind === "date_only" ||
      !integration
    )
      throw new Error("Event recap was not found.");
    const next = { ...event, recapEndAt: args.endAt ?? undefined };
    if (args.endAt !== null) validateRecapRange(event.startAt, args.endAt);
    const window = await resolveEventRecapWindow(ctx.db, next, integration);
    if (!window?.sessionIds.length) throw new Error("Event recap was not found.");
    validateRecapRange(window.startAt, window.endAt);
    await ctx.db.patch(event._id, { recapEndAt: next.recapEndAt });
    await invalidateEventRecapJob(ctx, event._id);
    await ctx.scheduler.runAfter(0, internal.communityTelemetry.recomputeRollup, {
      communityProfileId: profile._id,
      eventId: event._id,
      grain: "event",
      bucketStartAt: window.startAt,
      bucketEndAt: window.endAt,
    });
    return null;
  },
});

export const getInstanceEventAssociation = query({
  args: { communitySlug: v.string(), sessionId: v.id("instanceSessions") },
  returns: v.union(
    v.null(),
    v.object({
      eventId: v.id("events"),
      title: v.string(),
      performerChanges: v.array(v.object({ at: v.number(), performerLabel: v.string() })),
    }),
  ),
  handler: async (ctx, args) => {
    const profile = await ctx.db
      .query("profiles")
      .withIndex("by_slug", (q) => q.eq("slug", args.communitySlug))
      .unique();
    if (!profile) throw new Error("You do not have access to this action.");
    await requireRecapManagement(ctx, profile);
    const session = await ctx.db.get(args.sessionId);
    if (!session) throw new Error("Instance was not found.");
    const integration = await readManagedIntegration(ctx.db, profile._id);
    if (!isManagedIntegrationSession(integration, profile._id, session))
      throw new Error("Instance belongs to an earlier group connection.");
    const association = await ctx.db
      .query("eventInstanceAssociations")
      .withIndex("by_sessionId_state", (q) => q.eq("sessionId", session._id).eq("state", "confirmed"))
      .first();
    if (!association) return null;
    const event = await ctx.db.get(association.eventId);
    if (!event || event.communityProfileId !== profile._id) return null;
    const slots = await ctx.db
      .query("eventSlots")
      .withIndex("by_eventId_reviewState_startAt", (q) => q.eq("eventId", event._id).eq("reviewState", "confirmed"))
      .take(100);
    return {
      eventId: event._id,
      title: event.title,
      performerChanges: slots.map((slot) => ({ at: slot.startAt, performerLabel: slot.displayLabel })),
    };
  },
});

export const associateEventInstance = mutation({
  args: {
    communitySlug: v.string(),
    eventId: v.id("events"),
    sessionId: v.id("instanceSessions"),
  },
  handler: async (ctx, args) => {
    const [profile, event, session] = await Promise.all([
      eventCommunity(ctx, args.communitySlug).first(),
      ctx.db.get(args.eventId),
      ctx.db.get(args.sessionId),
    ]);
    const actor = await requireSubject(ctx);
    requireCommunity(profile);
    await requireRecapManagement(ctx, profile);
    if (!event || !session) throw new Error("Event or instance was not found.");
    if (event.communityProfileId !== profile._id) throw new Error("Event and instance must belong to this community.");
    if (event.startAt === undefined || event.scheduleKind === "date_only")
      throw new Error("Set an event time before associating instances.");
    const integration = await readManagedIntegration(ctx.db, profile._id);
    if (!isManagedIntegrationSession(integration, profile._id, session))
      throw new Error("Instance belongs to an earlier group connection.");
    const now = Date.now();
    const existing = await ctx.db
      .query("eventInstanceAssociations")
      .withIndex("by_sessionId_state", (q) => q.eq("sessionId", session._id).eq("state", "confirmed"))
      .first();
    if (existing && existing.eventId !== event._id) throw new Error("Instance is already confirmed for another event.");
    if (existing) return existing._id;
    const associationId = await ctx.db.insert("eventInstanceAssociations", {
      eventId: event._id,
      sessionId: session._id,
      communityProfileId: profile._id,
      source: "manual",
      confidence: 1,
      state: "confirmed",
      actor,
      reviewedAt: now,
      createdAt: now,
      updatedAt: now,
    });
    await invalidateEventRecapJob(ctx, event._id);
    await scheduleEventRollup(ctx, profile._id, event, event.startAt, now);
    return associationId;
  },
});

export const reviewAssociationSuggestion = mutation({
  args: {
    communitySlug: v.string(),
    associationId: v.id("eventInstanceAssociations"),
    state: eventInstanceAssociationStateValidator,
  },
  handler: async (ctx, args) => {
    if (args.state === "suggested") throw new Error("A review must confirm or reject the suggestion.");
    const profile = await eventCommunity(ctx, args.communitySlug).first();
    const association = await ctx.db.get(args.associationId);
    const actor = await requireSubject(ctx);
    requireCommunity(profile);
    await requireRecapManagement(ctx, profile);
    if (!association || association.communityProfileId !== profile._id || association.state !== "suggested")
      throw new Error("Association was not found.");
    await validateReviewTarget(ctx, association, profile, args.state);
    const now = Date.now();
    if (args.state === "confirmed") {
      const existing = await ctx.db
        .query("eventInstanceAssociations")
        .withIndex("by_sessionId_state", (query) =>
          query.eq("sessionId", association.sessionId).eq("state", "confirmed"),
        )
        .first();
      if (existing && existing._id !== association._id) throw new Error("Instance is already confirmed.");
    }
    const requiresRollupRecompute = args.state === "confirmed";
    await ctx.db.patch(association._id, { state: args.state, actor, reviewedAt: now, updatedAt: now });
    if (requiresRollupRecompute) {
      await refreshConfirmedAssociation(ctx, association, profile, now);
    }
  },
});

export const scheduleTelemetryRollups = internalMutation({
  args: { now: v.optional(v.number()), cursor: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const now = args.now ?? Date.now();
    const hourEnd = Math.floor(now / (60 * 60_000)) * 60 * 60_000;
    const hourStart = hourEnd - 60 * 60_000;
    const dayEnd = Math.floor(now / (24 * 60 * 60_000)) * 24 * 60 * 60_000;
    const dayStart = dayEnd - 24 * 60 * 60_000;
    const integrationsPage = await ctx.db.query("communityVrchatIntegrations").paginate({
      cursor: args.cursor ?? null,
      numItems: 200,
    });
    let scheduled = 0;
    for (const integration of integrationsPage.page) {
      const subject = readCollectionSubject(integration);
      if (integration.state === "disconnected") continue;
      for (const window of [
        { grain: "hour" as const, bucketStartAt: hourStart, bucketEndAt: hourEnd },
        { grain: "day" as const, bucketStartAt: dayStart, bucketEndAt: dayEnd },
      ]) {
        await ctx.scheduler.runAfter(0, internal.communityTelemetry.recomputeRollup, {
          integrationId: integration._id,
          ...window,
          now,
        });
        scheduled += 1;
      }
      if (subject.kind === "managed")
        await ctx.scheduler.runAfter(0, internal.communityTelemetry.scheduleTelemetryEventWorkForCommunity, {
          communityProfileId: subject.communityProfileId,
          now,
        });
    }
    if (!integrationsPage.isDone) {
      await ctx.scheduler.runAfter(0, internal.communityTelemetry.scheduleTelemetryRollups, {
        now,
        cursor: integrationsPage.continueCursor,
      });
    }
    return { integrations: integrationsPage.page.length, scheduled, isDone: integrationsPage.isDone };
  },
});

export const scheduleTelemetryEventWorkForCommunity = internalMutation({
  args: {
    communityProfileId: v.id("profiles"),
    now: v.number(),
    cursor: v.optional(v.string()),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const page = await ctx.db
      .query("events")
      .withIndex("by_communityProfileId_startAt", (query) =>
        query
          .eq("communityProfileId", args.communityProfileId)
          .gte("startAt", args.now - 14 * 24 * 60 * 60_000)
          .lte("startAt", args.now + 6 * 60 * 60_000),
      )
      .paginate(associationPage(args));
    let rollupsScheduled = 0;
    for (const event of page.page) {
      if (event.startAt === undefined || event.scheduleKind === "date_only") continue;
      await ctx.scheduler.runAfter(0, internal.communityTelemetry.suggestEventAssociations, {
        eventId: event._id,
        now: args.now,
      });
      if (event.startAt > args.now) continue;
      const confirmed = await ctx.db
        .query("eventInstanceAssociations")
        .withIndex("by_eventId_state", (query) => query.eq("eventId", event._id).eq("state", "confirmed"))
        .first();
      if (!confirmed) continue;
      await ctx.scheduler.runAfter(0, internal.communityTelemetry.recomputeRollup, {
        communityProfileId: args.communityProfileId,
        eventId: event._id,
        grain: "event",
        bucketStartAt: event.startAt,
        bucketEndAt: event.endAt ?? event.startAt + 6 * 60 * 60_000,
        now: args.now,
      });
      rollupsScheduled += 1;
    }
    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.communityTelemetry.scheduleTelemetryEventWorkForCommunity, {
        communityProfileId: args.communityProfileId,
        now: args.now,
        cursor: page.continueCursor,
        ...(args.limit === undefined ? {} : { limit: args.limit }),
      });
    }
    return {
      events: page.page.length,
      rollupsScheduled,
      isDone: page.isDone,
    };
  },
});

export const suggestEventAssociations = internalMutation({
  args: {
    eventId: v.id("events"),
    now: v.optional(v.number()),
    cursor: v.optional(v.string()),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const event = await ctx.db.get(args.eventId);
    if (!event?.communityProfileId || event.startAt === undefined || event.scheduleKind === "date_only") return [];
    const eventStartAt = event.startAt;
    const integration = await readManagedIntegration(ctx.db, event.communityProfileId);
    if (!integration) return [];
    const epochStartedAt = integration.telemetryEpochStartedAt ?? integration.createdAt;
    const eventWorlds = await ctx.db
      .query("eventWorlds")
      .withIndex("by_eventId", (q) => q.eq("eventId", event._id))
      .collect();
    const worldIds = new Set(
      eventWorlds.filter((link) => link.confirmationState === "confirmed").map((link) => link.worldId as string),
    );
    const now = args.now ?? Date.now();
    const eventEndAt = event.endAt ?? eventStartAt + 6 * 60 * 60_000;
    const sessionsPage = await ctx.db
      .query("instanceSessions")
      .withIndex("by_integration_canonical_openedAt", (q) =>
        q
          .eq("integrationId", integration._id)
          .eq("mergedIntoSessionId", undefined)
          .gte("openedAt", Math.max(epochStartedAt, eventStartAt - 6 * 60 * 60_000))
          .lte("openedAt", eventEndAt),
      )
      .paginate(associationPage(args));
    const created: Id<"eventInstanceAssociations">[] = [];
    for (const session of sessionsPage.page) {
      if (!isManagedIntegrationSession(integration, event.communityProfileId, session)) continue;
      const suggestion = await suggestMatchingSession(ctx, event, event.communityProfileId, session, {
        worldIds,
        now,
        eventStartAt,
        eventEndAt,
      });
      if (suggestion) created.push(suggestion);
    }
    if (!sessionsPage.isDone) {
      await ctx.scheduler.runAfter(0, internal.communityTelemetry.suggestEventAssociations, {
        eventId: event._id,
        now,
        cursor: sessionsPage.continueCursor,
        ...(args.limit === undefined ? {} : { limit: args.limit }),
      });
    }
    return created;
  },
});

async function validateReviewTarget(
  ctx: MutationCtx,
  association: Doc<"eventInstanceAssociations">,
  profile: Doc<"profiles">,
  state: "confirmed" | "rejected",
) {
  const [session, event, integration] = await Promise.all([
    ctx.db.get(association.sessionId),
    ctx.db.get(association.eventId),
    readManagedIntegration(ctx.db, profile._id),
  ]);
  if (
    state === "confirmed" &&
    (!session ||
      !event ||
      event.communityProfileId !== profile._id ||
      !isManagedIntegrationSession(integration, profile._id, session))
  )
    throw new Error("Event or instance belongs to another group connection.");
  if (state === "confirmed" && (event?.startAt === undefined || event.scheduleKind === "date_only"))
    throw new Error("Set an event time before associating instances.");
}

async function refreshConfirmedAssociation(
  ctx: MutationCtx,
  association: Doc<"eventInstanceAssociations">,
  profile: Doc<"profiles">,
  now: number,
) {
  await invalidateEventRecapJob(ctx, association.eventId);
  const event = await ctx.db.get(association.eventId);
  if (event?.communityProfileId === profile._id && event.startAt !== undefined && event.scheduleKind !== "date_only")
    await scheduleEventRollup(ctx, profile._id, event, event.startAt, now);
}

async function suggestMatchingSession(
  ctx: MutationCtx,
  event: Doc<"events">,
  communityProfileId: Id<"profiles">,
  session: Doc<"instanceSessions">,
  {
    worldIds,
    now,
    eventStartAt,
    eventEndAt,
  }: { worldIds: Set<string>; now: number; eventStartAt: number; eventEndAt: number },
) {
  const timeOverlap = session.openedAt <= eventEndAt && (session.closedAt ?? now) >= eventStartAt;
  const worldMatch = session.worldId ? worldIds.has(session.worldId as string) : false;
  if (!timeOverlap || !worldMatch) return null;
  const [existingSuggestion, confirmed, rejected] = await Promise.all([
    ctx.db
      .query("eventInstanceAssociations")
      .withIndex("by_sessionId_state", (q) => q.eq("sessionId", session._id).eq("state", "suggested"))
      .first(),
    ctx.db
      .query("eventInstanceAssociations")
      .withIndex("by_sessionId_state", (q) => q.eq("sessionId", session._id).eq("state", "confirmed"))
      .first(),
    ctx.db
      .query("eventInstanceAssociations")
      .withIndex("by_sessionId_state", (q) => q.eq("sessionId", session._id).eq("state", "rejected"))
      .collect(),
  ]);
  if (existingSuggestion || confirmed || rejected.some((association) => association.eventId === event._id)) return null;
  return ctx.db.insert("eventInstanceAssociations", {
    eventId: event._id,
    sessionId: session._id,
    communityProfileId,
    source: "time_world_overlap",
    confidence: 0.75,
    state: "suggested",
    createdAt: now,
    updatedAt: now,
  });
}

function associationPage(args: { cursor?: string; limit?: number }) {
  return {
    cursor: args.cursor ?? null,
    numItems: Math.max(1, Math.min(Math.floor(args.limit ?? 100), 100)),
  };
}
