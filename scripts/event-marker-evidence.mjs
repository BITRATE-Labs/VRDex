import { MARKER_SCHEMA } from './event-source-markers.mjs';
import { IDENTITY_CODES, validateIdentityEpochs } from './event-marker-record.mjs';
import { associateContext } from './event-marker-association.mjs';
import { MARKER_WIRE_SCHEMA, packAudioEpisode, unpackAudioEpisode } from './event-marker-wire.mjs';
import { transportProjectionFromWire } from './event-marker-transport-wire.mjs';
import { createTransportComparison } from './event-marker-transport-domain.mjs';

const CLASS = { unknown: 0, a: 1, b: 2, mixed: 3 };
const DISPOSITION = {
  paired_full: 0,
  previous_epoch_tail: 1,
  existing_carry_in_fragment: 2,
  existing_steady_edge_fragment: 3,
  recorded_pre_epoch_exclusion: 4,
  failure: 5
};
const inverse = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [v, k]));
const CLASS_NAME = inverse(CLASS),
  IDENTITY_NAME = inverse(IDENTITY_CODES);
const safe = (n) => {
  if (!Number.isSafeInteger(n)) throw Error('marker_integer');
  return n;
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const bytes = (value) =>
  Buffer.byteLength(
    JSON.stringify(value, (_key, v) => {
      if (typeof v === 'number' && !Number.isFinite(v)) throw Error('marker_nonfinite');
      if (v === undefined) throw Error('marker_missing_field');
      return v;
    })
  );

function checkEvidenceRows(record) {
  for (const [field, count, wire, reason] of [
    ['episodes', 4096, 256, 'episode'],
    ['visuals', 4096, 48, 'visual'],
    ['watermarks', 64, 96, 'watermark'],
    ['contexts', 16, 1024, 'context']
  ]) {
    const rows = record[field];
    if (!Array.isArray(rows) || rows.length > count) throw Error(`marker_${reason}_bound`);
    for (const row of rows) if (bytes(row) + 1 > wire) throw Error(`marker_${reason}_wire_bound`);
  }
  if (!Array.isArray(record.identityEpochs) || record.identityEpochs.length > 32) throw Error('marker_identity_bound');
}

function countContextReferences(record) {
  let references = 0;
  for (const row of record.contexts) {
    if (!Array.isArray(row[5]) || !Array.isArray(row[6])) throw Error('marker_context_wire');
    references += row[5].length + row[6].length;
  }
  return references;
}

/** Size checks are separate from semantic admission; no diagnostics are rounded. */
export function assertMarkerEvidenceSize(records) {
  if (!Array.isArray(records)) throw Error('marker_evidence_bound');
  let epochRows = 0,
    references = 0;
  for (const record of records) {
    checkEvidenceRows(record);
    epochRows += record.identityEpochs.length;
    references += countContextReferences(record);
  }
  if (references > 8192) throw Error('marker_reference_bound');
  for (const record of records)
    if (record.transportClock && bytes(record.transportClock) > 65536) throw Error('marker_transport_wire');
  const header = {
    schema: MARKER_SCHEMA,
    records: records.map(({ episodes, visuals, contexts, transportClock, ...header }) => ({
      ...header,
      ...(transportClock
        ? { transportClock: { schema: transportClock.schema, bindingSha256: transportClock.bindingSha256 } }
        : {})
    }))
  };
  const headersWithReserve = bytes(header) + 1024;
  const total = bytes({ schema: MARKER_SCHEMA, records }) + 1024;
  if (headersWithReserve > 8192 || total > 524288) throw Error('marker_evidence_bound');
  return { bytes: total, headersWithReserve, epochRows, references, reservedFailureBytes: 1024 };
}

function contextTuple(context) {
  return [
    context.kind === 'transition' ? 0 : 1,
    CLASS[context.identity],
    context.selection,
    context.start,
    context.end,
    context.pairs.map((p) => [p.visualId, p.videoPts, p.episodeId, p.offsetNumerator]),
    context.dispositions.map((d) => [d.episodeId, DISPOSITION[d.code], d.visualId]),
    context.carryIn ? [[context.carryIn.visualId, context.carryIn.episodeId]] : []
  ];
}

function summaryRanges(episodes) {
  return [0, 1].map((i) => {
    const min = [null, null, null, null],
      max = [null, null, null, null];
    let invalidFits = 0;
    for (const e of episodes) {
      const f = e.fits[i];
      if (f.code !== 0) {
        invalidFits++;
        continue;
      }
      [...f.coefficients, f.condition].forEach((n, k) => {
        if (!Number.isFinite(n)) throw Error('marker_nonfinite');
        min[k] = min[k] === null ? n : Math.min(min[k], n);
        max[k] = max[k] === null ? n : Math.max(max[k], n);
      });
    }
    return { min, max, invalidFits };
  });
}

/** Build fresh immutable wire rows; source observations are never changed. */
export function packMarkerRecord(record) {
  if (record.schema !== MARKER_SCHEMA) throw Error('marker_schema');
  const used = new Set(record.contexts.flatMap((c) => c.dispositions.map((d) => d.episodeId)));
  const classCounts = [0, 0, 0, 0];
  const episodes = record.episodes.map((e, i) => {
    if (e.id !== i) throw Error('marker_episode_reference');
    classCounts[CLASS[e.identity]]++;
    return packAudioEpisode(e);
  });
  const contexts = record.contexts.map(contextTuple);
  const projection = record.transportClock ? transportProjectionFromWire(record.transportClock, record) : undefined;
  if (projection)
    for (const v of record.visuals)
      if (projection.videoRows[v.startFrame]?.pts !== v.start || projection.videoRows[v.endFrame]?.pts !== v.end)
        throw Error('marker_transport_frame');
  const result = {
    schema: MARKER_SCHEMA,
    episodeEncoding: MARKER_WIRE_SCHEMA,
    recordingSha256: record.recordingSha256,
    audioStreamIndex: record.audioStreamIndex,
    videoStreamIndex: record.videoStreamIndex,
    metadataSamples: record.metadataSamples,
    decodedBytes: record.decodedBytes,
    detectorBlockCount: record.detectorBlockCount,
    audioRange: [...record.audioRange],
    videoRange: [...record.videoRange],
    videoFrames: record.videoFrames,
    residualWindowCounts: [...record.residualWindowCounts],
    localWindowCount: record.localWindowCount,
    coefficientAndConditionRanges: summaryRanges(record.episodes),
    classCounts,
    contextCounts: [contexts.length, contexts.reduce((n, c) => n + c[5].length + c[6].length, 0)],
    outsideRequiredContexts: record.episodes.length - used.size,
    episodes,
    contexts,
    visuals: record.visuals.map((v) => [v.id, v.start, v.end, IDENTITY_CODES[v.identity], v.watermark]),
    watermarks: record.watermarks.map((w) => [
      w.selectionTick,
      w.selectionVideoPts,
      w.selectionSourcePts,
      w.firstPulseTick,
      w.firstPulseSourcePts,
      w.carryIn,
      IDENTITY_CODES[w.identity]
    ]),
    identityEpochs: record.identityEpochs.map((row) => [...row]),
    visualCount: record.visuals.length,
    watermarkCount: record.watermarks.length,
    ...(projection ? { transportClock: structuredClone(record.transportClock) } : {})
  };
  assertMarkerEvidenceSize([result]);
  // Freeze every newly allocated row. JSON consumers receive their own copy.
  const freeze = (x) => {
    if (x && typeof x === 'object') {
      Object.values(x).forEach(freeze);
      Object.freeze(x);
    }
    return x;
  };
  return freeze(result);
}

function checkRecordingBinding(record) {
  if (
    !/^[a-f0-9]{64}$/.test(record.recordingSha256) ||
    !Number.isSafeInteger(record.audioStreamIndex) ||
    record.audioStreamIndex < 0 ||
    !Number.isSafeInteger(record.videoStreamIndex) ||
    record.videoStreamIndex < 0
  )
    throw Error('marker_recording_binding');
  for (const key of ['metadataSamples', 'decodedBytes', 'detectorBlockCount', 'videoFrames', 'localWindowCount'])
    if (!Number.isSafeInteger(record[key]) || record[key] < 0) throw Error('marker_count');
  if (
    record.metadataSamples <= 0 ||
    record.videoFrames < 2 ||
    safe(record.metadataSamples * 2) !== record.decodedBytes ||
    record.detectorBlockCount < Math.ceil(record.metadataSamples / 480) ||
    record.detectorBlockCount > record.metadataSamples
  )
    throw Error('marker_audio_conservation');
}

function checkRecordingRanges(record, transport) {
  if (
    !Array.isArray(record.audioRange) ||
    record.audioRange.length !== 2 ||
    !record.audioRange.every(Number.isSafeInteger)
  )
    throw Error('marker_audio_range');
  if (
    transport
      ? record.metadataSamples !== transport.audioRows.length * 1024 ||
        record.audioRange[0] !== transport.audioRows[0].pts ||
        record.audioRange[1] !== transport.audioRows.at(-1).pts + 1024 ||
        record.videoFrames !== transport.videoRows.length ||
        record.videoRange[0] !== transport.videoRows[0].pts ||
        record.videoRange[1] !== transport.videoRows.at(-1).pts
      : record.audioRange[1] - record.audioRange[0] !== record.metadataSamples
  )
    throw Error('marker_audio_range');
}

function checkEpisodeExtent({ first, last, end, length, loud }, record, previous) {
  if (
    length <= 0 ||
    length > 12000 ||
    loud <= 0 ||
    loud >= length ||
    end.ordinal - last.ordinal > 480 ||
    first.inRow % 480 ||
    first.row > last.row ||
    last.row > end.row ||
    first.ordinal < 0 ||
    end.ordinal > record.metadataSamples ||
    (previous && first.ordinal < previous.closureRight.ordinal)
  )
    throw Error('marker_episode_range');
}

function checkEpisodeCoordinates({ first, last, end }, record, transport) {
  for (const point of [first, last, end])
    if (
      transport
        ? point.row >= transport.audioRows.length ||
          point.inRow > 1024 ||
          point.ordinal !== point.row * 1024 + point.inRow ||
          point.raw !== transport.audioRows[point.row].pts + point.inRow
        : point.raw !== safe(record.audioRange[0] + point.ordinal) ||
          point.row >= record.detectorBlockCount ||
          point.inRow > point.ordinal ||
          point.inRow > record.metadataSamples
    )
      throw Error('marker_episode_range');
  for (const [left, right] of [
    [first, last],
    [last, end]
  ])
    if (
      left.row === right.row
        ? right.inRow - left.inRow !== right.ordinal - left.ordinal
        : right.row - left.row > right.ordinal - left.ordinal || right.inRow > right.ordinal - left.ordinal
    )
      throw Error('marker_episode_range');
}

function checkPreludeOrigin(id, first, p) {
  if (
    id !== 0 ||
    first.ordinal !== 0 ||
    first.row !== 0 ||
    first.inRow !== 0 ||
    p.row !== 0 ||
    p.offset !== 0 ||
    p.count !== 0 ||
    p.owner !== -1
  )
    throw Error('marker_prelude');
}

function checkPreludeContinuity(id, first, p, previous) {
  if (p.kind === 'PriorClosure') {
    if (
      !previous ||
      p.owner !== id - 1 ||
      first.ordinal !== previous.closureRight.ordinal ||
      p.row !== previous.closureRight.row ||
      p.offset + p.count !== previous.closureRight.inRow ||
      p.count !== previous.closureRight.ordinal - previous.lastLoudRight.ordinal
    )
      throw Error('marker_prelude');
  } else if (
    p.kind !== 'UnclaimedQuiet' ||
    p.owner !== -1 ||
    (previous && first.ordinal - p.count < previous.closureRight.ordinal)
  )
    throw Error('marker_prelude');
}

function checkEpisodePrelude(id, first, p, previous) {
  if (p.kind === 'FileOrigin') {
    checkPreludeOrigin(id, first, p);
  } else {
    if (
      p.count < 1 ||
      p.count > 480 ||
      p.offset % 480 ||
      p.count > first.ordinal ||
      !((p.row === first.row && p.offset + p.count === first.inRow) || (p.row + 1 === first.row && first.inRow === 0))
    )
      throw Error('marker_prelude');
    checkPreludeContinuity(id, first, p, previous);
  }
}

function countFitResiduals(f, i, residual, length) {
  if (!Number.isFinite(f.score) || f.score < 0) throw Error('marker_fit_range');
  if (f.code === 0) {
    if (
      f.openingGate < 0 ||
      f.closingGate < f.openingGate ||
      f.closingGate > length ||
      f.maxResidual < 0 ||
      f.maxResidualAt < 0 ||
      f.maxResidualAt + 48 > length
    )
      throw Error('marker_fit_range');
    residual[i] += Math.max(0, length - 47);
  }
}

function countGuardResiduals(f, i, residual, p, length, loud) {
  const guardCode = p.kind === 'UnclaimedQuiet' ? (f.code === 0 ? 2 : 1) : 0,
    g = f.guard;
  if (g.code !== guardCode) throw Error('marker_fit_guard');
  if (guardCode === 2) {
    if (
      g.openingGate < -p.count ||
      g.openingGate > Math.min(480, loud) ||
      g.maxResidual < 0 ||
      g.maxResidualAt < -p.count ||
      g.maxResidualAt + 48 > length
    )
      throw Error('marker_fit_guard');
    residual[i] += Math.max(0, length + p.count - 47);
  }
}

function checkLocalPair(local, length) {
  if (local.firstPair !== -1) {
    if (local.firstPair < 0 || local.firstPair % 480 || local.firstPair + 960 > length || local.hits < 2)
      throw Error('marker_local_pair');
    for (let j = 0; j < 4; j += 2) {
      const major = Math.max(local.amplitudes[j], local.amplitudes[j + 1]),
        minor = Math.min(local.amplitudes[j], local.amplitudes[j + 1]);
      if (major < 0.4 || minor < 0.1 || minor / major < 0.2) throw Error('marker_local_pair');
    }
  }
}

function expectedCarrierClass(fits) {
  const eligible = fits.map(
    (f, i) => f.code === 0 && f.maxResidual <= 0.14 && f.score >= 0.6 && fits[1 - i].score < 0.05
  );
  if (eligible.filter(Boolean).length === 1) {
    const index = eligible[0] ? 0 : 1;
    if (!(fits[index].guard.maxResidual > 0.14)) return { identity: index === 0 ? 'a' : 'b', reason: 'none' };
  } else if (fits.some((f) => f.code !== 0)) return { identity: 'unknown', reason: 'invalid_metadata_or_fit' };
  return { identity: 'unknown', reason: 'single_carrier_inconsistent' };
}

// Reconstruct the expected classification from wire facts independently
// of the detector so a bad emitted label cannot validate itself.
function expectedClassification(local, loud, fits) {
  if (loud < 1440) return { identity: 'unknown', reason: 'insufficient_samples' };
  if (local.firstPair >= 0) return { identity: 'mixed', reason: 'simultaneous_local_energy' };
  if (fits.every((f) => f.score >= 0.05)) return { identity: 'mixed', reason: 'simultaneous_energy' };
  return expectedCarrierClass(fits);
}

function checkClassification(e, cls, local, loud, fits) {
  const { identity, reason } = expectedClassification(local, loud, fits);
  if (e.identity !== identity || e.reason !== reason)
    throw Error(cls === 1 || cls === 2 ? 'marker_source_classification' : 'marker_rejected_classification');
}

function unpackEpisodes(record, transport) {
  const classCounts = [0, 0, 0, 0],
    residual = [0, 0];
  let localTotal = 0,
    previous;
  const episodes = record.episodes.map((leaf, id) => {
    let e;
    try {
      e = unpackAudioEpisode(leaf);
    } catch {
      throw Error('marker_episode_tuple');
    }
    const { firstLoudLeft: first, lastLoudRight: last, closureRight: end, prelude: p, local, fits } = e;
    const length = safe(end.ordinal - first.ordinal),
      loud = e.loudEnd,
      cls = CLASS[e.identity];
    const interval = { first, last, end, length, loud };
    checkEpisodeExtent(interval, record, previous);
    checkEpisodeCoordinates(interval, record, transport);
    checkEpisodePrelude(id, first, p, previous);
    for (const [i, f] of fits.entries()) {
      countFitResiduals(f, i, residual, length);
      countGuardResiduals(f, i, residual, p, length, loud);
    }
    if (local.windows !== Math.floor(length / 480) || local.hits < 0 || local.hits > local.windows)
      throw Error('marker_local_conservation');
    localTotal += local.windows;
    checkLocalPair(local, length);
    checkClassification(e, cls, local, loud, fits);
    classCounts[cls]++;
    previous = e;
    return { id, ...e };
  });
  if (
    !same(classCounts, record.classCounts) ||
    !same(residual, record.residualWindowCounts) ||
    residual.some((n) => n > 12000000) ||
    localTotal !== record.localWindowCount ||
    localTotal > 1200000
  )
    throw Error('marker_record_conservation');
  return episodes;
}

function checkFitBounds(summary, invalid, episodes) {
  if (invalid === episodes.length) {
    if ([...summary.min, ...summary.max].some((n) => n !== null)) throw Error('marker_fit_summary');
  } else {
    for (let j = 0; j < 4; j++)
      if (!Number.isFinite(summary.min[j]) || !Number.isFinite(summary.max[j]) || summary.min[j] > summary.max[j])
        throw Error('marker_fit_summary');
    if (summary.min[3] <= 0 || summary.max[3] > 100) throw Error('marker_fit_summary');
  }
}

function checkFitSummaries(record, episodes) {
  if (!Array.isArray(record.coefficientAndConditionRanges) || record.coefficientAndConditionRanges.length !== 2)
    throw Error('marker_fit_summary');
  record.coefficientAndConditionRanges.forEach((summary, i) => {
    const invalid = episodes.filter((e) => e.fits[i].code !== 0).length;
    if (
      !summary ||
      !same(Object.keys(summary).sort(), ['invalidFits', 'max', 'min']) ||
      summary.invalidFits !== invalid ||
      !Array.isArray(summary.min) ||
      !Array.isArray(summary.max) ||
      summary.min.length !== 4 ||
      summary.max.length !== 4
    )
      throw Error('marker_fit_summary');
    checkFitBounds(summary, invalid, episodes);
  });
}

function unpackVisualEvidence(record, transport) {
  const visuals = record.visuals.map((r, i) => {
    if (!Array.isArray(r) || r.length !== 5) throw Error('marker_visual_reference');
    r.forEach(safe);
    if (r[0] !== i || !(r[3] in IDENTITY_NAME) || r[2] <= r[1] || (i > 0 && r[1] < record.visuals[i - 1][2]))
      throw Error('marker_visual_reference');
    const frame = (pts) => transport.videoRows.findIndex((row) => row.pts === pts);
    const positions = transport ? { startFrame: frame(r[1]), endFrame: frame(r[2]) } : {};
    if (transport && (positions.startFrame < 0 || positions.endFrame < 0)) throw Error('marker_transport_frame');
    return { id: r[0], start: r[1], end: r[2], identity: IDENTITY_NAME[r[3]], watermark: r[4], ...positions };
  });
  const watermarks = record.watermarks.map((r) => {
    if (!Array.isArray(r) || r.length !== 7 || ![1, 2].includes(r[6]) || typeof r[5] !== 'boolean')
      throw Error('marker_watermark');
    r.slice(0, 5).forEach(safe);
    return {
      selectionTick: r[0],
      selectionVideoPts: r[1],
      selectionSourcePts: r[2],
      firstPulseTick: r[3],
      firstPulseSourcePts: r[4],
      carryIn: r[5],
      identity: IDENTITY_NAME[r[6]]
    };
  });
  if (visuals.length !== record.visualCount || watermarks.length !== record.watermarkCount)
    throw Error('marker_visual_conservation');
  return { visuals, watermarks };
}

function checkContextTuple(r) {
  if (!Array.isArray(r) || r.length !== 8 || ![0, 1].includes(r[0]) || ![1, 2].includes(r[1]))
    throw Error('marker_context_tuple');
  r.slice(0, 5).forEach(safe);
}

function resolveContext(r, kind, identity, start, end, q, visuals, raw) {
  if (end - start !== (kind === 'transition' ? 360000 : 540000) || !Array.isArray(r[7]) || r[7].length > 1)
    throw Error('marker_context_window');
  const carryVisualId = r[7].length ? r[7][0][0] : undefined;
  const subject = { kind, identity, selection: r[2], start, end },
    lo = q.context(subject, 'start'),
    hi = q.context(subject, 'end');
  const full = visuals.filter(
    (v) =>
      v.identity === identity &&
      q.test(
        kind === 'transition'
          ? q.all(q.atom(q.video(v, 'start'), '>=', lo), q.atom(q.video(v, 'start'), '<', hi))
          : q.all(
              q.atom(q.video(v, 'start'), '>', q.shift(lo, 18000)),
              q.atom(q.video(v, 'start'), '<', q.shift(hi, -18000))
            )
      ) &&
      v.id !== carryVisualId
  );
  if (full.length < (kind === 'transition' ? 3 : Math.floor(6 - 0.4))) throw Error('marker_full_completeness');
  const actual = associateContext(raw, { ...subject, fullVisualIds: full.map((v) => v.id), carryVisualId }, q);
  if (!actual.valid || !same(contextTuple(actual), r)) throw Error('marker_context_partition');
  return actual;
}

function checkPartitions(record, raw, q) {
  const { episodes, visuals } = raw;
  const used = new Set();
  let transitionCount = 0,
    steadyCount = 0,
    references = 0;
  const contexts = record.contexts.map((r) => {
    checkContextTuple(r);
    const kind = r[0] === 0 ? 'transition' : 'steady',
      identity = CLASS_NAME[r[1]],
      start = r[3],
      end = r[4];
    if (kind === 'transition') transitionCount++;
    else steadyCount++;
    const actual = resolveContext(r, kind, identity, start, end, q, visuals, raw);
    actual.dispositions.forEach((d) => used.add(d.episodeId));
    references += actual.pairs.length + actual.dispositions.length;
    return actual;
  });
  if (
    transitionCount > 8 ||
    steadyCount > 8 ||
    !contexts.length ||
    !same([contexts.length, references], record.contextCounts) ||
    episodes.length - used.size !== record.outsideRequiredContexts
  )
    throw Error('marker_context_conservation');
  return contexts;
}

/** Recompute source classification predicates and complete context partitions.
 * Artifact SHA provenance still requires independent original-file verification. */
export function validateMarkerRecord(record) {
  if (record?.schema !== MARKER_SCHEMA || record.episodeEncoding !== MARKER_WIRE_SCHEMA) throw Error('marker_schema');
  assertMarkerEvidenceSize([record]);
  checkRecordingBinding(record);
  const transport = record.transportClock ? transportProjectionFromWire(record.transportClock, record) : undefined;
  checkRecordingRanges(record, transport);
  const episodes = unpackEpisodes(record, transport);
  checkFitSummaries(record, episodes);
  const { visuals, watermarks } = unpackVisualEvidence(record, transport);
  const raw = {
    visuals,
    episodes,
    watermarks,
    audioRange: record.audioRange,
    videoRange: record.videoRange,
    identityEpochs: record.identityEpochs
  };
  validateIdentityEpochs(raw);
  const q = createTransportComparison(raw, transport);
  const contexts = checkPartitions(record, raw, q);
  return { valid: true, contexts, episodes, visuals, watermarks, identityEpochs: record.identityEpochs };
}
