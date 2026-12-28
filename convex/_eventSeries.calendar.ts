import { resolveEventLocalTime } from "../packages/api-contracts/src/event-intake";
import { eventDateForInstant } from "./_eventSchedule";
import {
  SERIES_MAX_COUNT,
  monthlyOrdinalOf,
  requireRecurringEventsEnabled,
  type SeriesRepeat,
  type SeriesRule,
} from "./_eventSeriesModel";
import type { Doc } from "./_generated/dataModel";

export const DAY_MS = 86_400_000;

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

// Calendar dates as whole UTC days since the epoch; never a local Date.
export function toDay(date: string): number {
  const match = DATE_PATTERN.exec(date);
  if (!match) return Number.NaN;
  const ms = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return new Date(ms).toISOString().slice(0, 10) === date ? ms / DAY_MS : Number.NaN;
}

export function fromDay(day: number): string {
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

function weekdayOf(day: number): number {
  return new Date(day * DAY_MS).getUTCDay();
}

/** The nth (1..4) or last (-1) `weekday` of the month containing `year`/`month` (0-based). */
function monthlyWeekday(year: number, month: number, weekday: number, ordinal: number): number {
  if (ordinal === -1) {
    const last = Date.UTC(year, month + 1, 0) / DAY_MS;
    return last - ((weekdayOf(last) - weekday + 7) % 7);
  }
  const first = Date.UTC(year, month, 1) / DAY_MS;
  return first + ((weekday - weekdayOf(first) + 7) % 7) + (ordinal - 1) * 7;
}

function monthlyDates(rule: SeriesRule, start: number, stop: number, more: () => boolean, emit: (day: number) => void) {
  const anchor = new Date(start * DAY_MS);
  for (let year = anchor.getUTCFullYear(), month = anchor.getUTCMonth(); more(); month += 1) {
    const day = monthlyWeekday(year, month, rule.weekday, rule.ordinal ?? 1);
    if (day > stop) break;
    if (day >= start) emit(day);
  }
}

/**
 * Occurrence dates inside the inclusive window `from..to`. Generation runs from `startsOn`
 * so the biweekly anchor and `count` do not depend on the window; `endsOn` is inclusive.
 */
export function occurrenceDates(
  series: Pick<Doc<"eventSeries">, "rule" | "startsOn" | "endsOn" | "count">,
  from: string,
  to: string,
): string[] {
  const { rule, startsOn, endsOn, count } = series;
  const start = toDay(startsOn);
  const fromDayValue = toDay(from);
  const stop = Math.min(toDay(to), endsOn === undefined ? Infinity : toDay(endsOn));
  if (![start, fromDayValue, stop].every(Number.isFinite)) return [];

  const dates: string[] = [];
  let generated = 0;
  const emit = (day: number) => {
    generated += 1;
    if (day >= fromDayValue) dates.push(fromDay(day));
  };
  const more = () => count === undefined || generated < count;

  if (rule.frequency === "monthly_weekday") {
    monthlyDates(rule, start, stop, more, emit);
  } else {
    const step = rule.frequency === "biweekly" ? 14 : 7;
    for (let day = start + ((rule.weekday - weekdayOf(start) + 7) % 7); day <= stop && more(); day += step) {
      emit(day);
    }
  }
  return dates;
}

/**
 * Ended, past its end date, or with no rule date left on or after `today`: a connector has nothing ahead to carry.
 * endsOn is inclusive, so the final day keeps its night. Two months past the later of today and the start always holds a
 * rule date, monthly ones included, unless an end or count stops it.
 */
export function seriesEnded(
  series: Pick<Doc<"eventSeries">, "state" | "rule" | "startsOn" | "endsOn" | "count">,
  today: string,
): boolean {
  const from = today > series.startsOn ? today : series.startsOn;
  return (
    series.state !== "active" ||
    occurrenceDates(series, today, new Date(Date.parse(from) + 62 * DAY_MS).toISOString().slice(0, 10)).length === 0
  );
}

export type SeriesBounds = { startsOn: string; endsOn?: string; count?: number };

function validateBounds(bounds: SeriesBounds) {
  const start = toDay(bounds.startsOn);
  if (!Number.isFinite(start)) throw new Error("Series start date must be YYYY-MM-DD.");
  if (bounds.endsOn !== undefined && !(toDay(bounds.endsOn) >= start)) {
    throw new Error("Series end date must be a YYYY-MM-DD date on or after the start date.");
  }
  if (
    bounds.count !== undefined &&
    (!Number.isInteger(bounds.count) || bounds.count < 1 || bounds.count > SERIES_MAX_COUNT)
  ) {
    throw new Error(`Repeat count must be 1 to ${SERIES_MAX_COUNT}.`);
  }
}

/** Throws on a rule, or series bounds, outside the fixed recurrence set. */
export function validateSeriesRule(rule: SeriesRule, bounds?: SeriesBounds): void {
  if (!["weekly", "biweekly", "monthly_weekday"].includes(rule.frequency)) {
    throw new Error("Repeat frequency must be weekly, biweekly, or monthly_weekday.");
  }
  if (!Number.isInteger(rule.weekday) || rule.weekday < 0 || rule.weekday > 6) {
    throw new Error("Repeat weekday must be 0 to 6.");
  }
  if (rule.frequency === "monthly_weekday") {
    if (rule.ordinal === undefined || ![1, 2, 3, 4, -1].includes(rule.ordinal)) {
      throw new Error("Monthly repeat ordinal must be 1, 2, 3, 4, or -1.");
    }
  } else if (rule.ordinal !== undefined) {
    throw new Error("Repeat ordinal applies only to monthly repeats.");
  }
  for (const time of [rule.startTime, rule.endTime, rule.doorsTime]) {
    if (time !== undefined && !TIME_PATTERN.test(time)) throw new Error("Repeat times must be HH:MM.");
  }
  if (bounds) validateBounds(bounds);
}

/** Rule wall-clock times on `date` in the series timezone; null when the start does not exist that night. */
export function occurrenceTimes(
  series: Pick<Doc<"eventSeries">, "rule" | "timezone">,
  date: string,
): { startAt: number; doorsOpenAt?: number; endAt?: number } | null {
  const { rule, timezone } = series;
  // A repeated hour resolves to both instants ascending; index 0 is the earlier one.
  const at = (time: string, dayOffset: number) => resolveEventLocalTime(date, { time, dayOffset }, timezone)[0];
  const startAt = at(rule.startTime, 0);
  if (startAt === undefined) return null;
  const doorsOpenAt =
    rule.doorsTime === undefined ? undefined : at(rule.doorsTime, rule.doorsTime > rule.startTime ? -1 : 0);
  const endAt = rule.endTime === undefined ? undefined : at(rule.endTime, rule.endTime <= rule.startTime ? 1 : 0);
  return { startAt, doorsOpenAt, endAt };
}

function localTime(instant: number, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(
    instant,
  );
}

type RepeatSource = { startAt: number; endAt?: number; doorsOpenAt?: number; timezone: string; eventDate?: string };

/**
 * The rule and start date `repeat` gives an event. Throws on a bad rule, or on a supplied weekday or
 * ordinal that would not make the event itself the first occurrence. Pure, so create paths can run it
 * before the event exists.
 */
export function seriesRuleFor(source: RepeatSource, repeat: SeriesRepeat): { rule: SeriesRule; startsOn: string } {
  const { startAt, timezone } = source;
  const startsOn = source.eventDate ?? eventDateForInstant(startAt, timezone);
  const ordinal =
    repeat.frequency === "monthly_weekday" ? (repeat.ordinal ?? monthlyOrdinalOf(startsOn)) : repeat.ordinal;
  const rule: SeriesRule = {
    frequency: repeat.frequency,
    weekday: repeat.weekday ?? weekdayOf(toDay(startsOn)),
    ordinal,
    startTime: localTime(startAt, timezone),
    endTime: source.endAt === undefined ? undefined : localTime(source.endAt, timezone),
    doorsTime: source.doorsOpenAt === undefined ? undefined : localTime(source.doorsOpenAt, timezone),
  };
  const bounds = { startsOn, endsOn: repeat.endsOn, count: repeat.count };
  validateSeriesRule(rule, bounds);
  if (occurrenceDates({ rule, ...bounds }, startsOn, startsOn)[0] !== startsOn) {
    throw new Error("Repeat weekday must match the event's start day.");
  }
  return { rule, startsOn };
}

/** Checks a create-time `repeat` before the event is inserted, so callers see the real error. */
export function requireRepeatableDraft(
  draft: Omit<RepeatSource, "timezone" | "eventDate"> & { timezone?: string },
  repeat: SeriesRepeat,
): void {
  requireRecurringEventsEnabled();
  const timezone = draft.timezone?.trim();
  if (!timezone) throw new Error("Repeat requires a timezone.");
  seriesRuleFor({ ...draft, timezone }, repeat);
}
