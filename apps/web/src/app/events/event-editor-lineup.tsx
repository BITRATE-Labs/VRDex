import type { EventEditorState } from "./use-event-editor-state";
import { CopyLineup } from "./copy-lineup";
import { SlotBroadcastInputSelect } from "./slot-broadcast-input-select";
import type { BroadcastInputRef, BroadcastInputChoice } from "../../../../../convex/_eventBroadcastSources";
import { formatLineupTimeRange } from "@/lib/calendar/event-lineup-display";
import { LinkExistingSlotPerformer } from "./link-existing-slot-performer";
import { Fragment } from "react";
import { useQuery } from "convex/react";
import { api } from "@convex-generated-api";
import { Card } from "@/components/ui/card";
import { Field, Input, Select } from "@/components/ui/field";
import { formatZonedDateTimeInput } from "@/lib/calendar/zoned-date-time";
import {
  changeStaffSlotOffset,
  timeUntimedLineupRow,
  type UntimedFormRow,
  type SlotFormRow,
} from "@/lib/calendar/event-lineup-adapters";
import {
  changeLineupDuration,
  generateLineupTimings,
  removeLineupSlot,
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
  EventLineupConflict,
} from "./event-lineup-controls";
import { EditorSection } from "./event-editor-steps";
import { lineupPerformerLabel } from "@/lib/calendar/lineup-billing";
import { EventPerformerField, LineupPerformerFields, type LineupPerformer } from "./event-performer-field";
import { eventTargetValue, storedTimeOccurrence } from "./event-editor-model";
import { type EditorSectionProps } from "./event-editor-schedule";

// Keep native selects within a narrow column even when their options have long labels in WebKit.
const lineupCardClassName = "grid min-w-0 scroll-mt-20 grid-cols-1 gap-3 px-[min(1rem,16px)] [overflow-wrap:anywhere] [&_select]:truncate [&_select]:pl-[min(0.875rem,14px)] [&_select]:pr-[min(2.5rem,40px)]";

function sharedFeedChange(personSlug: string) {
  return {
    personSlug,
    feedPersonEdited: true,
    selectedStreamId: undefined,
    streamChoices: undefined,
    broadcastInput: null,
    broadcastInputChoices: undefined,
  };
}

function sharedBillingChange(row: { personSlug: string }, people: LineupPerformer[]) {
  const tracked = people.map((person) =>
    person.editorKey || person.previousCreditKey ? person : { ...person, editorKey: crypto.randomUUID() },
  );
  return {
    performers: tracked,
    ...(row.personSlug && !people.some((person) => person.personSlug === row.personSlug)
      ? sharedFeedChange("")
      : {}),
  };
}

function SharedFeedPerson({
  people,
  value,
  edited,
  onChange,
}: {
  people: LineupPerformer[];
  value: string;
  edited?: boolean;
  onChange(slug: string): void;
}) {
  const linked = [
    ...new Map(
      people.flatMap((person) => (person.personSlug ? [[person.personSlug, person] as const] : [])),
    ).values(),
  ];
  if (!people.length && !value) return null;
  return (
    <Field>
      Feed from
      <Select
        value={value || (edited ? "" : ":keep-current")}
        onChange={(event) => onChange(event.target.value)}
      >
        {!value && !edited ? (
          <option value=":keep-current" disabled>
            No change
          </option>
        ) : null}
        <option value="">Choose in Broadcast</option>
        {linked.map((person) => (
          <option key={person.personSlug} value={person.personSlug}>
            {person.label}
          </option>
        ))}
      </Select>
    </Field>
  );
}

function SlotBroadcastInput({
  personSlug,
  value,
  choices,
  onChange,
}: {
  personSlug: string;
  value: BroadcastInputRef | null | undefined;
  choices?: BroadcastInputChoice[];
  onChange: (value: BroadcastInputRef | null) => void;
}) {
  const slug = personSlug.trim();
  const currentChoices = useQuery(
    api.events.getPersonBroadcastInputChoices,
    /^[a-z0-9-]{1,64}$/.test(slug) ? { personSlug: slug } : "skip",
  );
  return (
    <SlotBroadcastInputSelect
      value={value}
      choices={slug ? (currentChoices ?? choices ?? []) : []}
      onChange={onChange}
    />
  );
}

function SlotStreamSelect({
  row,
  invalid,
  onChange,
}: {
  row: SlotFormRow;
  invalid?: boolean;
  onChange: (value: string) => void;
}) {
  const slug = row.personSlug.trim();
  const currentChoices = useQuery(
    api.events.getPersonStreamChoices,
    /^[a-z0-9-]{1,64}$/.test(slug) ? { slug } : "skip",
  );
  const choices = slug ? (currentChoices ?? row.streamChoices ?? []) : [];
  const unavailable = Boolean(
    row.selectedStreamId && !choices.some((choice) => choice.streamId === row.selectedStreamId),
  );
  return (
    <Field className="text-xs text-muted">
      Stream
      <Select
        aria-label="Stream"
        aria-invalid={invalid || undefined}
        className={invalid ? "border-danger" : undefined}
        onChange={(event) => onChange(event.currentTarget.value)}
        value={row.selectedStreamId ?? ""}
      >
        <option value="">
          {choices.length === 1
            ? `Automatic: ${choices[0]!.streamId}`
            : choices.length === 0
              ? "Unavailable"
              : "Select stream"}
        </option>
        {unavailable ? (
          <option value={row.selectedStreamId}>{row.selectedStreamId} (Unavailable)</option>
        ) : null}
        {choices.length > 1 || row.selectedStreamId
          ? choices.map((choice) => (
              <option key={choice.streamId} value={choice.streamId}>
                {choice.streamId}
              </option>
            ))
          : null}
      </Select>
    </Field>
  );
}

function SlotBilling({ editor, slot }: { editor: EventEditorState; slot: SlotFormRow }) {
  const { performers, updateSlotRows } = editor.lineup;
  return (
    <LineupPerformerFields
      rowKey={slot.id}
      people={slot.performers}
      initial={{
        label: /^Session [0-9]+$/.test(slot.displayLabel)
          ? (performers.person(slot.personSlug)?.title ?? (slot.previousCreditKey ? slot.displayLabel : ""))
          : slot.displayLabel,
        personSlug: slot.personSlug || undefined,
        previousCreditKey: slot.previousCreditKey,
      }}
      editor={performers}
      onChange={(people) => {
        updateSlotRows((rows) =>
          rows.map((row) =>
            row.id === slot.id
              ? { ...row, ...sharedBillingChange(row, people), displayLabel: lineupPerformerLabel(people) }
              : row,
          ),
        );
      }}
    >
      <EventPerformerField
        value={performers.value({ key: slot.id, label: slot.displayLabel, personSlug: slot.personSlug })}
        selectedPerson={performers.person(slot.personSlug)}
        onResolve={performers.resolve}
        onChange={(value) => {
          const next = performers.change(
            { key: slot.id, label: slot.displayLabel, personSlug: slot.personSlug },
            value,
          );
          updateSlotRows((rows) =>
            rows.map((row) =>
              row.id === slot.id
                ? {
                    ...row,
                    displayLabel: next.label,
                    personSlug: next.personSlug,
                    ...(row.personSlug === next.personSlug
                      ? {}
                      : {
                          selectedStreamId: undefined,
                          streamChoices: undefined,
                          broadcastInput: null,
                          broadcastInputChoices: undefined,
                        }),
                  }
                : row,
            ),
          );
        }}
      />
    </LineupPerformerFields>
  );
}

function SlotFeeds({ editor, slot }: { editor: EventEditorState; slot: SlotFormRow }) {
  const { event } = editor.inputs;
  const { dirty } = editor.navigation;
  const { updateSlotRows } = editor.lineup;
  const { watchSurfaceEnabled, watchMode } = editor.media;
  const { currentSlug, status } = editor.persistence;
  return (
    <>
      {!slot.performers && !dirty && currentSlug && !slot.personSlug && slot.displayLabel
        ? (() => {
            const stored = event?.slots.find((row) => (row.clientKey ?? row.playbackKey) === slot.id);
            return stored?.playbackKey ? (
              <LinkExistingSlotPerformer
                currentSlug={currentSlug}
                slotKey={stored.playbackKey}
                label={slot.displayLabel}
              />
            ) : null;
          })()
        : null}
      {slot.performers ? (
        <SharedFeedPerson
          people={slot.performers}
          value={slot.personSlug}
          edited={slot.feedPersonEdited}
          onChange={(slug) =>
            updateSlotRows((rows) =>
              rows.map((row) => (row.id === slot.id ? { ...row, ...sharedFeedChange(slug) } : row)),
            )
          }
        />
      ) : null}
      <SlotBroadcastInput
        personSlug={slot.personSlug}
        value={slot.broadcastInput}
        choices={slot.broadcastInputChoices}
        onChange={(value) =>
          updateSlotRows((rows) =>
            rows.map((row) => (row.id === slot.id ? { ...row, broadcastInput: value } : row)),
          )
        }
      />
      {(watchMode === "performer_sequence" || !watchSurfaceEnabled) &&
      (slot.personSlug.trim() || slot.selectedStreamId) ? (
        <SlotStreamSelect
          row={slot}
          invalid={
            status.kind === "error" &&
            Boolean(slot.selectedStreamId) &&
            status.streamSelections?.[slot.id] === slot.selectedStreamId
          }
          onChange={(value) =>
            updateSlotRows((rows) =>
              rows.map((row) => (row.id === slot.id ? { ...row, selectedStreamId: value || undefined } : row)),
            )
          }
        />
      ) : null}
    </>
  );
}

function SlotDetails({
  editor,
  display,
  slot,
  duration,
}: EditorSectionProps & { slot: SlotFormRow; duration?: number }) {
  const { timeTba } = editor.schedule;
  const { updateSlotRows } = editor.lineup;
  const { previewStart } = display.clock;
  const { timings, applyTimingEdit } = display.runningOrder;
  return (
    <details className="group border-t border-border pt-3">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-4 text-sm font-medium marker:hidden">
        Details
        <span aria-hidden="true" className="text-muted transition group-open:rotate-45">
          +
        </span>
      </summary>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        {!timeTba ? (
          <>
            <Field>
              Slot offset minutes
              <Input
                data-slot-offset
                inputMode="numeric"
                value={slot.offsetMinutes}
                onChange={(change) =>
                  updateSlotRows((rows) =>
                    rows.map((row) =>
                      row.id === slot.id
                        ? changeStaffSlotOffset(row, change.target.value, previewStart ?? NaN)
                        : row,
                    ),
                  )
                }
              />
            </Field>
            <EventSlotDuration
              detailed
              value={duration}
              unresolvedValue={slot.durationMinutes}
              onClear={() =>
                updateSlotRows((rows) =>
                  rows.map((row) =>
                    row.id === slot.id
                      ? { ...row, durationMinutes: "", endAtOverride: undefined, durationMsOverride: undefined }
                      : row,
                  ),
                )
              }
              onCommit={(minutes) =>
                duration === undefined
                  ? updateSlotRows((rows) =>
                      rows.map((row) =>
                        row.id === slot.id
                          ? {
                              ...row,
                              durationMinutes: String(minutes),
                              endAtOverride: undefined,
                              durationMsOverride: undefined,
                            }
                          : row,
                      ),
                    )
                  : applyTimingEdit(changeLineupDuration(timings, slot.id, minutes))
              }
            />
          </>
        ) : null}
        <Field className="text-xs text-muted">
          Role or style
          <Input
            onChange={(changeEvent) => {
              const value = eventTargetValue(changeEvent);
              updateSlotRows((rows) =>
                rows.map((row) => (row.id === slot.id ? { ...row, roleLabel: value } : row)),
              );
            }}
            value={slot.roleLabel}
          />
        </Field>
      </div>
    </details>
  );
}

function SlotCard({ editor, display, slot, index }: EditorSectionProps & { slot: SlotFormRow; index: number }) {
  const { timeTba, editingTimezone } = editor.schedule;
  const { previewStart, displayedStart } = display.clock;
  const { timings, applyTimingEdit } = display.runningOrder;
  const timing = timings[index];

  const duration = slotDurationMinutes(timing);

  const fractionalDuration = duration !== undefined && !Number.isInteger(duration);
  return (
    <>
      <EventSlotGap startAt={timing.startAt} previousEnd={timings[index - 1]?.endAt} />

      <Card data-lineup-row={slot.id} tabIndex={-1} className={lineupCardClassName} padding="sm" surface="dashed">
        <div
          className={
            fractionalDuration ? "grid gap-3" : "grid gap-3 sm:grid-cols-[minmax(0,1fr)_7rem] sm:items-end"
          }
        >
          <div className={fractionalDuration ? undefined : "sm:col-span-2"}>
            <h4 className="font-semibold">{slot.displayLabel || `Slot ${index + 1}`}</h4>
            <span className="text-xs text-muted">
              {timeTba
                ? "Untimed"
                : formatLineupTimeRange({
                    ...timing,
                    relative: previewStart === undefined,
                    timezone: editingTimezone,
                    eventDate: displayedStart.slice(0, 10),
                  })}
            </span>
          </div>
          <SlotBilling editor={editor} slot={slot} />
          {!timeTba ? (
            <EventSlotDuration
              value={duration}
              onCommit={(minutes) => applyTimingEdit(changeLineupDuration(timings, slot.id, minutes))}
            />
          ) : null}
        </div>
        <SlotFeeds editor={editor} slot={slot} />
        <SlotDetails editor={editor} display={display} slot={slot} duration={duration} />
        <EventSlotRemove
          label={slot.displayLabel}
          range={formatLineupTimeRange({
            ...timing,
            relative: previewStart === undefined,
            timezone: editingTimezone,
          })}
          onConfirm={() => applyTimingEdit(removeLineupSlot(timings, slot.id))}
        />
      </Card>
    </>
  );
}

function UntimedSlot({ editor, display, row }: EditorSectionProps & { row: UntimedFormRow }) {
  const { timeTba } = editor.schedule;
  const { performers, updateSlotRows, updateUntimedRows } = editor.lineup;
  const { previewStart } = display.clock;
  const { timings, applyTimingEdit } = display.runningOrder;
  return (
    <Card
      data-lineup-row={row.clientKey}
      key={row.clientKey}
      tabIndex={-1}
      className={lineupCardClassName}
      padding="sm"
      surface="dashed"
    >
      <LineupPerformerFields
        rowKey={row.clientKey}
        people={row.performers}
        initial={{
          label: row.performerLabel,
          personSlug: row.personSlug || undefined,
          previousCreditKey: row.previousCreditKey,
        }}
        editor={performers}
        onChange={(people) => {
          updateUntimedRows((rows) =>
            rows.map((item) =>
              item.clientKey === row.clientKey
                ? {
                    ...item,
                    ...sharedBillingChange(item, people),
                    performerLabel: lineupPerformerLabel(people),
                  }
                : item,
            ),
          );
        }}
      >
        <EventPerformerField
          value={performers.value({
            key: row.clientKey,
            label: row.performerLabel,
            personSlug: row.personSlug,
          })}
          selectedPerson={performers.person(row.personSlug)}
          onResolve={performers.resolve}
          onChange={(value) => {
            const next = performers.change(
              { key: row.clientKey, label: row.performerLabel, personSlug: row.personSlug },
              value,
            );
            updateUntimedRows((rows) =>
              rows.map((item) =>
                item.clientKey === row.clientKey
                  ? {
                      ...item,
                      performerLabel: next.label,
                      personSlug: next.personSlug,
                      ...(item.personSlug === next.personSlug
                        ? {}
                        : { broadcastInput: null, broadcastInputChoices: undefined }),
                    }
                  : item,
              ),
            );
          }}
        />
      </LineupPerformerFields>
      {row.performers ? (
        <SharedFeedPerson
          people={row.performers}
          value={row.personSlug}
          edited={row.feedPersonEdited}
          onChange={(slug) =>
            updateUntimedRows((rows) =>
              rows.map((item) =>
                item.clientKey === row.clientKey ? { ...item, ...sharedFeedChange(slug) } : item,
              ),
            )
          }
        />
      ) : null}
      <SlotBroadcastInput
        personSlug={row.personSlug}
        value={row.broadcastInput}
        choices={row.broadcastInputChoices}
        onChange={(value) =>
          updateUntimedRows((rows) =>
            rows.map((item) => (item.clientKey === row.clientKey ? { ...item, broadcastInput: value } : item)),
          )
        }
      />
      <Field>
        Role
        <Input
          value={row.roleLabel}
          onChange={(change) =>
            updateUntimedRows((rows) =>
              rows.map((item) =>
                item.clientKey === row.clientKey ? { ...item, roleLabel: change.target.value } : item,
              ),
            )
          }
        />
      </Field>
      {!timeTba ? (
        <details>
          <summary className="cursor-pointer text-sm font-medium">Details</summary>
          <Field className="mt-3">
            Slot offset minutes
            <Input
              inputMode="numeric"
              disabled={previewStart === undefined}
              onKeyDown={(change) => {
                if (change.key === "Enter") {
                  change.preventDefault();
                  change.currentTarget.blur();
                }
              }}
              onBlur={(change) => {
                const value = change.currentTarget.value;
                if (previewStart === undefined || !value.trim() || !Number.isInteger(Number(value))) return;
                updateSlotRows((rows) => [
                  ...rows,
                  timeUntimedLineupRow({ row, offsetMinutes: value, eventStartAt: previewStart }),
                ]);
                updateUntimedRows((rows) => rows.filter((item) => item.clientKey !== row.clientKey));
              }}
            />
          </Field>
        </details>
      ) : null}
      <EventSlotRemove
        label={row.performerLabel}
        onConfirm={() => applyTimingEdit(removeLineupSlot(timings, row.clientKey))}
      />
    </Card>
  );
}

export function EditorConflict({ editor, display }: EditorSectionProps) {
  const {
    setEndLocal,
    setEndOccurrence,
    setEndOpen,
    setEndEdited,
    timezone,
    editingTimezone,
    setEndAtOverride,
  } = editor.schedule;
  const { previewEndAt } = display.clock;
  const { endConflict } = display.runningOrder;
  const conflictNotice =
    endConflict && previewEndAt !== undefined ? (
      <EventLineupConflict
        {...endConflict}
        eventEndAt={previewEndAt}
        timezone={editingTimezone}
        onExtend={(endAt) => {
          setEndAtOverride(endAt);
          setEndLocal(formatZonedDateTimeInput(endAt, timezone || editingTimezone));
          setEndOccurrence(storedTimeOccurrence(endAt, timezone || editingTimezone));
          setEndEdited(true);
          setEndOpen(true);
        }}
      />
    ) : null;
  return conflictNotice;
}

function LineupCopyAction({ editor, display }: EditorSectionProps) {
  const { communitySlug, demoMode, event } = editor.inputs;
  const { isSubmitting, currentSlug, associationSnapshot } = editor.persistence;
  if (
    demoMode || isSubmitting || event?.lineup?.length || event?.slots.length ||
    associationSnapshot.preservedSlotAssociationIds.length ||
    associationSnapshot.preservedParticipantAssociationIds.length
  ) return null;

  const { formRef } = editor.navigation;
  const { timeTba, editingTimezone, setScheduleChanged } = editor.schedule;
  const { updateSlotRows, updateUntimedRows } = editor.lineup;
  return (
    <CopyLineup
      communitySlug={communitySlug}
      currentSlug={currentSlug}
      startAt={display.clock.previewStart}
      dateOnly={timeTba}
      timezone={editingTimezone}
      onAccept={({ slots, untimed }) => {
        updateSlotRows(() => slots);
        updateUntimedRows(() => untimed);
        setScheduleChanged(true);
        requestAnimationFrame(() => formRef.current?.querySelector<HTMLElement>('[data-lineup-row]')?.focus());
      }}
    />
  );
}

export function EditorLineup({ editor, display }: EditorSectionProps) {
  const { activeStep, formRef } = editor.navigation;
  const { timeTba, setTimeTba } = editor.schedule;
  const { untimedRows, slotRows, updateSlotRows, updateUntimedRows } = editor.lineup;
  const { previewStart } = display.clock;
  const { displayRows, timings, applyTimingEdit, addUntimed } = display.runningOrder;
  const insertion = (index: number) => (
    <EventLineupInsert
      index={index}
      allowUntimed
      atLimit={slotRows.length + untimedRows.length >= 80}
      disabled={timeTba || (index === 0 ? (previewStart ?? 0) : timings[index - 1]?.endAt) === undefined}
      onAddUntimed={addUntimed}
      onInsert={(index, durationMinutes) => {
        const { key, result } = newTimedLineupSlot(timings, index, durationMinutes, previewStart);
        applyTimingEdit(result);
        requestAnimationFrame(() =>
          formRef.current?.querySelector<HTMLElement>(`[data-lineup-row="${key}"] input`)?.focus(),
        );
      }}
    />
  );
  return (
    <div hidden={activeStep !== "Lineup"} data-editor-step="Lineup">
      <EditorSection title="Lineup">
        {displayRows.length === 0 ? (
          <EventLineupSetup
            onAddPerformer={() => addUntimed()}
            onGenerate={(count, durationMinutes) => {
              setTimeTba(false);
              applyTimingEdit(
                generateLineupTimings({
                  startAt: previewStart ?? 0,
                  count,
                  durationMinutes,
                  keys: Array.from({ length: count }, () => crypto.randomUUID()),
                }),
              );
            }}
          >
            <LineupCopyAction editor={editor} display={display} />
          </EventLineupSetup>
        ) : null}
        <div className="grid gap-3">
          {slotRows.length + untimedRows.length > 0 ? insertion(0) : null}
          {displayRows.map((item, index) => (
            <Fragment key={item.kind === "timed" ? item.row.id : item.row.clientKey}>
              {item.kind === "untimed" ? (
                <UntimedSlot editor={editor} display={display} row={item.row} />
              ) : (
                <SlotCard editor={editor} display={display} slot={item.row} index={index} />
              )}
              {insertion(index + 1)}
            </Fragment>
          ))}
        </div>
        {slotRows.length + untimedRows.length > 0 ? (
          <div className="flex flex-wrap gap-3">
            <EventLineupReset
              onConfirm={() => {
                updateSlotRows(() => []);
                updateUntimedRows(() => []);
              }}
            />
          </div>
        ) : null}
        <EditorConflict editor={editor} display={display} />
      </EditorSection>
    </div>
  );
}
