import assert from "node:assert/strict";
import { test } from "node:test";
import { encodeAudioLevel, readAudioLevel, validAudioLevels } from "../src/audio-levels";
import { SegmentSchema, type RenditionSnapshot } from "../src/contracts";
import { renderPlaylist } from "../src/gateway/playlist";
import { RelayAudioMeter } from "../src/worker/audio-meter";
import { audioLevelsEnabled } from "../src/worker/deployment";

function windowAt(sequence = 10): RenditionSnapshot {
  return {
    epoch: 2, streamKey: "vrcdn/Alpha/1", rendition: "audio", sequence,
    generatedAt: 5000, targetDurationSeconds: 2, discontinuitySequence: 1,
    segments: [{
      sequence, objectKey: `audio-${sequence}.ts`, durationSeconds: 0.4,
      programDateTime: 1000 + (sequence - 10) * 400, discontinuity: sequence === 10,
    }],
  };
}
function frame(index: number, level: string) {
  return `frame:${index}    pts:${48_000 + index * 4800}    pts_time:1\r\nlavfi.astats.Overall.RMS_level=${level}\n`;
}

test("metered worker snapshots require an explicit reader rollout opt-in", () => {
  for (const value of [undefined, "", "false", "1", "TRUE", "true "]) {
    assert.equal(audioLevelsEnabled({ MEDIA_RELAY_AUDIO_LEVELS: value }), false);
  }
  assert.equal(audioLevelsEnabled({ MEDIA_RELAY_AUDIO_LEVELS: "true" }), true);
});

test("the relay meter preserves silence, thresholds and unknowns on the playback timeline", () => {
  for (const [input, expected] of [[-Infinity, -120], [-90.1, -91], [-90, -90], [-60.1, -61], [-60, -60], [3, 0]]) {
    assert.deepEqual(readAudioLevel(`4:${encodeAudioLevel(input)}`, 0, 0.1), { epoch: 4, dbfs: expected });
  }
  const packet = "4:0078ff3c";
  assert.equal(readAudioLevel(packet, 0.1, 0.4)?.dbfs, 0);
  assert.equal(readAudioLevel(packet, 0.2, 0.4), undefined);
  assert.equal(readAudioLevel(packet, 0.401, 0.402)?.dbfs, -60);
  for (const offset of [-0.1, 0.4, Infinity, NaN]) assert.equal(readAudioLevel(packet, offset, 0.4), undefined);
  for (const invalid of [null, 1, {}, "4:fe", "4:79", "00:00", "10", "4:0", "4:00\n", "4:0000"]) {
    assert.equal(readAudioLevel(invalid, 0, 0.1), undefined);
  }
  assert.equal(validAudioLevels("00".repeat(601), 60.1), false);
});

const firstSegment = {
  openingSequence: 10, audioPts: 1.5, videoPts: 1.4,
  readOpeningAudioPts: async () => assert.fail("the opening segment was already inspected"),
};

test("split lines, missing timestamps, delayed stdout and an offset video start preserve alignment", async () => {
  const meter = new RelayAudioMeter();
  const audio = windowAt(), video = { ...windowAt(), rendition: "video" as const };
  await meter.anchor(audio, firstSegment);
  await meter.anchor(video, firstSegment);
  const data = frame(0, "-inf") + frame(1, "-20.0") + frame(2, "nan") + frame(3, "-60.0");
  for (let i = 0; i < data.length; i += 11) meter.push(data.slice(i, i + 11));
  meter.attach(audio);
  assert.equal(audio.segments[0]?.audioLevels, "0064ff3c");
  meter.attach(video);
  assert.equal(video.segments[0]?.audioLevels, "ff0064ff");
  const next = windowAt(11);
  meter.attach(next);
  assert.equal(next.segments[0]?.audioLevels, undefined);
  meter.push(frame(4, "-120") + frame(6, "-30") + frame(7, "-10"));
  meter.attach(next);
  assert.equal(next.segments[0]?.audioLevels, "00ff5a6e");
  meter.push(frame(5, "-5"));
  const repeated = windowAt(11);
  meter.attach(repeated);
  assert.deepEqual(repeated, next, "published ranges must remain immutable");
  const restart = new RelayAudioMeter();
  restart.push(frame(1, "-inf") + frame(9, "-inf"));
  const unanchored = windowAt();
  await restart.anchor(unanchored, firstSegment);
  restart.attach(unanchored);
  assert.equal(unanchored.segments[0]?.audioLevels, undefined);
});

test("a late first scan recovers the original audio clock on each rolling rendition", async () => {
  const meter = new RelayAudioMeter();
  for (let n = 0; n < 14; ++n) meter.push(frame(n, n < 8 ? "-inf" : "-20"));
  for (const rendition of ["audio", "video"] as const) {
    const late = { ...windowAt(12), rendition };
    let reads = 0;
    const timing = {
      openingSequence: 10, audioPts: 2.3, videoPts: 2.2,
      readOpeningAudioPts: async () => { reads++; return 1.5; },
    };
    assert.equal(await meter.anchor(late, timing), true);
    meter.attach(late);
    assert.equal(late.segments[0]?.audioLevels, rendition === "audio" ? "64646464" : "00646464");
    assert.equal(await meter.anchor({ ...windowAt(13), rendition }, timing), true);
    assert.equal(reads, 1);
  }
  const unavailable = new RelayAudioMeter();
  const late = windowAt(12);
  assert.equal(await unavailable.anchor(late, { ...firstSegment, readOpeningAudioPts: async () => NaN }), false);
  unavailable.attach(late);
  assert.equal(late.segments[0]?.audioLevels, undefined);
});

test("a transient opening probe failure recovers without blocking or shifting later windows", async () => {
  const meter = new RelayAudioMeter();
  for (let n = 0; n < 16; ++n) meter.push(frame(n, n < 12 ? "-inf" : "-20"));
  let reads = 0;
  let resolve!: (pts: number) => void;
  const late = windowAt(12);
  assert.equal(await meter.anchor(late, {
    openingSequence: 10, audioPts: 2.3,
    readOpeningAudioPts: async () => {
      if (++reads === 1) throw new Error("probe timed out");
      return new Promise<number>(done => { resolve = done; });
    },
  }), false);
  assert.equal(meter.retainedOpening("audio"), 10);
  assert.equal(meter.retainedOpening("video"), undefined);
  meter.afterPublish("audio");
  meter.afterPublish("audio");
  assert.equal(reads, 2, "only one recovery probe at a time");
  meter.attach(late);
  assert.equal(late.segments[0]?.audioLevels, undefined);
  resolve(1.5);
  await meter.drain();
  assert.equal(meter.retainedOpening("audio"), undefined);
  const later = windowAt(13);
  meter.attach(later);
  assert.equal(later.segments[0]?.audioLevels, "64646464");
  meter.afterPublish("audio");
  assert.equal(reads, 2);
});

test("a permanently unreadable opening file has a bounded lifetime", async () => {
  const meter = new RelayAudioMeter();
  let probes = 0;
  await meter.anchor(windowAt(12), {
    ...firstSegment, readOpeningAudioPts: async () => { probes++; return NaN; },
  });
  for (let i = 0; i < 6; i++) {
    meter.afterPublish("audio");
    await meter.drain();
  }
  assert.equal(probes, 3);
  assert.equal(meter.retainedOpening("audio"), undefined);
});

test("optional meter metadata is bounded and never changes segment access", () => {
  const snapshot = windowAt();
  const segment = snapshot.segments[0]!;
  const playlist = () => renderPlaylist(snapshot, ({ objectKey }) => `https://test.invalid/${objectKey}`, 555);
  const original = playlist();
  assert(SegmentSchema.safeParse(segment).success);
  assert(!original.includes("DATERANGE"));
  segment.audioLevels = '00"\n#EXT-X-ENDLIST';
  assert(!SegmentSchema.safeParse(segment).success);
  assert.equal(playlist(), original);
  segment.audioLevels = "ff78003c";
  assert(SegmentSchema.safeParse(segment).success);
  const range = '#EXT-X-DATERANGE:ID="vrdex-2-audio-10",START-DATE="1970-01-01T00:00:01.000Z",DURATION=0.400000,X-VRDEX-RMS-V1="2:ff78003c"\n';
  assert(playlist().includes(range));
  assert.equal(playlist().replace(range, ""), original);
});
