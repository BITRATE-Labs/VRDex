import assert from "node:assert/strict";
import { test } from "node:test";
import { createRelayPlaybackAdapter } from "../../apps/web/src/lib/relay-playback-adapter";
import type { Admission } from "../../packages/media-relay/src";
import { readyGrant } from "./_playbackFixture";
import { readyNativePlayback } from "../fixtures/relay-native-playback";

const request = {
  kind: "vrcdn",
  profileId: "profile",
  profileSlug: "dj",
  title: "DJ",
  href: "/dj",
  sourceId: "DJ",
  src: "https://legacy",
  transport: "mpegts",
} as const;

function pendingAdmission() {
  let opened = 0;
  let settle: (value: Admission) => void = () => {};
  return {
    get opened() {
      return opened;
    },
    open() {
      opened++;
      return new Promise<Admission>((resolve) => {
        settle = resolve;
      });
    },
    settle(value: Admission) {
      settle(value);
    },
  };
}

test("admission occurs only on Play and pending admission is released after Close", async () => {
  let released = "";
  const admission = pendingAdmission();
  const adapter = createRelayPlaybackAdapter({
    request,
    mode: "video",
    mount: {} as HTMLElement,
    notify() {},
    client: {
      open: admission.open,
      get: async () => ({ kind: "unavailable", reason: "unavailable" }),
      release: async (id) => {
        released = id;
      },
      restart: async () => ({ kind: "unavailable", reason: "unavailable" }),
      refresh: async () => ({ kind: "unavailable", reason: "unavailable" }),
    },
  });
  assert.equal(admission.opened, 0);
  const playing = adapter.play();
  assert.equal(admission.opened, 1);
  adapter.dispose();
  admission.settle({ kind: "preparing", grantId: "grant", retryAfterMs: 1 });
  assert.equal(await playing, false);
  assert.equal(released, "grant");
});
test("ready grant is reused for mode changes and metadata updates, paused admission never starts media", async () => {
  let created = 0,
    plays = 0;
  const admission = pendingAdmission();
  const ready = readyGrant();
  const modes: string[] = [];
  const adapter = createRelayPlaybackAdapter({
    request,
    mode: "video",
    mount: {} as HTMLElement,
    notify() {},
    client: {
      open: admission.open,
      get: async () => ready,
      release: async () => {},
      restart: async () => ({ kind: "unavailable", reason: "unavailable" }),
      refresh: async () => ready,
    },
    createNative: ({ mode }) => {
      created++;
      modes.push(mode);
      return {
        ...readyNativePlayback(),
        async play() {
          plays++;
          return true;
        },
        async setMode(mode) {
          modes.push(mode);
          return true;
        },
      };
    },
  });
  const pending = adapter.play();
  adapter.pause();
  admission.settle(ready);
  assert.equal(await pending, false);
  assert.equal(created, 0);
  assert.equal(plays, 0);
  await adapter.play();
  await adapter.setMode!("audio");
  adapter.update({ ...request, title: "Renamed" });
  assert.equal(admission.opened, 1);
  assert.equal(created, 1);
  assert.deepEqual(modes, ["video", "audio"]);
  adapter.dispose();
});
test("foreground grant refresh is inactive while hidden and stops after cleanup", async () => {
  const { retainForegroundGrant } =
    await import("../../apps/web/src/lib/relay-playback-adapter");
  const visibility = new EventTarget();
  let visible = false,
    calls = 0;
  const stop = retainForegroundGrant(
    {
      restart: async () => ({ kind: "unavailable", reason: "unavailable" }),
      refresh: async () => {
        calls++;
      },
    },
    visibility,
    () => visible,
    5,
  );
  await new Promise((resolve) => setTimeout(resolve, 12));
  assert.equal(calls, 0);
  visible = true;
  visibility.dispatchEvent(new Event("visibilitychange"));
  await Promise.resolve();
  assert.equal(calls, 1);
  stop();
  await new Promise((resolve) => setTimeout(resolve, 12));
  assert.equal(calls, 1);
});
test("deliberate resume after capability expiry uses ordinary admission again", async () => {
  let opened = 0,
    disposed = 0;
  const ready = readyGrant({ expiresAt: Date.now() + 10 });
  const adapter = createRelayPlaybackAdapter({
    request,
    mode: "video",
    mount: {} as HTMLElement,
    notify() {},
    client: {
      open: async () => {
        opened++;
        return opened === 1
          ? ready
          : { kind: "unavailable", reason: "unavailable" };
      },
      get: async () => ({ kind: "unavailable", reason: "unavailable" }),
      release: async () => {},
      restart: async () => ({ kind: "unavailable", reason: "unavailable" }),
      refresh: async () => ready,
    },
    createNative: () => ({
      ...readyNativePlayback(),
      dispose() {
        disposed++;
      },
    }),
  });
  await adapter.play();
  adapter.pause();
  await new Promise((resolve) => setTimeout(resolve, 15));
  assert.equal(await adapter.play(), false);
  assert.equal(opened, 2);
  assert.equal(disposed, 1);
  adapter.dispose();
});
test("unsupported admission remains explicit and never creates a media transport", async () => {
  const states: unknown[] = [];
  let created = 0;
  const adapter = createRelayPlaybackAdapter({
    request,
    mode: "video",
    mount: {} as HTMLElement,
    notify: (state) => states.push(state),
    client: {
      open: async () => ({ kind: "unavailable", reason: "unsupported" }),
      get: async () => ({ kind: "unavailable", reason: "unsupported" }),
      release: async () => {},
      restart: async () => ({ kind: "unavailable", reason: "unavailable" }),
      refresh: async () => ({ kind: "unavailable", reason: "unsupported" }),
    },
    createNative: () => {
      created++;
      throw Error("must not create");
    },
  });
  assert.equal(await adapter.play(), false);
  assert.equal(created, 0);
  assert.deepEqual(states, [
    { status: "unavailable", unavailableReason: "unsupported" },
  ]);
  adapter.dispose();
});

test("explicit retry retains its grant and Close fences a delayed restart reply", async () => {
  let releaseId = "",
    opened = 0;
  let settle: (value: unknown) => void = () => {};
  const ready = readyGrant({ id: "retained" });
  let created = 0;
  const restarts: string[] = [];
  const adapter = createRelayPlaybackAdapter({
    request,
    mode: "video",
    mount: {} as HTMLElement,
    notify() {},
    client: {
      open: async () => {
        opened++;
        return ready;
      },
      get: async () => ready,
      refresh: async () => ready,
      restart: (id) => {
        restarts.push(id);
        return new Promise((resolve) => {
          settle = resolve;
        });
      },
      release: async (id) => {
        releaseId = id;
      },
    },
    createNative: () => {
      created++;
      return readyNativePlayback();
    },
  });
  await adapter.play();
  const pending = adapter.retry!();
  assert.equal(releaseId, "");
  assert.deepEqual(restarts, ["retained"]);
  adapter.dispose();
  settle(ready);
  assert.equal(await pending, false);
  assert.equal(created, 1);
  assert.equal(opened, 1);
  assert.equal(releaseId, "retained");
});
