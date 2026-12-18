import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildFrameSamples, classifyLiveControlColor, roundMetric, run } from "./hosted-program.mjs";

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function summarizeLiveDelay(progressSamples, encodeElapsedSeconds, durationSeconds, maxLiveDelayMs) {
  const clampedDelays = progressSamples.map((sample) => Math.max(0, sample.delayMs));
  const finalProcessingDelayMs = Math.max(0, encodeElapsedSeconds * 1000 - durationSeconds * 1000);
  const maxDelayMs = Math.max(finalProcessingDelayMs, ...clampedDelays, 0);
  const averageDelayMs =
    clampedDelays.length === 0
      ? finalProcessingDelayMs
      : clampedDelays.reduce((sum, delayMs) => sum + delayMs, 0) / clampedDelays.length;
  const firstSample = progressSamples[0];
  const lastSample = progressSamples.at(-1);
  const sampleWindowSeconds =
    firstSample === undefined || lastSample === undefined ? 0 : (lastSample.wallElapsedMs - firstSample.wallElapsedMs) / 1000;
  const delayGrowthMs = firstSample === undefined || lastSample === undefined ? 0 : lastSample.delayMs - firstSample.delayMs;

  return {
    sampleCount: progressSamples.length,
    maxAllowedDelayMs: maxLiveDelayMs,
    maxDelayMs: roundMetric(maxDelayMs),
    averageDelayMs: roundMetric(Math.max(0, averageDelayMs)),
    finalProcessingDelayMs: roundMetric(finalProcessingDelayMs),
    delayGrowthMs: roundMetric(delayGrowthMs),
    delayGrowthMsPerHour: sampleWindowSeconds <= 0 ? 0 : roundMetric((delayGrowthMs / sampleWindowSeconds) * 3600),
    passed: maxDelayMs <= maxLiveDelayMs,
  };
}

function parseFrameRate(value) {
  const [numerator, denominator] = value.split("/").map(Number);
  return denominator === 0 ? 0 : numerator / denominator;
}

function parsePlaylist(playlist) {
  let totalDuration = 0;
  for (const [, seconds] of playlist.matchAll(/^#EXTINF:([0-9.]+),/gm)) {
    totalDuration += Number(seconds);
  }
  return {
    independent: playlist.includes("#EXT-X-INDEPENDENT-SEGMENTS"),
    segmentNames: playlist.split(/\r?\n/).filter((line) => line.endsWith(".ts")),
    totalDuration,
  };
}

function requireMediaFile(path, missingMessage, emptyMessage) {
  assert(existsSync(path), missingMessage);
  assert(statSync(path).size > 0, emptyMessage);
  return path;
}

export function checkPlaylist(outputDir, expectedDurationSeconds) {
  const playlistPath = join(outputDir, "hls", "program.m3u8");
  assert(existsSync(playlistPath), `Missing HLS playlist: ${playlistPath}`);
  const { independent, segmentNames, totalDuration } = parsePlaylist(readFileSync(playlistPath, "utf8"));

  assert(independent, "HLS playlist should mark independent segments.");
  assert(segmentNames.length >= 3, `Expected at least 3 HLS segments, found ${segmentNames.length}.`);
  assert(
    Math.abs(totalDuration - expectedDurationSeconds) <= 0.75,
    `Expected HLS duration near ${expectedDurationSeconds}s, found ${totalDuration}s.`,
  );

  for (const segmentName of segmentNames) {
    requireMediaFile(
      join(outputDir, "hls", segmentName),
      `Playlist references missing segment ${segmentName}.`,
      `Segment ${segmentName} is empty.`,
    );
  }

  return { playlistPath, segmentCount: segmentNames.length, totalDuration };
}

export function checkWatchPreview(outputDir) {
  const watchPreviewPath = join(outputDir, "program.mp4");
  return requireMediaFile(watchPreviewPath, `Missing watch preview: ${watchPreviewPath}`, "Watch preview is empty.");
}

export async function probePlaylist(playlistPath) {
  const { stdout } = await run("ffprobe", ["-v", "error", "-show_streams", "-show_format", "-of", "json", playlistPath]);

  return JSON.parse(stdout);
}

async function sampleFrameColor(inputPath, seconds) {
  const { stdout } = await run("ffmpeg", [
    "-hide_banner",
    "-v",
    "error",
    "-ss",
    String(seconds),
    "-i",
    inputPath,
    "-vf",
    "scale=1:1,format=rgb24",
    "-frames:v",
    "1",
    "-f",
    "rawvideo",
    "-",
  ], { binary: true });

  assert(stdout.length >= 3, `Could not sample frame color at ${seconds}s.`);

  return { r: stdout[0], g: stdout[1], b: stdout[2] };
}

export async function verifyLiveControlFrameTiming(watchPreviewPath, outputDir, programTimeline) {
  const checks = [];

  for (const sample of buildFrameSamples(programTimeline)) {
    const color = await sampleFrameColor(watchPreviewPath, sample.seconds);
    const classifiedAs = classifyLiveControlColor(color);
    checks.push({ ...sample, color, classifiedAs, passed: classifiedAs === sample.label });
  }

  writeFileSync(join(outputDir, "frame-checks.json"), `${JSON.stringify(checks, null, 2)}\n`);

  return checks;
}

export function collectMediaEvidence(outputDir, metadata, watchPreviewMetadata) {
  const video = metadata.streams.find((stream) => stream.codec_type === "video");
  const audio = metadata.streams.find((stream) => stream.codec_type === "audio");
  const previewVideo = watchPreviewMetadata.streams.find((stream) => stream.codec_type === "video");
  const previewAudio = watchPreviewMetadata.streams.find((stream) => stream.codec_type === "audio");
  const frames = readdirSync(join(outputDir, "frames")).filter((entry) => entry.endsWith(".jpg")).sort();
  const frameInputs = readdirSync(join(outputDir, "frames")).filter((entry) => entry.endsWith("-input.png")).sort();
  return { video, audio, previewVideo, previewAudio, frames, frameInputs };
}

function verifyBenchmarkMedia(config, { video, audio, previewVideo, previewAudio, frames }) {
  assert(video, "Output has no video stream.");
  assert(audio, "Output has no audio stream.");
  assert(video.codec_name === "h264", `Expected H.264 video, found ${video.codec_name}.`);
  assert(previewVideo?.codec_name === "h264", `Expected H.264 watch preview, found ${previewVideo?.codec_name ?? "none"}.`);
  assert(
    video.width === config.qualityProfile.width && video.height === config.qualityProfile.height,
    `Expected ${config.qualityProfile.width}x${config.qualityProfile.height} video, found ${video.width}x${video.height}.`,
  );
  assert(
    Math.abs(parseFrameRate(video.avg_frame_rate) - config.qualityProfile.frameRate) < 0.1,
    `Expected ${config.qualityProfile.frameRate} fps, found ${video.avg_frame_rate}.`,
  );
  assert(audio.codec_name === "aac", `Expected AAC audio, found ${audio.codec_name}.`);
  assert(previewAudio?.codec_name === "aac", `Expected AAC watch preview audio, found ${previewAudio?.codec_name ?? "none"}.`);
  assert(Number(audio.sample_rate) === 48000, `Expected 48kHz audio, found ${audio.sample_rate}.`);
  assert(Number(audio.channels) === 2, `Expected stereo audio, found ${audio.channels} channels.`);
  assert(frames.includes("source-a.jpg"), "Missing source-a transition frame.");
  assert(frames.includes("hold-slate.jpg"), "Missing hold-slate transition frame.");
  assert(frames.includes("source-b.jpg"), "Missing source-b transition frame.");
}

function benchmarkAcceptance(config, program, media, realtimeFactor, frameChecks, liveControlDelay) {
  const { controlMode, commandLog } = program;
  const { video, audio, frames, frameInputs } = media;
  return {
    ...(config.syntheticVariant === "static-transition"
      ? { staticRealtimeThroughput: realtimeFactor >= 1 }
      : {
          liveControlRuntimeCompleted: commandLog.length > 0,
          liveControlTimedFramesDetected: frameChecks.every((check) => check.passed),
          liveControlDelayWithinSla: liveControlDelay?.passed === true,
          ...(controlMode === "hard-switch"
            ? {
                runtimeVideoSwitchCommandsSent: commandLog.some((event) => event.kind.startsWith("video-")),
                runtimeAudioSwitchCommandsSent: commandLog.some((event) => event.kind.startsWith("audio-")),
              }
            : {
                runtimeVideoFadeCommandsSent: commandLog.some((event) => event.kind.startsWith("video-alpha-fade")),
                runtimeAudioFadeCommandsSent: commandLog.some((event) => event.kind.startsWith("audio-fade")),
              }),
        }),
    expectedVideoShape:
      video.codec_name === "h264" && video.width === config.qualityProfile.width && video.height === config.qualityProfile.height,
    expectedAudioShape: audio.codec_name === "aac" && Number(audio.sample_rate) === 48000 && Number(audio.channels) === 2,
    transitionFramesPresent: frames.length >= 3,
    independentSegments: true,
    watchPreviewPresent: true,
    holdSlateArtworkPresent: frameInputs.some((entry) => entry === "hold-slate-input.png"),
    ...(config.syntheticVariant === "static-transition" || controlMode === "overlay-alpha-volume-fade"
      ? {
          transitionFadesConfigured: config.transitionFadeMs > 0,
          holdSlateAudioDelayConfigured: config.holdSlateAudioDelayMs > 0,
        }
      : {}),
  };
}

export function writeBenchmarkReport(outputDir, config, { program, playlistSummary, media, frameChecks }) {
  const {
    encodeElapsedSeconds,
    watchPreviewPath,
    controlMode,
    liveControlSchedule,
    commandLog,
    progressSamples = [],
    programTimeline,
  } = program;
  const { video, audio, frames } = media;
  verifyBenchmarkMedia(config, media);

  const realtimeFactor = playlistSummary.totalDuration / encodeElapsedSeconds;
  const realtimePacePassed = realtimeFactor >= 0.95;
  const liveControlDelay =
    config.syntheticVariant === "live-control"
      ? summarizeLiveDelay(progressSamples, encodeElapsedSeconds, playlistSummary.totalDuration, config.maxLiveDelayMs)
      : undefined;
  const report = {
    generatedAt: new Date().toISOString(),
    artifact: outputDir,
    benchmarkMode: config.benchmarkMode,
    syntheticVariant: config.syntheticVariant,
    qualityGate: config.qualityGate,
    configuredDurationSeconds: config.durationSeconds,
    syntheticOnly: config.syntheticOnly,
    secretReferenceCount: config.secretRefNames.length,
    maxConcurrentWorkers: config.maxConcurrentWorkers,
    maxSessionSeconds: config.maxSessionSeconds,
    maxLiveDelayMs: config.maxLiveDelayMs,
    transitionFadeMs: config.transitionFadeMs,
    holdSlateAudioDelayMs: config.holdSlateAudioDelayMs,
    x264Preset: config.x264Preset,
    killSwitchParameter: config.killSwitchParameter,
    commandTimeline: programTimeline,
    playlist: playlistSummary.playlistPath,
    watchPreview: watchPreviewPath,
    segmentCount: playlistSummary.segmentCount,
    durationSeconds: playlistSummary.totalDuration,
    encodeElapsedSeconds,
    realtimeFactor,
    controlMode,
    liveControlSchedule,
    liveControlDelay,
    commandLog,
    video: {
      codec: video.codec_name,
      width: video.width,
      height: video.height,
      frameRate: video.avg_frame_rate,
    },
    audio: {
      codec: audio.codec_name,
      sampleRateHz: Number(audio.sample_rate),
      channels: Number(audio.channels),
    },
    frames,
    frameChecks,
    diagnostics: {
      ...(config.syntheticVariant === "live-control" ? { liveControlRealtimePace: realtimePacePassed } : {}),
    },
    acceptance: benchmarkAcceptance(config, program, media, realtimeFactor, frameChecks, liveControlDelay),
  };

  writeFileSync(join(outputDir, "benchmark-report.json"), `${JSON.stringify(report, null, 2)}\n`);
  writeHtmlReport(outputDir, report);
  return report;
}

export function assertAccepted(report) {
  assert(Object.values(report.acceptance).every(Boolean), `Benchmark acceptance failed: ${JSON.stringify(report.acceptance)}.`);
}

function writeHtmlReport(outputDir, report) {
  const frameChecksByLabel = new Map(report.frameChecks.map((check) => [check.label, check]));
  const liveDelayCards =
    report.liveControlDelay === undefined
      ? ""
      : `
      <div class="card"><div class="label">Max Live Delay</div><div class="value">${(report.liveControlDelay.maxDelayMs / 1000).toFixed(3)}s</div></div>
      <div class="card"><div class="label">Average Live Delay</div><div class="value">${(report.liveControlDelay.averageDelayMs / 1000).toFixed(3)}s</div></div>
      <div class="card"><div class="label">Delay Growth</div><div class="value">${(report.liveControlDelay.delayGrowthMsPerHour / 1000).toFixed(3)}s/hour</div></div>`;
  const frameList = report.frames
    .map((frame) => {
      const label = frame.replace(/\.jpg$/, "");
      const check = frameChecksByLabel.get(label);
      const caption = check === undefined ? label : `${label}: ${check.classifiedAs} (${check.passed ? "pass" : "fail"})`;

      return `
        <figure>
          <img src="frames/${frame}" alt="${label}" />
          <figcaption>${caption}</figcaption>
        </figure>`;
    })
    .join("\n");
  const checks = Object.entries(report.acceptance)
    .map(([name, passed]) => `<li><strong>${name}</strong>: ${passed ? "pass" : "fail"}</li>`)
    .join("\n");
  const diagnostics = Object.entries(report.diagnostics ?? {})
    .map(([name, passed]) => `<li><strong>${name}</strong>: ${passed ? "pass" : "warn"}</li>`)
    .join("\n");
  const runtimeCommands = report.commandLog
    .slice(0, 80)
    .map(
      (event) =>
        `<div><strong>${event.elapsedSeconds}s</strong> ${event.kind}${event.command ? ` ${event.command}` : ""}${event.value === undefined ? "" : ` ${event.value}`}</div>`,
    )
    .join("\n");

  writeFileSync(
    join(outputDir, "report.html"),
    `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>VRDex Restream Worker Benchmark</title>
  <style>
    body { margin: 0; background: #0f172a; color: #e5e7eb; font-family: Inter, Segoe UI, Arial, sans-serif; }
    main { max-width: 1120px; margin: 0 auto; padding: 32px; }
    h1 { margin: 0 0 8px; font-size: 32px; }
    a { color: #93c5fd; }
    .grid { display: grid; gap: 16px; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); margin: 24px 0; }
    .card, figure { background: #111827; border: 1px solid #263244; border-radius: 10px; padding: 16px; }
    .label { color: #94a3b8; font-size: 12px; text-transform: uppercase; letter-spacing: 0.08em; }
    .value { margin-top: 6px; font-size: 18px; font-weight: 650; }
    figure { margin: 0; }
    img { display: block; width: 100%; border-radius: 8px; background: #020617; }
    figcaption { margin-top: 10px; color: #cbd5e1; }
    video { display: block; width: 100%; max-height: 70vh; margin: 24px 0; background: #020617; border-radius: 12px; }
    li { margin: 8px 0; }
    code { color: #bfdbfe; }
    .timeline { display: grid; gap: 10px; margin: 16px 0 24px; }
    .timeline div { background: #111827; border: 1px solid #263244; border-radius: 10px; padding: 12px 14px; }
  </style>
</head>
<body>
  <main>
    <h1>VRDex Restream Worker Benchmark</h1>
    <p>Generated ${report.generatedAt}. Watch the synthetic source, hold slate, and source switch output for the ${report.qualityGate} gate.</p>
    <video controls preload="metadata" poster="frames/source-a.jpg" src="program.mp4"></video>
    <div class="grid">
      <div class="card"><div class="label">Mode</div><div class="value">${report.benchmarkMode}</div></div>
      <div class="card"><div class="label">Variant</div><div class="value">${report.syntheticVariant}</div></div>
      <div class="card"><div class="label">Control Mode</div><div class="value">${report.controlMode}</div></div>
      ${report.liveControlSchedule === undefined ? "" : `<div class="card"><div class="label">Schedule</div><div class="value">${report.liveControlSchedule}</div></div>`}
      <div class="card"><div class="label">x264 Preset</div><div class="value">${report.x264Preset}</div></div>
      <div class="card"><div class="label">Output</div><div class="value">${report.video.codec} ${report.video.width}x${report.video.height} @ ${report.video.frameRate}</div></div>
      <div class="card"><div class="label">Audio</div><div class="value">${report.audio.codec} ${report.audio.sampleRateHz}Hz ${report.audio.channels}ch</div></div>
      <div class="card"><div class="label">Realtime Factor</div><div class="value">${report.realtimeFactor.toFixed(2)}x</div></div>
      <div class="card"><div class="label">Runtime Commands</div><div class="value">${report.commandLog.length}</div></div>
      <div class="card"><div class="label">Fade</div><div class="value">${report.transitionFadeMs}ms</div></div>
      <div class="card"><div class="label">Slate Audio Delay</div><div class="value">${report.holdSlateAudioDelayMs}ms</div></div>
      ${liveDelayCards}
    </div>
    <h2>Command Timeline</h2>
    <div class="timeline">${report.commandTimeline
      .map((event) => `<div><strong>${event.atSeconds}s</strong> ${event.command}${event.scene ? ` (${event.scene})` : ""}${event.command === "switch_hold" ? ` - slate audio delayed ${report.holdSlateAudioDelayMs}ms` : ""}</div>`)
      .join("\n")}</div>
    ${runtimeCommands === "" ? "" : `<h2>Runtime Commands</h2><div class="timeline">${runtimeCommands}</div>`}
    <p>Playlist: <a href="hls/program.m3u8"><code>hls/program.m3u8</code></a></p>
    <p>Watch preview: <a href="program.mp4"><code>program.mp4</code></a></p>
    <h2>Acceptance</h2>
    <ul>${checks}</ul>
    ${diagnostics === "" ? "" : `<h2>Diagnostics</h2><ul>${diagnostics}</ul>`}
    <h2>Transition Evidence</h2>
    <div class="grid">${frameList}</div>
  </main>
</body>
</html>
`,
  );
}
