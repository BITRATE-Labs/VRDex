import { PLAN_WEEKDAYS } from '../plan-ir';

export const WEEKDAY_TEXT_PATTERN = /\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i;
export const TOP_LEVEL_NEXT_WEEKDAY_PATTERN = new RegExp(`^\\s*next\\s+(?:${PLAN_WEEKDAYS.join('|')})(?:\\b[\\s\\S]*)?$`, 'i');
export const MONTH_DATE_QUERY_PATTERN = /\b(?:(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)\s+)?(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|sept|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+\d{1,2}(?:,?\s+\d{4})?\b/i;
const AM_PM_CLOCK_MENTION_PATTERN = /\b(0?[1-9]|1[0-2])(?::([0-5]\d))?\s*(am|pm)\b/gi;
const AMBIGUOUS_BARE_COLON_CLOCK_PATTERN = /(?<![\d.])\b(0?[1-9]|1[0-2])[:.]([0-5]\d)\b(?!\s*(?:[ap](?:\.?m)?\b|:))/gi;
const AMBIGUOUS_BARE_COMPACT_CLOCK_PATTERN = /\b(0?[1-9]|1[0-2])([0-5]\d)\b(?!\s*(?:[ap](?:\.?m)?|minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?)\b)/gi;
const EXPLICIT_RANGE_CLOCK_PATTERN = String.raw`(?:(?:[01]?\d|2[0-3]):[0-5]\d|(?:0?[1-9]|1[0-2])(?::[0-5]\d)?\s*(?:a\.?m\.?|p\.?m\.?|am|pm|a|p))`;
const EXPLICIT_DATED_TIME_RANGE_PATTERN = new RegExp(String.raw`^\s*(?<dateText>.+?)\s+(?<startText>${EXPLICIT_RANGE_CLOCK_PATTERN})\s*(?:-|–|—|\bto\b|\buntil\b)\s*(?<endText>${EXPLICIT_RANGE_CLOCK_PATTERN})(?<suffixText>.*)$`, 'i');
const EXPLICIT_BARE_TIME_RANGE_PATTERN = new RegExp(String.raw`^\s*(?<startText>${EXPLICIT_RANGE_CLOCK_PATTERN})\s*(?:-|–|—|\bto\b|\buntil\b)\s*(?<endText>${EXPLICIT_RANGE_CLOCK_PATTERN})(?<suffixText>.*)$`, 'i');
const EXPLICIT_RANGE_DATE_SIGNAL_PATTERN = new RegExp(String.raw`\b(?:${MONTH_DATE_QUERY_PATTERN.source}|\d{4}-\d{2}-\d{2}|today|tomorrow|tonight|(?:${PLAN_WEEKDAYS.join('|')}))\b`, 'i');
export type AmbiguousBareClockMention = {
  text: string;
  index: number;
  hour: number;
  minute: number;
  replacementBase: string;
};
export type ExplicitClockMention = { text: string; index: number; label: string; time: { hour: number; minute: number } };
export type ExplicitDatedTimeRangeParts = {
  dateText: string;
  startText: string;
  endText: string;
  suffixText: string;
};
export type ExplicitBareTimeRangeParts = Omit<ExplicitDatedTimeRangeParts, 'dateText'>;

export function parseExplicitDatedTimeRangeParts(text: string): ExplicitDatedTimeRangeParts | null {
  const match = EXPLICIT_DATED_TIME_RANGE_PATTERN.exec(text);
  const groups = match?.groups as Partial<ExplicitDatedTimeRangeParts> | undefined;
  if (groups?.dateText === undefined || groups.startText === undefined || groups.endText === undefined) {
    return null;
  }
  const dateText = groups.dateText.trim();
  if (!EXPLICIT_RANGE_DATE_SIGNAL_PATTERN.test(dateText)) {
    return null;
  }
  return {
    dateText,
    startText: groups.startText.trim(),
    endText: groups.endText.trim(),
    suffixText: groups.suffixText?.trim() ?? '',
  };
}

export function parseExplicitBareTimeRangeParts(text: string): ExplicitBareTimeRangeParts | null {
  const match = EXPLICIT_BARE_TIME_RANGE_PATTERN.exec(text);
  const groups = match?.groups as Partial<ExplicitBareTimeRangeParts> | undefined;
  if (groups?.startText === undefined || groups.endText === undefined) {
    return null;
  }
  return {
    startText: groups.startText.trim(),
    endText: groups.endText.trim(),
    suffixText: groups.suffixText?.trim() ?? '',
  };
}

export function ambiguousBareClockMentions(text: string): AmbiguousBareClockMention[] {
  const mentions: AmbiguousBareClockMention[] = [];
  for (const match of text.matchAll(AMBIGUOUS_BARE_COLON_CLOCK_PATTERN)) {
    const hour = Number(match[1]);
    const minute = Number(match[2]);
    if (match.index !== undefined) {
      mentions.push({ text: match[0], index: match.index, hour, minute, replacementBase: `${hour}:${String(minute).padStart(2, '0')}` });
    }
  }

  for (const match of text.matchAll(AMBIGUOUS_BARE_COMPACT_CLOCK_PATTERN)) {
    const hour = Number(match[1]);
    const minute = Number(match[2]);
    if (match.index !== undefined && !mentions.some((mention) => rangesOverlap(mention.index, mention.text.length, match.index!, match[0].length))) {
      mentions.push({ text: match[0], index: match.index, hour, minute, replacementBase: `${hour}:${String(minute).padStart(2, '0')}` });
    }
  }

  const trailingHour = trailingBareHourMention(text);
  if (trailingHour !== null && !mentions.some((mention) => rangesOverlap(mention.index, mention.text.length, trailingHour.index, trailingHour.text.length))) {
    mentions.push(trailingHour);
  }

  return mentions.sort((a, b) => a.index - b.index);
}

function rangesOverlap(leftIndex: number, leftLength: number, rightIndex: number, rightLength: number): boolean {
  return leftIndex < rightIndex + rightLength && rightIndex < leftIndex + leftLength;
}

function trailingBareHourMention(text: string): AmbiguousBareClockMention | null {
  const match = /\b(\d{1,2})\s*$/.exec(text.trimEnd());
  if (!match?.[1] || match.index === undefined) {
    return null;
  }

  const hour = Number(match[1]);
  if (hour < 1 || hour > 12) {
    return null;
  }
  return { text: match[1], index: match.index, hour, minute: 0, replacementBase: String(hour) };
}

export function explicitAmPmClockMentions(text: string): ExplicitClockMention[] {
  return [...text.matchAll(AM_PM_CLOCK_MENTION_PATTERN)].map((match) => {
    const hourText = match[1]!;
    const suffix = match[3]!.toLowerCase();
    let hour = Number(hourText) % 12;
    if (suffix === 'pm') {
      hour += 12;
    }
    const minute = Number(match[2] ?? 0);
    return {
      text: match[0],
      index: match.index ?? 0,
      label: formatClockMentionLabel(hour, minute),
      time: { hour, minute },
    };
  });
}

function formatClockMentionLabel(hour: number, minute: number): string {
  const hour12 = hour % 12 || 12;
  const suffix = hour < 12 ? 'AM' : 'PM';
  return minute === 0 ? `${hour12} ${suffix}` : `${hour12}:${String(minute).padStart(2, '0')} ${suffix}`;
}

export function trailingBareHour(text: string): number | null {
  const match = /\b(\d{1,2})\s*$/.exec(text.trim());
  if (!match?.[1]) {
    return null;
  }
  return Number(match[1]);
}
