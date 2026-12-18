import { authoredSnapshot, hasUnsavedEventChanges } from "@/lib/event-editor-persistence";
import { useEventEditorPending, useEventEditorLeaveGuard } from "./use-event-editor-leave-guard";
import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useConvexAuth, useQuery } from "convex/react";
import { api } from "@convex-generated-api";
import type { Id } from "../../../../../convex/_generated/dataModel";
import { type EventIntakePatch as EventIntakeFields } from "../../../../../packages/api-contracts/src/event-intake";
import { resolveEventTimezoneDefault } from "@/lib/event-timezone-default";
import { type IntakeSourceAction } from "./event-intake-source";
import { type EventEditorStep } from "./event-editor-steps";
import type { EventIdentityOption } from "@/lib/event-editor-identity";
import { useEventCommunity } from "./event-editor-preview";
import { useEventPerformerEditor } from "./event-performer-field";
import { readIntakeInstant } from "@/lib/calendar/event-lineup-adapters";
import type { Dispatch, SetStateAction, RefObject } from "react";
import { useEventSubmissionNavigation, useEventTimezoneDefaults } from "./use-event-draft-lifecycle";

export type IntakeFieldsProps = {
  onDone?: () => void;
  onGuardChange?: (requestLeave: (navigate: () => void) => boolean) => void;
  savedTimezonePreference?: string | null;
  newDraft?: boolean;
  heading?: ReactNode;
  sourceControls?: ReactNode;
  initialFields: EventIntakeFields;
  initialRevision?: number;
  correction?: boolean;
  connectorDraft?: boolean;
  personalImport?: boolean;
  onSource?: IntakeSourceAction;
  initialArtworkSourceId?: string;
  onSave?: (fields: EventIntakeFields, revision: number) => Promise<void>;
  onPublish: (fields: EventIntakeFields, revision: number) => Promise<EventSubmitCompletion>;
};

export type EventSubmitCompletion =
  | { kind: "saved" }
  | { kind: "published"; eventId: Id<"events">; eventPath: string };

export function untimed(fields: EventIntakeFields): EventIntakeFields {
  return {
    ...fields,
    start: fields.start === undefined ? undefined : null,
    end: fields.end === undefined ? undefined : null,
    doors: fields.doors === undefined ? undefined : null,
    lineup: fields.lineup?.map((row) => ({
      ...row,
      start: row.start === undefined ? undefined : null,
      end: row.end === undefined ? undefined : null,
    })),
  };
}

function useSourceIdentity(fields: EventIntakeFields) {
  const { isAuthenticated } = useConvexAuth();
  const managed = useQuery(api.events.listManagedCommunities, isAuthenticated ? {} : "skip");
  const shortcuts: EventIdentityOption[] = (managed ?? []).map((item) => ({
    kind: "community",
    slug: item.slug,
    title: item.displayName,
    href: `/${item.slug}`,
    imageUrl: item.imageUrl,
    imageKind: "logo",
    context: item.roleLabel,
  }));
  const [selectedCommunity, setSelectedCommunity] = useState<EventIdentityOption>();
  const community = useEventCommunity(fields.communitySlug, selectedCommunity);
  const [selectedWorld, setSelectedWorld] = useState<EventIdentityOption>();
  const world = selectedWorld?.slug === fields.worldSlug ? selectedWorld : undefined;
  return { shortcuts, setSelectedCommunity, community, setSelectedWorld, world };
}

type TimeDisclosures = { endOpen: boolean; doorsOpen: boolean };

function changeDisclosure(
  current: TimeDisclosures,
  change: { field: keyof TimeDisclosures; open: boolean },
): TimeDisclosures {
  return current[change.field] === change.open ? current : { ...current, [change.field]: change.open };
}

// Imported clocks reveal their controls. A manual collapse lasts until that clock changes.
function useTimeDisclosures(initial: EventIntakeFields, fields: EventIntakeFields) {
  const [open, dispatch] = useReducer(changeDisclosure, {
    endOpen: Boolean(!initial.timeTba && initial.end),
    doorsOpen: Boolean(initial.doors),
  });
  useEffect(() => {
    if (fields.end) dispatch({ field: "endOpen", open: true });
  }, [fields.end]);
  useEffect(() => {
    if (fields.doors) dispatch({ field: "doorsOpen", open: true });
  }, [fields.doors]);

  const setEndOpen = useCallback((open: boolean) => dispatch({ field: "endOpen", open }), []);
  const setDoorsOpen = useCallback((open: boolean) => dispatch({ field: "doorsOpen", open }), []);
  return { ...open, setEndOpen, setDoorsOpen };
}

function useIntakeDates(
  { initialFields, savedTimezonePreference, newDraft = false }: IntakeFieldsProps,
  form: RefObject<HTMLFormElement | null>,
  fields: EventIntakeFields,
  setFields: Dispatch<SetStateAction<EventIntakeFields>>,
  setPersisted: Dispatch<SetStateAction<string>>,
) {
  const timezoneAuthored = useRef(
    Boolean(initialFields.timezone || initialFields.eventDate || initialFields.start) || !newDraft,
  );
  const editingTimezoneAuthored = useRef(false);
  const editingTimezoneInitialized = useRef(false);
  const [editingTimezone, setEditingTimezone] = useState(() =>
    resolveEventTimezoneDefault({ savedPreference: savedTimezonePreference }),
  );
  const applyDefault = useCallback(
    (timezone: string) => {
      setFields((current) => {
        const next = { ...current, timezone };
        setPersisted((previous) =>
          previous === authoredSnapshot(current) ? authoredSnapshot(next) : previous,
        );
        return next;
      });
    },
    [setFields, setPersisted],
  );
  useEventTimezoneDefaults({
    savedPreference: savedTimezonePreference,
    newDraft,
    form,
    timezoneAuthored,
    editingTimezoneAuthored,
    initializedRef: editingTimezoneInitialized,
    setEditingTimezone,
    applyDefault,
  });
  const startAnchor = useRef(readIntakeInstant(initialFields, initialFields.start));

  const disclosures = useTimeDisclosures(initialFields, fields);

  return {
    timezoneAuthored,
    editingTimezoneAuthored,
    editingTimezone,
    setEditingTimezone,
    startAnchor,
    markTimezoneAuthored() {
      timezoneAuthored.current = true;
    },
    trackStart(next: EventIntakeFields) {
      startAnchor.current = readIntakeInstant(next, next.start) ?? startAnchor.current;
    },
    ...disclosures,
  };
}

export function useEventIntakeState(props: IntakeFieldsProps) {
  const {
    initialFields,
    initialRevision = 0,
    correction = false,
    connectorDraft = false,
    onDone,
    onGuardChange,
  } = props;
  const router = useRouter();
  const form = useRef<HTMLFormElement>(null);
  const performers = useEventPerformerEditor();
  const [fields, setFields] = useState(() => (initialFields.timeTba ? untimed(initialFields) : initialFields));
  const requiresStart =
    !(correction || connectorDraft) ||
    fields.timeTba !== true ||
    Boolean(fields.lineup?.some((row) => row.relativeTiming));
  const pendingInputs = useEventEditorPending();
  const [persisted, setPersisted] = useState(() =>
    authoredSnapshot(initialFields.timeTba ? untimed(initialFields) : initialFields),
  );
  const pendingRef = useRef(pendingInputs.pending);
  useLayoutEffect(() => {
    pendingRef.current = pendingInputs.pending;
  }, [pendingInputs.pending]);
  const dirty = hasUnsavedEventChanges({
    current: authoredSnapshot(fields),
    persisted,
    pendingInput: pendingInputs.pending,
  });
  const { requestLeave } = useEventEditorLeaveGuard({ dirty });
  const [completion, setCompletion] = useState<EventSubmitCompletion>();
  useEventSubmissionNavigation({ completion, consume: setCompletion, requestLeave, router, onDone });
  useEffect(() => {
    onGuardChange?.(requestLeave);
  }, [onGuardChange, requestLeave]);
  const identity = useSourceIdentity(fields);
  const dates = useIntakeDates(props, form, fields, setFields, setPersisted);
  const { setEndOpen } = dates;
  const steps: EventEditorStep[] = ["Details", "Lineup", "Review"];
  const [importOpen, setImportOpen] = useState(false);
  const focusExtractedDetails = useRef(false);
  const [activeStep, setActiveStep] = useState<EventEditorStep>(steps[0]);
  const [artwork, setArtwork] = useState<string>();
  // Keep the revision paired with the fields loaded when editing began.
  const [revision] = useState(initialRevision);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [duplicates, setDuplicates] = useState<Array<{ eventId: string; title: string; eventPath: string }>>(
    [],
  );
  useEffect(() => {
    if (!busy && !importOpen && focusExtractedDetails.current) {
      focusExtractedDetails.current = false;
      requestAnimationFrame(() =>
        form.current?.querySelector<HTMLElement>('[data-step="Details"] button, [name="title"]')?.focus(),
      );
    }
  }, [busy, importOpen]);
  const set = <K extends keyof EventIntakeFields>(key: K, value: EventIntakeFields[K]) =>
    setFields((current) => ({ ...current, [key]: value }));
  function reveal(step: EventEditorStep, selector: string) {
    setActiveStep(step);
    requestAnimationFrame(() => {
      const target = form.current?.querySelector<HTMLElement>(selector);
      const disclosure = target?.closest("details");
      if (disclosure) {
        disclosure.open = true;
        setEndOpen(true);
      }
      target?.focus();
    });
  }
  return {
    props,
    form,
    performers,
    fields,
    setFields,
    set,
    requiresStart,
    identity,
    dates,
    pendingInputs,
    pendingRef,
    dirty,
    setPersisted,
    setCompletion,
    revision,
    steps,
    activeStep,
    setActiveStep,
    reveal,
    busy,
    setBusy,
    message,
    setMessage,
    duplicates,
    setDuplicates,
    artwork,
    setArtwork,
    importOpen,
    setImportOpen,
    finishExtraction() {
      focusExtractedDetails.current = true;
      setActiveStep("Details");
      setImportOpen(false);
    },
  };
}

export type IntakeState = ReturnType<typeof useEventIntakeState>;
