import type { Candidate } from "../../temporal-runtime/src/types";
import type { EventIntakeCandidate, EventIntakeFields } from "../../api-contracts/src/event-intake";
import {
  discordTimestampFacts,
  hasAuthoredEventDate,
  projectInstant,
  relativeTimePhrase,
  replaceTimeEvidence,
  temporalFieldPath,
  timestampTransformPhrase,
} from "./discord-timestamps";
import { type IntakeTimeSource } from "./time-tools";
import { absoluteDateMarker, clockPhrases } from "./time-phrases";

export type TimeBinding = {
  value: Candidate;
  source: IntakeTimeSource;
  excerpt: string;
  calendarZoneKnown: boolean;
  performerLabel: string | null;
};
export type TimeBindings = {
  candidates: Map<string, TimeBinding>;
  bindings: Map<string, string>;
  failures: Map<string, string>;
  holds: Map<string, string>;
};
type Evidence = EventIntakeCandidate["evidence"][number];
type TimeRow = EventIntakeCandidate["event"] | EventIntakeCandidate["lineup"][number];
type ExistingTime = Pick<EventIntakeFields, "eventDate" | "timezone">;

function dateContext(candidate: EventIntakeCandidate, sourceText: string, existing: ExistingTime) {
  const authoredDate = hasAuthoredEventDate(candidate, sourceText) ? candidate.event.eventDate : null;
  const knownDate = authoredDate ?? existing.eventDate;
  const knownZone =
    existing.timezone ||
    candidate.evidence.some(
      (item) =>
        item.fieldPath === "event.timezone" &&
        item.assessment === "explicit" &&
        item.excerpt &&
        !/^<t:\d+(?::[tTdDfFR])?>$/.test(item.excerpt.trim()) &&
        (item.origin === "poster" || (item.origin === "text" && sourceText.includes(item.excerpt))),
    );
  const conflictingContext = candidate.evidence.some(
    (item) =>
      ["event.eventDate", "event.timezone"].includes(item.fieldPath) && item.assessment === "conflicting",
  );
  return {
    authoredDate,
    knownDate,
    knownZone,
    conflictingContext,
    establishedDate: false,
    establishedZone: false,
  };
}
type DateContext = ReturnType<typeof dateContext>;

function isExactInstant(
  path: string,
  field: "start" | "end",
  row: TimeRow,
  candidate: EventIntakeCandidate,
  facts: ReturnType<typeof discordTimestampFacts>,
  exactZone: string | undefined,
) {
  const evidence = candidate.evidence.filter((item) => temporalFieldPath(item.fieldPath) === path);
  const matches = facts.filter((fact) => evidence.some((item) => item.excerpt?.includes(fact.token)));
  let exact = false;
  if (
    new Set(matches.map((fact) => fact.epoch)).size === 1 &&
    exactZone &&
    (exactZone === "UTC" || exactZone.includes("/"))
  ) {
    try {
      const local = projectInstant(matches[0].utc, exactZone);
      exact = row[field] === local.time && row[`${field}Date`] === local.date;
    } catch {
      /* An invalid model zone cannot establish an unbound clock. */
    }
  }
  return exact;
}

function holdUnboundClocks(
  candidate: EventIntakeCandidate,
  sourceText: string,
  { bindings, candidates, holds }: TimeBindings,
) {
  let unbound = false;
  const facts = discordTimestampFacts(sourceText);
  const bindingZones = new Set([...bindings.values()].map((id) => candidates.get(id)!.value.timeZone));
  const exactZone = candidate.event.timezone ?? (bindingZones.size === 1 ? [...bindingZones][0] : undefined);
  for (const [prefix, row] of [
    ["event", candidate.event],
    ...candidate.lineup.map((row, index) => [`lineup.${index}`, row] as const),
  ] as const) {
    for (const field of ["start", "end"] as const) {
      const path = `${prefix}.${field}`;
      if (!row[field] || bindings.has(path)) continue;
      if (!isExactInstant(path, field, row, candidate, facts, exactZone)) {
        unbound = true;
        holds.set(path, "source_timezone_required");
      }
    }
  }
  if (unbound) candidate.event.timezone = null;
  return unbound;
}

function needsSourceReference(
  evidence: Evidence,
  absolutePart: boolean,
  sourceText: string,
  sources: IntakeTimeSource[],
) {
  return (
    absolutePart ||
    evidence.origin === "poster" ||
    (evidence.excerpt?.match(clockPhrases)?.length ?? 0) > 0 ||
    ![sourceText, ...sources.map((source) => source.text)].some(
      (text) => evidence.excerpt && text.includes(evidence.excerpt),
    )
  );
}

function checkTimeEvidence(
  evidence: Evidence,
  path: string,
  { holds, failures }: TimeBindings,
  sourceText: string,
  sources: IntakeTimeSource[],
) {
  const absolutePart = absoluteDateMarker.test(evidence.excerpt ?? "");
  const weekdayOnly =
    /\b(?:mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)\b|\bthis\s+(?:day|night|week|month|year)\b/i.test(
      evidence.excerpt ?? "",
    );
  const exactToken = discordTimestampFacts(evidence.excerpt ?? "").some((fact) =>
    sourceText.includes(fact.token),
  );
  if ((path === "event.eventDate" || path === "event.start") && weekdayOnly && !absolutePart && !exactToken)
    holds.set(path, "source_reference_time_required");
  if (relativeTimePhrase(evidence.excerpt ?? "")) {
    if (needsSourceReference(evidence, absolutePart, sourceText, sources))
      holds.set(path, "source_reference_time_required");
    else failures.set(path, "relative_time_tool_required");
  }
  if (
    discordTimestampFacts(sourceText).some(
      (fact) =>
        evidence.excerpt?.includes(fact.epoch) &&
        sourceText.split("\n").some((line) => line.includes(fact.token) && timestampTransformPhrase(line)),
    )
  )
    failures.set(path, "relative_time_tool_required");
}

function timeField(candidate: EventIntakeCandidate, fieldPath: string) {
  const [, index, lineupField] = /^lineup\.(\d+)\.(start|end)$/.exec(fieldPath) ?? [];
  const row = index === undefined ? candidate.event : candidate.lineup[Number(index)];
  const field = index === undefined ? fieldPath.slice(6) : lineupField;
  return { index, row, field };
}

function bindingTarget(
  candidate: EventIntakeCandidate,
  fieldPath: string,
  binding: TimeBinding,
  conflictingContext: boolean,
  failures: TimeBindings["failures"],
) {
  const { index, row, field } = timeField(candidate, fieldPath);
  if (!row) return;
  if (
    index !== undefined &&
    (!binding.performerLabel ||
      candidate.lineup[Number(index)].performerLabel?.toLowerCase() !== binding.performerLabel.toLowerCase())
  ) {
    failures.set(fieldPath, "time_performer_changed");
    return;
  }
  if (conflictingContext) {
    failures.set(fieldPath, "event_time_context_conflict");
    return;
  }
  if (
    candidate.evidence.some(
      (item) => temporalFieldPath(item.fieldPath) === fieldPath && item.assessment === "conflicting",
    )
  )
    return;
  const value = binding.value;
  if (value.precision === "date" && field !== "eventDate") {
    failures.set(fieldPath, "clock_time_required");
    return;
  }
  return { row, field };
}

function projectBinding(
  candidate: EventIntakeCandidate,
  fieldPath: string,
  value: Candidate,
  authoredDate: DateContext["authoredDate"],
  failures: TimeBindings["failures"],
) {
  let zone = candidate.event.timezone ?? value.timeZone;
  if (zone !== "UTC" && !zone.includes("/")) zone = value.timeZone;
  let local;
  try {
    local = projectInstant(value.isoInstant, zone);
  } catch {
    zone = value.timeZone;
    local = projectInstant(value.isoInstant, zone);
  }
  // Date-only noon is a parser placeholder, not an instant that can change the authored day.
  if (value.precision === "date" && local.date !== projectInstant(value.isoInstant, value.timeZone).date) {
    failures.set(fieldPath, "time_date_zone_conflict");
    return;
  }
  if (
    (fieldPath === "event.start" || fieldPath === "event.eventDate") &&
    authoredDate &&
    authoredDate !== local.date
  ) {
    failures.set(fieldPath, "authored_date_conflict");
    return;
  }
  return { zone, local };
}

function applyBinding(
  candidate: EventIntakeCandidate,
  fieldPath: string,
  binding: TimeBinding,
  context: DateContext,
  unbound: boolean,
  { failures, holds }: TimeBindings,
) {
  const target = bindingTarget(candidate, fieldPath, binding, context.conflictingContext, failures);
  if (!target) return;
  const projection = projectBinding(candidate, fieldPath, binding.value, context.authoredDate, failures);
  if (!projection) return;
  const { row, field } = target;
  const { zone, local } = projection;
  const establishesDate =
    field === "eventDate" || fieldPath === "event.start" || (!candidate.event.eventDate && field === "start");
  const paths = new Set([
    fieldPath,
    ...(!unbound ? ["event.timezone"] : []),
    ...(establishesDate ? ["event.eventDate"] : []),
  ]);
  if (
    !replaceTimeEvidence(
      candidate,
      paths,
      [...paths].map((fieldPath) => ({
        fieldPath,
        origin: "text" as const,
        excerpt: binding.excerpt,
        assessment: "explicit" as const,
      })),
    )
  ) {
    failures.set(fieldPath, "time_evidence_limit");
    return;
  }
  if (!unbound) {
    candidate.event.timezone = zone;
    context.establishedZone = true;
  }
  if (field === "eventDate") candidate.event.eventDate = local.date;
  else {
    const key = field as "start" | "end";
    row[key] = local.time;
    row[`${key}Date`] = local.date;
    if (establishesDate) candidate.event.eventDate = local.date;
  }
  if (establishesDate) {
    failures.delete("event.eventDate");
    holds.delete("event.eventDate");
  }
  context.establishedDate ||= establishesDate;
  candidate.questions = candidate.questions.filter((item) => !paths.has(temporalFieldPath(item.fieldPath)));
}

function addTimeQuestion(candidate: EventIntakeCandidate, fieldPath: string, reason: string) {
  if (candidate.questions.length === 100) candidate.questions.pop();
  candidate.questions.push({ fieldPath, reason, alternatives: [] });
}

function rejectClock(candidate: EventIntakeCandidate, fieldPath: string, reason: string) {
  const { row, field } = timeField(candidate, fieldPath);
  if (field === "eventDate") candidate.event.eventDate = null;
  else if (row) row[field as "start" | "end"] = null;
  addTimeQuestion(candidate, fieldPath, reason);
}

function holdClock(
  candidate: EventIntakeCandidate,
  fieldPath: string,
  reason: string,
  { knownDate, establishedDate, knownZone, establishedZone, authoredDate }: DateContext,
) {
  const { row, field } = timeField(candidate, fieldPath);
  if (
    !knownDate &&
    !establishedDate &&
    (fieldPath === "event.eventDate" ||
      (fieldPath === "event.start" && reason === "source_reference_time_required"))
  )
    candidate.event.eventDate = null;
  if (!knownZone && !establishedZone && fieldPath === "event.start" && reason === "source_timezone_required")
    candidate.event.timezone = null;
  if (row && field !== "eventDate" && (reason === "source_reference_time_required" || !authoredDate))
    row[`${field as "start" | "end"}Date`] = null;
  addTimeQuestion(candidate, fieldPath, reason);
}

export function applyTimeBindings(
  candidate: EventIntakeCandidate,
  existing: ExistingTime,
  state: TimeBindings,
  sourceText: string,
  sources: IntakeTimeSource[],
) {
  const context = dateContext(candidate, sourceText, existing);
  const { bindings, candidates, holds, failures } = state;
  const unbound = !context.knownZone && bindings.size > 0 && holdUnboundClocks(candidate, sourceText, state);
  // A model that skips the shift tool must not publish the bare timestamp or its own arithmetic.
  for (const evidence of candidate.evidence) {
    const path = temporalFieldPath(evidence.fieldPath);
    if (!/^(event\.(?:eventDate|start|end)|lineup\.\d+\.(?:start|end))$/.test(path) || bindings.has(path))
      continue;
    checkTimeEvidence(evidence, path, state, sourceText, sources);
  }
  const bindingOrder = (path: string) =>
    path === "event.eventDate" ? 0 : path === "event.start" ? 1 : path.endsWith(".start") ? 2 : 3;
  const orderedBindings = [...bindings].sort(
    ([left, leftId], [right, rightId]) =>
      bindingOrder(left) - bindingOrder(right) ||
      candidates.get(leftId)!.value.isoInstant.localeCompare(candidates.get(rightId)!.value.isoInstant),
  );
  for (const [fieldPath, id] of orderedBindings) {
    const binding = candidates.get(id)!;
    applyBinding(candidate, fieldPath, binding, context, unbound, state);
  }
  for (const [fieldPath, reason] of failures) rejectClock(candidate, fieldPath, reason);
  for (const [fieldPath, reason] of holds) holdClock(candidate, fieldPath, reason, context);
  return candidate;
}
