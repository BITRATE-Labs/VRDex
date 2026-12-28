import { projectEditorTime } from "@/lib/calendar/event-editor-time";
import { resolveEventLocalTime } from "../../../../../packages/api-contracts/src/event-intake";
import { formatZonedDateTimeInput } from "@/lib/calendar/zoned-date-time";
import { applyStaffLineupTimings, readStaffLineupTimings } from "@/lib/calendar/event-lineup-adapters";
import {
  getLineupEndAt,
  getLineupEndConflict,
  shiftLineupStart,
  type LineupEditResult,
  type LineupTimingRow,
} from "@/lib/calendar/event-lineup-timing";
import { resolveAuthoredEventEndAt } from "@/lib/calendar/event-end-time";
import { storedTimeOccurrence, resolveStaffStartAt } from "./event-editor-model";
import { type EventEditorState } from "./use-event-editor-state";

function startPreview(editor: EventEditorState) {
  const { event } = editor.inputs;
  const { timeTba, startInstantOverride, startLocal, occurrence, timezone } = editor.schedule;
  const { slotRows } = editor.lineup;
  let previewStart: number | undefined;
  try {
    if (!timeTba && startLocal)
      previewStart =
        startInstantOverride ??
        (timezone ? resolveStaffStartAt(startLocal, timezone, occurrence, event) : undefined);
  } catch {
    /* The preview waits for a valid local time. */
  }
  let previewDerivedEndAt: number | undefined;
  try {
    if (!timeTba && previewStart !== undefined) {
      previewDerivedEndAt = getLineupEndAt(readStaffLineupTimings(slotRows, previewStart));
    }
  } catch {
    /* Incomplete slot rows do not provide a preview end. */
  }
  return { previewStart, previewDerivedEndAt };
}

function initialEndPreview(
  editor: EventEditorState,
  { previewStart, previewDerivedEndAt }: ReturnType<typeof startPreview>,
) {
  const { event } = editor.inputs;
  const { timeTba, endLocal, endOccurrence, endEdited, timezone, editingTimezone, scheduleChanged } =
    editor.schedule;
  const implicitEndAt =
    timeTba || previewStart === undefined
      ? undefined
      : resolveAuthoredEventEndAt({
          startAt: previewStart,
          derivedEndAt: previewDerivedEndAt,
          previousStartAt: event?.startAt,
          previousEndAt: event?.endAt,
          scheduleChanged,
        });
  const displayedEndLocal =
    !endEdited && previewStart !== undefined
      ? implicitEndAt === undefined
        ? ""
        : formatZonedDateTimeInput(implicitEndAt, timezone || editingTimezone)
      : endLocal;
  const displayedEndOccurrence =
    !endEdited && previewStart !== undefined
      ? storedTimeOccurrence(implicitEndAt, timezone || editingTimezone)
      : endOccurrence;
  return { implicitEndAt, displayedEndLocal, displayedEndOccurrence };
}

function enteredEndPreview(
  editor: EventEditorState,
  { displayedEndLocal, displayedEndOccurrence }: ReturnType<typeof initialEndPreview>,
) {
  const { timezone } = editor.schedule;
  let endChoices: number[] = [];
  try {
    if (displayedEndLocal && timezone)
      endChoices = resolveEventLocalTime(
        displayedEndLocal.slice(0, 10),
        { time: displayedEndLocal.slice(11, 16) },
        timezone,
      );
  } catch {
    /* The form remains editable while incomplete. */
  }
  const previewEnteredEndAt =
    endChoices.length === 1
      ? endChoices[0]
      : displayedEndOccurrence === "earlier"
        ? endChoices[0]
        : displayedEndOccurrence === "later"
          ? endChoices.at(-1)
          : undefined;
  return previewEnteredEndAt;
}

function doorPreview(editor: EventEditorState, previewStart?: number) {
  const { event } = editor.inputs;
  const { timezone, editingTimezone, doorsAtOverride } = editor.schedule;
  const doorsAt =
    doorsAtOverride !== undefined
      ? doorsAtOverride
      : event?.doorsOpenAt !== undefined && event.startAt !== undefined && previewStart !== undefined
        ? event.doorsOpenAt + previewStart - event.startAt
        : undefined;
  const doorsLocal = doorsAt == null ? "" : formatZonedDateTimeInput(doorsAt, timezone || editingTimezone);
  const doorsOccurrence = doorsAt == null ? "" : storedTimeOccurrence(doorsAt, timezone || editingTimezone);
  return { doorsLocal, doorsOccurrence };
}

export function previewEventClock(editor: EventEditorState) {
  const { timeTba, startLocal, occurrence, endLocal, endEdited, timezone, editingTimezone, endAtOverride } =
    editor.schedule;
  const start = startPreview(editor);
  const { previewStart, previewDerivedEndAt } = start;
  const end = initialEndPreview(editor, start);
  const { implicitEndAt, displayedEndLocal, displayedEndOccurrence } = end;
  const previewEnteredEndAt = enteredEndPreview(editor, end);
  const previewEndAt = timeTba
    ? undefined
    : !endEdited
      ? implicitEndAt
      : !endLocal && previewStart !== undefined
        ? previewDerivedEndAt
        : (endAtOverride ?? previewEnteredEndAt);
  const startClockLocal =
    !timezone && previewStart !== undefined ? formatZonedDateTimeInput(previewStart, editingTimezone) : startLocal;
  const startClockOccurrence =
    !timezone && previewStart !== undefined ? storedTimeOccurrence(previewStart, editingTimezone) : occurrence;
  const displayedStart =
    previewStart === undefined
      ? startLocal
      : projectEditorTime({ instant: previewStart, timezone: editingTimezone }).value;
  return {
    previewStart,
    previewEndAt,
    displayedEndLocal,
    displayedEndOccurrence,
    displayedStart,
    startClockLocal,
    startClockOccurrence,
    ...doorPreview(editor, previewStart),
  };
}

export type EditorClock = ReturnType<typeof previewEventClock>;

export function lineupEditing(editor: EventEditorState, { previewStart, previewEndAt }: EditorClock) {
  const { formRef } = editor.navigation;
  const { timeTba, setScheduleChanged, startAnchorRef } = editor.schedule;
  const { untimedRows, slotRows, updateSlotRows, updateUntimedRows } = editor.lineup;
  const displayRows = [
    ...slotRows.map((row, index) => ({ kind: "timed" as const, row, position: row.position ?? index })),
    ...untimedRows.map((row) => ({ kind: "untimed" as const, row, position: row.position })),
  ].sort((a, b) => a.position - b.position);
  const staffTimings = readStaffLineupTimings(slotRows, previewStart ?? NaN);
  const timings = displayRows.map((item) =>
    item.kind === "untimed" || timeTba
      ? { key: item.kind === "timed" ? item.row.id : item.row.clientKey }
      : staffTimings.find((timing) => timing.key === item.row.id)!,
  );
  const endConflict = getLineupEndConflict(previewEndAt, timings);
  function applyTimingEdit(result: LineupEditResult<LineupTimingRow>, newUntimedKey?: string) {
    if (!result.ok) {
      requestAnimationFrame(() => formRef.current?.querySelector<HTMLElement>("[data-lineup-row] input")?.focus());
      return;
    }
    if (previewStart !== undefined) startAnchorRef.current = previewStart;
    const untimedKeys = new Set(untimedRows.map((row) => row.clientKey));
    if (newUntimedKey) untimedKeys.add(newUntimedKey);
    const slots = result.rows.filter((row) => !untimedKeys.has(row.key));
    // Existing date-only events retain stored slot metadata until timing is authored.
    const nextSlots =
      timeTba && slotRows.length
        ? slots.flatMap((timing) => {
            const row = slotRows.find((row) => row.id === timing.key);
            return row ? [row] : [];
          })
        : applyStaffLineupTimings(slotRows, slots, previewStart ?? NaN);
    updateSlotRows(() =>
      nextSlots.map((row) => ({ ...row, position: result.rows.findIndex((timing) => timing.key === row.id) })),
    );
    updateUntimedRows((rows) =>
      result.rows.flatMap((timing, position) => {
        if (!untimedKeys.has(timing.key)) return [];
        const original = rows.find((row) => row.clientKey === timing.key);
        return [
          {
            ...(original ?? {
              clientKey: timing.key,
              performerLabel: "",
              personSlug: "",
              roleLabel: "",
              broadcastInput: undefined,
            }),
            position,
          },
        ];
      }),
    );
    setScheduleChanged(true);
  }
  function addUntimed(index = displayRows.length) {
    if (slotRows.length + untimedRows.length >= 80) return;
    const key = crypto.randomUUID();
    applyTimingEdit({ ok: true, rows: [...timings.slice(0, index), { key }, ...timings.slice(index)] }, key);
    requestAnimationFrame(() =>
      formRef.current?.querySelector<HTMLElement>(`[data-lineup-row="${key}"] input`)?.focus(),
    );
  }
  return { displayRows, timings, endConflict, applyTimingEdit, addUntimed };
}

export type EditorDisplay = { clock: EditorClock; runningOrder: ReturnType<typeof lineupEditing> };

export function eventClockEditing(editor: EventEditorState, { previewStart, previewEndAt }: EditorClock) {
  const { event } = editor.inputs;
  const { setActiveStep, formRef } = editor.navigation;
  const {
    setEventDate,
    setTimeTba,
    setStartInstantOverride,
    setStartLocal,
    setOccurrence,
    setEndLocal,
    setEndOccurrence,
    timezone,
    setTimezone,
    timezoneAuthoredRef,
    editingTimezoneAuthoredRef,
    editingTimezone,
    setEditingTimezone,
    setScheduleChanged,
    startAnchorRef,
  } = editor.schedule;
  const { slotRows, setSlotRows } = editor.lineup;
  function authorTimezone() {
    timezoneAuthoredRef.current = true;
    const zone = timezone || editingTimezone;
    if (!timezone) {
      setTimezone(zone);
      // Establish source context only on a clock edit. Reproject the other
      // controls without changing their known instants or cascading the lineup.
      if (previewStart !== undefined) {
        setStartInstantOverride(previewStart);
        const localStart = formatZonedDateTimeInput(previewStart, zone);
        setStartLocal(localStart);
        setEventDate(localStart.slice(0, 10));
        setOccurrence(storedTimeOccurrence(previewStart, zone));
      }
      if (previewEndAt !== undefined) {
        setEndLocal(formatZonedDateTimeInput(previewEndAt, zone));
        setEndOccurrence(storedTimeOccurrence(previewEndAt, zone));
      }
    }
    return zone;
  }
  function changeStart(local: string, nextOccurrence: "earlier" | "later" | "", exactInstant?: number) {
    timezoneAuthoredRef.current = true;
    if (!local && startAnchorRef.current !== undefined) {
      const previousStart = startAnchorRef.current;
      setSlotRows((rows) =>
        rows.map((row) => {
          const timing = readStaffLineupTimings([row], previousStart)[0]!;
          return {
            ...row,
            offsetMinutes:
              timing.startAt === undefined ? row.offsetMinutes : String((timing.startAt - previousStart) / 60_000),
            offsetMsOverride: timing.startAt === undefined ? row.offsetMsOverride : timing.startAt - previousStart,
            durationMsOverride:
              timing.startAt === undefined || timing.endAt === undefined
                ? row.durationMsOverride
                : timing.endAt - timing.startAt,
            startAtOverride: undefined,
            endAtOverride: undefined,
          };
        }),
      );
      startAnchorRef.current = undefined;
    }
    if (local) setTimeTba(false);
    const canonicalZone = local ? authorTimezone() : timezone || editingTimezone;
    try {
      const next = exactInstant ?? resolveStaffStartAt(local, canonicalZone, nextOccurrence, event);
      if (startAnchorRef.current !== undefined) {
        const shifted = shiftLineupStart(
          readStaffLineupTimings(slotRows, startAnchorRef.current),
          next - startAnchorRef.current,
        );
        setSlotRows(
          applyStaffLineupTimings(slotRows, shifted, next).map((row, index) => ({
            ...row,
            position: slotRows[index]?.position,
          })),
        );
      }
      startAnchorRef.current = next;
      setScheduleChanged(true);
    } catch {
      /* Incomplete authored starts keep the last valid cascade anchor. */
    }
    setStartInstantOverride(exactInstant);
    setStartLocal(local);
    setEventDate(local.slice(0, 10));
    setOccurrence(nextOccurrence);
  }
  function changeTimezone(value: string | null) {
    const invalid = formRef.current?.querySelector<HTMLInputElement>('[data-time-pending="true"]');
    if (invalid) {
      setActiveStep(invalid.closest('[data-editor-step="Lineup"]') ? "Lineup" : "Details");
      requestAnimationFrame(() => invalid.focus());
      return false;
    }
    if (!value) return false;
    editingTimezoneAuthoredRef.current = true;
    setEditingTimezone(value);
    if (!timezoneAuthoredRef.current) setTimezone(value);
    return true;
  }
  return { authorTimezone, changeStart, changeTimezone };
}

export type EditorSectionProps = { editor: EventEditorState; display: EditorDisplay };
