import { IntakeTime } from "./event-intake-form";
import { EventTimezonePicker } from "../_components/event-timezone-picker";
import { selectEventLocalTime } from "../../../../../packages/api-contracts/src/event-intake";
import type { ReactNode } from "react";
import type { Id } from "../../../../../convex/_generated/dataModel";
import { Field, FieldText, Input, Textarea } from "@/components/ui/field";
import { EventMediaLinksField } from "./event-media-fields";
import { EditorSection } from "./event-editor-steps";
import { EventSeriesNote, RepeatControl } from "./event-series-controls";
import { EventLocationField } from "./event-location-field";
import { EventCommunitySummary } from "./event-editor-preview";
import { type EventEditorState } from "./use-event-editor-state";
import { eventClockEditing, type EditorSectionProps } from "./event-editor-schedule";

export function EditorDisclosure({ children, title }: { children: ReactNode; title: string }) {
  return (
    <details className="group border-b border-border pb-6">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-4 py-2 text-xl font-semibold tracking-[-0.02em] marker:hidden">
        {title}
        <span aria-hidden="true" className="text-muted transition group-open:rotate-45">
          +
        </span>
      </summary>
      <div className="mt-5 grid gap-5 rounded-panel border border-border bg-surface px-4 py-5 sm:px-6 sm:py-6">
        {children}
      </div>
    </details>
  );
}

function EndTimeFields({ editor, display }: EditorSectionProps) {
  const {
    eventDate,
    setEndLocal,
    setEndOccurrence,
    endOpen,
    setEndOpen,
    setEndEdited,
    timezone,
    timezoneAuthoredRef,
    editingTimezone,
    setDoorsAtOverride,
    doorsOpen,
    setDoorsOpen,
    setDoorsOpenMinutes,
    setEndAtOverride,
  } = editor.schedule;
  const { displayedEndLocal, displayedEndOccurrence, doorsLocal, doorsOccurrence } = display.clock;
  const { authorTimezone } = eventClockEditing(editor, display.clock);
  return (
    <div className={`flex flex-wrap items-start gap-x-5 gap-y-3 ${endOpen || doorsOpen ? "" : "pt-1 sm:pt-7"}`}>
      <details
        className={`relative min-w-0 ${endOpen ? "w-full" : "w-fit"}`}
        open={endOpen}
        onToggle={(change) => setEndOpen(change.currentTarget.open)}
      >
        <summary
          className={`cursor-pointer font-medium ${endOpen ? "absolute right-0 top-0 text-xs" : "text-sm"}`}
        >
          Add end time
        </summary>
        <IntakeTime
          label="Ends (optional)"
          name="endAt"
          occurrenceLabel="End occurrence"
          eventStart
          date={displayedEndLocal.slice(0, 10) || eventDate}
          value={
            displayedEndLocal
              ? {
                  time: displayedEndLocal.slice(11),
                  ...(displayedEndOccurrence ? { occurrence: displayedEndOccurrence } : {}),
                }
              : null
          }
          timezone={timezone || editingTimezone}
          displayTimezone={editingTimezone}
          onChange={(change) => {
            timezoneAuthoredRef.current = true;
            if (change.local) authorTimezone();
            setEndAtOverride(undefined);
            setEndLocal(change.local ? `${change.eventDate}T${change.local.time}` : "");
            setEndOccurrence(change.local?.occurrence ?? "");
            setEndEdited(true);
          }}
        />
      </details>
      <details
        className={`relative min-w-0 ${doorsOpen ? "w-full" : "w-fit"}`}
        open={doorsOpen}
        onToggle={(change) => setDoorsOpen(change.currentTarget.open)}
      >
        <summary
          className={`cursor-pointer font-medium ${doorsOpen ? "absolute right-0 top-0 text-xs" : "text-sm"}`}
        >
          Add doors-open time
        </summary>
        <IntakeTime
          label="Doors open"
          eventStart
          date={doorsLocal.slice(0, 10) || eventDate}
          value={
            doorsLocal
              ? { time: doorsLocal.slice(11), ...(doorsOccurrence ? { occurrence: doorsOccurrence } : {}) }
              : null
          }
          timezone={timezone || editingTimezone}
          displayTimezone={editingTimezone}
          onChange={(change) => {
            timezoneAuthoredRef.current = true;
            setDoorsAtOverride(
              change.local && change.eventDate
                ? selectEventLocalTime(change.eventDate, change.local, authorTimezone())
                : null,
            );
            setDoorsOpenMinutes("");
          }}
        />
      </details>
    </div>
  );
}

function EventTiming({ editor, display }: EditorSectionProps) {
  const { savedTimezonePreference } = editor.inputs;
  const { repeat, setRepeat, repeatAvailable } = editor.series;
  const { eventDate, setEventDate, timeTba, timezone, timezoneAuthoredRef, editingTimezone, requiresStart } =
    editor.schedule;
  const { previewStart, startClockLocal, startClockOccurrence } = display.clock;
  const { changeStart, changeTimezone } = eventClockEditing(editor, display.clock);
  const startControl = (
    <div className="grid gap-2">
      <IntakeTime
        label="Starts"
        name="startAt"
        occurrenceLabel="Start occurrence"
        required={requiresStart}
        eventStart
        date={startClockLocal.slice(0, 10) || eventDate}
        value={
          startClockLocal
            ? {
                time: startClockLocal.slice(11),
                ...(startClockOccurrence ? { occurrence: startClockOccurrence } : {}),
              }
            : null
        }
        timezone={timezone || editingTimezone}
        displayTimezone={editingTimezone}
        onChange={(change) =>
          changeStart(
            change.local ? `${change.eventDate}T${change.local.time}` : "",
            change.local?.occurrence ?? "",
          )
        }
      />
      <EventTimezonePicker
        name="editingTimezone"
        value={editingTimezone}
        date={eventDate || null}
        instant={previewStart}
        preferredValue={savedTimezonePreference}
        onChange={changeTimezone}
      />
    </div>
  );
  return (
    <EditorSection title="Timing">
      <div className="grid items-start gap-4 sm:grid-cols-2">
        {timeTba ? (
          <div className="grid gap-3">
            <Field>
              Date
              <Input
                type="date"
                required
                value={eventDate}
                onChange={(change) => {
                  timezoneAuthoredRef.current = true;
                  setEventDate(change.target.value);
                }}
              />
            </Field>
            <details>
              <summary className="cursor-pointer text-sm font-medium">Add start time</summary>
              <div className="mt-3">{startControl}</div>
            </details>
          </div>
        ) : (
          startControl
        )}
        {!timeTba ? <EndTimeFields editor={editor} display={display} /> : null}
      </div>
      {repeatAvailable ? <RepeatControl min={eventDate} value={repeat} onChange={setRepeat} /> : null}
    </EditorSection>
  );
}

function EditorSource({ editor }: { editor: EventEditorState }) {
  const { authoredInput } = editor.details;
  const { mediaLinksText, setMediaLinksText } = editor.media;
  return (
    <EditorDisclosure title="Source">
      <div className="grid gap-4 sm:grid-cols-3">
        <Field className="sm:col-span-1">
          Source label
          <Input {...authoredInput("sourceLabel")} name="sourceLabel" placeholder="Community event listing" />
        </Field>
        <Field className="sm:col-span-1">
          Announcement link
          <Input {...authoredInput("sourceUrl")} name="sourceUrl" placeholder="https://..." />
        </Field>
        <Field className="sm:col-span-1">
          Poster image URL
          <Input {...authoredInput("posterImageUrl")} name="posterImageUrl" placeholder="https://..." />
        </Field>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field>
          Banner image URL
          <Input {...authoredInput("bannerImageUrl")} name="bannerImageUrl" placeholder="https://..." />
          <FieldText>Wide event-page hero image. Falls back to the poster image.</FieldText>
        </Field>
        <Field>
          Thumbnail image URL
          <Input {...authoredInput("thumbnailImageUrl")} name="thumbnailImageUrl" placeholder="https://..." />
          <FieldText>Compact event-card image. Falls back to the poster or banner image.</FieldText>
        </Field>
      </div>

      <EventMediaLinksField value={mediaLinksText} onChange={setMediaLinksText} />
    </EditorDisclosure>
  );
}

export function EditorDetails({ editor, display }: EditorSectionProps) {
  const { communitySlug, demoMode, event } = editor.inputs;
  const { router, activeStep, requestLeave } = editor.navigation;
  const {
    community,
    world,
    location,
    setLocation,
    setSelectedWorld,
    setWorldEdited,
    worldEditRevisionRef,
    authoredInput,
  } = editor.details;
  const { seriesActions, resetOverride } = editor.series;
  const { timezone } = editor.schedule;
  const { currentSlug, savedEventVersionRef } = editor.persistence;
  // A reset remounts this form with the night's new values (EventEditorPage keys it on overrides), so it counts as leaving.
  async function onResetOverride(fields: string[]) {
    if (!requestLeave(() => {}) || demoMode) return;
    for (const field of fields) {
      const result = await resetOverride({ eventId: event!.id as Id<"events">, field });
      if (savedEventVersionRef.current === result.previousUpdatedAt)
        savedEventVersionRef.current = result.updatedAt;
    }
    router.refresh();
  }

  return (
    <div hidden={activeStep !== "Details"} data-editor-step="Details" className="space-y-8">
      {seriesActions ? (
        <EventSeriesNote
          communitySlug={communitySlug}
          editSeries={seriesActions.editSeries}
          eventSlug={currentSlug!}
          overrides={seriesActions.overrides}
          onReset={onResetOverride}
        />
      ) : null}
      <EditorSection title="Details">
        <Field>
          Event title
          <Input {...authoredInput("title")} name="title" placeholder="Afterglow Harbor Sessions" required />
        </Field>

        <Field>
          Description
          <Textarea
            aria-label="Description"
            rows={5}
            className="min-h-36"
            {...authoredInput("summary")}
            name="summary"
          />
        </Field>
        <EventCommunitySummary community={community} />
        <EventLocationField
          {...location}
          selectedWorld={world}
          onWorldPresentation={setSelectedWorld}
          onChange={(next) => {
            if (next.worldSlug !== location.worldSlug) {
              worldEditRevisionRef.current += 1;
              setWorldEdited(true);
            }
            setLocation(next);
          }}
        />

        <details className="group rounded-control border border-border bg-surface px-4 py-3">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-4 font-medium marker:hidden">
            Private notes
            <span aria-hidden="true" className="text-muted transition group-open:rotate-45">
              +
            </span>
          </summary>
          <Textarea
            aria-label="Private notes"
            className="mt-4 min-h-24"
            {...authoredInput("notes")}
            name="notes"
          />
        </details>
      </EditorSection>

      <input type="hidden" name="timezone" value={timezone} />
      <EventTiming editor={editor} display={display} />
      <EditorSource editor={editor} />
    </div>
  );
}
