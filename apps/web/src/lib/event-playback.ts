import {
  decideHandoff,
  PREPARE_MS as HANDOFF_PREPARE_MS,
} from "../../../../workers/restream/handoff-policy.mjs";
import { AUDIO_OBSERVATION_FRESHNESS_MS, AUDIO_SILENCE_THRESHOLD_DBFS } from "./event-audio-observation";

export { FAILURE_CONFIRMATION_MS, PREPARE_MS as HANDOFF_PREPARE_MS } from "../../../../workers/restream/handoff-policy.mjs";
export const LINEUP_SILENCE = { thresholdDb: AUDIO_SILENCE_THRESHOLD_DBFS, durationMs: 15_000 };
const OVERRUN_GRACE_MS = 60_000;
const INCOMING_AUDIO_MS = 2_000;

export type PlaybackStream = {
  streamId: string;
  pcUrl: string;
  questUrl: string;
};

export type PlaybackSlot = {
  key: string;
  startAt: number;
  endAt?: number;
  /** Canonical untimed rows must survive the timed-only playback projection. */
  followingBlocked?: boolean;
  stream?: PlaybackStream;
};

/** Evidence timestamps are from one monotonic clock, such as performance.now(). */
export type PlaybackEvidence = {
  failureSince?: number;
  silenceSince?: number;
  audibleSince?: number;
  audioLevelDb?: number;
  observedAt: number;
  progressing: boolean;
  analysisActive: boolean;
};

/** Wall time selects the set. Audio evidence uses only the monotonic observation clock. */
export type HandoffInput = {
  scheduleNow: number;
  observationNow: number;
  current: PlaybackSlot;
  next: PlaybackSlot;
  following: boolean;
  paused: boolean;
  nextReady: boolean;
  /** Absent only when the selected connection has failed to reopen. */
  evidence: PlaybackEvidence | undefined;
  incoming: PlaybackEvidence;
  silence?: typeof LINEUP_SILENCE;
};

function validTimestamp(value: number): boolean {
  return Number.isFinite(value);
}

export { joinLineupSlot as joinSlot } from "../../../../packages/api-contracts/src/lineup-timing";

/** Returns the first wall-clock instant at which the next source may be prepared. */
export function handoffEligibleAt(
  current: PlaybackSlot,
  next: PlaybackSlot,
): number {
  return handoffBoundaryAt(current, next) - HANDOFF_PREPARE_MS;
}

/** Preparation does not authorize promotion before either authored boundary. */
export function handoffBoundaryAt(current: PlaybackSlot, next: PlaybackSlot): number {
  const boundary = current.endAt ?? next.startAt;
  return validTimestamp(boundary) && validTimestamp(next.startAt)
    ? Math.max(boundary, next.startAt)
    : Number.POSITIVE_INFINITY;
}

function policySlot(slot: PlaybackSlot, available = true) {
  return {
    slotKey: slot.key,
    sourceId: slot.stream?.streamId ?? "",
    startAt: slot.startAt,
    endAt: slot.endAt,
    available: available && !!slot.stream,
  };
}

function scheduledPair(current: PlaybackSlot, next: PlaybackSlot, available = true) {
  return {
    mode: "automatic" as const,
    current: { ...policySlot(current, available), endAt: current.endAt ?? next.startAt },
    next: policySlot(next),
    sharesFeed: current.stream?.questUrl === next.stream?.questUrl,
    // There is no worker lease in the browser. Never promote an expired slot.
    sessionDeadline: next.endAt ?? Number.MAX_SAFE_INTEGER,
  };
}

/** Ask the same reducer as the broadcaster when the muted successor may open. */
export function shouldPrepareLineup(current: PlaybackSlot, next: PlaybackSlot, scheduleNow: number, observationNow: number) {
  if (scheduleNow < current.startAt) return false;
  const decision = decideHandoff({
    ...scheduledPair(current, next),
    scheduleNow,
    observationNow,
    policy: { silence: LINEUP_SILENCE },
  });
  return decision.kind === "prepare";
}

function fresh(sample: PlaybackEvidence, now: number) {
  const age = now - sample.observedAt;
  return age >= 0 && age <= AUDIO_OBSERVATION_FRESHNESS_MS;
}

function audibleForOverrun({ observedAt, audibleSince }: PlaybackEvidence) {
  return audibleSince !== undefined && audibleSince >= 0 && observedAt - audibleSince >= INCOMING_AUDIO_MS;
}

/** A browser retains its source on hold, and only unmutes a confirmed switch. */
export function shouldHandoff(input: HandoffInput): boolean {
  const { scheduleNow, observationNow, current, next, evidence, incoming, silence } = input;
  if (!input.following || input.paused || !input.nextReady) return false;
  if (evidence && !fresh(evidence, observationNow)) return false;
  if (!incoming.analysisActive || !incoming.progressing || !fresh(incoming, observationNow)) return false;
  // A ready stream can replace a failed source even during a silent intro.
  // Replacing a working source also requires measured incoming audio.
  const hasAudio = silence && incoming.audioLevelDb !== undefined && incoming.audioLevelDb >= silence.thresholdDb;
  const pair = scheduledPair(current, next, !!evidence);
  const decision = decideHandoff({
    ...pair,
    scheduleNow,
    observationNow,
    evidence: evidence && { ...pair.current, ...evidence },
    nextReadiness: { ...pair.next, ...incoming, ready: true },
    policy: {
      silence: hasAudio ? silence : undefined,
      // A healthy DJ can run long until the next DJ actually has audio.
      maxOverrunMs: hasAudio && audibleForOverrun(incoming) ? OVERRUN_GRACE_MS : undefined,
    },
  });
  return decision.kind === "switch";
}
