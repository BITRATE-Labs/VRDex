import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { effectiveBroadcastPolicy } from "../../convex/_eventBroadcastInputs";
import { decideHandoff } from "../../workers/restream/handoff-policy.mjs";
import { observeAudio } from "../../apps/web/src/lib/event-audio-observation";

import {
  FAILURE_CONFIRMATION_MS,
  LINEUP_SILENCE,
  shouldPrepareLineup,
  joinSlot,
  shouldHandoff,
  type HandoffInput,
  type PlaybackSlot,
} from "../../apps/web/src/lib/event-playback";

const stream = { streamId: "live", pcUrl: "pc", questUrl: "quest" };

function handoffInput(overrides: Partial<HandoffInput> = {}): HandoffInput {
  return {
    scheduleNow: 480_000,
    observationNow: 2_000,
    current: { key: "a", startAt: 0, endAt: 480_000, stream },
    next: { key: "b", startAt: 480_000, stream: { ...stream, streamId: "other", questUrl: "other" } },
    following: true,
    paused: false,
    nextReady: true,
    incoming: { observedAt: 2_000, analysisActive: true, progressing: true, audioLevelDb: -20 },
    silence: { ...LINEUP_SILENCE, durationMs: 1_000 },
    evidence: {
      failureSince: 1_000,
      observedAt: 2_000,
      progressing: false,
      analysisActive: true,
    },
    ...overrides,
  };
}

describe("joinSlot", () => {
  const slots: readonly PlaybackSlot[] = [
    { key: "a", startAt: 1_000, endAt: 2_000, stream },
    { key: "b", startAt: 3_000, endAt: 4_000, stream },
  ];

  it("joins only an active authored interval", () => {
    assert.equal(joinSlot(slots, 999), undefined);
    assert.equal(joinSlot(slots, 1_000)?.key, "a");
    assert.equal(joinSlot(slots, 1_999)?.key, "a");
    assert.equal(joinSlot(slots, 2_000), undefined);
    assert.equal(joinSlot(slots, 2_500), undefined);
    assert.equal(joinSlot(slots, 4_000), undefined);
  });

  it("infers a missing end from the next authored start", () => {
    const open = [
      { key: "a", startAt: 1_000, stream },
      { key: "b", startAt: 2_000, endAt: 3_000, stream },
    ];
    assert.equal(joinSlot(open, 1_999)?.key, "a");
    assert.equal(joinSlot(open, 2_000)?.key, "b");
  });

  it("rejects ambiguous overlap and invalid schedule timestamps", () => {
    const overlap = [
      { key: "a", startAt: 1_000, endAt: 3_000, stream },
      { key: "b", startAt: 2_000, endAt: 4_000, stream },
    ];
    assert.equal(joinSlot(overlap, 2_500), undefined);
    assert.equal(joinSlot([{ key: "bad", startAt: Number.NaN }], 1_000), undefined);
    assert.equal(joinSlot(slots, Number.POSITIVE_INFINITY), undefined);
  });

  it("does not filter a current slot that has no stream", () => {
    const barrier = [
      { key: "empty", startAt: 1_000, endAt: 2_000 },
      { key: "later", startAt: 2_000, endAt: 3_000, stream },
    ];
    assert.equal(joinSlot(barrier, 1_500)?.key, "empty");
  });
});

describe("handoff policy", () => {
  it("prepares distinct feeds five minutes before the later boundary for gaps and overlaps", () => {
    const pair = handoffInput();
    const next = { ...pair.next, startAt: 600_000 };
    for (const [endAt, prepareAt] of [
      [600_000, 300_000], [500_000, 300_000], [700_000, 400_000], [undefined, 300_000],
    ] as const) {
      const current = { ...pair.current, endAt };
      assert.equal(shouldPrepareLineup(current, next, prepareAt - 1, 0), false);
      assert.equal(shouldPrepareLineup(current, next, prepareAt, 0), true);
    }
  });

  it("requires eligibility, follow mode, playback, and a ready next source", () => {
    assert.equal(shouldHandoff(handoffInput({ scheduleNow: 479_999 })), false);
    assert.equal(shouldHandoff(handoffInput({ scheduleNow: 481_000 })), true);
    assert.equal(shouldHandoff(handoffInput({ following: false })), false);
    assert.equal(shouldHandoff(handoffInput({ paused: true })), false);
    assert.equal(shouldHandoff(handoffInput({ nextReady: false })), false);
    assert.equal(shouldHandoff(handoffInput()), true);
  });

  it("never advances from the schedule clock alone", () => {
    assert.equal(
      shouldHandoff(
        handoffInput({
          scheduleNow: 900_000,
          evidence: {
            observedAt: 2_000,
            progressing: true,
            analysisActive: true,
          },
        }),
      ),
      false,
    );
  });

  it("allows overtime handoff only with sustained, fresh audio from the prepared DJ", () => {
    const active = { observedAt: 10_000, progressing: true, analysisActive: true };
    const incoming = { ...active, audibleSince: 8_000, audioLevelDb: -20 };
    const overdue = handoffInput({ evidence: active, observationNow: 10_000, scheduleNow: 540_000, incoming });
    assert.equal(shouldHandoff(overdue), true);
    for (const patch of [
      { scheduleNow: 539_999 },
      { paused: true },
      { following: false },
      { nextReady: false },
      { incoming: active },
      { incoming: { ...incoming, audibleSince: -1 } },
      { incoming: { ...incoming, analysisActive: false } },
      { incoming: { ...incoming, progressing: false } },
      { incoming: { ...incoming, observedAt: 9_000, audibleSince: 6_000 } },
      { incoming: { ...incoming, observedAt: 10_001 } },
      { incoming: { ...incoming, audibleSince: 8_001 } },
    ]) {
      assert.equal(shouldHandoff({ ...overdue, ...patch }), false);
    }
  });

  it("requires 1000ms of observed failure", () => {
    assert.equal(
      shouldHandoff(
        handoffInput({ evidence: { ...handoffInput().evidence, failureSince: 1_001 } }),
      ),
      false,
    );
    assert.equal(FAILURE_CONFIRMATION_MS, 1_000);
    assert.equal(shouldHandoff(handoffInput()), true);
  });

  it("requires progressing active analysis for connected silence", () => {
    const silence = {
      silenceSince: 1_000,
      audioLevelDb: -120,
      observedAt: 2_000,
      progressing: true,
      analysisActive: true,
    };
    assert.equal(shouldHandoff(handoffInput({ evidence: silence })), true);
    assert.equal(shouldHandoff(handoffInput({ evidence: silence, silence: undefined })), false, "silence is disabled unless explicitly calibrated");
    assert.equal(
      shouldHandoff(handoffInput({ evidence: { ...silence, progressing: false } })),
      false,
    );
    assert.equal(
      shouldHandoff(handoffInput({ evidence: { ...silence, analysisActive: false } })),
      false,
    );
  });

  it("rejects stale, future, and invalid monotonic evidence", () => {
    assert.equal(shouldHandoff(handoffInput({ observationNow: 2_501 })), false);
    assert.equal(shouldHandoff(handoffInput({ observationNow: 1_999 })), false);
    assert.equal(shouldHandoff(handoffInput({ observationNow: Number.NaN })), false);
  });

  it("keeps wall-clock schedule time separate from monotonic observations", () => {
    const wallNow = 1_800_000_480_000;
    assert.equal(
      shouldHandoff(
        handoffInput({ scheduleNow: wallNow, next: { ...handoffInput().next, startAt: wallNow }, observationNow: 2_000 }),
      ),
      true,
    );
    assert.equal(
      shouldHandoff(
        handoffInput({
          scheduleNow: wallNow + 86_400_000,
          next: { ...handoffInput().next, startAt: wallNow },
          observationNow: 1_999,
        }),
      ),
      false,
    );
  });
});

describe("viewer and broadcast switching", () => {
  const audio = { observedAt: 20_000, progressing: true, analysisActive: true, audioLevelDb: -20 };
  const quiet = { ...audio, audioLevelDb: -120, silenceSince: 5_000 };
  const atLevel = (dbfs: number) => observeAudio({ ...quiet, observedAt: 19_900 }, {
    observedAt: 20_000, progressing: true, analysisActive: true, paused: false, disconnected: false, dbfs,
  });
  const incoming = { ...audio, audibleSince: 18_000 };
  const lost = { ...audio, progressing: false, failureSince: 19_000 };
  const defaults = effectiveBroadcastPolicy(undefined);
  it("uses broadcast silence calibration and leaves broadcast overrun opt-in", () => {
    assert.deepEqual(LINEUP_SILENCE, defaults.silence);
    assert.equal(defaults.maxOverrunMs, undefined);
  });
  it("distinguishes a dead source from a silent one when the next DJ is decoding silence", () => {
    const input = handoffInput({ observationNow: 20_000, incoming: quiet, silence: LINEUP_SILENCE });
    assert.equal(shouldHandoff({ ...input, evidence: lost }), true);
    assert.equal(shouldHandoff({ ...input, evidence: undefined }), true);
    assert.equal(shouldHandoff({ ...input, evidence: quiet }), false);
    assert.equal(shouldHandoff({ ...input, evidence: audio, scheduleNow: 540_000 }), false);
    assert.equal(shouldHandoff({ ...input, evidence: lost, incoming: { ...quiet, progressing: false } }), false);
  });
  for (const [name, scheduleNow, evidence, expected] of [
    ["before the silence window", 179_999, quiet, false],
    ["early silence", 195_000, quiet, true],
    ["one bucket below silence", 195_000, atLevel(-91), true],
    ["exactly at the silence threshold", 195_000, atLevel(-90), false],
    ["one bucket above silence", 195_000, atLevel(-89), false],
    ["quiet audio", 480_000, { ...quiet, audioLevelDb: -81 }, false],
    ["early loss", 479_999, lost, false],
    ["confirmed loss", 480_000, lost, true],
    ["unavailable source", 480_000, undefined, true],
    ["before the grace limit", 539_999, audio, false],
    ["at the grace limit", 540_000, audio, true],
  ] as const) {
    it(`matches the configured broadcast decision for ${name}`, () => {
      const viewer = handoffInput({ scheduleNow, observationNow: 20_000, evidence, incoming, silence: LINEUP_SILENCE });
      const current = { slotKey: "a", sourceId: "live", startAt: 0, endAt: 480_000, available: !!evidence };
      const next = { slotKey: "b", sourceId: "other", startAt: 480_000, available: true };
      const decision = decideHandoff({
        mode: "automatic", current, next, scheduleNow, observationNow: 20_000, sessionDeadline: 900_000,
        policy: { ...defaults, maxOverrunMs: 60_000 },
        evidence: evidence && { ...current, ...evidence },
        nextReadiness: { ...next, ...incoming, ready: true },
      });
      assert.equal(decision.kind === "switch", expected);
      assert.equal(shouldHandoff(viewer), expected);
    });
  }
});


  it("joins later scheduled performers while preserving an untimed progression barrier", () => {
    const slots = [{ key: "a", startAt: 1, followingBlocked: true }, { key: "b", startAt: 10, endAt: 20 }];
    assert.equal(joinSlot(slots, 9)?.endAt, undefined);
    assert.equal(joinSlot(slots, 10)?.key, "b");
    assert.equal(joinSlot(slots, 15)?.key, "b");
  });
