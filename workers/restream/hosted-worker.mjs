import { mkdirSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { VIDEO_PROFILES as QUALITY_PROFILES } from './broadcast-profiles.mjs';
import { DEFAULT_LIVE_CONTROL_PRESET, LIVE_CONTROL_MODES } from "./live-control.mjs";
import { run, writeSyntheticProgram } from "./hosted-program.mjs";
import {
  assertAccepted,
  checkPlaylist,
  checkWatchPreview,
  collectMediaEvidence,
  probePlaylist,
  verifyLiveControlFrameTiming,
  writeBenchmarkReport,
} from "./hosted-report.mjs";

const DEFAULT_QUALITY_GATE = "1080p60";
const ALLOWED_BENCHMARK_MODES = new Set(["dry-run", "ecs-fargate"]);
const ALLOWED_SYNTHETIC_VARIANTS = new Set(["static-transition", "live-control"]);
const ALLOWED_LIVE_CONTROL_SCHEDULES = new Set(["output-timeline", "wall-clock"]);
const ALLOWED_X264_PRESETS = new Set(["ultrafast", "superfast", "veryfast", "faster", "fast"]);
const DEFAULT_ARTIFACT_ROOT = process.env.AWS_EXECUTION_ENV
  ? "/tmp/vrdex-restream-worker-benchmark"
  : "artifacts/restream-worker-benchmark";
const DEFAULT_SYNTHETIC_VARIANT = "static-transition";
const DEFAULT_LIVE_CONTROL_SCHEDULE = "output-timeline";
const DEFAULT_X264_PRESET = "veryfast";
const DEFAULT_TRANSITION_FADE_MS = 500;
const DEFAULT_HOLD_SLATE_AUDIO_DELAY_MS = 750;
const DEFAULT_SYNTHETIC_DURATION_SECONDS = 12;
const DEFAULT_MAX_LIVE_DELAY_MS = 10000;

function requiredEnv(name) {
  const value = process.env[name];

  if (value === undefined || value.trim() === "") {
    throw new Error(`${name} is required.`);
  }

  return value.trim();
}

function optionalEnv(name) {
  const value = process.env[name];

  if (value === undefined || value.trim() === "") {
    return undefined;
  }

  return value.trim();
}

function requiredIntegerEnv(name) {
  const value = requiredEnv(name);

  if (!/^[0-9]+$/.test(value)) {
    throw new Error(`${name} must be a positive integer.`);
  }

  const parsed = Number(value);

  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`${name} must be a positive integer.`);
  }

  return parsed;
}

function optionalIntegerEnv(name, defaultValue, min, max) {
  const value = optionalEnv(name);

  if (value === undefined) {
    return defaultValue;
  }

  if (!/^[0-9]+$/.test(value)) {
    throw new Error(`${name} must be an integer between ${min} and ${max}.`);
  }

  const parsed = Number(value);

  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}.`);
  }

  return parsed;
}

function requiredUrlEnv(name) {
  const value = requiredEnv(name);

  try {
    const parsed = new URL(value);

    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      throw new Error(`${name} must use http or https.`);
    }
  } catch (error) {
    if (error instanceof Error && error.message.startsWith(`${name} must`)) {
      throw error;
    }

    throw new Error(`${name} must be a valid URL.`);
  }

  return value;
}

function listEnv(name, required) {
  const value = required ? requiredEnv(name) : optionalEnv(name);

  if (value === undefined) {
    return [];
  }

  const entries = value
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);

  if (required && entries.length === 0) {
    throw new Error(`${name} must include at least one reference name.`);
  }

  return entries;
}

function booleanEnv(name, defaultValue) {
  const value = optionalEnv(name);

  if (value === undefined) {
    return defaultValue;
  }

  if (value === "true") {
    return true;
  }

  if (value === "false") {
    return false;
  }

  throw new Error(`${name} must be true or false.`);
}

function timestamp() {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

async function uploadArtifacts(outputDir, s3Uri) {
  if (!s3Uri.startsWith("s3://")) {
    throw new Error("VRDEX_RESTREAM_ARTIFACT_S3_URI must start with s3://.");
  }

  const destination = `${s3Uri.replace(/\/+$/, "")}/${basename(outputDir)}/`;
  await run("aws", ["s3", "sync", outputDir, destination, "--no-progress"]);

  return destination;
}

async function runBenchmark(config) {
  await run("ffmpeg", ["-version"]);
  await run("ffprobe", ["-version"]);

  const outputDir = resolve(config.artifactRoot, timestamp());
  mkdirSync(outputDir, { recursive: true });
  const program = await writeSyntheticProgram(outputDir, config);
  const playlistSummary = checkPlaylist(outputDir, config.durationSeconds);
  const checkedWatchPreviewPath = checkWatchPreview(outputDir);
  const metadata = await probePlaylist(playlistSummary.playlistPath);
  const watchPreviewMetadata = await probePlaylist(checkedWatchPreviewPath);
  const media = collectMediaEvidence(outputDir, metadata, watchPreviewMetadata);
  const frameChecks =
    config.syntheticVariant === "live-control"
      ? await verifyLiveControlFrameTiming(checkedWatchPreviewPath, outputDir, program.programTimeline)
      : [];

  const report = writeBenchmarkReport(outputDir, config, { program, playlistSummary, media, frameChecks });

  const artifactS3Uri = optionalEnv("VRDEX_RESTREAM_ARTIFACT_S3_URI");
  const uploadedTo = artifactS3Uri === undefined ? undefined : await uploadArtifacts(outputDir, artifactS3Uri);

  assertAccepted(report);

  console.log(
    JSON.stringify({
      event: "restream_worker_benchmark_completed",
      artifact: outputDir,
      ...(uploadedTo === undefined ? {} : { uploadedTo }),
      benchmarkMode: config.benchmarkMode,
      syntheticVariant: report.syntheticVariant,
      controlMode: report.controlMode,
      ...(report.liveControlSchedule === undefined ? {} : { liveControlSchedule: report.liveControlSchedule }),
      qualityGate: config.qualityGate,
      configuredDurationSeconds: report.configuredDurationSeconds,
      durationSeconds: report.durationSeconds,
      realtimeFactor: Number(report.realtimeFactor.toFixed(3)),
      ...(report.liveControlDelay === undefined
        ? {}
        : {
            maxObservedLiveDelayMs: report.liveControlDelay.maxDelayMs,
            maxAllowedLiveDelayMs: report.liveControlDelay.maxAllowedDelayMs,
            averageLiveDelayMs: report.liveControlDelay.averageDelayMs,
            delayGrowthMsPerHour: report.liveControlDelay.delayGrowthMsPerHour,
          }),
      commandCount: report.commandLog.length,
      watchPreview: "program.mp4",
      transitionFadeMs: report.transitionFadeMs,
      holdSlateAudioDelayMs: report.holdSlateAudioDelayMs,
      x264Preset: report.x264Preset,
      frames: report.frames,
    }),
  );
}

function loadConfig() {
  const qualityGate = requiredEnv("VRDEX_RESTREAM_QUALITY_GATE");
  const qualityProfile = QUALITY_PROFILES[qualityGate];

  if (qualityProfile === undefined) {
    throw new Error("VRDEX_RESTREAM_QUALITY_GATE must be 1080p60, 1080p30, 720p60, or 720p30.");
  }

  const benchmarkMode = requiredEnv("VRDEX_RESTREAM_BENCHMARK_MODE");

  if (!ALLOWED_BENCHMARK_MODES.has(benchmarkMode)) {
    throw new Error("VRDEX_RESTREAM_BENCHMARK_MODE must be dry-run or ecs-fargate.");
  }

  const syntheticVariant = optionalEnv("VRDEX_RESTREAM_SYNTHETIC_VARIANT") ?? DEFAULT_SYNTHETIC_VARIANT;

  if (!ALLOWED_SYNTHETIC_VARIANTS.has(syntheticVariant)) {
    throw new Error("VRDEX_RESTREAM_SYNTHETIC_VARIANT must be static-transition or live-control.");
  }

  const liveControlSchedule = optionalEnv("VRDEX_RESTREAM_LIVE_CONTROL_SCHEDULE") ?? DEFAULT_LIVE_CONTROL_SCHEDULE;

  if (!ALLOWED_LIVE_CONTROL_SCHEDULES.has(liveControlSchedule)) {
    throw new Error("VRDEX_RESTREAM_LIVE_CONTROL_SCHEDULE must be output-timeline or wall-clock.");
  }

  const liveControlMode = optionalEnv("VRDEX_RESTREAM_LIVE_CONTROL_MODE") ?? DEFAULT_LIVE_CONTROL_PRESET.controlMode;

  if (!LIVE_CONTROL_MODES.has(liveControlMode)) {
    throw new Error("VRDEX_RESTREAM_LIVE_CONTROL_MODE must be overlay-alpha-volume-fade or hard-switch.");
  }

  const x264Preset = optionalEnv("VRDEX_RESTREAM_X264_PRESET") ?? DEFAULT_X264_PRESET;

  if (!ALLOWED_X264_PRESETS.has(x264Preset)) {
    throw new Error("VRDEX_RESTREAM_X264_PRESET must be ultrafast, superfast, veryfast, faster, or fast.");
  }

  requiredUrlEnv("CONVEX_URL");
  const syntheticOnly = booleanEnv("VRDEX_RESTREAM_SYNTHETIC_ONLY", true);
  const config = {
    qualityGate,
    qualityProfile,
    benchmarkMode,
    syntheticVariant,
    liveControlSchedule,
    liveControlMode,
    x264Preset,
    syntheticOnly,
    killSwitchParameter: requiredEnv("VRDEX_RESTREAM_KILL_SWITCH_SSM_PARAMETER"),
    secretRefNames: listEnv("VRDEX_RESTREAM_SECRET_REF_NAMES", !syntheticOnly),
    maxSessionSeconds: requiredIntegerEnv("VRDEX_RESTREAM_MAX_SESSION_SECONDS"),
    maxConcurrentWorkers: requiredIntegerEnv("VRDEX_RESTREAM_MAX_CONCURRENT_WORKERS"),
    durationSeconds: optionalIntegerEnv(
      "VRDEX_RESTREAM_SYNTHETIC_DURATION_SECONDS",
      DEFAULT_SYNTHETIC_DURATION_SECONDS,
      12,
      43200,
    ),
    maxLiveDelayMs: optionalIntegerEnv("VRDEX_RESTREAM_MAX_LIVE_DELAY_MS", DEFAULT_MAX_LIVE_DELAY_MS, 1000, 60000),
    transitionFadeMs: optionalIntegerEnv("VRDEX_RESTREAM_TRANSITION_FADE_MS", DEFAULT_TRANSITION_FADE_MS, 0, 2000),
    holdSlateAudioDelayMs: optionalIntegerEnv(
      "VRDEX_RESTREAM_HOLD_SLATE_AUDIO_DELAY_MS",
      DEFAULT_HOLD_SLATE_AUDIO_DELAY_MS,
      0,
      3000,
    ),
    zmqPythonCommand: optionalEnv("VRDEX_RESTREAM_ZMQ_PYTHON_COMMAND"),
    artifactRoot: optionalEnv("VRDEX_RESTREAM_ARTIFACT_ROOT") ?? DEFAULT_ARTIFACT_ROOT,
  };

  if (!syntheticOnly && config.secretRefNames.length === 0) {
    throw new Error("VRDEX_RESTREAM_SECRET_REF_NAMES must include at least one reference name for non-synthetic workers.");
  }

  if (config.durationSeconds > config.maxSessionSeconds) {
    throw new Error("VRDEX_RESTREAM_SYNTHETIC_DURATION_SECONDS must not exceed VRDEX_RESTREAM_MAX_SESSION_SECONDS.");
  }

  return config;
}

async function main() {
  const config = loadConfig();

  if (booleanEnv("VRDEX_RESTREAM_CONFIG_CHECK_ONLY", false)) {
    if (config.benchmarkMode !== "dry-run") {
      throw new Error("VRDEX_RESTREAM_CONFIG_CHECK_ONLY is allowed only in dry-run mode.");
    }

    console.log(
      JSON.stringify({
        event: "restream_worker_configuration_validated",
        benchmarkMode: config.benchmarkMode,
        syntheticVariant: config.syntheticVariant,
        liveControlSchedule: config.liveControlSchedule,
        liveControlMode: config.liveControlMode,
        x264Preset: config.x264Preset,
        qualityGate: config.qualityGate,
        durationSeconds: config.durationSeconds,
        maxLiveDelayMs: config.maxLiveDelayMs,
      }),
    );
    return;
  }

  await runBenchmark(config);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
