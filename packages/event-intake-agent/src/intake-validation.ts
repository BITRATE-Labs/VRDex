import { hasAuthoredEventDate, normalizeDiscordTimestampTimes } from "./discord-timestamps";
import {
  resolveEventLocalTime,
  type EventIntakeCandidate,
  type EventIntakeFields,
} from "../../api-contracts/src/event-intake";
import { type EventIntakeAgentInput } from "./index";
import { type ToolContext } from "./intake-tools";

export function resolveIntakeLocalTime(date: string, time: string, zone: string) {
  if (zone !== "UTC" && !zone.includes("/")) throw new Error("timezone_choice_required");
  return resolveEventLocalTime(date, { time }, zone).map((value) => new Date(value).toISOString());
}

type Ask = (fieldPath: string, reason: string, alternatives?: string[]) => void;

function cleanFields(candidate: EventIntakeCandidate) {
  for (const row of [candidate.event, ...candidate.lineup]) {
    for (const key of Object.keys(row) as Array<keyof typeof row>) if (row[key] === "") row[key] = null;
  }
}

function verifyIdentities(
  candidate: EventIntakeCandidate,
  { people, communities, events }: ToolContext,
  ask: Ask,
) {
  if (candidate.decision.kind === "update" && !events.has(candidate.decision.slug)) {
    const { slug } = candidate.decision;
    candidate.decision = { kind: "new" };
    ask("decision.slug", "unresolved_event", [slug]);
  }
  if (candidate.event.communitySlug && !communities.has(candidate.event.communitySlug)) {
    candidate.event.communitySlug = null;
    ask("event.communitySlug", "unresolved_identity");
  }
  for (const [index, row] of candidate.lineup.entries()) {
    if (row.personSlug && !people.has(row.personSlug)) {
      row.personSlug = null;
      ask(`lineup.${index}.personSlug`, "unresolved_identity");
    }
  }
}

function verifySource(candidate: EventIntakeCandidate, ask: Ask) {
  if (candidate.event.sourceUrl) {
    try {
      const url = new URL(candidate.event.sourceUrl);
      if (url.protocol !== "https:" || url.username || url.password || url.port) throw new Error();
    } catch {
      candidate.event.sourceUrl = null;
      ask("event.sourceUrl", "invalid_source_url");
    }
  }
}

function verifyCalendar(candidate: EventIntakeCandidate, ask: Ask) {
  const date = candidate.event.eventDate;
  if (
    date &&
    (!/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      !Number.isFinite(Date.parse(`${date}T00:00:00Z`)) ||
      new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date)
  ) {
    candidate.event.eventDate = null;
    ask("event.eventDate", "invalid_date");
  }
  const { timezone } = candidate.event;
  if (timezone && timezone !== "UTC" && !timezone.includes("/")) {
    candidate.event.timezone = null;
    ask("event.timezone", "timezone_choice_required", [timezone]);
  }
}

function verifyClock(
  event: EventIntakeCandidate["event"],
  row: EventIntakeCandidate["lineup"][number] | EventIntakeCandidate["event"],
  prefix: string,
  field: "start" | "end",
  ask: Ask,
) {
  if (!row[field]) return;
  const localDate = row[`${field}Date`] ?? event.eventDate;
  if (!localDate || !event.timezone) {
    ask(`${prefix}.${field}`, "date_timezone_required");
    return;
  }
  try {
    const choices = resolveIntakeLocalTime(localDate, row[field], event.timezone);
    if (choices.length !== 1)
      ask(`${prefix}.${field}`, choices.length ? "ambiguous_local_time" : "nonexistent_local_time", choices);
  } catch {
    row[field] = null;
    ask(`${prefix}.${field}`, "invalid_local_time");
  }
}

function verifyTimes(candidate: EventIntakeCandidate, ask: Ask) {
  for (const [prefix, row] of [
    ["event", candidate.event],
    ...candidate.lineup.map((row, index) => [`lineup.${index}`, row] as const),
  ] as const) {
    for (const field of ["start", "end"] as const) {
      verifyClock(candidate.event, row, prefix, field, ask);
    }
    if (row.start && row.end && row.end < row.start && !row.endDate) ask(`${prefix}.end`, "end_date_required");
  }
}

function holdUnresolvedEvidence(candidate: EventIntakeCandidate) {
  // Lineup updates replace the whole array, so an unresolved clock must hold every update key for it.
  const unresolvedTiming = new Set(
    candidate.questions
      .filter((item) =>
        /^(event\.(start|end|eventDate|timezone)|lineup(?:\[\d+\]|\.\d+)\.(start|end))$/.test(item.fieldPath),
      )
      .map((item) => item.fieldPath.replace(/\[(\d+)\]/g, ".$1")),
  );
  const holdLineup = [...unresolvedTiming].some((path) => path.startsWith("lineup."));
  candidate.evidence = candidate.evidence.map((item) =>
    (unresolvedTiming.has(item.fieldPath.replace(/\[(\d+)\]/g, ".$1")) ||
      (holdLineup && /^lineup(?:\.|\[|$)/.test(item.fieldPath))) &&
    item.assessment === "explicit"
      ? { ...item, assessment: "inferred" as const }
      : item,
  );
}

function revalidate(candidate: EventIntakeCandidate, context: ToolContext, hasContext: boolean) {
  if (!hasContext) candidate.decision = { kind: "new" };
  cleanFields(candidate);
  const ask = (fieldPath: string, reason: string, alternatives: string[] = []) => {
    if (candidate.questions.length < 100) candidate.questions.push({ fieldPath, reason, alternatives });
  };
  verifyIdentities(candidate, context, ask);
  verifySource(candidate, ask);
  verifyCalendar(candidate, ask);
  verifyTimes(candidate, ask);
  for (const [index, row] of candidate.lineup.entries())
    if (row.start && !row.startDate && candidate.event.start && row.start < candidate.event.start)
      ask(`lineup.${index}.start`, "start_date_required");
  holdUnresolvedEvidence(candidate);
  return candidate;
}

function hasAuthoredZone(candidate: EventIntakeCandidate) {
  return candidate.evidence.some(
    (item) =>
      item.fieldPath === "event.timezone" &&
      item.assessment === "explicit" &&
      (item.origin === "poster" ||
        (item.origin === "text" && item.excerpt && !/^<t:\d+(?::[tTdDfFR])?>$/.test(item.excerpt))),
  );
}

function retainExistingTime(
  candidate: EventIntakeCandidate,
  existing: EventIntakeFields | undefined,
  input: EventIntakeAgentInput,
) {
  const authoredZone = hasAuthoredZone(candidate);
  if (existing?.timezone && !authoredZone) candidate.event.timezone = existing.timezone;
  const changesStart = candidate.evidence.some(
    (item) => item.fieldPath === "event.start" && item.assessment === "explicit",
  );
  if (existing?.eventDate && !changesStart && !hasAuthoredEventDate(candidate, input.sourceText ?? "")) {
    const announcedDateChange =
      candidate.event.eventDate !== existing.eventDate &&
      candidate.evidence.some((item) => item.fieldPath === "event.eventDate" && item.assessment === "explicit");
    candidate.event.eventDate = existing.eventDate;
    if (announcedDateChange) {
      if (candidate.questions.length === 100) candidate.questions.pop();
      candidate.questions.push({
        fieldPath: "event.eventDate",
        reason: "authored_date_conflict",
        alternatives: [],
      });
    }
  }
}

export function validateIntake(
  candidate: EventIntakeCandidate,
  input: EventIntakeAgentInput,
  context: ToolContext,
) {
  const { eventTimeContexts, timeTools, timeSources, events } = context;
  const existingTimeContext =
    candidate.decision.kind === "update" ? eventTimeContexts.get(candidate.decision.slug) : undefined;
  if (candidate.decision.kind === "update") retainExistingTime(candidate, existingTimeContext, input);
  const timed = timeTools.apply(
    normalizeDiscordTimestampTimes(
      candidate,
      timeSources.length ? timeSources.map((source) => source.text).join("\n") : (input.sourceText ?? ""),
    ),
    existingTimeContext,
  );
  const changesTiming = timed.evidence.some(
    (item) =>
      item.assessment === "explicit" &&
      /^(event\.(start|end|eventDate|timezone)|lineup(?:\.\d+|\[\d+\])\.(start|end))$/.test(item.fieldPath),
  );
  if (
    input.context &&
    timed.decision.kind === "update" &&
    events.has(timed.decision.slug) &&
    !existingTimeContext &&
    changesTiming
  ) {
    if (timed.questions.length === 100) timed.questions.pop();
    timed.questions.push({ fieldPath: "event.timezone", reason: "time_context_required", alternatives: [] });
  }
  return revalidate(timed, context, Boolean(input.context));
}
