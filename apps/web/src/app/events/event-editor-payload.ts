import { selectEventLocalTime } from "../../../../../packages/api-contracts/src/event-intake";
import { api } from "@convex-generated-api";
import type { FunctionReturnType } from "convex/server";
import { parseMediaLinks } from "@/lib/event-media-links";
import { formatZonedDateTimeInput } from "@/lib/calendar/zoned-date-time";
import { type UntimedFormRow, type SlotFormRow } from "@/lib/calendar/event-lineup-adapters";
import { getLineupEndAt } from "@/lib/calendar/event-lineup-timing";
import { resolveAuthoredEventEndAt } from "@/lib/calendar/event-end-time";
import type { FunctionArgs } from "convex/server";
import { optionalString, parseInteger, storedTimeOccurrence, resolveStaffStartAt } from "./event-editor-model";
import { type EventEditorState } from "./use-event-editor-state";

function slotEnd(row: SlotFormRow, startAt: number, durationMinutes?: number) {
  if (row.endAtOverride !== undefined) return { endAt: row.endAtOverride };
  if (row.durationMsOverride !== undefined) return { endAt: startAt + row.durationMsOverride };
  return durationMinutes === undefined ? {} : { endAt: startAt + durationMinutes * 60_000 };
}

function parseSlotRows(rows: SlotFormRow[], eventStartAt: number) {
  return rows.map((row) => {
    const offsetMinutes =
      row.startAtOverride === undefined && row.offsetMsOverride === undefined
        ? parseInteger(row.offsetMinutes, "Slot offset minutes")
        : 0;
    const durationMinutes =
      row.endAtOverride !== undefined ||
      row.durationMsOverride !== undefined ||
      optionalString(row.durationMinutes) === undefined
        ? undefined
        : parseInteger(row.durationMinutes, "Slot duration minutes");
    const startAt = row.startAtOverride ?? eventStartAt + (row.offsetMsOverride ?? offsetMinutes * 60_000);

    return {
      personSlug: optionalString(row.personSlug),
      selectedStreamId: optionalString(row.selectedStreamId ?? "") ?? null,
      ...(row.broadcastInput === undefined ? {} : { broadcastInput: row.broadcastInput }),
      displayLabel: optionalString(row.displayLabel) ?? "",
      roleLabel: optionalString(row.roleLabel) ?? "Participant",
      startAt,
      ...slotEnd(row, startAt, durationMinutes),
    };
  });
}

export function submissionStart(editor: EventEditorState) {
  const { event } = editor.inputs;
  const { timeTba, startInstantOverride, startLocal, occurrence, timezone, editingTimezone } = editor.schedule;
  const { slotRows } = editor.lineup;
  const submittedTimezone = optionalString(timezone);
  if (!timeTba && !submittedTimezone && startInstantOverride === undefined)
    throw new Error("Time zone must be a valid IANA time zone.");
  const timeZoneForParsing = submittedTimezone ?? editingTimezone;
  const authoredStart = startLocal;
  const startAt = timeTba
    ? undefined
    : (startInstantOverride ?? resolveStaffStartAt(authoredStart, timeZoneForParsing, occurrence, event));
  const slotLinks = startAt === undefined ? [] : parseSlotRows(slotRows, startAt);
  const derivedEndAt = getLineupEndAt(slotLinks.map((slot, index) => ({ ...slot, key: slotRows[index]!.id })));
  return { startAt, timeZoneForParsing, submittedTimezone, slotLinks, derivedEndAt };
}

type SubmittedStart = ReturnType<typeof submissionStart>;

function submittedEndTime(editor: EventEditorState, timeZoneForParsing: string) {
  const { event } = editor.inputs;
  const { timeTba, endLocal, endOccurrence, endEdited, timezone, endAtOverride } = editor.schedule;
  if (timeTba || !endEdited) return;
  if (!endLocal) return null;
  if (endAtOverride !== undefined) return endAtOverride;
  if (
    event?.endAt !== undefined &&
    endLocal === formatZonedDateTimeInput(event.endAt, event.timezone) &&
    timezone === event.timezone &&
    endOccurrence === storedTimeOccurrence(event.endAt, event.timezone)
  ) {
    return event.endAt;
  }
  return selectEventLocalTime(
    endLocal.slice(0, 10),
    { time: endLocal.slice(11, 16), ...(endOccurrence ? { occurrence: endOccurrence } : {}) },
    timeZoneForParsing,
  );
}

function submissionEnd(editor: EventEditorState, { startAt, timeZoneForParsing, derivedEndAt }: SubmittedStart) {
  const { event } = editor.inputs;
  const { scheduleChanged } = editor.schedule;
  const authoredEndAt = submittedEndTime(editor, timeZoneForParsing);
  if (startAt !== undefined && typeof authoredEndAt === "number" && authoredEndAt <= startAt) {
    throw new Error("Event end time must be after the start time.");
  }
  const endAt =
    startAt === undefined
      ? undefined
      : resolveAuthoredEventEndAt({
          startAt,
          authoredEndAt,
          derivedEndAt,
          previousStartAt: event?.startAt,
          previousEndAt: event?.endAt,
          scheduleChanged,
        });
  return endAt;
}

function submissionDoors(editor: EventEditorState, startAt: number | undefined) {
  const { event } = editor.inputs;
  const { timeTba, doorsAtOverride, doorsOpenMinutes } = editor.schedule;
  const doorsOffsetMinutes =
    !timeTba && doorsOpenMinutes.trim() !== ""
      ? parseInteger(doorsOpenMinutes, "Doors-open offset minutes")
      : undefined;
  if (doorsOffsetMinutes !== undefined && doorsOffsetMinutes < 0) {
    throw new Error("Doors-open offset minutes must be zero or greater.");
  }
  const doorsOpenAt = timeTba
    ? undefined
    : doorsAtOverride !== undefined
      ? (doorsAtOverride ?? undefined)
      : event?.doorsOpenAt !== undefined && event.startAt !== undefined && startAt !== undefined
        ? event.doorsOpenAt + startAt - event.startAt
        : doorsOffsetMinutes === undefined || startAt === undefined
          ? undefined
          : startAt - doorsOffsetMinutes * 60_000;
  return doorsOpenAt;
}

function performerCredits(row: SlotFormRow | UntimedFormRow) {
  if (row.performers === undefined) return { personSlug: optionalString(row.personSlug) };
  return {
    performers: row.performers.map(({ label, personSlug, previousCreditKey }) => ({
      label,
      personSlug,
      previousCreditKey,
    })),
    ...(row.personSlug || row.feedPersonEdited ? { feedPersonSlug: row.personSlug || null } : {}),
  };
}

function submissionLineup(editor: EventEditorState, { startAt, slotLinks }: SubmittedStart) {
  const { timeTba } = editor.schedule;
  const {
    performers,
    untimedRows,
    slotRows,
    lineupEditRevisionRef,
    savedLineupRevisionRef,
    savedLineupStartAtRef,
  } = editor.lineup;
  const { currentSlug } = editor.persistence;
  if (
    currentSlug &&
    lineupEditRevisionRef.current === savedLineupRevisionRef.current &&
    startAt === savedLineupStartAtRef.current
  )
    return {};
  return {
    lineup: [
      ...slotRows.map((row, index) => ({
        clientKey: row.id,
        position: row.position ?? index,
        ...(row.broadcastInput === undefined ? {} : { broadcastInput: row.broadcastInput }),
        performerLabel: row.displayLabel || performers.person(row.personSlug)?.title || `Session ${index + 1}`,
        ...performerCredits(row),
        roleLabel: optionalString(row.roleLabel),
        ...(!timeTba
          ? {
              startAt: slotLinks[index]!.startAt,
              endAt: slotLinks[index]!.endAt,
              selectedStreamId: slotLinks[index]!.selectedStreamId,
              broadcastInput: slotLinks[index]!.broadcastInput,
            }
          : {}),
      })),
      ...untimedRows.map((row) => ({
        clientKey: row.clientKey,
        position: row.position,
        performerLabel: row.performers?.length === 0 ? "Open set" : row.performerLabel,
        ...performerCredits(row),
        roleLabel: optionalString(row.roleLabel),
        ...(row.broadcastInput === undefined ? {} : { broadcastInput: row.broadcastInput }),
      })),
    ]
      .sort((a, b) => a.position - b.position)
      .map((row, position) => ({ ...row, position })),
  };
}

export function submissionPayload(editor: EventEditorState, start: SubmittedStart) {
  const { communitySlug } = editor.inputs;
  const { location, worldEdited, authored } = editor.details;
  const { watchSurfaceEnabled, watchMode, mediaLinksText } = editor.media;
  const { startAt, submittedTimezone } = start;
  const endAt = submissionEnd(editor, start);
  const doorsOpenAt = submissionDoors(editor, startAt);
  const payload = {
    title: authored.title,
    communitySlug,
    ...(worldEdited ? { worldSlug: location.worldSlug || undefined } : {}),
    venueLabel: location.venueLabel,
    startAt,
    ...(doorsOpenAt === undefined ? {} : { doorsOpenAt }),
    ...(endAt === undefined ? {} : { endAt }),
    timezone: submittedTimezone,
    summary: optionalString(authored.summary),
    notes: optionalString(authored.notes),
    sourceLabel: optionalString(authored.sourceLabel),
    sourceUrl: optionalString(authored.sourceUrl),
    posterImageUrl: optionalString(authored.posterImageUrl),
    bannerImageUrl: optionalString(authored.bannerImageUrl),
    thumbnailImageUrl: optionalString(authored.thumbnailImageUrl),
    watchSurfaceEnabled,
    watchMode,
    mediaLinks: parseMediaLinks(mediaLinksText),
    ...submissionLineup(editor, start),
  };
  return { payload, doorsOpenAt, endAt };
}

type StoredEvent = FunctionReturnType<typeof api.events.getEditableBySlug>;

type SubmissionData = ReturnType<typeof submissionPayload>;

function clearableFields(payload: SubmissionData["payload"]) {
  return {
    summary: payload.summary ?? null,
    notes: payload.notes ?? null,
    sourceLabel: payload.sourceLabel ?? "",
    sourceUrl: payload.sourceUrl ?? null,
    posterImageUrl: payload.posterImageUrl ?? null,
    bannerImageUrl: payload.bannerImageUrl ?? null,
    thumbnailImageUrl: payload.thumbnailImageUrl ?? null,
  };
}

function retainedLineup(editor: EventEditorState, payload: SubmissionData["payload"]) {
  const { unrepresentedLineupAssociations } = editor.lineup;
  const { associationSnapshot } = editor.persistence;
  if (!payload.lineup || !unrepresentedLineupAssociations) return {};
  return {
    retainedLineupAssociations: {
      participantIds: unrepresentedLineupAssociations.participantIds.filter((id) =>
        associationSnapshot.preservedParticipantAssociationIds.includes(id),
      ),
      slotIds: unrepresentedLineupAssociations.slotIds.filter((id) =>
        associationSnapshot.preservedSlotAssociationIds.includes(id),
      ),
    },
  };
}

function publicationIntent(intent: string) {
  if (intent === "publish") return { published: true };
  if (intent === "draft") return { published: false };
  return {};
}

export function eventUpdateArgs(
  editor: EventEditorState,
  intent: string,
  retainedEvent: StoredEvent | undefined,
  { payload, doorsOpenAt, endAt }: SubmissionData,
): FunctionArgs<typeof api.events.updateCommunityEvent> {
  const { event } = editor.inputs;
  const { location, worldEdited, editableWorld } = editor.details;
  const { eventDate, timeTba } = editor.schedule;
  const { currentSlug, savedEventVersionRef, associationSnapshot } = editor.persistence;
  const authorizedAssociations = retainedEvent ?? associationSnapshot;
  const eventVersion = savedEventVersionRef.current;
  return {
    currentSlug: currentSlug!,
    ...(eventVersion !== undefined
      ? { expectedUpdatedAt: eventVersion, ...(payload.lineup ? { sharedLineup: true as const } : {}) }
      : {}),
    preservedCommunityProfileId: retainedEvent?.preservedCommunityProfileId ?? event?.preservedCommunityProfileId,
    preservedParticipantAssociationIds: authorizedAssociations.preservedParticipantAssociationIds,
    preservedSlotAssociationIds: authorizedAssociations.preservedSlotAssociationIds,
    preservedWorldAssociationIds: authorizedAssociations.preservedWorldAssociationIds,
    ...(worldEdited
      ? {
          preservedWorldAssociationIds: associationSnapshot.preservedWorldAssociationIds.filter(
            (id) => id !== editableWorld?.associationId,
          ),
        }
      : {}),
    ...publicationIntent(intent),
    ...payload,
    ...(worldEdited ? { worldSlug: location.worldSlug || null } : {}),
    preserveLineupConfirmation: true,
    ...retainedLineup(editor, payload),
    doorsOpenAt: doorsOpenAt ?? null,
    endAt: endAt ?? null,
    ...clearableFields(payload),
    scheduleKind: timeTba ? "date_only" : "timed",
    ...(timeTba ? { eventDate } : {}),
    venueLabel: location.venueLabel,
  };
}
