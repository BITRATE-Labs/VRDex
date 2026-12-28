import type { FormEvent } from "react";
import { api } from "@convex-generated-api";
import type { FunctionReturnType } from "convex/server";
import { type EventEditorStep } from "./event-editor-steps";
import { seriesCreateArgs } from "@/lib/event-series-editor";
import { type LineupPerformer } from "./event-performer-field";
import { isUnavailableStreamError, eventEditorErrorMessage, stringField } from "./event-editor-model";
import { type EventEditorState } from "./use-event-editor-state";
import { type EditorDisplay } from "./event-editor-schedule";
import { submissionStart, submissionPayload, eventUpdateArgs } from "./event-editor-payload";

type SubmittedEvent =
  | FunctionReturnType<typeof api.events.updateCommunityEvent>
  | FunctionReturnType<typeof api.events.createCommunityEvent>;

type RevealField = (field: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | HTMLButtonElement) => void;

function invalidSubmission(
  editor: EventEditorState,
  form: HTMLFormElement,
  intent: string,
  revealField: RevealField,
) {
  const { slotRows } = editor.lineup;
  const { setStatus } = editor.persistence;
  const invalidStart = slotRows.length ? form.querySelector<HTMLInputElement>('[name="startAt"]:invalid') : null;
  const pending = form.querySelector<HTMLInputElement>('input[data-pending-event-input="true"]');
  const invalid =
    invalidStart ??
    pending ??
    form.querySelector<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(
      "input:invalid, select:invalid, textarea:invalid",
    );
  if (
    invalid &&
    (intent === "publish" ||
      invalid === invalidStart ||
      invalid.dataset.timePending === "true" ||
      invalid.dataset.pendingEventInput === "true")
  ) {
    if (invalid.dataset.timePending === "true") setStatus({ kind: "error", message: invalid.validationMessage });
    revealField(invalid);
    return true;
  }
  return false;
}

function submittedIdentities(editor: EventEditorState) {
  const { worldEditRevisionRef } = editor.details;
  const { untimedRows, slotRows, lineupEditRevisionRef } = editor.lineup;
  const submittedSlotKeys = slotRows.map((row) => row.id);
  const submittedCredits = new Map([
    ...slotRows.map((row) => [row.id, row.performers] as const),
    ...untimedRows.map((row) => [row.clientKey, row.performers] as const),
  ]);
  const submittedLineupRevision = lineupEditRevisionRef.current;
  const submittedWorldRevision = worldEditRevisionRef.current;
  return { submittedSlotKeys, submittedCredits, submittedWorldRevision, submittedLineupRevision };
}

type SubmittedIdentities = ReturnType<typeof submittedIdentities>;

function applyStoredAssociations(
  editor: EventEditorState,
  result: SubmittedEvent,
  { submittedSlotKeys, submittedWorldRevision }: SubmittedIdentities,
) {
  const { worldEdited, setWorldEdited, worldEditRevisionRef, setEditableWorld } = editor.details;
  const { setSlotRows } = editor.lineup;
  const { setCurrentSlug, setAssociationSnapshot } = editor.persistence;
  setCurrentSlug(result.slug);
  if ("storedSlotAssociations" in result && result.storedSlotAssociations) {
    const storedIdsBySubmittedKey = new Map(
      result.storedSlotAssociations.map((item) => [submittedSlotKeys[item.position], item.slotId]),
    );
    setSlotRows((rows) => rows.map((row) => ({ ...row, id: storedIdsBySubmittedKey.get(row.id) ?? row.id })));
  }
  if ("preservedParticipantAssociationIds" in result) {
    if (worldEdited) setEditableWorld(result.editableWorldAssociation ?? undefined);
    if (worldEditRevisionRef.current === submittedWorldRevision) setWorldEdited(false);
    setAssociationSnapshot({
      preservedParticipantAssociationIds: result.preservedParticipantAssociationIds,
      preservedSlotAssociationIds: result.preservedSlotAssociationIds,
      preservedWorldAssociationIds: result.preservedWorldAssociationIds,
    });
  }
}

function applySavedCredits(
  editor: EventEditorState,
  result: SubmittedEvent,
  { submittedCredits }: SubmittedIdentities,
) {
  const { setUntimedRows, setSlotRows } = editor.lineup;
  if (result.savedCreditKeys) {
    const keysByRow = new Map(result.savedCreditKeys.map((row) => [row.clientKey, row.creditKeys]));
    function hydrate<T extends { performers?: LineupPerformer[] }>(row: T, key: string): T {
      const submitted = submittedCredits.get(key);
      const keys = keysByRow.get(key);
      if (!row.performers || !submitted || !keys || submitted.length !== keys.length) return row;
      // Reconcile only identities from the submitted snapshot. Names and order may have changed while saving.
      const creditIdentity = (person: LineupPerformer) => person.editorKey ?? person.previousCreditKey ?? person;
      const savedByIdentity = new Map(submitted.map((person, index) => [creditIdentity(person), keys[index]]));
      return {
        ...row,
        performers: row.performers.map((person) => {
          const saved = savedByIdentity.get(creditIdentity(person));
          return saved === undefined ? person : { ...person, previousCreditKey: saved };
        }),
      };
    }
    setSlotRows((rows) => rows.map((row) => hydrate(row, row.id)));
    setUntimedRows((rows) => rows.map((row) => hydrate(row, row.clientKey)));
  }
}

function submissionSucceeded(
  editor: EventEditorState,
  result: SubmittedEvent,
  intent: string,
  submittedSnapshot: string,
) {
  const { communitySlug } = editor.inputs;
  const { setReturnPath } = editor.navigation;
  const { setStatus, startTransition, setPersisted } = editor.persistence;
  setPersisted(submittedSnapshot);
  if (intent === "publish") setReturnPath(result.eventPath ?? `/${communitySlug}/events/${result.slug}`);
  startTransition(() =>
    setStatus({
      kind: "success",
      result: {
        ...result,
        eventPath:
          intent === "publish"
            ? `/${communitySlug}/events/${result.slug}`
            : `/${communitySlug}/events/${result.slug}/edit`,
      },
    }),
  );
}

function errorSelector(message: string, timeErrorField: "start" | "end") {
  if (message.startsWith("Slot offset minutes")) return "[data-slot-offset]";
  if (message.startsWith("Slot duration minutes")) return "[data-slot-duration]";
  if (message === "Time zone must be a valid IANA time zone.") return 'button[aria-label="Time zone"]';
  if (message === "Local time does not exist in this timezone.")
    return `[name="${timeErrorField === "end" ? "endAt" : "startAt"}"]`;
  if (message === "Ambiguous local time requires an earlier or later occurrence.")
    return `[aria-label="${timeErrorField === "end" ? "End" : "Start"} occurrence"]`;
  if (message === "Event end time must be after the start time.") return '[name="endAt"]';
}

function submissionFailed(
  editor: EventEditorState,
  form: HTMLFormElement,
  revealField: RevealField,
  error: unknown,
  timeErrorField: "start" | "end",
) {
  const { setActiveStep } = editor.navigation;
  const { slotRows } = editor.lineup;
  const { setStatus, startTransition } = editor.persistence;
  const message = eventEditorErrorMessage(error);
  const selector = errorSelector(message, timeErrorField);
  const field = selector
    ? form.querySelector<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>(selector)
    : null;
  if (field) revealField(field);
  if (isUnavailableStreamError(error)) setActiveStep("Lineup");
  startTransition(() =>
    setStatus({
      kind: "error",
      message,
      // The backend identifies the selection category, not an individual row.
      streamSelections: isUnavailableStreamError(error)
        ? Object.fromEntries(
            slotRows.filter((row) => row.selectedStreamId).map((row) => [row.id, row.selectedStreamId!]),
          )
        : undefined,
    }),
  );
}

function confirmSubmission(
  editor: EventEditorState,
  form: HTMLFormElement,
  intent: string,
  revealField: RevealField,
  endConflict: EditorDisplay["runningOrder"]["endConflict"],
) {
  const { event } = editor.inputs;
  const { activeStep, setActiveStep, formRef } = editor.navigation;
  const { isPublished } = editor.persistence;
  if (intent === "continue" || (!intent && activeStep !== "Review")) {
    setActiveStep(activeStep === "Details" ? "Lineup" : "Review");
    return false;
  }
  if (invalidSubmission(editor, form, intent, revealField)) return false;
  if (endConflict) {
    setActiveStep("Lineup");
    requestAnimationFrame(() =>
      formRef.current
        ?.querySelector<HTMLElement>("[data-lineup-conflict] button, [data-lineup-row] input")
        ?.focus(),
    );
    return false;
  }

  if (event !== undefined && isPublished && intent === "draft" && !window.confirm("Unpublish and save draft")) {
    return false;
  }
  return true;
}

function reconcileSubmission(
  editor: EventEditorState,
  intent: string,
  result: SubmittedEvent,
  identities: SubmittedIdentities,
  { payload }: ReturnType<typeof submissionPayload>,
) {
  const { savedLineupRevisionRef, savedLineupStartAtRef } = editor.lineup;
  const { setIsPublished, savedEventVersionRef } = editor.persistence;
  if (intent === "publish" || intent === "draft") {
    setIsPublished(intent === "publish");
  }
  applyStoredAssociations(editor, result, identities);
  if ("updatedAt" in result && typeof result.updatedAt === "number")
    savedEventVersionRef.current = result.updatedAt;
  applySavedCredits(editor, result, identities);
  if (payload.lineup) {
    savedLineupRevisionRef.current = identities.submittedLineupRevision;
    savedLineupStartAtRef.current = payload.startAt;
  }
}

export function editorSubmission(
  editor: EventEditorState,
  endConflict: EditorDisplay["runningOrder"]["endConflict"],
) {
  const { event } = editor.inputs;
  const { setActiveStep } = editor.navigation;
  const { repeat, recurringEnabled, repeatGate, createSeries } = editor.series;
  const { convex, createEvent, updateEvent, currentSlug, status, setStatus, savedEventVersionRef, snapshot } =
    editor.persistence;
  return async function onSubmit(submitEvent: FormEvent<HTMLFormElement>) {
    submitEvent.preventDefault();
    if (status.kind === "submitting") return;

    const form = submitEvent.currentTarget;
    const formData = new FormData(form, (submitEvent.nativeEvent as SubmitEvent).submitter);
    const intent = stringField(formData.get("intent"));

    function revealField(field: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | HTMLButtonElement) {
      const panel = field.closest<HTMLElement>("[data-editor-step]");
      if (panel) setActiveStep(panel.dataset.editorStep as EventEditorStep);
      for (let parent = field.parentElement; parent && parent !== form; parent = parent.parentElement) {
        if (parent instanceof HTMLDetailsElement) parent.open = true;
      }
      requestAnimationFrame(() => {
        field.focus();
        field.reportValidity();
      });
    }
    if (!confirmSubmission(editor, form, intent, revealField, endConflict)) return;

    setStatus({ kind: "submitting" });
    let timeErrorField: "start" | "end" = "start";
    try {
      const submittedSnapshot = snapshot;
      const start = submissionStart(editor);
      timeErrorField = "end";
      const data = submissionPayload(editor, start);
      const { payload } = data;
      const { startAt } = start;
      const identities = submittedIdentities(editor);
      // A retained creation has no loaded edit-page snapshot. Read its scoped
      // association IDs before the next update without replacing newer fields.
      const retainedEvent =
        currentSlug && !event
          ? await convex.query(api.events.getEditableBySlug, { slug: currentSlug })
          : undefined;
      if (currentSlug && !event && !retainedEvent)
        throw new Error("You do not have permission to update this event.");
      const result = currentSlug
        ? await updateEvent(eventUpdateArgs(editor, intent, retainedEvent, data))
        : await createEvent({ ...payload, startAt: startAt!, published: intent === "publish" });

      reconcileSubmission(editor, intent, result, identities, data);
      // The flag query is skipped in demoMode, so a demo save never creates a series.
      const seriesArgs = seriesCreateArgs({
        ...repeatGate,
        intent,
        eventSlug: result.slug,
        repeat,
        enabled: recurringEnabled === true,
      });
      if (seriesArgs) {
        const series = await createSeries(seriesArgs);
        if (savedEventVersionRef.current === series.previousUpdatedAt)
          savedEventVersionRef.current = series.updatedAt;
      }
      submissionSucceeded(editor, result, intent, submittedSnapshot);
    } catch (error) {
      submissionFailed(editor, form, revealField, error, timeErrorField);
    }
  };
}
