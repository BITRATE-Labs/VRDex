import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import {
  DEFAULT_LIVE_CONTROL_PRESET,
  FFmpegProcess,
  ProgramController,
  ZmqCommandClient,
  buildSyntheticLiveControlFfmpegArgs,
  sleep,
} from "./live-control.mjs";

export function roundMetric(value) {
  return Number(value.toFixed(3));
}

function buildTimeline(durationSeconds) {
  const holdAtSeconds = roundMetric(durationSeconds / 3);
  const sourceAtSeconds = roundMetric((durationSeconds * 2) / 3);

  return [
    { atSeconds: 0, command: "start_program", scene: "source-a", audio: "source-a-tone-440hz" },
    { atSeconds: holdAtSeconds, command: "switch_hold", scene: "hold-slate", audio: "hold-tone-220hz" },
    {
      atSeconds: sourceAtSeconds,
      command: "switch_source",
      targetSourceKey: "source-b",
      scene: "source-b",
      audio: "source-b-tone-880hz",
    },
    { atSeconds: durationSeconds, command: "stop_program" },
  ];
}

export function buildFrameSamples(programTimeline) {
  return [
    { label: "source-a", seconds: roundMetric(programTimeline[1].atSeconds / 2) },
    { label: "hold-slate", seconds: roundMetric((programTimeline[1].atSeconds + programTimeline[2].atSeconds) / 2) },
    { label: "source-b", seconds: roundMetric((programTimeline[2].atSeconds + programTimeline[3].atSeconds) / 2) },
  ];
}

function scalePixels(value, total) {
  return Math.round(value * total);
}

export function run(command, args, { inherit = false, binary = false } = {}) {
  return new Promise((resolvePromise, reject) => {
    const stdio = inherit ? "inherit" : ["ignore", "pipe", "pipe"];
    const child = spawn(command, args, { stdio });
    const output = { stdout: "", stderr: "" };
    const chunks = [];
    if (!inherit) {
      child.stdout.on("data", (chunk) => {
        if (binary) chunks.push(chunk);
        else output.stdout += chunk;
      });
      child.stderr.on("data", (chunk) => {
        output.stderr += chunk;
      });
    }

    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) {
        const detail = output.stderr ? `\n${output.stderr}` : "";
        reject(new Error(`${command} exited with ${code}${detail}`));
        return;
      }
      if (binary) output.stdout = Buffer.concat(chunks);
      resolvePromise(output);
    });
  });
}

function sceneImageArguments(imagePath, profile, backgroundColor, rectangles, captions) {
  const boxes = rectangles.map(
    ([x, y, width, height, color, thickness]) =>
      `drawbox=x=${scalePixels(x, profile.width)}:y=${scalePixels(y, profile.height)}:w=${scalePixels(width, profile.width)}:h=${scalePixels(height, profile.height)}:color=${color}:t=${thickness}`,
  );

  return [
    "-hide_banner",
    "-y",
    "-f",
    "lavfi",
    "-i",
    `color=c=${backgroundColor}:size=${profile.width}x${profile.height}:rate=1`,
    "-vf",
    [
      "format=rgba",
      ...boxes,
      ...captions,
      "format=rgb24",
    ].join(","),
    "-frames:v",
    "1",
    "-update",
    "1",
    imagePath,
  ];
}

async function writeHoldSlateImage(imagePath, profile) {
  const titleSize = Math.max(56, Math.round(profile.height * 0.089));
  const bodySize = Math.max(28, Math.round(profile.height * 0.039));
  const rectangles = [
    [0.094, 0.139, 0.812, 0.722, "0x111827@0.96", "fill"],
    [0.13, 0.204, 0.74, 0.593, "0x334155@0.55", "6"],
    [0.224, 0.296, 0.448, 0.333, "0x0ea5e9@0.22", "fill"],
    [0.266, 0.361, 0.365, 0.204, "0x38bdf8@0.22", "8"],
  ];
  const captions = [
    `drawtext=text='VRDex Hold Slate':fontcolor=white:fontsize=${titleSize}:x=(w-text_w)/2:y=${scalePixels(0.657, profile.height)}`,
    `drawtext=text='Standby mix resumes after the slate delay':fontcolor=0xcbd5e1:fontsize=${bodySize}:x=(w-text_w)/2:y=${scalePixels(0.764, profile.height)}`,
  ];
  await run("ffmpeg", sceneImageArguments(imagePath, profile, "0x020617", rectangles, captions));
}

const liveControlScenes = {
  "source-a": {
    color: "0x2563eb",
    matches: ({ r, g, b }) => b > r + 45 && b > g + 25,
    title: "Source A",
    subtitle: "Runtime controlled input",
  },
  "hold-slate": {
    color: "0x020617",
    matches: ({ r, g, b }) => r < 95 && g < 105 && b < 130,
    title: "VRDex Hold Slate",
    subtitle: "Slate audio starts after the live delay",
  },
  "source-b": {
    color: "0xf97316",
    matches: ({ r, g, b }) => r > 120 && g > 55 && b < 90,
    title: "Source B",
    subtitle: "Runtime controlled input",
  },
};

export function classifyLiveControlColor(color) {
  for (const [label, scene] of Object.entries(liveControlScenes)) {
    if (scene.matches(color)) return label;
  }
  return "unknown";
}

async function writeLiveControlSceneImage(outputPath, scene, profile) {
  const titleSize = Math.max(60, Math.round(profile.height * 0.096));
  const bodySize = Math.max(28, Math.round(profile.height * 0.039));
  const rectangles = [
    [0.089, 0.13, 0.823, 0.741, "0x0f172a@0.38", "fill"],
    [0.13, 0.213, 0.74, 0.574, "0xffffff@0.14", "6"],
    [0.234, 0.324, 0.427, 0.241, "0x020617@0.30", "fill"],
  ];
  const captions = [
    `drawtext=text='${scene.title}':fontcolor=white:fontsize=${titleSize}:x=(w-text_w)/2:y=${scalePixels(0.648, profile.height)}`,
    `drawtext=text='${scene.subtitle}':fontcolor=0xe5e7eb:fontsize=${bodySize}:x=(w-text_w)/2:y=${scalePixels(0.759, profile.height)}`,
  ];
  await run("ffmpeg", sceneImageArguments(outputPath, profile, scene.color, rectangles, captions));
}

async function writeLiveControlSceneImages(framesDir, profile) {
  const paths = {};

  for (const [key, scene] of Object.entries(liveControlScenes)) {
    const outputPath = join(framesDir, `${key}-input.png`);
    await writeLiveControlSceneImage(outputPath, scene, profile);
    paths[key] = outputPath;
  }

  return paths;
}

async function remuxWatchPreview(playlistPath, watchPreviewPath) {
  await run("ffmpeg", ["-hide_banner", "-y", "-i", playlistPath, "-c", "copy", "-movflags", "+faststart", watchPreviewPath]);
}

async function extractEvidenceFrames(playlistPath, framesDir, programTimeline) {
  for (const { label, seconds } of buildFrameSamples(programTimeline)) {
    await run("ffmpeg", [
      "-hide_banner",
      "-y",
      "-ss",
      String(seconds),
      "-i",
      playlistPath,
      "-frames:v",
      "1",
      "-update",
      "1",
      join(framesDir, `${label}.jpg`),
    ]);
  }
}

async function waitForFfmpegOutput(ffmpeg, elapsedMs) {
  const startedAt = performance.now();
  const timeoutMs = Math.max(30000, elapsedMs * 12);

  while (ffmpeg.getProgressMs() < elapsedMs) {
    if (ffmpeg.closed) {
      throw new Error(`FFmpeg exited before output reached ${(elapsedMs / 1000).toFixed(3)}s.`);
    }

    if (performance.now() - startedAt > timeoutMs) {
      throw new Error(`Timed out waiting for FFmpeg output to reach ${(elapsedMs / 1000).toFixed(3)}s.`);
    }

    await sleep(25);
  }
}

function prepareSyntheticProgram(outputDir, config) {
  const hlsDir = join(outputDir, "hls");
  const framesDir = join(outputDir, "frames");
  mkdirSync(hlsDir, { recursive: true });
  mkdirSync(framesDir, { recursive: true });
  const programTimeline = buildTimeline(config.durationSeconds);
  writeFileSync(join(outputDir, "command-timeline.json"), `${JSON.stringify(programTimeline, null, 2)}\n`);
  return { hlsDir, framesDir, programTimeline };
}

async function writeStaticSyntheticProgram(outputDir, config) {
  const { hlsDir, framesDir, programTimeline } = prepareSyntheticProgram(outputDir, config);

  const holdSlateImage = join(framesDir, "hold-slate-input.png");
  await writeHoldSlateImage(holdSlateImage, config.qualityProfile);

  const playlistPath = join(hlsDir, "program.m3u8");
  const segmentPattern = join(hlsDir, "program-%03d.ts");
  const segmentSeconds = config.durationSeconds / 3;
  const fadeSeconds = config.transitionFadeMs / 1000;
  const fadeOutStart = segmentSeconds - fadeSeconds;
  const holdAudioDelaySeconds = config.holdSlateAudioDelayMs / 1000;
  const started = performance.now();

  await run("ffmpeg", [
    "-hide_banner",
    "-y",
    "-f",
    "lavfi",
    "-i",
    `testsrc2=size=${config.qualityProfile.width}x${config.qualityProfile.height}:rate=${config.qualityProfile.frameRate}:duration=${segmentSeconds}`,
    "-f",
    "lavfi",
    "-i",
    `sine=frequency=440:sample_rate=48000:duration=${segmentSeconds}`,
    "-loop",
    "1",
    "-framerate",
    String(config.qualityProfile.frameRate),
    "-t",
    String(segmentSeconds),
    "-i",
    holdSlateImage,
    "-f",
    "lavfi",
    "-i",
    `sine=frequency=220:sample_rate=48000:duration=${segmentSeconds}`,
    "-f",
    "lavfi",
    "-i",
    `smptebars=size=${config.qualityProfile.width}x${config.qualityProfile.height}:rate=${config.qualityProfile.frameRate}:duration=${segmentSeconds}`,
    "-f",
    "lavfi",
    "-i",
    `sine=frequency=880:sample_rate=48000:duration=${segmentSeconds}`,
    "-filter_complex",
    [
      `[0:v]format=yuv420p,setsar=1,setpts=PTS-STARTPTS,fade=t=out:st=${fadeOutStart}:d=${fadeSeconds}[v0]`,
      `[1:a]pan=stereo|c0=c0|c1=c0,asetpts=PTS-STARTPTS,afade=t=out:st=${fadeOutStart}:d=${fadeSeconds}[a0]`,
      `[2:v]format=yuv420p,setsar=1,setpts=PTS-STARTPTS,fade=t=in:st=0:d=${fadeSeconds},fade=t=out:st=${fadeOutStart}:d=${fadeSeconds}[v1]`,
      `[3:a]pan=stereo|c0=c0|c1=c0,adelay=${config.holdSlateAudioDelayMs}|${config.holdSlateAudioDelayMs},atrim=0:${segmentSeconds},afade=t=in:st=${holdAudioDelaySeconds}:d=${fadeSeconds},afade=t=out:st=${fadeOutStart}:d=${fadeSeconds},asetpts=PTS-STARTPTS[a1]`,
      `[4:v]format=yuv420p,setsar=1,setpts=PTS-STARTPTS,fade=t=in:st=0:d=${fadeSeconds}[v2]`,
      `[5:a]pan=stereo|c0=c0|c1=c0,asetpts=PTS-STARTPTS,afade=t=in:st=0:d=${fadeSeconds}[a2]`,
      "[v0][a0][v1][a1][v2][a2]concat=n=3:v=1:a=1[v][a]",
    ].join(";"),
    "-map",
    "[v]",
    "-map",
    "[a]",
    "-c:v",
    "libx264",
    "-preset",
    config.x264Preset,
    "-tune",
    "zerolatency",
    "-profile:v",
    "high",
    "-level:v",
    "4.2",
    "-pix_fmt",
    "yuv420p",
    "-r",
    String(config.qualityProfile.frameRate),
    "-g",
    String(config.qualityProfile.frameRate),
    "-keyint_min",
    String(config.qualityProfile.frameRate),
    "-sc_threshold",
    "0",
    "-b:v",
    `${config.qualityProfile.videoBitrateKbps}k`,
    "-maxrate",
    `${config.qualityProfile.videoBitrateKbps}k`,
    "-bufsize",
    `${config.qualityProfile.videoBitrateKbps * 2}k`,
    "-c:a",
    "aac",
    "-b:a",
    "192k",
    "-ar",
    "48000",
    "-ac",
    "2",
    "-f",
    "hls",
    "-hls_time",
    "2",
    "-hls_playlist_type",
    "vod",
    "-hls_flags",
    "independent_segments",
    "-hls_segment_filename",
    segmentPattern,
    playlistPath,
  ]);

  const encodeElapsedSeconds = (performance.now() - started) / 1000;
  const watchPreviewPath = join(outputDir, "program.mp4");

  await remuxWatchPreview(playlistPath, watchPreviewPath);
  await extractEvidenceFrames(playlistPath, framesDir, programTimeline);

  return { encodeElapsedSeconds, watchPreviewPath, controlMode: "static-transition", commandLog: [], programTimeline };
}

async function writeLiveControlSyntheticProgram(outputDir, config) {
  const { hlsDir, framesDir, programTimeline } = prepareSyntheticProgram(outputDir, config);

  const scenePaths = await writeLiveControlSceneImages(framesDir, config.qualityProfile);
  const playlistPath = join(hlsDir, "program.m3u8");
  const watchPreviewPath = join(outputDir, "program.mp4");
  const commandLog = [];
  const scheduleByOutput = config.liveControlSchedule === "output-timeline";
  const ffmpegArgs = buildSyntheticLiveControlFfmpegArgs({
    scenePaths,
    hlsDir,
    playlistPath,
    width: config.qualityProfile.width,
    height: config.qualityProfile.height,
    frameRate: config.qualityProfile.frameRate,
    videoBitrateKbps: config.qualityProfile.videoBitrateKbps,
    durationSeconds: config.durationSeconds,
    controlMode: config.liveControlMode,
    x264Preset: config.x264Preset,
    progressPipe: scheduleByOutput,
  });
  const started = performance.now();
  const ffmpeg = new FFmpegProcess(ffmpegArgs);
  const client = new ZmqCommandClient(DEFAULT_LIVE_CONTROL_PRESET.controlPort, {
    pythonCommand: config.zmqPythonCommand,
  });
  const controller = new ProgramController(client, {
    commandLog,
    ...(scheduleByOutput
      ? {
          startedAt: 0,
          now: () => ffmpeg.getProgressMs(),
          waitUntil: (elapsedMs) => waitForFfmpegOutput(ffmpeg, elapsedMs),
        }
      : {}),
    preset: {
      controlMode: config.liveControlMode,
      fadeMs: config.transitionFadeMs,
      holdAudioDelayMs: config.holdSlateAudioDelayMs,
    },
  });

  try {
    await Promise.all([
      controller.runProofTimeline({
        holdAtMs: programTimeline[1].atSeconds * 1000,
        sourceAtMs: programTimeline[2].atSeconds * 1000,
      }),
      ffmpeg.wait(),
    ]);
  } catch (error) {
    ffmpeg.stop();
    throw error;
  } finally {
    client.close();
  }

  const encodeElapsedSeconds = (performance.now() - started) / 1000;
  await remuxWatchPreview(playlistPath, watchPreviewPath);
  await extractEvidenceFrames(playlistPath, framesDir, programTimeline);
  writeFileSync(join(outputDir, "controller-events.json"), `${JSON.stringify(commandLog, null, 2)}\n`);
  const progressSamples = ffmpeg.getProgressSamples();
  writeFileSync(join(outputDir, "progress-samples.json"), `${JSON.stringify(progressSamples, null, 2)}\n`);

  return {
    encodeElapsedSeconds,
    watchPreviewPath,
    controlMode: config.liveControlMode,
    liveControlSchedule: config.liveControlSchedule,
    commandLog,
    progressSamples,
    programTimeline,
  };
}

export async function writeSyntheticProgram(outputDir, config) {
  if (config.syntheticVariant === "live-control") {
    return writeLiveControlSyntheticProgram(outputDir, config);
  }

  return writeStaticSyntheticProgram(outputDir, config);
}
