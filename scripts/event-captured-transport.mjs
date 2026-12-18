/** A physically closed local transport observation. Never ProgramClock authority. */
import { spawn } from 'node:child_process';
import { createServer, connect } from 'node:net';
import { PassThrough } from 'node:stream';
import { openSync, writeSync, closeSync } from 'node:fs';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { programDecodeArguments } from './event-marker-program-guards.mjs';
import { parseMarkerMetadata } from './event-marker-metadata.mjs';
import { parseMediaSettings, VIDEO_PROFILES } from '../workers/restream/broadcast-profiles.mjs';
import {
  parseCapturedRtmp,
  parseCapturedAacConfig,
  parseCapturedTs,
  inspectCapturedTransportBytes
} from './event-captured-transport-readback.mjs';

export { parseCapturedRtmp, parseCapturedAacConfig, parseCapturedTs, inspectCapturedTransportBytes };
const producers = new WeakMap(),
  decodes = new WeakMap(),
  certificates = new WeakMap();
const MB = 1048576;
import {
  CAPTURED_TRANSPORT_LIMITS,
  CAPTURED_TRANSPORT_ARTIFACTS,
  CAPTURED_TRANSPORT_ARTIFACT_LIMITS
} from './event-captured-transport-artifacts.mjs';

export { CAPTURED_TRANSPORT_LIMITS, CAPTURED_TRANSPORT_ARTIFACTS, CAPTURED_TRANSPORT_ARTIFACT_LIMITS };
const fail = (reason) => {
  throw Error('captured_transport_' + reason);
};
const check = (condition, reason) => {
  if (!condition) fail(reason);
};
const hash = (b) => createHash('sha256').update(b).digest('hex');
const freeze = (x) => {
  if (x && typeof x === 'object') {
    for (const y of Object.values(x)) freeze(y);
    Object.freeze(x);
  }
  return x;
};
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function producerData(handle) {
  const data = producers.get(handle);
  check(data, 'unproven');
  return data;
}

function boundedFile(file, cap) {
  const fd = openSync(file, 'wx', 0o600);
  let bytes = 0,
    closed = false;
  const digest = createHash('sha256');
  return {
    write(chunk) {
      check(!closed && bytes + chunk.length <= cap, 'capture_bound');
      let at = 0;
      while (at < chunk.length) {
        const written = writeSync(fd, chunk, at, chunk.length - at);
        check(written > 0, 'capture_write');
        at += written;
      }
      bytes += chunk.length;
      digest.update(chunk);
    },
    close() {
      if (!closed) {
        closed = true;
        closeSync(fd);
      }
      return { file, bytes };
    },
    get bytes() {
      return bytes;
    }
  };
}

function ownedChild(args, stdio) {
  const child = spawn('ffmpeg', args, { stdio, windowsHide: true });
  let error, signal;
  const row = { child, args, stdio, result: null };
  const closed = new Promise((resolve) => {
    child.once('error', (e) => {
      error = String(e.message);
    });
    child.once('close', (code, s) => {
      signal = s;
      row.result = { exitCode: code, signal, error: error ?? null };
      resolve(row.result);
    });
  });
  child.closed = closed.then((x) => x.exitCode);
  return {
    ...row,
    closed,
    get result() {
      return row.result;
    }
  };
}

async function fileBinding(file, maximum) {
  const meta = await stat(file);
  check(meta.isFile() && meta.size > 0 && meta.size <= maximum, 'file_bound');
  const bytes = await readFile(file);
  check(bytes.length === meta.size, 'file_mutation');
  return { bytes, sha256: hash(bytes) };
}

function stopData(data, reason) {
  data.failure ??= reason;
  for (const socket of data.sockets) socket.destroy();
  data.server?.close();
  if (data.receiver?.child.exitCode === null) data.receiver.child.kill('SIGKILL');
}

function checkReceiverClosure(native, data) {
  check(native.exitCode === 0 && !native.signal && !native.error && data.receiverStderrEof, 'receiver_exit');
  check(!data.failure && data.connections === 1 && data.ended.has('client') && data.ended.has('server'), 'capture_closure');
}

/** Owns the listener, byte forwarding, disk writers and actual receiver child. */
export async function startCapturedRtmpReceiver({ directory, receiverPort, settings, durationSeconds }) {
  const parsed = parseMediaSettings(settings),
    profile = VIDEO_PROFILES[parsed.videoPreset];
  check(parsed.videoPreset === '720p30' && parsed.audioBitrateKbps === 320, 'profile');
  check(
    Number.isInteger(durationSeconds) && durationSeconds >= 1 && durationSeconds <= CAPTURED_TRANSPORT_LIMITS.durationSeconds,
    'duration'
  );
  check(Number.isInteger(receiverPort) && receiverPort >= 1024 && receiverPort <= 65535, 'port');
  check(typeof directory === 'string' && resolve(directory) === directory, 'directory');
  const paths = {
    client: join(directory, 'captured-client.rtmp'),
    server: join(directory, 'captured-server.rtmp'),
    recording: join(directory, 'twitch.ts'),
    receiverStderr: join(directory, 'captured-receiver.stderr'),
    proof: join(directory, 'captured-transport-proof.json')
  };
  const data = {
    paths,
    settings: parsed,
    profile,
    durationSeconds,
    sockets: new Set(),
    connections: 0,
    ended: new Set(),
    closed: false,
    drained: false,
    failure: null,
    decode: null
  };
  data.writers = [];
  let clientWriter, serverWriter, errWriter;
  try {
    for (const [key, cap] of [
      ['client', CAPTURED_TRANSPORT_LIMITS.clientBytes],
      ['server', CAPTURED_TRANSPORT_LIMITS.serverBytes],
      ['receiverStderr', CAPTURED_TRANSPORT_LIMITS.stderrBytes]
    ])
      data.writers.push(boundedFile(paths[key], cap));
    [clientWriter, serverWriter, errWriter] = data.writers;
  } catch (error) {
    for (const w of data.writers) w.close();
    throw error;
  }
  const receiverArgs = [
    '-hide_banner',
    '-loglevel',
    'error',
    '-listen',
    '1',
    '-i',
    `rtmp://127.0.0.1:${receiverPort}/live/test-key`,
    '-c',
    'copy',
    '-f',
    'mpegts',
    '-y',
    paths.recording
  ];
  data.receiver = ownedChild(receiverArgs, ['ignore', 'ignore', 'pipe']);
  data.receiver.child.stderr.on('data', (b) => {
    try {
      errWriter.write(b);
    } catch {
      stopData(data, 'receiver_stderr_bound');
    }
  });
  data.receiverStderrEof = false;
  data.receiver.child.stderr.once('end', () => {
    data.receiverStderrEof = true;
  });
  data.server = createServer({ allowHalfOpen: true }, (client) => {
    if (++data.connections !== 1) {
      client.destroy();
      stopData(data, 'connection_population');
      return;
    }
    const upstream = connect({ host: '127.0.0.1', port: receiverPort, allowHalfOpen: true });
    for (const [socket, other, writer, name] of [
      [client, upstream, clientWriter, 'client'],
      [upstream, client, serverWriter, 'server']
    ]) {
      data.sockets.add(socket);
      socket.on('data', (b) => {
        try {
          writer.write(b);
        } catch {
          stopData(data, name + '_capture_bound');
        }
      });
      socket.once('end', () => {
        data.ended.add(name);
        other.end();
      });
      socket.once('error', () => stopData(data, name + '_socket_error'));
      socket.once('close', (hadError) => {
        data.sockets.delete(socket);
        if (hadError || !data.ended.has(name)) stopData(data, name + '_socket_incomplete');
      });
      socket.pipe(other, { end: false });
    }
  });
  data.server.on('error', () => stopData(data, 'listener_error'));
  let timeout, watch;
  try {
    await new Promise((yes, no) => {
      data.server.once('error', no);
      data.server.listen(0, '127.0.0.1', yes);
    });
    timeout = setTimeout(() => stopData(data, 'capture_deadline'), (durationSeconds + 120) * 1000);
    watch = setInterval(async () => {
      try {
        const s = await stat(paths.recording);
        if (s.size > CAPTURED_TRANSPORT_LIMITS.recordingBytes) stopData(data, 'recording_bound');
      } catch {}
    }, 250);
    await sleep(300);
    check(data.receiver.result === null, 'receiver_start');
  } catch (error) {
    stopData(data, 'start_failed');
    clearTimeout(timeout);
    clearInterval(watch);
    await data.receiver.closed;
    for (const w of data.writers) w.close();
    throw error;
  }
  const complete = async () => {
    if (data.drained) return data.evidence;
    const limit = Date.now() + CAPTURED_TRANSPORT_LIMITS.drainMs;
    try {
      while ((data.sockets.size || data.receiver.result === null) && Date.now() < limit) {
        if (data.failure) fail(data.failure);
        await sleep(25);
      }
      check(!data.sockets.size && data.receiver.result !== null, 'drain_deadline');
      const native = await data.receiver.closed;
      checkReceiverClosure(native, data);
      await new Promise((yes) => data.server.close(yes));
      data.closed = true;
      for (const w of data.writers) w.close();
      const bindings = {};
      for (const [key, cap] of [
        ['client', CAPTURED_TRANSPORT_LIMITS.clientBytes],
        ['server', CAPTURED_TRANSPORT_LIMITS.serverBytes],
        ['recording', CAPTURED_TRANSPORT_LIMITS.recordingBytes]
      ]) {
        const b = await fileBinding(paths[key], cap);
        bindings[key] = { file: paths[key], bytes: b.bytes.length, sha256: b.sha256 };
      }
      const receiverStderr = await readFile(paths.receiverStderr);
      bindings.receiverStderr = { file: paths.receiverStderr, bytes: receiverStderr.length, sha256: hash(receiverStderr) };
      data.evidence = {
        kind: 'physically-closed-transport',
        scope:
          'Complete observed local RTMP segment only; no encoder-input, priming/fill, native-program or provider assurance',
        settings: parsed,
        limits: CAPTURED_TRANSPORT_LIMITS,
        receiverArgs,
        receiverNative: native,
        receiverStderrEof: data.receiverStderrEof,
        connections: data.connections,
        clientEof: true,
        serverEof: true,
        bindings
      };
      data.drained = true;
      await writeFile(paths.proof, JSON.stringify(data.evidence, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
      return freeze(data.evidence);
    } catch (error) {
      stopData(data, 'drain_failed');
      await data.receiver.closed;
      for (const w of data.writers) w.close();
      throw error;
    } finally {
      clearTimeout(timeout);
      clearInterval(watch);
    }
  };
  let draining;
  const handle = Object.freeze({
    proxyPort: data.server.address().port,
    proxyUrl: `rtmp://127.0.0.1:${data.server.address().port}/live`,
    filenames: freeze({ ...paths }),
    drain() {
      return (draining ??= complete());
    },
    async close() {
      if (data.decode) {
        if (!data.decode.result) data.decode.capture.stop('producer_close');
        await data.decode.capture.finish();
      }
      if (data.closed) return;
      stopData(data, 'closed');
      clearTimeout(timeout);
      clearInterval(watch);
      await data.receiver.closed;
      for (const w of data.writers) w.close();
      data.closed = true;
    },
    evidence() {
      check(data.drained, 'not_drained');
      return data.evidence;
    }
  });
  producers.set(handle, data);
  return handle;
}

/** This entry point never accepts a caller-supplied subprocess or capture handle. */
export function startCapturedTransportDecode(handle, { file, original, stdio }) {
  const data = producerData(handle);
  check(data.drained && !data.failure && !data.decode, 'decode_state');
  check(resolve(file) === data.paths.recording, 'recording_binding');
  const expected = programDecodeArguments(file, { width: data.profile.width, height: data.profile.height });
  check(
    equal(original, expected) && equal(stdio, ['ignore', 'ignore', 'pipe', 'pipe', 'pipe', 'pipe', 'pipe']),
    'decode_recipe'
  );
  const recipe = Object.freeze([...original]),
    writers = new Map(),
    eof = new Set(),
    hashes = new Map(),
    publicPipes = Array.from({ length: 7 }, (_, fd) => (fd >= 2 ? new PassThrough() : null));
  let stopped = null;
  const caps = {
    2: CAPTURED_TRANSPORT_LIMITS.stderrBytes,
    3: CAPTURED_TRANSPORT_LIMITS.rgbBytes,
    4: CAPTURED_TRANSPORT_LIMITS.pcmBytes,
    5: CAPTURED_TRANSPORT_LIMITS.metadataBytes,
    6: CAPTURED_TRANSPORT_LIMITS.metadataBytes
  };
  try {
    for (const fd of [2, 3, 4, 5, 6]) {
      const path = join(resolve(data.paths.recording, '..'), fd === 2 ? 'captured-decode.stderr' : `captured-decode-${fd}.bin`);
      writers.set(fd, boundedFile(path, caps[fd]));
      hashes.set(fd, createHash('sha256'));
    }
  } catch (error) {
    for (const w of writers.values()) w.close();
    throw error;
  }
  let native;
  try {
    native = ownedChild([...recipe], [...stdio]);
  } catch (error) {
    for (const w of writers.values()) w.close();
    throw error;
  }
  for (const fd of [2, 3, 4, 5, 6]) {
    const writer = writers.get(fd);
    native.child.stdio[fd].on('data', (b) => {
      try {
        writer.write(b);
        hashes.get(fd).update(b);
        publicPipes[fd].write(Buffer.from(b));
      } catch {
        stopped = 'decode_bound';
        native.child.kill('SIGKILL');
      }
    });
    native.child.stdio[fd].once('end', () => {
      eof.add(fd);
      publicPipes[fd].end();
    });
  }
  // stderr is retained privately even if the consumer does not subscribe.
  publicPipes[2].resume();
  const timer = setTimeout(() => {
    stopped = 'decode_deadline';
    native.child.kill('SIGKILL');
  }, CAPTURED_TRANSPORT_LIMITS.decodeMs);
  const finished = native.closed.then(async (result) => {
    clearTimeout(timer);
    const channels = {};
    for (const [fd, w] of writers) {
      const info = w.close();
      channels[fd] = { ...info, sha256: hashes.get(fd).digest('hex'), eof: eof.has(fd) };
    }
    const outcome = freeze({ native: { ...result, stopReason: stopped }, argv: [...recipe], channels });
    data.decode.result = outcome;
    await writeFile(
      join(resolve(data.paths.recording, '..'), 'captured-decode-proof.json'),
      JSON.stringify(outcome, null, 2) + '\n',
      { flag: 'wx', mode: 0o600 }
    );
    return outcome;
  });
  const stop = (reason) => {
    stopped = String(reason).slice(0, 80);
    native.child.kill('SIGKILL');
  };
  // Consumer streams are copies. No caller receives the physical pipe emitters,
  // so prependListener/emit/removeAllListeners cannot forge private originals.
  const child = Object.freeze({
    stdio: Object.freeze(publicPipes),
    stderr: publicPipes[2],
    closed: native.child.closed,
    nativeClosed: native.closed,
    kill() {
      stop('consumer_kill');
    }
  });
  const capture = Object.freeze({
    child,
    stop,
    finish() {
      return finished;
    }
  });
  data.decode = { capture, result: null };
  decodes.set(capture, data);
  return capture;
}

function audioBinding(chunks, rows) {
  const digest = createHash('sha256');
  let bytes = 0;
  check(Array.isArray(chunks) && Array.isArray(rows), 'audio_binding');
  for (const b of chunks) {
    check(b instanceof Uint8Array, 'audio_binding');
    bytes += b.length;
    digest.update(b);
  }
  return { bytes, sha256: digest.digest('hex'), rowsSha256: hash(JSON.stringify(rows)) };
}

function videoBinding(rgb, rows) {
  check(rgb instanceof Uint8Array && Array.isArray(rows), 'video_binding');
  return { bytes: rgb.length, sha256: hash(rgb), rowsSha256: hash(JSON.stringify(rows)) };
}

function verifiedDecode(data, capture) {
  const native = data.decode?.result;
  check(data.drained && !data.failure && native && capture.nativeCapture === native, 'native_binding');
  check(
    native.native.exitCode === 0 &&
      native.native.signal === null &&
      native.native.error === null &&
      native.native.stopReason === null &&
      Object.values(native.channels).every((x) => x.eof),
    'decode_closure'
  );
  return native;
}

export async function inspectCapturedTransportClock(handle, capture) {
  const data = producerData(handle);
  check(!data.clockConsumed, 'clock_consumed');
  data.clockConsumed = true;
  const native = verifiedDecode(data, capture);
  const files = {};
  for (const [key, cap] of [
    ['client', CAPTURED_TRANSPORT_LIMITS.clientBytes],
    ['server', CAPTURED_TRANSPORT_LIMITS.serverBytes],
    ['recording', CAPTURED_TRANSPORT_LIMITS.recordingBytes]
  ]) {
    files[key] = await fileBinding(data.paths[key], cap);
    check(files[key].sha256 === data.evidence.bindings[key].sha256, 'capture_mutation');
  }
  const facts = inspectCapturedTransportBytes(files.client.bytes, files.server.bytes, files.recording.bytes, {
    fps: data.profile.frameRate
  });
  const audio = audioBinding(capture.audioChunks, capture.audioRows),
    video = videoBinding(capture.rgb, capture.videoRows);
  check(
    audio.sha256 === native.channels[4].sha256 &&
      audio.bytes === native.channels[4].bytes &&
      video.sha256 === native.channels[3].sha256 &&
      video.bytes === native.channels[3].bytes,
    'decoded_binding'
  );
  for (const [fd, rows, kind] of [
    [5, capture.videoRows, 'video'],
    [6, capture.audioRows, 'audio']
  ]) {
    const b = await fileBinding(native.channels[fd].file, CAPTURED_TRANSPORT_LIMITS.metadataBytes);
    check(b.sha256 === native.channels[fd].sha256, 'row_mutation');
    const parsed = parseMarkerMetadata(b.bytes.toString(), kind);
    check(equal(parsed, rows), 'row_binding');
  }
  check(
    capture.audioRows.length === facts.audioUnits &&
      capture.videoRows.length === facts.frames &&
      audio.bytes === facts.samples * 2 &&
      video.bytes === facts.frames * 6,
    'decode_population'
  );
  capture.audioRows.forEach((r, i) =>
    check(r.index === i && r.pts === facts.audioPts[i] && r.samples === 1024, 'audio_replay')
  );
  capture.videoRows.forEach((r, i) => check(r.index === i && r.pts === facts.videoPts[i], 'video_replay'));
  const audioRuns = capture.audioRows.flatMap((r, i) =>
    !i || r.pts !== capture.audioRows[i - 1].pts + 1024 ? [[i, r.pts]] : []
  );
  const proof = await fileBinding(data.paths.proof, MB),
    decoderFile = join(resolve(data.paths.recording, '..'), 'captured-decode-proof.json'),
    decoder = await fileBinding(decoderFile, MB);
  check(equal(JSON.parse(proof.bytes.toString()), data.evidence), 'capture_proof_mutation');
  check(equal(JSON.parse(decoder.bytes.toString()), native), 'decode_proof_mutation');
  const projection = freeze({
    kind: 'CapturedTransportClock',
    scope: 'physically-closed-transport',
    fps: facts.fps,
    samples: facts.samples,
    frames: facts.frames,
    domain: facts.domain,
    audioRows: structuredClone(capture.audioRows),
    videoRows: structuredClone(capture.videoRows),
    audioPtsRuns: audioRuns,
    audioRowCount: capture.audioRows.length,
    recordingSha256: facts.recordingSha256,
    audioSha256: audio.sha256,
    videoSha256: video.sha256,
    audioRowsSha256: audio.rowsSha256,
    videoRowsSha256: video.rowsSha256,
    evidence: { file: data.paths.proof, sha256: proof.sha256, bytes: proof.bytes.length },
    decoderEvidence: { file: decoderFile, sha256: decoder.sha256, bytes: decoder.bytes.length }
  });
  const clock = Object.freeze({ kind: 'CapturedTransportClock' });
  certificates.set(clock, { projection, audio, video });
  return clock;
}

export function isCapturedTransportClock(clock) {
  return certificates.has(clock);
}

export function capturedTransportProjection(clock) {
  const data = certificates.get(clock);
  check(data, 'unproven');
  return data.projection;
}

export function assertCapturedAudioClock(clock, chunks, rows) {
  const data = certificates.get(clock);
  check(data && equal(data.audio, audioBinding(chunks, rows)), 'audio_binding');
  return clock;
}

export function assertCapturedVideoClock(clock, rgb, rows) {
  const data = certificates.get(clock);
  check(data && equal(data.video, videoBinding(rgb, rows)), 'video_binding');
  return clock;
}
