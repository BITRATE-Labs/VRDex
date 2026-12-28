import { connectionProvider, managedConnectionValidator } from "./_eventBroadcastConnections";
import { computeRuntimeValidator, resourceSnapshotValidator } from "./_eventBroadcastResources";
import { broadcastInputValidator } from "./_eventBroadcastSources";
import {
  committedIntentValidator,
  controlFailureValidator,
  controlTargetValidator,
  eventMediaActorSurfaceValidator,
  eventMediaCommandStatusValidator,
  eventMediaCommandTypeValidator,
  eventMediaOutputAccountModelValidator,
  eventMediaOutputStateValidator,
  eventMediaOutputTypeValidator,
  eventMediaProgramStateValidator,
  eventMediaPublicLinkValidator,
  eventMediaSceneTypeValidator,
  eventMediaSessionStatusValidator,
  eventMediaSourcePurposeValidator,
  eventMediaSourceStateValidator,
  eventMediaSourceTypeValidator,
  eventMediaWorkerArtifactLinkValidator,
  eventMediaWorkerProviderValidator,
  eventMediaWorkerTaskStatusValidator,
  mediaSettingsValidator,
  observedBroadcastStateValidator,
  openingReadyValidator,
  sessionDestinationProfilesValidator,
  workerAllocationValidator,
} from "./_eventMediaControl";
import { outputHealthValidator, twitchSetupValidator } from "./_eventOutputSetup";
import {
  authSubject,
  eventMediaOutputCompliance,
  eventMediaOutputCredential,
  eventMediaVrcdnSetup,
} from "./schema.fields";
import { defineTable } from "convex/server";
import { v } from "convex/values";

export const broadcastTables = {
  // Local-only rehearsal ownership. No public API writes this manifest.
  localEventBroadcastRehearsals: defineTable({
    runId: v.string(),
    userId: v.id("users"),
    ownerId: v.id("profileOwners"),
    communityId: v.id("profiles"),
    eventId: v.id("events"),
    programId: v.id("eventMediaPrograms"),
    profileIds: v.array(v.id("profiles")),
    slotIds: v.array(v.id("eventSlots")),
    sources: v.array(v.object({ case: v.string(), id: v.id("eventMediaSources") })),
    sessions: v.array(v.object({ case: v.string(), id: v.id("eventMediaSessions") })),
    commands: v.array(v.object({ case: v.string(), id: v.id("eventMediaCommands") })),
  }).index("by_runId", ["runId"]),
  eventMediaPrograms: defineTable({
    mediaSettings: v.optional(mediaSettingsValidator),
    broadcastPolicy: v.optional(
      v.object({
        maxOverrunMs: v.optional(v.number()),
        silence: v.optional(v.object({ thresholdDb: v.number(), durationMs: v.number() })),
      }),
    ),
    eventId: v.id("events"),
    communityProfileId: v.optional(v.id("profiles")),
    state: eventMediaProgramStateValidator,
    currentSourceId: v.optional(v.id("eventMediaSources")),
    currentSceneId: v.optional(v.id("eventMediaScenes")),
    currentOutputId: v.optional(v.id("eventMediaOutputs")),
    activeSessionId: v.optional(v.id("eventMediaSessions")),
    publicLinks: v.array(eventMediaPublicLinkValidator),
    directFallbackLinks: v.array(eventMediaPublicLinkValidator),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_eventId", ["eventId"])
    .index("by_eventId_updatedAt", ["eventId", "updatedAt"])
    .index("by_communityProfileId_state", ["communityProfileId", "state"])
    .index("by_state_updatedAt", ["state", "updatedAt"]),
  eventMediaSources: defineTable({
    temporaryExpiresAt: v.optional(v.number()),
    assignedFromSourceId: v.optional(v.id("eventMediaSources")),
    input: v.optional(broadcastInputValidator),
    revision: v.optional(v.number()),
    programId: v.id("eventMediaPrograms"),
    eventId: v.id("events"),
    key: v.string(),
    position: v.number(),
    type: eventMediaSourceTypeValidator,
    purpose: eventMediaSourcePurposeValidator,
    state: eventMediaSourceStateValidator,
    label: v.string(),
    eventSlotId: v.optional(v.id("eventSlots")),
    sourceProfileId: v.optional(v.id("profiles")),
    profileProjection: v.optional(v.boolean()),
    projectionAvailable: v.optional(v.boolean()),
    ownerProfileId: v.optional(v.id("profiles")),
    publicUrl: v.optional(v.string()),
    privateConfigRef: v.optional(v.string()),
    notes: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_programId_position", ["programId", "position"])
    .index("by_programId_state_position", ["programId", "state", "position"])
    .index("by_programId_eventSlotId", ["programId", "eventSlotId"])
    .index("by_eventSlotId", ["eventSlotId"])
    .index("by_assignedFromSourceId", ["assignedFromSourceId"])
    .index("by_programId_key", ["programId", "key"])
    .index("by_eventId_state", ["eventId", "state"]),
  eventMediaScenes: defineTable({
    programId: v.id("eventMediaPrograms"),
    eventId: v.id("events"),
    key: v.string(),
    position: v.number(),
    type: eventMediaSceneTypeValidator,
    label: v.string(),
    sourceId: v.optional(v.id("eventMediaSources")),
    visualSourceId: v.optional(v.id("eventMediaSources")),
    audioSourceId: v.optional(v.id("eventMediaSources")),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_programId_position", ["programId", "position"])
    .index("by_programId_key", ["programId", "key"]),
  eventMediaOutputs: defineTable({
    programId: v.id("eventMediaPrograms"),
    eventId: v.id("events"),
    key: v.string(),
    type: eventMediaOutputTypeValidator,
    accountModel: eventMediaOutputAccountModelValidator,
    state: eventMediaOutputStateValidator,
    label: v.string(),
    region: v.optional(v.string()),
    credential: v.optional(eventMediaOutputCredential),
    vrcdnSetup: v.optional(eventMediaVrcdnSetup),
    twitchSetup: v.optional(twitchSetupValidator),
    managedConnection: v.optional(managedConnectionValidator),
    simulcastEnabled: v.optional(v.boolean()),
    compliance: v.optional(eventMediaOutputCompliance),
    playbackLinks: v.array(eventMediaPublicLinkValidator),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_programId_key", ["programId", "key"])
    .index("by_programId_state", ["programId", "state"])
    .index("by_eventId_type", ["eventId", "type"]),
  eventBroadcastConnectionGrants: defineTable({
    eventId: v.id("events"),
    programId: v.id("eventMediaPrograms"),
    communityProfileId: v.id("profiles"),
    actor: v.string(),
    requestId: v.string(),
    payload: v.string(),
    provider: connectionProvider,
    serverUrl: v.string(),
    playbackUrl: v.string(),
    replaceKey: v.boolean(),
    expectedRevision: v.number(),
    createdAt: v.optional(v.number()),
    expiresAt: v.number(),
    outputId: v.optional(v.id("eventMediaOutputs")),
  })
    .index("by_event_request", ["eventId", "requestId"])
    .index("by_community_createdAt", ["communityProfileId", "createdAt"]),
  eventMediaControlRequests: defineTable({
    eventId: v.id("events"),
    sessionId: v.optional(v.id("eventMediaSessions")),
    actorKey: v.string(),
    key: v.string(),
    payload: v.string(),
    commandId: v.id("eventMediaCommands"),
    createdAt: v.number(),
  }).index("by_scope_key", ["eventId", "sessionId", "actorKey", "key"]),
  eventMediaCommands: defineTable({
    adminModeActivationId: v.optional(v.id("adminModeActivations")),
    controlTarget: v.optional(controlTargetValidator),
    priorIntent: v.optional(committedIntentValidator),
    priorIntentSequence: v.optional(v.number()),
    controlPhase: v.optional(v.union(v.literal("preparing"), v.literal("promoting"))),
    preparationExpiresAt: v.optional(v.number()),
    controlOutcome: v.optional(
      v.union(v.literal("superseded"), v.literal("cancelled"), v.literal("failed"), v.literal("ok")),
    ),
    controlFailure: v.optional(controlFailureValidator),
    completionPayload: v.optional(v.string()),

    programId: v.id("eventMediaPrograms"),
    eventId: v.id("events"),
    sessionId: v.optional(v.id("eventMediaSessions")),
    commandType: eventMediaCommandTypeValidator,
    status: eventMediaCommandStatusValidator,
    actor: v.optional(authSubject),
    actorSurface: eventMediaActorSurfaceValidator,
    targetSourceId: v.optional(v.id("eventMediaSources")),
    targetSourceKey: v.optional(v.string()),
    targetSceneId: v.optional(v.id("eventMediaScenes")),
    targetSceneKey: v.optional(v.string()),
    targetOutputId: v.optional(v.id("eventMediaOutputs")),
    targetOutputKey: v.optional(v.string()),
    publicFallbackLinks: v.array(eventMediaPublicLinkValidator),
    note: v.optional(v.string()),
    idempotencyKey: v.optional(v.string()),
    availableAt: v.optional(v.number()),
    sequence: v.optional(v.number()),
    claimedEpoch: v.optional(v.number()),
    acknowledgedEpoch: v.optional(v.number()),
    observedSourceId: v.optional(v.union(v.id("eventMediaSources"), v.null())),
    observedSceneId: v.optional(v.union(v.id("eventMediaScenes"), v.null())),
    observedOutputId: v.optional(v.union(v.id("eventMediaOutputs"), v.null())),
    observedState: v.optional(observedBroadcastStateValidator),
    claimedByWorkerId: v.optional(v.string()),
    errorSummary: v.optional(v.string()),
    createdAt: v.number(),
    claimedAt: v.optional(v.number()),
    completedAt: v.optional(v.number()),
    updatedAt: v.number(),
  })
    .index("by_status_createdAt", ["status", "createdAt"])
    .index("by_status_commandType_availableAt_createdAt", ["status", "commandType", "availableAt", "createdAt"])
    .index("by_programId_status_createdAt", ["programId", "status", "createdAt"])
    .index("by_sessionId_status_createdAt", ["sessionId", "status", "createdAt"])
    .index("by_sessionId_commandType_status", ["sessionId", "commandType", "status"])
    .index("by_eventId_createdAt", ["eventId", "createdAt"])
    .index("by_idempotencyKey", ["idempotencyKey"])
    .index("by_sessionId_sequence", ["sessionId", "sequence"])
    .index("by_session_scope_status_sequence", ["sessionId", "eventId", "programId", "status", "sequence", "createdAt"])
    .index("by_program_scope_session_status_createdAt", ["programId", "eventId", "sessionId", "status", "createdAt"]),
  eventBroadcastConnectionTests: defineTable({
    communityProfileId: v.optional(v.id("profiles")),
    eventId: v.id("events"),
    outputId: v.id("eventMediaOutputs"),
    sessionId: v.id("eventMediaSessions"),
    revision: v.number(),
    idempotencyKey: v.string(),
    marker: v.string(),
    state: v.union(
      v.literal("queued"),
      v.literal("running"),
      v.literal("stopping"),
      v.literal("passed"),
      v.literal("failed"),
      v.literal("cancelled"),
    ),
    cancelRequestedAt: v.optional(v.number()),
    decodedAt: v.optional(v.number()),
    failure: v.optional(v.string()),
    deadlineAt: v.number(),
    queueDeadlineAt: v.number(),
    startedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_eventId_createdAt", ["eventId", "createdAt"])
    .index("by_eventId_idempotencyKey", ["eventId", "idempotencyKey"])
    .index("by_community_createdAt", ["communityProfileId", "createdAt"])
    .index("by_state_createdAt", ["state", "createdAt"]),
  eventMediaSessions: defineTable({
    connectionTest: v.optional(
      v.object({
        jobId: v.id("eventBroadcastConnectionTests"),
        revision: v.number(),
        marker: v.string(),
        deadlineAt: v.number(),
      }),
    ),
    resumeSource: v.optional(
      v.object({ sourceId: v.id("eventMediaSources"), revision: v.number(), slotKey: v.string() }),
    ),
    lineupCursor: v.optional(
      v.object({ sourceId: v.id("eventMediaSources"), revision: v.number(), slotKey: v.string() }),
    ),
    resourceSnapshot: v.optional(resourceSnapshotValidator),
    resourceObservedAt: v.optional(v.number()),
    computeRuntime: v.optional(computeRuntimeValidator),
    committedIntent: v.optional(committedIntentValidator),
    intentSequence: v.optional(v.number()),
    pendingControlCommandId: v.optional(v.id("eventMediaCommands")),
    observedOutputMs: v.optional(v.number()),
    observedSourceRevision: v.optional(v.number()),
    observedSlotKey: v.optional(v.string()),

    mediaSettings: v.optional(mediaSettingsValidator),
    controlProtocolVersion: v.optional(v.literal(2)),
    destinationProfiles: v.optional(sessionDestinationProfilesValidator),
    allocation: v.optional(workerAllocationValidator),
    programId: v.id("eventMediaPrograms"),
    eventId: v.id("events"),
    outputId: v.optional(v.id("eventMediaOutputs")),
    status: eventMediaSessionStatusValidator,
    workerId: v.optional(v.string()),
    epoch: v.optional(v.number()),
    acquiredAt: v.optional(v.number()),
    runtimeDeadlineAt: v.optional(v.number()),
    dispatchId: v.optional(v.string()),
    launchProtocol: v.optional(v.literal("fenced-v1")),
    launchAttemptedAt: v.optional(v.number()),
    dispatchStopConfirmedAt: v.optional(v.number()),
    outputHealth: v.optional(v.array(outputHealthValidator)),
    programObservedAt: v.optional(v.number()),
    openingReady: v.optional(openingReadyValidator),
    outputHealthObservedAt: v.optional(v.number()),
    broadcastMode: v.optional(v.union(v.literal("automatic"), v.literal("manual"), v.literal("hold"))),
    nextCommandSequence: v.optional(v.number()),
    lastAcknowledgedSequence: v.optional(v.number()),
    workerRuntime: v.optional(v.string()),
    workerProvider: v.optional(eventMediaWorkerProviderValidator),
    workerTaskDefinitionArn: v.optional(v.string()),
    workerTaskId: v.optional(v.string()),
    workerTaskStatus: v.optional(eventMediaWorkerTaskStatusValidator),
    workerTaskStatusReason: v.optional(v.string()),
    workerTaskCleanupPending: v.optional(v.boolean()),
    leaseExpiresAt: v.optional(v.number()),
    currentSourceId: v.optional(v.id("eventMediaSources")),
    currentSceneId: v.optional(v.id("eventMediaScenes")),
    artifactLinks: v.optional(v.array(eventMediaWorkerArtifactLinkValidator)),
    health: v.optional(
      v.object({
        lastHeartbeatAt: v.number(),
        outputBitrateKbps: v.optional(v.number()),
        audioPresent: v.optional(v.boolean()),
        droppedSegmentCount: v.optional(v.number()),
        commandFailureCount: v.optional(v.number()),
      }),
    ),
    scheduledStartAt: v.optional(v.number()),
    readyDeadlineAt: v.optional(v.number()),
    startedAt: v.optional(v.number()),
    stopRequestedAt: v.optional(v.number()),
    stoppedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_programId_status", ["programId", "status"])
    .index("by_eventId_status", ["eventId", "status"])
    .index("by_eventId_status_leaseExpiresAt", ["eventId", "status", "leaseExpiresAt"])
    .index("by_status_updatedAt", ["status", "updatedAt"])
    .index("by_dispatchStopConfirmedAt_dispatchId", ["dispatchStopConfirmedAt", "dispatchId"])
    .index("by_workerTaskStatus", ["workerTaskStatus"])
    .index("by_workerTaskStatus_stopConfirmation_task", ["workerTaskStatus", "dispatchStopConfirmedAt", "workerTaskId"])
    .index("by_workerTaskCleanupPending", ["workerTaskCleanupPending"])
    .index("by_workerId_status", ["workerId", "status"])
    .index("by_leaseExpiresAt", ["leaseExpiresAt"]),
  eventMediaAuditEvents: defineTable({
    programId: v.id("eventMediaPrograms"),
    eventId: v.id("events"),
    sessionId: v.optional(v.id("eventMediaSessions")),
    commandId: v.optional(v.id("eventMediaCommands")),
    sourceId: v.optional(v.id("eventMediaSources")),
    outputId: v.optional(v.id("eventMediaOutputs")),
    actor: v.optional(authSubject),
    actorSurface: eventMediaActorSurfaceValidator,
    action: v.string(),
    publicSummary: v.optional(v.string()),
    privateSummary: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index("by_programId_createdAt", ["programId", "createdAt"])
    .index("by_eventId_createdAt", ["eventId", "createdAt"])
    .index("by_commandId", ["commandId"]),
};
