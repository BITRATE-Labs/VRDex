import { inferLineupEnds } from "@vrdex/api-contracts";
import type { PlaybackMode, DjMetadata } from "@vrdex/media-relay";
import type { AudioObservationSample } from "./event-audio-observation";
import { createObservedVrcdnSource, type ObservedVrcdnSource } from "./vrcdn-observed-source";
import { AUDIO_OBSERVATION_INTERVAL_MS, clearPlaybackEvidence, observeAudio } from "./event-audio-observation";
import {
  FAILURE_CONFIRMATION_MS, LINEUP_SILENCE, joinSlot, shouldHandoff, shouldPrepareLineup,
} from "./event-playback";
import { followSlot, followingSlot, reconcileSlot, sameLineupSource, type LineupSlot } from "./event-lineup-session";

export type LineupEvent = { title: string; startAt: number; doorsOpenAt?: number; endAt?: number; slots: LineupSlot[] };
export type LineupSnapshot = { started: boolean; following: boolean; paused: boolean; muted: boolean; volume: number; current?: string; connected: boolean; unavailable: boolean; initializing?: boolean; selectionRequired?: boolean; nextPlaybackBlocked?: boolean; playbackBlocked?: boolean };
export type LineupObservedSource = {
  readonly media: HTMLMediaElement;
  readonly grantId?: string;
  readonly metadata?: DjMetadata;
  play(): Promise<boolean>; pause(): void; release(): void;
  retire?(): void;
  setMuted(value: boolean, role?: "standby"): void; setVolume(value: number): void;
  ready(): boolean; sample(at: number, paused: boolean): AudioObservationSample;
  setMode?(mode: PlaybackMode): Promise<boolean>;
  recover?(explicit: boolean): Promise<boolean>;
  rebind?(slot: LineupSlot): Promise<boolean>;
  installIdentity?(slot: LineupSlot): void;
  refresh?(): Promise<void>;
};
export type NativeLineupOptions = {
  create(slot: LineupSlot, prepared: boolean, isCurrent: () => boolean, continuationGrantId?: string): Promise<LineupObservedSource>;
  onCurrent(source: LineupObservedSource, slot: LineupSlot): void;
  onCurrentReleased?(): void;
};
type Connection = {
  slot: LineupSlot;
  source: LineupObservedSource;
  evidence: ReturnType<typeof clearPlaybackEvidence>;
  startupDeadline: number;
  retryDeadline: number;
  progressed: boolean;
  disconnected?: boolean;
  hiddenStallSince?: number;
};
// Cold MSE/audio initialization can exceed the established-source failure window.
// Bound initialization separately; readiness and handoff still require decoded progress.
const STARTUP_ALLOWANCE_MS = 5000;
const STARTUP_RETRY_ALLOWANCE_MS = 15_000;
// Both decoders can stall together, leaving only a throttled timer. Two
// consecutive checks of an unchanged media clock can drive transport retries.
// This never supplies audio or failure evidence to the handoff policy.
const BACKGROUND_RETRY_MAX_GAP_MS = 2_000;
function hiddenStallSince(connection: Connection, sample: AudioObservationSample) {
  if (document.visibilityState !== "hidden" || sample.progressing || !sample.analysisActive || sample.paused) return;
  const gap = sample.observedAt - connection.evidence.observedAt;
  if (!connection.evidence.analysisActive || gap < 0 || gap > BACKGROUND_RETRY_MAX_GAP_MS) return sample.observedAt;
  return connection.hiddenStallSince ?? sample.observedAt;
}
function failedConnection(connection: Connection, at: number) {
  const since = connection.evidence.failureSince ?? connection.hiddenStallSince;
  return since !== undefined && at - since >= FAILURE_CONFIRMATION_MS &&
    (connection.progressed || at >= connection.startupDeadline);
}
const retryConnection = (connection: Connection, at: number) =>
  failedConnection(connection, at) && (connection.progressed || at >= connection.retryDeadline);
function suspendedPreparation({ source: { media }, disconnected }: Connection) {
  // Some platforms suspend muted background media. Reopening the same grant
  // cannot wake it. The adapter can also signal a fatal playlist error
  // without the browser setting media.error.
  return document.visibilityState === "hidden" && (media.muted || media.paused) &&
    !disconnected && !media.error && !media.ended;
}
const backoff = [1000, 2000, 4000, 10000];

/** One mounted event session owns every media node, request generation and retry deadline. */
export class EventLineupSession {
  state: LineupSnapshot = { started: false, following: true, paused: true, muted: false, volume: 1, connected: false, unavailable: false };
  private hasSelectedSource = false;
  private rebinding = false;
  private identityRequest = 0;
  private pendingIdentity?: { active: Connection; target: LineupSlot; request: number };
  private queuedRebind?: { target: LineupSlot; request: number };
  private promoting?: Connection;
  private mode: PlaybackMode = "video";
  private context?: AudioContext;
  private viewer?: GainNode;
  private current?: Connection;
  private continuation?: LineupObservedSource;
  private next?: Connection;
  private currentGeneration = 0;
  private nextGeneration = 0;
  private currentPending = false;
  private nextPending?: LineupSlot;
  private nextPlayPending = false;
  private nextPlayAttempt = 0;
  private currentRetryAt = 0;
  private nextRetryAt = 0;
  private currentAttempt = 0;
  private nextAttempt = 0;
  private selected?: LineupSlot;
  private disposed = false;
  private playRequest = 0;
  private currentPlayAttempt = 0;
  private audioResume?: Promise<void>;
  private visibilityGeneration = 0;
  private lastSnapshot?: LineupSnapshot;
  private lastSampleAt = -Infinity;
  private timer: ReturnType<typeof setInterval>;
  constructor(private event: LineupEvent, private mount: HTMLElement, private notify: (state: LineupSnapshot) => void,
    private createSource = createObservedVrcdnSource, private native?: NativeLineupOptions) {
    this.event = { ...event, slots: inferLineupEnds(event.slots, event.endAt) };
    this.timer = setInterval(() => this.tick(), AUDIO_OBSERVATION_INTERVAL_MS);
    // Hidden tabs can throttle timers to 1 Hz. Capture non-bubbling progress
    // from either media element, including when the current DJ has stalled.
    this.mount.addEventListener?.("timeupdate", this.mediaProgress, true);
    document.addEventListener("visibilitychange", this.visibilityChanged);
  }
  private mediaProgress = () => {
    if (document.visibilityState === "hidden") this.tick();
  };
  private canRun() {
    if (document.visibilityState === "visible") return true;
    return this.state.following && !this.state.paused && !this.audioResume &&
      (!!this.native || this.context?.state === "running");
  }
  private suspendObservations() {
    this.resetEvidence();
    if (this.next || this.nextPending) { this.releaseNext(); this.emit(); }
  }
  private emit() {
    if (this.disposed) return;
    // Later automatic retries keep failure feedback instead of restarting the initial loading UI.
    this.state.initializing = Boolean(!this.native && !this.state.paused && this.currentAttempt <= 1 && (this.currentPending || (this.current && !this.current.progressed && performance.now() < this.current.retryDeadline)));
    this.state.selectionRequired = this.state.started && !this.hasSelectedSource && !this.state.current;
    const previous = this.lastSnapshot;
    if (previous && (Object.keys(this.state) as Array<keyof LineupSnapshot>).every(key => this.state[key] === previous[key])) return;
    this.lastSnapshot = { ...this.state };
    this.notify(this.lastSnapshot);
  }
  private resetEvidence = () => {
    for (const connection of [this.current, this.next]) if (connection) connection.evidence = clearPlaybackEvidence(performance.now());
  };
  private visibilityChanged = () => {
    const visibility = ++this.visibilityGeneration;
    // Keep both connections but measure again at the new sampling cadence.
    this.resetEvidence();
    if (this.native) this.setGain();
    const context = this.context;
    if (this.disposed || this.state.paused || document.visibilityState !== "visible" || !context || context.state === "closed" || (context.state === "running" && !this.current?.source.media.paused) || this.audioResume) return;
    const request = this.playRequest;
    const valid = () => !this.disposed && request === this.playRequest && !this.state.paused && document.visibilityState === "visible" && visibility === this.visibilityGeneration;
    let resumeTimer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => { resumeTimer = setTimeout(() => reject(Error("Audio resume timed out")), 10_000); });
    const restore = context.resume().then(async () => {
      if (!valid()) return;
      if (context.state !== "running") throw Error("Audio resume requires interaction");
      const active = this.current;
      if (active?.source.media.paused) {
        const attempt = ++this.currentPlayAttempt;
        const accepted = await active.source.play().catch(() => false);
        if (!valid() || active !== this.current || attempt !== this.currentPlayAttempt) return;
        if (!accepted) throw Error("Media resume requires interaction");
      }
      this.setGain();
    });
    this.audioResume = Promise.race([restore, deadline]).catch(() => {
      if (!valid()) return;
      this.pause(); this.state.playbackBlocked = true; this.emit();
    }).finally(() => {
      if (resumeTimer !== undefined) clearTimeout(resumeTimer);
      this.audioResume = undefined;
      this.resetEvidence();
      if (!this.disposed && !this.state.paused && visibility !== this.visibilityGeneration && document.visibilityState === "visible") this.visibilityChanged();
    });
  };
  private releaseNext() {
    const released = !!this.next;
    this.state.nextPlaybackBlocked = false; this.nextPlayPending = false;
    this.promoting = undefined;
    if (this.native) { this.next?.source.setMuted(true, "standby"); this.current?.source.setMuted(this.state.muted); }
    this.nextGeneration++; this.nextPending = undefined; this.next?.source.release(); this.next = undefined;
    this.nextAttempt = 0;
    this.nextRetryAt = released ? performance.now() + backoff[0] : 0;
  }
  private releaseContinuation() {
    this.continuation?.release(); this.continuation = undefined;
  }
  private releaseCurrent(retainProof = false) {
    this.identityRequest++; this.pendingIdentity = undefined;
    const source = this.current?.source;
    this.currentGeneration++; this.currentPending = false;
    if (!retainProof) source?.release();
    this.current = undefined;
    if (source) this.native?.onCurrentReleased?.();
    this.currentAttempt = 0; this.currentRetryAt = 0;
  }
  private scheduleSlot() {
    if (this.event.endAt !== undefined && Date.now() >= this.event.endAt) return undefined;
    return joinSlot(this.event.slots, Date.now()) as LineupSlot | undefined;
  }
  update(event: LineupEvent) {
    this.event = { ...event, slots: inferLineupEnds(event.slots, event.endAt) };
    // Every projection invalidates any prepared connection and its asynchronous callbacks.
    this.releaseNext();
    if (this.selected) {
      const match = reconcileSlot(this.selected, this.event.slots);
      if (!match) {
        this.playRequest++;
        this.releaseCurrent(); this.releaseContinuation(); this.selected = undefined;
        this.state.current = undefined; this.state.connected = false; this.state.unavailable = true;
        // A revoked source needs explicit viewer action, never an automatic substitute.
        this.state.paused = true;
      } else {
        if (this.native && this.current && (this.rebinding || this.pendingIdentity || match.key !== this.current.slot.key)) { this.identityRequest++; this.pendingIdentity = undefined; void this.rebindCurrent(match); this.resetEvidence(); this.emit(); return; }
        this.selected = match;
        if (this.current) this.current.slot = match;
        this.state.current = match.key;
      }
    }
    this.resetEvidence(); this.emit();
  }

  private replaceSelectedSource(slot: LineupSlot | undefined) {
    const previous = this.current?.source;
    const retainProof = !!(this.native && slot?.stream && previous?.grantId);
    if (retainProof && previous) {
      this.releaseContinuation();
      previous.setMuted(true, "standby"); previous.pause(); previous.media.hidden = true;
      previous.retire?.(); this.continuation = previous;
    } else if (!slot?.stream) this.releaseContinuation();
    this.releaseCurrent(retainProof); this.selected = slot;
    this.state.current = slot?.key; this.state.connected = false; this.state.unavailable = !slot?.stream;
  }

  private select(slot: LineupSlot | undefined) {
    this.hasSelectedSource ||= Boolean(slot?.stream);
    const pendingIdentity = this.pendingIdentity;
    this.identityRequest++; this.pendingIdentity = undefined;
    this.releaseNext();
    if (slot?.stream && this.current && sameLineupSource(this.current.slot, slot)) {
      if (this.native && (this.rebinding || pendingIdentity || slot.key !== this.current.slot.key)) { void this.rebindCurrent(slot); return; }
      this.current.slot = slot; this.selected = slot; this.state.current = slot.key; this.resetEvidence();
      return;
    }
    this.replaceSelectedSource(slot);
  }

  private selectOnPlay() {
    if (this.state.following) {
      const scheduled = this.scheduleSlot();
      // Reconciled selection survives transport recovery and overtime pause/resume.
      const overtime = this.event.endAt !== undefined && Date.now() >= this.event.endAt && this.selected !== undefined && this.selected.key === this.event.slots.at(-1)?.key;
      if (!overtime && (!this.native || !this.selected)) this.select(scheduled);
    }
  }

  private playCurrent(request: number) {
    const active = this.current;
    const attempt = ++this.currentPlayAttempt;
    if (active) void (this.native && this.state.unavailable && active.source.recover ? active.source.recover(true) : active.source.play()).catch(() => false).then(accepted => {
      if (this.disposed || request !== this.playRequest || active !== this.current || attempt !== this.currentPlayAttempt) return;
      if (!accepted) { this.state.paused = true; this.state.playbackBlocked = true; this.releaseNext(); this.emit(); }
    });
  }

  async play() {
    if (this.disposed) return;
    const request = ++this.playRequest;
    if (!this.state.started && this.event.endAt !== undefined && Date.now() >= this.event.endAt) return;
    if (!this.native && !this.context) {
      this.context = new AudioContext(); this.viewer = this.context.createGain(); this.viewer.connect(this.context.destination); this.setGain();
      this.context.addEventListener("statechange", this.resetEvidence);
    }
    try { await this.context?.resume(); } catch {
      if (!this.disposed && request === this.playRequest) { this.state.paused = true; this.emit(); }
      return;
    }
    if (this.disposed || request !== this.playRequest) return;
    this.state.started = true; this.state.paused = false; this.state.playbackBlocked = false;
    this.selectOnPlay();
    this.resetEvidence();
    this.playCurrent(request);
    this.tick(); this.emit();
  }

  retryNextPlayback() {
    if (this.native && this.next && this.state.nextPlaybackBlocked) { void this.promoteNative(this.next, true); return; }
    const connection = this.next;
    if (this.disposed || this.state.paused || !this.state.nextPlaybackBlocked || !connection) return;
    // Recheck expiry and projection ownership before accepting the viewer gesture.
    const candidate = this.followTarget(Date.now());
    if (!this.state.following || candidate?.key !== connection.slot.key) { this.releaseNext(); this.emit(); return; }
    const generation = this.nextGeneration;
    const request = this.playRequest;
    // A fresh gesture supersedes an unresolved play on the same retained source.
    const attempt = ++this.nextPlayAttempt;
    this.nextPlayPending = true;
    void connection.source.play().catch(() => false).then(accepted => {
      if (this.disposed || attempt !== this.nextPlayAttempt || generation !== this.nextGeneration || request !== this.playRequest || connection !== this.next) return;
      this.nextPlayPending = false;
      this.state.nextPlaybackBlocked = !accepted;
      connection.evidence = clearPlaybackEvidence(performance.now());
      this.nextRetryAt = performance.now() + backoff[0];
      this.emit();
    });
  }
  pause() {
    this.playRequest++;
    if (this.currentPending && !this.current) { this.currentGeneration++; this.currentPending = false; }
    this.state.paused = true; this.current?.source.pause(); this.releaseContinuation(); this.releaseNext(); this.resetEvidence(); this.emit();
  }
  manual(key: string) {
    this.playRequest++;
    this.state.following = false;
    this.select(this.event.slots.find(slot => slot.key === key));
    if (this.state.started && !this.state.paused) this.tick();
    this.emit();
  }
  live() { this.state.following = true; this.select(this.scheduleSlot()); if (this.state.started) void this.play(); this.emit(); }
  setVolume(value: number) { this.state.volume = value; this.setGain(); }
  setMuted(value: boolean) { this.state.muted = value; this.setGain(); }
  volume(value: number) { this.state.volume = value; this.state.muted = value === 0; this.setGain(); }
  mute() { if (this.state.muted && this.state.volume === 0) this.state.volume = 1; this.state.muted = !this.state.muted; this.setGain(); }
  private setGain() {
    if (this.viewer) this.viewer.gain.value = this.state.muted ? 0 : this.state.volume;
    if (this.native) {
      const [standby, active] = this.promoting ? [this.current, this.next] : [this.next, this.current];
      standby?.source.setMuted(true, "standby");
      standby?.source.setVolume(this.state.volume);
      active?.source.setVolume(this.state.volume);
      active?.source.setMuted(this.state.muted);
    }
    this.emit();
  }
  nativePlayback(paused: boolean, media: HTMLMediaElement) {
    if (this.disposed || this.current?.source.media !== media) return;
    if (paused) this.pause();
    else { this.state.paused = false; this.state.playbackBlocked = false; this.resetEvidence(); this.emit(); }
  }
  get media() { return this.current?.source.media; }
  async refresh() { this.installPendingIdentity(); await this.current?.source.refresh?.(); }
  async setMode(mode: PlaybackMode) {
    this.mode = mode; this.playRequest++; this.releaseNext(); this.resetEvidence();
    if (this.current) this.current.source.media.hidden = mode === "audio";
    return await this.current?.source.setMode?.(mode) ?? true;
  }
  private canHandoff(active: Connection | undefined, next: Connection, scheduleNow = Date.now(), observationNow = performance.now()) {
    const current = active?.slot ?? this.selected;
    if (!current?.stream) return false;
    if (!active && (this.native || !this.state.unavailable)) return false;
    return shouldHandoff({
      scheduleNow, observationNow, current, next: next.slot,
      following: this.state.following, paused: this.state.paused, nextReady: next.source.ready(),
      evidence: active?.evidence, incoming: next.evidence,
      silence: LINEUP_SILENCE,
    });
  }
  private installPendingIdentity() {
    const pending = this.pendingIdentity;
    if (!pending || this.disposed || !this.canRun()) return;
    this.pendingIdentity = undefined;
    if (pending.active !== this.current || pending.request !== this.identityRequest) return;
    const { active, target } = pending;
    active.slot = target; this.selected = target; this.state.current = target.key;
    active.source.installIdentity?.(target);
    this.native?.onCurrent(active.source, target); this.emit();
  }

  private finishRebind() {
    this.rebinding = false;
    const queued = this.queuedRebind; this.queuedRebind = undefined;
    if (queued && !this.disposed && queued.request === this.identityRequest) void this.rebindCurrent(queued.target);
  }

  private async rebindCurrent(target: LineupSlot) {
    const active = this.current, request = this.identityRequest;
    if (!active || !this.native) return;
    if (this.rebinding) { this.queuedRebind = { target, request }; return; }
    this.rebinding = true;
    try {
      const accepted = await active.source.rebind?.(target);
      if (this.disposed || active !== this.current || request !== this.identityRequest) return;
      if (accepted) { this.pendingIdentity = { active, target, request }; this.installPendingIdentity(); }
      else { this.state.unavailable = true; this.pause(); }
      this.emit();
    } catch { if (!this.disposed && active === this.current && request === this.identityRequest) { this.state.unavailable = true; this.pause(); } }
    finally {
      this.finishRebind();
    }
  }

  private canPromote(connection: Connection, gesture: boolean) {
    if (this.disposed || this.state.paused || !this.state.following || this.next !== connection || (this.nextPlayPending && !gesture)) return false;
    const candidate = this.followTarget(Date.now());
    return candidate?.key === connection.slot.key;
  }

  private isNextRequest(connection: Connection, generation: number, request: number) {
    return !this.disposed && generation === this.nextGeneration && request === this.playRequest && connection === this.next;
  }

  private revertPromotion(connection: Connection, active: Connection | undefined, blocked: boolean) {
    connection.source.setMuted(true, "standby");
    active?.source.setMuted(this.state.muted);
    this.state.nextPlaybackBlocked = blocked;
    this.emit();
  }

  private finishPromotion(connection: Connection, active: Connection | undefined, accepted: boolean) {
    this.nextPlayPending = false; this.promoting = undefined;
    if (!accepted) return this.revertPromotion(connection, active, true);
    const stillCandidate = this.followTarget(Date.now());
    if (!active || stillCandidate?.key !== connection.slot.key || !this.canHandoff(active, connection)) {
      return this.revertPromotion(connection, active, false);
    }
    this.releaseCurrent(); this.current = connection; this.next = undefined; this.nextGeneration++;
    this.nextAttempt = 0; this.nextRetryAt = 0; this.state.nextPlaybackBlocked = false;
    this.selected = connection.slot; this.state.current = connection.slot.key;
    connection.source.setMuted(this.state.muted);
    connection.source.media.hidden = this.mode === "audio";
    this.native?.onCurrent(connection.source, connection.slot);
    this.resetEvidence(); this.emit();
  }

  private async promoteNative(connection: Connection, gesture = false) {
    if (!this.canPromote(connection, gesture)) return;
    const generation = this.nextGeneration, request = this.playRequest, attempt = ++this.nextPlayAttempt;
    const active = this.current;
    this.nextPlayPending = true;
    if (gesture && (!active || !this.canHandoff(active, connection))) {
      connection.source.setMuted(true, "standby");
      const accepted = await connection.source.play().catch(() => false);
      if (attempt === this.nextPlayAttempt && this.isNextRequest(connection, generation, request)) {
        this.nextPlayPending = false; this.state.nextPlaybackBlocked = !accepted;
        connection.evidence = clearPlaybackEvidence(performance.now()); this.emit();
      }
      return;
    }
    this.promoting = connection;
    // Stop the old audible owner before unmuting. A rejection keeps next muted and explicit retry available.
    active?.source.setMuted(true, "standby");
    connection.source.setMuted(this.state.muted);
    const accepted = await connection.source.play().catch(() => false);
    if (attempt !== this.nextPlayAttempt) return;
    if (!this.isNextRequest(connection, generation, request)) {
      if (connection !== this.current) connection.source.setMuted(true, "standby"); if (active === this.current) active?.source.setMuted(this.state.muted);
      this.promoting = undefined; return;
    }
    this.finishPromotion(connection, active, accepted);
  }

  private generation(prepared: boolean) {
    return prepared ? this.nextGeneration : this.currentGeneration;
  }

  private acceptedSlot(slot: LineupSlot, prepared: boolean, token: number, request: number) {
    if (this.disposed || token !== this.generation(prepared)) return;
    if (prepared) {
      if (this.state.paused || request !== this.playRequest || !this.canRun()) return;
      if (this.followTarget(Date.now())?.key !== slot.key) return;
      return slot;
    }
    const match = reconcileSlot(slot, this.event.slots);
    if (match && match.key === this.selected?.key) return match;
  }

  private installConnection(source: LineupObservedSource, acceptedSlot: LineupSlot, prepared: boolean, token: number, request: number) {
    const connection = { slot: acceptedSlot, source, evidence: clearPlaybackEvidence(performance.now()), startupDeadline: performance.now() + STARTUP_ALLOWANCE_MS, retryDeadline: performance.now() + STARTUP_RETRY_ALLOWANCE_MS, progressed: false };
    if (prepared) { this.next = connection; source.media.hidden = true; source.setMuted(true, "standby"); }
    else { this.current = connection; source.media.hidden = this.mode === "audio"; source.setMuted(this.native ? this.state.muted : false); this.native?.onCurrent(source, acceptedSlot); }
    source.setVolume(this.state.volume);
    if (!this.native) this.mount.append(source.media);
    const attempt = prepared ? undefined : ++this.currentPlayAttempt;
    void source.play().catch(() => false).then(accepted => {
      if (this.disposed || request !== this.playRequest || token !== this.generation(prepared) || (!prepared && attempt !== this.currentPlayAttempt)) return;
      if (prepared) this.state.nextPlaybackBlocked = !accepted;
      if (!accepted && !prepared) { this.state.playbackBlocked = true; this.state.paused = true; this.state.unavailable = false; this.releaseNext(); }
      this.emit();
    });
  }

  private finishConnection(prepared: boolean, token: number, continuation: LineupObservedSource | undefined) {
    if (!prepared && token === this.currentGeneration && continuation === this.continuation) this.releaseContinuation();
    if (token === this.generation(prepared)) {
      const at = performance.now();
      if (prepared) { this.nextPending = undefined; this.nextRetryAt = at + backoff[Math.min(this.nextAttempt++, 3)]; }
      else { this.currentPending = false; this.currentRetryAt = at + backoff[Math.min(this.currentAttempt++, 3)]; }
    }
  }

  private canConnect() {
    return (this.native || (this.context && this.viewer)) && !this.disposed;
  }

  private beginConnection(slot: LineupSlot, prepared: boolean) {
    if (prepared) this.nextPending = slot; else this.currentPending = true;
    const token = prepared ? ++this.nextGeneration : ++this.currentGeneration;
    const context = this.context;
    const continuation = !prepared ? this.continuation : undefined;
    return { token, context, continuation, request: this.playRequest };
  }

  private async connect(slot: LineupSlot, prepared: boolean) {
    if (!slot.stream || !this.canConnect()) return;
    const { token, context, continuation, request } = this.beginConnection(slot, prepared);
    try {
      const isCurrent = () => !this.disposed && token === this.generation(prepared);
      let source: LineupObservedSource;
      if (this.native) source = await this.native.create(slot, prepared, isCurrent, this.current?.source.grantId ?? continuation?.grantId);
      else {
        if (!context || !this.viewer) throw Error("Playback context unavailable");
        const legacy: ObservedVrcdnSource = await this.createSource(context, this.viewer, slot.stream.questUrl, isCurrent);
        source = { ...legacy, media: legacy.video, setMuted(value) { legacy.gain.gain.value = value ? 0 : 1; }, setVolume() {} };
      }
      if (this.native) await source.setMode?.(this.mode);
      const acceptedSlot = this.acceptedSlot(slot, prepared, token, request);
      if (!acceptedSlot) { source.release(); return; }
      this.installConnection(source, acceptedSlot, prepared, token, request);
    } catch {
      if (token !== this.generation(prepared)) return;
      if (!prepared) this.state.unavailable = true;
    } finally {
      this.finishConnection(prepared, token, continuation);
    }
  }

  private advanceIdentity(scheduleNow: number) {
    if (this.state.following && this.current) {
      // Identity can advance without stopping or duplicating an unchanged stream.
      // Inspect expired rows too, but never traverse a different or missing source.
      let successor = this.selected && followingSlot(this.selected, this.event.slots);
      while (successor?.stream && sameLineupSource(successor, this.current.slot) &&
        scheduleNow >= Math.max(this.selected!.endAt ?? successor.startAt, successor.startAt)) {
        if (this.native) {
          if (!this.rebinding) void this.rebindCurrent(successor);
          break;
        }
        this.select(successor);
        successor = followingSlot(successor, this.event.slots);
      }
    }
  }

  private shouldPrepare(candidate: LineupSlot, scheduleNow: number, at: number) {
    if (!this.selected || !candidate.stream || sameLineupSource(candidate, this.selected)) return false;
    if (this.native && !this.current) return false; // Continuation requires the current grant.
    return shouldPrepareLineup(this.selected, candidate, scheduleNow, at);
  }

  private followTarget(scheduleNow: number) {
    if (!this.selected || !this.state.following) return;
    return followSlot(this.selected, this.event.slots, scheduleNow);
  }

  private handoffCandidate(scheduleNow: number, at: number) {
    const candidate = this.followTarget(scheduleNow);
    const eligible = candidate && this.shouldPrepare(candidate, scheduleNow, at);
    const prepared = this.next?.slot ?? this.nextPending;
    if (prepared && (!eligible || prepared.key !== candidate.key)) this.releaseNext();
    return eligible ? candidate : undefined;
  }

  private sampleConnections(active: Connection | undefined, at: number) {
    for (const connection of [active, this.next]) {
      if (!connection) continue;
      const sample = connection.source.sample(at, this.state.paused);
      connection.disconnected = sample.disconnected;
      connection.hiddenStallSince = hiddenStallSince(connection, sample);
      connection.evidence = observeAudio(connection.evidence, sample);
      connection.progressed ||= connection.evidence.progressing;
    }
    if (active) {
      this.state.connected = active.evidence.progressing;
      if (active.evidence.progressing) this.state.unavailable = false;
      else if (failedConnection(active, at)) this.state.unavailable = true;
    }
  }

  private transferIfReady(active: Connection | undefined, at: number, scheduleNow: number) {
    const next = this.next;
    if (!next || this.state.nextPlaybackBlocked || this.nextPlayPending || this.audioResume) return false;
    if (active && !active.progressed && at < active.startupDeadline) return false;
    if (!this.canHandoff(active, next, scheduleNow, at)) return false;
    if (this.native) { void this.promoteNative(next); this.emit(); return true; }
    active?.source.setMuted(true, "standby"); this.releaseCurrent();
    this.current = next; this.next = undefined; this.nextGeneration++;
    this.nextAttempt = 0; this.nextRetryAt = 0; this.nextPending = undefined;
    this.state.connected = next.evidence.progressing; this.state.unavailable = false;
    this.selected = this.current.slot; this.state.current = this.selected.key;
    this.current.source.media.hidden = this.mode === "audio"; this.current.source.setMuted(false);
    this.resetEvidence(); this.emit(); return true;
  }

  private prepareNext(candidate: LineupSlot, at: number) {
    if (this.native && this.next && suspendedPreparation(this.next)) return;
    if (!this.state.nextPlaybackBlocked && !this.nextPlayPending && !this.nextPending && at >= this.nextRetryAt && (!this.next || retryConnection(this.next, at))) {
      this.next?.source.release(); this.next = undefined; void this.connect(candidate, true);
    }
  }

  private recoverCurrent(active: Connection) {
    if (!active.source.recover || this.currentPending) return;
    this.currentPending = true;
    const request = this.playRequest, generation = this.currentGeneration;
    void active.source.recover(false).then(accepted => {
      if (this.disposed || active !== this.current || request !== this.playRequest) return;
      if (!accepted) this.state.unavailable = true;
      active.evidence = clearPlaybackEvidence(performance.now()); active.startupDeadline = performance.now() + STARTUP_ALLOWANCE_MS; active.retryDeadline = performance.now() + STARTUP_RETRY_ALLOWANCE_MS; active.progressed = false;
    }).catch(() => { if (!this.disposed && active === this.current && request === this.playRequest) this.state.unavailable = true; }).finally(() => { if (generation === this.currentGeneration && active === this.current) { this.currentPending = false; this.currentRetryAt = performance.now() + backoff[0]; } });
  }

  private retryCurrent(active: Connection | undefined, at: number) {
    if (!this.selected?.stream || this.currentPending || !(at >= this.currentRetryAt)) return;
    // Recovery never discards progressing buffered media merely because transport ended.
    if (this.native && active?.source.recover) {
      if (failedConnection(active, at)) this.recoverCurrent(active);
      return;
    }
    if (active && !retryConnection(active, at)) return;
    active?.source.release();
    this.current = undefined;
    void this.connect(this.selected, false);
  }

  private tick() {
    this.installPendingIdentity();
    if (this.disposed || !this.state.started || this.state.paused) return;
    if (!this.canRun()) return this.suspendObservations();
    const at = performance.now();
    // The timer and both decoders can wake together. Sampling twice at the
    // same media time would register a stall and erase good audio evidence.
    if (document.visibilityState === "hidden" && at - this.lastSampleAt < AUDIO_OBSERVATION_INTERVAL_MS) return;
    this.lastSampleAt = at;
    if (this.audioResume) this.resetEvidence();
    if (!this.selected && this.state.following) this.select(this.scheduleSlot());
    const scheduleNow = Date.now();
    this.advanceIdentity(scheduleNow);
    const active = this.current;
    const candidate = this.handoffCandidate(scheduleNow, at);
    this.sampleConnections(active, at);
    if (this.transferIfReady(active, at, scheduleNow)) return;
    if (candidate) this.prepareNext(candidate, at);
    this.retryCurrent(active, at);
    this.emit();
  }

  dispose() {
    this.disposed = true; clearInterval(this.timer); document.removeEventListener("visibilitychange", this.visibilityChanged);
    this.mount.removeEventListener?.("timeupdate", this.mediaProgress, true);
    this.releaseNext(); this.releaseCurrent(); this.releaseContinuation(); this.context?.removeEventListener("statechange", this.resetEvidence);
    void this.context?.close().catch(() => {});
  }
}
