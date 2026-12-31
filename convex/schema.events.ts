import { broadcastInputValidator } from "./_eventBroadcastSources";
import {
  connectorDirection,
  connectorKind,
  connectorMode,
  connectorState,
  connectorTarget,
  credentialProvider,
  syncJobKind,
  syncJobState,
  syncLinkState,
} from "./_eventConnectors";
import { eventSeriesRuleValidator } from "./_eventSeriesModel";
import {
  authSubject,
  eventMediaLinks,
  eventParticipantConfirmationState,
  eventSlotReviewState,
  eventSourceType,
  eventStatus,
  eventWorldConfirmationState,
  profileType,
  publicationState,
  worldCreatorRole,
} from "./schema.fields";
import { defineTable } from "convex/server";
import { v } from "convex/values";

export const eventIntakeTables = {
  eventPosterSources: defineTable({
    purpose: v.literal("event_poster"),
    actorUserId: v.id("users"),
    draftId: v.id("eventIntakeDrafts"),
    contentType: v.string(),
    byteLength: v.number(),
    sha256: v.string(),
    reservedBytes: v.number(),
    storageKey: v.optional(v.string()),
    uploadStorageKey: v.optional(v.string()),
    state: v.union(v.literal("pending"), v.literal("ready"), v.literal("deleting"), v.literal("expired")),
    uploadedAt: v.number(),
    expiresAt: v.number(),
    uploadExpiresAt: v.number(),
    lastActivityAt: v.number(),
    holdReportId: v.optional(v.id("eventReports")),
    cleanupToken: v.optional(v.string()),
    cleanupLeaseUntil: v.optional(v.number()),
    expiredAt: v.optional(v.number()),
    eventId: v.optional(v.id("events")),
    connectorId: v.optional(v.id("eventConnectors")),
  })
    .index("by_actor_connector_state", ["actorUserId", "connectorId", "state"])
    .index("by_draft", ["draftId"])
    .index("by_draft_state", ["draftId", "state"])
    .index("by_state_expiresAt", ["state", "expiresAt"]),
  eventPosterArtwork: defineTable({
    actorUserId: v.id("users"),
    draftId: v.id("eventIntakeDrafts"),
    sourceId: v.id("eventPosterSources"),
    storageKey: v.optional(v.string()),
    sha256: v.optional(v.string()),
    byteLength: v.optional(v.number()),
    appliedDraftVersion: v.optional(v.number()),
    state: v.union(
      v.literal("pending"),
      v.literal("ready"),
      v.literal("published"),
      v.literal("deleting"),
      v.literal("expired"),
    ),
    createdAt: v.number(),
    expiresAt: v.number(),
    eventId: v.optional(v.id("events")),
    cleanupToken: v.optional(v.string()),
    cleanupLeaseUntil: v.optional(v.number()),
  })
    .index("by_draft", ["draftId"])
    .index("by_source", ["sourceId"])
    .index("by_state_expiresAt", ["state", "expiresAt"]),
  eventIntakeModelAttempts: defineTable({
    actorUserId: v.id("users"),
    draftId: v.id("eventIntakeDrafts"),
    createdAt: v.number(),
  })
    .index("by_actor_createdAt", ["actorUserId", "createdAt"])
    .index("by_createdAt", ["createdAt"]),
  discordPersonalIntakeSubmissions: defineTable({
    sourceEditedAt: v.optional(v.number()),
    actorUserId: v.id("users"),
    discordUserId: v.string(),
    channelId: v.string(),
    messageId: v.string(),
    interactionId: v.string(),
    fingerprint: v.string(),
    authorId: v.optional(v.string()),
    guildId: v.optional(v.string()),
    draftId: v.optional(v.id("eventIntakeDrafts")),
    eventId: v.optional(v.id("events")),
    ownerKey: v.optional(v.string()),
    ownerFingerprint: v.optional(v.string()),
    ownerVersion: v.optional(v.number()),
    ownerOutcome: v.optional(v.union(v.literal("published"), v.literal("updated"))),
    ownerCommunitySlug: v.optional(v.string()),
    reviewTarget: v.optional(
      v.object({
        eventId: v.id("events"),
        updatedAt: v.number(),
        baseline: v.any(),
        createFields: v.optional(v.any()),
      }),
    ),
    attachments: v.array(
      v.object({ id: v.string(), url: v.string(), contentType: v.string(), byteLength: v.number() }),
    ),
    preparationStatus: v.union(
      v.literal("pending"),
      v.literal("processing"),
      v.literal("ready"),
      v.literal("failed"),
      v.literal("resolved"),
    ),
    preparationToken: v.optional(v.string()),
    preparationVersion: v.optional(v.number()),
    preparationExpiresAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
    expiresAt: v.number(),
  })
    .index("by_actor_source", ["actorUserId", "channelId", "messageId"])
    .index("by_draftId", ["draftId"])
    .index("by_expiresAt", ["expiresAt"]),
  eventIntakeDrafts: defineTable({
    personalSubmissionId: v.optional(v.id("discordPersonalIntakeSubmissions")),
    artworkAssetId: v.optional(v.id("eventPosterArtwork")),
    artworkIntentSourceId: v.optional(v.id("eventPosterSources")),
    actorUserId: v.id("users"),
    version: v.number(),
    // Validated by the shared strict EventIntakePatchSchema on every read/write.
    fields: v.any(),
    provenance: v.array(
      v.object({
        field: v.string(),
        kind: v.union(v.literal("contributor"), v.literal("tentative")),
        version: v.number(),
      }),
    ),
    publishedReceiptId: v.optional(v.id("eventContributionReceipts")),
    connectorId: v.optional(v.id("eventConnectors")),
    // A held connector draft leaves review once published, applied as an update, or dismissed.
    dismissedAt: v.optional(v.number()),
    resolvedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
    expiresAt: v.number(),
  })
    .index("by_actor_updatedAt", ["actorUserId", "updatedAt"])
    .index("by_actor_expiresAt", ["actorUserId", "expiresAt"])
    .index("by_actor_open_expiresAt", ["actorUserId", "connectorId", "publishedReceiptId", "resolvedAt", "expiresAt"])
    .index("by_connectorId_resolvedAt_expiresAt", ["connectorId", "resolvedAt", "expiresAt"])
    .index("by_expiresAt", ["expiresAt"]),
  eventContributionReceipts: defineTable({
    actorUserId: v.id("users"),
    draftId: v.id("eventIntakeDrafts"),
    draftVersion: v.number(),
    eventId: v.id("events"),
    eventPath: v.string(),
    communityProfileId: v.id("profiles"),
    fingerprint: v.string(),
    createdAt: v.number(),
    // Set on connector-driven publishes, which skip and do not count toward the actor's own caps.
    connectorId: v.optional(v.id("eventConnectors")),
  })
    .index("by_actor_createdAt", ["actorUserId", "createdAt"])
    .index("by_actor_connector_createdAt", ["actorUserId", "connectorId", "createdAt"])
    .index("by_community_createdAt", ["communityProfileId", "createdAt"])
    .index("by_eventId", ["eventId"]),
  eventIntakePublishRequests: defineTable({
    actorUserId: v.id("users"),
    idempotencyKey: v.string(),
    draftId: v.id("eventIntakeDrafts"),
    draftVersion: v.number(),
    receiptId: v.id("eventContributionReceipts"),
    createdAt: v.number(),
    connectorId: v.optional(v.id("eventConnectors")),
  })
    .index("by_actor_key", ["actorUserId", "idempotencyKey"])
    .index("by_actor_createdAt", ["actorUserId", "createdAt"])
    .index("by_actor_connector_createdAt", ["actorUserId", "connectorId", "createdAt"]),
  eventConnectors: defineTable({
    communityProfileId: v.id("profiles"),
    kind: connectorKind,
    direction: connectorDirection,
    mode: connectorMode,
    authorityUserId: v.id("users"),
    credentialId: v.optional(v.id("connectorCredentials")),
    target: connectorTarget,
    quietWindowSeconds: v.optional(v.number()),
    // Discord recovery follows acknowledged history pages, independently of newer live posts.
    discordImportFrom: v.optional(v.number()),
    discordReadThrough: v.optional(v.string()),
    // Switching to automatic publishing must not release the review backlog.
    discordAutopublishFrom: v.optional(v.number()),
    state: connectorState,
    lastSyncedAt: v.optional(v.number()),
    lastError: v.optional(v.string()),
    consecutiveFailures: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_communityProfileId", ["communityProfileId"])
    .index("by_kind_target_channelId", ["kind", "target.channelId"])
    .index("by_kind_target_guildId", ["kind", "target.guildId"]),
  connectorCredentials: defineTable({
    provider: credentialProvider,
    ownerUserId: v.id("users"),
    encryptedAccessToken: v.string(),
    encryptedRefreshToken: v.string(),
    accessTokenExpiresAt: v.number(),
    scopes: v.array(v.string()),
    externalAccountId: v.string(),
    state: v.union(v.literal("active"), v.literal("revoked")),
    createdAt: v.number(),
    updatedAt: v.number(),
  }),
  eventSyncLinks: defineTable({
    connectorId: v.id("eventConnectors"),
    eventId: v.optional(v.id("events")),
    draftId: v.optional(v.id("eventIntakeDrafts")),
    externalId: v.string(),
    externalSeriesId: v.optional(v.string()),
    lastExportedAt: v.optional(v.number()),
    lastExportedHash: v.optional(v.string()),
    lastImportedAt: v.optional(v.number()),
    externalUpdatedAt: v.optional(v.number()),
    state: syncLinkState,
    createdAt: v.number(),
    updatedAt: v.number(),
    // vrchat_calendar: the poster URL last exported, so an unchanged poster is not re-sent.
    externalArtworkUrl: v.optional(v.string()),
    // Staff kept the event after its external item was deleted.
    flagReviewedAt: v.optional(v.number()),
    // discord_scheduled_events: a series night as Discord last stated it, so a packet that changes nothing about the night leaves a VRDex edit alone.
    lastImportedHash: v.optional(v.string()),
    // Plan 11: a series link has this and no eventId, with externalId === externalSeriesId; a night link has both.
    seriesId: v.optional(v.id("eventSeries")),
  })
    .index("by_connectorId_externalId", ["connectorId", "externalId"])
    .index("by_connectorId_seriesId_eventId", ["connectorId", "seriesId", "eventId"])
    .index("by_eventId", ["eventId"])
    .index("by_draftId", ["draftId"])
    .index("by_connectorId_state_flagReviewedAt", ["connectorId", "state", "flagReviewedAt"]),
  eventSyncJobs: defineTable({
    connectorId: v.id("eventConnectors"),
    eventId: v.optional(v.id("events")),
    kind: syncJobKind,
    payload: v.any(),
    dueAt: v.number(),
    attempts: v.number(),
    leaseExpiresAt: v.optional(v.number()),
    state: syncJobState,
    lastError: v.optional(v.string()),
    scheduledFunctionId: v.optional(v.id("_scheduled_functions")),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_connectorId_eventId_state", ["connectorId", "eventId", "state"])
    .index("by_state_dueAt", ["state", "dueAt"]),
  discordIntakeMessages: defineTable({
    connectorId: v.id("eventConnectors"),
    messageId: v.string(),
    guildId: v.string(),
    channelId: v.string(),
    authorId: v.string(),
    authorDisplayName: v.string(),
    // Set at record time only when exactly one VRDex user has verified this Discord ID.
    authorUserId: v.optional(v.id("users")),
    content: v.string(),
    attachments: v.array(v.object({ url: v.string(), contentType: v.string(), byteLength: v.number() })),
    createdAt: v.number(),
    editedAt: v.optional(v.number()),
    deletedAt: v.optional(v.number()),
    updatedAt: v.number(),
  })
    .index("by_connectorId_messageId", ["connectorId", "messageId"])
    .index("by_connectorId_authorId_createdAt", ["connectorId", "authorId", "createdAt"])
    .index("by_authorId_deletedAt", ["authorId", "deletedAt"]),
  discordIntakeRuns: defineTable({
    connectorId: v.id("eventConnectors"),
    authorId: v.string(),
    triggerMessageIds: v.array(v.string()),
    // Captured at claim. Revisions follow triggerMessageIds, with null for a post already deleted.
    claim: v.optional(v.object({
      authorityUserId: v.id("users"),
      communityProfileId: v.id("profiles"),
      importFrom: v.number(),
      triggerRevisions: v.array(v.union(v.number(), v.null())),
      context: v.array(v.object({ id: v.id("discordIntakeMessages"), revision: v.number() })),
    })),
    scheduledFunctionId: v.optional(v.id("_scheduled_functions")),
    state: v.union(v.literal("pending"), v.literal("running"), v.literal("done"), v.literal("failed")),
    decision: v.optional(
      v.union(
        v.object({ kind: v.literal("new") }),
        v.object({ kind: v.literal("update"), slug: v.string() }),
        v.object({ kind: v.literal("not_event"), reason: v.string() }),
      ),
    ),
    reason: v.optional(v.string()),
    draftId: v.optional(v.id("eventIntakeDrafts")),
    eventId: v.optional(v.id("events")),
    startedAt: v.optional(v.number()),
    finishedAt: v.optional(v.number()),
    createdAt: v.number(),
    // Set on a run requeued by the stalled-run sweep, so a post that kills its action is not retried again.
    stalledRetry: v.optional(v.boolean()),
  })
    .index("by_connectorId_authorId_state", ["connectorId", "authorId", "state"])
    .index("by_connectorId_createdAt", ["connectorId", "createdAt"])
    .index("by_connectorId_startedAt", ["connectorId", "startedAt"])
    .index("by_state_startedAt", ["state", "startedAt"]),
  discordIntakeSources: defineTable({
    connectorId: v.id("eventConnectors"),
    messageId: v.string(),
    eventId: v.optional(v.id("events")),
    // The sync link's external ID this post resolved to; later runs that include the post reuse it.
    externalId: v.string(),
    draftId: v.optional(v.id("eventIntakeDrafts")),
    runId: v.id("discordIntakeRuns"),
    createdAt: v.number(),
  })
    .index("by_connectorId_messageId", ["connectorId", "messageId"])
    .index("by_eventId", ["eventId"])
    .index("by_draftId", ["draftId"]),
  discordGatewayHeartbeats: defineTable({ instanceId: v.string(), at: v.number(), receivedAt: v.number() })
    .index("by_instanceId", ["instanceId"])
    .index("by_receivedAt", ["receivedAt"]),
  eventReports: defineTable({
    eventId: v.id("events"),
    communityProfileId: v.optional(v.id("profiles")),
    actorUserId: v.optional(v.id("users")),
    reason: v.string(),
    kind: v.union(v.literal("report"), v.literal("classifier_outage"), v.literal("classifier_sample")),
    createdAt: v.number(),
  })
    .index("by_createdAt", ["createdAt"])
    .index("by_event_createdAt", ["eventId", "createdAt"])
    .index("by_actor_createdAt", ["actorUserId", "createdAt"])
    .index("by_kind_createdAt", ["kind", "createdAt"])
    .index("by_kind_event_createdAt", ["kind", "eventId", "createdAt"])
    .index("by_kind_actor_createdAt", ["kind", "actorUserId", "createdAt"]),
  eventContributionSuppressions: defineTable({
    fingerprint: v.string(),
    eventId: v.id("events"),
    createdAt: v.number(),
    expiresAt: v.number(),
  })
    .index("by_fingerprint_expiresAt", ["fingerprint", "expiresAt"])
    .index("by_expiresAt", ["expiresAt"]),
};

const lineupPerformerFields = {
  performers: v.optional(
    v.array(
      v.object({
        label: v.string(),
        personProfileId: v.optional(v.id("profiles")),
        creditKey: v.optional(v.string()),
      }),
    ),
  ),
  broadcastInput: v.optional(broadcastInputValidator),
};

export const eventTables = {
  // Recurring events (plan 10): a series owns the shared fields; events carry the occurrence.
  eventSeries: defineTable({
    communityProfileId: v.id("profiles"),
    title: v.string(),
    summary: v.optional(v.string()),
    timezone: v.string(),
    venueLabel: v.optional(v.string()),
    worldSlug: v.optional(v.string()),
    mediaLinks: v.optional(eventMediaLinks),
    watchMode: v.optional(v.union(v.literal("event_stream"), v.literal("performer_sequence"))),
    watchSurfaceEnabled: v.optional(v.boolean()),
    bannerImageUrl: v.optional(v.string()),
    thumbnailImageUrl: v.optional(v.string()),
    sourceUrl: v.optional(v.string()),
    sourceLabel: v.optional(v.string()),
    rule: eventSeriesRuleValidator,
    startsOn: v.string(),
    endsOn: v.optional(v.string()),
    count: v.optional(v.number()),
    horizonDays: v.number(),
    authorityUserId: v.id("users"),
    state: v.union(v.literal("active"), v.literal("ended"), v.literal("removed")),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_communityProfileId_state", ["communityProfileId", "state"])
    .index("by_state", ["state"]),
  eventLiveObservations: defineTable({
    sourceKey: v.string(),
    provider: v.union(v.literal("vrcdn"), v.literal("twitch")),
    identity: v.string(),
    status: v.union(v.literal("live"), v.literal("offline"), v.literal("unavailable")),
    observedAt: v.number(),
    expiresAt: v.number(),
  })
    .index("by_sourceKey", ["sourceKey"])
    .index("by_expiresAt", ["expiresAt"])
    .index("by_status_expiresAt", ["status", "expiresAt"]),
  eventLiveCandidates: defineTable({ eventId: v.id("events"), endAt: v.number(), checkedAt: v.number() })
    .index("by_eventId", ["eventId"])
    .index("by_checkedAt", ["checkedAt"])
    .index("by_endAt", ["endAt"]),
  eventLiveEntries: defineTable({
    eventId: v.id("events"),
    sourceKey: v.string(),
    expiresAt: v.number(),
  })
    .index("by_eventId", ["eventId"])
    .index("by_expiresAt", ["expiresAt"])
    .index("by_sourceKey_expiresAt", ["sourceKey", "expiresAt"]),
  eventLiveRefresh: defineTable({
    key: v.literal("home"),
    token: v.string(),
    leaseUntil: v.number(),
    startsCursor: v.union(v.string(), v.null()),
    endsCursor: v.union(v.string(), v.null()),
    startsAt: v.optional(v.number()),
    endsAt: v.optional(v.number()),
    twitchRetryAt: v.optional(v.number()),
    twitchToken: v.optional(v.object({ cipher: v.string(), expiresAt: v.number(), fingerprint: v.string() })),
  }).index("by_key", ["key"]),
  events: defineTable({
    venueLabel: v.optional(v.string()),
    contributorUserId: v.optional(v.id("users")),
    contributionVersion: v.optional(v.number()),
    contributionFingerprint: v.optional(v.string()),
    contributorEditsClosedAt: v.optional(v.number()),
    contributorLockRevision: v.optional(v.number()),
    moderationRemovedAt: v.optional(v.number()),
    slug: v.optional(v.string()),
    title: v.string(),
    sortTitle: v.string(),
    startAt: v.optional(v.number()),
    scheduleKind: v.optional(v.union(v.literal("timed"), v.literal("date_only"))),
    eventDate: v.optional(v.string()),
    sortAt: v.optional(v.number()),
    doorsOpenAt: v.optional(v.number()),
    endAt: v.optional(v.number()),
    recapEndAt: v.optional(v.number()),
    timezone: v.optional(v.string()),
    communityProfileId: v.optional(v.id("profiles")),
    communityName: v.optional(v.string()),
    summary: v.optional(v.string()),
    notes: v.optional(v.string()),
    posterImageUrl: v.optional(v.string()),
    bannerImageUrl: v.optional(v.string()),
    thumbnailImageUrl: v.optional(v.string()),
    watchMode: v.optional(v.union(v.literal("event_stream"), v.literal("performer_sequence"))),
    watchSurfaceEnabled: v.optional(v.boolean()),
    mediaLinks: v.optional(eventMediaLinks),
    sourceType: eventSourceType,
    sourceLabel: v.string(),
    sourceUrl: v.optional(v.string()),
    submitter: v.optional(authSubject),
    eventStatus,
    publicationState,
    draftDiscardedAt: v.optional(v.number()),
    publishedAt: v.optional(v.number()),
    createdAt: v.optional(v.number()),
    updatedAt: v.number(),
    // Recurring events (plan 10): occurrence of an eventSeries; overrides lists series-owned fields edited on this night.
    seriesId: v.optional(v.id("eventSeries")),
    occurrenceDate: v.optional(v.string()),
    overrides: v.optional(v.array(v.string())),
    // Set when an active series' edit unpublished this night, so a later edit can bring it back. Any publish clears it.
    seriesRetiredAt: v.optional(v.number()),
  })
    .index("by_slug", ["slug"])
    .index("by_seriesId_occurrenceDate", ["seriesId", "occurrenceDate"])
    .index("by_publicationState_startAt", ["publicationState", "startAt"])
    .index("by_contributionFingerprint", ["contributionFingerprint"])
    .index("by_contributorUserId", ["contributorUserId"])
    .index("by_communityProfileId_eventDate", ["communityProfileId", "eventDate"])
    .index("by_publicationState_sortAt", ["publicationState", "sortAt"])
    .index("by_publicationState_eventStatus_eventDate", ["publicationState", "eventStatus", "eventDate"])
    .index("by_publicationState_eventStatus_sortAt", ["publicationState", "eventStatus", "sortAt"])
    .index("by_communityProfileId_sortAt", ["communityProfileId", "sortAt"])
    .index("by_communityProfileId_publicationState_eventStatus_sortAt", [
      "communityProfileId",
      "publicationState",
      "eventStatus",
      "sortAt",
    ])
    .index("by_publicationState_eventStatus_startAt", ["publicationState", "eventStatus", "startAt"])
    .index("by_publicationState_eventStatus_endAt", ["publicationState", "eventStatus", "endAt"])
    .index("by_communityProfileId_startAt", ["communityProfileId", "startAt"])
    .index("by_communityProfileId_publicationState_startAt", ["communityProfileId", "publicationState", "startAt"])
    .index("by_communityProfileId_publicationState_eventStatus_startAt", [
      "communityProfileId",
      "publicationState",
      "eventStatus",
      "startAt",
    ]),
  eventWorlds: defineTable({
    eventId: v.id("events"),
    worldId: v.id("worlds"),
    eventStartAt: v.optional(v.number()),
    eventEndAt: v.optional(v.number()),
    eventSortAt: v.optional(v.number()),
    eventSortEndAt: v.optional(v.number()),
    eventPublicationState: publicationState,
    eventStatus,
    sourceType: eventSourceType,
    confidence: v.number(),
    confirmationState: eventWorldConfirmationState,
    confirmedAt: v.optional(v.number()),
    notes: v.optional(v.string()),
    updatedAt: v.number(),
  })
    .index("by_worldId", ["worldId"])
    .index("by_world_confirmation_publication_status_sort", [
      "worldId",
      "confirmationState",
      "eventPublicationState",
      "eventStatus",
      "eventSortAt",
    ])
    .index("by_world_confirmation_publication_status_sortEnd", [
      "worldId",
      "confirmationState",
      "eventPublicationState",
      "eventStatus",
      "eventSortEndAt",
    ])
    .index("by_eventId", ["eventId"])
    .index("by_worldId_confirmationState", ["worldId", "confirmationState"])
    .index("by_world_confirmation_publication_status_start", [
      "worldId",
      "confirmationState",
      "eventPublicationState",
      "eventStatus",
      "eventStartAt",
    ])
    .index("by_world_confirmation_publication_status_end", [
      "worldId",
      "confirmationState",
      "eventPublicationState",
      "eventStatus",
      "eventEndAt",
    ]),
  worldProfileCredits: defineTable({
    worldId: v.id("worlds"),
    profileSlug: v.string(),
    profileType,
    role: worldCreatorRole,
    sourceLabel: v.optional(v.string()),
    updatedAt: v.number(),
  })
    .index("by_profileType_profileSlug", ["profileType", "profileSlug"])
    .index("by_worldId", ["worldId"]),
  eventParticipants: defineTable({
    sharedLineupCredit: v.optional(v.literal(true)),
    eventId: v.id("events"),
    personProfileId: v.id("profiles"),
    eventStartAt: v.optional(v.number()),
    eventEndAt: v.optional(v.number()),
    eventSortAt: v.optional(v.number()),
    eventSortEndAt: v.optional(v.number()),
    eventPublicationState: publicationState,
    eventStatus,
    roleLabel: v.string(),
    sourceType: eventSourceType,
    sourceLabel: v.string(),
    sourceUrl: v.optional(v.string()),
    confirmationState: eventParticipantConfirmationState,
    confirmedAt: v.optional(v.number()),
    notes: v.optional(v.string()),
    updatedAt: v.number(),
  })
    .index("by_eventId", ["eventId"])
    .index("by_eventId_personProfileId_confirmationState", ["eventId", "personProfileId", "confirmationState"])
    .index("by_person_confirmation_publication_status_start", [
      "personProfileId",
      "confirmationState",
      "eventPublicationState",
      "eventStatus",
      "eventStartAt",
    ])
    .index("by_person_confirmation_publication_status_sort", [
      "personProfileId",
      "confirmationState",
      "eventPublicationState",
      "eventStatus",
      "eventSortAt",
    ])
    .index("by_person_confirmation_publication_status_end", [
      "personProfileId",
      "confirmationState",
      "eventPublicationState",
      "eventStatus",
      "eventEndAt",
    ]),
  // One-minute request counters, independent of any event, room or artist.
  // No userId denotes the deployment-wide allowance.
  eventRoomReadLimits: defineTable({
    userId: v.optional(v.id("users")),
    attempts: v.number(),
    expiresAt: v.number(),
  }).index("by_user", ["userId"]),
  eventSetRooms: defineTable({
    eventId: v.id("events"),
    slotId: v.id("eventSlots"),
    artistId: v.id("profiles"),
    ownershipId: v.id("profileOwners"),
    roomId: v.string(),
  }).index("by_event_slot", ["eventId", "slotId"]),
  eventSetRecordings: defineTable({
    eventId: v.id("events"),
    slotId: v.id("eventSlots"),
    artistId: v.id("profiles"),
    ownershipId: v.id("profileOwners"),
    billing: v.string(),
    version: v.number(),
    url: v.optional(v.string()),
    entryCount: v.number(),
    timelineId: v.optional(v.id("eventSetTimelines")),
    paused: v.optional(v.literal(true)),
  }).index("by_event_slot_artist", ["eventId", "slotId", "artistId"]),
  // Read a tracklist only when opening that set, never to list the whole event.
  eventSetTimelines: defineTable({
    version: v.literal(1),
    sampleRate: v.literal(48000),
    frames: v.number(),
    entries: v.array(v.object({ label: v.string(), start: v.number(), end: v.number() })),
  }),
  eventLineupEntries: defineTable({
    ...lineupPerformerFields,
    eventId: v.id("events"),
    clientKey: v.string(),
    position: v.number(),
    performerLabel: v.string(),
    personProfileId: v.optional(v.id("profiles")),
    roleLabel: v.optional(v.string()),
    sourceType: v.optional(eventSourceType),
    sourceLabel: v.optional(v.string()),
    sourceUrl: v.optional(v.string()),
    notes: v.optional(v.string()),
    updatedAt: v.number(),
  })
    .index("by_eventId_position", ["eventId", "position"])
    .index("by_eventId_personProfileId", ["eventId", "personProfileId"]),
  eventSlots: defineTable({
    ...lineupPerformerFields,
    clientKey: v.optional(v.string()),
    selectedStreamId: v.optional(v.string()),
    eventId: v.id("events"),
    eventStartAt: v.optional(v.number()),
    eventSortAt: v.optional(v.number()),
    position: v.number(),
    startAt: v.number(),
    endAt: v.optional(v.number()),
    personProfileId: v.optional(v.id("profiles")),
    displayLabel: v.string(),
    roleLabel: v.string(),
    sourceType: eventSourceType,
    sourceLabel: v.string(),
    sourceUrl: v.optional(v.string()),
    confidence: v.number(),
    reviewState: eventSlotReviewState,
    notes: v.optional(v.string()),
    createdAt: v.optional(v.number()),
    updatedAt: v.number(),
  })
    .index("by_eventId", ["eventId"])
    .index("by_eventId_startAt", ["eventId", "startAt"])
    .index("by_eventId_personProfileId_reviewState", ["eventId", "personProfileId", "reviewState"])
    .index("by_eventId_reviewState_startAt", ["eventId", "reviewState", "startAt"])
    .index("by_eventId_reviewState_endAt", ["eventId", "reviewState", "endAt"])
    .index("by_reviewState_startAt", ["reviewState", "startAt"])
    .index("by_reviewState_endAt", ["reviewState", "endAt"])
    .index("by_personProfileId_reviewState_startAt", ["personProfileId", "reviewState", "startAt"]),
  eventAuditEvents: defineTable({
    eventId: v.id("events"),
    actorUserId: v.optional(v.id("users")),
    actor: v.optional(authSubject),
    actorSurface: v.union(
      v.literal("browser"),
      v.literal("api"),
      v.literal("mcp"),
      v.literal("operator"),
      v.literal("system"),
    ),
    action: v.union(
      v.literal("created"),
      v.literal("updated"),
      v.literal("slots_replaced"),
      v.literal("published"),
      v.literal("unpublished"),
      v.literal("draft_discarded"),
      v.literal("cancelled"),
      v.literal("restored"),
      v.literal("suppressed"),
      v.literal("retracted"),
      v.literal("taken_over"),
    ),
    changedFields: v.optional(v.array(v.string())),
    reason: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index("by_eventId_createdAt", ["eventId", "createdAt"])
    .index("by_action_createdAt", ["action", "createdAt"]),
};
