import type { PlaybackEvidence } from "./event-playback";

export const AUDIO_SILENCE_THRESHOLD_DBFS = -90;
const AUDIBLE_SUCCESSOR_DBFS = -60;
export const AUDIO_OBSERVATION_INTERVAL_MS = 100;
export const AUDIO_OBSERVATION_FRESHNESS_MS = 500;

/** Levels come from a pre-gain analyser or timed relay metadata on progressing media. */
export type AudioObservationSample = {
  observedAt: number;
  progressing: boolean;
  analysisActive: boolean;
  paused: boolean;
  disconnected: boolean;
} & ({ audioLevel: { kind: "unavailable" }; dbfs?: never } | { dbfs: number; audioLevel?: { kind: "measured"; dbfs: number } });

export function clearPlaybackEvidence(observedAt: number): PlaybackEvidence {
  return {
    observedAt: Number.isFinite(observedAt) ? observedAt : 0,
    progressing: false,
    analysisActive: false,
  };
}

function evidenceWithoutTimers(sample: AudioObservationSample): PlaybackEvidence {
  return {
    observedAt: sample.observedAt,
    progressing: sample.progressing,
    analysisActive: sample.analysisActive,
  };
}

function continuousAudioEvidence(
  previous: PlaybackEvidence | undefined,
  sample: AudioObservationSample,
): PlaybackEvidence {
  const failure = sample.disconnected || !sample.progressing;
  const level = !failure && Number.isFinite(sample.dbfs) ? sample.dbfs : undefined;
  // Match the broadcast input supervisor: equality resets the silence timer.
  const silence = level !== undefined && level < AUDIO_SILENCE_THRESHOLD_DBFS;
  const audible = level !== undefined && level >= AUDIBLE_SUCCESSOR_DBFS;

  return {
    observedAt: sample.observedAt,
    progressing: sample.progressing,
    analysisActive: sample.analysisActive,
    audioLevelDb: level,
    ...(failure ? { failureSince: previous?.failureSince ?? sample.observedAt } : {}),
    ...(silence ? { silenceSince: previous?.silenceSince ?? sample.observedAt } : {}),
    ...(audible ? { audibleSince: previous?.audibleSince ?? sample.observedAt } : {}),
  };
}

/**
 * Accumulates continuous failure, silence or audible input. A discontinuity consumes the
 * first resumed sample as a reset, so a fresh interval starts on a later sample.
 */
export function observeAudio(
  previous: PlaybackEvidence | undefined,
  sample: AudioObservationSample,
): PlaybackEvidence {
  const fallbackAt = previous?.observedAt ?? 0;
  if (!Number.isFinite(sample.observedAt)) {
    return clearPlaybackEvidence(fallbackAt);
  }

  if (sample.paused || !sample.analysisActive) {
    return clearPlaybackEvidence(sample.observedAt);
  }

  if (previous !== undefined) {
    if (!previous.analysisActive) {
      return evidenceWithoutTimers(sample);
    }

    const elapsed = sample.observedAt - previous.observedAt;
    if (
      !Number.isFinite(previous.observedAt) ||
      elapsed < 0 ||
      elapsed > AUDIO_OBSERVATION_FRESHNESS_MS
    ) {
      return evidenceWithoutTimers(sample);
    }
  }

  return continuousAudioEvidence(previous, sample);
}
