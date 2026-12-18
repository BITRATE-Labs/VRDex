import type { BroadcastInputRef, BroadcastInputChoice } from "../../../../../convex/_eventBroadcastSources";
import {
  resolveEventLocalTime,
  selectEventLocalTime,
} from "../../../../../packages/api-contracts/src/event-intake";
import type { ChangeEvent, ReactNode } from "react";
import { ConvexError } from "convex/values";
import type { Id } from "../../../../../convex/_generated/dataModel";
import type { PlaybackStream } from "../../../../../convex/_eventPlayback";
import type { PublicEvent } from "../_components/event-public-page";
import { BACKEND_ERROR_COPY } from "@/lib/error-copy";
import { formatZonedDateTimeInput } from "@/lib/calendar/zoned-date-time";
import { type EditableSeries } from "@/lib/event-series-editor";
import { type LineupPerformer } from "./event-performer-field";

export type EventEditorStatus =
  | { kind: "idle" }
  | { kind: "submitting" }
  | { kind: "success"; result: { eventPath: string; slug: string } }
  | { kind: "error"; message: string; streamSelections?: Record<string, string> };

export type VrcdnOutputStatus =
  | { kind: "idle" }
  | { kind: "submitting" }
  | { kind: "success" }
  | { kind: "error"; message: string };

export type VrcdnOutputFormState = {
  outputAccount: string;
  label: string;
  browserUrl: string;
  standaloneUrl: string;
  pcUrl: string;
  authorized: boolean;
};

export type EditableEvent = Omit<PublicEvent, "slots" | "lineup"> & {
  lineup?: Array<
    NonNullable<PublicEvent["lineup"]>[number] & {
      broadcastInput?: BroadcastInputRef;
      broadcastInputChoices?: BroadcastInputChoice[];
      feedPersonSlug?: string;
      previousCreditKey?: string;
    }
  >;
  usesCanonicalLineup?: boolean;
  updatedAt?: number;
  retainedLineupAssociations?: { participantIds: Id<"eventParticipants">[]; slotIds: Id<"eventSlots">[] };
  slots: Array<
    PublicEvent["slots"][number] & {
      clientKey?: string;
      performers?: LineupPerformer[];
      previousCreditKey?: string;
      broadcastInput?: BroadcastInputRef;
      broadcastInputChoices?: BroadcastInputChoice[];
      selectedStreamId?: string;
      streamChoices?: PlaybackStream[];
    }
  >;
  notes?: string;
  preservedCommunityProfileId?: Id<"profiles">;
  preservedParticipantAssociationIds: Id<"eventParticipants">[];
  preservedSlotAssociationIds: Id<"eventSlots">[];
  preservedWorldAssociationIds: Id<"eventWorlds">[];
  editableWorldAssociation?: { associationId: Id<"eventWorlds">; worldSlug: string };
  publicationState?: "draft_private" | "published";
  series?: EditableSeries | null;
  overrides?: string[];
};

export type EventAssociationSnapshot = Pick<
  EditableEvent,
  "preservedParticipantAssociationIds" | "preservedSlotAssociationIds" | "preservedWorldAssociationIds"
>;

export type VrcdnOutputAccountOption = {
  key: string;
  label: string;
  playbackLinks: Array<{
    platform: "browser" | "pc" | "standalone";
    label?: string;
    url: string;
  }>;
};

const userSafeErrorPatterns = [
  /Ambiguous local time requires an earlier or later occurrence\./,
  /Local time does not exist in this timezone\./,
  /Event changes require a signed-in user\./,
  /Event start time must be a valid timestamp\./,
  /Doors-open time must be a valid timestamp\./,
  /Event end time must be a valid timestamp\./,
  /(?:Event start|Event end|Doors-open) time must be a valid local time in .+\./,
  /Event title must be at least \d+ characters\./,
  /Event title must be \d+ characters or fewer\./,
  /Doors-open time must be at or before the event start time\./,
  /Doors-open offset minutes must be (?:a whole number|zero or greater)\./,
  /Event end time must be after the start time\./,
  /Time zone must be a valid IANA time zone\./,
  /Time zone is required when event slots are provided\./,
  /(?:Event source URL|Poster image URL|Banner image URL|Thumbnail image URL|Media link URL|Participant source URL|Slot source URL) must (?:use https|be a valid URL)\./,
  /(?:Slot start time|Slot end time) must be a valid timestamp\./,
  /(?:Slot count|Slot offset minutes|Slot duration minutes|Break duration minutes) must be a whole number\./,
  /Slot end time must be after the start time\./,
  /Slot start time must be at or after the event start time\./,
  /Slot end time must be at or before the event end time\./,
  /Slot display label must be at least \d+ characters\./,
  /(?:Slot display label|Slot role|Slot source label|Slot notes) must be \d+ characters or fewer\./,
  /Event slots can include at most \d+ entries\./,
  /Participant links can include at most \d+ unique profiles including linked slot performers\./,
  /Community profile was not found\./,
  /World profile was not found or is not published\./,
  /Person profile ".+" was not found\./,
  /You do not have permission to update this event\./,
  /You do not have permission to move this event to another community\./,
  /Current event code is invalid\./,
  /Event was not found\./,
  /Output account is required\./,
  /Output account is not configured\./,
  /Output label is required\./,
  /Enter a performer name\./,
  /Lineup can include at most \d+ linked performers\./,
  /A performer can only appear once in a set\./,
  /Reload the lineup before editing a shared set\./,
  /Choose a feed from a performer in this set\./,
  /Output label must be \d+ characters or fewer\./,
  /Watch preview URL is required\./,
  /Confirm you are authorized to publish this output\./,
  /Media control public links must use HTTPS or a recognized VRCDN stream URL\./,
];

export function isUnavailableStreamError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /^(?:Uncaught Error: )?Selected stream must belong to the performer's public streams\.$/m.test(message);
}

export function eventEditorErrorMessage(error: unknown): string {
  if (error instanceof ConvexError && error.data?.code === "VERSION_CONFLICT") {
    return "This event changed elsewhere. Reload before saving.";
  }
  if (isUnavailableStreamError(error)) return "Stream unavailable";
  const message = error instanceof Error ? error.message : String(error);

  if (/Credential secret reference/.test(message)) {
    return "Output account is not configured.";
  }

  for (const pattern of userSafeErrorPatterns) {
    const match = message.match(pattern);

    if (match) {
      return match[0];
    }
  }

  return BACKEND_ERROR_COPY;
}

export function stringField(value: FormDataEntryValue | null): string {
  return typeof value === "string" ? value : "";
}

export function optionalString(value: string): string | undefined {
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

export function parseInteger(value: string, fieldName: string): number {
  const normalized = value.trim();
  if (normalized.length === 0) {
    throw new Error(`${fieldName} is required.`);
  }

  const parsed = Number(normalized);

  if (!Number.isInteger(parsed)) {
    throw new Error(`${fieldName} must be a whole number.`);
  }

  return parsed;
}

export function eventTargetValue(
  changeEvent: ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>,
): string {
  return changeEvent.currentTarget.value;
}

export function eventTargetChecked(changeEvent: ChangeEvent<HTMLInputElement>): boolean {
  return changeEvent.currentTarget.checked;
}

export function storedTimeOccurrence(instant?: number, timezone?: string): "earlier" | "later" | "" {
  if (instant === undefined || !timezone) return "";
  const local = formatZonedDateTimeInput(instant, timezone);
  const choices = resolveEventLocalTime(local.slice(0, 10), { time: local.slice(11, 16) }, timezone);
  return choices.length > 1
    ? Math.floor(choices[0]! / 60_000) === Math.floor(instant / 60_000)
      ? "earlier"
      : "later"
    : "";
}

export function resolveStaffStartAt(
  local: string,
  timezone: string,
  occurrence: "earlier" | "later" | "",
  event?: { startAt?: number; timezone?: string },
): number {
  if (
    event?.startAt !== undefined &&
    local === formatZonedDateTimeInput(event.startAt, event.timezone) &&
    timezone === event.timezone &&
    occurrence === storedTimeOccurrence(event.startAt, event.timezone)
  ) {
    return event.startAt;
  }
  return selectEventLocalTime(
    local.slice(0, 10),
    { time: local.slice(11, 16), ...(occurrence ? { occurrence } : {}) },
    timezone,
  );
}

export type EditorProps = {
  communitySlug: string;
  communityName?: string;
  demoMode?: boolean;
  event?: EditableEvent;
  heading?: ReactNode;
  savedTimezonePreference?: string | null;
};

export function applyVrcdnOutputAccountDefaults(
  current: VrcdnOutputFormState,
  account: VrcdnOutputAccountOption,
): VrcdnOutputFormState {
  const browserLink = account.playbackLinks.find((link) => link.platform === "browser");
  const standaloneLink = account.playbackLinks.find((link) => link.platform === "standalone");
  const pcLink = account.playbackLinks.find((link) => link.platform === "pc");

  return {
    ...current,
    outputAccount: account.key,
    label: browserLink?.label ?? current.label,
    browserUrl: browserLink?.url ?? current.browserUrl,
    standaloneUrl: standaloneLink?.url ?? current.standaloneUrl,
    pcUrl: pcLink?.url ?? current.pcUrl,
  };
}
