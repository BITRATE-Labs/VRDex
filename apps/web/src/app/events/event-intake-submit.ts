import { authoredSnapshot } from "@/lib/event-editor-persistence";
import { ConvexError } from "convex/values";
import {
  selectEventLocalTime,
  type EventIntakePatch as EventIntakeFields,
  type EventIntakeLocalTime,
} from "../../../../../packages/api-contracts/src/event-intake";
import { type EventEditorStep } from "./event-editor-steps";
import { intakeLocalFromInstant } from "@/lib/calendar/event-lineup-adapters";
import { getLineupEndAt } from "@/lib/calendar/event-lineup-timing";
import { BACKEND_ERROR_COPY } from "@/lib/error-copy";
import { untimed, type IntakeState } from "./use-event-intake-state";
import { type IntakeTimings } from "./event-intake-changes";

function hasPendingInput({ form, setActiveStep, reveal }: IntakeState) {
  const pendingInput = form.current?.querySelector<HTMLInputElement>('[data-pending-event-input="true"]');
  if (pendingInput) {
    setActiveStep(pendingInput.closest('[data-step="Lineup"]') ? "Lineup" : "Details");
    requestAnimationFrame(() => {
      const detail = pendingInput.closest("details");
      if (detail) detail.open = true;
      pendingInput.focus();
      pendingInput.reportValidity();
    });
    return true;
  }
  const invalidTime = Array.from(
    form.current?.querySelectorAll<HTMLInputElement>("[data-intake-time]") ?? [],
  ).find((input) => input.validity.customError);
  if (invalidTime) {
    reveal(
      invalidTime.closest('[data-step="Lineup"]') ? "Lineup" : "Details",
      invalidTime.validationMessage.startsWith("Ambiguous")
        ? `[aria-label="${invalidTime.name} occurrence"]`
        : `[name="${invalidTime.name}"]`,
    );
    throw new Error(invalidTime.validationMessage);
  }
  return false;
}

function invalidTimeSelector(label: string, error: unknown) {
  return error instanceof Error && error.message.startsWith("Ambiguous local time")
    ? `[aria-label="${label} occurrence"]`
    : `[name="${label}"]`;
}

function verifyIntakeClocks(fields: EventIntakeFields, eventDate: string, reveal: IntakeState["reveal"]) {
  const times: Array<{ local?: EventIntakeLocalTime | null; label: string; step: EventEditorStep }> = [
    { local: fields.start, label: "Starts", step: "Details" satisfies EventEditorStep },
    { local: fields.end, label: "Ends (optional)", step: "Details" satisfies EventEditorStep },
    { local: fields.doors, label: "Doors open", step: "Details" satisfies EventEditorStep },
    ...(fields.lineup ?? []).flatMap<(typeof times)[number]>((row, index) => [
      { local: row.start, label: `Slot ${index + 1} start`, step: "Lineup" satisfies EventEditorStep },
      { local: row.end, label: `Slot ${index + 1} end`, step: "Lineup" satisfies EventEditorStep },
    ]),
  ];
  for (const { local, label, step } of times) {
    if (!local) continue;
    try {
      if (!fields.timezone) throw new Error("Choose a time zone.");
      selectEventLocalTime(eventDate, local, fields.timezone);
    } catch (error) {
      if (!fields.timezone) reveal("Details", '[aria-label="Time zone"]');
      else reveal(step, invalidTimeSelector(label, error));
      throw error;
    }
  }
}

function verifyEndTime(fields: EventIntakeFields, eventDate: string, reveal: IntakeState["reveal"]) {
  if (
    !fields.timeTba &&
    fields.start &&
    fields.end &&
    fields.timezone &&
    selectEventLocalTime(eventDate, fields.end, fields.timezone) <=
      selectEventLocalTime(eventDate, fields.start, fields.timezone)
  ) {
    reveal("Details", '[name="Ends (optional)"]');
    throw new Error("End time must follow start; choose the next day explicitly when crossing midnight.");
  }
}

function readyToPublish(state: IntakeState, { conflict }: IntakeTimings) {
  const { fields, requiresStart, reveal, setBusy } = state;
  if (!fields.communitySlug || !fields.title || !fields.eventDate) {
    reveal(
      "Details",
      !fields.communitySlug
        ? '[role="combobox"][aria-label="Community"]'
        : `[name="${!fields.title ? "title" : "Starts"}"]`,
    );
    throw new Error("Add a community, title and date.");
  }
  if (requiresStart && (fields.timeTba || !fields.start)) {
    reveal("Details", '[name="Starts"]');
    return false;
  }
  if (requiresStart && !fields.timezone) {
    reveal("Details", '[aria-label="Time zone"]');
    throw new Error("Choose a time zone.");
  }
  verifyIntakeClocks(fields, fields.eventDate, reveal);
  verifyEndTime(fields, fields.eventDate, reveal);
  if (conflict) {
    reveal("Lineup", "[data-lineup-conflict] button, [data-lineup-row] [data-intake-time]");
    setBusy(false);
    return false;
  }
  return true;
}

function reportSubmissionError(error: unknown, state: IntakeState) {
  const { setActiveStep, setDuplicates, setMessage } = state;
  if (error instanceof ConvexError && typeof error.data === "object" && error.data && "code" in error.data) {
    if (error.data.code === "NEAR_DUPLICATE" && "choices" in error.data) {
      setActiveStep("Review");
      setDuplicates(error.data.choices as IntakeState["duplicates"]);
      setMessage("Check similar events before publishing.");
    } else if (error.data.code === "VERSION_CONFLICT")
      setMessage("This draft changed elsewhere. Reload before saving.");
    else setMessage(BACKEND_ERROR_COPY);
  } else {
    const text = error instanceof Error ? error.message : "";
    setMessage(
      /^(Add a community|Choose a time zone|Ambiguous local time|Local time does not exist|Event date must be valid|End time must follow start)/.test(
        text,
      )
        ? text
        : BACKEND_ERROR_COPY,
    );
  }
}

export async function submitIntake(state: IntakeState, timing: IntakeTimings, publish: boolean) {
  const { fields, busy, setBusy, setMessage, revision, setPersisted, setCompletion } = state;
  const { onPublish, onSave } = state.props;
  const { timezoneAuthored } = state.dates;
  const { timings } = timing;
  if (busy) return;
  setBusy(true);
  setMessage("");
  try {
    if (hasPendingInput(state)) return;
    if (publish) {
      if (!readyToPublish(state, timing)) return;
      const derivedEnd = fields.end ? undefined : getLineupEndAt(timings);
      const published =
        derivedEnd === undefined ? fields : { ...fields, end: intakeLocalFromInstant(fields, derivedEnd) };
      const submitted = fields;
      const result = await onPublish(fields.timeTba ? untimed(published) : published, revision);
      setPersisted(authoredSnapshot(submitted));
      setCompletion(result);
    } else {
      await onSave?.(fields.timeTba ? untimed(fields) : fields, revision);
      setPersisted(authoredSnapshot(fields));
      timezoneAuthored.current = true;
      setMessage("Draft saved");
    }
  } catch (error) {
    reportSubmissionError(error, state);
  } finally {
    setBusy(false);
  }
}
