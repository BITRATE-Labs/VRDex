import { eventDateForInstant, eventLocalTimeLenient } from "../_eventSchedule";
import { occurrenceDates, occurrenceTimes } from "../_eventSeries.calendar";
import type { Doc } from "../_generated/dataModel";
import type { GoogleCalendarEvent, GoogleEventBody, GoogleEventDateTime } from "../_googleCalendar";
import { formatGoogleRecurrence } from "../_recurrenceRules";
import { EventIntakeLocalTimeSchema, type EventIntakeFields } from "../../packages/api-contracts/src/event-intake";

const DAY_MS = 86_400_000;

export const addDays = (date: string, days: number) =>
  new Date(Date.parse(date) + days * DAY_MS).toISOString().slice(0, 10);

export function googleBodyFromEvent(event: Doc<"events">, eventUrl: string): GoogleEventBody {
  let start: GoogleEventDateTime;
  let end: GoogleEventDateTime;
  if (event.scheduleKind === "date_only") {
    if (!event.eventDate) throw new Error("EVENT_SCHEDULE");
    start = { date: event.eventDate };
    end = { date: addDays(event.eventDate, 1) };
  } else {
    if (event.startAt === undefined) throw new Error("EVENT_SCHEDULE");
    const timeZone = event.timezone ?? "UTC";
    start = { dateTime: new Date(event.startAt).toISOString(), timeZone };
    end = { dateTime: new Date(event.endAt ?? event.startAt).toISOString(), timeZone };
  }
  return {
    summary: event.title,
    description: event.summary ? `${event.summary}\n\n${eventUrl}` : eventUrl,
    location: event.venueLabel ?? "",
    start,
    end,
    status: event.eventStatus === "cancelled" ? "cancelled" : "confirmed",
  };
}

/** A series as one recurring master: Google requires the zone on its start, and UNTIL is the series' last local minute. */
export function googleSeriesBody(
  series: Doc<"eventSeries">,
  seriesUrl: string,
): GoogleEventBody & { recurrence: string[] } {
  // Unbounded, so a series ended before its first night still has a start; a night lost to a DST gap gives way to the next.
  const first = occurrenceDates(
    { rule: series.rule, startsOn: series.startsOn },
    series.startsOn,
    addDays(series.startsOn, 62),
  )
    .map((date) => occurrenceTimes(series, date))
    .find((times) => times !== null);
  if (!first) throw new Error("EVENT_SCHEDULE");
  const timeZone = series.timezone;
  return {
    summary: series.title,
    description: series.summary ? `${series.summary}\n\n${seriesUrl}` : seriesUrl,
    location: series.venueLabel ?? "",
    start: { dateTime: new Date(first.startAt).toISOString(), timeZone },
    end: { dateTime: new Date(first.endAt ?? first.startAt).toISOString(), timeZone },
    status: "confirmed",
    recurrence: formatGoogleRecurrence(series.rule, series.endsOn, series.count, series.timezone),
  };
}

// Google PATCH merges nested objects, so switching timed and date-only must null the other member.
export const patchTime = (time: GoogleEventDateTime) =>
  time.date ? { ...time, dateTime: null, timeZone: null } : { ...time, date: null };

const ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&nbsp;": " ",
};

export const clip = (value: string | undefined, max: number) => value?.trim().slice(0, max).trim() || null;

const lastLine = (lines: string[]) => lines[lines.length - 1];

// One pass already reaches a fixed point with this regex; repeating states that guarantee for CodeQL's multi-character sanitization rule.
function stripTags(html: string): string {
  let text = html;
  let previous: string;
  do {
    previous = text;
    text = text.replace(/<[^>]*>/g, "");
  } while (text !== previous);
  return text;
}

// Google's UI saves descriptions as HTML; read them back as the plain text we export, split into lines with no trailing blanks.
function descriptionLines(description: string): string[] {
  // Only Google's editor writes HTML; a plain-text summary with < or &amp; must round-trip unchanged.
  const text = !/<br|<p|<\//i.test(description)
    ? description
    : stripTags(description.replace(/<br\s*\/?>|<\/p>/gi, "\n")).replace(
        /&(amp|lt|gt|quot|#39|nbsp);/g,
        (entity) => ENTITIES[entity]!,
      );
  const lines = text.split("\n");
  while (lastLine(lines)?.trim() === "") lines.pop();
  return lines;
}

const isEventUrlLine = (line: string | undefined, siteUrl: string) =>
  line?.trim().startsWith(siteUrl.replace(/\/$/, "") + "/") ?? false;

// The description as VRDex's summary, minus our URL line.
function plainDescription(description: string | undefined, siteUrl: string): string | null {
  if (!description) return null;
  const lines = descriptionLines(description);
  if (isEventUrlLine(lastLine(lines), siteUrl)) lines.pop();
  while (lastLine(lines)?.trim() === "") lines.pop();
  return clip(lines.join("\n"), 240);
}

// VRDex's field caps must not cost an organiser their entry: where the clipped read-back already equals VRDex's value, Google's richer one stays.
// Reads the item's title, description, location, and date directly, so a zone Google sent that Intl refuses cannot fail the export.
// A series master passes its series: no schedule kind, so its times always go.
type KeptFields = Pick<Doc<"events">, "title" | "summary" | "venueLabel"> &
  Partial<Pick<Doc<"events">, "scheduleKind" | "eventDate">>;

export function patchKeepingGoogle(
  full: Record<keyof GoogleEventBody, unknown>,
  item: GoogleCalendarEvent,
  event: KeptFields,
  eventUrl: string,
  siteUrl: string,
) {
  const patch: Partial<typeof full> = { ...full };
  if (clip(item.summary, 120) === clip(event.title, 120)) delete patch.summary;
  if (plainDescription(item.description, siteUrl) === clip(event.summary, 240)) {
    // ponytail: any trailing VRDex URL counts, so a renamed event keeps its old link line until its summary changes; rewriting HTML safely is the upgrade.
    const hasUrl = item.description && isEventUrlLine(lastLine(descriptionLines(item.description)), siteUrl);
    patch.description = hasUrl ? item.description : item.description ? `${item.description}\n\n${eventUrl}` : eventUrl;
  }
  if (clip(item.location, 120) === clip(event.venueLabel, 120)) delete patch.location;
  if (event.scheduleKind === "date_only" && item.start?.date === event.eventDate) {
    delete patch.start;
    delete patch.end;
  }
  return patch;
}

// The item's local date in the given zone; all-day items carry their own date.
export const itemDate = (item: GoogleCalendarEvent, timezone: string) =>
  item.start?.date ?? (item.start?.dateTime ? eventDateForInstant(Date.parse(item.start.dateTime), timezone) : null);

export function fieldsFromGoogleEvent(
  item: GoogleCalendarEvent,
  calendarTimeZone: string,
  siteUrl: string,
): EventIntakeFields {
  const fields: EventIntakeFields = {
    title: clip(item.summary, 120),
    eventDate: null,
    timeTba: null,
    timezone: null,
    start: null,
    end: null,
    venueLabel: clip(item.location, 120),
    summary: plainDescription(item.description, siteUrl),
  };
  if (item.start?.date) return { ...fields, eventDate: item.start.date, timeTba: true };
  const startAt = item.start?.dateTime ? Date.parse(item.start.dateTime) : NaN;
  if (Number.isNaN(startAt)) return fields;
  const timezone = item.start!.timeZone ?? calendarTimeZone;
  const eventDate = eventDateForInstant(startAt, timezone);
  const endAt = item.end?.dateTime ? Date.parse(item.end.dateTime) : NaN;
  const end = !Number.isNaN(endAt) && endAt !== startAt ? eventLocalTimeLenient(endAt, eventDate, timezone) : null;
  return {
    ...fields,
    eventDate,
    timeTba: false,
    timezone,
    start: eventLocalTimeLenient(startAt, eventDate, timezone),
    end,
  };
}

export const isPrivateItem = (item: GoogleCalendarEvent) =>
  item.visibility === "private" || item.visibility === "confidential";

// Private and confidential items, past items, recurring instances more than 60 days out, and spans past the intake's day range never import; "today" is in the item's zone.
// Callers handle a cancelled item first, so the flag on a linked copy still lands.
export function outsideImportWindow(
  item: GoogleCalendarEvent,
  fields: EventIntakeFields,
  calendarTimeZone: string,
): boolean {
  if (isPrivateItem(item)) return true;
  if (!fields.eventDate) return true;
  const today = eventDateForInstant(Date.now(), fields.timezone ?? calendarTimeZone);
  if (fields.eventDate < today || (item.recurringEventId && fields.eventDate > addDays(today, 60))) return true;
  return [fields.start, fields.end].some((time) => time && !EventIntakeLocalTimeSchema.safeParse(time).success);
}
