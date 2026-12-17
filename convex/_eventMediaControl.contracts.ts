import { type Infer, v } from "convex/values";

export const committedIntentValidator = v.union(
  v.object({ kind: v.literal("automatic") }),
  v.object({ kind: v.literal("manual"), sourceId: v.id("eventMediaSources"), revision: v.number() }),
  v.object({ kind: v.literal("slate") }),
);

export const workerSourceTargetValidator = v.object({
  sourceId: v.id("eventMediaSources"),
  revision: v.number(),
  slotKey: v.string(),
});

export const openingReadyValidator = v.object({ source: workerSourceTargetValidator, expiresAt: v.number() });

export const controlTargetValidator = v.union(
  v.object({
    kind: v.literal("source"),
    source: workerSourceTargetValidator,
    mode: v.union(v.literal("manual"), v.literal("automatic")),
  }),
  v.object({ kind: v.literal("slate"), mode: v.union(v.literal("slate"), v.literal("automatic")) }),
);

export const controlFailureValidator = v.union(
  v.literal("expired"),
  v.literal("source_unavailable"),
  v.literal("actor_revoked"),
);

export const controlResultValidator = v.union(
  v.object({
    kind: v.literal("ok"),
    intentSequence: v.optional(v.number()),
    preparationExpiresAt: v.optional(v.number()),
    duplicate: v.optional(v.boolean()),
  }),
  v.object({ kind: v.literal("superseded") }),
  v.object({ kind: v.literal("cancelled") }),
  v.object({ kind: v.literal("failed"), reason: controlFailureValidator }),
  v.object({
    kind: v.literal("fenced"),
    reason: v.union(v.literal("lease"), v.literal("destination"), v.literal("stopped")),
  }),
);

export type CommittedIntent = Infer<typeof committedIntentValidator>;

export type ControlTarget = Infer<typeof controlTargetValidator>;

export type ControlResult = Infer<typeof controlResultValidator>;

export const videoPresetValidator = v.union(
  v.literal("480p30"),
  v.literal("480p60"),
  v.literal("720p30"),
  v.literal("720p60"),
  v.literal("1080p30"),
  v.literal("1080p60"),
);

export const workerAllocationValidator = v.object({
  cpuUnits: v.number(),
  memoryMiB: v.number(),
  evidenceId: v.string(),
});

export const mediaSettingsValidator = v.object({
  videoPreset: videoPresetValidator,
  audioBitrateKbps: v.union(v.literal(160), v.literal(320)),
});

export const destinationProfileValidator = v.object({
  videoPreset: videoPresetValidator,
  width: v.number(),
  height: v.number(),
  frameRate: v.number(),
  videoBitrateKbps: v.number(),
  audioBitrateKbps: v.union(v.literal(160), v.literal(320)),
  audioChannels: v.number(),
  audioSampleRateHz: v.number(),
  keyframeIntervalSeconds: v.number(),
});

export const sessionDestinationProfilesValidator = v.array(
  v.object({
    outputId: v.id("eventMediaOutputs"),
    destination: v.union(v.literal("vrcdn"), v.literal("twitch"), v.literal("custom")),
    profile: destinationProfileValidator,
  }),
);

export type EventMediaProgramState =
  | "draft"
  | "ready"
  | "starting"
  | "live"
  | "hold"
  | "fallback"
  | "stopping"
  | "ended"
  | "error"
  | "disabled";

export type EventMediaSourceType =
  | "performer_stream"
  | "vj_stream"
  | "event_camera"
  | "vrcdn_link"
  | "twitch_watch"
  | "hls_url"
  | "rtmp_source"
  | "uploaded_file"
  | "static_image"
  | "audio_loop"
  | "manual_link"
  | "other";

export type EventMediaSourcePurpose =
  | "program"
  | "visual_restream"
  | "camera"
  | "hold_visual"
  | "hold_audio"
  | "fallback"
  | "watch";

export type EventMediaSourceState =
  | "draft"
  | "ready"
  | "live"
  | "offline"
  | "stale"
  | "unknown"
  | "failed"
  | "disabled";

export type EventMediaSceneType = "source" | "hold_slate" | "intro" | "outro" | "offline_card" | "countdown";

export type EventMediaOutputType = "vrcdn" | "external_rtmp" | "aws_hls" | "ivs" | "manual";

export type EventMediaOutputAccountModel = "operator_owned";

export type EventMediaOutputState = "draft" | "ready" | "active" | "disabled" | "failed";

export type EventMediaSecretStorage = "operator_secret_store";

export type EventMediaVrcdnRegion = "europe" | "north_america" | "south_america" | "asia" | "oceania";

export type EventMediaComplianceGateState = "pending" | "accepted" | "blocked";

export type EventMediaCommandType =
  | "go_opening"
  | "set_automatic_mode"
  | "start_program"
  | "stop_program"
  | "preview_source"
  | "switch_next"
  | "switch_previous"
  | "switch_source"
  | "resume_previous"
  | "hold_current"
  | "show_hold_scene"
  | "publish_fallback_link"
  | "switch_hold"
  | "next_slot"
  | "previous_slot"
  | "force_direct_link_fallback"
  | "mark_source_live"
  | "mark_source_offline"
  | "publish_current_public_watch_link";

export type EventMediaCommandStatus = "queued" | "claimed" | "succeeded" | "failed" | "cancelled";

export type EventMediaActorSurface = "web" | "discord" | "worker" | "system";

export type EventMediaSessionStatus =
  | "scheduled"
  | "starting"
  | "live"
  | "hold"
  | "fallback"
  | "stopping"
  | "ended"
  | "error";

export type EventMediaPlaybackPlatform = "browser" | "pc" | "standalone";

export type EventMediaWorkerProvider = "aws_ecs";

export type EventMediaWorkerTaskStatus = "queued" | "starting" | "running" | "stopping" | "stopped" | "failed";

export type EventMediaWorkerArtifactType = "report" | "artifact" | "logs" | "other";

export type EventMediaPublicLinkInput = {
  platform: EventMediaPlaybackPlatform;
  label?: string;
  url: string;
};

export type EventMediaPublicLink = {
  platform: EventMediaPlaybackPlatform;
  label: string;
  url: string;
};

export type EventMediaWorkerScheduleInput = {
  eventStartAt: number;
  scheduledStartAt?: number;
  readyDeadlineAt?: number;
};

export type EventMediaWorkerSchedule = {
  scheduledStartAt: number;
  readyDeadlineAt: number;
};

export type EventMediaWorkerArtifactLinkInput = {
  type?: EventMediaWorkerArtifactType;
  label?: string;
  url: string;
};

export type EventMediaWorkerArtifactLink = {
  type: EventMediaWorkerArtifactType;
  label: string;
  url: string;
};

export type EventMediaOutputCredentialRef = {
  storage: EventMediaSecretStorage;
  secretRef: string;
};

export type EventMediaVrcdnSetup = {
  ingestRegion?: EventMediaVrcdnRegion;
  targetVideoBitrateKbps?: number;
  keyframeIntervalSeconds?: 1 | 2;
  audioSampleRateHz?: 48000;
  targetAudioBitrateKbps?: number;
};

export type EventMediaOutputCompliance = {
  sourceConsent: EventMediaComplianceGateState;
  destinationAuthority: EventMediaComplianceGateState;
  providerRules: EventMediaComplianceGateState;
  rightsClearedMedia: EventMediaComplianceGateState;
};

export type VrcdnOperatorOwnedOutputSetupInput = {
  key: string;
  label: string;
  credentialRef?: string;
  ingestRegion?: EventMediaVrcdnRegion;
  playbackLinks?: EventMediaPublicLinkInput[];
  targetVideoBitrateKbps?: number;
  keyframeIntervalSeconds?: 1 | 2;
  audioSampleRateHz?: 48000;
  targetAudioBitrateKbps?: number;
  sourceConsentAccepted?: boolean;
  destinationAuthorityAccepted?: boolean;
  providerRulesAccepted?: boolean;
  rightsClearedMediaAccepted?: boolean;
};

export type SanitizedVrcdnOperatorOwnedOutputSetup = {
  key: string;
  type: "vrcdn";
  accountModel: "operator_owned";
  state: "draft" | "ready";
  label: string;
  credential?: EventMediaOutputCredentialRef;
  vrcdnSetup: EventMediaVrcdnSetup;
  compliance: EventMediaOutputCompliance;
  playbackLinks: EventMediaPublicLink[];
};

export type EventMediaCommandInput = {
  expectedSessionId?: string;
  expectedSourceRevision?: number;
  expectedIntentSequence?: number;
  type: EventMediaCommandType;
  targetSourceKey?: string;
  targetSceneKey?: string;
  targetOutputKey?: string;
  publicFallbackLinks?: EventMediaPublicLinkInput[];
  note?: string;
};

export type SanitizedEventMediaCommand = {
  expectedSessionId?: string;
  expectedSourceRevision?: number;
  expectedIntentSequence?: number;
  type: EventMediaCommandType;
  targetSourceKey?: string;
  targetSceneKey?: string;
  targetOutputKey?: string;
  publicFallbackLinks: EventMediaPublicLink[];
  note?: string;
};

export type EventMediaPrivateProgramState = {
  status: EventMediaProgramState;
  currentSourceLabel?: string;
  currentOutputLabel?: string;
  publicLinks?: EventMediaPublicLinkInput[];
  directFallbackLinks?: EventMediaPublicLinkInput[];
  activeWorkerId?: string;
  workerLeaseExpiresAt?: number;
  commandQueueDepth?: number;
  credentialRefs?: string[];
  privateNotes?: string;
};

export type EventMediaPublicProgramState = {
  status: EventMediaProgramState;
  currentSourceLabel?: string;
  currentOutputLabel?: string;
  publicLinks: EventMediaPublicLink[];
  directFallbackLinks: EventMediaPublicLink[];
};

export const observedBroadcastStateValidator = v.union(
  v.literal("live"),
  v.literal("hold"),
  v.literal("fallback"),
  v.literal("ended"),
  v.literal("error"),
);

const broadcastLifecycleStates = [
  v.literal("starting"),
  v.literal("live"),
  v.literal("hold"),
  v.literal("fallback"),
  v.literal("stopping"),
  v.literal("ended"),
  v.literal("error"),
] as const;
export const eventMediaProgramStateValidator = v.union(
  v.literal("draft"),
  v.literal("ready"),
  ...broadcastLifecycleStates,
  v.literal("disabled"),
);

export const eventMediaSourceTypeValidator = v.union(
  v.literal("performer_stream"),
  v.literal("vj_stream"),
  v.literal("event_camera"),
  v.literal("vrcdn_link"),
  v.literal("twitch_watch"),
  v.literal("hls_url"),
  v.literal("rtmp_source"),
  v.literal("uploaded_file"),
  v.literal("static_image"),
  v.literal("audio_loop"),
  v.literal("manual_link"),
  v.literal("other"),
);

export const eventMediaSourcePurposeValidator = v.union(
  v.literal("program"),
  v.literal("visual_restream"),
  v.literal("camera"),
  v.literal("hold_visual"),
  v.literal("hold_audio"),
  v.literal("fallback"),
  v.literal("watch"),
);

export const eventMediaSourceStateValidator = v.union(
  v.literal("draft"),
  v.literal("ready"),
  v.literal("live"),
  v.literal("offline"),
  v.literal("stale"),
  v.literal("unknown"),
  v.literal("failed"),
  v.literal("disabled"),
);

export const eventMediaSceneTypeValidator = v.union(
  v.literal("source"),
  v.literal("hold_slate"),
  v.literal("intro"),
  v.literal("outro"),
  v.literal("offline_card"),
  v.literal("countdown"),
);

export const eventMediaOutputTypeValidator = v.union(
  v.literal("vrcdn"),
  v.literal("external_rtmp"),
  v.literal("aws_hls"),
  v.literal("ivs"),
  v.literal("manual"),
);

export const eventMediaOutputAccountModelValidator = v.literal("operator_owned");

export const eventMediaOutputStateValidator = v.union(
  v.literal("draft"),
  v.literal("ready"),
  v.literal("active"),
  v.literal("disabled"),
  v.literal("failed"),
);

export const eventMediaSecretStorageValidator = v.literal("operator_secret_store");

export const eventMediaVrcdnRegionValidator = v.union(
  v.literal("europe"),
  v.literal("north_america"),
  v.literal("south_america"),
  v.literal("asia"),
  v.literal("oceania"),
);

export const eventMediaComplianceGateStateValidator = v.union(
  v.literal("pending"),
  v.literal("accepted"),
  v.literal("blocked"),
);

export const eventMediaCommandTypeValidator = v.union(
  v.literal("go_opening"),
  v.literal("set_automatic_mode"),
  v.literal("start_program"),
  v.literal("stop_program"),
  v.literal("preview_source"),
  v.literal("switch_next"),
  v.literal("switch_previous"),
  v.literal("switch_source"),
  v.literal("resume_previous"),
  v.literal("hold_current"),
  v.literal("show_hold_scene"),
  v.literal("publish_fallback_link"),
  v.literal("switch_hold"),
  v.literal("next_slot"),
  v.literal("previous_slot"),
  v.literal("force_direct_link_fallback"),
  v.literal("mark_source_live"),
  v.literal("mark_source_offline"),
  v.literal("publish_current_public_watch_link"),
);

export const eventMediaCommandStatusValidator = v.union(
  v.literal("queued"),
  v.literal("claimed"),
  v.literal("succeeded"),
  v.literal("failed"),
  v.literal("cancelled"),
);

export const eventMediaActorSurfaceValidator = v.union(
  v.literal("web"),
  v.literal("discord"),
  v.literal("worker"),
  v.literal("system"),
);

export const eventMediaSessionStatusValidator = v.union(v.literal("scheduled"), ...broadcastLifecycleStates);

export const eventMediaPlaybackPlatformValidator = v.union(
  v.literal("browser"),
  v.literal("pc"),
  v.literal("standalone"),
);

export const eventMediaWorkerProviderValidator = v.literal("aws_ecs");

export const eventMediaWorkerTaskStatusValidator = v.union(
  v.literal("queued"),
  v.literal("starting"),
  v.literal("running"),
  v.literal("stopping"),
  v.literal("stopped"),
  v.literal("failed"),
);

export const eventMediaWorkerArtifactTypeValidator = v.union(
  v.literal("report"),
  v.literal("artifact"),
  v.literal("logs"),
  v.literal("other"),
);

export const eventMediaPublicLinkValidator = v.object({
  platform: eventMediaPlaybackPlatformValidator,
  label: v.string(),
  url: v.string(),
});

export const eventMediaWorkerArtifactLinkValidator = v.object({
  type: eventMediaWorkerArtifactTypeValidator,
  label: v.string(),
  url: v.string(),
});
