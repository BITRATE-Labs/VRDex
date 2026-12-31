import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { EventLineupSession } from "../../apps/web/src/lib/event-lineup-runtime";
import type { ObservedVrcdnSource } from "../../apps/web/src/lib/vrcdn-observed-source";

test("a prepared next source is released when its authored interval ends", async () => {
  const at = (hour: number, minute = 0) => (hour * 60 + minute) * 60_000;
  let scheduleNow = at(20);
  const previousDocument = globalThis.document;
  const previousAudioContext = globalThis.AudioContext;
  const previousSetInterval = globalThis.setInterval;
  const previousClearInterval = globalThis.clearInterval;
  let tick = () => {};
  let releasedNext = 0;
  const connections: string[] = [];
  const stream = (id: string) => ({ streamId: id, pcUrl: id, questUrl: id });
  const slots = [
    { key: "a", startAt: at(20), endAt: at(21), stream: stream("a") },
    { key: "b", startAt: at(20, 30), endAt: at(21, 30), stream: stream("b") },
    { key: "c", startAt: at(21, 30), endAt: at(22, 30), stream: stream("c") },
  ];
  const gain = () => ({ gain: { value: 0 }, connect() {} });
  class FakeAudioContext {
    destination = {};
    createGain() { return gain(); }
    addEventListener() {}
    removeEventListener() {}
    async resume() {}
    async close() {}
  }
  const createSource = async (_context: AudioContext, _destination: GainNode, id: string): Promise<ObservedVrcdnSource> => {
    connections.push(id);
    return {
      video: { hidden: false }, gain: gain(),
      sample(observedAt: number) { return { observedAt, dbfs: 0, progressing: true, analysisActive: true, paused: false, disconnected: false }; },
      ready() { return true; },
      async play() { return true; },
      pause() {},
      release() { if (id === "b") releasedNext++; },
    } as unknown as ObservedVrcdnSource;
  };
  let session: EventLineupSession | undefined;
  try {
    Object.defineProperty(globalThis, "document", { configurable: true, value: { visibilityState: "visible", addEventListener() {}, removeEventListener() {} } });
    Object.defineProperty(globalThis, "AudioContext", { configurable: true, value: FakeAudioContext });
    globalThis.setInterval = ((callback: () => void) => { tick = callback; return 1; }) as typeof setInterval;
    globalThis.clearInterval = (() => {}) as typeof clearInterval;
    mock.method(Date, "now", () => scheduleNow);
    session = new EventLineupSession({ title: "Event", startAt: at(20), slots }, { append() {} } as unknown as HTMLElement, () => {}, createSource);
    await session.play();
    await new Promise<void>(resolve => setImmediate(resolve));
    scheduleNow = at(20, 58);
    tick();
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.deepEqual(connections, ["a", "b"]);
    assert.equal(releasedNext, 0);

    scheduleNow = at(21, 30);
    tick();
    assert.equal(releasedNext, 1);
    assert.equal(session.state.current, "a");
    assert.deepEqual(connections, ["a", "b"]);
  } finally {
    session?.dispose();
    mock.restoreAll();
    Object.defineProperty(globalThis, "document", { configurable: true, value: previousDocument });
    Object.defineProperty(globalThis, "AudioContext", { configurable: true, value: previousAudioContext });
    globalThis.setInterval = previousSetInterval;
    globalThis.clearInterval = previousClearInterval;
  }
});

const at = (hour: number, minute = 0) => (hour * 60 + minute) * 60_000;
const stream = (id: string) => ({ streamId: id, pcUrl: id, questUrl: id });
const settle = () => new Promise<void>(resolve => setImmediate(resolve));
async function runtimeFixture(slots: ConstructorParameters<typeof EventLineupSession>[0]["slots"], run: (fixture: {
  session: EventLineupSession;
  sources: Array<{ id: string; released: boolean; plays: number; gain: { gain: { value: number } } }>;
  step: (wall: number, duration?: number) => Promise<void>;
  rejectNext: () => void;
  allowNext: () => void;
  deferNext: () => (accepted: boolean) => void;
  silence: (value?: boolean, id?: string) => void;
  rejectConnection: (id: string) => void;
  deferConnection: (id: string) => () => void;
  progress: (value: boolean, id?: string) => void;
  visibility: (value: string) => void;
  audioState: (value: AudioContextState) => void;
  background: (wall: number, duration: number, events?: boolean) => Promise<void>;
}) => Promise<void>) {
  const previousDocument = globalThis.document;
  const previousAudioContext = globalThis.AudioContext;
  let wall = at(20), clock = 0, rejected = false;
  const quiet = new Set<string>();
  const failedConnections = new Set<string>();
  const opening = new Map<string, Promise<void>>();
  let nextResult: Promise<boolean> | undefined;
  const document = Object.assign(new EventTarget(), { visibilityState: "visible" });
  const mount = Object.assign(new EventTarget(), { append() {} });
  let audioState: AudioContextState = "running";
  const gain = () => ({ gain: { value: 0 }, connect() {} });
  class Context {
    get state() { return audioState; }
    destination = {};
    createGain() { return gain(); }
    addEventListener() {}
    removeEventListener() {}
    async resume() {}
    async close() {}
  }
  const progress = new Map<string, boolean>();
  const sources: Array<{ id: string; released: boolean; plays: number; gain: ReturnType<typeof gain> }> = [];
  let tick = () => {};
  let session: EventLineupSession | undefined;
  try {
    Object.defineProperty(globalThis, "document", { configurable: true, value: document });
    Object.defineProperty(globalThis, "AudioContext", { configurable: true, value: Context });
    mock.method(globalThis, "setInterval", (callback: () => void) => { tick = callback; return 1; });
    mock.method(globalThis, "clearInterval", () => {});
    mock.method(Date, "now", () => wall);
    mock.method(performance, "now", () => clock);
    session = new EventLineupSession({ title: "Event", startAt: at(20), slots }, mount as unknown as HTMLElement, () => {}, async (_context, _destination, id) => {
      if (failedConnections.has(id)) throw Error("Transport failed to open");
      if (opening.has(id)) await opening.get(id);
      const source = { id, released: false, plays: 0, gain: gain(), video: { hidden: false },
        sample(observedAt: number) { return { observedAt, dbfs: quiet.has(id) ? -120 : 0, progressing: progress.get(id) !== false && source.plays > 0 && !(rejected && id !== "shared"), analysisActive: audioState === "running", paused: rejected && id !== "shared", disconnected: false }; },
        ready() { return progress.get(id) !== false && source.plays > 0 && !(rejected && id !== "shared"); },
        async play() { source.plays++; if (nextResult && id !== "shared") return nextResult; if (rejected && id !== "shared") return false; return true; },
        pause() {}, release() { source.released = true; },
      };
      sources.push(source);
      return source as unknown as ObservedVrcdnSource;
    });
    await session.play(); await settle();
    await run({ session, sources,
      async step(time, duration = 100) { wall = time; for (let elapsed = 0; elapsed < duration; elapsed += 100) { clock += 100; tick(); await settle(); } },
      progress(value, id = "shared") { progress.set(id, value); },
      allowNext() { rejected = false; nextResult = undefined; },
      deferNext() { let finish!: (accepted: boolean) => void; nextResult = new Promise(resolve => { finish = resolve; }); return finish; },
      rejectNext() { rejected = true; },
      rejectConnection(id) { failedConnections.add(id); },
      deferConnection(id) {
        let finish!: () => void;
        opening.set(id, new Promise(resolve => { finish = resolve; }));
        return finish;
      },
      silence(value = true, id = "shared") { if (value) quiet.add(id); else quiet.delete(id); },
      visibility(value) { document.visibilityState = value; document.dispatchEvent(new Event("visibilitychange")); },
      audioState(value) { audioState = value; },
      async background(time, duration, events = true) {
        wall = time;
        // A hidden tab can receive media progress four times per second but only one timer.
        for (let elapsed = 250; elapsed <= duration; elapsed += 250) {
          clock += 250;
          if (events) mount.dispatchEvent(new Event("timeupdate"));
          if (elapsed % 1000 === 0) tick();
          await settle();
        }
      },
    });
  } finally {
    session?.dispose(); mock.restoreAll();
    Object.defineProperty(globalThis, "document", { configurable: true, value: previousDocument });
    Object.defineProperty(globalThis, "AudioContext", { configurable: true, value: previousAudioContext });
  }
}
const repeated = [
  { key: "a", startAt: at(20), endAt: at(21), stream: stream("shared") },
  { key: "b", startAt: at(21), endAt: at(22), stream: stream("shared") },
  { key: "c", startAt: at(22), endAt: at(23), stream: stream("shared") },
  { key: "d", startAt: at(23), endAt: at(24), stream: stream("different") },
];
const distinct = [repeated[0], { ...repeated[1], stream: stream("second") }, { ...repeated[2], stream: stream("third") }];

test("following leaves an audible overrun after a minute and keeps following subsequent DJs", async () => {
  await runtimeFixture(distinct, async ({ session, sources, step }) => {
    await step(at(20, 59), 4000);
    session.setVolume(0.2);
    session.setMuted(true);
    await step(at(21, 1) - 1);
    assert.equal(session.state.current, "a");
    assert.equal(sources[1].gain.gain.value, 0);
    await step(at(21, 1));
    assert.equal(session.state.current, "b");
    assert.equal(sources[0].released, true);
    assert.equal(session.state.volume, 0.2);
    assert.equal(session.state.muted, true);
    await step(at(22, 1), 3500);
    assert.equal(session.state.current, "c");
    assert.equal(session.state.following, true);
    assert.equal(sources.length, 3);
    assert.equal(sources[1].released, true);
  });
});

test("a silent or intermittent incoming stream cannot take over healthy overtime audio", async () => {
  await runtimeFixture(distinct, async ({ session, step, silence }) => {
    silence(true, "second");
    await step(at(21, 6), 5500);
    assert.equal(session.state.current, "a");
    silence(false, "second");
    await step(at(21, 6), 1600);
    silence(true, "second");
    await step(at(21, 6));
    silence(false, "second");
    await step(at(21, 6), 2000);
    assert.equal(session.state.current, "a");
    await step(at(21, 6));
    assert.equal(session.state.current, "b");
  });
});

test("a late audible DJ can take over after the previous silence window has passed", async () => {
  await runtimeFixture(distinct, async ({ session, step, silence, progress }) => {
    silence();
    progress(false, "second");
    await step(at(21), 16000);
    assert.equal(session.state.current, "a");
    progress(true, "second");
    await step(at(21, 7), 3500);
    assert.equal(session.state.current, "b");
  });
});

test("manual listening and pause both prevent an overdue lineup switch", async () => {
  await runtimeFixture(distinct, async ({ session, step, sources }) => {
    await step(at(20, 59), 3500);
    session.pause();
    await step(at(21, 2), 3500);
    assert.equal(session.state.current, "a");
    assert.equal(sources[1].released, true);
    session.manual("a");
    await session.play();
    await step(at(21, 5), 3500);
    assert.equal(session.state.current, "a");
    assert.equal(session.state.following, false);
    session.live();
    await settle();
    assert.equal(session.state.current, "b");
    assert.equal(session.state.following, true);
  });
});

test("a viewer returning after a missed set can leave a failed source for the current DJ", async () => {
  await runtimeFixture(distinct, async ({ session, sources, step, progress, visibility, audioState }) => {
    await step(at(20, 58), 500);
    visibility("hidden");
    audioState("suspended");
    await step(at(21, 10), 1000);
    assert.equal(sources[1].released, true);
    progress(false);
    await step(at(22, 10), 2000);
    assert.equal(session.state.current, "a");
    audioState("running");
    visibility("visible");
    await step(at(22, 10), 8000);
    assert.equal(session.state.current, "c");
    assert.equal(session.state.following, true);
    assert.deepEqual(sources.filter(source => !source.released).map(source => source.id), ["third"]);
  });
});

test("a hidden tab starts muted preparation and follows two DJs despite one-second timers", async () => {
  await runtimeFixture(distinct, async ({ session, sources, visibility, background, silence }) => {
    visibility("hidden");
    silence(true, "second");
    await background(at(21, 1), 4000);
    assert.deepEqual(sources.map(source => source.id), ["shared", "second"]);
    assert.equal(sources[1].gain.gain.value, 0);
    assert.equal(session.state.current, "a");
    silence(false, "second");
    await background(at(21, 1), 2000);
    assert.equal(session.state.current, "a");
    await background(at(21, 1), 250);
    assert.equal(session.state.current, "b");
    assert.equal(sources[0].released, true);
    assert.equal(sources[1].gain.gain.value, 1);
    await background(at(22, 1), 3500);
    assert.equal(session.state.current, "c");
    assert.equal(sources[1].released, true);
    assert.equal(session.state.following, true);
    visibility("visible");
    assert.equal(sources.length, 3);
  });
});

test("switching tabs retains a prepared DJ and honors the original overrun boundary", async () => {
  await runtimeFixture(distinct, async ({ session, step, sources, visibility, background }) => {
    await step(at(20, 59), 3500);
    visibility("hidden");
    await background(at(21, 1) - 1, 4000);
    assert.equal(session.state.current, "a");
    assert.equal(sources[1].released, false);
    await background(at(21, 1), 250);
    assert.equal(session.state.current, "b");
    assert.equal(sources.length, 2);
  });
});

test("a visibility change keeps the prepared source but starts a new silence interval", async () => {
  await runtimeFixture(distinct, async ({ session, step, silence, sources, visibility, background }) => {
    silence();
    await step(at(20, 59), 14_500);
    visibility("hidden");
    await background(at(21), 2000);
    assert.equal(session.state.current, "a");
    assert.equal(sources[1].released, false);
    await background(at(21), 14_000);
    assert.equal(session.state.current, "b");
    assert.equal(sources.length, 2);
  });
});

test("a hidden tab accepts an in-flight connection, but never counts a suspended clock as audio", async () => {
  await runtimeFixture(distinct, async ({ session, sources, step, deferConnection, visibility, background }) => {
    const finish = deferConnection("second");
    await step(at(20, 59));
    visibility("hidden");
    finish();
    await settle();
    assert.equal(sources[1].released, false);
    await background(at(21), 1500);
    await background(at(21, 3), 8000, false);
    await background(at(21, 3), 1500);
    assert.equal(session.state.current, "a");
    await background(at(21, 3), 1000);
    assert.equal(session.state.current, "b");
  });
});

test("a hidden tab can reopen a late DJ when neither stream emits media events", async () => {
  await runtimeFixture(distinct, async ({ session, sources, step, visibility, background, progress }) => {
    await step(at(20, 30), 500);
    visibility("hidden");
    progress(false);
    progress(false, "second");
    await background(at(21), 14000, false);
    const next = () => sources.filter(s => s.id === "second");
    assert.equal(next().length, 1, "keep the cold-start allowance");
    await background(at(21), 3000, false);
    assert.equal(next()[0].released, true);
    assert.equal(next().length, 2);
    assert.equal(session.state.current, "a");
    progress(true, "second");
    await background(at(21), 6500);
    assert.equal(session.state.current, "b");
    assert.equal(next()[1].gain.gain.value, 1);
  });
});

test("a confirmed failure can hand off to a decoding but silent successor at its start", async () => {
  await runtimeFixture(distinct, async ({ session, sources, step, silence, progress, visibility, background }) => {
    silence(true, "second");
    await step(at(20, 59), 3500);
    visibility("hidden");
    progress(false);
    await background(at(21) - 1, 1000);
    assert.equal(session.state.current, "a");
    await background(at(21), 500);
    assert.equal(session.state.current, "b");
    assert.equal(sources[0].released, true);
    assert.equal(sources[1].gain.gain.value, 1);
  });
});

test("background following waits during audio suspension and respects pause and manual choice", async () => {
  await runtimeFixture(distinct, async ({ session, sources, visibility, background, audioState }) => {
    visibility("hidden");
    audioState("suspended");
    await background(at(21, 3), 5000);
    assert.equal(sources.length, 1);
    audioState("running");
    await background(at(21, 3), 1000);
    assert.equal(sources.length, 2);
    session.pause();
    await background(at(21, 3), 5000);
    assert.equal(session.state.current, "a");
    assert.equal(sources[1].released, true);
    visibility("visible");
    session.manual("a");
    await session.play();
    visibility("hidden");
    await background(at(21, 4), 5000);
    assert.equal(session.state.current, "a");
    assert.equal(session.state.following, false);
    assert.equal(sources.length, 2);
  });
});

test("a missed transition retires the expired prepared DJ before preparing the live one", async () => {
  await runtimeFixture(distinct, async ({ session, sources, step, progress }) => {
    await step(at(20, 58), 500);
    progress(false, "second");
    await step(at(21, 58), 500);
    assert.equal(sources.length, 2);
    progress(false);
    await step(at(22, 1), 8000);
    assert.equal(sources[1].released, true);
    assert.equal(sources[1].gain.gain.value, 0);
    assert.equal(session.state.current, "c");
    assert.equal(sources.find(source => source.id === "third")?.gain.gain.value, 1);
  });
});

test("an expired DJ opening late cannot reclaim a newer handoff", async () => {
  await runtimeFixture(distinct, async ({ session, sources, step, deferConnection }) => {
    const finish = deferConnection("second");
    await step(at(20, 58), 500);
    assert.deepEqual(sources.map(source => source.id), ["shared"]);
    await step(at(22, 10), 3500);
    assert.equal(session.state.current, "c");
    finish();
    await settle();
    const stale = sources.find(source => source.id === "second");
    assert.equal(stale?.released, true);
    assert.equal(stale?.plays, 0);
    assert.equal(session.state.current, "c");
    assert.deepEqual(sources.filter(source => !source.released).map(source => source.id), ["third"]);
  });
});

test("a failed reconnect cannot strand a viewer with a ready successor", async () => {
  await runtimeFixture(distinct, async ({ session, sources, step, progress, rejectConnection }) => {
    await step(at(20, 58), 1200);
    rejectConnection("shared");
    progress(false);
    await step(at(20, 59), 6000);
    assert.equal(sources[0].released, true);
    assert.equal(session.state.current, "a");
    await step(at(21), 6000);
    assert.equal(session.state.current, "b");
    assert.equal(session.state.unavailable, false);
    assert.equal(sources[1].gain.gain.value, 1);
  });
});

for (const [reason, barrier] of [
  ["unlinked", { stream: undefined }],
  ["untimed", { followingBlocked: true }],
  ["ambiguous", { startAt: at(22) }],
  ["still active", { endAt: at(22, 30) }],
] as const) {
  test(`catch-up cannot jump past a row that is ${reason}`, async () => {
    const slots = [distinct[0], { ...distinct[1], ...barrier }, distinct[2]];
    await runtimeFixture(slots, async ({ step, sources, progress }) => {
      await step(at(20, 30), 500);
      progress(false);
      await step(at(22, 10), 8000);
      assert.equal(sources.some(source => source.id === "third"), false);
    });
  });
}
test("consecutive same-source slots advance identity without a duplicate and then hand off normally", async () => {
  await runtimeFixture(repeated, async ({ session, sources, step, progress }) => {
    await step(at(20, 58));
    assert.equal(sources.length, 1);
    assert.equal(session.state.current, "a");
    await step(at(21)); assert.equal(session.state.current, "b");
    await step(at(22)); assert.equal(session.state.current, "c");
    assert.equal(sources.length, 1); assert.equal(sources[0].released, false);
    await step(at(22, 58)); assert.equal(sources.length, 2);
    assert.equal(session.state.current, "c");
    progress(false); await step(at(23), 1400);
    assert.equal(session.state.current, "d");
    assert.equal(sources[0].released, true); assert.equal(sources[1].gain.gain.value, 1);
  });
});
test("foreground catchup traverses expired consecutive same-source slots", async () => {
  await runtimeFixture(repeated, async ({ session, sources, step, visibility, audioState }) => {
    audioState("suspended");
    visibility("hidden"); await step(at(22, 30)); assert.equal(session.state.current, "a");
    audioState("running");
    visibility("visible"); await step(at(22, 30));
    assert.equal(session.state.current, "c"); assert.equal(sources.length, 1);
    await step(at(22, 58)); assert.equal(sources.length, 2);
  });
});
test("background following advances a shared source without opening another connection", async () => {
  await runtimeFixture(repeated, async ({ session, sources, visibility, background }) => {
    visibility("hidden");
    await background(at(22, 30), 2000);
    assert.equal(session.state.current, "c");
    assert.equal(sources.length, 1);
    assert.equal(sources[0].released, false);
  });
});
for (const [name, replacement] of [
  ["missing", { ...repeated[1], stream: undefined }],
  ["different expired source", { ...repeated[1], stream: stream("other") }],
  ["simultaneous start", { ...repeated[1], startAt: at(20) }],
  ["out-of-order start", { ...repeated[1], startAt: at(19) }],
] as const) test(`same-source catchup retains the ${name} barrier`, async () => {
  await runtimeFixture(repeated, async ({ session, sources, step }) => {
    session.update({ title: "Event", startAt: at(20), slots: [repeated[0], replacement, ...repeated.slice(2)] });
    await step(at(22, 30)); assert.equal(session.state.current, "a"); assert.equal(sources.length, 1);
  });
});
test("manual selection never advances a same-source logical slot", async () => {
  await runtimeFixture(repeated, async ({ session, sources, step }) => {
    session.manual("a"); await step(at(22, 30));
    assert.equal(session.state.current, "a"); assert.equal(sources.length, 1);
  });
});
test("same-source overlapping slots advance only at the later boundary", async () => {
  await runtimeFixture([repeated[0], { ...repeated[1], startAt: at(20, 30) }], async ({ session, sources, step }) => {
    await step(at(20, 59)); assert.equal(session.state.current, "a"); assert.equal(sources.length, 1);
    await step(at(21)); assert.equal(session.state.current, "b");
  });
});
test("rejected next playback retains healthy current audio and exposes one gesture retry", async () => {
  await runtimeFixture([repeated[0], { ...repeated[1], stream: stream("different") }], async ({ session, sources, step, rejectNext }) => {
    rejectNext(); await step(at(20, 58), 8000);
    assert.equal(session.state.current, "a"); assert.equal(session.state.paused, false);
    assert.equal(session.state.nextPlaybackBlocked, true);
    assert.equal(sources.length, 2); assert.equal(sources[1].plays, 1);
    assert.equal(sources[0].gain.gain.value, 1); assert.equal(sources[1].gain.gain.value, 0);
  });
});

test("viewer retry plays the retained next source, preserves current identity, then permits handoff", async () => {
  await runtimeFixture([repeated[0], { ...repeated[1], stream: stream("different") }], async ({ session, sources, step, rejectNext, allowNext, progress }) => {
    rejectNext(); await step(at(20, 58));
    assert.equal(session.state.nextPlaybackBlocked, true);
    allowNext(); session.retryNextPlayback(); await settle();
    assert.equal(session.state.nextPlaybackBlocked, false);
    assert.equal(session.state.current, "a"); assert.equal(sources.length, 2);
    assert.equal(sources[1].plays, 2); assert.equal(sources[1].gain.gain.value, 0);
    progress(false); await step(at(21), 1400);
    assert.equal(session.state.current, "b"); assert.equal(sources[1].gain.gain.value, 1);
  });
});
for (const oldAccepted of [true, false]) test(`a second gesture supersedes pending playback despite an older ${oldAccepted ? "acceptance" : "rejection"}`, async () => {
  await runtimeFixture([repeated[0], { ...repeated[1], stream: stream("different") }], async ({ session, sources, step, rejectNext, deferNext, allowNext, progress }) => {
    rejectNext(); await step(at(20, 58));
    const finishOld = deferNext(); session.retryNextPlayback();
    allowNext(); session.retryNextPlayback(); await settle();
    assert.equal(session.state.nextPlaybackBlocked, false);
    assert.equal(sources.length, 2); assert.equal(sources[1].plays, 3);
    assert.equal(sources[0].gain.gain.value, 1); assert.equal(sources[1].gain.gain.value, 0);
    finishOld(oldAccepted); await settle();
    assert.equal(session.state.nextPlaybackBlocked, false);
    progress(false); await step(at(21), 1400);
    assert.equal(session.state.current, "b"); assert.equal(sources[1].gain.gain.value, 1);
  });
});
test("an obsolete acceptance cannot clear the newer gesture's pending or blocked state", async () => {
  await runtimeFixture([repeated[0], { ...repeated[1], stream: stream("different") }], async ({ session, sources, step, rejectNext, deferNext, allowNext, silence, progress }) => {
    rejectNext(); await step(at(20, 58));
    const finishOld = deferNext(); session.retryNextPlayback();
    allowNext(); const finishLatest = deferNext(); session.retryNextPlayback();
    finishOld(true); await settle(); silence(); await step(at(20, 58), 8000);
    assert.equal(session.state.nextPlaybackBlocked, true);
    assert.equal(session.state.current, "a"); assert.equal(sources.length, 2);
    assert.equal(sources[1].gain.gain.value, 0);
    finishLatest(true); await settle(); progress(false); await step(at(21), 1400);
    assert.equal(session.state.current, "b"); assert.equal(sources[1].gain.gain.value, 1);
  });
});
for (const action of ["pause", "manual", "projection", "expiry", "dispose"] as const) {
  test(`pending rejected-source gesture cannot restore state after ${action}`, async () => {
    const slots = [repeated[0], { ...repeated[1], stream: stream("different") }];
    await runtimeFixture(slots, async ({ session, sources, step, rejectNext, deferNext }) => {
      rejectNext(); await step(at(20, 58));
      const finishFirst = deferNext(); session.retryNextPlayback();
      const finishSecond = deferNext(); session.retryNextPlayback();
      assert.equal(sources[1].plays, 3);
      if (action === "pause") session.pause();
      if (action === "manual") session.manual("a");
      if (action === "projection") session.update({ title: "Event", startAt: at(20), slots });
      if (action === "expiry") await step(at(22));
      if (action === "dispose") session.dispose();
      assert.equal(session.state.nextPlaybackBlocked, false);
      assert.equal(sources[1].released, true);
      finishSecond(false); finishFirst(true); await settle();
      assert.equal(session.state.nextPlaybackBlocked, false);
      assert.equal(session.state.current, "a"); assert.equal(sources[1].gain.gain.value, 0);
    });
  });
}
test("a repeated viewer rejection keeps the retained source and retry available", async () => {
  await runtimeFixture([repeated[0], { ...repeated[1], stream: stream("different") }], async ({ session, sources, step, rejectNext }) => {
    rejectNext(); await step(at(20, 58)); session.retryNextPlayback(); await settle();
    await step(at(20, 58), 12000);
    assert.equal(session.state.nextPlaybackBlocked, true); assert.equal(sources.length, 2);
    assert.equal(sources[1].plays, 2); assert.equal(session.state.current, "a");
  });
});
const withGap = [distinct[0], { ...distinct[1], startAt: at(21, 30) }];
test("established-session gap prepares early but waits for successor start and failure", async () => {
  await runtimeFixture(withGap, async ({ session, step, silence, progress }) => {
    silence(true, "second");
    silence(); await step(at(21, 28), 1400);
    assert.equal(session.state.current, "a");
    await step(at(21, 30), 1400); assert.equal(session.state.current, "a");
    silence(false, "second");
    progress(false); await step(at(21, 30), 1400);
    assert.equal(session.state.current, "b");
  });
});

test("a gap counts toward the broadcast overrun limit but still respects the successor start", async () => {
  await runtimeFixture(withGap, async ({ session, step }) => {
    await step(at(21, 30) - 1, 3500);
    assert.equal(session.state.current, "a");
    await step(at(21, 30));
    assert.equal(session.state.current, "b");
  });
});

test("retained viewer volume/mute do not change input silence evidence or hand off healthy audio", async () => {
  await runtimeFixture(repeated, async ({ session, sources, step }) => {
    session.setVolume(0); session.setMuted(true);
    assert.equal(session.state.volume, 0); assert.equal(session.state.muted, true);
    await step(at(21, 1), 25000);
    assert.equal(session.state.current, "b");
    assert.equal(sources.find(source => source.id === "shared")?.released, false);
    session.setMuted(false); assert.equal(session.state.volume, 0);
  });
});


test("cold initial playback may initialize for longer than the established failure interval", async () => {
  await runtimeFixture([repeated[0]], async ({ sources, step, progress }) => {
    progress(false); await step(at(20), 1800);
    assert.equal(sources.length, 1, "do not destroy initializing MSE playback after one second");
    assert.equal(sources[0].released, false);
    progress(true); await step(at(20), 400);
    assert.equal(sources.length, 1);
    progress(false); await step(at(20), 1200);
    assert.equal(sources.length, 2, "established playback still retries after one second of failure");
    assert.equal(sources[0].released, true);
  });
});
test("a valid slow-starting source is not restarted before its first decoded progress", async () => {
  await runtimeFixture([repeated[0]], async ({ session, sources, step, progress }) => {
    progress(false); await step(at(20), 7000);
    assert.equal(sources.length, 1, "keep the same initialization across a slow first keyframe");
    assert.equal(sources[0].released, false);
    progress(true); await step(at(20), 400);
    assert.equal(session.state.connected, true);
    assert.equal(sources.length, 1);
  });
});

test("a cold source that never progresses has a bounded fifteen-second retry allowance", async () => {
  await runtimeFixture([repeated[0]], async ({ session, sources, step, progress }) => {
    progress(false); await step(at(20), 14900);
    assert.equal(sources.length, 1);
    await step(at(20), 200);
    assert.equal(sources.length, 2);
    assert.equal(sources[0].released, true);
    assert.equal(session.state.initializing, false, "offline retries must not restart the initial loading presentation forever");
  });
});
test("prepared playback also receives bounded startup time without becoming ready early", async () => {
  await runtimeFixture([repeated[0], { ...repeated[1], stream: stream("different") }], async ({ session, sources, step, progress }) => {
    progress(false, "different"); await step(at(20, 58), 1900);
    assert.equal(sources.length, 2);
    assert.equal(session.state.current, "a");
    assert.equal(sources[1].gain.gain.value, 0);
    await step(at(20, 58), 13300);
    assert.equal(sources.length, 3);
    assert.equal(sources[1].released, true);
    assert.equal(session.state.current, "a");
  });
});

for (const mode of ["failure", "silence"] as const) test(`brief evidence does not promote a prepared next source on current ${mode}`, async () => {
  await runtimeFixture([repeated[0], { ...repeated[1], stream: stream("different") }], async ({ session, sources, step, progress, silence }) => {
    await step(at(20, 58), 400);
    if (mode === "failure") progress(false); else silence();
    await step(at(20, 58), 1800);
    assert.equal(session.state.current, "a");
    assert.equal(sources.find(source => source.id === "different")?.gain.gain.value, 0);
  });
});
test("less than fifteen seconds of silence retains current playback", async () => {
  await runtimeFixture([repeated[0], { ...repeated[1], stream: stream("different") }], async ({ session, step, silence }) => {
    await step(at(20, 58), 400); silence(); await step(at(21), 10000);
    assert.equal(session.state.current, "a");
  });
});
test("confirmed established failure promotes a decoded next source only at the boundary", async () => {
  await runtimeFixture([repeated[0], { ...repeated[1], stream: stream("different") }], async ({ session, step, progress }) => {
    await step(at(20, 58), 400); progress(false);
    await step(at(21), 900); assert.equal(session.state.current, "a");
    await step(at(21), 300); assert.equal(session.state.current, "b");
  });
});
test("manual early selection remains deliberate and suspends automatic following", async () => {
  await runtimeFixture([repeated[0], { ...repeated[1], stream: stream("different") }], async ({ session, step }) => {
    session.manual("b"); await step(at(20), 400);
    assert.equal(session.state.current, "b"); assert.equal(session.state.following, false);
  });
});

test("post-boundary failure cannot promote a successor without decoded readiness", async () => {
  await runtimeFixture([repeated[0], { ...repeated[1], stream: stream("different") }], async ({ session, sources, step, progress }) => {
    progress(false, "different"); await step(at(20, 58), 400);
    progress(false); await step(at(21), 1800);
    assert.equal(session.state.current, "a");
    assert.equal(sources.find(source => source.id === "different")?.gain.gain.value, 0);
  });
});
test("confirmed outage status remains visible through a cold reconnect until decoded recovery", async () => {
  await runtimeFixture([repeated[0]], async ({ session, sources, step, progress }) => {
    await step(at(20), 400); progress(false); await step(at(20), 1200);
    assert.equal(sources.length, 2);
    assert.equal(session.state.unavailable, true);
    await step(at(20), 400);
    assert.equal(session.state.unavailable, true, "retry initialization is not recovered media");
    progress(true); await step(at(20), 400);
    assert.equal(session.state.unavailable, false);
  });
});

test("client silence advances after fifteen seconds near the set end", async () => {
  await runtimeFixture([repeated[0], { ...repeated[1], stream: stream("different") }], async ({ session, step, silence }) => {
    await step(at(20, 56), 400); silence();
    await step(at(20, 56), 14900); assert.equal(session.state.current, "a");
    await step(at(20, 56), 300); assert.equal(session.state.current, "b");
  });
});
test("client silence does not advance outside the five-minute end window", async () => {
  await runtimeFixture([repeated[0], { ...repeated[1], stream: stream("different") }], async ({ session, step, silence }) => {
    // Early preparation cannot begin before the window. Two silent feeds
    // cannot trigger a late switch even after the overrun limit.
    silence(true, "different");
    silence(); await step(at(20, 54), 16000); assert.equal(session.state.current, "a");
    await step(at(21, 6), 16000); assert.equal(session.state.current, "a");
  });
});


test("audible input resets the continuous silence interval even with viewer output muted", async () => {
  await runtimeFixture([repeated[0], { ...repeated[1], stream: stream("different") }], async ({ session, step, silence }) => {
    await step(at(20, 56), 400); session.setMuted(true); session.setVolume(0);
    silence(); await step(at(20, 56), 14000);
    silence(false); await step(at(20, 56), 100);
    silence(); await step(at(20, 56), 14900); assert.equal(session.state.current, "a");
    await step(at(20, 56), 300); assert.equal(session.state.current, "b");
  });
});

test("untimed canonical barriers prevent preparation and identity catchup", async () => {
  await runtimeFixture([{ ...repeated[0], endAt: undefined, followingBlocked: true }, repeated[1]], async ({ session, sources, step, silence }) => {
    silence(); await step(at(21), 16000);
    assert.equal(session.state.current, "a"); assert.equal(sources.length, 1);
  });
});


test("a cold source reports unavailable at five seconds without restarting before fifteen", async () => {
  await runtimeFixture([repeated[0]], async ({ session, sources, step, progress }) => {
    progress(false); await step(at(20), 5100);
    assert.equal(session.state.unavailable, true);
    assert.equal(session.state.initializing, true);
    assert.equal(sources.length, 1);
  });
});

test("a reconnecting cold current source does not hold a ready boundary handoff for fifteen seconds", async () => {
  await runtimeFixture([repeated[0], { ...repeated[1], stream: stream("different") }], async ({ session, sources, step, progress }) => {
    progress(false, "different"); await step(at(20, 58), 400);
    progress(false); await step(at(20, 59), 1200);
    assert.equal(sources.filter(source => source.id === "shared").length, 2);
    progress(true, "different"); await step(at(21), 6000);
    assert.equal(session.state.current, "b");
  });
});

test("initial ambiguous timing requires selection until a playable source is chosen", async () => {
  await runtimeFixture([repeated[0], { ...repeated[1], startAt: at(20) }], async ({ session, sources }) => {
    assert.equal(session.state.current, undefined);
    assert.equal(session.state.selectionRequired, true);
    assert.equal(sources.length, 0);
    session.manual("a"); await settle();
    assert.equal(session.state.selectionRequired, false);
    assert.equal(session.state.current, "a");
  });
});

test("revoking a selected row keeps stopped-session recovery distinct from initial selection", async () => {
  await runtimeFixture([repeated[0]], async ({ session }) => {
    session.update({ title: "Event", startAt: at(20), slots: [{ ...repeated[0], stream: stream("replacement") }] });
    assert.equal(session.state.current, undefined);
    assert.equal(session.state.paused, true);
    assert.equal(session.state.unavailable, true);
    assert.equal(session.state.selectionRequired, false);
  });
});

test("returning a started viewer to an authored gap retains unavailable-session controls", async () => {
  await runtimeFixture([repeated[0], repeated[2]], async ({ session, step }) => {
    await step(at(21, 30));
    session.live(); await settle();
    assert.equal(session.state.current, undefined);
    assert.equal(session.state.unavailable, true);
    assert.equal(session.state.selectionRequired, false);
  });
});

test("returning to the page resumes suspended audio without reconnecting or undoing Pause", async () => {
  const originalDocument = globalThis.document, originalContext = globalThis.AudioContext;
  const handlers = new Map<string, () => void>();
  let resumes = 0, connections = 0, mediaPlays = 0, finish: (() => void) | undefined;
  let clock = 0, tick = () => {}, deferMedia = false, finishMedia = () => {};
  const media = { hidden: false, paused: false };
  const document = { visibilityState: "visible", addEventListener(name: string, callback: () => void) { handlers.set(name, callback); }, removeEventListener(name: string) { handlers.delete(name); } };
  class Context {
    static current: Context;
    state = "running"; destination = {};
    constructor() { Context.current = this; }
    createGain() { return { gain: { value: 1 }, connect() {} }; }
    addEventListener() {} removeEventListener() {}
    async resume() { resumes++; if (this.state !== "running") await new Promise<void>(resolve => { finish = () => { this.state = "running"; resolve(); }; }); }
    async close() {}
  }
  let session: EventLineupSession | undefined;
  try {
    Object.defineProperty(globalThis, "document", { configurable: true, value: document });
    Object.defineProperty(globalThis, "AudioContext", { configurable: true, value: Context });
    mock.method(Date, "now", () => at(20));
    mock.method(performance, "now", () => clock);
    mock.method(globalThis, "setInterval", (callback: () => void) => { tick = callback; return 1; }); mock.method(globalThis, "clearInterval", () => {});
    session = new EventLineupSession({ title: "Event", startAt: at(20), slots: [{ key: "a", startAt: at(20), endAt: at(21), stream: stream("a") }] }, { append() {} } as unknown as HTMLElement, () => {}, async () => {
      connections++;
      return { video: media, gain: { gain: { value: 1 } }, async play() { mediaPlays++; if (deferMedia) await new Promise<void>(resolve => { finishMedia = resolve; }); media.paused = false; return true; }, pause() {}, release() {}, ready() { return true; }, sample(observedAt: number) { return { observedAt, dbfs: 0, progressing: !media.paused, analysisActive: true, paused: false, disconnected: false }; } } as unknown as ObservedVrcdnSource;
    });
    await session.play(); await settle();
    tick(); clock = 100; tick();
    Context.current.state = "suspended";
    media.paused = true;
    handlers.get("visibilitychange")!(); handlers.get("visibilitychange")!();
    assert.equal(resumes, 2, "one initial resume and one restoration, without duplicate in-flight work");
    deferMedia = true; finish!(); await settle();
    for (let i = 0; i < 20; i++) { clock += 100; tick(); await settle(); }
    assert.equal(connections, 1, "the failure watchdog cannot tear down an in-flight foreground resume");
    assert.equal(session.state.unavailable, false);
    deferMedia = false; finishMedia(); await settle();
    assert.equal(connections, 1); assert.equal(session.state.paused, false); assert.equal(mediaPlays, 2);
    media.paused = true; handlers.get("visibilitychange")!(); await settle();
    assert.equal(connections, 1); assert.equal(mediaPlays, 3, "a browser-paused element resumes even when its audio context stayed running");
    media.paused = true; Context.current.state = "suspended"; handlers.get("visibilitychange")!();
    document.visibilityState = "hidden"; handlers.get("visibilitychange")!(); finish!(); await settle();
    assert.equal(session.state.paused, false); assert.equal(session.state.playbackBlocked, false);
    assert.equal(mediaPlays, 3, "a stale resume cannot play media after the page is hidden again");
    document.visibilityState = "visible"; handlers.get("visibilitychange")!(); await settle();
    assert.equal(mediaPlays, 4); assert.equal(connections, 1);
    Context.current.state = "suspended"; handlers.get("visibilitychange")!();
    session.pause(); finish!(); await settle();
    assert.equal(session.state.paused, true);
    session.dispose(); session = undefined;
    assert.equal(handlers.has("visibilitychange"), false);
  } finally { session?.dispose(); mock.restoreAll(); Object.defineProperty(globalThis, "document", { configurable: true, value: originalDocument }); Object.defineProperty(globalThis, "AudioContext", { configurable: true, value: originalContext }); }
});

async function withRestorationSession(
  Context: new () => unknown,
  createSource: NonNullable<ConstructorParameters<typeof EventLineupSession>[3]>,
  check: (session: EventLineupSession, visibility: () => void) => Promise<void>,
) {
  const before = { document: globalThis.document, context: globalThis.AudioContext };
  let visibility = () => {};
  let session: EventLineupSession | undefined;
  try {
    Object.defineProperty(globalThis, "document", {
      configurable: true,
      value: {
        visibilityState: "visible",
        addEventListener(_name: string, callback: () => void) { visibility = callback; },
        removeEventListener() {},
      },
    });
    Object.defineProperty(globalThis, "AudioContext", { configurable: true, value: Context });
    mock.method(Date, "now", () => at(20));
    mock.method(globalThis, "setInterval", () => 1);
    mock.method(globalThis, "clearInterval", () => {});
    session = new EventLineupSession(
      { title: "Event", startAt: at(20), slots: [{ key: "a", startAt: at(20), endAt: at(21), stream: stream("a") }] },
      { append() {} } as unknown as HTMLElement,
      () => {},
      createSource,
    );
    await check(session, () => visibility());
  } finally {
    session?.dispose();
    mock.restoreAll();
    Object.defineProperty(globalThis, "document", { configurable: true, value: before.document });
    Object.defineProperty(globalThis, "AudioContext", { configurable: true, value: before.context });
  }
}

test("blocked audio restoration discards a connection that is still initializing", async () => {
  let finish!: (source: ObservedVrcdnSource) => void;
  let plays = 0, released = 0, resumes = 0;
  class Context {
    static current: Context;
    state = "running"; destination = {};
    constructor() { Context.current = this; }
    createGain() { return { gain: { value: 1 }, connect() {} }; }
    addEventListener() {} removeEventListener() {} async close() {}
    async resume() { if (++resumes > 1) this.state = "suspended"; }
  }
  await withRestorationSession(Context, () => new Promise(resolve => { finish = resolve; }), async (session, visibility) => {
    await session.play();
    // The real browser changes context state independently while the module loads.
    Context.current.state = "suspended";
    visibility(); await settle();
    assert.equal(session.state.paused, true); assert.equal(session.state.playbackBlocked, true);
    finish({ video: { hidden: false }, gain: { gain: { value: 0 } }, async play() { plays++; return true; }, release() { released++; } } as unknown as ObservedVrcdnSource);
    await settle(); assert.equal(plays, 0); assert.equal(released, 1);
  });
});

test("foreground restoration supersedes a pending source play without falsely blocking audible playback", async () => {
  let finishFirst!: () => void, calls = 0, generation = 0;
  const media = { hidden: false, paused: true };
  class Context {
    static current: Context; state = "running"; destination = {};
    constructor() { Context.current = this; }
    createGain() { return { gain: { value: 1 }, connect() {} }; }
    addEventListener() {} removeEventListener() {} async close() {}
    async resume() { this.state = "running"; }
  }
  await withRestorationSession(Context, async () => ({
      video: media, gain: { gain: { value: 1 } }, pause() { generation++; media.paused = true; }, release() {}, ready() { return !media.paused; },
      async play() { const own = ++generation; if (++calls === 1) await new Promise<void>(resolve => { finishFirst = resolve; }); if (own !== generation) return false; media.paused = false; return true; },
      sample(observedAt: number) { return { observedAt, dbfs: 0, progressing: !media.paused, analysisActive: true, paused: media.paused, disconnected: false }; },
  } as unknown as ObservedVrcdnSource), async (session, visibility) => {
    await session.play(); await settle(); assert.equal(calls, 1);
    Context.current.state = "suspended"; visibility(); await settle(); assert.equal(calls, 2);
    finishFirst(); await settle();
    assert.equal(media.paused, false); assert.equal(session.state.paused, false); assert.equal(session.state.playbackBlocked, false);
  });
});

test("a never-settling foreground resume times out and a later Play can recover", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let calls = 0;
  class Context {
    static current: Context;
    state = "running"; destination = {};
    constructor() { Context.current = this; }
    createGain() { return { gain: { value: 1 }, connect() {} }; }
    addEventListener() {} removeEventListener() {} async close() {}
    resume() { if (++calls === 2) return new Promise<void>(() => {}); this.state = "running"; return Promise.resolve(); }
  }
  await withRestorationSession(Context, () => new Promise(() => {}), async (session, visibility) => {
    await session.play(); Context.current.state = "suspended"; visibility(); await settle();
    t.mock.timers.tick(10000); await settle();
    assert.equal(session.state.paused, true); assert.equal(session.state.playbackBlocked, true);
    await session.play(); Context.current.state = "suspended"; visibility(); await settle();
    assert.equal(calls, 4); assert.equal(Context.current.state, "running"); assert.equal(session.state.paused, false);
  });
});
