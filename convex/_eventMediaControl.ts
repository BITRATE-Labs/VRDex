import type {
  EventMediaCommandInput,
  EventMediaComplianceGateState,
  EventMediaOutputCompliance,
  EventMediaPlaybackPlatform,
  EventMediaPrivateProgramState,
  EventMediaPublicLink,
  EventMediaPublicLinkInput,
  EventMediaPublicProgramState,
  EventMediaVrcdnSetup,
  EventMediaWorkerArtifactLink,
  EventMediaWorkerArtifactLinkInput,
  EventMediaWorkerArtifactType,
  EventMediaWorkerSchedule,
  EventMediaWorkerScheduleInput,
  SanitizedEventMediaCommand,
  SanitizedVrcdnOperatorOwnedOutputSetup,
  VrcdnOperatorOwnedOutputSetupInput,
} from "./_eventMediaControl.contracts";
import { optionalBoundedText } from "./_eventInputs.fields";
import { safeHttpsUrl } from "./_publicFields";
import { parseVrcdnStreamLinks } from "./_vrcdnLinks";

export {
  committedIntentValidator,
  workerSourceTargetValidator,
  openingReadyValidator,
  controlTargetValidator,
  controlFailureValidator,
  controlResultValidator,
  type CommittedIntent,
  type ControlTarget,
  type ControlResult,
  videoPresetValidator,
  workerAllocationValidator,
  mediaSettingsValidator,
  destinationProfileValidator,
  sessionDestinationProfilesValidator,
  type EventMediaProgramState,
  type EventMediaSourceType,
  type EventMediaSourcePurpose,
  type EventMediaSourceState,
  type EventMediaSceneType,
  type EventMediaOutputType,
  type EventMediaOutputAccountModel,
  type EventMediaOutputState,
  type EventMediaSecretStorage,
  type EventMediaVrcdnRegion,
  type EventMediaComplianceGateState,
  type EventMediaCommandType,
  type EventMediaCommandStatus,
  type EventMediaActorSurface,
  type EventMediaSessionStatus,
  type EventMediaPlaybackPlatform,
  type EventMediaWorkerProvider,
  type EventMediaWorkerTaskStatus,
  type EventMediaWorkerArtifactType,
  type EventMediaPublicLinkInput,
  type EventMediaPublicLink,
  type EventMediaWorkerScheduleInput,
  type EventMediaWorkerSchedule,
  type EventMediaWorkerArtifactLinkInput,
  type EventMediaWorkerArtifactLink,
  type EventMediaOutputCredentialRef,
  type EventMediaVrcdnSetup,
  type EventMediaOutputCompliance,
  type VrcdnOperatorOwnedOutputSetupInput,
  type SanitizedVrcdnOperatorOwnedOutputSetup,
  type EventMediaCommandInput,
  type SanitizedEventMediaCommand,
  type EventMediaPrivateProgramState,
  type EventMediaPublicProgramState,
  observedBroadcastStateValidator,
  eventMediaProgramStateValidator,
  eventMediaSourceTypeValidator,
  eventMediaSourcePurposeValidator,
  eventMediaSourceStateValidator,
  eventMediaSceneTypeValidator,
  eventMediaOutputTypeValidator,
  eventMediaOutputAccountModelValidator,
  eventMediaOutputStateValidator,
  eventMediaSecretStorageValidator,
  eventMediaVrcdnRegionValidator,
  eventMediaComplianceGateStateValidator,
  eventMediaCommandTypeValidator,
  eventMediaCommandStatusValidator,
  eventMediaActorSurfaceValidator,
  eventMediaSessionStatusValidator,
  eventMediaPlaybackPlatformValidator,
  eventMediaWorkerProviderValidator,
  eventMediaWorkerTaskStatusValidator,
  eventMediaWorkerArtifactTypeValidator,
  eventMediaPublicLinkValidator,
  eventMediaWorkerArtifactLinkValidator,
} from "./_eventMediaControl.contracts";

const CONTROL_KEY_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;

const CONTROL_NOTE_MAX_LENGTH = 500;

const LINK_LABEL_MAX_LENGTH = 80;

const SECRET_REF_PATTERN = /^[a-z0-9][a-z0-9/_.:-]{2,191}$/;

const FORBIDDEN_SECRET_INPUT_FIELDS = new Set(["ingestUrl", "password", "secret", "secretValue", "streamKey", "token"]);

const S3_URI_PATTERN = /^s3:\/\/[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]\/[A-Za-z0-9!_.*'()/=+:,@-]+$/;

export const EVENT_MEDIA_WORKER_START_LEAD_MS = 5 * 60 * 1000;

export const EVENT_MEDIA_WORKER_READY_LEAD_MS = 2 * 60 * 1000;

function sanitizeControlKey(input: string | undefined, fieldName: string): string | undefined {
  const value = optionalBoundedText(input, fieldName, 64);

  if (value === undefined) {
    return undefined;
  }

  const key = value.toLowerCase();

  if (!CONTROL_KEY_PATTERN.test(key)) {
    throw new Error(`${fieldName} must use lowercase letters, numbers, underscores, or hyphens.`);
  }

  return key;
}

function sanitizeSecretRef(input: string | undefined): string | undefined {
  const value = optionalBoundedText(input, "Credential secret reference", 192);

  if (value === undefined) {
    return undefined;
  }

  if (!SECRET_REF_PATTERN.test(value) || value.includes("://")) {
    throw new Error("Credential secret reference must be a scoped reference name, not a secret value or URL.");
  }

  return value;
}

function optionalIntegerInRange(
  input: number | undefined,
  fieldName: string,
  min: number,
  max: number,
): number | undefined {
  if (input === undefined) {
    return undefined;
  }

  if (!Number.isInteger(input) || input < min || input > max) {
    throw new Error(`${fieldName} must be an integer between ${min} and ${max}.`);
  }

  return input;
}

function requiredTimestamp(input: number, fieldName: string): number {
  if (!Number.isInteger(input) || input <= 0) {
    throw new Error(`${fieldName} must be a positive millisecond timestamp.`);
  }

  return input;
}

function complianceGateState(accepted: boolean | undefined): EventMediaComplianceGateState {
  if (accepted === true) {
    return "accepted";
  }

  return accepted === false ? "blocked" : "pending";
}

function assertNoSecretValueFields(input: Record<string, unknown>) {
  for (const field of Object.keys(input)) {
    if (FORBIDDEN_SECRET_INPUT_FIELDS.has(field)) {
      throw new Error(`${field} must not be stored in event media output setup records.`);
    }
  }
}

function fallbackLabel(platform: EventMediaPlaybackPlatform): string {
  switch (platform) {
    case "browser":
      return "Browser watch link";
    case "pc":
      return "PC stream link";
    case "standalone":
      return "Standalone stream link";
  }
}

function artifactFallbackLabel(type: EventMediaWorkerArtifactType): string {
  switch (type) {
    case "report":
      return "Worker report";
    case "artifact":
      return "Worker artifact";
    case "logs":
      return "Worker logs";
    case "other":
      return "Worker link";
  }
}

function safeWorkerArtifactUrl(input: string): string | undefined {
  if (S3_URI_PATTERN.test(input)) {
    return input;
  }

  const url = safeHttpsUrl(input);

  if (url === undefined) {
    return undefined;
  }

  const parsed = new URL(url);

  if (parsed.username || parsed.password || parsed.search !== "") {
    return undefined;
  }

  return parsed.href;
}

export function sanitizeEventMediaPublicLink(input: EventMediaPublicLinkInput): EventMediaPublicLink {
  const label =
    optionalBoundedText(input.label, "Media link label", LINK_LABEL_MAX_LENGTH) ?? fallbackLabel(input.platform);
  const vrcdnLinks = parseVrcdnStreamLinks(input.url);

  if (vrcdnLinks !== null) {
    const url =
      input.platform === "pc"
        ? vrcdnLinks.pcUrl
        : input.platform === "standalone"
          ? vrcdnLinks.questUrl
          : // Browser playback uses MPEG-TS. Derived VRCDN HLS is not available.
            (vrcdnLinks.directVideoUrl ?? vrcdnLinks.questUrl);

    return { platform: input.platform, label, url };
  }

  const url = safeHttpsUrl(input.url);

  if (url === undefined) {
    throw new Error("Media control public links must use HTTPS or a recognized VRCDN stream URL.");
  }

  return { platform: input.platform, label, url };
}

export function sanitizeEventMediaPublicLinks(input: EventMediaPublicLinkInput[] | undefined): EventMediaPublicLink[] {
  const links: EventMediaPublicLink[] = [];
  const seen = new Set<string>();

  for (const link of input ?? []) {
    const sanitized = sanitizeEventMediaPublicLink(link);
    const key = `${sanitized.platform}:${sanitized.url.toLowerCase()}`;

    if (seen.has(key)) {
      continue;
    }

    seen.add(key);
    links.push(sanitized);
  }

  return links;
}

export function sanitizeEventMediaWorkerSchedule(input: EventMediaWorkerScheduleInput): EventMediaWorkerSchedule {
  const eventStartAt = requiredTimestamp(input.eventStartAt, "Event start time");
  const scheduledStartAt = requiredTimestamp(
    input.scheduledStartAt ?? eventStartAt - EVENT_MEDIA_WORKER_START_LEAD_MS,
    "Worker scheduled start time",
  );
  const readyDeadlineAt = requiredTimestamp(
    input.readyDeadlineAt ?? eventStartAt - EVENT_MEDIA_WORKER_READY_LEAD_MS,
    "Worker ready deadline",
  );

  if (scheduledStartAt >= eventStartAt) {
    throw new Error("Worker scheduled start time must be before the event starts.");
  }

  if (readyDeadlineAt >= eventStartAt) {
    throw new Error("Worker ready deadline must be before the event starts.");
  }

  if (readyDeadlineAt < scheduledStartAt) {
    throw new Error("Worker ready deadline must be at or after the scheduled start time.");
  }

  return { scheduledStartAt, readyDeadlineAt };
}

export function sanitizeEventMediaWorkerArtifactLinks(
  input: EventMediaWorkerArtifactLinkInput[] | undefined,
): EventMediaWorkerArtifactLink[] {
  const links: EventMediaWorkerArtifactLink[] = [];
  const seen = new Set<string>();

  for (const link of input ?? []) {
    const type = link.type ?? "artifact";
    const label =
      optionalBoundedText(link.label, "Worker artifact label", LINK_LABEL_MAX_LENGTH) ?? artifactFallbackLabel(type);
    const url = safeWorkerArtifactUrl(link.url);

    if (url === undefined) {
      throw new Error(
        "Worker artifact links must be private S3 URIs or HTTPS URLs without embedded credentials or query strings.",
      );
    }

    const key = `${type}:${url.toLowerCase()}`;

    if (seen.has(key)) {
      continue;
    }

    seen.add(key);
    links.push({ type, label, url });
  }

  return links;
}

function requireCommandTarget(
  input: EventMediaCommandInput,
  targetSourceKey: string | undefined,
  targetSceneKey: string | undefined,
  publicFallbackLinks: EventMediaPublicLink[],
) {
  if (
    ["preview_source", "switch_source", "mark_source_live", "mark_source_offline"].includes(input.type) &&
    targetSourceKey === undefined
  ) {
    throw new Error(`${input.type} requires a target source key.`);
  }

  if (input.type === "show_hold_scene" && targetSceneKey === undefined) {
    throw new Error("show_hold_scene requires a target scene key.");
  }

  if (
    ["force_direct_link_fallback", "publish_fallback_link"].includes(input.type) &&
    publicFallbackLinks.length === 0
  ) {
    throw new Error("Direct-link fallback requires at least one public fallback link.");
  }
}

export function sanitizeEventMediaCommandInput(input: EventMediaCommandInput): SanitizedEventMediaCommand {
  for (const value of [input.expectedSourceRevision, input.expectedIntentSequence]) {
    if (value !== undefined && (!Number.isSafeInteger(value) || value < 0))
      throw Error("Invalid confirmation revision.");
  }
  const targetSourceKey = sanitizeControlKey(input.targetSourceKey, "Target source key");
  const targetSceneKey = sanitizeControlKey(input.targetSceneKey, "Target scene key");
  const targetOutputKey = sanitizeControlKey(input.targetOutputKey, "Target output key");
  const publicFallbackLinks = sanitizeEventMediaPublicLinks(input.publicFallbackLinks);
  const note = optionalBoundedText(input.note, "Media command note", CONTROL_NOTE_MAX_LENGTH);

  requireCommandTarget(input, targetSourceKey, targetSceneKey, publicFallbackLinks);

  return {
    type: input.type,
    ...(input.expectedSessionId === undefined ? {} : { expectedSessionId: input.expectedSessionId }),
    ...(input.expectedSourceRevision === undefined ? {} : { expectedSourceRevision: input.expectedSourceRevision }),
    ...(input.expectedIntentSequence === undefined ? {} : { expectedIntentSequence: input.expectedIntentSequence }),
    ...(targetSourceKey === undefined ? {} : { targetSourceKey }),
    ...(targetSceneKey === undefined ? {} : { targetSceneKey }),
    ...(targetOutputKey === undefined ? {} : { targetOutputKey }),
    publicFallbackLinks,
    ...(note === undefined ? {} : { note }),
  };
}

export function sanitizeVrcdnOperatorOwnedOutputSetup(
  input: VrcdnOperatorOwnedOutputSetupInput,
): SanitizedVrcdnOperatorOwnedOutputSetup {
  assertNoSecretValueFields(input as Record<string, unknown>);

  const key = sanitizeControlKey(input.key, "Output key");
  const label = optionalBoundedText(input.label, "Output label", LINK_LABEL_MAX_LENGTH);
  const secretRef = sanitizeSecretRef(input.credentialRef);
  const playbackLinks = sanitizeEventMediaPublicLinks(input.playbackLinks);
  const vrcdnSetup: EventMediaVrcdnSetup = {
    ...(input.ingestRegion === undefined ? {} : { ingestRegion: input.ingestRegion }),
    ...optionalNumberField(
      "targetVideoBitrateKbps",
      optionalIntegerInRange(input.targetVideoBitrateKbps, "Target video bitrate", 500, 6000),
    ),
    ...(input.keyframeIntervalSeconds === undefined ? {} : { keyframeIntervalSeconds: input.keyframeIntervalSeconds }),
    ...(input.audioSampleRateHz === undefined ? {} : { audioSampleRateHz: input.audioSampleRateHz }),
    ...optionalNumberField(
      "targetAudioBitrateKbps",
      optionalIntegerInRange(input.targetAudioBitrateKbps, "Target audio bitrate", 64, 320),
    ),
  };
  const compliance: EventMediaOutputCompliance = {
    sourceConsent: complianceGateState(input.sourceConsentAccepted),
    destinationAuthority: complianceGateState(input.destinationAuthorityAccepted),
    providerRules: complianceGateState(input.providerRulesAccepted),
    rightsClearedMedia: complianceGateState(input.rightsClearedMediaAccepted),
  };
  const hasAcceptedCompliance = Object.values(compliance).every((state) => state === "accepted");

  if (key === undefined) {
    throw new Error("Output key is required.");
  }

  if (label === undefined) {
    throw new Error("Output label is required.");
  }

  return {
    key,
    type: "vrcdn",
    accountModel: "operator_owned",
    state: secretRef !== undefined && hasAcceptedCompliance ? "ready" : "draft",
    label,
    ...(secretRef === undefined ? {} : { credential: { storage: "operator_secret_store", secretRef } }),
    vrcdnSetup,
    compliance,
    playbackLinks,
  };
}

function optionalNumberField<Key extends string>(key: Key, value: number | undefined): { [K in Key]?: number } {
  return value === undefined ? {} : ({ [key]: value } as { [K in Key]: number });
}

export function toPublicEventMediaProgramState(state: EventMediaPrivateProgramState): EventMediaPublicProgramState {
  return {
    status: state.status,
    ...(state.currentSourceLabel === undefined ? {} : { currentSourceLabel: state.currentSourceLabel }),
    ...(state.currentOutputLabel === undefined ? {} : { currentOutputLabel: state.currentOutputLabel }),
    publicLinks: sanitizeEventMediaPublicLinks(state.publicLinks),
    directFallbackLinks: sanitizeEventMediaPublicLinks(state.directFallbackLinks),
  };
}
