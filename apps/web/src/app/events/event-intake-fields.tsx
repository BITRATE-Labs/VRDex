import { authoredSnapshot, mergeSavedEventFields } from "@/lib/event-editor-persistence";
import { EventEditorPendingContext } from "./use-event-editor-leave-guard";
import { Upload } from "lucide-react";
import { EventIntakeDialog } from "./event-intake-dialog";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { EventIntakeSource } from "./event-intake-source";
import { EventEditorSteps, type EventEditorStep } from "./event-editor-steps";
import { EventEditorPreview } from "./event-editor-preview";
import { intakeLocalFromInstant } from "@/lib/calendar/event-lineup-adapters";
import { EventLineupConflict } from "./event-lineup-controls";
import { type IntakeFieldsProps, useEventIntakeState, type IntakeState } from "./use-event-intake-state";
import { intakeChanges, type IntakeChanges, intakeTimings } from "./event-intake-changes";
import { submitIntake } from "./event-intake-submit";
import { IntakeLineup } from "./event-intake-lineup";
import { IntakeDetails, IntakeReview } from "./event-intake-steps";

function SourceDialog({ state, changes }: { state: IntakeState; changes: IntakeChanges }) {
  const {
    props: { onSource, connectorDraft = false, initialArtworkSourceId },
    importOpen,
    setImportOpen,
    fields,
    setFields,
    setPersisted,
    busy,
    setBusy,
    pendingRef,
    revision,
    setMessage,
    message,
    setArtwork,
    finishExtraction,
  } = state;
  const { markTimezoneAuthored } = state.dates;
  const { receiveFields } = changes;
  return onSource ? (
    <EventIntakeDialog open={importOpen} onClose={() => setImportOpen(false)}>
      <fieldset>
        <EventIntakeSource
          keepImport={connectorDraft}
          fields={fields}
          revision={revision}
          onChange={receiveFields}
          onSaved={(submitted, saved) => {
            if (saved.timezone || saved.eventDate || saved.start) markTimezoneAuthored();
            setPersisted(authoredSnapshot(saved));
            setFields((current) =>
              mergeSavedEventFields(
                current,
                submitted,
                pendingRef.current
                  ? {
                      ...saved,
                      timezone: current.timezone,
                      eventDate: current.eventDate,
                      start: current.start,
                      end: current.end,
                      doors: current.doors,
                      lineup: current.lineup,
                    }
                  : saved,
              ),
            );
          }}
          action={onSource}
          busy={busy}
          setBusy={setBusy}
          setMessage={setMessage}
          initialArtworkSourceId={initialArtworkSourceId}
          onPreview={setArtwork}
          onExtract={finishExtraction}
        />
      </fieldset>
      {message ? (
        <Notice>
          <span role="status">{message}</span>
        </Notice>
      ) : null}
    </EventIntakeDialog>
  ) : null;
}

function IntakeFooter({ state, submit }: { state: IntakeState; submit: (publish: boolean) => Promise<void> }) {
  const {
    busy,
    steps,
    activeStep,
    setActiveStep,
    props: { onSave },
  } = state;
  return (
    <fieldset disabled={busy} className="flex flex-wrap items-center gap-3 border-t border-border pt-5">
      <span className="mr-auto text-sm text-muted">
        {steps.indexOf(activeStep) + 1} / {steps.length}
      </span>
      {activeStep !== steps[0] ? (
        <Button
          type="button"
          variant="secondary"
          onClick={() => setActiveStep(steps[steps.indexOf(activeStep) - 1])}
        >
          Back
        </Button>
      ) : null}
      {activeStep !== "Review" ? (
        <Button type="submit" formNoValidate variant="primary">
          Continue
        </Button>
      ) : null}
      {onSave ? (
        <Button type="button" disabled={busy} variant="secondary" onClick={() => void submit(false)}>
          Save draft
        </Button>
      ) : null}
    </fieldset>
  );
}

export function EventIntakeFieldsForm(props: IntakeFieldsProps) {
  const state = useEventIntakeState(props);
  const changes = intakeChanges(state);
  const timing = intakeTimings(state);
  const { conflict, eventEndAt } = timing;
  const {
    pendingInputs,
    form,
    dirty,
    fields,
    set,
    reveal,
    steps,
    activeStep,
    setActiveStep,
    setMessage,
    setImportOpen,
    performers,
    artwork,
    message,
    importOpen,
  } = state;
  const { editingTimezone, markTimezoneAuthored, setEndOpen } = state.dates;
  const { community, world } = state.identity;
  const { heading, onSource, sourceControls } = props;
  const submit = (publish: boolean) => submitIntake(state, timing, publish);
  const endConflict =
    conflict && eventEndAt !== undefined ? (
      <EventLineupConflict
        {...conflict}
        eventEndAt={eventEndAt}
        timezone={editingTimezone}
        onExtend={(endAt) => {
          try {
            set("end", intakeLocalFromInstant(fields, endAt));
          } catch {
            reveal("Details", '[name="Ends (optional)"]');
          }
        }}
      />
    ) : null;
  return (
    <EventEditorPendingContext.Provider value={pendingInputs.register}>
      <form
        ref={form}
        data-event-dirty={dirty}
        className="grid gap-6"
        onChangeCapture={(event) => {
          const target = event.target;
          if (target instanceof HTMLElement && target.closest("[data-intake-time]")) markTimezoneAuthored();
        }}
        onInvalidCapture={(event) => {
          event.preventDefault();
          const target = event.target as HTMLElement;
          if (target !== form.current?.querySelector("input:invalid, select:invalid, textarea:invalid")) return;
          const panel = target.closest<HTMLElement>("[data-step]");
          if (panel) {
            event.preventDefault();
            setActiveStep(panel.dataset.step as EventEditorStep);
            requestAnimationFrame(() => {
              const disclosure = target.closest("details");
              if (disclosure) {
                disclosure.open = true;
                setEndOpen(true);
              }
              if (target instanceof HTMLInputElement && target.validity.customError)
                setMessage(target.validationMessage);
              if (target instanceof HTMLInputElement && target.validationMessage.startsWith("Ambiguous")) {
                form.current?.querySelector<HTMLElement>(`[aria-label="${target.name} occurrence"]`)?.focus();
              } else target.focus();
            });
          }
        }}
        onSubmit={(event) => {
          event.preventDefault();
          if (activeStep === "Review") void submit(true);
          else setActiveStep(steps[steps.indexOf(activeStep) + 1]);
        }}
      >
        <EventEditorSteps
          heading={heading}
          actions={
            onSource ? (
              <Button
                type="button"
                variant="primary"
                className="min-h-11 gap-2"
                onClick={() => {
                  const invalid = form.current?.querySelector<HTMLInputElement>(
                    '[data-intake-time][aria-invalid="true"]',
                  );
                  if (invalid)
                    reveal(
                      invalid.closest('[data-step="Lineup"]') ? "Lineup" : "Details",
                      `[name="${invalid.name}"]`,
                    );
                  else setImportOpen(true);
                }}
              >
                <Upload aria-hidden="true" className="size-4" />
                Import poster or text
              </Button>
            ) : undefined
          }
          steps={steps}
          activeStep={activeStep}
          onSelect={setActiveStep}
          preview={
            <EventEditorPreview
              editingTimezone={editingTimezone}
              fields={{
                ...fields,
                lineup: fields.lineup?.map((row) => ({
                  ...row,
                  performerLabel: row.performerLabel || performers.person(row.personSlug)?.title,
                })),
              }}
              artwork={artwork}
              community={community}
              world={world}
            />
          }
        >
          {sourceControls}
          <fieldset className="grid min-w-0 gap-6">
            <IntakeDetails state={state} changes={changes} />
            <IntakeLineup state={state} changes={changes} timing={timing} endConflict={endConflict} />
            <IntakeReview state={state} timing={timing} endConflict={endConflict} />
          </fieldset>
        </EventEditorSteps>
        <IntakeFooter state={state} submit={submit} />
        {message && !importOpen ? (
          <Notice>
            <span role="status">{message}</span>
          </Notice>
        ) : null}
      </form>
      <SourceDialog state={state} changes={changes} />
    </EventEditorPendingContext.Provider>
  );
}
