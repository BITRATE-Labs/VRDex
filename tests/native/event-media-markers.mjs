import assert from "node:assert/strict";
import test from "node:test";
import { LatestMediaBuffer } from "../../workers/restream/input-supervisor.mjs";
import { startTimingCapture, audio, createMonoTimingFixture } from "./event-media-timing-fixtures.mjs";

for (const [name, lag, missing, carryIn] of [
  ["measured startup lag is retained", 0.130667, false, false],
  ["carry-in is explicit and full pulses align", 0, false, true],
  ["missing full pulse cannot alias next cycle", 0, true, true],
])
  test(`transition marker proof ${name}`, async () => {
    const { buildMarkerContexts } = await import("../../scripts/event-marker-contexts.mjs");
    const selection={identity:'a',revision:1,tick:90,fps:30,sourcePts:9000,carryIn,endTick:210,lastSourcePts:279000,sourcePulses:[],pulses:[0,1,2,3].map(n=>({tick:90+n*30,sourcePts:9000+n*90000}))};
    const record={videoRange:[90000,810000],audioRange:[48000,432000],identityEpochs:[[90000,4],[360000,1]],watermarks:[],
      visuals:[0,1,2,3].map(i=>({id:i,start:(4+i)*90000,end:(4+i)*90000+9000,identity:'a',watermark:-1})),
      episodes:[0,1,2,3].filter(i=>!(missing&&i===1)).map((i,id)=>({id,onset:Math.round((4+i+lag)*48000),end:Math.round((4+i+lag)*48000)+5280,identity:'a'}))};
    if(missing||lag)assert.throws(()=>buildMarkerContexts(record,{selections:[selection],windows:[]}),/marker_context_failure/);
    else {
      const result=buildMarkerContexts(record,{selections:[selection],windows:[]});
      assert.equal(result.transitions[0].boundaryFragment!==null,carryIn);
      assert.equal(result.transitions[0].pairs.length,carryIn?3:4);
      const dropped=structuredClone(record),s=structuredClone(selection);
      dropped.watermarks=[];dropped.visuals.forEach(v=>v.watermark=-1);
      s.sourcePulses=[99000,189000,279000];s.pulses.splice(1,1);dropped.visuals.splice(1,1);
      assert.throws(()=>buildMarkerContexts(dropped,{selections:[s],windows:[]}),/marker_unsubmitted_source_pulse/);
    }
  });

test("selection observation preserves receivers and binds first source frame to submitted tick", async () => {
  const { observeSelectionMarkers } =
    await import("../../scripts/event-capacity-media.mjs");
  const b = new LatestMediaBuffer((192 * 108 * 3) / 2),
    selections = [];
  let tick = 17;
  const input = { buffer: b };
  assert.equal(
    observeSelectionMarkers(
      input,
      {
        source: { sourceId: "a", revision: 7 },
        quality: { width: 192, height: 108, frameRate: 30 },
      },
      () => tick,
      selections,
    ),
    input,
  );
  const white = Buffer.alloc((192 * 108 * 3) / 2, 235);
  b.videoTimestamp(0, 9000);
  b.video(white);
  b.videoTimestamp(1, 10500);
  b.video(white);
  audio(b, 0, 0.1, 12000, 1);
  b.beginPlayback();
  const first = b.takeAudio(6400);
  assert.equal(first.length, 6400);
  assert.equal(b.audioCursor, 5600 + 1600);
  assert.deepEqual(selections[0], {
    identity: "a",
    revision: 7,
    tick: 17,
    fps: 30,
    sourcePts: 10500,
    carryIn: true,
    pulses: [{ tick: 17, sourcePts: 10500 }],
    sourcePulses: [],
    lastSourcePts: 10500,
    endTick: 18,
  });
  tick++;
  b.takeAudio(6400);
  assert.equal(
    selections[0].pulses.length,
    1,
    "duplicate video does not invent a new pulse",
  );
  b.reset();
  assert.equal(b.frame, undefined);
});

test("real 60 to 30 startup proof binds complete pulses, PCM and submitted watermark", async (t) => {
  const { mkdtemp, writeFile, rm } = await import("node:fs/promises");
  const { setTimeout: sleep } = await import("node:timers/promises");
  const { createProcessOwner } =
    await import("../../scripts/event-proof-processes.mjs");
  const { createInputSupervisor } =
    await import("../../workers/restream/input-supervisor.mjs");
  const { createProgramRenderer } =
    await import("../../workers/restream/program-renderer.mjs");
  const { observeSelectionMarkers, measureMediaMarkers, closeStartupMarkerRecording } =
    await import("../../scripts/event-capacity-media.mjs");
  const directory = await mkdtemp("/tmp/event-startup-marker-"),
    owner = createProcessOwner(),
    selections = [];
  let renderer,
    missingSamples = 0,
    takes = 0;
  const holes = [];
  t.after(async () => {
    await renderer?.stop();
    await owner.close();
    await rm(directory, { recursive: true, force: true });
  });
  const source = `${directory}/source.ts`,
    output = `${directory}/program.ts`;
  await createMonoTimingFixture(owner, source, true, true);
  renderer = createProgramRenderer({
    quality: "480p30",
    createInput: (options) => {
      const input = observeSelectionMarkers(
        createInputSupervisor({
          ...options,
          spawnProcess: (...args) => owner.start(...args),
        }),
        options,
        () => renderer.getState().ticks,
        selections,
      );
      const b = input.buffer,
        take = b.takeAudio;
      b.takeAudio = function (...args) {
        const ranges = this.audioRanges(),
          before = this.audioCursor,
          q = args[0] / 4;
        const result = Reflect.apply(take, this, args);
        const start = this.audioCursor - q;
        let covered = 0;
        for (const range of ranges)
          covered += Math.max(
            0,
            Math.min(start + q, range.end) - Math.max(start, range.start),
          );
        missingSamples += q - covered;
        takes++;
        if (covered < q && holes.length < 8)
          holes.push({
            take: takes,
            ready: input.getObservation().ready,
            framePts: this.framePts,
            cursorBefore: before,
            start,
            end: start + q,
            covered,
            requested: q,
            rawSamples: this.audioSamplesReceived,
            metadataSamples: this.audioMetadataSamples,
            ranges: ranges.map((r) => ({ start: r.start, end: r.end })),
          });
        if (before !== undefined)
          assert.equal(
            this.audioCursor,
            before + q,
            "continuous selected PCM cursor",
          );
        assert(this.audioBytes <= 48000);
        return result;
      };
      return input;
    },
  });
  const capture = await startTimingCapture(renderer, source, sleep);
  await sleep(6000);
  t.diagnostic(JSON.stringify({ takes, missingSamples, holes }));
  assert.equal(renderer.getState().error, undefined);
  // The four-second selection proof is already complete after six selected seconds.
  await closeStartupMarkerRecording(renderer);
  assert.equal(capture.overflow, false);
  assert(takes >= 170);
  await writeFile(output, Buffer.concat(capture.chunks));
  const facts = await measureMediaMarkers(owner, output, {
    width: 854,
    height: 480,
    windows: [],
    selections,
    // Byte cap covers the existing 8s setup plus the bounded 5s slate acknowledgement.
    maxSeconds: 16,
  });
  assert.equal(facts.transitionMarkers.length, 1);
  assert(facts.markerCount >= 3);
  assert(
    facts.avDriftMs <= 100,
    JSON.stringify({ avDriftMs: facts.avDriftMs }),
  );
  assert.equal(
    missingSamples,
    0,
    JSON.stringify({
      reason: "all selected PCM intervals have actual matched coverage",
      missingSamples,
      takes,
      holes,
      avDriftMs: facts.avDriftMs,
    }),
  );
});

test("captured continuing train rejects endpoint episodes in both transitions despite eight valid pairs", async () => {
  const { readFile } = await import("node:fs/promises");
  const { associateContext } = await import("../../scripts/event-marker-association.mjs");
  // Full original capture, including every episode, visual, fit and disposition.
  // Provenance: docs/engineering/event-encoded-fixture-correction.md.
  const captured = JSON.parse(await readFile(
    new URL("../fixtures/event-encoded-continuing-train.json", import.meta.url),
    "utf8",
  ));
  const record = {
    episodes: captured.audio.episodes,
    audioRange: captured.audio.audioRange,
    visuals: captured.bindings.visuals,
    watermarks: captured.bindings.watermarks,
    identityEpochs: captured.video.identityEpochs,
    videoRange: captured.video.videoRange,
  };
  const results = captured.contexts.map(({ context, result }) => {
    const actual = associateContext(record, context);
    assert.deepEqual(actual, result);
    assert.equal(actual.valid, false);
    assert.deepEqual(actual.failures, ["unaccounted_episode"]);
    assert.equal(actual.pairs.length, 4);
    assert.equal(actual.relevantEpisodeCount, 5);
    assert.equal(actual.dispositions.length, 5);
    return actual;
  });
  assert.equal(results.length, 2);
  assert.deepEqual(results.map((r) => r.dispositions.at(-1)), [
    { episodeId: 5, code: "failure", visualId: -1 },
    { episodeId: 10, code: "failure", visualId: -1 },
  ]);
  assert.deepEqual(results.flatMap((r) => r.pairs.map((p) => p.offsetNumerator)), [
    -6240, -4320, -2400, -480, -3840, -1920, 0, -6240,
  ]);
  assert(results.every((r) => r.pairs.every((p) => Math.abs(p.offsetNumerator) <= 72000)));
});

function markerArguments({ audioSource, videoFilter, audioFilter }, file) {
  return [
    "-v", "error",
    "-f", "lavfi", "-i", "color=black:size=64x48:rate=30",
    "-f", "lavfi", "-i", audioSource,
    "-t", "12", "-vf", videoFilter,
    ...(audioFilter === undefined ? [] : ["-af", audioFilter]),
    "-c:v", "libx264", "-threads", "1",
    "-c:a", "aac", "-b:a", "160k",
    "-muxdelay", "0", "-f", "mpegts", file,
  ];
}

async function encodeMarkers(t, prefix, filters) {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { createProcessOwner } =
    await import("../../scripts/event-proof-processes.mjs");
  const { measureMediaMarkers } =
    await import("../../scripts/event-capacity-media.mjs");
  const directory = await mkdtemp(prefix),
    owner = createProcessOwner(),
    file = `${directory}/markers.ts`;
  t.after(async () => {
    await owner.close();
    await rm(directory, { recursive: true, force: true });
  });
  await owner.run("ffmpeg", markerArguments(filters, file), { timeoutMs: 15000 });
  return { file, owner, measureMediaMarkers };
}

for (const lag of [0, 0.130667])
  test(`encoded first A and Take markers preserve all pulses with audio lag ${Math.round(lag * 1000)}ms`, async (t) => {
    const { file, owner, measureMediaMarkers } = await encodeMarkers(t, "/tmp/event-transition-media-", {
      audioSource: "aevalsrc=if((gte(t\\,1)*lt(t\\,5)+gte(t\\,6)*lt(t\\,10))*lt(mod(t\\,1)\\,0.1)\\,0.65*sin(2*PI*if(lt(t\\,6)\\,700\\,1300)*t)\\,0):s=48000",
      videoFilter: "drawbox=x=0:y=0:w=4:h=6:color=red:t=fill:enable='gte(t,1)*lt(t,6)',drawbox=x=0:y=0:w=4:h=6:color=blue:t=fill:enable='gte(t,6)',drawbox=x=4:y=0:w=5:h=6:color=white:t=fill:enable='(gte(t,1)*lt(t,5)+gte(t,6)*lt(t,10))*lt(mod(t,1),0.1)'",
      audioFilter: `asetpts=PTS+${lag}/TB`,
    });
    const selections = [1, 6].map((second, i) => ({
      identity: i ? "b" : "a",
      revision: 1,
      tick: second * 30,
      fps: 30,
      sourcePts: 90000,
      carryIn: false,
      endTick: second * 30 + 120,
      sourcePulses: [],
      lastSourcePts: 360000,
      pulses: [0, 1, 2, 3].map((n) => ({
        tick: (second + n) * 30,
        sourcePts: (1 + n) * 90000,
      })),
    }));
    const measure = () => measureMediaMarkers(owner, file, {
      width: 64, height: 48, windows: [], selections, maxSeconds: 14,
    });
    if (lag > 0) { await assert.rejects(measure, /^Error: marker_context_failure:av_out_of_bounds$/); return; }
    const facts = await measure();
    assert.equal(facts.markerCount, 8);
    assert.equal(facts.transitionMarkers.length, 2);
    assert.equal(
      facts.avDriftMs <= 100,
      lag === 0,
      JSON.stringify({ lag, avDriftMs: facts.avDriftMs }),
    );
  });

function matrixEpochFixture(destinationOffset = 0) {
  const selections = [
    {
      identity: "a",
      revision: 1,
      tick: 127,
      fps: 30,
      sourcePts: 7921,
      carryIn: true,
      endTick: 247,
      pulses: [
        [127, 7921],
        [156, 93421],
        [185, 181921],
        [215, 271921],
        [245, 361921],
      ].map(([tick, sourcePts]) => ({ tick, sourcePts })),
    },
    {
      identity: "b",
      revision: 1,
      tick: 9264,
      fps: 30,
      sourcePts: 27010465,
      carryIn: false,
      endTick: 9384,
      pulses: [
        [9269, 27026965],
        [9299, 27115465],
        [9329, 27205465],
        [9359, 27295465],
      ].map(([tick, sourcePts]) => ({ tick, sourcePts })),
    },
  ];
  const add = (t) => t + destinationOffset;
  return {
    selections,
    identities: [
      { identity: "slate", pts: add(0.021333333333333333) },
      { identity: "a", pts: add(4.254666666666667) },
      { identity: "b", pts: add(308.8213333333333) },
      { identity: "slate", pts: add(319.1213333333333) },
    ],
    visual: [
      4.254666666666667, 5.221333333333333, 6.188, 7.188, 8.188, 308.988,
      309.988, 310.988, 311.988,
    ].map(add),
    audible: [
      4.255333333333334, 5.184, 6.1866666666666665, 7.188, 8.180666666666667,
      308.5113333333333, 308.98066666666665, 309.98333333333335, 310.986,
      311.9886666666667,
    ].map(add),
    videoEnd: add(324),
    audioEnd: add(324),
  };
}
for (const destination of ["program", "vrcdn"])
  test(`legacy matrix01 ${destination} cannot acquire source identity retrospectively`, async () => {
    const { validateMarkerRecord } = await import("../../scripts/event-marker-evidence.mjs");
    // Preserve original measured arrays. They contain 1000Hz source audio and
    // cannot support the source-tones-v1 independent source identity contract.
    const historical=matrixEpochFixture(destination==='vrcdn'?1.4:0);
    assert.throws(()=>validateMarkerRecord(historical),/marker_schema/);
    assert.equal(historical.audible.length,10);
  });

test("selection epoch keeps missing ambiguous boundary and completeness failures strict", async () => {
  const { buildMarkerContexts }=await import("../../scripts/event-marker-contexts.mjs");
  const make=()=>({videoRange:[0,720000],audioRange:[0,384000],identityEpochs:[[0,4],[90000,1]],watermarks:[],
    visuals:[0,1,2,3].map(id=>({id,start:117000+id*90000,end:126000+id*90000,identity:'a',watermark:-1})),
    episodes:[0,1,2,3].map(id=>({id,onset:62400+id*48000,end:67680+id*48000,identity:'a'}))});
  const selection=()=>({identity:'a',revision:1,tick:30,fps:30,sourcePts:0,carryIn:false,endTick:150,lastSourcePts:357000,sourcePulses:[],pulses:[0,1,2,3].map(i=>({tick:39+i*30,sourcePts:27000+i*90000}))});
  for(const change of [r=>r.episodes.shift(),r=>r.episodes.push({...r.episodes[0],id:4,onset:62500,end:67000}),r=>r.audioRange[1]=200000,r=>r.identityEpochs[1][0]+=18000]) {
    const r=make();change(r);assert.throws(()=>buildMarkerContexts(r,{selections:[selection()],windows:[]}),/marker_/);
  }
  for(const delta of [-2400,-6272,6272]) {
    const r=make();r.episodes.forEach(e=>{e.onset+=delta;e.end+=delta;});
    if(Math.abs(delta)>4800)assert.throws(()=>buildMarkerContexts(r,{selections:[selection()],windows:[]}),/marker_context_failure/);
    else assert.equal(buildMarkerContexts(r,{selections:[selection()],windows:[]}).transitions[0].pairs.length,4);
  }
});

test("encoded phase shifted A and B audio remain bound to the actual selection epoch", async (t) => {
  const { file, owner, measureMediaMarkers } = await encodeMarkers(t, "/tmp/event-epoch-media-", {
    audioSource: "aevalsrc=if(if(lt(t\\,6)\\,lt(mod(t+0.3\\,1)\\,0.1)\\,lt(mod(t-1/6\\,1)\\,0.1))\\,0.65*sin(2*PI*if(lt(t\\,6)\\,700\\,1300)*t)\\,0):s=48000",
    videoFilter: "drawbox=x=0:y=0:w=4:h=6:color=red:t=fill:enable='gte(t,1)*lt(t,6)',drawbox=x=0:y=0:w=4:h=6:color=blue:t=fill:enable='gte(t,6)',drawbox=x=4:y=0:w=5:h=6:color=white:t=fill:enable='gte(t,1)*if(lt(t,6),lt(mod(t+0.3,1),0.1),lt(mod(t-1/6,1),0.1))'",
  });
  const selections = [
    {
      identity: "a",
      revision: 1,
      tick: 30,
      fps: 30,
      sourcePts: 90000,
      carryIn: false,
      endTick: 150,
      sourcePulses: [],
      lastSourcePts: 423000,
      pulses: [51, 81, 111, 141].map((tick) => ({
        tick,
        sourcePts: tick * 3000,
      })),
    },
    {
      identity: "b",
      revision: 1,
      tick: 180,
      fps: 30,
      sourcePts: 540000,
      carryIn: false,
      endTick: 300,
      sourcePulses: [],
      lastSourcePts: 825000,
      pulses: [185, 215, 245, 275].map((tick) => ({
        tick,
        sourcePts: tick * 3000,
      })),
    },
  ];
  const facts = await measureMediaMarkers(owner, file, {
    width: 64,
    height: 48,
    windows: [],
    selections,
    maxSeconds: 14,
  });
  assert.equal(facts.markerCount, 8);
  assert(
    facts.avDriftMs <= 100,
    JSON.stringify({ avDriftMs: facts.avDriftMs }),
  );
  const selected= facts.markerEvidence.contexts.filter(c=>c[0]===0)[1];
  assert(selected[6].some(d=>d[1]===1), 'classified preceding-source tail is explicitly partitioned');
});
