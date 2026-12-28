"use client";

import type { PlaybackStatus } from "@/lib/event-playback-owner";
import { ExternalLink } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { usePostHog } from "posthog-js/react";

import { PlaybackInlinePlaceholder } from "./playback-inline-placeholder";
import { WatchPlayPoster } from "./vrcdn-stream-player";
import { useEventPlayback } from "./event-playback-provider";
import { LinkTypeIcon, hostLabel } from "./public-profile-links";
import { ProfileDestinationArtwork } from "./profile-destination-artwork";
import styles from "./profile-vrcdn-streams.module.css";
import { buttonVariants } from "@/components/ui/button";
import { ConnectionVerification } from "@/components/ui/connection-verification";
import { Card, SectionHeading, SectionTitle } from "@/components/ui/card";
import { CopyValueRow } from "@/components/ui/copy-value-row";
import { cn } from "@/lib/cn";
import { parseVrcdnLiveStates, type VrcdnLiveStates } from "@/lib/vrcdn-live";
import { VrcdnLiveHeartbeat } from "@/lib/vrcdn-live-heartbeat";
import {
  applyVrcdnLiveStates,
  createVrcdnLiveLifecycles,
  type VrcdnLiveLifecycles,
} from "@/lib/vrcdn-live-lifecycle";
import { captureProductEvent } from "@/lib/posthog";

export type ProfileVrcdnStream = {
  claimable: boolean;
  communitySubmitted?: boolean;
  key: string;
  label: string;
  pcUrl: string;
  questUrl: string;
  directVideoUrl?: string;
  streamId: string;
};

const profileLinkCardClassName =
  "h-full min-h-20 w-full justify-start gap-3 whitespace-normal rounded-card px-4 py-3 text-left text-sm";
const profileLinkIconClassName = "flex size-12 shrink-0 items-center justify-center [&>span]:bg-transparent";

type ProfileVrcdnLink = {
  type?: Parameters<typeof LinkTypeIcon>[0]["type"];
  verifiedAt?: number;
  live?: boolean;
  href: string;
  key: string;
  label: string;
  platform?: string;
  kind?: "vrchat_user" | "vrchat_group" | "discord_guild";
  artworkUrl?: string;
  hideCaption?: boolean;
};

type ProfileDiscordHandle = {
  handle: string;
  key: string;
};

type ProfileVrcdnStreamsProps = {
  compactLinks?: boolean;
  compactMobileSpacing?: boolean;
  linksColumnContent?: ReactNode;
  linksHeadingId?: string;
  streamsSectionId?: string;
  discordHandles: ProfileDiscordHandle[];
  initialLiveStates?: VrcdnLiveStates;
  links: ProfileVrcdnLink[];
  profileSlug: string;
  profileId?: string;
  displayName?: string;
  streams: ProfileVrcdnStream[];
};

function webPathname(href: string): string | undefined {
  try {
    const url = new URL(href);
    return url.protocol === "http:" || url.protocol === "https:" ? url.pathname : undefined;
  } catch {
    return undefined;
  }
}

function responseStates(value: unknown): VrcdnLiveStates | null {
  if (typeof value !== "object" || value === null || !("states" in value)) {
    return null;
  }

  return parseVrcdnLiveStates(value.states);
}

function useProfileStreamStatus({
  streams,
  initialLiveStates,
  profileSlug,
  profileId,
}: Pick<ProfileVrcdnStreamsProps, "streams" | "initialLiveStates" | "profileSlug" | "profileId">) {
  const posthog = usePostHog();
  const playback = useEventPlayback();
  const claimableStreamIds = useMemo(
    () => [...new Set(streams.filter(({ claimable }) => claimable).map(({ streamId }) => streamId))],
    [streams],
  );
  const streamIdentity = claimableStreamIds.join("\u0000");
  const [lifecycles, setLifecycles] = useState<VrcdnLiveLifecycles>(() =>
    createVrcdnLiveLifecycles(claimableStreamIds, initialLiveStates ?? {}, Date.now()),
  );
  const lifecyclesRef = useRef(lifecycles);
  const heartbeatRef = useRef<VrcdnLiveHeartbeat>(null);
  const [activePlaybackStreamIds, setActivePlaybackStreamIds] = useState<Set<string>>(() => new Set());
  const [retained, setRetained] = useState<{ streamId: string; status: PlaybackStatus }>();
  const conflictEpisodesRef = useRef(new Set<string>());

  useEffect(() => {
    if (claimableStreamIds.length === 0) {
      return;
    }

    const heartbeat = new VrcdnLiveHeartbeat({
      probe: async (signal) => {
        let states: VrcdnLiveStates = {};

        try {
          const response = await fetch(`/api/profile-live/${encodeURIComponent(profileSlug)}/vrcdn`, {
            cache: "no-store",
            signal,
          });

          if (response.ok) {
            const parsed = responseStates(await response.json());
            if (parsed !== null) {
              states = parsed;
            }
          }
        } catch {
          if (signal.aborted) {
            return { hasUnavailable: false };
          }
        }

        const result = applyVrcdnLiveStates(lifecyclesRef.current, claimableStreamIds, states, Date.now());
        lifecyclesRef.current = result.lifecycles;
        setLifecycles(result.lifecycles);

        return {
          hasUnavailable: result.hasUnavailable,
          ...(result.pendingOfflineDelayMs === undefined
            ? {}
            : { pendingOfflineDelayMs: result.pendingOfflineDelayMs }),
        };
      },
    });
    heartbeatRef.current = heartbeat;
    heartbeat.start();

    return () => {
      if (heartbeatRef.current === heartbeat) {
        heartbeatRef.current = null;
      }
      heartbeat.stop();
    };
  }, [claimableStreamIds, profileSlug, streamIdentity]);

  useEffect(() => {
    heartbeatRef.current?.setPlaybackActive(activePlaybackStreamIds.size > 0);
  }, [activePlaybackStreamIds]);

  useEffect(() => {
    for (const streamId of claimableStreamIds) {
      const lifecycle = lifecycles[streamId];
      const playbackActive = activePlaybackStreamIds.has(streamId);
      const conflict = lifecycle?.presentation === "offline" && playbackActive;

      if (conflict && !conflictEpisodesRef.current.has(streamId)) {
        conflictEpisodesRef.current.add(streamId);
        captureProductEvent(posthog, "media_state_anomaly_detected", {
          anomaly_kind: "confirmed_offline_while_playing",
          provider: "vrcdn",
          surface: "profile",
        });
      } else if (lifecycle?.presentation === "live" || !playbackActive) {
        conflictEpisodesRef.current.delete(streamId);
      }
    }
  }, [activePlaybackStreamIds, claimableStreamIds, lifecycles, posthog]);

  useEffect(() => {
    if (!playback) return;
    const sync = () => {
      const state = playback.getSnapshot();
      const active = state.request;
      const streamId =
        active && "profileId" in active && active.profileId === profileId ? active.sourceId : undefined;
      setRetained((previous) =>
        previous?.streamId === streamId && previous?.status === state.status
          ? previous
          : streamId
            ? { streamId, status: state.status }
            : undefined,
      );
      setActivePlaybackStreamIds((previous) => {
        const next = streamId && state.status === "playing" ? streamId : undefined;
        if (previous.size === (next ? 1 : 0) && (!next || previous.has(next))) return previous;
        return new Set(next ? [next] : []);
      });
      if (streamId && state.status === "unavailable") heartbeatRef.current?.requestSanityCheck();
    };
    sync();
    return playback.subscribe(sync);
  }, [playback, profileId]);
  return { playback, lifecycles, activePlaybackStreamIds, retainedId: retained?.streamId };
}

function describeLink(link: ProfileVrcdnLink) {
  const vrchat = link.kind === "vrchat_user" || link.kind === "vrchat_group" || link.type === "vrchat_profile";
  const service = vrchat ? (link.platform ?? "VRChat") : link.type === "twitch" ? "Twitch" : null;
  const label = vrchat ? link.label.replace(/^VRChat\s*:\s*/i, "").trim() || link.label : link.label;
  const hostname =
    !service && !link.platform && link.verifiedAt === undefined ? hostLabel(link.href) : undefined;
  const pathname = hostname ? webPathname(link.href) : undefined;
  const labelKey = label.replace(/[ \t\n\f\r]+/g, " ").replace(/^ | $/g, "");
  return { link, vrchat, service, label, labelKey, hostname, pathname };
}
type LinkCard = ReturnType<typeof describeLink>;
function linkDestination({ link, labelKey, hostname, pathname }: LinkCard, linkCards: LinkCard[]) {
  const showPath =
    pathname !== undefined &&
    linkCards.some(
      (other) =>
        other.labelKey === labelKey &&
        other.hostname === hostname &&
        other.pathname !== undefined &&
        other.pathname !== pathname,
    );
  return showPath ? (
    <>
      {hostname}
      <wbr />
      {pathname}
    </>
  ) : (
    (link.platform ?? hostname)
  );
}
function linkIcon(link: ProfileVrcdnLink, vrchat: boolean, compactLinks: boolean) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        profileLinkIconClassName,
        vrchat ? "[&>svg]:size-10" : "[&>svg]:size-6",
        compactLinks && "size-8 [&>svg]:size-8 max-sm:size-[32px] max-sm:[&>svg]:size-[32px]",
        compactLinks && link.kind === "vrchat_group" && styles.vrchatGroupMark,
        compactLinks && link.kind === "vrchat_group" && !link.artworkUrl && "lg:hidden",
      )}
    >
      {link.kind && link.artworkUrl ? (
        <ProfileDestinationArtwork kind={link.kind} src={link.artworkUrl} />
      ) : (
        <LinkTypeIcon
          type={
            link.kind === "discord_guild" ? "discord" : vrchat ? "vrchat_profile" : (link.type ?? "website")
          }
        />
      )}
    </span>
  );
}

function profileLink(card: LinkCard, linkCards: LinkCard[], compactLinks: boolean, linkCardClassName: string) {
  const { link, vrchat, label, service } = card;
  const destination = linkDestination(card, linkCards);
  return (
    <a
      className={cn(
        buttonVariants({ variant: compactLinks ? "primary" : "secondary" }),
        linkCardClassName,
        compactLinks &&
          "min-h-12 rounded-control border border-transparent px-3 py-2 sm:w-fit sm:max-w-full max-sm:min-h-[48px] max-sm:gap-[12px] max-sm:px-[12px] max-sm:py-[8px]",
      )}
      href={link.href}
      key={link.key}
      rel="noreferrer"
      target="_blank"
    >
      {linkIcon(link, vrchat, compactLinks)}
      <span
        className={cn(
          "min-w-0 flex-1 [overflow-wrap:anywhere]",
          compactLinks && "[&_.text-muted]:text-inherit",
        )}
      >
        <span className={cn("block", compactLinks ? "font-semibold" : "font-medium")}>{service ?? label}</span>
        {service && !link.hideCaption ? (
          <span className="mt-0.5 block text-xs font-normal text-muted">{label}</span>
        ) : null}
        {link.live ? <span className="mt-0.5 block text-xs font-normal text-success">Live now</span> : null}
        {link.verifiedAt !== undefined ? (
          <ConnectionVerification at={link.verifiedAt} group={link.kind === "vrchat_group"} />
        ) : !service ? (
          <span className="mt-0.5 block text-xs font-normal text-muted">{destination}</span>
        ) : null}
      </span>
      <ExternalLink
        aria-hidden="true"
        className={cn("size-4 shrink-0", compactLinks && "max-sm:size-[16px]")}
      />
    </a>
  );
}

function linkGrid(
  {
    links,
    discordHandles,
    compactLinks = false,
    compactMobileSpacing,
    linksHeadingId,
  }: Pick<
    ProfileVrcdnStreamsProps,
    "links" | "discordHandles" | "compactLinks" | "compactMobileSpacing" | "linksHeadingId"
  >,
  compactPhoneTransitions: boolean,
) {
  const linkCards = links.map(describeLink);
  const linkCardClassName = cn(
    profileLinkCardClassName,
    !compactLinks && styles.linkCard,
    "focus-visible:ring-accent-strong",
    linksHeadingId && "max-sm:min-h-[4.25rem] max-sm:py-2",
  );
  return (
    <section
      aria-label={compactLinks ? "Links" : undefined}
      className={cn(
        compactLinks ? "px-4 pb-4 max-sm:px-[16px] sm:px-6 lg:pb-0" : "py-8",
        compactMobileSpacing && "max-sm:py-4",
        linksHeadingId && "max-sm:pt-3",
        compactPhoneTransitions && "max-sm:pb-4",
      )}
    >
      {!compactLinks ? (
        linksHeadingId ? (
          <SectionTitle
            className="scroll-mt-24 focus-visible:rounded-control focus-visible:outline-2 focus-visible:outline-accent"
            id={linksHeadingId}
            tabIndex={-1}
          >
            Links
          </SectionTitle>
        ) : (
          <SectionHeading>Links</SectionHeading>
        )
      ) : null}
      <div
        className={cn(
          compactLinks ? cn(styles.compactLinkGrid, "lg:justify-items-end") : "mt-5 grid gap-3 sm:grid-cols-2",
          compactMobileSpacing && "max-sm:mt-3",
          linksHeadingId && "max-sm:mt-2 max-sm:gap-2",
        )}
      >
        {linkCards.map((card) => profileLink(card, linkCards, compactLinks, linkCardClassName))}
        {discordHandles.map(({ handle, key }) => (
          <CopyValueRow actionOnly className={linkCardClassName} key={key} label="Discord" value={handle}>
            <span aria-hidden="true" className={cn(profileLinkIconClassName, "[&>svg]:size-6")}>
              <LinkTypeIcon type="discord" />
            </span>
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
              <span className="block font-medium">Discord</span>
              <span className="mt-0.5 block text-xs font-normal text-muted">{handle}</span>
            </span>
          </CopyValueRow>
        ))}
      </div>
    </section>
  );
}

function playerForStream(
  stream: ProfileVrcdnStream,
  title: string,
  retained: boolean,
  { playback, profileSlug, profileId, displayName }: StreamContext,
) {
  const { streamId, directVideoUrl, questUrl } = stream;
  return (
    <div className={cn("mt-3 overflow-hidden rounded-control border border-border", styles.playerFrame)}>
      <div data-event-playback-inline={`profile:${profileId}:${streamId}`}>
        {retained ? (
          <PlaybackInlinePlaceholder />
        ) : (
          <button
            type="button"
            aria-label={`Play ${title}`}
            className={cn("block w-full", styles.idlePlayer)}
            disabled={!playback || !profileId}
            onClick={() => {
              if (playback && profileId)
                void playback.play({
                  kind: "vrcdn",
                  profileId,
                  profileSlug,
                  title: `${displayName ?? profileSlug} - VRDex`,
                  href: `/${profileSlug}`,
                  sourceId: streamId,
                  src: directVideoUrl ?? questUrl,
                  transport: directVideoUrl ? "video" : "mpegts",
                });
            }}
          >
            <WatchPlayPoster />
          </button>
        )}
      </div>
    </div>
  );
}

function streamPresentation(
  { claimable, streamId }: ProfileVrcdnStream,
  { lifecycles, activePlaybackStreamIds, retainedId }: StreamContext,
) {
  const lifecycle = lifecycles[streamId];
  const live = claimable && lifecycle?.presentation === "live";
  const playbackActive = activePlaybackStreamIds.has(streamId);
  const showPlayer =
    claimable && (live || lifecycle?.status === "pending_offline" || playbackActive || retainedId === streamId);
  return { live, showPlayer };
}

type StreamContext = Pick<
  ProfileVrcdnStreamsProps,
  "profileId" | "profileSlug" | "displayName" | "streamsSectionId"
> & {
  playback: ReturnType<typeof useEventPlayback>;
  lifecycles: VrcdnLiveLifecycles;
  activePlaybackStreamIds: Set<string>;
  retainedId?: string;
  multiple: boolean;
};
function streamCard(stream: ProfileVrcdnStream, index: number, context: StreamContext) {
  const { streamId, communitySubmitted, key, label, pcUrl, questUrl } = stream;
  const { multiple, streamsSectionId, retainedId } = context;
  const { live, showPlayer } = streamPresentation(stream, context);
  const title = multiple ? `${label} · ${streamId}` : label;
  const copyContext = multiple ? title : undefined;

  return (
    <Card
      className="min-w-0 max-sm:px-3"
      surface={communitySubmitted ? "dashed" : undefined}
      padding="sm"
      aria-label={title}
      data-primary-vrcdn-live={index === 0 && !communitySubmitted && live ? "" : undefined}
      key={key}
    >
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 pb-2">
        <p className="font-medium">{label}</p>
        {communitySubmitted ? <span className="text-xs text-muted">Community-submitted</span> : null}
        {live ? <span className="text-sm font-medium text-success">Live now</span> : null}
      </div>

      <div>
        <CopyValueRow
          className={styles.copyRow}
          context={copyContext}
          showCopyTextOnMobile={Boolean(streamsSectionId)}
          wrapUrlPath
          label="Quest"
          value={questUrl}
        />
        <CopyValueRow
          className={styles.copyRow}
          context={copyContext}
          showCopyTextOnMobile={Boolean(streamsSectionId)}
          wrapUrlPath
          label="PC"
          value={pcUrl}
        />
      </div>
      {showPlayer ? playerForStream(stream, title, retainedId === streamId, context) : null}
    </Card>
  );
}

function streamColumn(
  streams: ProfileVrcdnStream[],
  context: StreamContext,
  linksColumnContent: ReactNode,
  compactPhoneTransitions: boolean,
) {
  const { streamsSectionId } = context;
  return (
    <aside
      aria-label={streamsSectionId ? "VRCDN" : undefined}
      className={cn(
        "min-w-0 space-y-3 py-8",
        streamsSectionId &&
          "scroll-mt-24 focus-visible:rounded-control focus-visible:outline-2 focus-visible:outline-accent",
        linksColumnContent && "lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:self-start",
        compactPhoneTransitions && "max-sm:py-4",
      )}
      id={streamsSectionId}
      tabIndex={streamsSectionId ? -1 : undefined}
    >
      {streams.map((stream, index) => streamCard(stream, index, context))}
    </aside>
  );
}

export function ProfileVrcdnStreams({
  compactLinks = false,
  compactMobileSpacing = false,
  linksColumnContent,
  linksHeadingId,
  streamsSectionId,
  discordHandles,
  initialLiveStates,
  links,
  profileSlug,
  profileId,
  displayName,
  streams,
}: ProfileVrcdnStreamsProps) {
  const status = useProfileStreamStatus({ streams, initialLiveStates, profileSlug, profileId });
  const hasLinks = links.length > 0 || discordHandles.length > 0;
  const hasWatchSurface = streams.length > 0;
  const compactPhoneTransitions = Boolean(streamsSectionId) && hasLinks && hasWatchSurface;
  const context = {
    ...status,
    streamsSectionId,
    profileSlug,
    profileId,
    displayName,
    multiple: streams.length > 1,
  };
  return (
    <div
      className={cn(
        "grid min-w-0 grid-cols-1 gap-x-10",
        hasWatchSurface && "lg:grid-cols-[minmax(0,1fr)_24rem]",
        linksColumnContent && "lg:grid-rows-[min-content_1fr]",
      )}
    >
      <div className="min-w-0">
        {hasLinks
          ? linkGrid(
              { links, discordHandles, compactLinks, compactMobileSpacing, linksHeadingId },
              compactPhoneTransitions,
            )
          : null}
      </div>
      {hasWatchSurface ? streamColumn(streams, context, linksColumnContent, compactPhoneTransitions) : null}
      {linksColumnContent ? (
        <div
          className={cn(
            "min-w-0 max-lg:mt-6 lg:col-start-1 lg:row-start-2",
            compactPhoneTransitions && "max-sm:mt-3",
          )}
        >
          {linksColumnContent}
        </div>
      ) : null}
    </div>
  );
}
