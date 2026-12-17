import { z } from "zod";
import type { Candidate } from "../../temporal-runtime/src/types";
import type { EventIntakeCandidate, EventIntakeFields } from "../../api-contracts/src/event-intake";
import { projectInstant, temporalFieldPath, timestampTransformPhrase } from "./discord-timestamps";
import { absoluteDateMarker, clockPhrases } from "./time-phrases";
import { type TimeBinding, type TimeBindings, applyTimeBindings } from "./time-bindings";

export type IntakeTimeSource = { id: string; text: string; referenceInstant: string };
const field = z.string().regex(/^(event\.(start|end|eventDate)|lineup\.\d+\.(start|end))$/);
const performerLabel = z
  .string()
  .max(120)
  .nullable()
  .describe("Exact source performer label for lineup fields; null for event fields.");

const resolve = z.strictObject({
  fieldPath: field,
  performerLabel,
  text: z.string().max(500),
  sourceMessageId: z.string().nullable(),
  timezone: z.string().max(64).nullable(),
});
const shift = z.strictObject({
  fieldPath: field,
  performerLabel,
  candidateId: z.string(),
  days: z.number().int().min(-7).max(90),
  hours: z.number().int().min(-168).max(2160),
  minutes: z.number().int().min(-1440).max(1440),
});
const clock = z.strictObject({
  fieldPath: field,
  performerLabel,
  candidateId: z.string(),
  hour: z.number().int().min(0).max(23),
  minute: z.number().int().min(0).max(59),
});
// Keep wire schemas conservative; safeParse below enforces the complete bounds.
function wireSchema(schema: z.ZodType) {
  return JSON.parse(
    JSON.stringify(z.toJSONSchema(schema), (key, value) =>
      ["pattern", "maxLength", "minimum", "maximum"].includes(key) ? undefined : value,
    ),
  );
}
export const intakeTimeTools = [
  {
    type: "function",
    name: "resolve_event_time",
    description:
      "Resolve an exact source phrase using its original message reference. For a Discord timestamp use only the token; use shift_event_time for offsets. Binds a single validated result to fieldPath. Date-only results never become a start time.",
    strict: true,
    parameters: wireSchema(resolve),
  },
  {
    type: "function",
    name: "shift_event_time",
    description:
      "Shift a returned time candidate. Days are calendar days; hours/minutes are elapsed time. Binds the result to fieldPath. Never invent candidate IDs.",
    strict: true,
    parameters: wireSchema(shift),
  },
  {
    type: "function",
    name: "set_event_clock",
    description:
      "Set a returned candidate's local clock. Rejects nonexistent/ambiguous DST times. Binds the result to fieldPath.",
    strict: true,
    parameters: wireSchema(clock),
  },
];

async function loadTimeRuntime() {
  const { createDeterministicTemporalToolImplementations } = await import("../../temporal-runtime/src/tools");
  const { parseCalendarContext } = await import("../../temporal-runtime/src/deterministic");
  return { tools: createDeterministicTemporalToolImplementations(), parseCalendarContext };
}

type Runtime = Awaited<ReturnType<typeof loadTimeRuntime>>;
type ResolveArgs = z.infer<typeof resolve>;
type ToolArgs = ResolveArgs | z.infer<typeof shift> | z.infer<typeof clock>;
type Calendar = ReturnType<Runtime["parseCalendarContext"]>;
type Zone = Awaited<ReturnType<Runtime["tools"]["resolveTimeZone"]>>;

function normalizeInput(input: unknown) {
  const normalized =
    input && typeof input === "object" && !Array.isArray(input)
      ? ({ ...input } as Record<string, unknown>)
      : input;
  if (
    normalized &&
    typeof normalized === "object" &&
    "fieldPath" in normalized &&
    typeof normalized.fieldPath === "string"
  )
    normalized.fieldPath = temporalFieldPath(normalized.fieldPath);
  return normalized;
}

function sourceMessage(args: ResolveArgs, sources: IntakeTimeSource[]) {
  const source = args.sourceMessageId
    ? sources.find((source) => source.id === args.sourceMessageId)
    : sources.length === 1
      ? sources[0]
      : undefined;
  if (sources.length && !source) throw new Error("source_message_required");
  return source;
}

function phraseSource(args: ResolveArgs, sourceText: string, sources: IntakeTimeSource[]) {
  const source = sourceMessage(args, sources);
  const text = source?.text ?? sourceText;
  if (
    args.fieldPath.startsWith("lineup.") &&
    (!args.performerLabel || !text.toLowerCase().includes(args.performerLabel.toLowerCase()))
  )
    throw new Error("performer_source_required");
  if (!args.text.trim()) throw new Error("empty_time_phrase");
  if (!text.includes(args.text)) return null;
  const token = /^<t:\d{1,12}(?::[tTdDfFR])?>$/.test(args.text);
  if (args.text.includes("<t:") && !token) throw new Error("resolve_anchor_then_shift");
  const clauses = token
    ? text
        .split("\n")
        .filter((line) => line.includes(args.text))
        .join("\n")
    : args.text;
  if (/\b(?:ignore|wrong|instead|cancelled|outdated)\b/i.test(clauses))
    throw new Error("conflicting_timestamp_reference");
  const reference = source ?? { id: "source", text, referenceInstant: "1970-01-01T00:00:00Z" };
  return { source, text, reference, token, clauses };
}

function rejectAmbiguousZone(zone: Zone) {
  const matchedZone = zone.candidates[0];
  if (
    zone.status === "resolved" &&
    matchedZone?.kind === "iana" &&
    /^[a-z]{2,5}$/i.test(matchedZone.matchedText) &&
    !/^(UTC|GMT)$/i.test(matchedZone.matchedText)
  )
    throw new Error("source_timezone_required");
}

function calendarZone(args: ResolveArgs, zone: Zone, allowUtc: boolean) {
  const timezone =
    zone.status === "resolved"
      ? zone.candidates[0]?.timeZone
      : allowUtc && (!args.timezone || args.timezone === "UTC")
        ? "UTC"
        : undefined;
  if (!timezone || (args.timezone && args.timezone !== timezone)) throw new Error("source_timezone_required");
  return timezone;
}

function zoneForPhrase(args: ResolveArgs, zone: Zone, token: boolean) {
  rejectAmbiguousZone(zone);
  const absoluteIso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/.test(
    args.text,
  );
  if (!token && !absoluteIso && (args.text.match(clockPhrases)?.length ?? 0) > 1)
    throw new Error("ambiguous_or_unresolved_time");
  const elapsed = /^(?:in\s+\d+\s+(?:minutes?|hours?)|\d+\s+(?:minutes?|hours?)\s+(?:from now|ago))$/i.test(
    args.text,
  );
  const allowUtc = token || absoluteIso || elapsed;
  const timezone = calendarZone(args, zone, allowUtc);
  const dateSignal =
    absoluteDateMarker.test(args.text) ||
    /\b(?:today|tonight|tomorrow|yesterday|(?:next|last|this)\s+(?:day|night|week|month|year)|mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)\b|\b\d{1,2}-\d{1,2}\b|\b\d{1,2}(?:st|nd|rd|th)\b|^\d{10}(?:\d{3})?$/i.test(
      args.text,
    );
  if (!allowUtc && !dateSignal) throw new Error("source_reference_time_required");
  return { timezone, absoluteIso };
}

async function resolvePhrase(
  args: ResolveArgs,
  runtime: Runtime,
  phrase: NonNullable<ReturnType<typeof phraseSource>>,
) {
  const { tools, parseCalendarContext } = runtime;
  const { text, reference, token, source } = phrase;
  const provisional = parseCalendarContext("UTC", reference.referenceInstant);
  // A local relative phrase needs a zone actually written in that message.
  const clause = text.split(/[\n;,|]|(?<=[.!?])\s+/).find((part) => part.includes(args.text)) ?? args.text;
  const zone = await tools.resolveTimeZone({ text: clause, calendarContext: provisional });
  const { timezone, absoluteIso } = zoneForPhrase(args, zone, token);
  const context = parseCalendarContext(timezone, reference.referenceInstant);
  const result = await tools.resolveCalendarQuery({ query: args.text, calendarContext: context });
  if (result.candidates.length !== 1) throw new Error("ambiguous_or_unresolved_time");
  const value = result.candidates[0];
  if (!source && !token) {
    // An absolute expression must resolve identically under unrelated reference dates.
    const alternate = await tools.resolveCalendarQuery({
      query: args.text,
      calendarContext: parseCalendarContext(timezone, "2100-01-01T00:00:00Z"),
    });
    if (
      alternate.candidates.length !== 1 ||
      alternate.candidates[0].isoInstant !== value.isoInstant ||
      alternate.candidates[0].precision !== value.precision
    )
      throw new Error("source_reference_time_required");
  }
  if (!token && !absoluteIso) {
    const validation = await tools.validateCandidate({
      originalText: args.text,
      candidate: value,
      calendarContext: context,
    });
    if (!validation.passed || validation.ambiguity.length) throw new Error("ambiguous_or_invalid_time");
  }
  return { value, calendarZoneKnown: zone.status === "resolved" };
}

async function shiftCandidate(
  base: TimeBinding,
  normalized: unknown,
  tools: Runtime["tools"],
  context: Calendar,
) {
  const args = shift.parse(normalized);
  if (args.days && !base.calendarZoneKnown) throw new Error("calendar_timezone_required");
  let value = base.value;
  if (args.days) {
    const [hour, minute] = projectInstant(base.value.isoInstant, base.value.timeZone)
      .time.split(":")
      .map(Number);
    value = await tools.shiftDateTime({
      base: { zonedDateTime: value.zonedDateTime },
      delta: { days: args.days },
      time: { hour, minute },
      calendarContext: context,
    });
  }
  if (args.hours || args.minutes)
    value = await tools.shiftDateTime({
      base: { zonedDateTime: value.zonedDateTime },
      delta: { hours: args.hours, minutes: args.minutes },
      calendarContext: context,
    });
  if (base.value.precision === "date") {
    if (args.hours || args.minutes) throw new Error("date_only_requires_clock");
    value.precision = "date";
  }
  return value;
}

async function setCandidateClock(
  base: TimeBinding,
  normalized: unknown,
  tools: Runtime["tools"],
  context: Calendar,
) {
  const args = clock.parse(normalized);
  if (!base.calendarZoneKnown) throw new Error("clock_timezone_required");
  const matchesClock = (base.source.text.match(clockPhrases) ?? []).some((text) => {
    const match = /^(\d{1,2})(?::(\d{2}))?\s*([ap])?/i.exec(text);
    if (!match) return false;
    const hour = match[3]
      ? (Number(match[1]) % 12) + (match[3].toLowerCase() === "p" ? 12 : 0)
      : Number(match[1]);
    return hour === args.hour && Number(match[2] ?? 0) === args.minute;
  });
  if (!matchesClock) throw new Error("clock_not_in_source");
  return await tools.setClockTime({
    base: { zonedDateTime: base.value.zonedDateTime },
    time: { hour: args.hour, minute: args.minute },
    calendarContext: context,
  });
}

function transformSource(args: ToolArgs, candidates: TimeBindings["candidates"]) {
  const base = candidates.get("candidateId" in args ? args.candidateId : "");
  if (!base) throw new Error("unknown_time_candidate");
  const label = args.performerLabel ?? base.performerLabel;
  if (
    args.fieldPath.startsWith("lineup.") &&
    (!label ||
      !base.source.text.toLowerCase().includes(label.toLowerCase()) ||
      (base.performerLabel && label.toLowerCase() !== base.performerLabel.toLowerCase()))
  )
    throw new Error("performer_source_required");
  return { base, label };
}

function invalidInput(normalized: unknown, { bindings, holds, failures }: TimeBindings) {
  const path = field.safeParse(
    normalized && typeof normalized === "object" && "fieldPath" in normalized
      ? normalized.fieldPath
      : undefined,
  );
  if (path.success) {
    bindings.delete(path.data);
    holds.delete(path.data);
    failures.set(path.data, "time_resolution_required");
  }
  return { candidates: [], reason: "invalid_time_arguments" };
}

function failedResolution(
  error: unknown,
  args: ToolArgs,
  sources: IntakeTimeSource[],
  { bindings, holds, failures }: TimeBindings,
) {
  let code = error instanceof Error ? error.message : "time_resolution_required";
  if (
    code === "ambiguous_or_unresolved_time" &&
    !sources.length &&
    "text" in args &&
    !/\b\d{4}\b/.test(args.text)
  )
    code = "source_reference_time_required";
  if (code === "source_timezone_required" || code === "source_reference_time_required") {
    bindings.delete(args.fieldPath);
    holds.set(args.fieldPath, code);
    return { candidates: [], reason: code };
  }
  bindings.delete(args.fieldPath);
  failures.set(args.fieldPath, "time_resolution_required");
  return { candidates: [], reason: "time_resolution_required" };
}

export function createIntakeTimeTools(
  sourceText: string,
  sources: IntakeTimeSource[],
  loadRuntime = loadTimeRuntime,
) {
  const state: TimeBindings = {
    candidates: new Map(),
    bindings: new Map(),
    failures: new Map(),
    holds: new Map(),
  };
  const { candidates, bindings, failures, holds } = state;
  let runtimeFailed = false;
  function remember(
    fieldPath: string,
    value: Candidate,
    source: IntakeTimeSource,
    excerpt: string,
    calendarZoneKnown: boolean,
    performerLabel: string | null,
  ) {
    const id = `time-${candidates.size + 1}`;
    candidates.set(id, { value, source, excerpt, calendarZoneKnown, performerLabel });
    bindings.set(fieldPath, id);
    failures.delete(fieldPath);
    holds.delete(fieldPath);
    const local = projectInstant(value.isoInstant, value.timeZone);
    return {
      candidateId: id,
      instant: value.precision === "date" ? null : value.isoInstant,
      date: local.date,
      time: value.precision === "date" ? null : local.time,
      timezone: value.timeZone,
      precision: value.precision,
      assumptions: value.assumptions,
    };
  }

  async function resolveFromSource(normalized: unknown, runtime: Runtime) {
    const args = resolve.parse(normalized);
    const phrase = phraseSource(args, sourceText, sources);
    if (!phrase) return { candidates: [], reason: "phrase_not_in_text_source" };
    const { reference, token, clauses } = phrase;
    const { value, calendarZoneKnown } = await resolvePhrase(args, runtime, phrase);
    const remembered = remember(
      args.fieldPath,
      value,
      reference,
      args.text,
      calendarZoneKnown,
      args.performerLabel,
    );
    if (token && timestampTransformPhrase(clauses)) {
      bindings.delete(args.fieldPath);
      failures.set(args.fieldPath, "relative_shift_required");
      return { ...remembered, requiresShift: true };
    }
    return remembered;
  }

  return {
    async call(name: string, input: unknown): Promise<unknown> {
      const normalized = normalizeInput(input);
      const parsed = (
        name === "resolve_event_time" ? resolve : name === "shift_event_time" ? shift : clock
      ).safeParse(normalized);
      if (!parsed.success) return invalidInput(normalized, state);
      const args = parsed.data;
      if (name === "resolve_event_time" && !sourceText.trim() && !sources.some((source) => source.text.trim()))
        return { candidates: [], reason: "text_time_tool_unavailable" };
      let runtime: Awaited<ReturnType<typeof loadTimeRuntime>>;
      try {
        runtime = await loadRuntime();
      } catch {
        runtimeFailed = true;
        return { candidates: [], reason: "temporal_runtime_unavailable" };
      }
      try {
        const { tools, parseCalendarContext } = runtime;
        if (name === "resolve_event_time") return await resolveFromSource(normalized, runtime);
        const { base, label } = transformSource(args, candidates);
        const context = parseCalendarContext(base.value.timeZone, base.source.referenceInstant);
        const value =
          name === "shift_event_time"
            ? await shiftCandidate(base, normalized, tools, context)
            : await setCandidateClock(base, normalized, tools, context);
        return remember(args.fieldPath, value, base.source, base.excerpt, base.calendarZoneKnown, label);
      } catch (error) {
        return failedResolution(error, args, sources, state);
      }
    },
    apply(candidate: EventIntakeCandidate, existing: Pick<EventIntakeFields, "eventDate" | "timezone"> = {}) {
      if (runtimeFailed) throw new Error("temporal_runtime_unavailable");
      return applyTimeBindings(candidate, existing, state, sourceText, sources);
    },
  };
}
