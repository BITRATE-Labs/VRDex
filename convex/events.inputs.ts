import { broadcastInputValidator } from "./_eventBroadcastSources";
import type { EventDraftUpdateInput, EventOwnerDraftInput } from "./_eventInputs";
import {
  eventMediaCommandTypeValidator,
  eventMediaPlaybackPlatformValidator,
  eventMediaSessionStatusValidator,
  eventMediaVrcdnRegionValidator,
  eventMediaWorkerArtifactTypeValidator,
  eventMediaWorkerProviderValidator,
  eventMediaWorkerTaskStatusValidator,
} from "./_eventMediaControl";
import { v } from "convex/values";

import { eventMediaLinkType, eventMediaLinkPresentation } from "./schema.fields";

const eventMediaPlaybackLinkInput = v.object({
  platform: eventMediaPlaybackPlatformValidator,
  label: v.optional(v.string()),
  url: v.string(),
});

export const eventMediaWorkerArtifactLinkInput = v.object({
  type: v.optional(eventMediaWorkerArtifactTypeValidator),
  label: v.optional(v.string()),
  url: v.string(),
});

const eventMediaWorkerHealthInput = v.object({
  outputBitrateKbps: v.optional(v.number()),
  audioPresent: v.optional(v.boolean()),
  droppedSegmentCount: v.optional(v.number()),
  commandFailureCount: v.optional(v.number()),
});

export const eventDraftArgs = {
  title: v.string(),
  startAt: v.number(),
  doorsOpenAt: v.optional(v.number()),
  endAt: v.optional(v.number()),
  timezone: v.optional(v.string()),
  communitySlug: v.optional(v.string()),
  summary: v.optional(v.string()),
  notes: v.optional(v.string()),
  sourceLabel: v.optional(v.string()),
  sourceUrl: v.optional(v.string()),
  posterImageUrl: v.optional(v.string()),
  bannerImageUrl: v.optional(v.string()),
  thumbnailImageUrl: v.optional(v.string()),
  watchMode: v.optional(v.union(v.literal("event_stream"), v.literal("performer_sequence"))),
  watchSurfaceEnabled: v.optional(v.boolean()),
  mediaLinks: v.optional(
    v.array(
      v.object({
        type: eventMediaLinkType,
        label: v.string(),
        url: v.string(),
        presentation: v.optional(eventMediaLinkPresentation),
      }),
    ),
  ),
  participantLinks: v.optional(
    v.array(
      v.object({
        personSlug: v.string(),
        roleLabel: v.optional(v.string()),
        sourceLabel: v.optional(v.string()),
        sourceUrl: v.optional(v.string()),
        notes: v.optional(v.string()),
      }),
    ),
  ),
  slotLinks: v.optional(
    v.array(
      v.object({
        selectedStreamId: v.optional(v.union(v.string(), v.null())),
        broadcastInput: v.optional(v.union(broadcastInputValidator, v.null())),
        personSlug: v.optional(v.string()),
        displayLabel: v.string(),
        roleLabel: v.optional(v.string()),
        startAt: v.number(),
        endAt: v.optional(v.number()),
        sourceLabel: v.optional(v.string()),
        sourceUrl: v.optional(v.string()),
        notes: v.optional(v.string()),
      }),
    ),
  ),
  worldSlug: v.optional(v.string()),
};

export const eventDraftUpdateArgs = {
  ...eventDraftArgs,
  scheduleKind: v.optional(v.union(v.literal("timed"), v.literal("date_only"))),
  eventDate: v.optional(v.string()),
  venueLabel: v.optional(v.string()),
  sharedLineup: v.optional(v.literal(true)),
  lineup: v.optional(
    v.array(
      v.object({
        clientKey: v.string(),
        position: v.number(),
        performerLabel: v.string(),
        performers: v.optional(
          v.array(
            v.object({
              label: v.string(),
              personSlug: v.optional(v.string()),
              previousCreditKey: v.optional(v.string()),
            }),
          ),
        ),
        feedPersonSlug: v.optional(v.union(v.string(), v.null())),
        personSlug: v.optional(v.string()),
        roleLabel: v.optional(v.string()),
        startAt: v.optional(v.number()),
        endAt: v.optional(v.number()),
        selectedStreamId: v.optional(v.union(v.string(), v.null())),
        broadcastInput: v.optional(v.union(broadcastInputValidator, v.null())),
      }),
    ),
  ),
  title: v.optional(v.string()),
  startAt: v.optional(v.number()),
  doorsOpenAt: v.optional(v.union(v.number(), v.null())),
  endAt: v.optional(v.union(v.number(), v.null())),
  timezone: v.optional(v.union(v.string(), v.null())),
  worldSlug: v.optional(v.union(v.string(), v.null())),
  summary: v.optional(v.union(v.string(), v.null())),
  notes: v.optional(v.union(v.string(), v.null())),
  sourceUrl: v.optional(v.union(v.string(), v.null())),
  posterImageUrl: v.optional(v.union(v.string(), v.null())),
  bannerImageUrl: v.optional(v.union(v.string(), v.null())),
  thumbnailImageUrl: v.optional(v.union(v.string(), v.null())),
};

export const vrcdnOutputSetupArgs = {
  currentSlug: v.string(),
  key: v.string(),
  label: v.string(),
  outputAccountKey: v.optional(v.string()),
  credentialRef: v.optional(v.string()),
  ingestRegion: v.optional(eventMediaVrcdnRegionValidator),
  playbackLinks: v.optional(v.array(eventMediaPlaybackLinkInput)),
  targetVideoBitrateKbps: v.optional(v.number()),
  keyframeIntervalSeconds: v.optional(v.union(v.literal(1), v.literal(2))),
  audioSampleRateHz: v.optional(v.literal(48000)),
  targetAudioBitrateKbps: v.optional(v.number()),
  sourceConsentAccepted: v.optional(v.boolean()),
  destinationAuthorityAccepted: v.optional(v.boolean()),
  providerRulesAccepted: v.optional(v.boolean()),
  rightsClearedMediaAccepted: v.optional(v.boolean()),
};

const workerTaskFields = {
  workerRuntime: v.optional(v.string()),
  workerProvider: v.optional(eventMediaWorkerProviderValidator),
  workerTaskDefinitionArn: v.optional(v.string()),
  workerTaskId: v.optional(v.string()),
  workerTaskStatus: v.optional(eventMediaWorkerTaskStatusValidator),
  workerTaskStatusReason: v.optional(v.string()),
};

export const eventMediaWorkerScheduleArgs = {
  currentSlug: v.string(),
  startImmediately: v.optional(v.boolean()),
  schedulePreShow: v.optional(v.boolean()),
  outputKey: v.optional(v.string()),
  scheduledStartAt: v.optional(v.number()),
  readyDeadlineAt: v.optional(v.number()),
  ...workerTaskFields,
  artifactLinks: v.optional(v.array(eventMediaWorkerArtifactLinkInput)),
};

export const eventMediaCommandArgs = {
  expectedSessionId: v.optional(v.id("eventMediaSessions")),
  expectedSourceRevision: v.optional(v.number()),
  expectedIntentSequence: v.optional(v.number()),
  idempotencyKey: v.string(),
  currentSlug: v.string(),
  type: eventMediaCommandTypeValidator,
  targetSourceKey: v.optional(v.string()),
  targetSceneKey: v.optional(v.string()),
  targetOutputKey: v.optional(v.string()),
  publicFallbackLinks: v.optional(v.array(eventMediaPlaybackLinkInput)),
  note: v.optional(v.string()),
};

export const eventMediaWorkerSessionArgs = {
  currentSlug: v.string(),
  sessionId: v.id("eventMediaSessions"),
};

export const eventMediaWorkerTaskStatusArgs = {
  ...eventMediaWorkerSessionArgs,
  status: v.optional(eventMediaSessionStatusValidator),
  workerId: v.optional(v.string()),
  ...workerTaskFields,
  leaseExpiresAt: v.optional(v.number()),
  health: v.optional(eventMediaWorkerHealthInput),
  artifactLinks: v.optional(v.array(eventMediaWorkerArtifactLinkInput)),
};

export const eventMediaWorkerBridgeArgs = {
  bridgeToken: v.string(),
  workerId: v.string(),
};

export const eventMediaWorkerBridgeTaskStatusArgs = {
  ...eventMediaWorkerBridgeArgs,
  sessionId: v.id("eventMediaSessions"),
  commandId: v.optional(v.id("eventMediaCommands")),
  status: v.optional(eventMediaSessionStatusValidator),
  ...workerTaskFields,
  leaseExpiresAt: v.optional(v.number()),
  health: v.optional(eventMediaWorkerHealthInput),
  artifactLinks: v.optional(v.array(eventMediaWorkerArtifactLinkInput)),
};

export function boundedLimit(value: number | undefined, fallback: number, max: number): number {
  return Math.max(1, Math.min(value ?? fallback, max));
}

export function optionalTrimmedText(
  input: string | undefined,
  fieldName: string,
  maxLength: number,
): string | undefined {
  if (input === undefined) {
    return undefined;
  }

  const value = input.trim();

  if (value.length === 0) {
    return undefined;
  }

  if (value.length > maxLength) {
    throw new Error(`${fieldName} must be ${maxLength} characters or fewer.`);
  }

  return value;
}

export function optionalPositiveTimestamp(input: number | undefined, fieldName: string): number | undefined {
  if (input === undefined) {
    return undefined;
  }

  if (!Number.isInteger(input) || input <= 0) {
    throw new Error(`${fieldName} must be a positive millisecond timestamp.`);
  }

  return input;
}

export function requireBridgeWorkerId(input: string): string {
  const workerId = optionalTrimmedText(input, "Worker id", 128);

  if (workerId === undefined) {
    throw new Error("Worker id is required.");
  }

  return workerId;
}

export function suppliedEventDraftFields(input: EventDraftUpdateInput) {
  const fields = new Set<keyof EventOwnerDraftInput>();

  for (const field of Object.keys(eventDraftUpdateArgs) as Array<keyof EventOwnerDraftInput>) {
    if (Object.prototype.hasOwnProperty.call(input, field)) {
      fields.add(field);
    }
  }

  return fields;
}

export function optionalValue<T>(key: string, value: T | undefined): Record<string, T> {
  return value === undefined ? {} : { [key]: value };
}

export const BROADCAST_PRE_SHOW_LEAD_MS = 20 * 60_000;
