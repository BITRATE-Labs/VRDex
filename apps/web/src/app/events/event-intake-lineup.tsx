import { formatLineupTimeRange } from "@/lib/calendar/event-lineup-display";
import { type ReactNode } from "react";
import { type EventIntakePatch as EventIntakeFields } from "../../../../../packages/api-contracts/src/event-intake";
import { Field, Input } from "@/components/ui/field";
import { EventIntakeSuggestions } from "./event-intake-source";
import { lineupPerformerLabel } from "@/lib/calendar/lineup-billing";
import { EventPerformerField, LineupPerformerFields } from "./event-performer-field";
import { intakeLocalFromInstant } from "@/lib/calendar/event-lineup-adapters";
import {
  changeLineupDuration,
  generateLineupTimings,
  removeLineupSlot,
  type LineupTimingRow,
} from "@/lib/calendar/event-lineup-timing";
import {
  EventSlotRemove,
  EventLineupSetup,
  EventLineupInsert,
  newTimedLineupSlot,
  EventSlotDuration,
  EventSlotGap,
  slotDurationMinutes,
  EventLineupReset,
} from "./event-lineup-controls";
import { projectEditorTime } from "@/lib/calendar/event-editor-time";
import { IntakeTime } from "./intake-time";
import { type IntakeState } from "./use-event-intake-state";
import { type IntakeChanges, type IntakeTimings } from "./event-intake-changes";

type LineupRow = NonNullable<EventIntakeFields["lineup"]>[number];

type RowProps = { state: IntakeState; timing: IntakeTimings; row: LineupRow; index: number };

function InsertSlot({ timing, index }: Pick<RowProps, "timing" | "index">) {
  const { timings, eventStartAt, addUntimed, applyTimingEdit } = timing;
  return (
    <EventLineupInsert
      index={index}
      atLimit={timings.length >= 80}
      disabled={(index === 0 ? (eventStartAt ?? 0) : timings[index - 1]?.endAt) === undefined}
      onAddUntimed={addUntimed}
      onInsert={(index, durationMinutes) => {
        const { key, result } = newTimedLineupSlot(timings, index, durationMinutes, eventStartAt);
        applyTimingEdit(result, key);
      }}
    />
  );
}

function slotClock(
  fields: EventIntakeFields,
  row: LineupRow,
  timing: LineupTimingRow | undefined,
  eventStartAt?: number,
) {
  let startClock = row.start;
  let endClock = row.end;
  let editableClocks = !row.relativeTiming;
  if (
    row.relativeTiming &&
    eventStartAt !== undefined &&
    timing?.startAt !== undefined &&
    timing.endAt !== undefined
  ) {
    try {
      startClock = intakeLocalFromInstant(fields, timing.startAt);
      endClock = intakeLocalFromInstant(fields, timing.endAt);
      editableClocks = true;
    } catch {
      /* Relative drafts may exceed the source clock's date range. */
    }
  }
  return { startClock, endClock, editableClocks };
}

function SlotBilling({ row, state }: Pick<RowProps, "row" | "state">) {
  const { fields, performers, set } = state;
  return (
    <LineupPerformerFields
      rowKey={row.clientKey}
      people={row.performers}
      initial={{
        label: row.performerLabel ?? "",
        personSlug: row.personSlug || undefined,
        previousCreditKey: row.previousCreditKey,
      }}
      editor={performers}
      onChange={(people) => {
        set(
          "lineup",
          fields.lineup!.map((item) =>
            item.clientKey === row.clientKey
              ? {
                  ...item,
                  performers: people,
                  performerLabel: lineupPerformerLabel(people) || "Open set",
                  personSlug: undefined,
                }
              : item,
          ),
        );
      }}
    >
      <EventPerformerField
        required
        value={performers.value({
          key: row.clientKey,
          label: row.performerLabel ?? "",
          personSlug: row.personSlug,
        })}
        selectedPerson={performers.person(row.personSlug)}
        onResolve={performers.resolve}
        onChange={(value) => {
          const next = performers.change(
            { key: row.clientKey, label: row.performerLabel ?? "", personSlug: row.personSlug },
            value,
          );
          set(
            "lineup",
            fields.lineup!.map((item) =>
              item.clientKey === row.clientKey
                ? { ...item, performerLabel: next.label, personSlug: next.personSlug || undefined }
                : item,
            ),
          );
        }}
      />
    </LineupPerformerFields>
  );
}

function SlotDetails({ state, timing: { timings, eventStartAt }, row, index }: RowProps) {
  const { fields, set } = state;
  const { editingTimezone } = state.dates;
  const { startClock, endClock, editableClocks } = slotClock(fields, row, timings[index], eventStartAt);

  function setClocks(start: LineupRow["start"], end: LineupRow["end"]) {
    set(
      "lineup",
      fields.lineup!.map((item) =>
        item.clientKey === row.clientKey ? { ...item, relativeTiming: undefined, start, end } : item,
      ),
    );
  }

  const clockOptions = { date: fields.eventDate, timezone: fields.timezone, displayTimezone: editingTimezone };

  return (
    <details>
      <summary className="cursor-pointer text-sm font-medium">Details</summary>
      <div className="mt-3 grid gap-3">
        <Field>
          Role
          <Input
            value={row.roleLabel ?? ""}
            onChange={(event) =>
              set(
                "lineup",
                fields.lineup!.map((item) =>
                  item.clientKey === row.clientKey ? { ...item, roleLabel: event.target.value } : item,
                ),
              )
            }
          />
        </Field>
        {!fields.timeTba && editableClocks ? (
          <>
            <IntakeTime
              label={`Slot ${index + 1} start`}
              value={startClock}
              {...clockOptions}
              onChange={(change) => setClocks(change.local, endClock)}
            />
            <IntakeTime
              label={`Slot ${index + 1} end`}
              value={endClock}
              {...clockOptions}
              onChange={(change) => setClocks(startClock, change.local)}
            />
          </>
        ) : null}
      </div>
    </details>
  );
}

function SlotDuration({ state, timing: { timings, eventStartAt, applyTimingEdit }, row, index }: RowProps) {
  const { fields } = state;
  const { editingTimezone } = state.dates;
  const timing = timings[index];

  const duration = slotDurationMinutes(timing);

  return !fields.timeTba || row.relativeTiming ? (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <p className="text-sm text-muted">
        {formatLineupTimeRange({
          ...timing,
          relative: Boolean(row.relativeTiming && eventStartAt === undefined),
          timezone: editingTimezone,
          eventDate:
            eventStartAt === undefined
              ? fields.eventDate
              : projectEditorTime({ instant: eventStartAt, timezone: editingTimezone }).value.slice(0, 10),
        })}
      </p>
      <EventSlotDuration
        value={duration}
        onCommit={(minutes) => applyTimingEdit(changeLineupDuration(timings, row.clientKey, minutes))}
      />
    </div>
  ) : null;
}

function IntakeSlot(props: RowProps) {
  const { state, timing: lineup, row, index } = props;
  const { timings, eventStartAt, applyTimingEdit } = lineup;
  const {
    performers,
    dates: { editingTimezone },
  } = state;
  const timing = timings[index];

  return (
    <>
      <EventSlotGap startAt={timing?.startAt} previousEnd={timings[index - 1]?.endAt} />

      <fieldset data-lineup-row={row.clientKey} className="grid gap-3 rounded-control border border-border p-4">
        <legend className="px-1">Slot {index + 1}</legend>
        <SlotBilling state={state} row={row} />
        <SlotDuration {...props} />
        <SlotDetails {...props} />
        <EventSlotRemove
          label={row.performerLabel || performers.person(row.personSlug)?.title}
          range={formatLineupTimeRange({
            ...timing,
            relative: Boolean(row.relativeTiming && eventStartAt === undefined),
            timezone: editingTimezone,
          })}
          onConfirm={() => applyTimingEdit(removeLineupSlot(timings, row.clientKey))}
        />
      </fieldset>
      <InsertSlot timing={lineup} index={index + 1} />
    </>
  );
}

export function IntakeLineup({
  state,
  changes,
  timing,
  endConflict,
}: {
  state: IntakeState;
  changes: IntakeChanges;
  timing: IntakeTimings;
  endConflict: ReactNode;
}) {
  const {
    fields,
    set,
    activeStep,
    reveal,
    props: { onSource },
  } = state;
  const { acceptSuggestion, canChooseImportedTimezone } = changes;
  const { timings, eventStartAt, addUntimed, applyTimingEdit } = timing;
  return (
    <div hidden={activeStep !== "Lineup"} data-step="Lineup">
      <section className="grid gap-4">
        <h2 className="text-xl font-semibold">Lineup</h2>
        {onSource ? (
          <EventIntakeSuggestions
            fields={fields}
            onAccept={acceptSuggestion}
            importedTimezone={canChooseImportedTimezone}
            onChooseTimezone={() => reveal("Details", '[aria-label="Source time zone"]')}
            onChooseDate={() =>
              reveal(
                "Details",
                '[aria-label="Accept Date"]:not(:disabled), [data-step="Details"] input[type="date"], [name="Starts"]',
              )
            }
            lineup
          />
        ) : null}
        {!timings.length ? (
          <EventLineupSetup
            onAddPerformer={() => addUntimed(0)}
            onGenerate={(count, durationMinutes) =>
              applyTimingEdit(
                generateLineupTimings({
                  startAt: eventStartAt ?? 0,
                  count,
                  durationMinutes,
                  keys: Array.from({ length: count }, () => crypto.randomUUID()),
                }),
              )
            }
          />
        ) : (
          <InsertSlot timing={timing} index={0} />
        )}
        {(fields.lineup ?? []).map((row, index) => (
          <IntakeSlot key={row.clientKey} row={row} index={index} state={state} timing={timing} />
        ))}
        {timings.length ? <EventLineupReset onConfirm={() => set("lineup", [])} /> : null}
        {endConflict}
      </section>
    </div>
  );
}
