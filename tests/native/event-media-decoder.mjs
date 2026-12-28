import assert from "node:assert/strict";
import test from "node:test";
import { LatestMediaBuffer } from "../../workers/restream/input-supervisor.mjs";
import { startTimingCapture, audio, createMonoTimingFixture, frame, left, pcm } from "./event-media-timing-fixtures.mjs";

async function assertDecodedClockRecovery(input, sleep) {
  const clockDeadline = performance.now() + 9000;
  let ranges;
  do {
    await sleep(20);
    ranges = input.buffer.audioRanges();
  } while (performance.now() < clockDeadline && (
    ranges.length < 5 || input.buffer.audioSamplesReceived < 60000 ||
    !input.getObservation().analysisActive
  ));
  assert(input.buffer.audioSamplesReceived >= 60000, "allow the clock correction to settle");
  assert(ranges.length >= 5, "check several real decoded AAC frame boundaries");
  assert(input.getObservation().analysisActive);
  assert.equal(input.getObservation().silenceSince, undefined);
  assert(ranges.every((row, index) => !index || row.start === ranges[index - 1].end),
    "the playout clock must not reopen a gap for each decoded packet");

  let longestSilence = 0;
  while (performance.now() < clockDeadline && input.buffer.audioSamplesReceived < 150000) {
    let silentSamples = 0;
    const pcm = input.buffer.pcm;
    for (let offset = 0; offset < pcm.length; offset += 4) {
      silentSamples = pcm.readInt32LE(offset) === 0 ? silentSamples + 1 : 0;
      longestSilence = Math.max(longestSilence, silentSamples);
    }
    await sleep(20);
  }
  assert(input.buffer.audioSamplesReceived >= 150000, "measure the decoder after the gap");
  assert(longestSilence >= 2600 && longestSilence <= 3500,
    `a 64 ms source gap should be padded immediately (observed ${longestSilence} samples)`);
  assert.equal(input.getObservation().silenceSince, undefined, "padding cannot activate SmartAdvance");

  while (performance.now() < clockDeadline && input.buffer.audioSamplesReceived < 280000) {
    assert.equal(input.buffer.timingFailed, false, "a long audio gap must not invalidate the decoder");
    assert(input.buffer.audioBytes <= 48000, "keep the existing 250 ms PCM retention limit");
    await sleep(20);
  }
  assert(input.buffer.audioSamplesReceived >= 280000, "decode audible audio beyond the 1.3 s gap");
  assert.equal(input.buffer.timingFailed, false);
  assert.equal(input.getObservation().analysisActive, true);
  assert.equal(input.getObservation().silenceSince, undefined);
  assert(input.buffer.pcm.some(byte => byte !== 0), "the original tone should resume after padding");
}

function packetDelivery(packets) {
  let videoDts;
  const groups = [],
    hashes = [[], []];
  for (const packet of packets) {
    hashes[packet.stream_index].push(packet.data_hash);
    if (packet.stream_index === 0) videoDts = Number(packet.dts);
    else if (packet.pos !== undefined)
      groups.push({
        frames: 1,
        lateMs:
          videoDts === undefined
            ? undefined
            : (videoDts - Number(packet.pts)) / 90,
      });
    else groups.at(-1).frames++;
  }
  return { groups, hashes };
}

test("real decoder normalizes 44100Hz mono before timestamping 48000Hz stereo PCM", async (t) => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { spawn, execFileSync } = await import("node:child_process");
  const { setTimeout: sleep } = await import("node:timers/promises");
  const { createInputSupervisor } =
    await import("../../workers/restream/input-supervisor.mjs");
  const directory = await mkdtemp(join(tmpdir(), "event-timing-contract-"));
  let input;
  t.after(async () => {
    await input?.stop();
    await rm(directory, { recursive: true, force: true });
  });
  const path = join(directory, "mono.mkv");
  execFileSync(
    "ffmpeg",
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=size=64x48:rate=30",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=997:sample_rate=44100",
      "-t",
      "6",
      "-c:v",
      "libx264",
      "-threads",
      "1",
      "-c:a",
      "pcm_s16le",
      path,
    ],
    { timeout: 15000, stdio: "ignore" },
  );
  input = createInputSupervisor({
    source: { slotKey: "mono", sourceId: "mono", url: path },
    quality: { width: 64, height: 48, frameRate: 60 },
    spawnProcess: (command, args, options) => {
      const paced = [...args];
      paced.splice(paced.indexOf("-i"), 0, "-re");
      return spawn(command, paced, options);
    },
  });
  input.start();
  const deadline = performance.now() + 5000;
  const covered = () =>
    input.buffer
      .audioRanges()
      .some(
        (row) =>
          row.start <= Math.round((input.buffer.framePts * 48000) / 90000) &&
          Math.round((input.buffer.framePts * 48000) / 90000) < row.end,
      );
  while (
    (!input.getObservation().ready || !covered()) &&
    performance.now() < deadline
  )
    await sleep(20);
  assert.equal(
    covered(),
    true,
    "actual PCM must cover the frame before reading",
  );
  assert.equal(input.getObservation().ready, true);
  assert.equal(input.buffer.timingFailed, false);
  assert(input.buffer.audioMetadataSamples > 0);
  assert(input.buffer.audioBytes <= 48000);
  const data = input.buffer.takeAudio(3200);
  assert(
    data.some((byte) => byte !== 0),
    "actual decoded PCM is audible",
  );
  for (let i = 0; i < data.length; i += 4)
    assert.equal(
      data.readInt16LE(i),
      data.readInt16LE(i + 2),
      "mono is normalized to paired stereo samples",
    );
  assert(
    input.buffer.audioTimes.every(
      (row) =>
        Number.isSafeInteger(row.pts) && Number.isSafeInteger(row.samples),
    ),
  );

  await input.stop();
  const jitteredPath = join(directory, "clock.ts");
  execFileSync("ffmpeg", [
    "-hide_banner", "-loglevel", "error",
    "-f", "lavfi", "-i", "testsrc2=size=64x48:rate=30",
    "-f", "lavfi", "-i", "sine=frequency=997:sample_rate=48000",
    "-t", "12", "-af", "asetpts=PTS+floor(N/1024)*2+3072*gte(N\\,120000)+62400*gte(N\\,192000)",
    "-c:v", "libx264", "-threads", "1", "-c:a", "aac",
    "-muxdelay", "0", "-f", "mpegts", jitteredPath,
  ], { timeout: 15000, stdio: "ignore" });

  input = createInputSupervisor({
    source: { slotKey: "clock", sourceId: "clock", url: jitteredPath },
    quality: { width: 64, height: 48, frameRate: 30 },
    silenceThresholdDb: -50,
  });
  input.start();
  await assertDecodedClockRecovery(input, sleep);

  const padded = new LatestMediaBuffer(6);
  const paddedSamples = 62400;
  padded.audioTimestamp(0, 0, paddedSamples);
  for (let offset = 0; offset < paddedSamples; offset += 4096) {
    padded.audio(Buffer.alloc(Math.min(4096, paddedSamples - offset) * 4));
  }
  assert.equal(padded.audioBytes, 48000);
  assert.deepEqual(padded.audioRanges(), [
    { index: 50400, endIndex: paddedSamples, start: 50400, end: paddedSamples },
  ]);
  padded.audioTimestamp(1, paddedSamples, 1024);
  padded.audio(pcm(1, 1024));
  assert.equal(padded.timingFailed, false);
  assert.equal(padded.audioBytes, 48000);
});
test("forward latest-frame skips do not reset an established continuous audio clock", () => {
  const b = new LatestMediaBuffer(6);
  frame(b, 0, 0);
  audio(b, 0, 0, 12000, 1);
  b.beginPlayback();
  b.takeAudio(6400);
  const before = b.audioCursor;
  frame(b, 1, 0.3);
  assert.equal(
    b.audioCursor,
    before,
    "forward frame skip is not a decoder reset",
  );
  assert.equal(left(b.takeAudio(4))[0], 1601);
});
for (const [caseId, offset, gapAt, expectedMs] of [
  [0, 0, 0, 0],
  [1, 0.15, 0, 150],
  [2, -0.15, 4.5, 150],
  [3, -0.15, 4, 384],
])
  test(`original timestamp marker proof case ${caseId} retains every marker across gaps`, async (t) => {
    const { mkdtemp, rm } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { createProcessOwner } =
      await import("../../scripts/event-proof-processes.mjs");
    const { decodeMediaMarkerRecord, probe } =
      await import("../../scripts/event-capacity-media.mjs");
    const directory = await mkdtemp(join(tmpdir(), "event-marker-contract-")),
      owner = createProcessOwner();
    t.after(async () => {
      await owner.close();
      await rm(directory, { recursive: true, force: true });
    });
    const discontinuity = gapAt > 0;
    const file = join(directory, discontinuity ? "markers.mkv" : "markers.ts");
    const gap = discontinuity ? `+0.25/TB*gte(T,${gapAt})` : "";
    await owner.run(
      "ffmpeg",
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        "color=black:size=64x48:rate=30",
        "-f",
        "lavfi",
        "-i",
        "aevalsrc=if(lt(mod(t\\,1)\\,0.1)\\,0.65*sin(2*PI*700*t)\\,0):s=48000",
        "-t",
        "10",
        "-vf",
        `drawbox=x=0:y=0:w=4:h=6:color=red:t=fill,drawbox=x=4:y=0:w=5:h=6:color=white:t=fill:enable='lt(mod(t,1),0.1)',setpts='PTS${gap}'`,
        "-af",
        `asetpts='PTS+${offset}/TB${gap}'`,
        "-fps_mode",
        "passthrough",
        "-c:v",
        "libx264",
        "-threads",
        "1",
        "-c:a",
        discontinuity ? "pcm_s16le" : "aac",
        "-b:a",
        "160k",
        "-f",
        discontinuity ? "matroska" : "mpegts",
        file,
      ],
      { timeoutMs: 15000 },
    );
    const info = await probe(owner, file),
      start = Number(info.format.start_time) + 0.5;
    const decode = () => decodeMediaMarkerRecord(owner, file, { width: 64, height: 48, maxSeconds: 12 });
    if (discontinuity) {
      // Original +150/384ms negatives remain negative. New source evidence also
      // requires every PCM metadata interval to be continuous; no gap is hidden.
      await assert.rejects(decode, /marker_audio_continuity/);
      return;
    }
    const record = await decode();
    const { associateContext } = await import("../../scripts/event-marker-association.mjs");
    const left = Math.round(start * 90000), right = left + 7 * 90000;
    const full = record.visuals.filter(v => v.start > left + 18000 && v.start < right - 18000);
    const result = associateContext(record, {kind:'steady',identity:'a',selection:record.identityEpochs[0][0],start:left,end:right,fullVisualIds:full.map(v=>v.id)});
    assert(result.pairs.length >= 6);
    const actual = Math.max(...result.pairs.map(p => Math.abs(p.offsetNumerator / 720)));
    assert(Math.abs(actual - expectedMs) < 25, JSON.stringify({expected:expectedMs,actual}));
    assert.equal(result.valid, offset === 0, 'known out-of-gate offsets remain rejected');
  });
test("cursor beyond newly retained PCM reanchors only when the matched video is covered", () => {
  const b = new LatestMediaBuffer(6);
  frame(b, 0, 0);
  audio(b, 0, 0, 4, 1);
  b.beginPlayback();
  b.takeAudio(16);
  b.takeAudio(32);
  frame(b, 1, 8 / 48000);
  audio(b, 1, 4 / 48000, 6, 101);
  assert.deepEqual(left(b.takeAudio(8)), [105, 106]);
  assert.equal(b.audioCursor, 10);
});
test("late decoded PCM after an empty gap is skipped without replay or growing the tail", () => {
  const b = new LatestMediaBuffer(6);
  frame(b, 0, 0);
  audio(b, 0, 0, 800, 1);
  b.beginPlayback();
  assert.deepEqual(
    left(b.takeAudio(3200)),
    Array.from({ length: 800 }, (_, i) => i + 1),
  );
  for (let i = 0; i < 10; i++)
    assert.deepEqual(left(b.takeAudio(3200)), Array(800).fill(0));
  assert.equal(b.audioCursor, 8800);
  frame(b, 1, 8800 / 48000);
  audio(b, 1, 800 / 48000, 16000, 1001);
  assert.equal(b.audioBytes, 48000);
  assert.equal(
    b.audioStartIndex,
    4800,
    "oldest late PCM was capped before playback",
  );
  assert.deepEqual(
    left(b.takeAudio(3200)),
    Array.from({ length: 800 }, (_, i) => 9001 + i),
  );
  assert.equal(b.audioCursor, 9600);
  assert.equal(
    b.audioStartIndex,
    9600,
    "late retained PCM before the cursor is skipped",
  );
  assert(b.audioBytes <= 48000);
});
test("normalized timing fixture preserves AAC packets without delayed audio PES groups", async (t) => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { createProcessOwner } =
    await import("../../scripts/event-proof-processes.mjs");
  const { probe } = await import("../../scripts/event-capacity-media.mjs");
  const directory = await mkdtemp(join(tmpdir(), "event-packet-contract-")),
    owner = createProcessOwner();
  t.after(async () => {
    await owner.close();
    await rm(directory, { recursive: true, force: true });
  });
  const results = [];
  for (const normalized of [false, true]) {
    const file = join(directory, normalized ? "normalized.ts" : "bursty.ts");
    await createMonoTimingFixture(owner, file, normalized);
    const info = await probe(owner, file),
      video = info.streams.find((s) => s.codec_type === "video"),
      audio = info.streams.find((s) => s.codec_type === "audio");
    assert.equal(video.codec_name, "h264");
    assert.equal(video.r_frame_rate, "30/1");
    assert.equal(audio.codec_name, "aac");
    assert.equal(audio.sample_rate, "44100");
    assert.equal(audio.channels, 1);
    const packets = JSON.parse(
      (
        await owner.run(
          "ffprobe",
          [
            "-v",
            "error",
            "-show_packets",
            "-show_entries",
            "packet=stream_index,pts,dts,pos,data_hash",
            "-show_data_hash",
            "sha256",
            "-of",
            "json",
            file,
          ],
          { timeoutMs: 15000, maxBytes: 2 * 1024 * 1024 },
        )
      ).toString(),
    ).packets;
    const { groups, hashes } = packetDelivery(packets);
    assert.equal(hashes[0].length, 480);
    assert.equal(hashes[1].length, 691);
    assert(hashes.flat().every((hash) => /^SHA256:[a-f0-9]{64}$/.test(hash)));
    if (normalized) {
      assert(
        groups.every((group) => group.frames === 1),
        "each AAC frame must be independently available to the paced decoder",
      );
      assert(
        groups.every(
          (group) => group.lateMs === undefined || group.lateMs <= 0,
        ),
        "audio must not wait behind newer video DTS",
      );
    } else {
      assert(
        groups.some((group) => group.frames >= 10 && group.lateMs >= 200),
        "preserve the original bursty delivery counterexample",
      );
    }
    results.push(hashes);
  }
  assert.deepEqual(
    results[1],
    results[0],
    "packetization must preserve all encoded media payloads",
  );
});
test("real prewarmed 30fps mono source stays synchronized in a 60fps stereo program", async (t) => {
  const { mkdtemp, writeFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { setTimeout: sleep } = await import("node:timers/promises");
  const { createProcessOwner } =
    await import("../../scripts/event-proof-processes.mjs");
  const { measureMediaMarkers, probe } =
    await import("../../scripts/event-capacity-media.mjs");
  const { createProgramRenderer } =
    await import("../../workers/restream/program-renderer.mjs");
  const { createInputSupervisor } =
    await import("../../workers/restream/input-supervisor.mjs");
  const directory = await mkdtemp(join(tmpdir(), "event-sync-contract-")),
    owner = createProcessOwner();
  let renderer;
  t.after(async () => {
    await renderer?.stop();
    await owner.close();
    await rm(directory, { recursive: true, force: true });
  });
  const source = join(directory, "source.ts"),
    output = join(directory, "program.ts");
  await createMonoTimingFixture(owner, source);
  renderer = createProgramRenderer({
    quality: "480p60",
    createInput: (options) =>
      createInputSupervisor({
        ...options,
        spawnProcess: (...args) => owner.start(...args),
      }),
  });
  const capture = await startTimingCapture(renderer, source, sleep);
  const acknowledgementDeadline = performance.now() + 5000;
  while (
    renderer.getState().renderedSourceId !== "a" &&
    performance.now() < acknowledgementDeadline
  )
    await sleep(20);
  assert.equal(renderer.getState().renderedSourceId, "a");
  const start = renderer.getState().outputMs / 1000 + 1;
  await sleep(8000);
  assert.equal(renderer.getState().error, undefined);
  // The marker decode rejects a flash still lit at EOF, so end on the hold
  // slate. Best effort: start the hold inside a lit flash (white luma in the
  // fixture's 854x480 box, probed at (85, 20) scaled to the program profile)
  // so the hard case is normally exercised; the slate closes any open flash
  // either way.
  const [input] = renderer.getInputs(),
    { width, height } = renderer.profile,
    probeIndex =
      Math.round((20 * height) / 480) * width + Math.round((85 * width) / 854),
    lit = () => input.buffer.frame?.[probeIndex] > 180,
    litDeadline = performance.now() + 1500;
  while (!lit() && performance.now() < litDeadline) await sleep(5);
  // Two ticks render the lit frame; the renderer tolerates 2s of backpressure.
  const litTick = renderer.getState().ticks,
    tickDeadline = performance.now() + 2000;
  while (
    renderer.getState().ticks < litTick + 2 &&
    performance.now() < tickDeadline
  )
    await sleep(5);
  assert.equal(renderer.getState().error, undefined);
  renderer.hold();
  const holdDeadline = performance.now() + 5000;
  while (
    renderer.getState().renderedSourceId !== undefined &&
    performance.now() < holdDeadline
  )
    await sleep(20);
  assert.equal(renderer.getState().error, undefined);
  assert.equal(renderer.getState().renderedSourceId, undefined);
  await renderer.stop();
  assert.equal(capture.overflow, false);
  await writeFile(output, Buffer.concat(capture.chunks));
  const info = await probe(owner, output),
    first = Number(info.format.start_time) + start;
  const facts = await measureMediaMarkers(owner, output, {
    width: 854,
    height: 480,
    windows: [{ identity: "a", start: first, end: first + 6 }],
    // Byte guard only; covers 2s + 5s ack + 8s + 8.5s of hold deadlines.
    maxSeconds: 25,
  });
  assert(
    facts.avDriftMs <= 100,
    JSON.stringify({ avDriftMs: facts.avDriftMs }),
  );
  assert.equal(
    info.streams.find((s) => s.codec_type === "video").r_frame_rate,
    "60/1",
  );
  assert.equal(
    info.streams.find((s) => s.codec_type === "audio").sample_rate,
    "48000",
  );
  assert.equal(info.streams.find((s) => s.codec_type === "audio").channels, 2);
});

test("real buffered decoder advances source media at wall rate without a test pacing override", async (t) => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { createProcessOwner } =
    await import("../../scripts/event-proof-processes.mjs");
  const { createInputSupervisor } =
    await import("../../workers/restream/input-supervisor.mjs");
  const { setTimeout: sleep } = await import("node:timers/promises");
  const directory = await mkdtemp("/tmp/event-decoder-pacing-"),
    owner = createProcessOwner();
  let input;
  t.after(async () => {
    await input?.stop();
    await owner.close();
    await rm(directory, { recursive: true, force: true });
  });
  const source = `${directory}/buffered.ts`;
  await owner.run(
    "ffmpeg",
    [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=size=320x180:rate=60",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=997:sample_rate=48000",
      "-t",
      "6",
      "-c:v",
      "libx264",
      "-threads",
      "2",
      "-preset",
      "ultrafast",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-ac",
      "2",
      "-b:a",
      "160k",
      "-muxdelay",
      "0",
      "-flush_packets",
      "1",
      "-f",
      "mpegts",
      source,
    ],
    { timeoutMs: 15000 },
  );
  input = createInputSupervisor({
    source: { slotKey: "a", sourceId: "a", url: source },
    quality: { width: 320, height: 180, frameRate: 30 },
    spawnProcess: (...args) => owner.start(...args),
  });
  const frames = [],
    b = input.buffer,
    publish = b.publishFrame;
  b.publishFrame = function (...args) {
    const before = this.frameCount;
    const result = Reflect.apply(publish, this, args);
    if (this.frameCount !== before)
      frames.push({ pts: this.framePts, at: performance.now() });
    return result;
  };
  input.start();
  const deadline = performance.now() + 5000;
  while (frames.length < 61 && performance.now() < deadline) await sleep(10);
  assert(frames.length >= 61, "bounded real decoder progress");
  const mediaMs = (frames[60].pts - frames[0].pts) / 90,
    wallMs = frames[60].at - frames[0].at;
  assert(
    mediaMs - wallMs <= 100,
    JSON.stringify({ mediaMs, wallMs, sourceAheadMs: mediaMs - wallMs }),
  );
  assert(b.audioBytes <= 48000);
});
