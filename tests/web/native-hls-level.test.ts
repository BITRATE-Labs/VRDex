import assert from "node:assert/strict";
import { test } from "node:test";
import { createHlsMeter, currentHlsLevel } from "../../apps/web/src/lib/native-hls-level";

function cue(startTime: number, data: unknown, key = "X-VRDEX-RMS-V1") {
  return { startTime, endTime: startTime + 1, value: { key, data } };
}

test("HLS reads the playing bin when active cues lag, ignoring unrelated or future metadata", () => {
  const old = cue(0, "2:" + "00".repeat(10));
  const playing = cue(1, "2:3c64" + "ff".repeat(8));
  const future = cue(2, "2:" + "78".repeat(10));
  const captions = { kind: "captions", mode: "disabled", activeCues: [future] };
  const track = { kind: "metadata", mode: "disabled", activeCues: [old], cues: [old, playing, future] };
  const read = (currentTime: number) => currentHlsLevel({ currentTime, textTracks: [captions, track] } as unknown as HTMLMediaElement);
  assert.deepEqual(read(0.99), { epoch: 2, dbfs: -120 });
  assert.deepEqual(read(1), { epoch: 2, dbfs: -60 });
  assert.deepEqual(read(1.15), { epoch: 2, dbfs: -20 });
  assert.equal(read(1.35), undefined);
  assert.equal(read(3), undefined);
  assert.equal(captions.mode, "disabled");
  assert.equal(track.mode, "hidden");
  track.activeCues = [cue(1, "1:" + "78".repeat(10), "X-OTHER")];
  track.cues = [old, future];
  assert.equal(read(1.15), undefined);
});

test("a malformed, short or foreign cue cannot supply silence or audible playback", () => {
  for (const data of [undefined, "0:00", "3:00", "2:777777", new Uint8Array(20)]) {
    const track = { kind: "metadata", mode: "hidden", activeCues: [cue(1, data)] };
    assert.equal(currentHlsLevel({ currentTime: 1.1, textTracks: [track] } as unknown as HTMLMediaElement), undefined);
  }
});

test("buffered HLS keeps the exact playing bins as the live window slides past them", () => {
  const first = cue(0, "1:0064" + "ff".repeat(8));
  const second = cue(1, "1:" + "3c".repeat(10));
  const third = cue(2, "1:" + "00".repeat(10));
  const track = { kind: "metadata", mode: "hidden", activeCues: [], cues: [first, second] };
  const media = { currentTime: 0.01, textTracks: [track] } as unknown as HTMLMediaElement;
  const meter = createHlsMeter();
  assert.equal(meter(media, 0.01, true), -120);
  track.cues = [second, third];
  media.currentTime = 0.15;
  assert.equal(meter(media, 0.14, true), -20);
  media.currentTime = 0.25;
  assert.equal(meter(media, 0.1, true), undefined, "unknown bins stay unknown");
  track.cues = [third, cue(3, "1:" + "00".repeat(10))];
  for (const time of [0.55, 0.85, 1.15]) {
    media.currentTime = time;
    const level = meter(media, 0.3, true);
    assert.equal(level, time < 1 ? undefined : -60);
  }
});

test("a reset, a gap in the advertised window or a seek cannot reuse an evicted cue", () => {
  for (const change of ["reset", "gap", "seek"]) {
    const a = cue(0, "1:" + "64".repeat(10));
    const b = cue(1, "1:" + "3c".repeat(10));
    const c = cue(2, "1:" + "00".repeat(10));
    const track = { kind: "metadata", mode: "hidden", activeCues: [], cues: [a, b, c] };
    const media = { currentTime: change === "gap" ? 1.1 : 0.1, seeking: false, textTracks: [track] };
    const meter = createHlsMeter();
    const sample = () => meter(media as unknown as HTMLMediaElement, 0.1, true);
    assert.equal(sample(), change === "gap" ? -60 : -20);
    if (change === "seek") {
      media.seeking = true;
      assert.equal(sample(), undefined);
      media.seeking = false;
    }
    track.cues = [b, c];
    if (change === "reset") track.cues = [cue(1, "2:" + "64".repeat(10))];
    if (change === "gap") track.cues = [a, c];
    media.currentTime += 0.1;
    assert.equal(sample(), undefined, change);
  }
});

test("a lagging player retains at most 32 audio ranges per track", () => {
  const rows = Array.from({ length: 33 }, (_, i) => cue(i, "1:" + "64".repeat(10)));
  const track = { kind: "metadata", mode: "hidden", cues: rows.slice(0, 2) };
  const media = { currentTime: 0, textTracks: [track] } as unknown as HTMLMediaElement;
  const meter = createHlsMeter();
  for (let i = 0; i < rows.length - 1; i++) {
    media.currentTime += 0.01;
    track.cues = rows.slice(i, i + 2);
    assert.equal(meter(media, 0.01, true), i < 31 ? -20 : undefined);
  }
});
