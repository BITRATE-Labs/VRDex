import {
  EventIntakePatchSchema,
  heldImportTimeTba,
  type EventIntakePatch as EventIntakeFields,
  type EventIntakeLocalTime,
} from "../../../../../packages/api-contracts/src/event-intake";
import {
  acceptIntakeSuggestion,
  rebaseIntakeTime as rebaseTime,
  rebaseIntakeSuggestions,
  isImportedTimezoneQuestion,
  setImportedEventTimezone,
  type IntakeSuggestionAcceptance,
} from "@/lib/calendar/event-intake-suggestions";
import {
  applyIntakeLineupTimings,
  readIntakeInstant,
  readIntakeLineupTimings,
} from "@/lib/calendar/event-lineup-adapters";
import {
  getLineupEndConflict,
  shiftLineupStart,
  type LineupEditResult,
  type LineupTimingRow,
} from "@/lib/calendar/event-lineup-timing";
import { untimed, type IntakeState } from "./use-event-intake-state";

function clearOccurrence(local?: EventIntakeLocalTime | null) {
  return local ? { ...local, occurrence: undefined } : local;
}

function rebaseReceivedFields(current: EventIntakeFields, next: EventIntakeFields) {
  const dateChanged = next.eventDate !== current.eventDate;
  const updated = dateChanged
    ? {
        ...next,
        start: next.start === current.start ? clearOccurrence(next.start) : next.start,
        end: next.end === current.end ? rebaseTime(next.end, current.eventDate, next.eventDate) : next.end,
        doors:
          next.doors === current.doors ? rebaseTime(next.doors, current.eventDate, next.eventDate) : next.doors,
        lineup: next.lineup?.map((row) => {
          const previous = current.lineup?.find((item) => item.clientKey === row.clientKey);
          return {
            ...row,
            start:
              row.start === previous?.start
                ? rebaseTime(row.start, current.eventDate, next.eventDate)
                : row.start,
            end: row.end === previous?.end ? rebaseTime(row.end, current.eventDate, next.eventDate) : row.end,
          };
        }),
      }
    : next;
  return updated;
}

export function hasSourceTimes(fields: EventIntakeFields) {
  return [
    fields.start,
    fields.end,
    fields.doors,
    ...(fields.lineup ?? []).flatMap((row) => [row.start, row.end]),
  ].some(Boolean);
}

function startChanged(
  fields: EventIntakeFields,
  change: { eventDate: string | null; local: EventIntakeLocalTime | null },
  editingTimezone: string,
  connectorDraft: boolean,
) {
  const hasSourceClocks = hasSourceTimes(fields);
  return rebaseIntakeSuggestions(
    {
      ...fields,
      timeTba: change.local ? false : fields.timeTba,
      timezone: fields.timezone ?? (!hasSourceClocks && change.local ? editingTimezone : fields.timezone),
      eventDate: change.eventDate,
      start: change.local,
      end: rebaseTime(fields.end, fields.eventDate, change.eventDate),
      doors: rebaseTime(fields.doors, fields.eventDate, change.eventDate),
      lineup: fields.lineup?.map((row) => ({
        ...row,
        start: rebaseTime(row.start, fields.eventDate, change.eventDate),
        end: rebaseTime(row.end, fields.eventDate, change.eventDate),
      })),
    },
    fields.eventDate,
    connectorDraft,
  );
}

function shiftIntakeLineup(
  fields: EventIntakeFields,
  next: EventIntakeFields,
  nextStart: number | undefined,
  previousAnchor: number | undefined,
  clearing: boolean,
) {
  let updated = next;
  if (nextStart !== undefined && previousAnchor !== undefined) {
    const resolved = readIntakeLineupTimings(next);
    const shifted = shiftLineupStart(readIntakeLineupTimings(fields), nextStart - previousAnchor);
    updated = applyIntakeLineupTimings(
      next,
      shifted.map((timing, index) => (next.lineup?.[index]?.relativeTiming ? resolved[index]! : timing)),
    );
  }
  const previousStart = readIntakeInstant(fields, fields.start);
  if (clearing && previousStart !== undefined) {
    const previousTimings = readIntakeLineupTimings(fields);
    updated = {
      ...updated,
      lineup: updated.lineup?.map((row, index) => {
        const timing = previousTimings[index];
        return timing?.startAt !== undefined && timing.endAt !== undefined
          ? {
              ...row,
              start: null,
              end: null,
              relativeTiming: {
                offsetMinutes: (timing.startAt - previousStart) / 60_000,
                durationMinutes: (timing.endAt - timing.startAt) / 60_000,
              },
            }
          : row;
      }),
    };
  }
  return updated;
}

export function intakeChanges(state: IntakeState) {
  const { fields, setFields, reveal, form, setActiveStep } = state;
  const { connectorDraft = false, personalImport = false, correction = false, newDraft = false } = state.props;
  const {
    timezoneAuthored,
    editingTimezoneAuthored,
    editingTimezone,
    setEditingTimezone,
    startAnchor,
    setEndOpen,
  } = state.dates;
  function receiveFields(next: EventIntakeFields) {
    if (
      next.timezone !== fields.timezone ||
      next.eventDate !== fields.eventDate ||
      next.start !== fields.start ||
      next.end !== fields.end ||
      next.doors !== fields.doors
    )
      timezoneAuthored.current = true;

    setFields((current) => {
      const updated = rebaseReceivedFields(current, next);
      startAnchor.current = readIntakeInstant(updated, updated.start) ?? startAnchor.current;
      return updated.timeTba ? untimed(updated) : updated;
    });
  }
  // Back on its import's date, a held draft's start applies again: the form reads as Open would.
  const heldReading = (next: EventIntakeFields) =>
    connectorDraft && next.eventDate && !next.start
      ? { ...next, timeTba: heldImportTimeTba({ ...next, timeTba: false }) }
      : next;
  function acceptSuggestion(acceptance: IntakeSuggestionAcceptance) {
    const updated = acceptIntakeSuggestion({ fields, acceptance });
    if (!updated) return;
    if (["timezone", "eventDate", "start", "end", "doors", "lineup"].includes(acceptance.key))
      timezoneAuthored.current = true;
    const next = heldReading({ ...updated, timeTba: updated.start ? false : updated.timeTba });
    startAnchor.current = readIntakeInstant(next, next.start) ?? startAnchor.current;
    setFields(next);
  }
  function changeStart(change: { eventDate: string | null; local: EventIntakeLocalTime | null }) {
    timezoneAuthored.current = true;
    const next = startChanged(fields, change, editingTimezone, connectorDraft);
    const nextStart = readIntakeInstant(next, next.start);
    try {
      const updated = shiftIntakeLineup(fields, next, nextStart, startAnchor.current, !change.local);
      if (!EventIntakePatchSchema.safeParse(updated).success) throw new RangeError("Event date must be valid.");
      setFields(updated);
      if (nextStart !== undefined) startAnchor.current = nextStart;
      return true;
    } catch {
      reveal("Details", '[name="Starts"]');
      return false;
    }
  }
  function revealPendingTime() {
    const invalid = form.current?.querySelector<HTMLInputElement>('[data-time-pending="true"]');
    if (!invalid) return false;
    setActiveStep(invalid.closest('[data-step="Lineup"]') ? "Lineup" : "Details");
    requestAnimationFrame(() => {
      const disclosure = invalid.closest("details");
      if (disclosure) {
        disclosure.open = true;
        setEndOpen(true);
      }
      invalid.focus();
    });
    return true;
  }
  const canChooseImportedTimezone =
    personalImport &&
    !correction &&
    Boolean(fields.questions?.some((question) => isImportedTimezoneQuestion(fields, question)));
  function changeTimezone(timezone: string | null) {
    if (revealPendingTime()) return false;
    if (!timezone) return false;
    editingTimezoneAuthored.current = true;
    setEditingTimezone(timezone);
    if (newDraft && !timezoneAuthored.current && !canChooseImportedTimezone)
      setFields((current) => ({ ...current, timezone }));
    return true;
  }
  function changeImportedTimezone(timezone: string | null) {
    if (revealPendingTime() || !timezone) return false;
    timezoneAuthored.current = true;
    editingTimezoneAuthored.current = true;
    setEditingTimezone(timezone);
    setFields((current) => setImportedEventTimezone(current, timezone));
    return true;
  }
  return {
    receiveFields,
    heldReading,
    acceptSuggestion,
    changeStart,
    revealPendingTime,
    canChooseImportedTimezone,
    changeTimezone,
    changeImportedTimezone,
  };
}

export type IntakeChanges = ReturnType<typeof intakeChanges>;

export function intakeTimings(state: IntakeState) {
  const { fields, setFields, form, reveal } = state;
  const { startAnchor } = state.dates;
  const timings = readIntakeLineupTimings(fields);
  const eventStartAt = readIntakeInstant(fields, fields.start);
  const eventEndAt = readIntakeInstant(fields, fields.end);
  const conflict = eventStartAt === undefined ? undefined : getLineupEndConflict(eventEndAt, timings);
  function applyTimingEdit(result: LineupEditResult<LineupTimingRow>, focusKey?: string) {
    if (!result.ok) {
      reveal("Lineup", "[data-lineup-row] [data-intake-time]");
      return;
    }
    try {
      const next = applyIntakeLineupTimings(fields, result.rows);
      setFields(next);
      if (eventStartAt !== undefined) startAnchor.current = eventStartAt;
      if (focusKey)
        requestAnimationFrame(() =>
          form.current?.querySelector<HTMLElement>(`[data-lineup-row="${focusKey}"] input`)?.focus(),
        );
    } catch {
      reveal("Lineup", "[data-lineup-row] [data-intake-time]");
    }
  }
  function addUntimed(index: number) {
    if (timings.length >= 80) return;
    const key = crypto.randomUUID();
    applyTimingEdit({ ok: true, rows: [...timings.slice(0, index), { key }, ...timings.slice(index)] }, key);
  }
  return { timings, eventStartAt, eventEndAt, conflict, applyTimingEdit, addUntimed };
}

export type IntakeTimings = ReturnType<typeof intakeTimings>;
