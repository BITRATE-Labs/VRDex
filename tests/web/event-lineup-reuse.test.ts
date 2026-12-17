import assert from "node:assert/strict";
import { it } from "node:test";
import { readStaffLineupTimings } from "../../apps/web/src/lib/calendar/event-lineup-adapters";
import { copyLineupRows } from "../../apps/web/src/lib/calendar/event-lineup-reuse";

const bill = [
  {
    displayLabel: "Night Tide b2b Signal Blue", roleLabel: "DJ", offsetMs: 1_250, durationMs: 60_500,
    performers: [{ label: "Night Tide", personSlug: "night", previousCreditKey: "old-credit" }, { label: "Signal Blue" }],
    personSlug: "night", selectedStreamId: "old-stream", broadcastInput: { kind: "vrcdn", streamId: "old-stream" },
    playbackKey: "old-key", key: "old-row", previousCreditKey: "old-credit",
  },
  { displayLabel: "Guest", roleLabel: "VJ" },
  { displayLabel: "Night Tide", personSlug: "night", offsetMs: 7_200_000 },
];

it("keeps mixed order, relative time, repeated credits and open ends without any source identity", () => {
  const { slots, untimed } = copyLineupRows(bill, false);
  assert.deepEqual(slots.map(row => row.position), [0, 2]);
  assert.deepEqual(untimed.map(row => row.position), [1]);
  assert.deepEqual(slots[0]?.performers?.map(({ label, personSlug }) => [label, personSlug]), [
    ["Night Tide", "night"], ["Signal Blue", undefined],
  ]);
  assert.equal(slots[0]?.personSlug, "");
  assert.equal(slots[0]?.feedPersonEdited, true);
  assert.equal(slots[1]?.personSlug, "night");
  assert.equal(untimed[0]?.roleLabel, "VJ");
  assert.doesNotMatch(JSON.stringify({ slots, untimed }), /old-|stream|broadcast|playback|previousCreditKey/i);
  const keys = [...slots.map(row => row.id), ...untimed.map(row => row.clientKey)];
  assert.equal(new Set(keys).size, 3);
  assert.ok(copyLineupRows(bill, false).slots.every(row => !keys.includes(row.id)));
  for (const startAt of [0, Date.UTC(2026, 10, 1, 5, 59), Date.UTC(2026, 10, 8, 23, 59)]) {
    assert.deepEqual(readStaffLineupTimings(slots, startAt), [
      { key: slots[0]!.id, startAt: startAt + 1_250, endAt: startAt + 61_750 },
      { key: slots[1]!.id, startAt: startAt + 7_200_000 },
    ]);
  }
});

it("retains credits and ordering but no times for a date-only destination", () => {
  const { slots, untimed } = copyLineupRows(bill, true);
  assert.deepEqual(slots, []);
  assert.deepEqual(untimed.map(row => row.performerLabel), bill.map(row => row.displayLabel));
  assert.deepEqual(untimed.map(row => row.position), [0, 1, 2]);
  assert.equal(untimed[0]?.performers?.[0]?.personSlug, "night");
  assert.doesNotMatch(JSON.stringify(untimed), /offset|duration|startAt|endAt|old-/i);
});
