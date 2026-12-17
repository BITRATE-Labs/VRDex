import { activeBrowserSessionSubjectOrNull, requireActiveBrowserSessionSubject } from "./_browserSessionAuthority";
import { subjectHasAnyCommunityCapability } from "./_communityAuthority";
import { broadcastInputValidator, eventProfileBroadcastInputChoices } from "./_eventBroadcastSources";
import { eventProfileStreamChoices } from "./_eventPlayback";
import {
  getEventForEditor,
  getEventForHost,
  getPublicCommunityHostedEvents,
  getPublicEventBySlug,
  getPublicEventPreviews,
  getReusableLineup,
} from "./_eventPublic";
import { dateOnlyEventsEnabled, eventSortAt, eventSortEndAt, publicEventSchedule } from "./_eventSchedule";
import { toPublicEventShareCard } from "./_eventShareCard";
import { getEventBySlug, validateEventSlug } from "./_eventSlugs";
import type { Doc } from "./_generated/dataModel";
import { internalMutation, query, type QueryCtx } from "./_generated/server";
import { requireUser } from "./_identity";
import { getPublicProfileMediaKit } from "./_profileAssets";
import { visibleProfileField } from "./_profileFieldVisibility";
import { userOwnsProfile } from "./_profileOwnership";
import { canReadProfile } from "./_profilePermissions";
import { getProfileBySlug, validateProfileSlug } from "./_profileSlugs";
import { firstSafePublicImageUrl } from "./_publicFields";
import { getBrowserAdminMode } from "./adminMode";
import {
  canManageCommunityEvents,
  canUpdateEvent,
  getEditableEventBySlug,
  managedCommunitiesForBrowser,
  requireAuthenticatedSubject,
  requireBrowserManagedCommunity,
} from "./events.access";
import { boundedLimit } from "./events.inputs";
import { v } from "convex/values";

export { eventDraftArgs } from "./events.inputs";
export {
  getPublishedWorldBySlug,
  canUpdateEvent,
  canManageCommunityEvents,
  requireBrowserManagedCommunity,
  getMediaManageableEventBySlug,
  managedCommunitiesForBrowser,
} from "./events.access";
export {
  recordEventAuditEvent,
  replaceEventWorldLink,
  syncPreservedEventAssociations,
  eventParticipantRoleLabels,
  linkedPublishedEventWorld,
  retireConfirmedEventInstanceAssociations,
  eventSearchAssociations,
  refreshEventArtworkSearch,
} from "./events.associations";
export { insertCommunityEventRecord, applyEventPublicationState } from "./events.creation";
export {
  validStaffPatch,
  patchCommunityEventFieldsAsStaffRecord,
  patchCommunityEventFieldsAsStaff,
} from "./events.staff";
export { createCommunityEvent, updateCommunityEvent, linkExistingSlotPerformer } from "./events.editor";
export { setCommunityEventPublished, setCommunityEventCancelled } from "./events.publication";
export {
  listCommunityManagedEventsForApiOwner,
  createCommunityEventForApiOwner,
  createCommunityEventForMcpOwner,
  updateCommunityEventForApiOwner,
  updateCommunityEventForMcpOwner,
} from "./events.api";
export {
  getOrCreateEventMediaProgram,
  getLatestEventMediaProgram,
  getOpenEventMediaSession,
  eventOutputConfigurationLocked,
  requireStoppedOutputSessions,
  recordEventMediaAuditEvent,
} from "./events.program";
export { settleEventMediaForCancellation, reconcileEventMediaScheduleChange } from "./events.commands";
export {
  getNextEventMediaSource,
  getEventMediaControlStatus,
  queueEventMediaCommand,
  cancelEventMediaOperation,
} from "./events.control";
export {
  claimEventMediaWorkerCommand,
  listEventMediaWorkerBridgeSessions,
  recordEventMediaWorkerBridgeTaskStatus,
} from "./events.bridge";
export {
  listVrcdnOutputAccounts,
  configureVrcdnOutput,
  configureTwitchOutput,
  configureEventBroadcastPolicy,
} from "./events.outputs";
export {
  scheduleEventMediaWorkerInContext,
  createScheduleEventMediaWorker,
  scheduleEventMediaWorker,
} from "./events.schedule";
export { recordEventMediaWorkerTaskStatus, stopEventMediaWorker, markEventMediaWorkerEnded } from "./events.worker";

export const getPublicBySlug = query({
  args: {
    slug: v.string(),
  },
  handler: async (ctx, args) => {
    const validation = validateEventSlug(args.slug);

    if (!validation.ok) {
      return null;
    }

    return getPublicEventBySlug(ctx.db, await getEventBySlug(ctx.db, validation.slug));
  },
});

export const getPublicShareCardBySlug = query({
  args: {
    communitySlug: v.string(),
    eventSlug: v.string(),
  },
  handler: async (ctx, args) => {
    const communityValidation = validateProfileSlug(args.communitySlug);
    const eventValidation = validateEventSlug(args.eventSlug);

    if (!communityValidation.ok || !eventValidation.ok) {
      return null;
    }

    const [community, event] = await Promise.all([
      getProfileBySlug(ctx.db, communityValidation.slug),
      getEventBySlug(ctx.db, eventValidation.slug),
    ]);

    if (
      community === null ||
      event === null ||
      community.profileType !== "community" ||
      !canReadProfile("public", community) ||
      event.communityProfileId !== community._id
    ) {
      return null;
    }

    return toPublicEventShareCard(event, community);
  },
});

export const listPublicUpcoming = query({
  args: {
    now: v.number(),
    limit: v.optional(v.number()),
    includeDiscoveryCredits: v.optional(v.literal(true)),
  },
  handler: async (ctx, args) => {
    const limit = boundedLimit(args.limit, 8, 24);
    // Keep both scans bounded, but inspect past the requested result count so
    // hidden communities cannot consume the whole public result window.
    const candidateScanLimit = 500;
    const [started, upcoming] = await Promise.all([
      ctx.db
        .query("events")
        .withIndex(
          dateOnlyEventsEnabled()
            ? "by_publicationState_eventStatus_sortAt"
            : "by_publicationState_eventStatus_startAt",
          (index) =>
            index
              .eq("publicationState", "published")
              .eq("eventStatus", "scheduled")
              .lt(dateOnlyEventsEnabled() ? "sortAt" : "startAt", args.now),
        )
        .order("desc")
        .take(candidateScanLimit),
      ctx.db
        .query("events")
        .withIndex(
          dateOnlyEventsEnabled()
            ? "by_publicationState_eventStatus_sortAt"
            : "by_publicationState_eventStatus_startAt",
          (index) =>
            index
              .eq("publicationState", "published")
              .eq("eventStatus", "scheduled")
              .gte(dateOnlyEventsEnabled() ? "sortAt" : "startAt", args.now),
        )
        .take(candidateScanLimit),
    ]);
    const ongoing = started
      .filter((event) => eventSortEndAt(event) >= args.now)
      .sort(
        (first, second) => eventSortEndAt(first) - eventSortEndAt(second) || eventSortAt(first) - eventSortAt(second),
      );
    const events = [...ongoing, ...upcoming];

    return await getPublicEventPreviews(ctx.db, events, {
      now: args.now,
      limit,
      order: "input",
      includeDiscoveryCredits: args.includeDiscoveryCredits,
    });
  },
});

export const listHostedByCommunitySlug = query({
  args: {
    communitySlug: v.string(),
    now: v.number(),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const validation = validateProfileSlug(args.communitySlug);

    if (!validation.ok) {
      return [];
    }

    const community = await getProfileBySlug(ctx.db, validation.slug);

    if (community === null || community.profileType !== "community" || !canReadProfile("public", community)) {
      return [];
    }

    return getPublicCommunityHostedEvents(ctx.db, community._id, args.now, args.limit);
  },
});

async function hostableEvent(ctx: QueryCtx, args: { slug: string; communitySlug: string }) {
  const validation = validateEventSlug(args.slug);
  if (!validation.ok) return null;
  const event = await getEventBySlug(ctx.db, validation.slug);
  if (!event?.communityProfileId) return null;
  const community = await ctx.db.get(event.communityProfileId);
  if (community?.slug !== args.communitySlug) return null;
  const viewer = await activeBrowserSessionSubjectOrNull(ctx);
  if (!viewer) return null;
  const allowed =
    (await userOwnsProfile(ctx.db, event.communityProfileId, viewer.userId)) ||
    (await getBrowserAdminMode(ctx, viewer.userId)) ||
    (await subjectHasAnyCommunityCapability(ctx.db, event.communityProfileId, viewer.subject, [
      "host_events",
      "manage_events",
    ]));
  return allowed ? { event, community } : null;
}

export const getHostAccess = query({
  args: { slug: v.string(), communitySlug: v.string() },
  returns: v.boolean(),
  handler: async (ctx, args) => Boolean(await hostableEvent(ctx, args)),
});

export const getHostBySlug = query({
  args: { slug: v.string(), communitySlug: v.string() },
  handler: async (ctx, args) => {
    const access = await hostableEvent(ctx, args);
    if (!access) return null;
    const projection = await getEventForHost(ctx.db, access.event);
    return projection ? { ...projection, communitySlug: access.community.slug } : null;
  },
});

// Drain expiry jobs scheduled before the account-wide mode replaced the event switch.
export const expireEventOwnerMode = internalMutation({
  args: { userId: v.id("users"), communityProfileId: v.id("profiles"), expiresAt: v.number() },
  handler: async (ctx, { userId, communityProfileId, expiresAt }) => {
    const mode = (await ctx.db.get(userId))?.eventOwnerMode;
    if (mode?.communityProfileId === communityProfileId && mode.expiresAt === expiresAt && expiresAt <= Date.now()) {
      await ctx.db.patch(userId, { eventOwnerMode: undefined });
    }
  },
});

export const listManagedCommunities = query({
  args: { includeNonPublic: v.optional(v.boolean()) },
  returns: v.array(
    v.object({
      profileId: v.id("profiles"),
      slug: v.string(),
      displayName: v.string(),
      roleLabel: v.string(),
      imageUrl: v.optional(v.string()),
    }),
  ),
  handler: async (ctx, args) => {
    return await Promise.all(
      (await managedCommunitiesForBrowser(ctx, { includeNonPublic: args.includeNonPublic })).map(
        async ({ profile, roleLabel }) => {
          const mediaKit = await getPublicProfileMediaKit(ctx.db, profile, {
            surface: "discovery",
          });
          const profileImage = mediaKit.profileImage?.imageUrl;
          const logo = mediaKit.primaryLogo?.imageUrl;
          const imageUrl = firstSafePublicImageUrl(
            mediaKit.compactDisplay === "logo" ? (logo ?? profileImage) : (profileImage ?? logo),
            mediaKit.automaticAvatarImageUrl,
            visibleProfileField(profile, "avatarImageUrl", profile.avatarImageUrl, "discovery"),
            visibleProfileField(profile, "bannerImageUrl", profile.bannerImageUrl, "discovery"),
          );
          return {
            profileId: profile._id,
            slug: profile.slug,
            displayName: profile.displayName,
            roleLabel,
            ...(imageUrl ? { imageUrl } : {}),
          };
        },
      ),
    );
  },
});

export const getManagedCommunityBySlug = query({
  args: { slug: v.string() },
  handler: async (ctx, args) => {
    const { subject, user } = await requireActiveBrowserSessionSubject(ctx);
    const validation = validateProfileSlug(args.slug);

    if (!validation.ok) {
      return null;
    }

    const profile = await getProfileBySlug(ctx.db, validation.slug);
    if (
      profile === null ||
      profile.profileType !== "community" ||
      !canReadProfile("public", profile) ||
      !(await canManageCommunityEvents(
        ctx.db,
        profile._id,
        subject,
        user._id,
        Boolean(await getBrowserAdminMode(ctx, user._id)),
      ))
    ) {
      return null;
    }

    return {
      profileId: profile._id,
      slug: profile.slug,
      displayName: profile.displayName,
    };
  },
});

export const listManagedEvents = query({
  args: { limit: v.optional(v.number()) },
  handler: async (ctx, args) => {
    // ponytail: Keep the MVP inventory bounded. Add cursor pagination when real event volume approaches this cap.
    const limit = boundedLimit(args.limit, 50, 100);
    const communities = await managedCommunitiesForBrowser(ctx, { includeNonPublic: true });
    const records = (
      await Promise.all(
        communities.map(async ({ profile }) => {
          const events = await ctx.db
            .query("events")
            .withIndex(
              dateOnlyEventsEnabled() ? "by_communityProfileId_sortAt" : "by_communityProfileId_startAt",
              (query) => query.eq("communityProfileId", profile._id),
            )
            .order("desc")
            .take(limit);
          return events.map((event) => ({ event, profile }));
        }),
      )
    ).flat();

    return records
      .sort(
        (first, second) =>
          eventSortAt(second.event) - eventSortAt(first.event) || second.event.updatedAt - first.event.updatedAt,
      )
      .filter(({ event }) => event.slug !== undefined)
      .slice(0, limit)
      .map(({ event, profile }) => ({
        eventId: event._id,
        slug: event.slug,
        title: event.title,
        ...publicEventSchedule(event),
        endAt: event.endAt,
        publicationState: event.publicationState,
        status: event.eventStatus,
        communitySlug: profile.slug,
        communityDisplayName: profile.displayName,
      }));
  },
});

export const getEditableBySlug = query({
  args: {
    slug: v.string(),
  },
  handler: async (ctx, args) => {
    const subject = await requireAuthenticatedSubject(ctx);
    const validation = validateEventSlug(args.slug);
    if (!validation.ok) {
      return null;
    }
    const event = await getEventBySlug(ctx.db, validation.slug);
    const { userId } = await requireUser(ctx);
    if (
      event === null ||
      !(await canUpdateEvent(ctx.db, event, subject, userId, Boolean(await getBrowserAdminMode(ctx, userId))))
    ) {
      return null;
    }
    return getEventForEditor(ctx.db, event);
  },
});

export const listEventAudit = query({
  args: {
    currentSlug: v.string(),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const subject = await requireAuthenticatedSubject(ctx);
    const { event } = await getEditableEventBySlug(ctx, args.currentSlug, subject);
    const limit = boundedLimit(args.limit, 40, 100);
    const rows = await ctx.db
      .query("eventAuditEvents")
      .withIndex("by_eventId_createdAt", (query) => query.eq("eventId", event._id))
      .order("desc")
      .take(limit);

    return rows.map((row) => ({
      action: row.action,
      actorSurface: row.actorSurface,
      actorDisplayName: row.actor?.displayName,
      changedFields: row.changedFields ?? [],
      reason: row.reason,
      createdAt: row.createdAt,
    }));
  },
});

// Event authoring can only select streams already exposed on discovery surfaces.
export const getPersonStreamChoices = query({
  args: { slug: v.string() },
  returns: v.array(v.object({ streamId: v.string(), pcUrl: v.string(), questUrl: v.string() })),
  handler: async (ctx, args) => {
    if (args.slug.length > 64) return [];
    const profile = await ctx.db
      .query("profiles")
      .withIndex("by_slug", (q) => q.eq("slug", args.slug))
      .unique();
    if (profile === null || profile.profileType !== "person" || !canReadProfile("public", profile)) return [];
    return eventProfileStreamChoices(profile);
  },
});

export const getPersonBroadcastInputChoices = query({
  args: { personSlug: v.string() },
  returns: v.array(v.object({ input: broadcastInputValidator, key: v.string(), label: v.string() })),
  handler: async (ctx, { personSlug }) => {
    if (personSlug.length > 64) return [];
    const profile = await ctx.db
      .query("profiles")
      .withIndex("by_slug", (q) => q.eq("slug", personSlug))
      .unique();
    return profile?.profileType === "person" ? eventProfileBroadcastInputChoices(profile) : [];
  },
});

async function requireLineupCommunity(ctx: QueryCtx, communitySlug: string) {
  const { subject, user } = await requireActiveBrowserSessionSubject(ctx);
  return requireBrowserManagedCommunity(ctx.db, communitySlug, subject, user._id, Boolean(await getBrowserAdminMode(ctx, user._id)));
}

function isLineupSource(event: Doc<"events">, currentSlug?: string): event is Doc<"events"> & { slug: string } {
  return !!event.slug && event.slug !== currentSlug && event.publicationState === "published" &&
    event.eventStatus === "scheduled" && event.moderationRemovedAt === undefined && event.draftDiscardedAt === undefined;
}

const lineupSourceArgs = { communitySlug: v.string(), currentSlug: v.optional(v.string()) };

export const listLineupSources = query({
  args: lineupSourceArgs,
  handler: async (ctx, { communitySlug, currentSlug }) => {
    const community = await requireLineupCommunity(ctx, communitySlug);
    const byDate = dateOnlyEventsEnabled();
    const now = Date.now();
    // Reserve room for recent shows even when a series has many future nights.
    const candidates = (recent: boolean) => ctx.db.query("events")
      .withIndex(byDate ? "by_communityProfileId_publicationState_eventStatus_sortAt" : "by_communityProfileId_publicationState_eventStatus_startAt", q => {
        const club = q.eq("communityProfileId", community._id).eq("publicationState", "published").eq("eventStatus", "scheduled");
        const field = byDate ? "sortAt" : "startAt";
        return recent ? club.lt(field, now) : club.gte(field, now);
      }).order(recent ? "desc" : "asc").take(recent ? 16 : 8);
    const [recent, upcoming] = await Promise.all([candidates(true), candidates(false)]);
    return [...recent, ...upcoming].flatMap(event => isLineupSource(event, currentSlug)
      ? [{ slug: event.slug, title: event.title, eventDate: publicEventSchedule(event).eventDate }]
      : []);
  },
});

export const previewLineupSource = query({
  args: { ...lineupSourceArgs, sourceSlug: v.string() },
  handler: async (ctx, { communitySlug, currentSlug, sourceSlug }) => {
    const community = await requireLineupCommunity(ctx, communitySlug);
    const validated = validateEventSlug(sourceSlug);
    if (!validated.ok) return null;
    const event = await getEventBySlug(ctx.db, validated.slug);
    if (!event || event.communityProfileId !== community._id || !isLineupSource(event, currentSlug)) return null;
    return getReusableLineup(ctx.db, event);
  },
});
