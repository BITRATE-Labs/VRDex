import { assertAudioClock } from './event-marker-clock.mjs';

/** Synthetic proof only. No selected source or timing-acceptance input. */
export const MARKER_SCHEMA = 'source-tones-v1';
export const SOURCE_FREQUENCIES = Object.freeze({ a: 700, b: 1300 });
export const MARKER_LIMITS = Object.freeze({
  episodes: 4096,
  episodeSamples: 12000,
  residualWindows: 12000000,
  localWindows: 1200000,
  scratchBytes: 65536
});
const basis = [700, 1300].map((f) => {
  const sin = new Float64Array(480),
    cos = new Float64Array(480);
  for (let i = 0; i < 480; i++) {
    sin[i] = Math.sin((2 * Math.PI * f * i) / 48000);
    cos[i] = Math.cos((2 * Math.PI * f * i) / 48000);
  }
  return { sin, cos };
});
const safe = (value) => {
  if (!Number.isSafeInteger(value)) throw Error('marker_integer');
  return value;
};
const finite = (value) => {
  if (!Number.isFinite(value)) throw Error('marker_arithmetic');
  return value;
};

export function markerOffset(audioSample, videoPts) {
  return safe(safe(15 * safe(audioSample)) - safe(8 * safe(videoPts)));
}

function carrierScore(samples, loudEnd, { sin, cos }) {
  // Keep each moment in sample order. Project the centered signal only after the pass.
  let sum = 0,
    squared = 0;
  const sine = { sum: 0, projection: 0 },
    cosine = { sum: 0, projection: 0 };
  for (let i = 0; i < loudEnd; i++) {
    const phase = i % 480,
      x = samples[i] / 32768,
      s = sin[phase],
      c = cos[phase];
    sum += x;
    squared += x * x;
    sine.sum += s;
    cosine.sum += c;
    sine.projection += x * s;
    cosine.projection += x * c;
  }
  const energy = squared - (sum * sum) / loudEnd;
  if (!(energy > 0)) return 0;
  const centered = (axis) => axis.projection - (sum * axis.sum) / loudEnd;
  return finite((2 * (centered(sine) ** 2 + centered(cosine) ** 2)) / (loudEnd * energy));
}

function accumulateCarrierMatrix(samples, firstEnd, lastStart, wave, matrix, n) {
  matrix.fill(0);
  for (let i = firstEnd; i < lastStart; i++) {
    const x = samples[i] / 32768,
      s = wave.sin[i % 480],
      c = wave.cos[i % 480];
    matrix[0]++;
    matrix[1] += s;
    matrix[2] += c;
    matrix[4] += s * s;
    matrix[5] += s * c;
    matrix[8] += c * c;
    matrix[18] += x;
    matrix[19] += x * s;
    matrix[20] += x * c;
  }
  matrix[3] = matrix[1];
  matrix[6] = matrix[2];
  matrix[7] = matrix[5];
  for (let i = 0; i < 9; i++) matrix[i] /= n;
  for (let i = 18; i < 21; i++) matrix[i] /= n;
}

// The quiet prelude extends the usual interval to negative sample indices.
// It also requires intermediate finiteness checks, unlike the original fit.
const unchanged = (v) => v;

function chooseGate(value, model, dc, start, end, opening, checked = unchanged) {
  let cost = 0;
  for (let i = start; i < end; i++) {
    const x = value(i),
      estimate = opening ? model(i) : dc;
    cost += checked((x - estimate) ** 2);
  }
  let best = checked(cost),
    gate = start;
  // Move one sample across the edge at a time. Equal costs keep the earliest edge.
  for (let i = start; i < end; i++) {
    const x = value(i),
      noise = (x - dc) ** 2,
      carrier = (x - model(i)) ** 2;
    const delta = opening ? noise - carrier : carrier - noise;
    cost = checked(cost + delta);
    if (cost < best) {
      best = cost;
      gate = i + 1;
    }
  }
  return gate;
}

function measureResidual(value, model, dc, start, end, openingGate, closingGate, ring, checked = unchanged) {
  let rolling = 0,
    maxSquared = -1,
    maxResidualAt = start;
  ring.fill(0);
  for (let i = start; i < end; i++) {
    const at = i - start,
      slot = at % 48;
    const x = value(i),
      estimate = i >= openingGate && i < closingGate ? model(i) : dc;
    const residual = checked((x - estimate) ** 2);
    rolling = checked(rolling + (residual - ring[slot]));
    ring[slot] = residual;
    if (at >= 47 && rolling > maxSquared) {
      maxSquared = rolling;
      maxResidualAt = i - 47;
    }
  }
  return { maxResidual: finite(Math.sqrt(Math.max(0, maxSquared) / 48)), maxResidualAt };
}

function fitCarrier(samples, length, loudEnd, firstEnd, lastStart, wave, matrix, ring, counters, frequencyIndex) {
  const score = carrierScore(samples, loudEnd, wave);
  const invalid = (code) => ({
    score,
    openingGate: null,
    closingGate: null,
    maxResidual: null,
    maxResidualAt: null,
    code,
    condition: null,
    coefficients: null
  });
  const n = lastStart - firstEnd;
  if (n <= 0) return invalid(1);
  accumulateCarrierMatrix(samples, firstEnd, lastStart, wave, matrix, n);
  const [a, b, c, d, e, f, g, h, j] = matrix;
  const det = a * (e * j - f * h) - b * (d * j - f * g) + c * (d * h - e * g);
  if (!Number.isFinite(det) || Math.abs(det) < Number.EPSILON) return invalid(2);
  // Store the inverse directly in the second 3 x 3 block of the scratch matrix.
  matrix[9] = (e * j - f * h) / det;
  matrix[10] = (c * h - b * j) / det;
  matrix[11] = (b * f - c * e) / det;
  matrix[12] = (f * g - d * j) / det;
  matrix[13] = (a * j - c * g) / det;
  matrix[14] = (c * d - a * f) / det;
  matrix[15] = (d * h - e * g) / det;
  matrix[16] = (b * g - a * h) / det;
  matrix[17] = (a * e - b * d) / det;
  let norm = 0,
    inverseNorm = 0;
  for (let row = 0; row < 3; row++) {
    norm = Math.max(norm, Math.abs(matrix[row * 3]) + Math.abs(matrix[row * 3 + 1]) + Math.abs(matrix[row * 3 + 2]));
    inverseNorm = Math.max(
      inverseNorm,
      Math.abs(matrix[9 + row * 3]) + Math.abs(matrix[10 + row * 3]) + Math.abs(matrix[11 + row * 3])
    );
    matrix[21 + row] =
      matrix[9 + row * 3] * matrix[18] + matrix[10 + row * 3] * matrix[19] + matrix[11 + row * 3] * matrix[20];
  }
  const condition = norm * inverseNorm;
  const dc = matrix[21],
    sn = matrix[22],
    cs = matrix[23];
  if (![condition, dc, sn, cs].every(Number.isFinite) || condition > 100) return invalid(2);
  const model = (i) => dc + sn * wave.sin[i % 480] + cs * wave.cos[i % 480];
  const value = (i) => samples[i] / 32768;
  const openingGate = chooseGate(value, model, dc, 0, firstEnd, true),
    closingGate = chooseGate(value, model, dc, lastStart, length, false);
  const windows = Math.max(0, length - 47);
  counters.residual[frequencyIndex] += windows;
  if (counters.residual[frequencyIndex] > MARKER_LIMITS.residualWindows) throw Error('marker_residual_bound');
  const { maxResidual, maxResidualAt } = measureResidual(value, model, dc, 0, length, openingGate, closingGate, ring);
  return {
    score,
    openingGate,
    closingGate,
    maxResidual,
    maxResidualAt,
    code: 0,
    condition,
    coefficients: [dc, sn, cs]
  };
}

function preludeResidual(samples, length, edges, fit, wave, scratch, counters, index) {
  const count = edges.prelude.kind === 'UnclaimedQuiet' ? edges.prelude.count : 0;
  if (!count) return { code: 0, openingGate: null, maxResidual: null, maxResidualAt: null };
  if (fit.code !== 0) return { code: 1, openingGate: null, maxResidual: null, maxResidualAt: null };
  const windows = Math.max(0, length + count - 47);
  counters.residual[index] += windows;
  if (counters.residual[index] > MARKER_LIMITS.residualWindows) throw Error('marker_residual_bound');
  const [dc, sn, cs] = fit.coefficients;
  const model = (i) => {
    const phase = ((i % 480) + 480) % 480;
    return dc + sn * wave.sin[phase] + cs * wave.cos[phase];
  };
  const value = (i) => (i < 0 ? scratch.prelude[count + i] : samples[i]) / 32768;
  const openingGate = chooseGate(value, model, dc, -count, edges.firstEnd, true, finite);
  const peak = measureResidual(value, model, dc, -count, length, openingGate, fit.closingGate, scratch.ring, finite);
  return { code: 2, openingGate, ...peak };
}

function measureLocalEnergy(samples, length, counters) {
  const local = { windows: Math.floor(length / 480), hits: 0, firstPair: -1, amplitudes: [null, null, null, null] };
  counters.local += local.windows;
  if (counters.local > MARKER_LIMITS.localWindows) throw Error('marker_local_bound');
  let previousHit = false,
    previousA = 0,
    previousB = 0;
  for (let start = 0; start + 480 <= length; start += 480) {
    let as = 0,
      ac = 0,
      bs = 0,
      bc = 0;
    for (let i = 0; i < 480; i++) {
      const x = samples[start + i] / 32768;
      as += x * basis[0].sin[i];
      ac += x * basis[0].cos[i];
      bs += x * basis[1].sin[i];
      bc += x * basis[1].cos[i];
    }
    const A = finite(Math.hypot(as, ac) / 240),
      B = finite(Math.hypot(bs, bc) / 240),
      major = Math.max(A, B),
      minor = Math.min(A, B);
    const hit = major >= 0.4 && minor >= 0.1 && minor / major >= 0.2;
    if (hit) local.hits++;
    if (hit && previousHit && local.firstPair < 0) {
      local.firstPair = start - 480;
      local.amplitudes = [previousA, previousB, A, B];
    }
    previousHit = hit;
    previousA = A;
    previousB = B;
  }
  return local;
}

function fitsOnly(fit, other) {
  return fit.code === 0 && fit.maxResidual <= 0.14 && fit.score >= 0.6 && other.score < 0.05;
}

function classifyCarriers(loudEnd, local, fits) {
  const result = (identity, reason) => ({ identity, reason, fits, local });
  if (loudEnd < 1440) return result('unknown', 'insufficient_samples');
  if (local.firstPair >= 0) return result('mixed', 'simultaneous_local_energy');
  if (fits.every((f) => f.score >= 0.05)) return result('mixed', 'simultaneous_energy');
  const a = fitsOnly(fits[0], fits[1]),
    b = fitsOnly(fits[1], fits[0]);
  if (a !== b) {
    const selected = a ? fits[0] : fits[1];
    if (!(selected.guard.maxResidual > 0.14)) return result(a ? 'a' : 'b', 'none');
  } else if (fits.some((f) => f.code !== 0)) return result('unknown', 'invalid_metadata_or_fit');
  return result('unknown', 'single_carrier_inconsistent');
}

function classify(samples, length, edges, scratch, counters) {
  const local = measureLocalEnergy(samples, length, counters);
  const fits = basis.map((wave, i) =>
    fitCarrier(
      samples,
      length,
      edges.loudEnd,
      edges.firstEnd,
      edges.lastStart,
      wave,
      scratch.matrix,
      scratch.ring,
      counters,
      i
    )
  );
  fits.forEach((fit, i) => {
    fit.guard = preludeResidual(samples, length, edges, fit, basis[i], scratch, counters, i);
  });
  return classifyCarriers(edges.loudEnd, local, fits);
}

/** Chunk boundaries are irrelevant; RMS blocks restart at EACH metadata row. */
export function decodeSourceAudio(chunks, rows, clock) {
  return decodeObservedRows(chunks, rows, clock, false);
}

/** Pure classification facts only. This does not establish continuity, create
 * a clock, or authorize any native/ordinary decoder acceptance. */
export function classifyObservedSourceAudio(chunks, rows) {
  return decodeObservedRows(chunks, rows, undefined, true);
}

function checkSampleRow(r, i, observed, clock, lastEnd) {
  if (r.index !== i || !Number.isSafeInteger(r.pts) || !Number.isSafeInteger(r.samples) || r.samples <= 0)
    throw Error('marker_audio_metadata');
  if (!observed && clock === undefined && lastEnd !== undefined && r.pts !== lastEnd)
    throw Error('marker_audio_continuity');
}

function checkAudioMetadata(chunks, rows, clock, observed) {
  if (!Array.isArray(chunks) || !Array.isArray(rows) || !rows.length) throw Error('marker_audio_metadata');
  if (clock !== undefined) assertAudioClock(clock, chunks, rows);
  let bytes = 0,
    total = 0,
    lastEnd;
  for (const chunk of chunks) {
    if (!(chunk instanceof Uint8Array)) throw Error('marker_pcm_type');
    bytes = safe(bytes + chunk.byteLength);
  }
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    checkSampleRow(r, i, observed, clock, lastEnd);
    lastEnd = safe(r.pts + r.samples);
    total = safe(total + r.samples);
  }
  if (safe(total * 2) !== bytes) throw Error('marker_pcm_length');
  return { bytes, total, lastEnd };
}

function pcmReader(chunks) {
  let ci = 0,
    bi = 0;
  const byte = () => {
    while (ci < chunks.length && bi === chunks[ci].byteLength) {
      ci++;
      bi = 0;
    }
    return chunks[ci][bi++];
  };
  const sample = () => {
    const n = byte() | (byte() << 8);
    return n >= 32768 ? n - 65536 : n;
  };
  return sample;
}

function readBlock(samples, position, count, sample) {
  if (position + count > samples.length) throw Error('marker_episode_bound');
  let energy = 0;
  for (let i = 0; i < count; i++) {
    const v = sample();
    samples[position + i] = v;
    energy += (v / 32768) ** 2;
  }
  return energy;
}

function decodeObservedRows(chunks, rows, clock, observed) {
  const { bytes, total, lastEnd } = checkAudioMetadata(chunks, rows, clock, observed);
  const samples = new Int16Array(MARKER_LIMITS.episodeSamples),
    matrix = new Float64Array(32),
    ring = new Float64Array(48);
  let scratchBytes =
    samples.byteLength +
    matrix.byteLength +
    ring.byteLength +
    basis.reduce((n, b) => n + b.sin.byteLength + b.cos.byteLength, 0);
  if (scratchBytes > MARKER_LIMITS.scratchBytes) throw Error('marker_scratch_bound');
  const sample = pcmReader(chunks);
  const counters = { residual: [0, 0], local: 0 },
    episodes = [];
  let blockCount = 0,
    episode,
    filled = 0,
    ordinal = 0,
    previous,
    prelude;
  function beginEpisode(row, start, count, pts, endpoint) {
    const predecessor = previous ? { ...previous } : { kind: 'FileOrigin', row: 0, offset: 0, count: 0, owner: -1 };
    if (predecessor.kind === 'UnclaimedQuiet') {
      if (!prelude) {
        prelude = new Int16Array(480);
        scratchBytes += prelude.byteLength;
      }
      prelude.set(samples.subarray(0, predecessor.count));
    }
    samples.copyWithin(0, 480, 480 + count);
    episode = {
      onset: pts,
      firstMetadataIndex: row.index,
      firstEnd: count,
      lastStart: 0,
      loudEnd: count,
      firstLoudLeft: endpoint(start, 'left'),
      prelude: predecessor
    };
    filled = 0;
  }

  function appendBlock(row, start, count, pts, endpoint, loud) {
    if (loud) {
      episode.lastStart = filled;
      episode.loudEnd = filled + count;
      episode.lastLoudRight = endpoint(start + count, 'right');
    }
    filled += count;
    if (!loud) {
      if (episodes.length >= MARKER_LIMITS.episodes) throw Error('marker_episode_count_bound');
      episodes.push({
        ...episode,
        end: safe(pts + count),
        closureRight: endpoint(start + count, 'right'),
        metadataRowCount: row.index - episode.firstMetadataIndex + 1,
        ...classify(samples, filled, episode, { matrix, ring, prelude }, counters)
      });
      previous = { kind: 'PriorClosure', row: row.index, offset: start, count, owner: episodes.length - 1 };
      episode = undefined;
      filled = 0;
    }
  }

  function measureBlock(row, start) {
    const count = Math.min(480, row.samples - start),
      position = episode ? filled : 480;
    const energy = readBlock(samples, position, count, sample);
    blockCount++;
    const loud = Math.sqrt(energy / count) > 0.15,
      pts = safe(row.pts + start);
    const endpoint = (inRow, side) => ({
      ordinal: safe(ordinal + inRow - start),
      row: row.index,
      inRow,
      raw: safe(row.pts + inRow),
      side
    });
    if (loud && !episode) beginEpisode(row, start, count, pts, endpoint);
    if (episode) appendBlock(row, start, count, pts, endpoint, loud);
    else {
      samples.copyWithin(0, 480, 480 + count);
      previous = { kind: 'UnclaimedQuiet', row: row.index, offset: start, count, owner: -1 };
    }
    ordinal = safe(ordinal + count);
  }
  // While inactive, the previous unclaimed block occupies [0,480), and the
  // current block is staged at 480. A prior closure never supplies samples.
  for (const row of rows) for (let start = 0; start < row.samples; start += 480) measureBlock(row, start);
  if (episode) throw Error('marker_unmatched_eof');
  return {
    schema: MARKER_SCHEMA,
    metadataSamples: total,
    decodedBytes: bytes,
    detectorBlockCount: blockCount,
    scratchBytes,
    audioRange: [rows[0].pts, lastEnd],
    residualWindowCounts: counters.residual,
    localWindowCount: counters.local,
    episodes
  };
}
