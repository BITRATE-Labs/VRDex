"use client";

import {
  mediaVolumeSettable,
  pictureInPictureState,
  togglePictureInPicture,
} from "@/lib/media-element-controls";
import { playbackArtwork } from "@/lib/playback-metadata";
import Image from "next/image";
import Link from "next/link";
import { ArrowUpRight, X, Music2 } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { VrcdnPlayerControls } from "@/components/media/vrcdn-player-controls";
import type { EventPlaybackOwner, PlaybackSnapshot } from "@/lib/event-playback-owner";

type Placement = { top: number; left: number; width: number };

type Viewport = Placement & { height: number };
type Request = NonNullable<PlaybackSnapshot["request"]>;
type PlayerProps = {
  owner: EventPlaybackOwner;
  state: PlaybackSnapshot;
  mount: RefObject<HTMLDivElement | null>;
};
type PlaybackProps = Pick<PlayerProps, "owner" | "state"> & { request: Request };

function viewportBounds() {
  const visible = window.visualViewport;
  return {
    width: visible?.width ?? window.innerWidth,
    height: visible?.height ?? window.innerHeight,
    top: visible?.offsetTop ?? 0,
    left: visible?.offsetLeft ?? 0,
  };
}

function sameViewport(previous: Viewport | undefined, bounds: Viewport) {
  return (
    previous?.width === bounds.width &&
    previous?.height === bounds.height &&
    previous?.top === bounds.top &&
    previous?.left === bounds.left
  );
}

function samePlacement(previous: Placement | undefined, next: Placement | undefined) {
  return previous?.top === next?.top && previous?.left === next?.left && previous?.width === next?.width;
}

function inlineSlot(request: Request) {
  return Array.from(document.querySelectorAll<HTMLElement>("[data-event-playback-inline]")).find(
    (node) =>
      node.dataset.eventPlaybackInline ===
      ("profileId" in request ? `profile:${request.profileId}:${request.sourceId}` : request.eventId),
  );
}

function placeInline(slot: HTMLElement | undefined, bounds: Viewport, twitch: boolean) {
  const box = slot?.getBoundingClientRect();
  const inline =
    box &&
    box.top >= bounds.top &&
    box.bottom <= bounds.top + bounds.height &&
    box.left >= bounds.left &&
    box.right <= bounds.left + bounds.width &&
    box.width >= (twitch ? 400 : 280);
  return inline ? { top: box.top, left: box.left, width: box.width } : undefined;
}

type InlinePicture = {
  slot: HTMLElement;
  shell: HTMLElement;
  mount: PlayerProps["mount"];
  twitch: boolean;
  recovery: boolean;
  mode: PlaybackSnapshot["mode"];
  status: PlaybackSnapshot["status"];
  initializing?: boolean;
};

function reserveInlinePicture({
  slot,
  shell,
  mount,
  twitch,
  recovery,
  mode,
  status,
  initializing,
}: InlinePicture) {
  const pictureHeight =
    (mount.current?.offsetHeight ?? 0) +
    (shell.querySelector<HTMLElement>("[data-event-playback-audio-poster]")?.offsetHeight ?? 0);
  const pictureExpected =
    pictureHeight > 0 || (!recovery && mode === "video" && (status === "loading" || initializing));
  slot.style.setProperty("--event-playback-picture-display", pictureExpected ? "block" : "none");
  // Compact wrapping must not resize the inline slot that chooses placement.
  if (shell.dataset.presentation === "inline") {
    slot.style.setProperty(
      "--event-playback-picture-height",
      `${pictureHeight || (pictureExpected && twitch ? 300 : 0)}px`,
    );
    slot.style.setProperty(
      "--event-playback-chrome-height",
      `${Math.max(0, shell.offsetHeight - pictureHeight)}px`,
    );
  }
}

function needsRecovery(state: PlaybackSnapshot, currentMedia: EventPlaybackOwner["media"], twitch: boolean) {
  const { request } = state;
  const presentable = Boolean(currentMedia && currentMedia.readyState >= 1);
  const profileEnded = Boolean(request && "profileId" in request && state.unavailableReason === "ended");
  return (
    !twitch &&
    !presentable &&
    !state.lineup?.initializing &&
    ((state.status === "unavailable" && !profileEnded) || state.status === "blocked")
  );
}

function showSecondaryControls(
  owner: EventPlaybackOwner,
  state: PlaybackSnapshot,
  unsupportedAudio: boolean,
  manualSelection: boolean,
  allowPictureInPicture: boolean,
  pip: { supported: boolean },
) {
  const twitch = state.request?.kind === "twitch";
  return (
    !twitch &&
    !unsupportedAudio &&
    !manualSelection &&
    (owner.supportsAudioOnly || state.mode === "audio" || (allowPictureInPicture && pip.supported))
  );
}

function usePlayerPresentation({ owner, state, mount }: PlayerProps) {
  const shell = useRef<HTMLElement>(null);
  const [placement, setPlacement] = useState<Placement>();
  const [fullscreen, setFullscreen] = useState(false);
  const [pip, setPip] = useState({ supported: false, active: false });
  const [limited, setLimited] = useState(false);
  const [height, setHeight] = useState(0);
  const [viewport, setViewport] = useState<Viewport>();
  const [volumeSettable] = useState(() => {
    if (typeof document === "undefined") return true;
    return mediaVolumeSettable(document.createElement("video"));
  });
  const request = state.request;
  const twitch = request?.kind === "twitch";
  const unsupportedAudio =
    state.status === "blocked" && state.mode === "audio" && !twitch && !owner.supportsAudioOnly;
  const allowPictureInPicture = owner.supportsPictureInPicture;
  const manualSelection = request?.kind === "performer_sequence" && state.lineup?.selectionRequired === true;
  const currentMedia = owner.media;
  const [mediaRevision, setMediaRevision] = useState(0);
  useEffect(() => {
    const sync = () => setMediaRevision((value) => value + 1);
    sync();
    const events = ["loadedmetadata", "loadeddata", "emptied"] as const;
    for (const event of events) currentMedia?.addEventListener(event, sync);
    return () => {
      for (const event of events) currentMedia?.removeEventListener(event, sync);
    };
  }, [currentMedia]);
  const recovery = needsRecovery(state, currentMedia, twitch);
  const secondaryControls = showSecondaryControls(
    owner,
    state,
    unsupportedAudio,
    manualSelection,
    allowPictureInPicture,
    pip,
  );
  useLayoutEffect(() => {
    if (!request) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const bounds = viewportBounds();
      setViewport((previous) => (sameViewport(previous, bounds) ? previous : bounds));
      // Reserve the 300px embed, controls, retry/status row and safe spacing.
      const tooSmall = bounds.width < 400 || bounds.height < 472;
      setLimited(tooSmall);
      if (twitch && tooSmall && (mount.current?.childElementCount || owner.getSnapshot().status !== "paused"))
        owner.suspend();
      const slot = inlineSlot(request);
      if (document.fullscreenElement === shell.current) return;
      if (slot && shell.current) {
        reserveInlinePicture({
          slot,
          shell: shell.current,
          mount,
          twitch,
          recovery,
          mode: state.mode,
          status: state.status,
          initializing: state.lineup?.initializing,
        });
      }
      const next = placeInline(slot, bounds, twitch);
      // Keep the last compact clearance even after returning inline. Removing it
      // near the document end clamps scroll and can oscillate between placements.
      if (
        !next &&
        shell.current?.dataset.presentation === "compact" &&
        document.fullscreenElement !== shell.current
      )
        setHeight(shell.current.offsetHeight);
      setPlacement((previous) => (samePlacement(previous, next) ? previous : next));
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    const resize = new ResizeObserver(schedule);
    resize.observe(document.body);
    if (shell.current) resize.observe(shell.current);
    const mutations = new MutationObserver(schedule);
    mutations.observe(document.body, { childList: true, subtree: true });
    window.addEventListener("resize", schedule);
    document.addEventListener("scroll", schedule, true);
    window.visualViewport?.addEventListener("resize", schedule);
    window.visualViewport?.addEventListener("scroll", schedule);
    measure();
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      mutations.disconnect();
      window.removeEventListener("resize", schedule);
      document.removeEventListener("scroll", schedule, true);
      window.visualViewport?.removeEventListener("resize", schedule);
      window.visualViewport?.removeEventListener("scroll", schedule);
    };
  }, [
    twitch,
    mount,
    owner,
    request,
    recovery,
    state.mode,
    state.status,
    state.lineup?.initializing,
    placement?.width,
  ]);
  useEffect(() => {
    const sync = () => setFullscreen(document.fullscreenElement === shell.current);
    document.addEventListener("fullscreenchange", sync);
    const resize = new ResizeObserver(() => {
      if (shell.current?.dataset.presentation === "compact" && document.fullscreenElement !== shell.current)
        setHeight(shell.current.offsetHeight);
    });
    if (shell.current) resize.observe(shell.current);
    return () => {
      document.removeEventListener("fullscreenchange", sync);
      resize.disconnect();
    };
  }, []);
  useEffect(() => {
    // Request clearing covers Close and revocation. Observed fullscreen changes
    // also cover an entry promise completing after the request was cleared.
    if (!request && document.fullscreenElement === shell.current) {
      void document.exitFullscreen().catch(() => {});
    }
  }, [request, fullscreen]);
  useEffect(() => {
    const media = owner.media;
    const video =
      allowPictureInPicture &&
      media instanceof HTMLVideoElement &&
      state.mode === "video" &&
      media.readyState >= 1 &&
      media.videoWidth > 0
        ? media
        : null;
    const sync = () => setPip(pictureInPictureState(video ?? null));
    sync();
    video?.addEventListener("enterpictureinpicture", sync);
    video?.addEventListener("leavepictureinpicture", sync);
    video?.addEventListener("webkitpresentationmodechanged", sync);
    return () => {
      video?.removeEventListener("enterpictureinpicture", sync);
      video?.removeEventListener("leavepictureinpicture", sync);
      video?.removeEventListener("webkitpresentationmodechanged", sync);
    };
  }, [owner, state.status, state.mode, state.lineup, allowPictureInPicture, mediaRevision]);
  const compact = !placement;
  const fallback = twitch && limited;
  const style = playerStyle(fullscreen, placement, viewport, twitch, limited);
  return {
    shell,
    pip,
    height,
    volumeSettable,
    twitch,
    unsupportedAudio,
    allowPictureInPicture,
    manualSelection,
    recovery,
    secondaryControls,
    fullscreen,
    compact,
    fallback,
    style,
  };
}

type Presentation = ReturnType<typeof usePlayerPresentation>;

function playerStyle(
  fullscreen: boolean,
  placement: Placement | undefined,
  viewport: Viewport | undefined,
  twitch: boolean,
  limited: boolean,
): CSSProperties {
  const visibleWidth = viewport ? `${viewport.width}px` : "100vw";
  const rightOffset = viewport ? `calc(100% - ${viewport.left + viewport.width}px)` : "0px";
  const bottomOffset = viewport ? `calc(100% - ${viewport.top + viewport.height}px)` : "0px";
  return fullscreen
    ? { inset: 0, width: "100%", height: "100%" }
    : placement
      ? { ...placement, right: "auto", bottom: "auto" }
      : {
          width:
            twitch && !limited
              ? 400
              : `min(360px, calc(${visibleWidth} - max(12px, env(safe-area-inset-left)) - max(12px, env(safe-area-inset-right))))`,
          right:
            twitch && !limited
              ? `calc(${rightOffset} + max(0px, min(12px, calc((${visibleWidth} - 400px) / 2))))`
              : `calc(${rightOffset} + max(12px, env(safe-area-inset-right)))`,
          bottom: `calc(${bottomOffset} + max(12px, env(safe-area-inset-bottom)))`,
        };
}

function playbackSource(request: Request, state: PlaybackSnapshot) {
  return request.kind === "performer_sequence"
    ? request.event.slots.find((slot) => slot.key === state.lineup?.current)?.label
    : request.kind === "twitch"
      ? (request.channel ?? request.video ?? request.collection)
      : request.kind === "vrcdn"
        ? request.sourceId
        : undefined;
}

function PlayerControls({
  state,
  owner,
  request,
  presentation,
}: PlaybackProps & { presentation: Presentation }) {
  const {
    secondaryControls,
    unsupportedAudio,
    manualSelection,
    allowPictureInPicture,
    pip,
    fullscreen,
    volumeSettable,
    shell,
  } = presentation;
  const playing = state.status === "playing" || state.status === "loading";
  const connected =
    state.status === "playing" && (request.kind !== "performer_sequence" || Boolean(state.lineup?.connected));
  return (
    <div className={`relative flex shrink-0 flex-col justify-end ${secondaryControls ? "min-h-[100px]" : ""}`}>
      {unsupportedAudio ? (
        <button
          type="button"
          className="min-h-11 cursor-pointer px-3 text-sm underline"
          onClick={() => void owner.setMode("video")}
        >
          Video
        </button>
      ) : manualSelection ? null : (
        <VrcdnPlayerControls
          overlay={false}
          mode={request.kind !== "twitch" ? state.mode : undefined}
          audioAvailable={owner.supportsAudioOnly}
          onModeChange={(value) => void owner.setMode(value)}
          pipSupported={allowPictureInPicture && pip.supported}
          pipActive={pip.active}
          onTogglePip={() => {
            const media = owner.media;
            if (allowPictureInPicture && media instanceof HTMLVideoElement && state.mode === "video")
              void togglePictureInPicture(media).catch(() => {});
          }}
          label={request.title}
          connected={connected}
          paused={!playing}
          fullscreen={fullscreen}
          volume={state.volume}
          muted={state.muted}
          volumeSettable={volumeSettable}
          onTogglePlay={() =>
            state.status === "playing" || state.status === "loading" ? owner.pause() : void owner.play(request)
          }
          onToggleMute={() => owner.setMuted(!state.muted)}
          onVolumeChange={(value) => owner.setVolume(value)}
          onToggleFullscreen={() => {
            if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
            else void shell.current?.requestFullscreen?.().catch(() => {});
          }}
        />
      )}
    </div>
  );
}

function PlaybackLinks({ owner, request, state }: PlaybackProps) {
  const source = playbackSource(request, state);
  return (
    <div className="flex min-h-[52px] shrink-0 items-center gap-2 border-t border-white/10 px-3">
      <Link
        aria-label={`Return to ${request.title}`}
        href={request.href}
        className="event-retained-return flex min-w-0 flex-1 items-center gap-2 py-2 text-sm font-medium hover:underline"
      >
        <span className="min-w-0 truncate">
          {request.title}
          {source && <span className="block truncate text-xs font-normal text-white/65">{source}</span>}
        </span>
        <ArrowUpRight aria-hidden className="size-4 shrink-0" />
      </Link>
      <button
        type="button"
        className="flex size-11 shrink-0 items-center justify-center rounded-control hover:bg-white/10"
        aria-label="Close event playback"
        onClick={() => owner.close()}
      >
        <X aria-hidden className="size-5" />
      </button>
    </div>
  );
}

function PerformerControls({ owner, request, state }: PlaybackProps) {
  if (request.kind !== "performer_sequence" || !state.lineup) return null;
  return (
    <div className="event-retained-lineup shrink-0 border-t border-white/10 text-xs">
      <select
        aria-label="Performer"
        className="rounded-control border-(length:--bl-control-border-width) border-white/20 bg-media"
        value={state.lineup?.current ?? ""}
        onChange={(event) => owner.manual(event.target.value)}
      >
        <option value="">Select performer</option>
        {request.event.slots.map((slot) => (
          <option key={slot.key} value={slot.key}>
            {slot.label ?? slot.key}
            {slot.stream ? "" : " (Unavailable)"}
          </option>
        ))}
      </select>
      {state.lineup?.following ? (
        <span>Following lineup</span>
      ) : (
        <button type="button" onClick={() => owner.live()}>
          Return to live
        </button>
      )}
      {state.lineup?.nextPlaybackBlocked && (
        <button
          type="button"
          aria-label="Enable next performer playback"
          onClick={() => owner.retryNextPlayback()}
        >
          Enable playback
        </button>
      )}
    </div>
  );
}

function unavailableLabel(fallback: boolean, reason: PlaybackSnapshot["unavailableReason"]) {
  if (fallback) return "External playback";
  if (reason === "unsupported") return "Unsupported";
  return reason === "ended" ? "Playback stopped" : "Stream unavailable";
}

function UnavailableStream({ owner, request, state, fallback }: PlaybackProps & { fallback: boolean }) {
  const twitch = request.kind === "twitch";
  return (
    <div className="flex min-h-11 items-center justify-between gap-3 border-t border-white/10 px-3 text-sm">
      <span role="status">{unavailableLabel(fallback, state.unavailableReason)}</span>
      {!fallback &&
        state.unavailableReason !== "unsupported" &&
        (state.unavailableReason !== "ended" || "profileId" in request) &&
        !twitch &&
        request.kind !== "performer_sequence" && (
          <button type="button" className="min-h-11 py-3 underline" onClick={() => void owner.play(request)}>
            Try again
          </button>
        )}
      {request.kind === "twitch" && request.sourceId.startsWith("https://") && (
        <a href={request.sourceId} target="_blank" rel="noreferrer" className="py-3 underline">
          Open stream
        </a>
      )}
    </div>
  );
}

function PlaybackActions({
  owner,
  request,
  state,
  presentation,
}: PlaybackProps & { presentation: Presentation }) {
  const { manualSelection, fallback, unsupportedAudio } = presentation;
  return (
    <>
      {!fallback && (
        <PlayerControls owner={owner} request={request} state={state} presentation={presentation} />
      )}
      <PlaybackLinks owner={owner} request={request} state={state} />
      <PerformerControls owner={owner} request={request} state={state} />
      {((state.status === "unavailable" && !manualSelection) || fallback) && (
        <UnavailableStream owner={owner} request={request} state={state} fallback={fallback} />
      )}
      {state.status === "blocked" &&
        (unsupportedAudio ? (
          <div role="status" className="flex min-h-11 items-center border-t border-white/10 px-3 text-sm">
            Unsupported
          </div>
        ) : (
          <button
            type="button"
            className="min-h-11 px-3 text-sm underline"
            onClick={() => void owner.play(request)}
          >
            Enable playback
          </button>
        ))}
    </>
  );
}

function AudioPoster({
  state,
  artwork,
}: {
  state: PlaybackSnapshot;
  artwork: ReturnType<typeof playbackArtwork>;
}) {
  return (
    <div
      data-event-playback-audio-poster
      className="flex aspect-video flex-col items-center justify-center gap-3 bg-media p-4 text-center"
    >
      {artwork ? (
        <Image
          unoptimized
          width={96}
          height={96}
          src={artwork}
          alt=""
          className="size-24 rounded-control object-contain"
        />
      ) : (
        <span
          aria-hidden="true"
          className="flex size-24 items-center justify-center rounded-control bg-white/5 text-white/60"
        >
          <Music2 className="size-8" />
        </span>
      )}
      {state.metadata?.displayName && <span className="text-sm font-medium">{state.metadata.displayName}</span>}
    </div>
  );
}

function showAudioPoster({ request, mode }: PlaybackSnapshot, recovery: boolean) {
  return request && !recovery && mode === "audio" && request.kind !== "twitch";
}

/** One shell and media ancestry, positioned over the inline slot or above the page.
 * Geometry is presentation only: scroll, routes and auth never recreate a transport. */
export function EventCompactPlayer({ owner, state, mount }: PlayerProps) {
  const presentation = usePlayerPresentation({ owner, state, mount });
  const { shell, height, compact, twitch, style, recovery, fallback } = presentation;
  const { request } = state;
  const artwork = playbackArtwork(state);
  return (
    <>
      <div
        aria-hidden="true"
        style={{
          height: request ? height + 24 : 0,
          paddingBottom: request ? "env(safe-area-inset-bottom)" : 0,
        }}
      />
      <section
        ref={shell}
        aria-label="Event playback"
        hidden={!request}
        data-event-id={request?.eventId}
        data-presentation={compact ? "compact" : "inline"}
        className={`event-retained-player fixed z-50 overflow-hidden rounded-card ${twitch ? "" : "border border-border"} bg-media text-white shadow-panel`}
        style={style}
      >
        <div
          ref={mount}
          hidden={recovery || (state.mode === "audio" && !twitch)}
          data-event-playback-mount
          className={fallback ? "" : "event-retained-media"}
          style={twitch && !fallback ? { minHeight: 300 } : undefined}
        />
        {showAudioPoster(state, recovery) && <AudioPoster state={state} artwork={artwork} />}
        {request && (
          <PlaybackActions owner={owner} state={state} request={request} presentation={presentation} />
        )}
      </section>
    </>
  );
}
