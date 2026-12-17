import { decodeSourceAudio, SOURCE_FREQUENCIES } from '../../scripts/event-source-markers.mjs';
import { decodeMarkerVisuals } from '../../scripts/event-marker-record.mjs';
import { buildMarkerContexts } from '../../scripts/event-marker-contexts.mjs';
import { packMarkerRecord } from '../../scripts/event-marker-evidence.mjs';
const cache = new Map();

const sampleRate = 48000;
function writePulseSample(pcm, sample, identity, phase) {
  const wave = 0.65 * Math.sin((2 * Math.PI * SOURCE_FREQUENCIES[identity] * phase) / sampleRate);
  pcm.writeInt16LE(Math.round(wave * 32768), sample * 2);
}

function sourceAudio(carryIn) {
  const count = 18 * sampleRate,
    pcm = Buffer.alloc(count * 2),
    audioRows = [];
  for (let sample = 0; sample < count; sample++) {
    const identity = sample < 9 * sampleRate ? 'a' : 'b';
    const base = (identity === 'a' ? 1 : 9) * sampleRate + 14400;
    const n = sample - base,
      phase = ((n % sampleRate) + sampleRate) % sampleRate;
    if (carryIn && sample >= sampleRate && sample < 52800) writePulseSample(pcm, sample, 'a', sample - sampleRate);
    if (n >= 0 && phase < 4800 && sample < 17 * sampleRate && !(carryIn && sample < 67200))
      writePulseSample(pcm, sample, identity, phase);
  }
  for (let sample = 0; sample < count; sample += 1024)
    audioRows.push({ index: audioRows.length, pts: sample, samples: Math.min(1024, count - sample) });
  return { pcm, audioRows };
}

function sourceVisuals(carryIn) {
  const videoRows = [],
    rgb = Buffer.alloc(541 * 6);
  for (let i = 0; i <= 540; i++) {
    videoRows.push({ index: i, pts: i * 3000 });
    if (i >= 30 && i < 510) rgb[i * 6 + (i < 270 ? 0 : 2)] = 255;
    const carried = carryIn && i >= 30 && i < 33;
    const pulse = i >= 39 && i < 510 && (i - 39) % 30 < 3 && !(carryIn && i < 42);
    if (carried || pulse) rgb.fill(255, i * 6 + 3, i * 6 + 6);
  }
  return { rgb, videoRows };
}

function sourceSelection(identity, index, carryIn) {
  const offset = 240 * index;
  const pulses = [0, 1, 2, 3].map((n) => {
    if (carryIn && n === 0) return { tick: 30, sourcePts: 0 };
    return { tick: 39 + offset + 30 * n, sourcePts: 27000 + 90000 * n };
  });
  return {
    identity,
    revision: 1,
    tick: 30 + offset,
    fps: 30,
    sourcePts: 0,
    endTick: 150 + offset,
    lastSourcePts: 357000,
    carryIn,
    sourcePulses: [carryIn ? 0 : 27000, 117000, 207000, 297000],
    pulses
  };
}

/** Literal PCM/pixels only. These are synthetic validator inputs, never capacity evidence. */
export function sourceMarkerFixture({ carryIn = false } = {}) {
  if (cache.has(carryIn)) return structuredClone(cache.get(carryIn));
  const { pcm, audioRows } = sourceAudio(carryIn);
  const { rgb, videoRows } = sourceVisuals(carryIn);
  const record = {
    ...decodeSourceAudio([pcm], audioRows),
    ...decodeMarkerVisuals(rgb, videoRows),
    watermarks: [],
    recordingSha256: 'a'.repeat(64),
    audioStreamIndex: 1,
    videoStreamIndex: 0
  };
  record.episodes.forEach((e, id) => (e.id = id));
  const selections = ['a', 'b'].map((identity, index) => sourceSelection(identity, index, carryIn && index === 0));
  const bound = buildMarkerContexts(record, {
    selections,
    windows: [
      { identity: 'a', start: 2, end: 8 },
      { identity: 'b', start: 10, end: 16 }
    ]
  });
  record.contexts = bound.contexts;
  const pairs = bound.contexts.flatMap((c) => c.pairs);
  const cached = {
    markerSchema: record.schema,
    markerEvidence: packMarkerRecord(record),
    transitionMarkers: bound.transitions,
    markerWindows: bound.measured,
    markerCount: pairs.length,
    avDriftMs: Math.max(...pairs.map((p) => Math.abs(p.offsetNumerator / 720)))
  };
  cache.set(carryIn, cached);
  return structuredClone(cached);
}
