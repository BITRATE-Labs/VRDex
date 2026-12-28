import type { PublicEventSet, PublicEventSets } from "../../src/event-sets";

const event = { eventId: "event_demo", slug: "gigtest", title: "Night Shift" };
const duo = {
  id: "set_duo", position: 0, displayLabel: "Noa b2b Ellis", roleLabel: "DJ",
  startAt: 1797296400000, endAt: 1797299100000,
  artists: [
    { label: "Noa", profile: { id: "artist_noa", slug: "noa" } },
    { label: "Ellis", profile: { id: "artist_ellis", slug: "ellis" } },
  ],
};
export const recording = {
  url: "https://soundcloud.com/example-artist/example-set",
  timeline: {
    version: 1 as const, sampleRate: 48000 as const, frames: 3177931,
    entries: [
      { label: "Night Tide", start: 0, end: 3177931 },
      { label: "Signal Blue", start: 2118621, end: 2648276 },
      { label: "Signal Blue", start: 2913103, end: 3177931 },
    ],
  },
};
const link = { id: "recording_noa", artistId: "artist_noa", url: recording.url, entryCount: recording.timeline.entries.length };
export const detail = {
  ...event, set: { ...duo, recordings: [{ ...link, timeline: recording.timeline }] },
} satisfies PublicEventSet;

export const catalog = {
  ...event,
  sets: [
    { ...duo, recordings: [link] },
    {
      id: "set_next", position: 1, displayLabel: "Guest", roleLabel: "DJ",
      startAt: duo.endAt, endAt: 1797301800000, artists: [{ label: "Guest" }], recordings: [],
    },
  ],
  onAir: {
    setId: duo.id, observedAt: duo.endAt + 15000, expiresAt: duo.endAt + 30000,
    playbackLinks: [{ label: "Watch", type: "watch", presentation: "open", url: "https://example.org/show" }],
  },
} satisfies PublicEventSets;
