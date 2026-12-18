import { useEventTimezoneDefaults, useEventSubmissionNavigation } from "./use-event-draft-lifecycle";
import { authoredSnapshot, hasUnsavedEventChanges } from "@/lib/event-editor-persistence";
import { useEventEditorPending, useEventEditorLeaveGuard } from "./use-event-editor-leave-guard";
import { useRouter } from "next/navigation";
import { resolveEventTimezoneDefault } from "@/lib/event-timezone-default";
import type { ChangeEvent } from "react";
import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useConvex, useMutation, useQueries, useQuery } from "convex/react";
import { api } from "@convex-generated-api";
import type { FunctionReturnType } from "convex/server";
import type { PublicEvent } from "../_components/event-public-page";
import { parseVrcdnStreamLinks } from "../../../../../convex/_vrcdnLinks";
import { serializeMediaLinks } from "@/lib/event-media-links";
import { formatZonedDateTimeInput } from "@/lib/calendar/zoned-date-time";
import { type UntimedFormRow, type SlotFormRow } from "@/lib/calendar/event-lineup-adapters";
import { type EventEditorStep } from "./event-editor-steps";
import { seriesNoteActions, seriesRepeatAvailable, type RepeatValue } from "@/lib/event-series-editor";
import type { EventIdentityOption } from "@/lib/event-editor-identity";
import { useEventCommunity } from "./event-editor-preview";
import { useEventPerformerEditor, type LineupPerformer } from "./event-performer-field";
import {
  type EventEditorStatus,
  type VrcdnOutputStatus,
  type VrcdnOutputFormState,
  type EditableEvent,
  type EventAssociationSnapshot,
  applyVrcdnOutputAccountDefaults,
  storedTimeOccurrence,
  type EditorProps,
} from "./event-editor-model";

function authoredBilling(people: LineupPerformer[] | undefined) {
  return people?.map(({ label, personSlug }) => ({ label, personSlug }));
}

function createInitialVrcdnOutputForm(event: PublicEvent | undefined): VrcdnOutputFormState {
  // Derived from the stored reference rather than matched out of three rows.
  // Every spelling of one stream canonicalizes to the same `vrcdn:<id>` now, so
  // the sanitizer dedupes them into a single link and there is no `.live.ts`
  // row or `rtspt://` row left to find.
  const vrcdnLink = (event?.mediaLinks ?? [])
    .map((link) => ({ label: link.label, stream: parseVrcdnStreamLinks(link.url) }))
    .find((entry) => entry.stream !== null);

  const stream = vrcdnLink?.stream;
  return {
    outputAccount: "",
    label: vrcdnLink?.label ?? "Event stream",
    browserUrl: stream?.directVideoUrl ?? stream?.questUrl ?? "",
    standaloneUrl: stream?.questUrl ?? "",
    pcUrl: stream?.pcUrl ?? "",
    authorized: false,
  };
}

function initialSlotRows(event: EditableEvent | undefined): SlotFormRow[] {
  if (event === undefined) {
    return [];
  }

  return event.slots.map((slot, index) => ({
    position: slot.position,
    startAtOverride: slot.startAt,
    endAtOverride: slot.endAt,
    id: slot.clientKey ?? slot.playbackKey ?? `stored-${slot.position}-${slot.startAt}-${index}`,
    offsetMinutes: String(Math.round((slot.startAt - (event.startAt ?? slot.startAt)) / 60_000)),
    durationMinutes: slot.endAt === undefined ? "" : String(Math.round((slot.endAt - slot.startAt) / 60_000)),
    personSlug: slot.performer?.slug ?? "",
    performers: slot.performers,
    previousCreditKey: slot.previousCreditKey,
    selectedStreamId: slot.selectedStreamId,
    broadcastInput: slot.broadcastInput,
    broadcastInputChoices: slot.broadcastInputChoices,
    streamChoices: slot.streamChoices,
    displayLabel: slot.displayLabel,
    roleLabel: slot.roleLabel,
  }));
}

function useEditorLocation(
  communitySlug: string,
  communityName: string | undefined,
  event: EditableEvent | undefined,
) {
  const communityTitle = communityName || event?.communityName;
  const knownCommunity: EventIdentityOption | undefined = communityTitle
    ? {
        kind: "community",
        slug: communitySlug,
        title: communityTitle,
        href: `/${communitySlug}`,
        imageUrl: event?.communityImageUrl,
        imageKind: "logo",
        appearance: event?.communityAvatarAppearance,
      }
    : undefined;
  const community = useEventCommunity(communitySlug, knownCommunity);
  const initialWorld = event?.worlds[0];
  const [location, setLocation] = useState({
    worldSlug: initialWorld?.slug ?? "",
    venueLabel: event?.venueLabel ?? "",
  });
  const [worldEdited, setWorldEdited] = useState(false);
  const worldEditRevisionRef = useRef(0);
  const [editableWorld, setEditableWorld] = useState(event?.editableWorldAssociation);
  const initialWorldOption: EventIdentityOption | undefined = initialWorld
    ? {
        kind: "world",
        slug: initialWorld.slug,
        title: initialWorld.displayName,
        href: `/${initialWorld.slug}`,
        imageUrl: initialWorld.heroImageUrl,
        imageKind: "profile",
      }
    : undefined;
  const [selectedWorld, setSelectedWorld] = useState(initialWorldOption);
  const world = selectedWorld?.slug === location.worldSlug ? selectedWorld : undefined;
  return {
    community,
    world,
    location,
    setLocation,
    setSelectedWorld,
    worldEdited,
    setWorldEdited,
    worldEditRevisionRef,
    editableWorld,
    setEditableWorld,
  };
}

function initialArtwork(event?: EditableEvent) {
  return {
    posterImageUrl: event?.posterImageUrl ?? "",
    bannerImageUrl: event?.authoredBannerImageUrl ?? "",
    thumbnailImageUrl: event?.authoredThumbnailImageUrl ?? "",
  };
}

function useAuthoredDetails(event: EditableEvent | undefined, demoMode: boolean) {
  const [authored, setAuthored] = useState({
    title: event?.title ?? (demoMode ? "Afterglow Harbor Sessions" : ""),
    summary: event?.summary ?? "",
    notes: event?.notes ?? "",
    sourceLabel: event?.source.label ?? "",
    sourceUrl: event?.source.url ?? "",
    ...initialArtwork(event),
  });
  const preview = { ...authored, artwork: authored.posterImageUrl };
  const authoredInput = (key: keyof typeof authored) => ({
    value: authored[key],
    onChange: (change: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      const value = change.currentTarget.value;
      setAuthored((current) => ({ ...current, [key]: value }));
    },
  });
  return { authored, preview, authoredInput };
}

function useEditorSeries(event: EditableEvent | undefined, timeTba: boolean, demoMode: boolean) {
  const [repeat, setRepeat] = useState<RepeatValue>({ frequency: "none", endsOn: "" });
  const recurringEnabled = useQuery(api.eventSeries.isEnabled, demoMode ? "skip" : {});
  const repeatGate = { hasSeries: Boolean(event?.series), timeTba };
  const seriesEnabled = demoMode || recurringEnabled === true;
  const repeatAvailable = seriesRepeatAvailable({ ...repeatGate, enabled: seriesEnabled });
  const [loadedAt] = useState(() => Date.now());
  const seriesActions = event?.series
    ? seriesNoteActions(
        { series: event.series, overrides: event.overrides ?? [], startAt: event.startAt },
        seriesEnabled,
        loadedAt,
      )
    : undefined;
  const createSeries = useMutation(api.eventSeries.create);
  const resetOverride = useMutation(api.eventSeries.resetOverride);
  return {
    repeat,
    setRepeat,
    recurringEnabled,
    repeatGate,
    repeatAvailable,
    seriesActions,
    createSeries,
    resetOverride,
  };
}

function usePerformers(event: EditableEvent | undefined) {
  const performers = useEventPerformerEditor(
    [
      ...(event?.slots.flatMap((row) => (row.performer ? [row.performer] : [])) ?? []),
      ...(event?.participants ?? []),
      ...(event?.lineup?.flatMap((row) => (row.performer ? [row.performer] : [])) ?? []),
    ].map((person) => ({
      kind: "person",
      slug: person.slug,
      title: person.displayName,
      href: `/${person.slug}`,
      imageUrl: person.imageUrl,
      imageKind: "profile",
      trustLabel: person.trustLabel,
    })),
  );
  const [untimedRows, setUntimedRows] = useState<UntimedFormRow[]>(() =>
    (event?.lineup ?? [])
      .filter((row) => row.startAt === undefined)
      .map((row) => ({
        clientKey: row.key,
        position: row.position,
        performerLabel: row.displayLabel,
        personSlug: (row.performers === undefined ? row.performer?.slug : row.feedPersonSlug) ?? "",
        performers: row.performers,
        previousCreditKey: row.previousCreditKey,
        roleLabel: row.roleLabel ?? "",
        broadcastInput: row.broadcastInput,
        broadcastInputChoices: row.broadcastInputChoices,
      })),
  );
  return { performers, untimedRows, setUntimedRows };
}

function useEventClocks(event: EditableEvent | undefined) {
  // A known instant does not need a canonical source zone to remain exact.
  const [startInstantOverride, setStartInstantOverride] = useState<number | undefined>(
    event?.timezone ? undefined : event?.startAt,
  );
  const [startLocal, setStartLocal] = useState(formatZonedDateTimeInput(event?.startAt, event?.timezone));
  const [occurrence, setOccurrence] = useState<"earlier" | "later" | "">(() =>
    storedTimeOccurrence(event?.startAt, event?.timezone),
  );
  const [endLocal, setEndLocal] = useState(
    event?.endAt === undefined ? "" : formatZonedDateTimeInput(event.endAt, event.timezone),
  );
  const [endOccurrence, setEndOccurrence] = useState<"earlier" | "later" | "">(() =>
    storedTimeOccurrence(event?.endAt, event?.timezone),
  );
  const [endOpen, setEndOpen] = useState(event?.endAt !== undefined);
  const [endEdited, setEndEdited] = useState(false);
  return {
    startInstantOverride,
    setStartInstantOverride,
    startLocal,
    setStartLocal,
    occurrence,
    setOccurrence,
    endLocal,
    setEndLocal,
    endOccurrence,
    setEndOccurrence,
    endOpen,
    setEndOpen,
    endEdited,
    setEndEdited,
  };
}

function useEditorSubscriptions(currentSlug: string | undefined, demoMode: boolean) {
  // The server can revoke edit access before the route refresh replaces this form.
  const editorSubscriptions = useMemo((): Parameters<typeof useQueries>[0] => {
    if (currentSlug === undefined) return {};
    return {
      ...(!demoMode ? { outputs: { query: api.events.listVrcdnOutputAccounts, args: { currentSlug } } } : {}),
      media: { query: api.events.getEventMediaControlStatus, args: { currentSlug } },
      audit: { query: api.events.listEventAudit, args: { currentSlug, limit: 40 } },
    };
  }, [currentSlug, demoMode]);
  const { outputs, media, audit } = useQueries(editorSubscriptions) as {
    outputs?: FunctionReturnType<typeof api.events.listVrcdnOutputAccounts> | Error;
    media?: FunctionReturnType<typeof api.events.getEventMediaControlStatus> | Error;
    audit?: FunctionReturnType<typeof api.events.listEventAudit> | Error;
  };
  const vrcdnOutputAccounts = outputs instanceof Error ? undefined : outputs;
  const eventMediaControlStatus = media instanceof Error ? undefined : media;
  const eventAudit = audit instanceof Error ? undefined : audit;
  return { outputs, audit, vrcdnOutputAccounts, eventMediaControlStatus, eventAudit };
}

function useMediaSettings(event: EditableEvent | undefined) {
  const [watchSurfaceEnabled, setWatchSurfaceEnabled] = useState(event?.watchSurfaceEnabled ?? false);
  const [watchMode, setWatchMode] = useState<"event_stream" | "performer_sequence">(
    event?.watchMode ?? "event_stream",
  );
  const [mediaLinksText, setMediaLinksText] = useState(() =>
    serializeMediaLinks(event?.authoredMediaLinks ?? event?.mediaLinks ?? []),
  );
  const [vrcdnOutput, setVrcdnOutput] = useState<VrcdnOutputFormState>(() => createInitialVrcdnOutputForm(event));
  const [persistedVrcdnOutput, setPersistedVrcdnOutput] = useState(vrcdnOutput);
  const authoredVrcdnOutputFieldsRef = useRef(new Set<keyof VrcdnOutputFormState>());
  return {
    watchSurfaceEnabled,
    setWatchSurfaceEnabled,
    watchMode,
    setWatchMode,
    mediaLinksText,
    setMediaLinksText,
    vrcdnOutput,
    setVrcdnOutput,
    persistedVrcdnOutput,
    setPersistedVrcdnOutput,
    authoredVrcdnOutputFieldsRef,
  };
}

function useStoredLineup(event: EditableEvent | undefined) {
  const [slotRows, setSlotRows] = useState(() => initialSlotRows(event));
  const lineupEditRevisionRef = useRef(0);
  const savedLineupRevisionRef = useRef(0);
  const savedEventVersionRef = useRef(event?.updatedAt);
  const savedLineupStartAtRef = useRef(event?.startAt);
  const [scheduleChanged, setScheduleChanged] = useState(false);
  const startAnchorRef = useRef(event?.startAt);
  return {
    slotRows,
    setSlotRows,
    lineupEditRevisionRef,
    savedLineupRevisionRef,
    savedEventVersionRef,
    savedLineupStartAtRef,
    scheduleChanged,
    setScheduleChanged,
    startAnchorRef,
  };
}

function useStoredAssociations(event: EditableEvent | undefined) {
  const [unrepresentedLineupAssociations] = useState(event?.retainedLineupAssociations);
  const [associationSnapshot, setAssociationSnapshot] = useState<EventAssociationSnapshot>({
    preservedParticipantAssociationIds: event?.preservedParticipantAssociationIds ?? [],
    preservedSlotAssociationIds: event?.preservedSlotAssociationIds ?? [],
    preservedWorldAssociationIds: event?.preservedWorldAssociationIds ?? [],
  });
  return { unrepresentedLineupAssociations, associationSnapshot, setAssociationSnapshot };
}

function useDoors(event?: EditableEvent) {
  const [doorsAtOverride, setDoorsAtOverride] = useState<number | null>();
  const [doorsOpen, setDoorsOpen] = useState(event?.doorsOpenAt !== undefined);
  const [doorsOpenMinutes, setDoorsOpenMinutes] = useState(() =>
    event?.doorsOpenAt === undefined || event.startAt === undefined
      ? ""
      : String(Math.max(0, Math.round((event.startAt - event.doorsOpenAt) / 60_000))),
  );
  return { doorsAtOverride, setDoorsAtOverride, doorsOpen, setDoorsOpen, doorsOpenMinutes, setDoorsOpenMinutes };
}

function initialEventDate(event?: EditableEvent) {
  return event?.eventDate ?? formatZonedDateTimeInput(event?.startAt, event?.timezone).slice(0, 10);
}

export function useEventEditorState({
  communitySlug,
  communityName,
  demoMode = false,
  event,
  heading,
  savedTimezonePreference,
}: EditorProps) {
  const router = useRouter();
  const [activeStep, setActiveStep] = useState<EventEditorStep>("Details");
  const locationFields = useEditorLocation(communitySlug, communityName, event);
  const { location } = locationFields;
  const content = useAuthoredDetails(event, demoMode);
  const { authored } = content;
  const [eventDate, setEventDate] = useState(initialEventDate(event));
  const [timeTba, setTimeTba] = useState(event?.scheduleKind === "date_only");
  const series = useEditorSeries(event, timeTba, demoMode);
  const { repeat } = series;
  const billing = usePerformers(event);
  const { untimedRows, setUntimedRows } = billing;
  const clocks = useEventClocks(event);
  const { startInstantOverride, startLocal, occurrence, endLocal, endOccurrence } = clocks;
  const convex = useConvex();
  const createEvent = useMutation(api.events.createCommunityEvent);
  const updateEvent = useMutation(api.events.updateCommunityEvent);
  const setEventCancelled = useMutation(api.events.setCommunityEventCancelled);
  const configureVrcdnOutput = useMutation(api.events.configureVrcdnOutput);
  const [currentSlug, setCurrentSlug] = useState(event?.slug);
  const records = useEditorSubscriptions(currentSlug, demoMode);
  const { vrcdnOutputAccounts } = records;
  const [status, setStatus] = useState<EventEditorStatus>({ kind: "idle" });
  const [vrcdnOutputStatus, setVrcdnOutputStatus] = useState<VrcdnOutputStatus>({ kind: "idle" });
  const [timezone, setTimezone] = useState(event?.timezone ?? "");
  const timezoneAuthoredRef = useRef(event !== undefined);
  const editingTimezoneAuthoredRef = useRef(false);
  const [editingTimezone, setEditingTimezone] = useState(() =>
    resolveEventTimezoneDefault({ savedPreference: savedTimezonePreference }),
  );
  const doors = useDoors(event);
  const { doorsAtOverride, doorsOpenMinutes } = doors;
  const {
    watchSurfaceEnabled,
    setWatchSurfaceEnabled,
    watchMode,
    setWatchMode,
    mediaLinksText,
    setMediaLinksText,
    vrcdnOutput,
    setVrcdnOutput,
    persistedVrcdnOutput,
    setPersistedVrcdnOutput,
    authoredVrcdnOutputFieldsRef,
  } = useMediaSettings(event);
  const {
    slotRows,
    setSlotRows,
    lineupEditRevisionRef,
    savedLineupRevisionRef,
    savedEventVersionRef,
    savedLineupStartAtRef,
    scheduleChanged,
    setScheduleChanged,
    startAnchorRef,
  } = useStoredLineup(event);
  const [endAtOverride, setEndAtOverride] = useState<number>();
  const formRef = useRef<HTMLFormElement>(null);
  const [cancellationReason, setCancellationReason] = useState("");
  const [eventStatus, setEventStatus] = useState(event?.status);
  const [isPublished, setIsPublished] = useState(event?.publicationState === "published");
  const requiresStart = !(event && isPublished && timeTba) || slotRows.length > 0;
  const { unrepresentedLineupAssociations, associationSnapshot, setAssociationSnapshot } =
    useStoredAssociations(event);
  const [, startTransition] = useTransition();
  const pendingInputs = useEventEditorPending();
  const snapshot = authoredSnapshot({
    ...authored,
    repeat,
    location,
    timeTba,
    eventDate,
    startLocal,
    occurrence,
    endLocal,
    endOccurrence,
    startInstantOverride,
    endAtOverride,
    doorsAtOverride,
    doorsOpenMinutes,
    timezone,
    watchSurfaceEnabled,
    watchMode,
    mediaLinksText,
    slots: slotRows.map((row) => ({
      position: row.position,
      offsetMinutes: row.offsetMinutes,
      durationMinutes: row.durationMinutes,
      startAtOverride: row.startAtOverride,
      offsetMsOverride: row.offsetMsOverride,
      endAtOverride: row.endAtOverride,
      durationMsOverride: row.durationMsOverride,
      personSlug: row.personSlug,
      performers: authoredBilling(row.performers),
      feedPersonEdited: row.feedPersonEdited,
      displayLabel: row.displayLabel,
      roleLabel: row.roleLabel,
      selectedStreamId: row.selectedStreamId,
      broadcastInput: row.broadcastInput,
    })),
    untimed: untimedRows.map((row) => ({
      position: row.position,
      performerLabel: row.performerLabel || "Open set",
      personSlug: row.personSlug,
      performers: authoredBilling(row.performers),
      feedPersonEdited: row.feedPersonEdited,
      roleLabel: row.roleLabel,
      broadcastInput: row.broadcastInput,
    })),
  });
  const [persisted, setPersisted] = useState(snapshot);
  const applyDefault = useCallback((zone: string) => {
    setTimezone(zone);
    setPersisted((current) => authoredSnapshot({ ...JSON.parse(current), timezone: zone }));
  }, []);
  useEventTimezoneDefaults({
    savedPreference: savedTimezonePreference, existingEvent: event, form: formRef,
    editingTimezoneAuthored: editingTimezoneAuthoredRef, timezoneAuthored: timezoneAuthoredRef,
    setEditingTimezone, applyDefault,
  });

  const dirty =
    hasUnsavedEventChanges({ current: snapshot, persisted, pendingInput: pendingInputs.pending }) ||
    authoredSnapshot(vrcdnOutput) !== authoredSnapshot(persistedVrcdnOutput);
  const { requestLeave } = useEventEditorLeaveGuard({ dirty });
  const [returnPath, setReturnPath] = useState<string>();
  useEventSubmissionNavigation({ completion: returnPath, consume: setReturnPath, requestLeave, router });

  useEffect(() => {
    if (vrcdnOutputAccounts === undefined || vrcdnOutputAccounts.length === 0) {
      return;
    }

    if (vrcdnOutput.outputAccount !== "" || authoredVrcdnOutputFieldsRef.current.has("outputAccount")) return;
    // Account discovery is initialization, but cannot replace an authored field,
    // including a deliberate clear made before the accounts arrived.
    const withUntouchedDefaults = (current: VrcdnOutputFormState) => ({
      ...applyVrcdnOutputAccountDefaults(current, vrcdnOutputAccounts[0]!),
      ...Object.fromEntries([...authoredVrcdnOutputFieldsRef.current].map((key) => [key, current[key]])),
    });
    setVrcdnOutput(withUntouchedDefaults(vrcdnOutput));
    setPersistedVrcdnOutput(withUntouchedDefaults);
  }, [authoredVrcdnOutputFieldsRef, setPersistedVrcdnOutput, setVrcdnOutput, vrcdnOutputAccounts, vrcdnOutput]);

  function updateVrcdnOutputField<Key extends keyof VrcdnOutputFormState>(
    key: Key,
    value: VrcdnOutputFormState[Key],
  ) {
    authoredVrcdnOutputFieldsRef.current.add(key);
    setVrcdnOutput((current) => ({ ...current, [key]: value }));
  }

  function updateSlotRows(updater: (rows: SlotFormRow[]) => SlotFormRow[]) {
    timezoneAuthoredRef.current = true;
    setSlotRows((rows) => updater(rows));
    lineupEditRevisionRef.current += 1;
  }

  function updateUntimedRows(updater: (rows: typeof untimedRows) => typeof untimedRows) {
    setUntimedRows(updater);
    lineupEditRevisionRef.current += 1;
  }

  const isSubmitting = status.kind === "submitting";
  return {
    inputs: { communitySlug, demoMode, event, heading, savedTimezonePreference },
    navigation: { router, activeStep, setActiveStep, formRef, pendingInputs, requestLeave, dirty, setReturnPath },
    details: { ...locationFields, ...content },
    series,
    schedule: {
      eventDate,
      setEventDate,
      timeTba,
      setTimeTba,
      ...clocks,
      timezone,
      setTimezone,
      timezoneAuthoredRef,
      editingTimezoneAuthoredRef,
      editingTimezone,
      setEditingTimezone,
      ...doors,
      scheduleChanged,
      setScheduleChanged,
      startAnchorRef,
      endAtOverride,
      setEndAtOverride,
      requiresStart,
    },
    lineup: {
      ...billing,
      slotRows,
      setSlotRows,
      lineupEditRevisionRef,
      savedLineupRevisionRef,
      savedLineupStartAtRef,
      unrepresentedLineupAssociations,
      updateSlotRows,
      updateUntimedRows,
    },
    media: {
      watchSurfaceEnabled,
      setWatchSurfaceEnabled,
      watchMode,
      setWatchMode,
      mediaLinksText,
      setMediaLinksText,
    },
    output: {
      vrcdnOutput,
      setVrcdnOutput,
      setPersistedVrcdnOutput,
      authoredVrcdnOutputFieldsRef,
      vrcdnOutputStatus,
      setVrcdnOutputStatus,
      updateVrcdnOutputField,
      configureVrcdnOutput,
    },
    records,
    persistence: {
      convex,
      createEvent,
      updateEvent,
      setEventCancelled,
      currentSlug,
      setCurrentSlug,
      status,
      setStatus,
      savedEventVersionRef,
      cancellationReason,
      setCancellationReason,
      eventStatus,
      setEventStatus,
      isPublished,
      setIsPublished,
      associationSnapshot,
      setAssociationSnapshot,
      startTransition,
      snapshot,
      setPersisted,
      isSubmitting,
    },
  };
}

export type EventEditorState = ReturnType<typeof useEventEditorState>;
