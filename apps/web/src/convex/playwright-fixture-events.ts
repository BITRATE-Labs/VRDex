import type { PublicEvent } from "@/app/_components/event-public-page";
import { createDiscordTimestampSet } from "../../../../convex/_discordTimestamps";
import { playwrightGuestEventSlugs } from "./playwright-event-access";
import {
  personSlug,
  communitySlug,
  worldSlug,
  eventSlug,
  eventWatchSlug,
  eventDoorsOpenAt,
  eventStartAt,
  eventEndAt,
  firstSlotEndAt,
  secondSlotStartAt,
  secondSlotEndAt,
  auroraAvatarAppearance,
  eventPreview,
} from "./playwright-fixture-catalog";
import { auroraProfileImage } from "./playwright-fixture-profiles";

const watchEventDoorsOpenAt = Date.UTC(2025, 0, 1, 11, 30, 0);
export const watchEventStartAt = Date.UTC(2025, 0, 1, 12, 0, 0);
export const watchEventEndAt = Date.UTC(2025, 0, 1, 15, 0, 0);
const watchFirstSlotEndAt = Date.UTC(2025, 0, 1, 12, 45, 0);
const watchSecondSlotStartAt = Date.UTC(2025, 0, 1, 12, 45, 0);
const watchSecondSlotEndAt = Date.UTC(2025, 0, 1, 13, 30, 0);

export const publicEvent: PublicEvent = {
  ...eventPreview,
  id: "event-playwright-afterglow-harbor-sessions",
  slug: eventSlug,
  watchSurfaceEnabled: false,
  authoredMediaLinks: [
    {
      type: "watch",
      label: "Afterglow watch link",
      url: "https://example.invalid/events/afterglow-watch",
      presentation: "open",
    },
    {
      type: "vrcdn",
      label: "VRCDN copy link",
      url: "https://stream.vrcdn.live/live/playwright-afterglow-harbor-sessions.live.ts",
      presentation: "copy",
    },
  ],
  mediaLinks: [
    {
      type: "watch",
      label: "Afterglow watch link",
      url: "https://example.invalid/events/afterglow-watch",
      presentation: "open",
    },
    {
      type: "vrcdn",
      label: "VRCDN copy link",
      url: "https://stream.vrcdn.live/live/playwright-afterglow-harbor-sessions.live.ts",
      presentation: "copy",
    },
  ],
  worlds: [
    {
      slug: worldSlug,
      displayName: "Neon Harbor",
      tags: ["Club world", "Cyberpunk", "Dance floor"],
      summary: "Cyberpunk harbor club world with layered dance floors and quiet balcony corners.",
      heroImageUrl: "/api/e2e/fixture-assets/fixture-afterglow-event-poster",
      association: {
        sourceType: "manual",
        confirmationState: "confirmed",
        confirmedAt: Date.UTC(2026, 4, 1, 12, 0, 0),
      },
    },
  ],
  participants: [
    {
      slug: personSlug,
      displayName: "DJ Aurora",
      roleLabel: "Performer",
      trustLabel: "community_submitted",
      imageUrl: auroraProfileImage.imageUrl,
      avatarAppearance: auroraAvatarAppearance,
      source: {
        sourceType: "community",
        label: "Afterglow lineup",
      },
    },
  ],
  slots: [
    {
      position: 0,
      startAt: eventStartAt,
      endAt: firstSlotEndAt,
      displayLabel: "DJ Aurora",
      roleLabel: "House",
      discord: {
        shortTime: "<t:1781488800:t>",
        longTime: "<t:1781488800:T>",
        shortDate: "<t:1781488800:d>",
        longDate: "<t:1781488800:D>",
        shortDateTime: "<t:1781488800:f>",
        longDateTime: "<t:1781488800:F>",
        relative: "<t:1781488800:R>",
      },
      performer: {
        slug: personSlug,
        displayName: "DJ Aurora",
        trustLabel: "community_submitted",
        imageUrl: auroraProfileImage.imageUrl,
        avatarAppearance: auroraAvatarAppearance,
      },
      source: {
        sourceType: "community",
        label: "Afterglow lineup",
      },
    },
    {
      position: 1,
      startAt: secondSlotStartAt,
      endAt: secondSlotEndAt,
      displayLabel: "DJ Lumen",
      roleLabel: "Trance",
      discord: {
        shortTime: "<t:1781491500:t>",
        longTime: "<t:1781491500:T>",
        shortDate: "<t:1781491500:d>",
        longDate: "<t:1781491500:D>",
        shortDateTime: "<t:1781491500:f>",
        longDateTime: "<t:1781491500:F>",
        relative: "<t:1781491500:R>",
      },
      source: {
        sourceType: "community",
        label: "Afterglow lineup",
      },
    },
  ],
};

export const profileScheduleEventFixtures: PublicEvent[] = [
  { slug: "playwright-harbor-current", title: "Harbor Current Sessions", startAt: Date.UTC(2026, 0, 2, 10), endAt: Date.UTC(2026, 0, 2, 15) },
  { slug: "playwright-harbor-next", title: "Harbor Next Sessions", startAt: Date.UTC(2026, 0, 2, 16), endAt: Date.UTC(2026, 0, 2, 19) },
  { slug: "playwright-harbor-open-end", title: "Harbor Open End", startAt: Date.UTC(2026, 0, 2, 11), endAt: undefined },
].map((event) => ({
  ...publicEvent,
  ...event,
  id: `event-${event.slug}`,
  doorsOpenAt: undefined,
  slots: [],
  nextSlots: [],
}));

export const sparseDateEvent: PublicEvent = {
  ...publicEvent,
  id: "event-" + playwrightGuestEventSlugs.sparseDate,
  slug: playwrightGuestEventSlugs.sparseDate,
  title: "July Fourth Sessions",
  scheduleKind: "date_only",
  eventDate: "2026-07-04",
  startAt: undefined,
  doorsOpenAt: undefined,
  endAt: undefined,
  posterImageUrl: undefined,
  bannerImageUrl: undefined,
  thumbnailImageUrl: undefined,
  authoredBannerImageUrl: undefined,
  authoredThumbnailImageUrl: undefined,
  source: { sourceType: publicEvent.source.sourceType, label: publicEvent.source.label },
  worlds: [],
  lineup: [],
  participants: [],
  participantCount: 0,
  slots: [],
  slotCount: 0,
  nextSlots: [],
  watchSurfaceEnabled: false,
  authoredMediaLinks: [],
  mediaLinks: [],
};

const artlessDateExternalSlug = "playwright-artless-date-external";
const artlessTimedLongSlug = "playwright-artless-timed-long";
export const artlessEventCardVariants: PublicEvent[] = [
  {
    ...sparseDateEvent,
    id: "event-" + artlessDateExternalSlug,
    slug: artlessDateExternalSlug,
    title: "Independence Day Guest Sessions",
    communityName: undefined,
    communityImageUrl: undefined,
    communityAvatarAppearance: undefined,
    summary: undefined,
    source: {
      sourceType: "manual",
      label: "Guest event listing",
      url: "https://example.invalid/events/independence-day-guest-sessions",
    },
  },
  {
    ...sparseDateEvent,
    id: "event-" + artlessTimedLongSlug,
    slug: artlessTimedLongSlug,
    title: "Harbor Sound System Presents the Late Night Interstellar Bassline Sessions",
    scheduleKind: "timed",
    eventDate: undefined,
    startAt: eventStartAt,
    doorsOpenAt: eventDoorsOpenAt,
    endAt: eventEndAt,
    communityName: "Afterglow Social and the Interstellar Sound System Collective",
    communityImageUrl: undefined,
    communityAvatarAppearance: undefined,
  },
];

function watchRoomLinks(): NonNullable<PublicEvent["mediaLinks"]> {
  return [
    {
      type: "watch",
      label: "Event stream",
      url: "https://stream.vrcdn.live/live/playwright-afterglow-watch-room.live.ts",
      presentation: "open",
    },
    {
      type: "watch",
      label: "YouTube archive link",
      url: "https://www.youtube.com/watch?v=M7lc1UVf-VE",
      presentation: "open",
    },
    {
      type: "stream",
      label: "Twitch channel link",
      url: "https://www.twitch.tv/twitchdev",
      presentation: "open",
    },
  ];
}

export const publicWatchEvent: PublicEvent = {
  ...publicEvent,
  id: "event-playwright-afterglow-watch-room",
  slug: eventWatchSlug,
  title: "Afterglow Watch Room",
  startAt: watchEventStartAt,
  doorsOpenAt: watchEventDoorsOpenAt,
  endAt: watchEventEndAt,
  summary: "Live room for the Afterglow set stream.",
  bannerImageUrl: "/api/e2e/fixture-assets/fixture-afterglow-event-banner",
  thumbnailImageUrl: "/api/e2e/fixture-assets/fixture-afterglow-event-thumbnail",
  watchSurfaceEnabled: true,
  authoredMediaLinks: watchRoomLinks(),
  mediaLinks: watchRoomLinks(),
  slots: [
    {
      ...publicEvent.slots[0]!,
      startAt: watchEventStartAt,
      endAt: watchFirstSlotEndAt,
    },
    {
      ...publicEvent.slots[1]!,
      startAt: watchSecondSlotStartAt,
      endAt: watchSecondSlotEndAt,
    },
  ],
};

const nightShift = { slug: "playwright-night-shift", title: "Night Shift", communitySlug, communityName: "Afterglow Social" };
export const ellisSets = [
  { ...nightShift, setId: "duo", displayLabel: "Noa b2b Ellis", startAt: eventStartAt,
    recordingUrl: "https://soundcloud.com/ellis/night-shift" },
  { ...nightShift, setId: "solo", displayLabel: "Ellis", startAt: secondSlotStartAt },
];

export function recentClubEventFixture(slug: string): PublicEvent | null {
  if (slug === playwrightGuestEventSlugs.clubNight) {
    const slots = ["Aurora on vinyl", "DJ Lumen", "Lyric", "Orbit"].map((displayLabel, position) => {
      const startAt = watchEventStartAt + position * 45 * 60_000;
      return {
        ...publicWatchEvent.slots[position === 0 ? 0 : 1]!,
        position,
        displayLabel,
        startAt,
        endAt: startAt + 45 * 60_000,
        discord: createDiscordTimestampSet(startAt),
      };
    });
    return {
      ...publicWatchEvent,
      id: "event-" + slug,
      title: "Night Shift",
      slug,
      slots,
      nextSlots: slots.slice(0, 3),
      slotCount: slots.length,
    };
  }

  if (slug === nightShift.slug) {
    return {
      ...publicEvent, ...nightShift, id: "event-" + slug,
      lineup: ellisSets.map(({ setId, displayLabel, startAt }, position) => ({
        key: setId, position, displayLabel, startAt, endAt: position === 0 ? firstSlotEndAt : secondSlotEndAt,
        performers: [...(position ? [] : [{ label: "Noa" }]), { label: "Ellis", personSlug: "playwright-ellis" }],
      })),
    };
  }

  return null;
}

export const seriesId = "playwright-afterglow-series";
export const emptySeriesId = "playwright-afterglow-series-empty";
const seriesNightSlug = "playwright-afterglow-series-night";
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
export const seriesNights = [0, 1, 2, 3].map((week) => ({
  ...eventPreview,
  id: `${seriesNightSlug}-${week}`,
  slug: week === 0 ? seriesNightSlug : `${seriesNightSlug}-${week}`,
  startAt: eventStartAt + week * WEEK_MS,
  doorsOpenAt: eventDoorsOpenAt + week * WEEK_MS,
  endAt: eventEndAt + week * WEEK_MS,
  ...(week === 3 ? { summary: "Extended guest set with DJ Aurora." } : {}),
}));

export function seriesNightFixture(slug: string): PublicEvent | null {
  if (slug === seriesNightSlug) {
    return { ...publicEvent, slug, seriesId };
  }

  if (slug === "playwright-afterglow-series-only") {
    return { ...publicEvent, id: `event-${slug}`, slug, seriesId, bannerImageUrl: undefined, mediaLinks: [] };
  }

  const seriesNight = seriesNights.find((night) => night.slug === slug);
  if (seriesNight) {
    const { id, startAt, doorsOpenAt, endAt, summary } = seriesNight;
    const offset = startAt - eventStartAt;
    return {
      ...publicEvent,
      id,
      slug,
      seriesId,
      startAt,
      doorsOpenAt,
      endAt,
      summary,
      slots: publicEvent.slots.map((slot) => ({
        ...slot,
        startAt: slot.startAt + offset,
        endAt: slot.endAt === undefined ? undefined : slot.endAt + offset,
        discord: createDiscordTimestampSet(slot.startAt + offset),
      })),
    };
  }
  return null;
}
