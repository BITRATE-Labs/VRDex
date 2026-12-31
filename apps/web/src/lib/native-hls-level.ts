import { HLS_RMS_ATTRIBUTE, readAudioLevel } from "@vrdex/media-relay";
import { AUDIO_OBSERVATION_FRESHNESS_MS } from "./event-audio-observation";

type MetadataCue = TextTrackCue & { value?: { key?: string; data?: unknown } };
type CueHistory = WeakMap<TextTrack, MetadataCue[]>;
const MAX_CUES = 32;

function cueAt(cues: ArrayLike<TextTrackCue> | null, time: number) {
  if (!cues) return;
  // Native tracks can retain old cues. Bound the fallback to recent entries.
  const from = Math.max(0, cues.length - MAX_CUES);
  for (let i = cues.length - 1; i >= from; i--) {
    const cue = cues[i] as MetadataCue;
    if (cue.value?.key === HLS_RMS_ATTRIBUTE && time >= cue.startTime && time < cue.endTime) return cue;
  }
}

/** hls.js evicts cues with the playlist even when those segments are still buffered. */
function bufferedCues(track: TextTrack, time: number, history: CueHistory) {
  const live: MetadataCue[] = [];
  const cues = track.cues;
  if (cues) {
    for (let i = Math.max(0, cues.length - MAX_CUES); i < cues.length; i++) {
      const cue = cues[i] as MetadataCue;
      if (cue.value?.key === HLS_RMS_ATTRIBUTE) live.push(cue);
    }
  }
  // Only carry the evicted prefix across windows sharing the same cue object.
  // Never fill a gap in a playlist or splice unrelated media timelines.
  const previous = history.get(track);
  const overlap = previous?.indexOf(live[0]) ?? -1;
  const buffered = previous && overlap > 0
    ? previous.slice(0, overlap).filter(cue => cue.endTime > time)
    : [];
  const retained = buffered.concat(live).slice(-MAX_CUES);
  history.set(track, retained);
  return retained;
}

/** Native HLS DataCue and hls.js expose one cue per date-range attribute. */
export function currentHlsLevel(media: HTMLMediaElement, history: CueHistory = new WeakMap()) {
  const time = media.currentTime;
  for (const track of Array.from(media.textTracks ?? [])) {
    if (track.kind !== "metadata") continue;
    if (track.mode === "disabled") track.mode = "hidden";
    // activeCues can trail the media clock across a segment boundary.
    const cues = bufferedCues(track, time, history);
    const cue = cueAt(track.activeCues, time) ?? cueAt(cues, time);
    if (cue) return readAudioLevel(cue.value?.data, time - cue.startTime, cue.endTime - cue.startTime);
  }
}

/** A seek, missing reading or relay restart breaks a run of measured audio. */
export function createHlsMeter() {
  let previousEpoch: number | undefined;
  let history: CueHistory = new WeakMap();
  return (media: HTMLMediaElement, deltaSeconds: number, progressing: boolean) => {
    const jumped = media.seeking || deltaSeconds < 0 || deltaSeconds * 1000 > AUDIO_OBSERVATION_FRESHNESS_MS;
    if (jumped) history = new WeakMap();
    const level = progressing && !jumped ? currentHlsLevel(media, history) : undefined;
    const restarted = previousEpoch !== undefined && previousEpoch !== level?.epoch;
    previousEpoch = level?.epoch;
    return restarted ? undefined : level?.dbfs;
  };
}
