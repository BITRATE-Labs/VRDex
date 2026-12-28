import { parseMediaSettings, resolveDestinationProfile } from "../workers/restream/broadcast-profiles.mjs";
import { validateShape } from "../workers/restream/worker-allocation.mjs";
import { MARKER_SCHEMA } from "./event-source-markers.mjs";
import { validateMarkerRecord, assertMarkerEvidenceSize } from "./event-marker-evidence.mjs";
import {
  CAPTURED_TRANSPORT_ARTIFACTS,
  CAPTURED_TRANSPORT_ARTIFACT_LIMITS,
  isCapturedTransportApplicable,
} from "./event-captured-transport-artifacts.mjs";

export const BENCHMARK_SHAPES = Object.freeze(["4096:8192", "8192:16384", "2048:4096", "1024:2048"]);

function parseOptions(args) {
  const options = {};
  const keys = new Set(["preset", "cpu", "memory", "duration-seconds", "simulcast", "output-dir", "audio-bitrate"]);
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i]?.slice(2),
      value = args[i + 1];
    if (
      !args[i]?.startsWith("--") ||
      !keys.has(key) ||
      Object.hasOwn(options, key) ||
      !value ||
      value.startsWith("--")
    )
      throw Error("Invalid capacity arguments");
    options[key] = value;
  }
  for (const k of keys)
    if (k !== "audio-bitrate" && !Object.hasOwn(options, k)) throw Error("Missing capacity argument");
  return options;
}

export function parseCapacityArguments(args) {
  const options = parseOptions(args);
  const settings = parseMediaSettings({
    videoPreset: options.preset,
    audioBitrateKbps: Number(options["audio-bitrate"] ?? 320),
  });
  for (const key of ["cpu", "memory", "duration-seconds"])
    if (!/^\d+$/.test(options[key])) throw Error("Invalid numeric argument");
  const shape = validateShape({
    cpuUnits: Number(options.cpu),
    memoryMiB: Number(options.memory),
  });
  if (!BENCHMARK_SHAPES.includes(`${shape.cpuUnits}:${shape.memoryMiB}`)) throw Error("Unapproved benchmark shape");
  const durationSeconds = Number(options["duration-seconds"]);
  // This is a declared steady dual-decode interval; startup and transitions are extra.
  if (durationSeconds < 60 || durationSeconds > 1800) throw Error("Steady duration must be 60..1800 seconds");
  if (!["true", "false"].includes(options.simulcast)) throw Error("Invalid simulcast");
  if (!/^\/tmp\/event-capacity-[a-zA-Z0-9_-]{1,80}$/.test(options["output-dir"]))
    throw Error("Invalid private proof directory");
  return {
    settings,
    ...shape,
    durationSeconds,
    simulcastEnabled: options.simulcast === "true",
    outputDir: options["output-dir"],
  };
}

export function quantile(values, fraction) {
  if (!values.length || values.some((v) => !Number.isFinite(v))) throw Error("Incomplete resource samples");
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * fraction) - 1];
}

function invalidVideo(facts, p) {
  return (
    facts.videoCodec !== "h264" ||
    facts.width !== p.width ||
    facts.height !== p.height ||
    !Number.isFinite(facts.fps) ||
    facts.fps <= 0 ||
    Math.abs(facts.fps - p.frameRate) > 0.001 ||
    facts.pixelFormat !== "yuv420p"
  );
}

function invalidAudio(facts, p) {
  return (
    facts.audioCodec !== "aac" ||
    facts.channels !== 2 ||
    facts.sampleRate !== 48000 ||
    !(
      Number.isFinite(facts.audioKbps) &&
      facts.audioKbps >= p.audioBitrateKbps * 0.75 &&
      facts.audioKbps <= p.audioBitrateKbps * 1.25
    )
  );
}

function invalidPacketTiming(facts, p) {
  return (
    !(Number.isFinite(facts.maxGop) && facts.maxGop > 0 && facts.maxGop <= p.keyframeIntervalSeconds + 0.05) ||
    !(Number.isFinite(facts.maxGap) && facts.maxGap >= 0 && facts.maxGap < 0.2) ||
    facts.monotonic !== true
  );
}

function checkTransitionBindings(facts, transitions, proof) {
  if (!Array.isArray(facts.transitionMarkers) || facts.transitionMarkers.length !== transitions.length)
    throw Error("marker_transition_binding");
  transitions.forEach((c, i) => {
    const summary = facts.transitionMarkers[i];
    const watermark = proof.watermarks.find(
      (w) => w.selectionVideoPts === c.selection && w.identity === c.identity,
    );
    if (
      !watermark ||
      summary.identity !== c.identity ||
      summary.programTick !== watermark.selectionTick ||
      summary.sourcePts !== watermark.selectionSourcePts ||
      summary.start !== c.start / 90000 ||
      summary.end !== c.end / 90000 ||
      !Array.isArray(summary.pairs) ||
      summary.pairs.length !== c.pairs.length ||
      summary.pairs.some(
        (p, j) =>
          p.videoPts !== c.pairs[j].videoPts / 90000 ||
          p.audioPts !== c.pairs[j].audioSample / 48000 ||
          p.audioMinusVideoMs !== c.pairs[j].offsetNumerator / 720,
      )
    )
      throw Error("marker_transition_binding");
  });
}

function checkMarkerBinding(facts, settings, destination, p) {
  if (facts.markerSchema !== MARKER_SCHEMA) throw Error("marker_schema");
  if (facts.markerEvidence?.transportClock && destination !== "twitch") throw Error("marker_transport_destination");
  if (
    facts.markerEvidence?.transportClock &&
    (settings.videoPreset !== "720p30" ||
      settings.audioBitrateKbps !== 320 ||
      facts.markerEvidence.transportClock.fps !== p.frameRate)
  )
    throw Error("marker_transport_profile");
  const proof = validateMarkerRecord(facts.markerEvidence);
  const transitions = proof.contexts.filter((c) => c.kind === "transition");
  const steady = proof.contexts.filter((c) => c.kind === "steady");
  if (transitions.map((c) => c.identity).join(",") !== "a,b" || steady.map((c) => c.identity).join(",") !== "a,b")
    throw Error("marker_required_contexts");
  const allPairs = proof.contexts.flatMap((c) => c.pairs);
  const maximum = Math.max(...allPairs.map((p) => Math.abs(p.offsetNumerator / 720)));
  if (facts.markerCount !== allPairs.length || facts.avDriftMs !== maximum) throw Error("marker_summary_binding");
  checkTransitionBindings(facts, transitions, proof);
}

function validTransitions(facts) {
  const transitionValid =
    Array.isArray(facts.transitionMarkers) &&
    facts.transitionMarkers.map((r) => r.identity).join(",") === "a,b" &&
    facts.transitionMarkers.every(
      (r) =>
        r.complete === true &&
        Number.isSafeInteger(r.programTick) &&
        r.programTick >= 0 &&
        Number.isSafeInteger(r.sourcePts) &&
        Number.isFinite(r.start) &&
        Number.isFinite(r.end) &&
        Math.abs(r.end - r.start - 4) < 0.0001 &&
        Array.isArray(r.pairs) &&
        r.pairs.length >= 3 &&
        r.pairs.every(
          (pair) =>
            Number.isFinite(pair.videoPts) &&
            Number.isFinite(pair.audioPts) &&
            Number.isFinite(pair.audioMinusVideoMs) &&
            Math.abs(pair.audioMinusVideoMs - (pair.audioPts - pair.videoPts) * 1000) < 0.0001 &&
            Math.abs(pair.audioMinusVideoMs) <= 100 &&
            Math.abs(pair.audioMinusVideoMs) <= facts.avDriftMs + 0.0001,
        ),
    );
  return transitionValid;
}

function checkOutputQuality(facts) {
  const transitionValid = validTransitions(facts);
  if (
    !transitionValid ||
    facts.identities?.join(",") !== "a,b,slate" ||
    !(Number.isFinite(facts.avDriftMs) && facts.avDriftMs >= 0 && facts.avDriftMs <= 100) ||
    !(Number.isFinite(facts.visualPsnrDb) && facts.visualPsnrDb >= 28) ||
    !(Number.isSafeInteger(facts.markerCount) && facts.markerCount >= 3) ||
    !(Number.isFinite(facts.internalDelayMs) && facts.internalDelayMs >= 0 && facts.internalDelayMs < 2000)
  )
    throw Error("Output identity/quality/timing contract failed");
}

export function validateOutputFacts(facts, settings, destination) {
  const p = resolveDestinationProfile({ settings, destination });
  if (invalidVideo(facts, p) || invalidAudio(facts, p) || invalidPacketTiming(facts, p))
    throw Error("Output format/packet contract failed");
  checkMarkerBinding(facts, settings, destination, p);
  checkOutputQuality(facts);
  return facts;
}

const positive = (value) => typeof value === "number" && Number.isFinite(value) && value > 0;
const nonnegative = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0;

function checkReceiptRequest(r) {
  if (
    !r?.request ||
    !positive(r.request.durationSeconds) ||
    !positive(r.request.memoryMiB) ||
    typeof r.request.simulcastEnabled !== "boolean"
  )
    throw Error("Invalid receipt request");
  parseMediaSettings(r.request.settings);
  validateShape(r.request);
}

function checkMeasurements(r) {
  if (
    !["durationMs", "dualDecodeMs", "samples", "maxSampleGapMs"].every((key) => positive(r.steady?.[key])) ||
    !Number.isInteger(r.steady.samples) ||
    !nonnegative(r.steady.readinessLosses)
  )
    throw Error("Missing steady measurement");
  if (
    !nonnegative(r.resources?.cpuP95Percent) ||
    !positive(r.resources?.sampleCoverageMs) ||
    !positive(r.resources?.memoryPeakBytes)
  )
    throw Error("Missing resource measurement");
}

function checkTerminalCleanup(r) {
  if (
    r.schemaVersion !== 1 ||
    r.terminal !== true ||
    r.cleanup?.closed !== true ||
    r.cleanup?.liveChildren !== 0 ||
    r.cleanup?.liveGroups !== 0
  )
    throw Error("Missing terminal cleanup");
}

function checkSteadyInterval(r) {
  if (
    r.steady?.durationMs < r.request.durationSeconds * 1000 ||
    r.steady?.dualDecodeMs < r.request.durationSeconds * 1000 ||
    r.steady?.readinessLosses !== 0 ||
    r.steady?.samples < Math.floor(r.request.durationSeconds) ||
    r.steady?.maxSampleGapMs > 1500
  )
    throw Error("Incomplete healthy dual interval");
}

function checkResourceLimits(r) {
  if (
    !(r.resources?.cpuP95Percent < 80) ||
    !Number.isFinite(r.resources?.cpuP95Percent) ||
    r.resources?.sampleCoverageMs < r.request.durationSeconds * 1000 ||
    !(r.resources?.memoryPeakBytes > 0) ||
    r.resources?.memoryPeakBytes > r.request.memoryMiB * 1048576
  )
    throw Error("Capacity contract failed");
  if (
    !positive(r.maxCompressedBufferBytes) ||
    r.maxCompressedBufferBytes > 4194304 ||
    r.maxDecoders !== 2 ||
    r.maxAcquisitions !== 2
  )
    throw Error("Input bounds failed");
}

function checkDestinations(r) {
  const destinations = r.request.simulcastEnabled ? ["vrcdn", "twitch"] : ["vrcdn"];
  if (
    !Array.isArray(r.outputs) ||
    r.outputs.length !== destinations.length ||
    !destinations.every(
      (destination) => r.outputs.filter((output) => output?.destination === destination).length === 1,
    )
  )
    throw Error("Missing or duplicate output destination");
}

function checkTransportProfile(r) {
  const captureApplicable = r.request.simulcastEnabled && isCapturedTransportApplicable(r.request);
  const capturedOutput = r.outputs.find((output) => output.destination === "twitch")?.markerEvidence
    ?.transportClock;
  if (captureApplicable && (!capturedOutput || r.capturedTransport?.kind !== "physically-closed-transport"))
    throw Error("marker_transport_required");
  if (capturedOutput && !captureApplicable) throw Error("marker_transport_profile");
}

function checkReceiptOutputs(r) {
  checkDestinations(r);
  checkTransportProfile(r);
  for (const output of r.outputs) validateOutputFacts(output, r.request.settings, output.destination);
  assertMarkerEvidenceSize(r.outputs.map((output) => output.markerEvidence));
  if (Buffer.byteLength(JSON.stringify(r)) > 1048576) throw Error("marker_receipt_bound");
}

function checkArtifactBudget(r) {
  if (
    !r.artifacts?.length ||
    r.artifacts.some(
      (a) =>
        typeof a.sha256 !== "string" ||
        !/^([0-9a-f]{64})$/.test(a.sha256) ||
        !(
          positive(a.bytes) ||
          (CAPTURED_TRANSPORT_ARTIFACTS.includes(a.name) &&
            a.name.endsWith(".stderr") &&
            a.bytes === 0 &&
            a.sha256 === "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855")
        ) ||
        a.complete !== true,
    )
  )
    throw Error("Incomplete evidence artifacts");
  if (r.artifacts.reduce((sum, a) => sum + a.bytes, 0) > Math.ceil((r.request.durationSeconds + 180) * 1500000))
    throw Error("Incomplete evidence artifacts: total artifact budget");
}

function checkTransportArtifacts(r, clock) {
  const artifact = (name) => {
    const rows = r.artifacts.filter((a) => a.name === name);
    if (rows.length !== 1) throw Error("marker_transport_artifact");
    return rows[0];
  };
  for (const name of CAPTURED_TRANSPORT_ARTIFACTS)
    if (artifact(name).bytes > CAPTURED_TRANSPORT_ARTIFACT_LIMITS[name]) throw Error("marker_transport_artifact");
  for (const ref of [clock.evidence, clock.decoderEvidence]) {
    const a = artifact(ref.file);
    if (a.sha256 !== ref.sha256 || a.bytes !== ref.bytes) throw Error("marker_transport_artifact");
  }
  if (
    artifact("captured-decode-4.bin").sha256 !== clock.audioSha256 ||
    artifact("captured-decode-3.bin").sha256 !== clock.videoSha256
  )
    throw Error("marker_transport_artifact");
  if (r.capturedTransport?.kind !== "physically-closed-transport") throw Error("marker_transport_artifact");
  for (const binding of Object.values(r.capturedTransport.bindings ?? {})) {
    const a = artifact(binding.file.split(/[\\/]/).at(-1));
    if (a.sha256 !== binding.sha256 || a.bytes !== binding.bytes) throw Error("marker_transport_artifact");
  }
}

function checkOutputArtifacts(r) {
  for (const output of r.outputs) {
    const artifacts = r.artifacts.filter((a) => a.name === `${output.destination}.ts`);
    if (artifacts.length !== 1 || artifacts[0].sha256 !== output.markerEvidence.recordingSha256)
      throw Error("marker_artifact_binding");
    const clock = output.markerEvidence.transportClock;
    if (clock) checkTransportArtifacts(r, clock);
  }
}

export function validateCapacityReceipt(r) {
  checkReceiptRequest(r);
  checkMeasurements(r);
  checkTerminalCleanup(r);
  checkSteadyInterval(r);
  checkResourceLimits(r);
  checkReceiptOutputs(r);
  checkArtifactBudget(r);
  checkOutputArtifacts(r);
  return r;
}

const markerFailureCodes = new Set([
  "marker_arithmetic",
  "marker_audio_conservation",
  "marker_audio_continuity",
  "marker_audio_metadata",
  "marker_audio_range",
  "marker_candidate_bound",
  "marker_carry_reference",
  "marker_carry_watermark",
  "marker_context",
  "marker_context_bound",
  "marker_context_conservation",
  "marker_context_identity",
  "marker_context_partition",
  "marker_context_tuple",
  "marker_context_window",
  "marker_context_wire",
  "marker_count",
  "marker_encoded_flash_count",
  "marker_encoded_flash_watermark",
  "marker_episode_bound",
  "marker_episode_count_bound",
  "marker_episode_range",
  "marker_episode_reference",
  "marker_episode_tuple",
  "marker_evidence_bound",
  "marker_failed_fit",
  "marker_fit_guard",
  "marker_fit_range",
  "marker_fit_summary",
  "marker_fit_tuple",
  "marker_full_completeness",
  "marker_full_fragment_overlap",
  "marker_identity_bound",
  "marker_identity_extent",
  "marker_identity_missing",
  "marker_identity_predecessor",
  "marker_identity_selection",
  "marker_identity_sequence",
  "marker_identity_visual",
  "marker_identity_watermark",
  "marker_integer",
  "marker_local_bound",
  "marker_local_conservation",
  "marker_local_pair",
  "marker_local_tuple",
  "marker_metadata_integer",
  "marker_metadata_line_bound",
  "marker_metadata_protocol",
  "marker_missing_field",
  "marker_nonfinite",
  "marker_partition_conservation",
  "marker_pcm_length",
  "marker_pcm_type",
  "marker_prelude",
  "marker_preselection_coverage",
  "marker_record_conservation",
  "marker_recording_binding",
  "marker_reference_bound",
  "marker_rejected_classification",
  "marker_residual_bound",
  "marker_schema",
  "marker_scratch_bound",
  "marker_selection_alignment",
  "marker_selection_watermark",
  "marker_source_classification",
  "marker_steady_full_count",
  "marker_steady_identity",
  "marker_steady_window",
  "marker_transition_coverage",
  "marker_transition_full_count",
  "marker_unmatched_eof",
  "marker_unsubmitted_source_pulse",
  "marker_video_continuity",
  "marker_video_payload",
  "marker_visual_bound",
  "marker_visual_conservation",
  "marker_visual_reference",
  "marker_visual_unmatched_eof",
  "marker_watermark",
  "marker_window",
]);
const markerContextReasons = new Set([
  "av_out_of_bounds",
  "duplicate_episode_use",
  "duplicate_source_candidate",
  "foreign_interval",
  "fragment_multiple_episode",
  "fragment_multiple_visual",
  "incomplete_context_coverage",
  "missing_audio",
  "mixed_competitor",
  "unaccounted_episode",
  "unknown_competitor",
]);

/** Safe bounded failure facts, never arbitrary provider or exception text. */
export function markerFailureDetails(error) {
  const message = error?.message;
  if (markerFailureCodes.has(message)) return { code: message, reasons: [] };
  if (typeof message !== "string" || !message.startsWith("marker_context_failure:") || message.length > 512)
    return undefined;
  const reasons = message.slice("marker_context_failure:".length).split(",");
  if (
    reasons.length < 1 ||
    reasons.length > 16 ||
    new Set(reasons).size !== reasons.length ||
    reasons.some((r) => !markerContextReasons.has(r))
  )
    return undefined;
  return { code: "marker_context_failure", reasons: reasons.sort() };
}
