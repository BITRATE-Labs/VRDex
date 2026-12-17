import { inferLineupEnds } from "@vrdex/api-contracts";
import type { PublicEvent } from "../app/_components/event-public-page";
import type { PlaybackRequest } from "./event-playback-owner";
import { parseVrcdnStreamLinks } from "../../../../convex/_vrcdnLinks";
import { publicEventPath } from "./event-path";
import { joinSlot, type PlaybackSlot } from "./event-playback";
import { isInScheduledWatchWindow } from "../../../../convex/_eventRuntime";

/** Ambiguity keeps manual selection reachable only when an active public source exists. */
export function canStartLineupPlayback(slots: readonly PlaybackSlot[], now: number | null) {
  if (now === null || !Number.isFinite(now)) return false;
  const current = joinSlot(slots, now);
  if (current) return Boolean(current.stream);
  return inferLineupEnds(slots).some(slot => slot.stream && Number.isFinite(slot.startAt) && slot.startAt <= now &&
    (slot.endAt === undefined || (Number.isFinite(slot.endAt) && slot.endAt > slot.startAt && now < slot.endAt)));
}

/** Fresh eligibility is independent of authorization for already-started playback. */
export function canStartEventPlayback(request: Extract<PlaybackRequest, { eventId: string }>, now: number | null) {
  return isInScheduledWatchWindow({ ...request, now }) &&
    (request.kind !== "performer_sequence" || canStartLineupPlayback(request.event.slots, now));
}

function eventIdentity(event: PublicEvent, startAt: number) {
  return {
    eventId: event.id,
    eventSlug: event.slug,
    title: event.title,
    href: publicEventPath(event) ?? `/events/${event.slug}`,
    startAt,
    doorsOpenAt: event.doorsOpenAt,
    endAt: event.endAt,
  };
}

function preferredStreamLink(event: PublicEvent) {
  const rank = ["watch", "stream", "vrcdn"];
  return event.mediaLinks
    .filter((link) => rank.includes(link.type))
    .sort((a, b) => rank.indexOf(a.type) - rank.indexOf(b.type))[0];
}

function hasAutomaticLineup(event: PublicEvent) {
  return (
    !event.watchSurfaceEnabled &&
    event.slots.some((slot) => slot.stream && slot.playbackKey && Number.isFinite(slot.startAt))
  );
}

function playbackLineup(event: PublicEvent) {
  return inferLineupEnds(
    event.slots
      .slice()
      .sort((a, b) => a.position - b.position)
      .map((slot) => {
        const rowIndex = event.lineup?.findIndex((row) => row.key === slot.playbackKey) ?? -1;
        const followingBlocked =
          rowIndex >= 0 &&
          rowIndex < (event.lineup?.length ?? 0) - 1 &&
          event.lineup?.[rowIndex + 1].startAt === undefined;
        return {
          key: slot.playbackKey ?? "",
          startAt: slot.startAt,
          endAt: slot.endAt,
          performerId: slot.performer?.slug,
          label: slot.displayLabel,
          stream: slot.stream,
          followingBlocked,
        };
      }),
    event.endAt,
  );
}

function twitchLinkParts(url: URL, host: string) {
  const parts = url.pathname.split("/").filter(Boolean);
  const video =
    host === "player.twitch.tv"
      ? url.searchParams.get("video")
      : parts[0] === "videos"
        ? parts[1]
        : null;
  const channel =
    host === "player.twitch.tv"
      ? url.searchParams.get("channel")
      : parts[0] !== "videos"
        ? parts[0]
        : null;
  const collection = url.searchParams.get("collection");
  return { video, channel, collection };
}

type TwitchSource = Pick<
  Extract<PlaybackRequest, { kind: "twitch" }>,
  "kind" | "sourceId" | "channel" | "video" | "collection"
>;

function twitchSource(link: { url: string }): TwitchSource | null {
  try {
    const url = new URL(link.url);
    const host = url.hostname.replace(/^www\./, "");
    if (url.protocol !== "https:" || !["twitch.tv", "player.twitch.tv"].includes(host)) return null;
    const { video, channel, collection } = twitchLinkParts(url, host);
    if (
      channel &&
      /^[a-zA-Z0-9_]{3,25}$/.test(channel) &&
      ![
        "directory",
        "about",
        "downloads",
        "jobs",
        "settings",
        "store",
        "team",
        "turbo",
        "videos",
      ].includes(channel.toLowerCase())
    )
      return { kind: "twitch", sourceId: link.url, channel };
    if (video && /^v?\d+$/.test(video))
      return {
        kind: "twitch",
        sourceId: link.url,
        video: video.startsWith("v") ? video : `v${video}`,
      };
    if (host === "player.twitch.tv" && collection && /^[a-zA-Z0-9_-]+$/.test(collection))
      return { kind: "twitch", sourceId: link.url, collection };
  } catch {
    /* Unsupported links keep their existing watch surface. */
  }
  return null;
}

/** Authorization is independent of the new-start calendar window. */
export function eventPlaybackRequest(
  event: PublicEvent | null,
): Extract<PlaybackRequest, { eventId: string }> | null {
  if (
    !event ||
    event.status === "cancelled" ||
    event.scheduleKind === "date_only" ||
    event.startAt === undefined
  )
    return null;
  const identity = eventIdentity(event, event.startAt);
  const automatic = hasAutomaticLineup(event);
  if ((event.watchMode === "performer_sequence" && event.watchSurfaceEnabled) || automatic)
    return {
      ...identity,
      kind: "performer_sequence",
      ...(automatic ? { localOnly: true as const } : {}),
      event: {
        title: event.title,
        startAt: event.startAt,
        doorsOpenAt: event.doorsOpenAt,
        endAt: event.endAt,
        slots: playbackLineup(event),
      },
    };
  if (!event.watchSurfaceEnabled) return null;
  const link = preferredStreamLink(event);
  if (!link) return null;
  const stream = parseVrcdnStreamLinks(link.url);
  if (stream)
    return {
      ...identity,
      kind: "vrcdn",
      sourceId: stream.streamId,
      src: stream.directVideoUrl ?? stream.questUrl,
      transport: stream.directVideoUrl ? "video" : "mpegts",
    };
  const twitch = twitchSource(link);
  return twitch ? { ...identity, ...twitch } : null;
}

export function profilePlaybackRequest(
  profile: {
    id?: string;
    slug: string;
    displayName: string;
    outboundLinks: Array<{ type: string; url: string }>;
  } | null,
  sourceId: string,
): PlaybackRequest | null {
  if (!profile?.id) return null;
  const stream = profile.outboundLinks
    .filter((link) => link.type === "vrcdn")
    .map((link) => parseVrcdnStreamLinks(link.url))
    .find((stream) => stream?.streamId === sourceId);
  if (!stream) return null;
  return {
    kind: "vrcdn",
    profileId: profile.id,
    profileSlug: profile.slug,
    title: `${profile.displayName} - VRDex`,
    href: `/${profile.slug}`,
    sourceId,
    src: stream.directVideoUrl ?? stream.questUrl,
    transport: stream.directVideoUrl ? "video" : "mpegts",
  };
}
