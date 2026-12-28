import assert from "node:assert/strict";
import * as fixture from "./fixtures/event-sets";
import { test } from "node:test";
import { PublicEventSetSchema, PublicEventSetsSchema } from "../src/event-sets";
import { SetTimelineSchema, trimSetTimeline, listeningPage } from "../src/set-timeline";

const catalog = PublicEventSetsSchema.parse(fixture.catalog);
const detail = PublicEventSetSchema.parse(fixture.detail);
const timeline = detail.set.recordings[0]!.timeline!;

test("the on-air set can run past its scheduled end and retains both profile references", () => {
  assert.equal(catalog.onAir?.setId, detail.set.id);
  assert.ok(catalog.onAir!.observedAt > detail.set.endAt!);
  assert.deepEqual(detail.set.artists.map(row => row.profile?.id), ["artist_noa", "artist_ellis"]);
  for (const bad of [{ setId: "missing" }, { expiresAt: catalog.onAir!.expiresAt + 1 }, { sourceId: "internal" }]) {
    assert.equal(PublicEventSetsSchema.safeParse({ ...catalog, onAir: { ...catalog.onAir, ...bad } }).success, false);
  }
});

test("both set responses allow only a public room ID and its matching short label", () => {
  const room = { id: "ab12cd".padEnd(64, "0"), code: "JI2134" };
  const valid = (value: unknown) => [
    PublicEventSetSchema.safeParse({ ...detail, set: { ...detail.set, room: value } }).success,
    PublicEventSetsSchema.safeParse({ ...catalog, sets: [{ ...catalog.sets[0], room: value }] }).success,
  ];
  // Reference values from Selecta 0.8.0 publicCode, including leading zeroes and a collision.
  for (const [prefix, code] of [["000000000a", "00000A"], ["ffffffffff", "3WU1OF"], ["ab948c1000", room.code]] as const) {
    assert.deepEqual(valid({ id: prefix.padEnd(64, "0"), code }), [true, true]);
  }
  assert.deepEqual(valid(room), [true, true]);
  for (const extra of [{ key: "private" }, { listeners: 0 }, { code: "AB12CD" }, { code: "ji2134" },
    { id: room.id.toUpperCase() }, { id: "ab12cd" }, { code: "private" }]) {
    assert.deepEqual(valid({ ...room, ...extra }), [false, false]);
  }
});

test("overlapping and returning tracks keep exact frame boundaries after a trim", () => {
  assert.deepEqual(trimSetTimeline(timeline.entries, { start: 0, end: timeline.frames }), timeline);
  assert.deepEqual(trimSetTimeline(timeline.entries, { start: 2_118_621, end: 2_913_104 }), {
    version: 1, sampleRate: 48_000, frames: 794_483,
    entries: [
      { label: "Night Tide", start: 0, end: 794_483 },
      { label: "Signal Blue", start: 0, end: 529_655 },
      { label: "Signal Blue", start: 794_482, end: 794_483 },
    ],
  });
  assert.deepEqual(trimSetTimeline(timeline.entries, { start: 2_648_276, end: 2_913_103 }).entries,
    [{ label: "Night Tide", start: 0, end: 264_827 }]);
});

test("reject private metadata and invalid intervals instead of passing through a raw project", () => {
  const first = timeline.entries[0]!;
  for (const extra of [{ id: "local" }, { deck: 1 }, { label: "C:\\sets\\private.wav" }, { start: -1 },
    { label: "/home/name/private.wav" }, { label: " " }, { end: 0 }, { end: timeline.frames + 1 },
    { start: 1.5 }, { label: "https://private.invalid/private" }, { label: "a".repeat(64) }]) {
    assert.equal(SetTimelineSchema.safeParse({ ...timeline, entries: [{ ...first, ...extra }] }).success, false);
  }
  for (const extra of [{ version: 2 }, { sampleRate: 44_100 }, { actor: "me" }, { replay: "x" },
    { entries: [] }, { entries: Array(513).fill(first) }, { entries: [...timeline.entries].reverse() }]) {
    assert.equal(SetTimelineSchema.safeParse({ ...timeline, ...extra }).success, false);
  }
});

test("normalized Mixcloud links must still fit the listening page limit", () => {
  const path = "https://mixcloud.com/mix/".padEnd(1023, "a");
  const page = listeningPage(path);
  assert.equal(page, path + "/");
  assert.equal(listeningPage(page!), page);
  assert.equal(listeningPage(path + "b"), null);
});

test("recording links keep public listening paths and drop share tracking", () => {
  assert.equal(listeningPage("https://youtu.be/01234_56789?si=x"), "https://www.youtube.com/watch?v=01234_56789");
  assert.equal(listeningPage("https://www.mixcloud.com/mix/show/"), "https://mixcloud.com/mix/show/");
  assert.equal(listeningPage("https://archive.org/details/dj-set_1"), "https://archive.org/details/dj-set_1");
  assert.equal(listeningPage("https://soundcloud.com/dj/mix?utm_source=web"), "https://soundcloud.com/dj/mix");
  for (const url of ["https://soundcloud.com/dj/mix/s-private", "http://soundcloud.com/dj/mix",
    "https://soundcloud.com/dj/mix?token=private", "https://name@mixcloud.com/dj/set",
    "https://mixcloud.com.example.org/dj/set", "https://youtu.be/notvalid", "https://soundcloud.com/a/b#private",
    "https://www.youtube.com/watch?v=01234_56789&v=01234_56789", "file:///tmp/one.wav"]) {
    assert.equal(listeningPage(url), null, url);
  }
});
