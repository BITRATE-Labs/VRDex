/**
 * All observation times use the same monotonic clock. Schedule times use epoch ms.
 * Reset accumulated evidence whenever a source recovers, reconnects, or changes.
 * The supervisor owns continuous failure/silence measurement; cached provider
 * status is never decoded-media evidence.
 * @typedef {{slotKey:string, sourceId:string, startAt:number, endAt?:number, available:boolean}} Slot
 * @typedef {{silence?:{thresholdDb:number,durationMs:number},maxOverrunMs?:number}} Policy
 * @typedef {{slotKey:string,sourceId:string,observedAt:number,progressing:boolean,analysisActive:boolean,failureSince?:number,silenceSince?:number,audioLevelDb?:number}} Evidence
 * @typedef {{slotKey:string,sourceId:string,observedAt:number,ready:boolean,progressing?:boolean,prerollReady?:boolean}} Readiness
 * @typedef {{scheduleNow:number,observationNow:number,sessionDeadline:number,mode:'automatic'|'manual'|'hold',current?:Slot,next?:Slot,evidence?:Evidence,nextReadiness?:Readiness,sharesFeed?:boolean,policy:Policy}} HandoffInput
 * @typedef {'media-failure'|'source-unavailable'|'maximum-overrun'|'silence'} SwitchReason
 * @typedef {{kind:'stay'}|{kind:'prepare',slotKey:string}|{kind:'switch',slotKey:string,reason:SwitchReason}|{kind:'hold',reason:SwitchReason|'manual-hold'|'no-current-source'|'invalid-clock',prepare?:{slotKey:string}}|{kind:'stop',reason:'session-deadline'}} HandoffDecision
 */
export const FAILURE_CONFIRMATION_MS = 1_000;
export const OBSERVATION_FRESHNESS_MS = 2_000;
export const PREPARE_MS = 120_000;
const SMART_ADVANCE_WINDOW_MS = 5 * 60_000;

/** @param {number} now @param {number} observedAt */
function fresh(now, observedAt) {
  return Number.isFinite(observedAt) && observedAt <= now && now - observedAt <= OBSERVATION_FRESHNESS_MS;
}
/** @param {number} observedAt @param {number|undefined} since @param {number} duration */
function sustained(observedAt, since, duration) {
  return since !== undefined && Number.isFinite(since) && since >= 0 && observedAt - since >= duration;
}

/** @param {Slot|undefined} slot @param {Evidence|Readiness|undefined} observation @param {number} now */
function matchesFreshObservation(slot, observation, now) {
  return slot && observation && observation.slotKey === slot.slotKey &&
    observation.sourceId === slot.sourceId && fresh(now, observation.observedAt);
}

/** @param {HandoffInput} input */
function nextEligibleAt({ mode, current, next }) {
  if (mode !== 'automatic' || !next?.available) return undefined;
  if (next.slotKey === current?.slotKey && next.sourceId === current?.sourceId) return undefined;
  return Math.max(next.startAt, current?.endAt ?? next.startAt);
}

/** @param {HandoffInput} input @param {number} eligibleAt */
function smartAdvanceStart({ current, next, sharesFeed, policy }, eligibleAt) {
  if (!current?.available || !next || sharesFeed || !policy.silence) return undefined;
  if (current.slotKey === next.slotKey || current.sourceId === next.sourceId) return undefined;
  return Math.max(current.startAt, eligibleAt - SMART_ADVANCE_WINDOW_MS);
}

function shouldPrepare(scheduleNow, eligibleAt, smartAdvanceStartsAt, decodedReady) {
  const warmEarly = smartAdvanceStartsAt !== undefined && scheduleNow >= smartAdvanceStartsAt && scheduleNow < eligibleAt;
  return warmEarly || (scheduleNow >= eligibleAt - PREPARE_MS && !decodedReady);
}

/** @param {HandoffInput} input */
function nextSourceState(input) {
  const { scheduleNow, observationNow, next, nextReadiness, policy } = input;
  const eligibleAt = nextEligibleAt(input);
  if (!next || eligibleAt === undefined) return { ready: false, silenceReady: false };

  const decodedReady = nextReadiness?.ready && matchesFreshObservation(next, nextReadiness, observationNow);
  const ready = scheduleNow >= eligibleAt && decodedReady;
  const smartAdvanceStartsAt = smartAdvanceStart(input, eligibleAt);
  const silenceReady = smartAdvanceStartsAt === undefined
    ? ready
    : (ready && nextReadiness.prerollReady) ||
      (decodedReady && nextReadiness.progressing && scheduleNow - smartAdvanceStartsAt >= policy.silence.durationMs);
  const needsPreparation = shouldPrepare(scheduleNow, eligibleAt, smartAdvanceStartsAt, decodedReady);
  return { ready, silenceReady, prepare: needsPreparation ? { slotKey: next.slotKey } : undefined };
}

/** @param {Evidence} evidence @param {Policy['silence']} silence */
function sustainedSilence(evidence, silence) {
  return silence && evidence.progressing && evidence.analysisActive &&
    Number.isFinite(evidence.audioLevelDb) && evidence.audioLevelDb <= silence.thresholdDb &&
    sustained(evidence.observedAt, evidence.silenceSince, silence.durationMs);
}

/** @param {HandoffInput} input @returns {SwitchReason|undefined} */
function currentSourceReason({ mode, current, evidence, observationNow, scheduleNow, policy }) {
  if (!current) return undefined;
  if (!current.available) return 'source-unavailable';
  if (mode === 'automatic' && current.endAt !== undefined && policy.maxOverrunMs !== undefined &&
      scheduleNow >= current.endAt + policy.maxOverrunMs) return 'maximum-overrun';
  if (!matchesFreshObservation(current, evidence, observationNow)) return undefined;
  if (!evidence.progressing && sustained(evidence.observedAt, evidence.failureSince, FAILURE_CONFIRMATION_MS)) {
    return 'media-failure';
  }
  if (mode === 'automatic' && sustainedSilence(evidence, policy.silence)) return 'silence';
  return undefined;
}

/** Pure reducer. Caller validates policy once at the configuration boundary.
 * @param {HandoffInput} input
 * @returns {HandoffDecision}
 */
export function decideHandoff(input) {
  const { scheduleNow, observationNow, sessionDeadline, mode, current, next } = input;
  if (![scheduleNow, observationNow, sessionDeadline].every(Number.isFinite) || observationNow < 0) return { kind: 'hold', reason: 'invalid-clock' };
  if (scheduleNow >= sessionDeadline) return { kind: 'stop', reason: 'session-deadline' };
  if (mode === 'hold') return { kind: 'hold', reason: 'manual-hold' };

  const { ready, silenceReady, prepare } = nextSourceState(input);
  const preparation = prepare ? { prepare } : {};
  let reason = currentSourceReason(input);
  if (reason === 'silence') {
    if (silenceReady) return { kind: 'switch', slotKey: next.slotKey, reason };
    reason = undefined;
  }
  if (reason) return ready ? { kind: 'switch', slotKey: next.slotKey, reason } : { kind: 'hold', reason, ...preparation };
  if (!current) return ready ? { kind: 'switch', slotKey: next.slotKey, reason: 'source-unavailable' } : { kind: 'hold', reason: 'no-current-source', ...preparation };
  if (prepare) return { kind: 'prepare', slotKey: prepare.slotKey };
  return { kind: 'stay' };
}
