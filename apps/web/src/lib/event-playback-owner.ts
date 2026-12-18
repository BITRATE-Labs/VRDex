import type { DjMetadata } from "@vrdex/media-relay";
import { foregroundPlayback } from "./foreground-playback";
import type { LineupEvent, LineupSnapshot } from "./event-lineup-runtime";
import { canStartEventPlayback } from "./event-playback-request";
import { timedEventRuntimeEndAt } from "../../../../convex/_eventRuntime";

import {
  readPlaybackMode,
  writePlaybackMode,
  playbackModeStorage,
  type PlaybackMode,
} from "./playback-mode";

type EventIdentity = {
  eventId: string;
  eventSlug: string;
  href: string;
  title: string;
  startAt: number;
  doorsOpenAt?: number;
  endAt?: number;
};
type ProfileIdentity = {
  profileId: string;
  profileSlug: string;
  eventId?: never;
  eventSlug?: never;
  startAt?: never;
  href: string;
  title: string;
};
type VrcdnRequest = {
  kind: "vrcdn";
  sourceId: string;
  src: string;
  transport: "mpegts" | "video";
};
export type PlaybackRequest =
  | (ProfileIdentity & VrcdnRequest)
  | (EventIdentity &
      (
        | { kind: "direct_media"; sourceId: string; src: string; transport: "mpegts" | "video" | "hls" }
        | {
            kind: "vrcdn";
            sourceId: string;
            src: string;
            transport: "mpegts" | "video";
          }
        | {
            kind: "twitch";
            sourceId: string;
            channel?: string;
            video?: string;
            collection?: string;
          }
        | { kind: "performer_sequence"; event: LineupEvent; localOnly?: true }
      ));
export type PlaybackStatus =
  | "idle"
  | "loading"
  | "playing"
  | "paused"
  | "blocked"
  | "unavailable";
export type PlaybackSnapshot = {
  request?: PlaybackRequest;
  status: PlaybackStatus;
  unavailableReason?: "unsupported" | "ended" | "failed";
  mode: PlaybackMode;
  volume: number;
  muted: boolean;
  lineup?: LineupSnapshot;
  metadata?: DjMetadata;
};
export type PlaybackAdapter = {
  readonly supportsAudioOnly?: boolean;
  readonly supportsPictureInPicture?: boolean;
  play(): Promise<boolean>;
  pause(): void;
  setVolume(value: number): void;
  setMuted(value: boolean): void;
  enableControls?(beforeUnmute: () => boolean): void;
  update(request: PlaybackRequest): void;
  dispose(): void;
  readonly media?: HTMLMediaElement;
  refresh?(): Promise<void>;
  retry?(): Promise<boolean>;
  setMode?(mode: PlaybackMode): Promise<boolean>;
  setMetadata?(metadata: DjMetadata): void;
  manual?(key: string): void;
  live?(): void;
  retryNextPlayback?(): void;
};
export type AdapterNotify = (
  state: Partial<
    Pick<PlaybackSnapshot, "status" | "lineup" | "unavailableReason" | "metadata">
  >,
) => void;
export function playbackContextKey(request: PlaybackRequest): string {
  return "profileId" in request
    ? `profile:${request.profileId}`
    : `event:${request.eventId}`;
}
export function playbackSourceKey(request: PlaybackRequest): string {
  return JSON.stringify(
    request.kind === "performer_sequence"
      ? [playbackContextKey(request), request.kind, request.localOnly ?? false]
      : request.kind === "vrcdn" || request.kind === "direct_media"
        ? [
            playbackContextKey(request),
            request.kind,
            request.sourceId,
            request.src,
            request.transport,
          ]
        : [
            playbackContextKey(request),
            request.kind,
            request.sourceId,
            request.channel,
            request.video,
            request.collection,
          ],
  );
}

/** Owns one foreground transport. Route components supply intent, never media nodes. */
export class EventPlaybackOwner {
  get supportsAudioOnly() { return this.adapter?.supportsAudioOnly === true; }
  get supportsPictureInPicture() { return this.adapter?.supportsPictureInPicture !== false; }
  private state: PlaybackSnapshot = {
    status: "idle",
    mode: readPlaybackMode(playbackModeStorage()),
    volume: 1,
    muted: false,
  };
  private listeners = new Set<() => void>();
  private adapter?: PlaybackAdapter;
  private attempt = 0;
  private modeAttempt?: number;
  private started = false;
  private unavailable = false;
  generation = 0;
  interactionRevision = 0;
  /** Fence pending source lookups before a later viewer control can supersede them. */
  beginInteraction() { return ++this.interactionRevision; }
  constructor(
    private create: (
      request: PlaybackRequest,
      notify: AdapterNotify,
      mode: PlaybackMode,
    ) => PlaybackAdapter,
  ) {}
  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private emit(patch: Partial<PlaybackSnapshot>) {
    if (patch.status === "unavailable" && patch.unavailableReason !== undefined) {
      this.attempt++;
      this.adapter?.pause();
    }
    if (patch.status === "blocked" || (patch.status === "unavailable" && patch.unavailableReason !== undefined)) foregroundPlayback.release(this);
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((listener) => listener());
  }
  private release() {
    this.generation++;
    this.attempt++;
    this.started = false;
    this.unavailable = false;
    this.adapter?.dispose();
    this.adapter = undefined;
  }
  private canPlay(request: PlaybackRequest, same: boolean) {
    if (
      (!same || !this.started) &&
      !("profileId" in request) &&
      !canStartEventPlayback(request, Date.now())
    ) {
      if (same && this.state.request) {
        this.unavailable = true;
        this.emit({
          status: "unavailable",
          unavailableReason: Date.now() > timedEventRuntimeEndAt(request) ? "ended" : undefined,
        });
      }
      return false;
    }
    return true;
  }

  private needsAdapter(same: boolean) {
    return !same || !this.adapter || (this.unavailable && !this.adapter.retry);
  }

  private configureAdapter(request: PlaybackRequest, continuing: boolean): boolean {
    this.release();
    this.started = continuing;
    const generation = this.generation;
    this.emit({
      request,
      status: "loading",
      lineup: undefined,
      metadata: undefined,
      unavailableReason: undefined,
    });
    let configuring = true;
    try {
      this.adapter = this.create(
        request,
        (patch) => {
          if (generation !== this.generation) return;
          if (patch.status === "paused" && this.modeAttempt === this.attempt) {
            const details = { ...patch };
            delete details.status;
            this.emit(details);
            return;
          }
          if (patch.status === "paused" && !configuring) foregroundPlayback.release(this);
          if (patch.status === "unavailable") this.unavailable = true;
          if (patch.status === "playing") {
            this.unavailable = false;
            // Browser/native controls can resume without calling owner.play().
            foregroundPlayback.acquire(this, () => this.pause());
            this.started = true;
          }
          this.emit(
            patch.status === "playing" ? { ...patch, unavailableReason: undefined } : patch,
          );
        },
        this.state.mode,
      );
      this.adapter.setVolume(this.state.volume);
      this.adapter.setMuted(this.state.muted);
      configuring = false;
    } catch {
      configuring = false;
      foregroundPlayback.release(this);
      this.unavailable = true;
      this.emit({ status: "unavailable" });
      return false;
    }
    return true;
  }

  private finishPlay(attempt: number, accepted: boolean) {
    if (attempt === this.attempt && this.state.status === "loading") {
      if (accepted) {
        this.started = true;
        this.unavailable = false;
      }
      this.emit({ status: accepted ? "playing" : "blocked" });
    }
  }

  private finishModeSwitch(adapter: PlaybackAdapter, accepted: boolean) {
    const paused = this.state.lineup?.paused ?? adapter.media?.paused;
    if (accepted && paused !== true) foregroundPlayback.acquire(this, () => this.pause());
    else foregroundPlayback.release(this);
    this.emit({ status: accepted ? (paused ? "paused" : "playing") : "blocked" });
  }

  async play(request: PlaybackRequest) {
    this.beginInteraction();
    const same = Boolean(this.state.request &&
      playbackSourceKey(this.state.request) === playbackSourceKey(request));
    if (!this.canPlay(request, same)) return;
    foregroundPlayback.acquire(this, () => this.pause());
    if (
      same &&
      this.adapter &&
      ["playing", "loading"].includes(this.state.status)
    )
      return;
    if (this.needsAdapter(same)) {
      if (!this.configureAdapter(request, same && this.started)) return;
    }
    const attempt = ++this.attempt;
    this.emit({ status: "loading", unavailableReason: undefined });
    try {
      const accepted = await (this.unavailable && this.adapter!.retry
        ? this.adapter!.retry()
        : this.adapter!.play());
      this.finishPlay(attempt, accepted);
    } catch {
      if (attempt === this.attempt && this.state.status === "loading") {
        foregroundPlayback.release(this);
        this.unavailable = true;
        this.emit({ status: "unavailable" });
      }
    }
  }
  pause() {
    this.beginInteraction();
    foregroundPlayback.release(this);
    this.attempt++;
    this.adapter?.pause();
    if (this.state.request) this.emit({ status: "paused" });
  }
  async setMode(mode: PlaybackMode) {
    this.beginInteraction();
    writePlaybackMode(playbackModeStorage(), mode);
    if (mode === this.state.mode) return;
    this.emit({ mode });
    const attempt = ++this.attempt;
    if (!this.adapter?.setMode) {
      if (this.adapter) {
        this.suspend();
        this.emit({ status: mode === "audio" ? "blocked" : "paused" });
      }
      return;
    }
    const playing =
      this.state.status === "playing" || this.state.status === "loading";
    this.modeAttempt = attempt;
    let modeTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      const deadline = new Promise<never>((_, reject) => { modeTimer = setTimeout(() => reject(Error("Playback mode switch timed out")), 10_000); });
      const accepted = await Promise.race([this.adapter.setMode(mode), deadline]);
      if (attempt === this.attempt && playing) {
        this.finishModeSwitch(this.adapter, accepted);
      }
    } catch {
      if (attempt === this.attempt) { this.pause(); this.emit({ status: "blocked" }); }
    } finally {
      if (modeTimer !== undefined) clearTimeout(modeTimer);
      if (this.modeAttempt === attempt) this.modeAttempt = undefined;
    }
  }
  setVolume(value: number) {
    if (!Number.isFinite(value)) return;
    this.beginInteraction();
    const volume = Math.max(0, Math.min(1, value));
    this.adapter?.setVolume(volume);
    this.emit({ volume });
  }
  setMuted(muted: boolean) {
    this.beginInteraction();
    this.adapter?.setMuted(muted);
    this.emit({ muted });
  }
  /** Release an embed that can no longer be presented, retaining its explicit retry/link. */
  suspend() {
    this.beginInteraction();
    foregroundPlayback.release(this);
    const started = this.started;
    this.release();
    this.started = started;
    this.emit({ status: "paused", lineup: undefined });
  }
  close() {
    this.beginInteraction();
    foregroundPlayback.release(this);
    this.release();
    this.emit({ request: undefined, status: "idle", lineup: undefined, metadata: undefined });
  }
  update(request: PlaybackRequest) {
    if (
      !this.state.request ||
      playbackContextKey(request) !== playbackContextKey(this.state.request)
    )
      return;
    if (playbackSourceKey(request) !== playbackSourceKey(this.state.request)) {
      foregroundPlayback.release(this);
      this.release();
      this.emit({ request, status: "paused", lineup: undefined, metadata: undefined });
      return;
    }
    this.adapter?.update(request);
    this.emit({ request });
  }
  /** Active-event revalidation tokens must be captured before asynchronous work. */
  revalidate(request: PlaybackRequest | null, generation: number) {
    if (generation !== this.generation) return;
    if (
      !request ||
      !this.state.request ||
      playbackContextKey(request) !== playbackContextKey(this.state.request)
    ) {
      foregroundPlayback.release(this);
      this.release();
      this.emit({
        status: "unavailable",
        request: undefined,
        lineup: undefined,
        metadata: undefined,
      });
    } else this.update(request);
  }
  get media() { return this.adapter?.media; }
  async refresh() {
    await this.adapter?.refresh?.();
  }
  manual(key: string) {
    this.beginInteraction();
    this.adapter?.manual?.(key);
  }
  live() {
    this.beginInteraction();
    this.adapter?.live?.();
  }
  retryNextPlayback() {
    this.beginInteraction();
    this.adapter?.retryNextPlayback?.();
  }
}
