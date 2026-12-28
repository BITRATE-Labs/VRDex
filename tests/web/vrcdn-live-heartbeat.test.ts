import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  VrcdnLiveHeartbeat,
  type VrcdnHeartbeatProbeResult,
} from "../../apps/web/src/lib/vrcdn-live-heartbeat";

class FakeTimers {
  now = 0;
  private nextId = 1;
  private timers = new Map<number, { at: number; callback: () => void }>();

  readonly clearTimeout = (id: number) => {
    this.timers.delete(id);
  };

  readonly setTimeout = (callback: () => void, delayMs: number) => {
    const id = this.nextId++;
    this.timers.set(id, { at: this.now + delayMs, callback });
    return id;
  };

  tick(delayMs: number) {
    const target = this.now + delayMs;

    while (true) {
      const next = [...this.timers.entries()]
        .filter(([, timer]) => timer.at <= target)
        .sort((left, right) => left[1].at - right[1].at)[0];

      if (!next) {
        break;
      }

      const [id, timer] = next;
      this.timers.delete(id);
      this.now = timer.at;
      timer.callback();
    }

    this.now = target;
  }
}

class FakeVisibility {
  visible = true;
  private listeners = new Set<() => void>();

  readonly isVisible = () => this.visible;

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  setVisible(visible: boolean) {
    this.visible = visible;
    for (const listener of this.listeners) {
      listener();
    }
  }
}

async function flushPromises() {
  await Promise.resolve();
  await Promise.resolve();
}

const available: VrcdnHeartbeatProbeResult = { hasUnavailable: false };

function heartbeatFixture({
  random = 0.5,
  visibility,
  probe = async () => available,
}: {
  random?: number;
  visibility?: FakeVisibility;
  probe?: (call: number) => Promise<VrcdnHeartbeatProbeResult>;
} = {}) {
  const timers = new FakeTimers();
  let calls = 0;
  const heartbeat = new VrcdnLiveHeartbeat({
    clearTimeout: timers.clearTimeout,
    isVisible: visibility?.isVisible ?? (() => true),
    now: () => timers.now,
    probe: () => probe(++calls),
    random: () => random,
    setTimeout: timers.setTimeout,
    subscribeToVisibility: visibility?.subscribe ?? (() => () => {}),
  });
  async function expectCallsAfter(elapsedMs: number, expected: number) {
    timers.tick(elapsedMs);
    await flushPromises();
    assert.equal(calls, expected);
  }
  return { timers, heartbeat, calls: () => calls, expectCallsAfter };
}

async function pendingOnce(call: number) {
  return call === 1
    ? { hasUnavailable: false, pendingOfflineDelayMs: 10_000 }
    : available;
}

describe("VRCDN live heartbeat", () => {
  it("checks immediately and then every 60 seconds while visible", async () => {
    const { heartbeat, calls, expectCallsAfter } = heartbeatFixture();

    heartbeat.start();
    await flushPromises();
    assert.equal(calls(), 1);

    await expectCallsAfter(59_999, 1);

    await expectCallsAfter(1, 2);

    heartbeat.stop();
  });

  it("keeps one per-tab jitter multiplier across heartbeat cycles", async () => {
    const { heartbeat, expectCallsAfter } = heartbeatFixture({ random: 0 });

    heartbeat.start();
    await flushPromises();
    await expectCallsAfter(53_999, 1);

    await expectCallsAfter(1, 2);
    await expectCallsAfter(54_000, 3);

    heartbeat.stop();
  });

  it("uses a 120-second cadence while playback is active", async () => {
    const { heartbeat, expectCallsAfter } = heartbeatFixture();

    heartbeat.setPlaybackActive(true);
    heartbeat.start();
    await flushPromises();

    await expectCallsAfter(119_999, 1);

    await expectCallsAfter(1, 2);

    heartbeat.stop();
  });

  it("moves an existing heartbeat to the playback cadence when playback begins", async () => {
    const { heartbeat, timers, expectCallsAfter } = heartbeatFixture();

    heartbeat.start();
    await flushPromises();
    timers.tick(10_000);
    heartbeat.setPlaybackActive(true);
    await expectCallsAfter(50_000, 1);

    await expectCallsAfter(60_000, 2);

    heartbeat.stop();
  });

  it("pauses while hidden and checks immediately when a visible page is stale", async () => {
    const visibility = new FakeVisibility();
    const { heartbeat, calls, expectCallsAfter } = heartbeatFixture({
      visibility,
    });

    heartbeat.start();
    await flushPromises();
    visibility.setVisible(false);
    await expectCallsAfter(61_000, 1);

    visibility.setVisible(true);
    await flushPromises();
    assert.equal(calls(), 2);

    heartbeat.stop();
  });

  it("resumes a paused pending-offline deadline when the page becomes visible", async () => {
    const visibility = new FakeVisibility();
    const { heartbeat, timers, expectCallsAfter } = heartbeatFixture({
      visibility,
      probe: pendingOnce,
    });

    heartbeat.start();
    await flushPromises();
    timers.tick(2_000);
    visibility.setVisible(false);
    timers.tick(5_000);
    visibility.setVisible(true);
    await expectCallsAfter(2_999, 1);

    await expectCallsAfter(1, 2);

    heartbeat.stop();
  });

  it("backs unavailable probes off through 15, 30, and 60 seconds", async () => {
    const { heartbeat, calls, expectCallsAfter } = heartbeatFixture({
      probe: async () => ({ hasUnavailable: true }),
    });

    heartbeat.start();
    await flushPromises();
    assert.equal(calls(), 1);

    await expectCallsAfter(15_000, 2);

    await expectCallsAfter(30_000, 3);

    await expectCallsAfter(60_000, 4);

    heartbeat.stop();
  });

  it("checks a pending-offline stream again after ten seconds", async () => {
    const { heartbeat, expectCallsAfter } = heartbeatFixture({
      probe: pendingOnce,
    });

    heartbeat.start();
    await flushPromises();
    await expectCallsAfter(9_999, 1);

    await expectCallsAfter(1, 2);

    heartbeat.stop();
  });

  it("backs off instead of looping when a pending-offline check is unavailable", async () => {
    const { heartbeat, timers, calls, expectCallsAfter } = heartbeatFixture({
      probe: async () => {
        // The ten-second deadline already elapsed while the provider was
        // unreachable, so the lifecycle reports no remaining delay.
        return { hasUnavailable: true, pendingOfflineDelayMs: 0 };
      },
    });

    heartbeat.start();
    await flushPromises();
    assert.equal(calls(), 1);

    timers.tick(0);
    await flushPromises();
    await expectCallsAfter(14_999, 1);

    await expectCallsAfter(1, 2);

    heartbeat.stop();
  });

  it("delays a sanity check requested within ten seconds of the last probe", async () => {
    const { heartbeat, timers, calls, expectCallsAfter } = heartbeatFixture();

    heartbeat.start();
    await flushPromises();
    assert.equal(calls(), 1);

    // A rebuffering player can raise a stall every few seconds; each one must
    // not turn into another fresh provider connection.
    for (let attempt = 0; attempt < 2; attempt++) {
      timers.tick(4_000);
      heartbeat.requestSanityCheck();
      await flushPromises();
      assert.equal(calls(), 1);
    }

    await expectCallsAfter(2_000, 2);

    timers.tick(10_000);
    heartbeat.requestSanityCheck();
    await flushPromises();
    assert.equal(calls(), 3);

    heartbeat.stop();
  });

  it("coalesces sanity checks without running concurrent probes", async () => {
    const releases: Array<() => void> = [];
    let concurrent = 0;
    let maxConcurrent = 0;
    const { heartbeat, timers, calls, expectCallsAfter } = heartbeatFixture({
      probe: async () => {
        concurrent += 1;
        maxConcurrent = Math.max(maxConcurrent, concurrent);
        await new Promise<void>((resolve) => releases.push(resolve));
        concurrent -= 1;
        return available;
      },
    });

    heartbeat.start();
    await flushPromises();
    timers.tick(3_000);
    heartbeat.requestSanityCheck();
    heartbeat.requestSanityCheck();
    assert.equal(calls(), 1);

    // The queued check still honours the ten-second floor from the probe it
    // waited on, rather than firing the moment that probe resolves.
    releases.shift()?.();
    await flushPromises();
    assert.equal(calls(), 1);

    await expectCallsAfter(6_999, 1);

    await expectCallsAfter(1, 2);
    assert.equal(maxConcurrent, 1);

    releases.shift()?.();
    heartbeat.stop();
  });

  it("does not let a sanity check shorten an unavailable backoff", async () => {
    const { heartbeat, timers, calls, expectCallsAfter } = heartbeatFixture({
      probe: async () => ({ hasUnavailable: true }),
    });

    heartbeat.start();
    await flushPromises();
    assert.equal(calls(), 1);

    timers.tick(4_000);
    heartbeat.requestSanityCheck();
    await expectCallsAfter(10_999, 1);

    await expectCallsAfter(1, 2);

    heartbeat.stop();
  });

  it("does not let a check queued during an unavailable probe discard the backoff", async () => {
    const releases: Array<() => void> = [];
    const { heartbeat, calls, expectCallsAfter } = heartbeatFixture({
      probe: async () => {
        await new Promise<void>((resolve) => releases.push(resolve));
        return { hasUnavailable: true };
      },
    });

    heartbeat.start();
    await flushPromises();
    heartbeat.requestSanityCheck();
    releases.shift()?.();
    await flushPromises();
    assert.equal(calls(), 1);

    await expectCallsAfter(14_999, 1);

    await expectCallsAfter(1, 2);

    releases.shift()?.();
    heartbeat.stop();
  });
});
