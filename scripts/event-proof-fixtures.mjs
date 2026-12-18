import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer, request as httpRequest } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { createEventOutputs } from "../workers/restream/output-sender.mjs";
import { createProgramRenderer } from "../workers/restream/program-renderer.mjs";
import { createSourceRelay } from "../workers/restream/source-relay.mjs";
import { createEventWorker } from "../workers/restream/event-worker.mjs";
import { createInputManager } from "../workers/restream/input-manager.mjs";
import { initialAutomaticSlot } from "../workers/restream/operator-control.mjs";

/** Test transport, with the same immediate-handle lifecycle as production. */
export function syntheticInputs(resolve = (source) => source.publicUrl, relay) {
  const create = ({ source }) =>
    relay
      ? relay.createInput({ source: { ...source, type: "vrcdn_link" } })
      : {
          transportReady: Promise.resolve()
            .then(() => resolve(source))
            .then((url) => ({ url })),
          dispose: async () => {},
        };
  return createInputManager({
    createVrcdnInput: create,
    createTwitchInput: create,
  });
}

/** In-memory v2 authority for local media proofs. Real v2 backend responses pass
 * through unchanged. Fixture commands are pinned once, Begin preserves expiry,
 * promotion commits before encoded acknowledgement, and Cut supersedes eagerly.
 */
export function createProofControl(base) {
  let configuration,
    serverNow = 0,
    intent,
    intentSequence = 0,
    pending,
    real = false,
    observed;
  const commands = new Map(),
    versions = new Map();
  function project(value) {
    const sources = value.sources.map((s) => {
      const prior = versions.get(s.id),
        revision =
          s.revision ?? (prior && prior.url !== s.publicUrl ? prior.revision + 1 : (prior?.revision ?? 1));
      versions.set(s.id, { url: s.publicUrl, revision });
      return {
        ...s,
        revision,
        eventSlotId: value.slots.find((slot) => slot.sourceId === s.id)?.slotKey,
      };
    });
    if (!intent) intentSequence = value.intentSequence ?? 0;
    intent ??=
      value.committedIntent ??
      (value.mode === "manual" && value.currentSourceId
        ? {
            kind: "manual",
            sourceId: value.currentSourceId,
            revision: sources.find((s) => s.id === value.currentSourceId)?.revision ?? 1,
          }
        : value.mode === "hold"
          ? { kind: "slate" }
          : { kind: "automatic" });
    configuration = {
      ...value,
      sources,
      controlProtocolVersion: 2,
      mediaSettings: value.mediaSettings ?? {
        videoPreset: "720p30",
        audioBitrateKbps: 160,
      },
      committedIntent: intent,
      intentSequence,
      pendingOperation: pending,
    };
    return structuredClone(configuration);
  }
  function adjacentSource(type) {
    const index = configuration.slots.findIndex(
      (s) => s.sourceId === (observed?.sourceId ?? intent.sourceId),
    );
    const next = type.includes("previous")
      ? configuration.slots[index - 1]
      : index >= 0
        ? configuration.slots[index + 1]
        : initialAutomaticSlot(configuration.slots, serverNow);
    if (next?.available) return configuration.sources.find((s) => s.id === next.sourceId);
  }
  function chooseSource(command, type) {
    if (type === "hold_current")
      return configuration.sources.find((s) => s.id === observed?.sourceId || s.id === intent.sourceId);
    else if (type === "switch_source" || type === "take_source")
      return configuration.sources.find((s) => s.id === command.targetSourceId);
    else if (type === "set_automatic_mode") {
      const slot = initialAutomaticSlot(configuration.slots, serverNow);
      if (slot?.startAt <= serverNow) return configuration.sources.find((s) => s.id === slot.sourceId);
    } else if (type !== "cut_to_slate") return adjacentSource(type);
  }
  function controlTarget(type, chosen) {
    return chosen
      ? {
          kind: "source",
          mode: type === "set_automatic_mode" ? "automatic" : "manual",
          source: {
            sourceId: chosen.id,
            revision: chosen.revision,
            slotKey: chosen.eventSlotId ?? `manual-${chosen.id}`,
          },
        }
      : {
          kind: "slate",
          mode: type === "set_automatic_mode" ? "automatic" : "slate",
        };
  }
  function pin(command) {
    if (commands.has(command._id)) return commands.get(command._id);
    const type = command.commandType === "switch_hold" ? "cut_to_slate" : command.commandType;
    if (
      ["start_program", "stop_program"].includes(type) ||
      ![
        "switch_source",
        "take_source",
        "hold_current",
        "cut_to_slate",
        "set_automatic_mode",
        "next_slot",
        "switch_next",
        "previous_slot",
        "switch_previous",
      ].includes(type)
    )
      return command;
    const chosen = chooseSource(command, type);
    const target = controlTarget(type, chosen);
    const operation = {
      ...command,
      commandType: type,
      controlTarget: target,
      controlPhase: type === "cut_to_slate" ? "promoting" : "preparing",
      unavailable: !chosen && !["set_automatic_mode", "cut_to_slate"].includes(type),
    };
    commands.set(command._id, operation);
    pending = operation;
    if (type === "cut_to_slate") {
      intent = { kind: "slate" };
      intentSequence = command.sequence;
    }
    return operation;
  }
  async function transitionCommand(name, args) {
    const command = commands.get(args.commandId);
    if (!command || command !== pending) return { kind: "superseded" };
    if (name === "beginPreparation") {
      command.preparationExpiresAt ??= serverNow + 15000;
      return {
        kind: "ok",
        preparationExpiresAt: command.preparationExpiresAt,
      };
    }
    if (command.unavailable) {
      await base("acknowledgeCommand", {
        commandId: command._id,
        sequence: command.sequence,
        outcome: "failed",
        failureReason: "source_unavailable",
      });
      pending = undefined;
      return { kind: "failed", reason: "source_unavailable" };
    }
    if (JSON.stringify(args.target) !== JSON.stringify(command.controlTarget))
      throw Error("Unpinned promotion");
    command.controlPhase = "promoting";
    intentSequence = command.sequence;
    const target = command.controlTarget;
    intent =
      target.mode === "automatic"
        ? { kind: "automatic" }
        : target.kind === "slate"
          ? { kind: "slate" }
          : {
              kind: "manual",
              sourceId: target.source.sourceId,
              revision: target.source.revision,
            };
    return { kind: "ok", intentSequence };
  }

  function projectReply(name, args, result) {
    if (result.configuration) {
      real = result.configuration.controlProtocolVersion === 2;
      if (real) return result;
      serverNow = result.serverNow;
      return { ...result, configuration: project(result.configuration) };
    }
    if (real) return result;
    if (name === "claimCommands") return { ...result, commands: result.commands.map(pin) };
    if (name === "observeProgram") {
      observed = args;
      return result.accepted === false ? { kind: "fenced" } : { kind: "ok" };
    }
    if (name === "acknowledgeCommand") {
      if (pending?._id === args.commandId) pending = undefined;
      if (args.observedSourceId) observed = { sourceId: args.observedSourceId };
      return result.accepted === false ? { kind: "fenced" } : { kind: "ok" };
    }
    return result;
  }
  return async (name, args, signal) => {
    if (!real && ["beginPreparation", "promoteOperation"].includes(name))
      return transitionCommand(name, args);
    const result = await base(name, args, signal);
    return projectReply(name, args, result);
  };
}

/** Convenience for proof-only authority; production has no legacy interpreter. */
export function createProofWorker(options) {
  return createEventWorker({
    ...options,
    control: createProofControl(options.control),
  });
}

/** Keep both the RTMP receiver and the sender's last argument on loopback. */
export function createLocalProofMedia(file, configuration, rendererOptions) {
  const destination = "rtmp://127.0.0.1:19881/live";
  const receiver = spawn("ffmpeg", [
    "-hide_banner", "-loglevel", "error", "-listen", "1", "-i", destination + "/test-key",
    "-c", "copy", "-f", "mpegts", "-y", file,
  ], { stdio: "ignore" });
  const renderer = createProgramRenderer(rendererOptions);
  const outputs = createEventOutputs({
    configuration,
    resolveCredential: () => JSON.stringify({
      rtmpUrl: "rtmp://uk.ingest.vrcdn.live/live",
      streamKey: "test-key",
    }),
    spawnForDestination: () => (command, args, options) => {
      const local = [...args];
      local[local.length - 1] = destination;
      return spawn(command, local, options);
    },
  });
  return { receiver, renderer, outputs };
}

/** Only provider DNS and transport are synthetic. The relay still validates and pins the IP. */
export async function startProofRelay(configuration) {
  const sources = new Set();
  const providerRequests = [];
  const sourceIdentities = new WeakMap();
  const unavailable = new Set(["b"]);
  const hasC = configuration.sources.some((source) => source.id === "c");
  const provider = createServer((req, res) => {
    providerRequests.push({ path: req.url, at: Date.now() });
    const b = req.url.includes("proof-b");
    const c = hasC && req.url.includes("proof-c");
    const id = b ? "b" : c ? "c" : "a";
    if (unavailable.has(id)) {
      res.writeHead(503).end();
      return;
    }
    const rotated = req.url.includes("-v2");
    const color = b ? "green" : c || rotated ? "blue" : "red";
    const frequency = b ? 880 : rotated ? 660 : 440;
    res.writeHead(200, { "content-type": "video/mp2t" });
    const child = spawn("ffmpeg", [
      "-hide_banner", "-loglevel", "error",
      "-re", "-f", "lavfi", "-i", "color=c=" + color + ":s=1280x720:r=30",
      "-re", "-f", "lavfi", "-i", "sine=frequency=" + frequency + ":sample_rate=48000",
      "-c:v", "libx264", "-threads", "1", "-preset", "ultrafast", "-tune", "zerolatency",
      "-g", "30", "-c:a", "aac", "-f", "mpegts", "pipe:1",
    ], { stdio: ["ignore", "pipe", "ignore"] });
    sources.add(child);
    sourceIdentities.set(child, id);
    child.stdout.pipe(res);
    res.on("close", () => child.kill("SIGKILL"));
    child.on("exit", () => sources.delete(child));
  });
  await new Promise((resolve) => provider.listen(0, "127.0.0.1", resolve));
  const relay = await createSourceRelay({
    resolveAddresses: async () => [{ address: "93.184.216.34", family: 4 }],
    requestSource: (url, options, callback) => {
      options.lookup(url.hostname, {}, (error, address) => {
        assert.equal(error, null);
        assert.equal(address, "93.184.216.34");
      });
      return httpRequest("http://127.0.0.1:" + provider.address().port + url.pathname, callback);
    },
  });
  return { sources, sourceIdentities, provider, providerRequests, relay, unavailable };
}

/** One mutable command queue and independent observation history per proof. */
export function createCommandProof({
  configuration, renderer, outputs, inputs, metric, recordRendered, sampleDetails, stoppedDetails,
}) {
  const samples = [];
  const acknowledgements = [];
  const observations = [];
  let commands = [];
  let sequence = 0;
  let renewals = 0;

  async function control(name, args) {
    if (name === "acquireSession" || name === "renewSession") {
      if (name === "renewSession") renewals++;
      return {
        granted: true, epoch: 1, serverNow: Date.now(), expiresAt: Date.now() + 30000,
        renewAfterMs: 10000, configuration: structuredClone(configuration),
      };
    }
    if (name === "refreshConfiguration") {
      return { granted: true, serverNow: Date.now(), configuration: structuredClone(configuration) };
    }
    if (name === "claimCommands") return { granted: true, commands };
    if (name === "acknowledgeCommand") {
      const ack = { at: Date.now() };
      if (recordRendered) {
        ack.renderedSourceId = renderer.getState().renderedSourceId ?? null;
        ack.outputMs = renderer.getState().outputMs;
      }
      acknowledgements.push({ ...ack, ...args });
      commands = [];
    }
    if (name === "observeProgram") observations.push({ at: Date.now(), ...args });
    return { accepted: true };
  }

  const worker = createProofWorker({
    identity: { eventId: "local", sessionId: "command-proof", workerId: "command-proof", epoch: 0 },
    renderer, outputs, inputs, metric, control, checkEnabled: async () => true,
  });

  async function step() {
    await worker.tick();
    await sleep(250);
    assert.equal(worker.getState().stopped, false, stoppedDetails?.(worker));
    const state = renderer.getState();
    samples.push({
      at: Date.now(),
      ...sampleDetails?.(state),
      source: state.renderedSourceId ?? null,
      publishing: outputs.getState().publishing,
      mode: worker.getState().mode,
      current: worker.getState().current?.sourceId,
    });
  }

  async function until(predicate, ms = 12000) {
    const deadline = Date.now() + ms;
    do {
      await step();
      if (predicate()) return;
    } while (Date.now() < deadline);
    throw Error("Proof condition deadline exceeded");
  }

  async function assertStableSource(label, expected, durationMs) {
    const deadline = Date.now() + durationMs;
    while (Date.now() < deadline) {
      await step();
      assert.equal(renderer.getState().renderedSourceId ?? null, expected, label);
    }
  }

  function queueCommand(commandType, targetSourceId) {
    sequence++;
    commands = [{ _id: "command-" + sequence, sequence, commandType, targetSourceId }];
  }

  async function command(commandType, targetSourceId) {
    queueCommand(commandType, targetSourceId);
    await until(() => acknowledgements.at(-1)?.sequence === sequence, 20000);
    return acknowledgements.at(-1);
  }

  return {
    worker, step, until, queueCommand, command, assertStableSource, samples, acknowledgements, observations,
    get renewals() { return renewals; },
  };
}

export function capacityArgs() {
  return [
    "--preset",
    "1080p60",
    "--cpu",
    "4096",
    "--memory",
    "8192",
    "--duration-seconds",
    "300",
    "--simulcast",
    "true",
    "--output-dir",
    "/tmp/event-capacity-test",
  ];
}

// Synthetic complete proof facts, never measured allocation evidence.
export function syntheticCapacityReceipt(request, sourceMarkerFixture) {
  return {
    schemaVersion: 1,
    terminal: true,
    request,
    cleanup: { closed: true, liveChildren: 0, liveGroups: 0 },
    steady: {
      durationMs: 300000,
      dualDecodeMs: 300000,
      readinessLosses: 0,
      samples: 300,
      maxSampleGapMs: 1100,
    },
    resources: {
      cpuP95Percent: 70,
      sampleCoverageMs: 300000,
      memoryPeakBytes: 1000000,
    },
    maxCompressedBufferBytes: 3000000,
    maxDecoders: 2,
    maxAcquisitions: 2,
    artifacts: ["vrcdn", "twitch"].map((destination) => ({
      name: `${destination}.ts`,
      sha256: "a".repeat(64),
      bytes: 1,
      complete: true,
    })),
    outputs: ["vrcdn", "twitch"].map((destination) => ({
      destination,
      videoCodec: "h264",
      width: 1920,
      height: 1080,
      fps: 60,
      pixelFormat: "yuv420p",
      audioCodec: "aac",
      channels: 2,
      sampleRate: 48000,
      audioKbps: destination === "vrcdn" ? 320 : 160,
      maxGop: destination === "vrcdn" ? 1 : 2,
      maxGap: 0.03,
      monotonic: true,
      identities: ["a", "b", "slate"],
      visualPsnrDb: 35,
      ...sourceMarkerFixture(),
      internalDelayMs: 100,
    })),
  };
}
