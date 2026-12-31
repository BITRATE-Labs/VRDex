import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { PlaybackMedia, readyGrant } from "./_playbackFixture";
import { createNativeHlsAdapter } from "../../apps/web/src/lib/native-hls-adapter";
const grant = readyGrant();

class Media extends PlaybackMedia {
  removed = false;
  plays = 0;

  override play() {
    this.plays++;
    return super.play();
  }

  override remove() {
    this.removed = true;
  }
}
function dom() {
  const before = globalThis.document;
  const nodes: Media[] = [];
  let exits = 0;
  const doc = {
    pictureInPictureElement: null as Media | null,
    async exitPictureInPicture() {
      exits++;
      doc.pictureInPictureElement = null;
    },
    createElement() {
      const node = new Media();
      nodes.push(node);
      return node;
    },
  };
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: doc,
  });
  return {
    nodes,
    doc,
    get exits() {
      return exits;
    },
    mount: { append() {} } as unknown as HTMLElement,
    restore() {
      Object.defineProperty(globalThis, "document", {
        configurable: true,
        value: before,
      });
    },
  };
}

async function withVideoAdapter(
  run: (
    f: ReturnType<typeof dom>,
    adapter: ReturnType<typeof createNativeHlsAdapter>,
    states: string[],
  ) => Promise<void>,
) {
  const f = dom();
  const states: string[] = [];
  try {
    const adapter = createNativeHlsAdapter({
      grant,
      mode: "video",
      mount: f.mount,
      notify(state) {
        if (state.status) states.push(state.status);
      },
    });
    await run(f, adapter, states);
  } finally {
    f.restore();
  }
}

function deferPlay(video: Media) {
  let settle = () => {};
  video.play = () =>
    new Promise<void>((resolve) => {
      settle = () => {
        video.paused = false;
        video.dispatchEvent(new Event("playing"));
        resolve();
      };
    });
  return () => settle();
}

test("native mode switch pauses old source, retains nodes and grant, and paused stays paused", () =>
  withVideoAdapter(async (f, adapter) => {
    assert.equal(adapter.supportsAudioOnly, true);
    assert.equal(f.nodes.filter((n) => n.src).length, 0);
    await adapter.play();
    assert.equal(f.nodes[0].src, grant.videoPlaylist);
    await adapter.setMode!("audio");
    assert.equal(f.nodes[0].paused, true);
    assert.equal(f.nodes[1].src, grant.audioPlaylist);
    assert.equal(f.nodes[1].paused, false);
    adapter.pause();
    await adapter.setMode!("video");
    assert.equal(
      f.nodes.every((n) => n.paused),
      true,
    );
    assert.equal(f.nodes.length, 2);
    adapter.dispose();
    assert.equal(
      f.nodes.every((n) => n.removed),
      true,
    );
  }),
);
test("audio closes PiP and returning video never opens PiP", () =>
  withVideoAdapter(async (f, adapter) => {
    await adapter.play();
    f.doc.pictureInPictureElement = f.nodes[0];
    await adapter.setMode!("audio");
    await adapter.setMode!("video");
    assert.equal(f.exits, 1);
    adapter.dispose();
  }),
);
test("late play completion cannot override pause or mode selection", () =>
  withVideoAdapter(async (f, adapter) => {
    const settle = deferPlay(f.nodes[0]);
    const pending = adapter.play();
    await Promise.resolve();
    adapter.pause();
    settle();
    assert.equal(await pending, false);
    assert.equal(f.nodes[0].paused, true);
    adapter.dispose();
  }),
);
test("hardware-only volume is never written and rejected startup remains blocked", async () => {
  const f = dom();
  try {
    const adapter = createNativeHlsAdapter({
      grant,
      mode: "video",
      mount: f.mount,
      notify() {},
      hardwareVolume: true,
    });
    for (const node of f.nodes)
      Object.defineProperty(node, "volume", {
        get: () => 1,
        set: () => {
          throw Error("hardware volume");
        },
      });
    adapter.setVolume(0.2);
    f.nodes[0].play = async () => {
      throw Error("NotAllowedError");
    };
    assert.equal(await adapter.play(), false);
    adapter.dispose();
  } finally {
    f.restore();
  }
});
test("selecting audio unloads the old video playlist instead of fetching both renditions", () =>
  withVideoAdapter(async (f, adapter) => {
    await adapter.play();
    await adapter.setMode!("audio");
    assert.equal(f.nodes[0].src, "");
    assert.equal(f.nodes.filter((node) => node.src).length, 1);
    adapter.dispose();
  }),
);
test("native controls pause stays paused when selecting a new mode", () =>
  withVideoAdapter(async (f, adapter) => {
    await adapter.play();
    f.nodes[0].pause();
    await adapter.setMode!("audio");
    assert.equal(f.nodes[1].plays, 0);
    adapter.dispose();
  }),
);
function exposeMseWithoutCues(t: TestContext) {
  for (const key of ["MediaSource", "DataCue", "WebKitDataCue"]) {
    const before = Object.getOwnPropertyDescriptor(globalThis, key);
    t.after(() => {
      if (before) Object.defineProperty(globalThis, key, before);
      else Reflect.deleteProperty(globalThis, key);
    });
    Reflect.deleteProperty(globalThis, key);
  }
  Object.defineProperty(globalThis, "MediaSource", { configurable: true, value: class {} });
}

test("lineup keeps native HLS with DataCue and falls back to native if MSE cannot load", async t => {
  exposeMseWithoutCues(t);
  const f = dom();
  let loads = 0;
  const make = (lineup: boolean) => createNativeHlsAdapter({
    grant, mode: "audio", mount: f.mount, notify() {}, lineup,
    loadHls: async () => { loads++; throw Error("MSE module unavailable"); },
  });
  try {
    for (const cue of ["DataCue", "WebKitDataCue"]) {
      Object.defineProperty(globalThis, cue, { configurable: true, value: class {} });
      const native = make(true);
      assert.equal(await native.play(), true);
      assert.equal(native.media.src, grant.audioPlaylist);
      native.dispose();
      Reflect.deleteProperty(globalThis, cue);
    }
    const direct = make(false);
    assert.equal(await direct.play(), true);
    assert.equal(loads, 0, "other relay playback keeps native-first selection");
    direct.dispose();
    const fallback = make(true);
    assert.equal(await fallback.play(), true);
    assert.equal(loads, 1);
    assert.equal(fallback.media.src, grant.audioPlaylist);
    fallback.dispose();
  } finally {
    f.restore();
  }
});

test("lineup retains native HLS for both renditions when hls.js rejects MSE support", async t => {
  exposeMseWithoutCues(t);
  const f = dom();
  t.after(() => f.restore());
  const isSupported = t.mock.fn(() => false);
  const adapter = createNativeHlsAdapter({
    grant, mode: "video", mount: f.mount, notify() {}, lineup: true,
    loadHls: async () => ({ default: { isSupported } }) as unknown as typeof import("hls.js"),
  });
  t.after(() => adapter.dispose());
  assert.equal(await adapter.play(), true);
  assert.equal(adapter.media.src, grant.videoPlaylist);
  assert.equal(await adapter.setMode("audio"), true);
  assert.equal(adapter.media.src, grant.audioPlaylist);
  assert.equal(isSupported.mock.callCount(), 2);
});

async function checkMseRenditions(options: { lineup: boolean; nativeHls: boolean }) {
  const f = dom();
  const sources: string[] = [];
  let destroyed = 0,
    starts = 0;
  const configs: Array<{playlistLoadPolicy:{default:{errorRetry:{maxNumRetry:number;retryDelayMs:number}}}}> = [];
  class Hls {
    static DefaultConfig = {playlistLoadPolicy:{default:{}}};
    constructor(config: typeof configs[number]) { configs.push(config); }
    static Events = { ERROR: "error" };
    static isSupported() {
      return true;
    }
    on() {}
    loadSource(src: string) {
      sources.push(src);
    }
    attachMedia() {}
    startLoad() {
      starts++;
    }
    stopLoad() {}
    destroy() {
      destroyed++;
    }
  }
  try {
    const adapter = createNativeHlsAdapter({
      grant,
      mode: "video",
      mount: f.mount,
      notify() {},
      lineup: options.lineup,
      loadHls: async () =>
        ({ default: Hls }) as unknown as typeof import("hls.js"),
    });
    for (const node of f.nodes) node.canPlayType = () => options.nativeHls ? "probably" : "";
    assert.equal(await adapter.play(), true);
    assert.equal(await adapter.setMode("audio"), true);
    assert.deepEqual(sources, [grant.videoPlaylist, grant.audioPlaylist]);
    assert.equal(starts, 2);
    const retry = configs[0].playlistLoadPolicy.default.errorRetry;
    assert.equal(retry.maxNumRetry * retry.retryDelayMs, 30000);
    assert.equal(destroyed, 1);
    adapter.dispose();
    assert.equal(destroyed, 2);
  } finally {
    f.restore();
  }
}

test("desktop MSE attaches HLS only when native capability is absent and destroys inactive rendition", () =>
  checkMseRenditions({ lineup: false, nativeHls: false }),
);

test("lineup uses supported hls.js for video and audio when native HLS lacks timed cue APIs", async t => {
  exposeMseWithoutCues(t);
  await checkMseRenditions({ lineup: true, nativeHls: true });
});
test("rapid toggle rejects a late old-mode play event while the new mode remains audible", () =>
  withVideoAdapter(async (f, adapter) => {
    const settle = deferPlay(f.nodes[0]);
    const first = adapter.play();
    await adapter.setMode!("audio");
    settle();
    assert.equal(await first, false);
    assert.equal(f.nodes[0].paused, true);
    assert.equal(f.nodes[1].paused, false);
    adapter.dispose();
  }),
);

test("queued playing event cannot report playback while the selected element is already paused", () =>
  withVideoAdapter(async (f, adapter, states) => {
    await adapter.play();
    states.length = 0;
    f.nodes[0].paused = true;
    f.nodes[0].dispatchEvent(new Event("playing"));
    assert.equal(states.includes("playing"), false);
    adapter.dispose();
  }),
);
test("genuine native play event resumes after native pause while a late playing event alone stays fenced", () =>
  withVideoAdapter(async (f, adapter, states) => {
    await adapter.play();
    adapter.pause();
    f.nodes[0].paused = false;
    f.nodes[0].dispatchEvent(new Event("playing"));
    assert.equal(f.nodes[0].paused, true);
    states.length = 0;
    f.nodes[0].paused = false;
    f.nodes[0].dispatchEvent(new Event("play"));
    f.nodes[0].dispatchEvent(new Event("playing"));
    assert.equal(f.nodes[0].paused, false);
    assert.deepEqual(states, ["playing"]);
    adapter.dispose();
  }),
);
