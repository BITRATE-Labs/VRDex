import { usePendingEventInput } from "./use-event-editor-leave-guard";
import { useEffect, useRef, useState } from "react";
import { type EventIntakeLocalTime } from "../../../../../packages/api-contracts/src/event-intake";
import { Button } from "@/components/ui/button";
import { Field, Input, Select } from "@/components/ui/field";
import { formatIntakeDateTimeInput, parseIntakeDateTimeInput } from "@/lib/calendar/event-intake-date-time";
import { intakeLocalFromInstant } from "@/lib/calendar/event-lineup-adapters";
import { projectEditorTime, readIntakeEditorClock, resolveEditorTime } from "@/lib/calendar/event-editor-time";
import { eventTimezoneLabel } from "@/lib/event-timezones";

type IntakeTimeProps = {
  label: string;
  name?: string;
  occurrenceLabel?: string;
  value?: EventIntakeLocalTime | null;
  date?: string | null;
  timezone?: string | null;
  displayTimezone: string;
  eventStart?: boolean;
  required?: boolean;
  onChange: (change: { eventDate: string | null; local: EventIntakeLocalTime | null }) => void | boolean;
  onPendingEditChange?: (pending: boolean) => void;
};

function useIntakeClock({
  date,
  timezone,
  value,
  displayTimezone,
  onPendingEditChange,
  onChange,
  eventStart = false,
}: IntakeTimeProps) {
  const control = useRef<HTMLDivElement>(null);
  const clock = readIntakeEditorClock({ fields: { eventDate: date, timezone }, local: value });
  const unresolved = clock.kind === "unresolved";
  const zone = unresolved ? timezone : displayTimezone;
  const projected =
    clock.kind === "resolved"
      ? projectEditorTime({ instant: clock.instant, timezone: displayTimezone })
      : { value: formatIntakeDateTimeInput({ eventDate: date, local: value }), occurrence: value?.occurrence };
  const source = JSON.stringify([date, timezone, value, displayTimezone]);
  const [edit, setEdit] = useState<{
    source: string;
    value: string;
    occurrence?: EventIntakeLocalTime["occurrence"];
  } | null>(null);
  const pending = edit;
  usePendingEventInput(pending !== null);
  const raw = pending?.value ?? projected.value;
  const occurrence = pending ? pending.occurrence : projected.occurrence;
  const resolution = resolveEditorTime({ value: raw, timezone: zone ?? "", occurrence });
  const invalid = Boolean(pending);
  const validityMessage = pendingTimeMessage(invalid, resolution.kind);
  useEffect(() => {
    control.current?.querySelector("input")?.setCustomValidity(validityMessage);
    onPendingEditChange?.(invalid);
  }, [invalid, validityMessage, onPendingEditChange]);
  function commit(next: string, nextOccurrence?: EventIntakeLocalTime["occurrence"]) {
    try {
      if (!next) {
        if (onChange({ eventDate: date ?? null, local: null }) === false) {
          setEdit({ source, value: next, occurrence: nextOccurrence });
          return;
        }
        setEdit(null);
        return;
      }
      if (!zone) {
        const change = parseIntakeDateTimeInput({ value: next, eventDate: date, eventStart });
        if (onChange(change) === false) {
          setEdit({ source, value: next, occurrence: nextOccurrence });
          return;
        }
        setEdit(null);
        return;
      }
      const resolved = resolveEditorTime({ value: next, timezone: zone, occurrence: nextOccurrence });
      if (resolved.kind !== "resolved") {
        setEdit({ source, value: next, occurrence: nextOccurrence });
        return;
      }
      const canonicalZone = timezone || zone;
      const canonical = projectEditorTime({ instant: resolved.instant, timezone: canonicalZone });
      const eventDate = eventStart ? canonical.value.slice(0, 10) : (date ?? canonical.value.slice(0, 10));
      const local = intakeLocalFromInstant({ eventDate, timezone: canonicalZone }, resolved.instant);
      if (onChange({ eventDate, local }) === false) {
        setEdit({ source, value: next, occurrence: nextOccurrence });
        return;
      }
      setEdit(null);
    } catch {
      setEdit({ source, value: next, occurrence: nextOccurrence });
    }
  }
  return { control, unresolved, raw, invalid, occurrence, resolution, zone, commit, setEdit };
}

function pendingTimeMessage(invalid: boolean, kind: ReturnType<typeof resolveEditorTime>["kind"]) {
  if (!invalid) return "";
  if (kind === "gap") return "Local time does not exist in this timezone.";
  if (kind === "ambiguous") return "Ambiguous local time requires an earlier or later occurrence.";
  return "Event date must be valid.";
}

function OccurrenceChoices({
  clock,
  occurrenceLabel,
}: {
  clock: ReturnType<typeof useIntakeClock>;
  occurrenceLabel: string;
}) {
  const { zone, raw, occurrence, commit } = clock;
  const choices = zone && raw ? resolveEditorTime({ value: raw, timezone: zone }) : { kind: "empty" as const };
  return choices.kind === "ambiguous" ? (
    <Field>
      Repeated time
      <Select
        aria-label={occurrenceLabel}
        value={occurrence ?? ""}
        onChange={(event) => {
          const selected = event.target.value;
          if (selected === "earlier" || selected === "later") commit(raw, selected);
        }}
      >
        <option value="">Choose occurrence</option>
        {choices.instants.map((instant, index) => (
          <option key={instant} value={index === 0 ? "earlier" : "later"}>
            {index === 0 ? "Earlier" : "Later"} ({new Date(instant).toISOString().slice(11, 16)} UTC)
          </option>
        ))}
      </Select>
    </Field>
  ) : null;
}

export function IntakeTime(props: IntakeTimeProps) {
  const {
    label,
    name = label,
    occurrenceLabel = `${label} occurrence`,
    value,
    date,
    timezone,
    displayTimezone,
    required,
  } = props;
  const clock = useIntakeClock(props);
  const { control, unresolved, raw, invalid, resolution, commit, setEdit } = clock;
  return (
    <div ref={control} className="grid min-w-0 gap-2" data-unresolved-time={unresolved || undefined}>
      {unresolved && !date ? <p className="text-sm">{value?.time}</p> : null}
      {unresolved ? (
        <div className="text-xs text-muted">
          Unresolved time{timezone ? ` · ${eventTimezoneLabel(timezone)}` : ""}
        </div>
      ) : null}
      <Field>
        {label}
        <Input
          data-intake-time
          data-time-pending={invalid || undefined}
          name={name}
          required={required}
          type="datetime-local"
          value={raw}
          aria-invalid={invalid || undefined}
          onChange={(event) => commit(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              setEdit(null);
            }
          }}
        />
      </Field>
      {invalid ? (
        <Button
          type="button"
          variant="ghost"
          className="justify-self-start"
          onClick={() => {
            setEdit(null);
            control.current?.querySelector("input")?.focus();
          }}
        >
          Cancel
        </Button>
      ) : null}
      {invalid && !unresolved ? (
        <p className="text-xs text-muted">{eventTimezoneLabel(displayTimezone)}</p>
      ) : null}
      {resolution.kind === "gap" ? (
        <p className="text-sm text-danger">This local time does not exist.</p>
      ) : null}
      <OccurrenceChoices clock={clock} occurrenceLabel={occurrenceLabel} />
    </div>
  );
}
