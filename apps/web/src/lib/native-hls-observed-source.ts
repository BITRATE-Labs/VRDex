import type { PlaybackMode } from "@vrdex/media-relay";
import { createNativeHlsAdapter, type ReadyPlayback } from "./native-hls-adapter";
import type { AudioObservationSample } from "./event-audio-observation";
import { createHlsMeter } from "./native-hls-level";

/** Keep native output independent of Web Audio. Levels follow the playing media clock. */
export async function createNativeObservedSource({ grant, mode, isCurrent, mount, onNativePause, onNativePlay }: {
  grant: ReadyPlayback;
  mode: PlaybackMode;
  isCurrent: () => boolean;
  mount: HTMLElement;
  onNativePause?: () => void; onNativePlay?: () => void;
}) {
  if (!isCurrent()) throw Error("Obsolete source request");
  let volume = 1, muted = false, standby = false;
  let currentGrant = grant;
  let selectedMode = mode;
  let failed = false, released = false, previousTime = 0, progressCount = 0;
  const readLevel = createHlsMeter();
  const make = () => createNativeHlsAdapter({ grant: currentGrant, mode: selectedMode, lineup: true, mount, onNativePause, onNativePlay, notify: patch => {
    if (patch.status === "unavailable") failed = true;
  } });
  let adapter = make();
  function applyOutput() {
    // Keep standby decoding across tab changes. Visible listener mute must
    // remain a real mute so native controls can restore the selected volume.
    if (muted && (standby || document.visibilityState === "hidden") && adapter.setVolume(0)) {
      adapter.setMuted(false);
      return;
    }
    adapter.setMuted(muted);
    adapter.setVolume(volume);
  }
  return {
    get media() { return adapter.media; },
    grantId: grant.grant.id,
    get metadata() { return currentGrant.metadata; },
    updateGrant(next: ReadyPlayback) { currentGrant = next; adapter.setMetadata(next.metadata); },
    async recoverMedia(next: ReadyPlayback) {
      if (released) return false;
      adapter.dispose(); currentGrant = next; failed = false; progressCount = 0; previousTime = 0;
      adapter = make(); applyOutput();
      return adapter.play();
    },
    async play() {
      if (released) return false;
      return adapter.play();
    },
    pause() { progressCount = 0; adapter.pause(); },
    release() { if (!released) { released = true; adapter.dispose(); } },
    setMuted(value: boolean, role?: "standby") {
      muted = value;
      standby = role === "standby";
      applyOutput();
    },
    setVolume(value: number) { volume = value; applyOutput(); },
    async setMode(next: PlaybackMode) { selectedMode = next; previousTime = 0; progressCount = 0; return adapter.setMode(next); },
    ready() { return !released && progressCount >= 3 && !adapter.media.paused && adapter.media.readyState >= 2; },
    sample(observedAt: number, paused: boolean): AudioObservationSample {
      const media = adapter.media;
      const delta = media.currentTime - previousTime;
      const progressing = !released && !media.paused && media.readyState >= 2 && delta > 0;
      progressCount = progressing ? progressCount + 1 : 0;
      previousTime = media.currentTime;
      const sample = { observedAt, progressing, analysisActive: !released, paused,
        disconnected: !progressing && (failed || !!media.error || media.ended) };
      const dbfs = readLevel(media, delta, progressing && !paused);
      if (dbfs === undefined) return { ...sample, audioLevel: { kind: "unavailable" } };
      return { ...sample, dbfs, audioLevel: { kind: "measured", dbfs } };
    },
  };
}
export type ObservedNativeSource = Awaited<ReturnType<typeof createNativeObservedSource>>;
