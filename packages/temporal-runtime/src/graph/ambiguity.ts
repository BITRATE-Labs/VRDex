import type { TemporalToolImplementations } from '../tools';
import type { TemporalClarificationAlternative, TemporalParseRequest, TemporalFeatureFlags, TemporalParseResponse } from '../types';
import {
  parseExplicitDatedTimeRangeParts,
  MONTH_DATE_QUERY_PATTERN,
  explicitAmPmClockMentions,
  ambiguousBareClockMentions,
  trailingBareHour,
  type ExplicitClockMention,
  type AmbiguousBareClockMention,
} from './clock-mentions';
import { compactClarificationAlternative, enrichCandidate, alternativeFromEnrichedCandidate } from './response';

type AmbiguityPolicyResult = {
  name: string;
  question: string;
  alternatives: TemporalClarificationAlternative[];
};

export async function runAmbiguityPolicy(
  request: TemporalParseRequest,
  implementations: TemporalToolImplementations,
  features?: TemporalFeatureFlags,
): Promise<AmbiguityPolicyResult | null> {
  const bareClock = await bareMeridiemClockAmbiguityPolicy(request, implementations, features);
  if (bareClock !== null) {
    return bareClock;
  }

  const multiClock = await multiClockDateAmbiguityPolicy(request, implementations, features);
  if (multiClock !== null) {
    return multiClock;
  }
  return null;
}

export function responseFromAmbiguityPolicy(policy: AmbiguityPolicyResult, durationMs: number): TemporalParseResponse {
  return {
    status: 'needs_clarification',
    confidence: 0,
    method: 'fallback',
    assumptions: [],
    ambiguity: [policy.question],
    validation: { passed: false, warnings: [policy.question], checks: ['ambiguity_policy'] },
    clarificationQuestion: policy.question,
    clarificationAlternatives: policy.alternatives,
    debug: {
      candidateCount: policy.alternatives.length,
      ambiguityPolicyDurationMs: durationMs,
      trace: [{
        index: 1,
        type: 'router',
        name: 'ambiguity_policy',
        durationMs,
        output: {
          policy: policy.name,
          alternatives: policy.alternatives.map(compactClarificationAlternative),
        },
      }],
    },
  };
}

async function multiClockDateAmbiguityPolicy(
  request: TemporalParseRequest,
  implementations: TemporalToolImplementations,
  features?: TemporalFeatureFlags,
): Promise<AmbiguityPolicyResult | null> {
  if (parseExplicitDatedTimeRangeParts(request.text) !== null) {
    return null;
  }

  const dateText = MONTH_DATE_QUERY_PATTERN.exec(request.text)?.[0];
  if (dateText === undefined) {
    return null;
  }

  const clocks = explicitAmPmClockMentions(request.text);
  if (clocks.length < 2) {
    return null;
  }
  if (hasExplicitRangeConnectorBetweenClocks(request.text, clocks)) {
    return null;
  }

  const dateResolved = await implementations.resolveCalendarQuery({
    query: dateText,
    calendarContext: request.calendarContext,
    ...(features === undefined ? {} : { features }),
  });
  const dateCandidate = dateResolved.candidates[0];
  if (dateCandidate === undefined) {
    return null;
  }

  const alternatives = await Promise.all(clocks.map(async (clock) => {
    const candidate = await implementations.setClockTime({
      base: { zonedDateTime: dateCandidate.zonedDateTime },
      time: clock.time,
      calendarContext: request.calendarContext,
    });
    const enriched = await enrichCandidate(candidate, { ...request, text: `${dateText} at ${clock.text}` }, implementations);
    return alternativeFromEnrichedCandidate(clock.label, enriched, 'deterministic', 0.85, request.text);
  }));

  return {
    name: 'multi_clock_date',
    question: 'Which event time should the Discord timestamp use?',
    alternatives: alternatives.sort((a, b) => a.epoch - b.epoch),
  };
}

function hasExplicitRangeConnectorBetweenClocks(text: string, clocks: ExplicitClockMention[]): boolean {
  for (let index = 0; index < clocks.length - 1; index += 1) {
    const left = clocks[index]!;
    const right = clocks[index + 1]!;
    const connector = text.slice(left.index + left.text.length, right.index);
    if (/^\s*(?:[-\u2013\u2014]|to\b|through\b|thru\b|until\b|til\b|till\b)\s*$/i.test(connector)) {
      return true;
    }
  }
  return false;
}

async function bareMeridiemClockAmbiguityPolicy(
  request: TemporalParseRequest,
  implementations: TemporalToolImplementations,
  features?: TemporalFeatureFlags,
): Promise<AmbiguityPolicyResult | null> {
  const mentions = ambiguousBareClockMentions(request.text);
  if (mentions.length !== 1) {
    return null;
  }

  const mention = mentions[0]!;
  const alternatives = await Promise.all([
    meridiemClarificationAlternative(mention, 'am', request, implementations, features),
    meridiemClarificationAlternative(mention, 'pm', request, implementations, features),
  ]);
  const distinctAlternatives = distinctEpochAlternatives(
    alternatives.filter((alternative): alternative is TemporalClarificationAlternative => alternative !== null),
  );

  if (distinctAlternatives.length <= 1) {
    return null;
  }

  return {
    name: 'bare_meridiem_clock',
    question: 'Did you mean AM or PM?',
    alternatives: distinctAlternatives.sort((a, b) => a.epoch - b.epoch),
  };
}

async function meridiemClarificationAlternative(
  mention: AmbiguousBareClockMention,
  meridiem: 'am' | 'pm',
  request: TemporalParseRequest,
  implementations: TemporalToolImplementations,
  features?: TemporalFeatureFlags,
): Promise<TemporalClarificationAlternative | null> {
  const replacement = `${mention.replacementBase}${meridiem}`;
  const text = `${request.text.slice(0, mention.index)}${replacement}${request.text.slice(mention.index + mention.text.length)}`;
  return clarificationAlternative(text, formatBareMeridiemLabel(mention, meridiem), request, implementations, features);
}

function formatBareMeridiemLabel(mention: AmbiguousBareClockMention, meridiem: 'am' | 'pm'): string {
  const suffix = meridiem.toUpperCase();
  return mention.minute === 0
    ? `${mention.hour} ${suffix}`
    : `${mention.hour}:${String(mention.minute).padStart(2, '0')} ${suffix}`;
}

function distinctEpochAlternatives(alternatives: TemporalClarificationAlternative[]): TemporalClarificationAlternative[] {
  const seen = new Set<number>();
  const distinct: TemporalClarificationAlternative[] = [];
  for (const alternative of alternatives) {
    if (!seen.has(alternative.epoch)) {
      seen.add(alternative.epoch);
      distinct.push(alternative);
    }
  }
  return distinct;
}

export async function bareHourAlternatives(
  request: TemporalParseRequest,
  implementations: TemporalToolImplementations,
  features?: TemporalFeatureFlags,
): Promise<TemporalClarificationAlternative[]> {
  const trailingHour = trailingBareHour(request.text);
  if (trailingHour === null || trailingHour < 1 || trailingHour > 12) {
    return [];
  }

  const prefix = request.text.trim().replace(/\b\d{1,2}\s*$/, '').trimEnd();
  const alternatives = await Promise.all([
    clarificationAlternative(`${prefix} ${trailingHour}am`, `${trailingHour} AM`, request, implementations, features),
    clarificationAlternative(`${prefix} ${trailingHour}pm`, `${trailingHour} PM`, request, implementations, features),
  ]);
  return alternatives.filter((alternative): alternative is TemporalClarificationAlternative => alternative !== null);
}

async function clarificationAlternative(
  text: string,
  label: string,
  request: TemporalParseRequest,
  implementations: TemporalToolImplementations,
  features?: TemporalFeatureFlags,
): Promise<TemporalClarificationAlternative | null> {
  const parsed = await implementations.parseExpression({
    text,
    calendarContext: request.calendarContext,
    ...(features === undefined ? {} : { features }),
  });
  const candidate = parsed.candidates[0];
  if (!candidate) {
    return null;
  }

  const enriched = await enrichCandidate(candidate, { ...request, text }, implementations);
  if (!enriched.finalizable) {
    return null;
  }

  return alternativeFromEnrichedCandidate(label, enriched, 'deterministic', 0.85, text);
}
