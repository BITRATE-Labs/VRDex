import { Temporal } from '@js-temporal/polyfill';
import * as chrono from 'chrono-node';
import type { CalendarContext, Candidate, TemporalAgentContext, TemporalChronoCandidateContext } from '../types';
import { referenceZdt, createCandidate, zonedDateTimeFromPlain } from './candidates';
import { extractTimeOfDay, AMBIGUOUS_BARE_COLON_CLOCK_PATTERN, AMBIGUOUS_BARE_COMPACT_CLOCK_PATTERN } from './clocks';

const TEMPORAL_SIGNAL_PATTERN = /\b(?:today|tomorrow|yesterday|tonight|noon|midnight|morning|afternoon|evening|day|days|week|weeks|month|months|year|years|hour|hours|minute|minutes|after|before|from|next|last|this|coming|upcoming|at|around|about|by|time|clock)\b|\b\d{1,2}\s*(?:am|pm)\b|\b\d{1,2}:\d{2}\b/i;
const MONTH_DAY_AT_END_PATTERN = /\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|sept|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+\d{1,2}\s*$/i;
const DATE_SIGNAL_PATTERN = /\b(?:today|tomorrow|yesterday|tonight|monday|tuesday|wednesday|thursday|friday|saturday|sunday|next|last|this|coming|upcoming)\b/i;

export function parseWithChrono(text: string, calendarContext: CalendarContext): Candidate | null {
  const reference = referenceZdt(calendarContext);
  const referenceDate = chronoReferenceDate(reference);
  const results = chrono.parse(text, referenceDate, { forwardDate: true });
  const first = results[0];
  if (!first) {
    return null;
  }

  const start = first.start;
  if (isPartialChronoParse(text, first.text, start)) {
    return null;
  }

  const resolved = resolveChronoDateTime(start, text, calendarContext);
  if (resolved === null) return null;
  const { zonedDateTime, time } = resolved;
  const assumptions = ['Parsed with chrono-node using user calendar context.'];
  if (!time.hasTime) {
    assumptions.push('Defaulted date-only expression to 12:00 PM local time.');
  }

  return createCandidate(zonedDateTime, time.hasTime ? 'datetime' : 'date', assumptions, 'chrono');
}

export function chronoContextFromText(text: string, calendarContext: CalendarContext): TemporalAgentContext['chrono'] {
  const reference = referenceZdt(calendarContext);
  const first = chrono.parse(text, chronoReferenceDate(reference), { forwardDate: true })[0];
  if (!first) {
    return { status: 'no_match' };
  }

  const context: TemporalAgentContext['chrono'] = {
    status: 'matched',
    matchedText: first.text,
    index: first.index,
    coverage: {
      matchedChars: first.text.length,
      inputChars: text.trim().length,
    },
  };
  const unparsedText = removeParsedText(text, first.text).replace(/\s+/g, ' ').trim();
  if (unparsedText.length > 0) {
    context.unparsedText = unparsedText;
  }
  const candidate = chronoCandidateContext(first.start, text, calendarContext);
  if (candidate) {
    context.candidate = candidate;
  }

  return context;
}

function resolveChronoDateTime(start: chrono.ParsedComponents, originalText: string, calendarContext: CalendarContext) {
  const year = start.get('year');
  const month = start.get('month');
  const day = start.get('day');
  if (!year || !month || !day) {
    return null;
  }

  const time = chronoTimeFields(start, originalText);
  const zonedDateTime = zonedDateTimeFromPlain(
    Temporal.PlainDate.from({ year, month, day }),
    calendarContext.timeZone,
    Temporal.PlainTime.from({ hour: time.hour, minute: time.minute, second: time.second, millisecond: time.millisecond }),
  );
  if (zonedDateTime === null) {
    return null;
  }
  return { zonedDateTime, time };
}

function chronoCandidateContext(
  start: chrono.ParsedComponents,
  originalText: string,
  calendarContext: CalendarContext,
): TemporalChronoCandidateContext | null {
  const resolved = resolveChronoDateTime(start, originalText, calendarContext);
  if (resolved === null) return null;
  const { zonedDateTime, time } = resolved;
  return {
    isoInstant: zonedDateTime.toInstant().toString(),
    zonedDateTime: zonedDateTime.toString(),
    timeZone: zonedDateTime.timeZoneId,
    precision: time.hasTime ? 'datetime' : 'date',
  };
}

function chronoTimeFields(start: chrono.ParsedComponents, originalText: string): {
  hasTime: boolean;
  hour: number;
  minute: number;
  second: number;
  millisecond: number;
} {
  const requestedTime = extractTimeOfDay(originalText);
  const hasTime = start.isCertain('hour') || requestedTime.explicit;
  if (!hasTime) {
    return { hasTime, hour: 12, minute: 0, second: 0, millisecond: 0 };
  }

  return {
    hasTime,
    hour: start.isCertain('hour') ? start.get('hour') ?? requestedTime.hour : requestedTime.hour,
    minute: start.isCertain('minute') ? start.get('minute') ?? 0 : requestedTime.minute,
    second: start.isCertain('second') ? start.get('second') ?? 0 : 0,
    millisecond: start.isCertain('millisecond') ? start.get('millisecond') ?? 0 : 0,
  };
}

function chronoReferenceDate(reference: Temporal.ZonedDateTime): Date {
  return new Date(
    reference.year,
    reference.month - 1,
    reference.day,
    reference.hour,
    reference.minute,
    reference.second,
    reference.millisecond,
  );
}

function isPartialChronoParse(text: string, parsedText: string, start: chrono.ParsedComponents): boolean {
  if (isOnlyTimeWithExtraWords(text, parsedText, start)) {
    return true;
  }

  if (hasTrailingBareNumericTimeSignal(text)) {
    return true;
  }

  const remainder = removeParsedText(text, parsedText)
    .replace(/\b(?:please|pls|for|me|us|remind|reminder|meeting|event|schedule|set)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return TEMPORAL_SIGNAL_PATTERN.test(remainder);
}

export function hasTrailingBareNumericTimeSignal(text: string): boolean {
  const trimmed = text.trim();
  if (/\b(?:UTC|GMT)\s*[+-]\s*\d{1,2}(?::?[0-5]\d)?\s*$/i.test(trimmed) || /(?:^|\s)[+-]\d{2}(?::?[0-5]\d)\s*$/i.test(trimmed)) {
    return false;
  }
  if (/\b(?:[01]?\d|2[0-3]):[0-5]\d\s*$/.test(trimmed)) {
    return false;
  }
  if (!/\b\d{1,2}\s*$/.test(trimmed)) {
    return false;
  }
  if (MONTH_DAY_AT_END_PATTERN.test(trimmed) || /\b\d{1,2}\/\d{1,2}\s*$/.test(trimmed)) {
    return false;
  }
  return DATE_SIGNAL_PATTERN.test(trimmed);
}

export function hasAmbiguousBareMeridiemTimeSignal(text: string): boolean {
  return AMBIGUOUS_BARE_COLON_CLOCK_PATTERN.test(text)
    || AMBIGUOUS_BARE_COMPACT_CLOCK_PATTERN.test(text)
    || hasTrailingBareNumericTimeSignal(text);
}

export function parseBareTwentyFourHour(text: string, calendarContext: CalendarContext): Candidate | null {
  const trimmed = text.trim();
  if (!/^\d{1,2}$/.test(trimmed)) {
    return null;
  }

  const hour = Number(trimmed);
  if (hour < 13 || hour > 23) {
    return null;
  }

  return parseWithChrono(`${String(hour).padStart(2, '0')}:00`, calendarContext);
}

function isOnlyTimeWithExtraWords(text: string, parsedText: string, start: chrono.ParsedComponents): boolean {
  const hasDateComponent = start.isCertain('day') || start.isCertain('weekday') || start.isCertain('month') || start.isCertain('year');
  if (hasDateComponent) {
    return false;
  }

  const remainder = removeParsedText(text, parsedText).replace(/\b(?:at|on|the|a|an)\b/gi, ' ').trim();
  return /[a-z]/i.test(remainder);
}

function removeParsedText(text: string, parsedText: string): string {
  const index = text.toLowerCase().indexOf(parsedText.toLowerCase());
  if (index < 0) {
    return text;
  }
  return `${text.slice(0, index)} ${text.slice(index + parsedText.length)}`;
}
