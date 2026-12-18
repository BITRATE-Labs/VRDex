/** Complete offline artifact joins return facts, never private clock membership. */
import { open, lstat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { resolve, join, basename } from 'node:path';
import { createHash } from 'node:crypto';
import {
  CAPTURED_TRANSPORT_ARTIFACTS,
  CAPTURED_TRANSPORT_ARTIFACT_LIMITS,
  CAPTURED_TRANSPORT_LIMITS
} from './event-captured-transport-artifacts.mjs';
import { transportProjectionFromWire } from './event-marker-transport-wire.mjs';
import { parseMarkerMetadata } from './event-marker-metadata.mjs';
import { programDecodeArguments } from './event-marker-program-guards.mjs';

const sha = (x) => createHash('sha256').update(x).digest('hex');
const MB = 1048576;
const fail = (reason) => {
  throw Error('captured_transport_' + reason);
};
const check = (condition, reason) => {
  if (!condition) fail(reason);
};
const integer = (x) => {
  check(Number.isSafeInteger(x), 'integer');
  return x;
};
const rounded = (n, d) => {
  n = BigInt(n);
  d = BigInt(d);
  return integer(Number(n < 0n ? -((-2n * n + d) / (2n * d)) : (2n * n + d) / (2n * d)));
};
const samePayloads = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** Pure parsing provides no private capture authority. */
export function parseCapturedRtmp(raw) {
  check(Buffer.isBuffer(raw) && raw.length >= 3073 && raw.length <= CAPTURED_TRANSPORT_LIMITS.clientBytes && raw[0] === 3, 'handshake');
  let at = 3073,
    chunkSize = 128;
  const states = new Map(),
    messages = [];
  const need = (n) => check(Number.isSafeInteger(n) && n >= 0 && at + n <= raw.length, 'chunk_truncated');
  function readContinuation(s) {
    if (s.extended) {
      need(4);
      check(raw.readUInt32BE(at) === s.extendedValue, 'extended_stamp');
      at += 4;
    }
    if (!s.pending) {
      s.timestamp = integer(s.timestamp + s.delta);
      s.pending = [];
      s.received = 0;
    }
  }
  function readMessageHeader() {
    need(1);
    const first = raw[at++],
      fmt = first >> 6;
    let id = first & 63;
    if (id === 0) {
      need(1);
      id = 64 + raw[at++];
    } else if (id === 1) {
      need(2);
      id = 64 + raw[at++] + 256 * raw[at++];
    }
    const previous = states.get(id);
    check(fmt === 0 || previous, 'chunk_predecessor');
    let s = previous,
      stamp;
    if (fmt < 3) {
      check(!s?.pending, 'chunk_overlap');
      need([11, 7, 3][fmt]);
      stamp = raw.readUIntBE(at, 3);
      at += 3;
      s = { ...s };
      if (fmt < 2) {
        s.length = raw.readUIntBE(at, 3);
        at += 3;
        s.type = raw[at++];
      }
      if (fmt === 0) {
        s.streamId = raw.readUInt32LE(at);
        at += 4;
      }
      s.extended = stamp === 0xffffff;
      if (s.extended) {
        need(4);
        stamp = raw.readUInt32BE(at);
        at += 4;
      }
      s.extendedValue = stamp;
      s.delta = stamp;
      s.timestamp = integer(fmt === 0 ? stamp : s.timestamp + stamp);
      s.pending = [];
      s.received = 0;
      states.set(id, s);
    } else {
      readContinuation(s);
    }
    return s;
  }
  function appendChunk(s) {
    check(s.length >= 0 && s.length <= 4 * MB && messages.length < 100000 && states.size <= 64, 'message_bound');
    const bytes = Math.min(chunkSize, s.length - s.received);
    need(bytes);
    s.pending.push(raw.subarray(at, at + bytes));
    at += bytes;
    s.received += bytes;
    if (s.received === s.length) {
      const payload = Buffer.concat(s.pending);
      s.pending = null;
      messages.push({ type: s.type, timestamp: s.timestamp, streamId: s.streamId, payload });
      if (s.type === 1) {
        check(payload.length === 4 && !(payload[0] & 128), 'chunk_size');
        chunkSize = payload.readUInt32BE();
        check(chunkSize > 0 && chunkSize <= MB, 'chunk_size');
      }
      // Abort changes message populations. This narrow chain never emits it.
      check(s.type !== 2, 'message_abort');
    }
  }
  while (at < raw.length) {
    appendChunk(readMessageHeader());
  }
  for (const s of states.values()) check(!s.pending, 'message_incomplete');
  return messages;
}

export function parseCapturedAacConfig(raw) {
  check(
    Buffer.isBuffer(raw) && (raw.length === 2 || raw.equals(Buffer.from('119056e500', 'hex'))) && raw[0] === 0x11 && raw[1] === 0x90,
    'aac_config'
  );
  return { objectType: 2, sampleRate: 48000, channels: 2, samplesPerUnit: 1024 };
}

function avccConfig(raw) {
  check(raw.length >= 7 && raw[0] === 1 && (raw[4] & 3) === 3, 'avcc_config');
  let at = 6;
  const sets = [];
  const read = (count) => {
    check(count > 0 && count <= 8, 'avcc_sets');
    for (let i = 0; i < count; i++) {
      check(at + 2 <= raw.length, 'avcc_truncated');
      const n = raw.readUInt16BE(at);
      at += 2;
      check(n > 0 && at + n <= raw.length, 'avcc_truncated');
      sets.push(Buffer.from(raw.subarray(at, at + n)));
      at += n;
    }
  };
  read(raw[5] & 31);
  check(at < raw.length, 'avcc_truncated');
  read(raw[at++]);
  // High-profile AVCDecoderConfigurationRecord may append fixed chroma/depth fields.
  if (at < raw.length) {
    check([100, 110, 122, 144].includes(raw[1]) && at + 4 === raw.length && raw[at + 3] === 0, 'avcc_extension');
    at += 4;
  }
  check(at === raw.length && sets.some((x) => (x[0] & 31) === 7) && sets.some((x) => (x[0] & 31) === 8), 'avcc_config');
  return sets;
}

function avccNals(raw) {
  let at = 0;
  const nals = [];
  while (at < raw.length) {
    check(at + 4 <= raw.length, 'avcc_truncated');
    const size = raw.readUInt32BE(at);
    at += 4;
    check(size > 0 && at + size <= raw.length, 'avcc_truncated');
    nals.push(raw.subarray(at, at + size));
    at += size;
  }
  check(nals.length > 0 && nals.length <= 64, 'avcc_population');
  return nals;
}

function annexNals(raw) {
  const starts = [...raw.toString('latin1').matchAll(/\x00\x00\x00?\x01/g)];
  check(starts.length && starts[0].index === 0, 'annex_header');
  return starts.map((m, i) => {
    let end = i + 1 < starts.length ? starts[i + 1].index : raw.length;
    while (end > m.index + m[0].length && raw[end - 1] === 0) end--;
    const x = raw.subarray(m.index + m[0].length, end);
    check(x.length, 'annex_nal');
    return x;
  });
}

function transportTags(messages) {
  let aacConfig,
    videoConfig,
    audioStream,
    videoStream,
    endVideo = false;
  const audio = [],
    video = [];
  function audioTag(m) {
    check(!endVideo, 'media_after_eof');
    check(m.payload.length > 2 && m.payload[0] === 0xaf && m.streamId > 0, 'aac_tag');
    audioStream ??= m.streamId;
    check(m.streamId === audioStream, 'stream_change');
    if (m.payload[1] === 0) {
      check(!aacConfig && !audio.length, 'aac_config_change');
      aacConfig = Buffer.from(m.payload.subarray(2));
      parseCapturedAacConfig(aacConfig);
    } else {
      check(m.payload[1] === 1 && aacConfig, 'aac_sequence');
      audio.push({ timestamp: m.timestamp, payload: m.payload.subarray(2) });
    }
  }

  function videoTag(m) {
    check(m.payload.length >= 5 && (m.payload[0] & 15) === 7 && m.streamId > 0, 'avc_tag');
    videoStream ??= m.streamId;
    check(m.streamId === videoStream, 'stream_change');
    const kind = m.payload[1],
      cts = m.payload.readIntBE(2, 3);
    check(cts === 0, 'video_cts');
    if (kind === 0) {
      check(!videoConfig && !video.length, 'video_config_change');
      videoConfig = avccConfig(m.payload.subarray(5));
    } else if (kind === 1) {
      check(videoConfig && !endVideo, 'video_sequence');
      const nals = avccNals(m.payload.subarray(5));
      check(nals.filter((n) => [1, 5].includes(n[0] & 31)).length > 0, 'video_picture');
      video.push({ timestamp: m.timestamp, nals });
    } else {
      check(kind === 2 && !endVideo && m.payload.length === 5, 'video_eof');
      endVideo = true;
    }
  }
  for (const m of messages) {
    if (m.type === 8) audioTag(m);
    else if (m.type === 9) videoTag(m);
    else check([1, 3, 4, 5, 6, 18, 20].includes(m.type), 'message_type');
  }
  check(audio.length > 0 && video.length > 0 && audioStream === videoStream && aacConfig && videoConfig, 'media_population');
  for (const rows of [audio, video]) for (let i = 1; i < rows.length; i++) check(rows[i].timestamp > rows[i - 1].timestamp, 'tag_order');
  return { audio, video, videoConfig, aacConfig };
}

function ptsBytes(b) {
  check(b.length === 5 && [0, 2, 4].every((i) => b[i] & 1), 'pes_pts');
  return ((b[0] >> 1) & 7) * 2 ** 30 + b[1] * 2 ** 22 + (b[2] >> 1) * 2 ** 15 + b[3] * 128 + (b[4] >> 1);
}

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const b of bytes) {
    crc ^= b << 24;
    for (let i = 0; i < 8; i++) crc = crc & 0x80000000 ? (crc << 1) ^ 0x04c11db7 : crc << 1;
  }
  return crc >>> 0;
}

function packetPayload(raw, offset, continuity) {
  const p = raw.subarray(offset, offset + 188);
  check(p[0] === 0x47 && !(p[1] & 0x80) && !(p[3] & 0xc0), 'ts_header');
  const pid = (p[1] & 31) * 256 + p[2],
    pusi = !!(p[1] & 64),
    afc = (p[3] >> 4) & 3;
  check(afc !== 0, 'ts_header');
  let at = 4;
  if (afc & 2) {
    check(at + 1 + p[4] <= 188, 'ts_adaptation');
    if (p[4]) check(!(p[5] & 0x80), 'ts_discontinuity');
    at += 1 + p[4];
  }
  if (!(afc & 1) || at >= 188 || pid === 8191) return null;
  const cc = p[3] & 15;
  if (continuity.has(pid)) check(cc === (continuity.get(pid) + 1) % 16, 'ts_continuity');
  continuity.set(pid, cc);
  const b = p.subarray(at);
  return { pid, pusi, b };
}

function readTable(pusi, b) {
  check(pusi && b[0] === 0, 'psi_split');
  const section = b.subarray(1),
    length = ((section[1] & 15) << 8) | section[2];
  check(length >= 9 && length + 3 <= section.length, 'psi_length');
  const table = section.subarray(0, length + 3);
  check(crc32(table) === 0 && table[5] & 1, 'psi_crc');
  return table;
}

function readPesPayload(row, videoPid) {
  let b = row.data;
  const length = b.readUInt16BE(4);
  if (length) {
    check(b.length === length + 6, 'pes_length');
  } else check(row.pid === videoPid, 'pes_unbounded_audio');
  check(b.length >= 14 && (b[6] & 0xc0) === 0x80 && (b[7] & 0xc0) === 0x80 && b[8] === 5, 'pes_header');
  const pts = ptsBytes(b.subarray(9, 14)),
    payload = b.subarray(14);
  return { b, pts, payload };
}

function appendAdtsFrames(row, b, pts, payload, audio, boundaries) {
  check(b[3] === 192, 'pes_stream');
  let at = 0,
    count = 0;
  while (at < payload.length) {
    const x = payload.subarray(at);
    check(
      x.length >= 7 &&
        x[0] === 255 &&
        x[1] === 0xf1 &&
        x[2] >> 6 === 1 &&
        ((x[2] >> 2) & 15) === 3 &&
        (x[2] & 1) * 4 + (x[3] >> 6) === 2 &&
        (x[6] & 3) === 0,
      'adts_config'
    );
    const size = (x[3] & 3) * 2048 + x[4] * 8 + (x[5] >> 5);
    check(size > 7 && at + size <= payload.length, 'adts_truncated');
    audio.push({ pts: pts + count * 1920, payload: payload.subarray(at + 7, at + size) });
    at += size;
    count++;
  }
  check(count > 0, 'aac_empty');
  boundaries.push({ first: audio.length - count, count, pts, offset: row.offset });
}

function unpackPes(pes, audioPid, videoPid) {
  const audio = [],
    video = [],
    boundaries = [];
  for (const row of pes) {
    const { b, pts, payload } = readPesPayload(row, videoPid);
    if (row.pid === audioPid) {
      appendAdtsFrames(row, b, pts, payload, audio, boundaries);
    } else {
      check(b[3] === 224, 'pes_stream');
      video.push({ pts, nals: annexNals(payload) });
    }
  }
  check(audio.length && video.length, 'ts_population');
  return { audio, video, boundaries };
}

export function parseCapturedTs(raw) {
  check(
    Buffer.isBuffer(raw) && raw.length > 0 && raw.length <= CAPTURED_TRANSPORT_LIMITS.recordingBytes && raw.length % 188 === 0,
    'ts_bound'
  );
  let pmtPid, audioPid, videoPid;
  const continuity = new Map(),
    pending = new Map(),
    pes = [];
  let patIdentity, pmtIdentity;
  const flush = (pid) => {
    const x = pending.get(pid);
    if (x) {
      pes.push({ pid, ...x, data: Buffer.concat(x.parts) });
      pending.delete(pid);
    }
  };
  function updatePat(table) {
    check(table[0] === 0 && table.length === 16 && table.readUInt16BE(8) !== 0, 'pat');
    pmtPid = (table[10] & 31) * 256 + table[11];
    const identity = sha(table);
    patIdentity ??= identity;
    check(patIdentity === identity, 'pat_change');
  }
  function updatePmt(table) {
    check(table[0] === 2, 'pmt');
    const identity = sha(table);
    pmtIdentity ??= identity;
    check(pmtIdentity === identity, 'pmt_change');
    let index = 12 + ((table[10] & 15) * 256 + table[11]);
    const streams = [];
    while (index < table.length - 4) {
      check(index + 5 <= table.length - 4, 'pmt_length');
      const type = table[index],
        streamPid = (table[index + 1] & 31) * 256 + table[index + 2],
        descriptors = (table[index + 3] & 15) * 256 + table[index + 4];
      streams.push({ type, pid: streamPid });
      index += 5 + descriptors;
    }
    check(
      index === table.length - 4 &&
        streams.length === 2 &&
        streams.filter((s) => s.type === 15).length === 1 &&
        streams.filter((s) => s.type === 27).length === 1,
      'pmt_streams'
    );
    audioPid = streams.find((s) => s.type === 15).pid;
    videoPid = streams.find((s) => s.type === 27).pid;
  }
  function appendPesFragment(pid, pusi, b, offset) {
    if (pusi) {
      flush(pid);
      check(b.length >= 9 && b[0] === 0 && b[1] === 0 && b[2] === 1, 'pes_start');
      pending.set(pid, { offset, parts: [b] });
    } else {
      check(pending.has(pid), 'pes_predecessor');
      pending.get(pid).parts.push(b);
    }
  }
  for (let offset = 0; offset < raw.length; offset += 188) {
    const packet = packetPayload(raw, offset, continuity);
    if (!packet) continue;
    const { pid, pusi, b } = packet;
    if (pid === 0 || pid === pmtPid) {
      const table = readTable(pusi, b);
      if (pid === 0) updatePat(table);
      else updatePmt(table);
      continue;
    }
    if (pid !== audioPid && pid !== videoPid) {
      check(pid === 17, 'ts_unknown_pid');
      continue;
    }
    appendPesFragment(pid, pusi, b, offset);
  }
  for (const pid of pending.keys()) flush(pid);
  check(patIdentity && pmtIdentity, 'ts_tables');
  return unpackPes(pes, audioPid, videoPid);
}

function originCell(timestamps, step) {
  let lo = -Infinity,
    hi = Infinity;
  for (let i = 0; i < timestamps.length; i++) {
    const center = integer(timestamps[i] * 720 - i * step);
    lo = Math.max(lo, center - 360);
    hi = Math.min(hi, center + 360);
  }
  check(lo <= hi, 'origin_domain');
  return [integer(lo), integer(hi)];
}

function replayAudio(timestamps) {
  let last;
  return timestamps.map((t) => {
    integer(t);
    const center = t * 48,
      a = center - 24,
      b = center + 24;
    const u = last === undefined || last < 2 * a - b || last > 2 * b - a ? center : Math.max(a, Math.min(b, last));
    last = u + 1024;
    return u;
  });
}

/** Complete pure lineage facts, still without capture membership. */
export function inspectCapturedTransportBytes(client, server, recording, { fps }) {
  check(
    Buffer.isBuffer(server) && server.length >= 3073 && server.length <= CAPTURED_TRANSPORT_LIMITS.serverBytes && server[0] === 3,
    'server_handshake'
  );
  parseCapturedRtmp(Buffer.concat([Buffer.from(client.subarray(0, 3073)), server.subarray(3073)]));
  check([30, 60].includes(fps), 'fps');
  const tags = transportTags(parseCapturedRtmp(client)),
    ts = parseCapturedTs(recording);
  check(tags.audio.length === ts.audio.length && tags.video.length === ts.video.length, 'population');
  const replayed = replayAudio(tags.audio.map((x) => x.timestamp));
  const muxOffset = ts.audio[0].pts - rounded(BigInt(replayed[0]) * 15n, 8n);
  check(Number.isSafeInteger(muxOffset), 'mux_offset');
  for (const b of ts.boundaries) check(b.pts === rounded(BigInt(replayed[b.first]) * 15n, 8n) + muxOffset, 'pes_timestamp');
  tags.audio.forEach((tag, i) => check(tag.payload.equals(ts.audio[i].payload), 'aac_payload'));
  tags.video.forEach((tag, i) => {
    const unit = ts.video[i];
    check(unit.pts === tag.timestamp * 90 + muxOffset, 'video_timestamp');
    const strip = (nals) =>
      nals.filter((n) => {
        const type = n[0] & 31;
        if (type === 9) return false;
        if (type === 7 || type === 8) {
          check(
            tags.videoConfig.some((s) => s.equals(n)),
            'video_config_change'
          );
          return false;
        }
        return true;
      });
    check(samePayloads(strip(tag.nals).map(sha), strip(unit.nals).map(sha)), 'video_payload');
  });
  const shift = muxOffset * 8;
  const domain = {
    audio: originCell(
      tags.audio.map((x) => x.timestamp),
      15360
    ).map((x) => integer(x + shift)),
    video: originCell(
      tags.video.map((x) => x.timestamp),
      720000 / fps
    ).map((x) => integer(x + shift))
  };
  return {
    domain,
    fps,
    audioPts: ts.audio.map((x) => rounded(BigInt(x.pts) * 8n, 15n)),
    videoPts: ts.video.map((x) => x.pts),
    samples: ts.audio.length * 1024,
    frames: ts.video.length,
    audioUnits: ts.audio.length,
    muxOffset,
    clientSha256: sha(client),
    serverSha256: sha(server),
    recordingSha256: sha(recording)
  };
}

const checkReadback = (condition, reason) => {
  if (!condition) throw Error('captured_transport_readback_' + reason);
};
function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (!value || typeof value !== 'object') return value;
  const keys = Object.keys(value).sort();
  return Object.fromEntries(keys.map((key) => [key, stable(value[key])]));
}

const equal = (a, b) => JSON.stringify(stable(a)) === JSON.stringify(stable(b));
const filename = (p) => (typeof p === 'string' ? p.split(/[\\/]/).at(-1) : undefined);

function originalDirectory(file) {
  checkReadback(
    typeof file === 'string' &&
      file.length < 4096 &&
      /^(?:\/|[A-Za-z]:[\\/])/.test(file) &&
      !file.split(/[\\/]/).some((x) => x === '.' || x === '..') &&
      filename(file) === 'twitch.ts',
    'original_path'
  );
  return file.slice(0, -'twitch.ts'.length);
}

async function boundedRead(directory, name, maximum) {
  checkReadback(basename(name) === name, 'name');
  const file = join(directory, name),
    before = await lstat(file);
  checkReadback(before.isFile() && !before.isSymbolicLink() && before.size <= maximum, 'file_bound');
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const first = await handle.stat();
    checkReadback(first.isFile() && first.ino === before.ino && first.dev === before.dev && first.size === before.size, 'file_race');
    let bytes = 0;
    const chunks = [];
    for (;;) {
      const b = Buffer.alloc(Math.min(65536, maximum + 1 - bytes));
      checkReadback(b.length > 0, 'file_bound');
      const r = await handle.read(b, 0, b.length, null);
      if (!r.bytesRead) break;
      bytes += r.bytesRead;
      checkReadback(bytes <= maximum, 'file_bound');
      chunks.push(b.subarray(0, r.bytesRead));
    }
    const after = await handle.stat();
    checkReadback(after.size === before.size && after.mtimeMs === before.mtimeMs && bytes === before.size, 'file_mutation');
    return Buffer.concat(chunks);
  } finally {
    await handle.close();
  }
}

function receiptManifest(artifacts) {
  let manifest;
  if (artifacts !== undefined) {
    checkReadback(Array.isArray(artifacts) && artifacts.length <= 128, 'manifest');
    manifest = new Map();
    for (const row of artifacts) {
      checkReadback(row && typeof row.name === 'string' && !manifest.has(row.name), 'manifest_duplicate');
      manifest.set(row.name, row);
    }
  }
  return manifest;
}

function checkTransportReceipt(wire, actual, proof) {
  for (const [ref, name] of [
    [wire.evidence, 'captured-transport-proof.json'],
    [wire.decoderEvidence, 'captured-decode-proof.json']
  ])
    checkReadback(equal(ref, actual[name]), 'reference_binding');
  checkReadback(
    proof.kind === 'physically-closed-transport' &&
      equal(proof.settings, { videoPreset: '720p30', audioBitrateKbps: 320 }) &&
      equal(proof.limits, CAPTURED_TRANSPORT_LIMITS),
    'profile'
  );
  checkReadback(
    proof.receiverNative?.exitCode === 0 &&
      proof.receiverNative.signal === null &&
      proof.receiverNative.error === null &&
      proof.receiverStderrEof === true &&
      proof.connections === 1 &&
      proof.clientEof === true &&
      proof.serverEof === true,
    'receiver_closure'
  );
  checkReadback(
    proof.bindings && Object.keys(proof.bindings).sort().join(',') === 'client,receiverStderr,recording,server',
    'capture_bindings'
  );
}

function checkReceiverRecipe(proof, actual) {
  const originalFile = proof.bindings.recording.file,
    originalDir = originalDirectory(originalFile);
  for (const [key, name] of [
    ['client', 'captured-client.rtmp'],
    ['server', 'captured-server.rtmp'],
    ['recording', 'twitch.ts'],
    ['receiverStderr', 'captured-receiver.stderr']
  ]) {
    const ref = proof.bindings[key];
    checkReadback(
      ref.file === originalDir + name && ref.bytes === actual[name].bytes && ref.sha256 === actual[name].sha256,
      'capture_binding'
    );
  }
  checkReadback(
    Array.isArray(proof.receiverArgs) && /^rtmp:\/\/127\.0\.0\.1:([1-9][0-9]{3,4})\/live\/test-key$/.test(proof.receiverArgs[6] ?? ''),
    'receiver_recipe'
  );
  const port = Number(proof.receiverArgs[6].split(':')[2].split('/')[0]);
  checkReadback(port >= 1024 && port <= 65535, 'receiver_recipe');
  const receiverArgs = [
    '-hide_banner',
    '-loglevel',
    'error',
    '-listen',
    '1',
    '-i',
    `rtmp://127.0.0.1:${port}/live/test-key`,
    '-c',
    'copy',
    '-f',
    'mpegts',
    '-y',
    originalFile
  ];
  checkReadback(equal(proof.receiverArgs, receiverArgs), 'receiver_recipe');
  return { originalFile, originalDir };
}

function checkDecoderRecipe(decoder, originalFile, originalDir, actual) {
  checkReadback(equal(decoder.argv, programDecodeArguments(originalFile, { width: 1280, height: 720 })), 'decoder_recipe');
  checkReadback(
    decoder.native?.exitCode === 0 &&
      decoder.native.signal === null &&
      decoder.native.error === null &&
      decoder.native.stopReason === null,
    'decoder_closure'
  );
  checkReadback(decoder.channels && Object.keys(decoder.channels).sort().join(',') === '2,3,4,5,6', 'decoder_channels');
  for (const fd of [2, 3, 4, 5, 6]) {
    const name = fd === 2 ? 'captured-decode.stderr' : `captured-decode-${fd}.bin`,
      channel = decoder.channels[fd];
    checkReadback(
      channel.file === originalDir + name &&
        channel.bytes === actual[name].bytes &&
        channel.sha256 === actual[name].sha256 &&
        channel.eof === true,
      'decoder_channel_binding'
    );
  }
}

function checkWireBindings(facts, projected, wire, actual) {
  checkReadback(equal(facts.domain, projected.domain), 'domain');
  checkReadback(
    facts.fps === 30 &&
      facts.recordingSha256 === wire.recordingSha256 &&
      wire.audioSha256 === actual['captured-decode-4.bin'].sha256 &&
      wire.videoSha256 === actual['captured-decode-3.bin'].sha256,
    'wire_binding'
  );
}

function checkRowPopulation(audioRows, videoRows, facts, buffers) {
  checkReadback(
    audioRows.length === facts.audioUnits &&
      videoRows.length === facts.frames &&
      buffers['captured-decode-4.bin'].length === facts.samples * 2 &&
      buffers['captured-decode-3.bin'].length === facts.frames * 6,
    'population'
  );
  checkReadback(
    audioRows.every((row, i) => row.index === i && row.samples === 1024 && row.pts === facts.audioPts[i]) &&
      videoRows.every((row, i) => row.index === i && row.pts === facts.videoPts[i]),
    'decoded_timestamp_replay'
  );
}

/** Supply the original final receipt artifact table to bind final acceptance.
 * Omitting it is diagnostic-only and explicitly reported in returned facts. */
export async function verifyCapturedTransportArtifacts({ directory, wire, artifacts }) {
  checkReadback(typeof directory === 'string' && directory.length > 0, 'directory');
  directory = resolve(directory);
  const names = [...CAPTURED_TRANSPORT_ARTIFACTS, 'twitch.ts'],
    buffers = {},
    actual = {};
  const projected = transportProjectionFromWire(wire, { recordingSha256: wire?.recordingSha256 });
  const manifest = receiptManifest(artifacts);
  for (const name of names) {
    const cap = name === 'twitch.ts' ? CAPTURED_TRANSPORT_LIMITS.recordingBytes : CAPTURED_TRANSPORT_ARTIFACT_LIMITS[name];
    const b = await boundedRead(directory, name, cap);
    checkReadback(b.length > 0 || name.endsWith('.stderr'), 'empty');
    buffers[name] = b;
    actual[name] = { file: name, bytes: b.length, sha256: sha(b) };
    if (manifest) {
      const row = manifest.get(name);
      checkReadback(row?.complete === true && row.bytes === b.length && row.sha256 === actual[name].sha256, 'manifest_binding');
    }
  }
  const proof = JSON.parse(buffers['captured-transport-proof.json'].toString()),
    decoder = JSON.parse(buffers['captured-decode-proof.json'].toString());
  checkTransportReceipt(wire, actual, proof);
  const { originalFile, originalDir } = checkReceiverRecipe(proof, actual);
  checkDecoderRecipe(decoder, originalFile, originalDir, actual);
  const facts = inspectCapturedTransportBytes(buffers['captured-client.rtmp'], buffers['captured-server.rtmp'], buffers['twitch.ts'], {
    fps: wire.fps
  });
  checkWireBindings(facts, projected, wire, actual);
  const audioRows = parseMarkerMetadata(buffers['captured-decode-6.bin'].toString(), 'audio'),
    videoRows = parseMarkerMetadata(buffers['captured-decode-5.bin'].toString(), 'video');
  checkReadback(
    equal(audioRows, projected.audioRows) &&
      equal(videoRows, projected.videoRows) &&
      sha(JSON.stringify(audioRows)) === wire.audioRowsSha256 &&
      sha(JSON.stringify(videoRows)) === wire.videoRowsSha256,
    'row_mapping'
  );
  checkRowPopulation(audioRows, videoRows, facts, buffers);
  return {
    verified: true,
    manifestBound: manifest !== undefined,
    scope: 'offline-transport-artifact-join',
    assurance: 'No private capture membership, native ProgramClock, image identity, capacity or provider acceptance is issued',
    domain: facts.domain,
    fps: facts.fps,
    samples: facts.samples,
    frames: facts.frames,
    audioRows: audioRows.length,
    recordingSha256: facts.recordingSha256,
    evidence: actual['captured-transport-proof.json'],
    decoderEvidence: actual['captured-decode-proof.json'],
    artifacts: Object.values(actual)
  };
}
