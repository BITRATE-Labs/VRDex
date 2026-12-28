import { authoredSnapshot } from "@/lib/event-editor-persistence";
import { useCallback, useEffect, useRef, useState } from "react";
import { useAction, useConvex, useMutation, useQuery } from "convex/react";
import { api } from "@convex-generated-api";
import type { Id } from "../../../../../convex/_generated/dataModel";
import { type EventIntakePatch as EventIntakeFields } from "../../../../../packages/api-contracts/src/event-intake";
import { websiteIntakeCommand } from "@/lib/event-intake-source";
import { type EventSubmitCompletion } from "./use-event-intake-state";

export function useEventIntakeDraft(draftId?: string) {
  const convex = useConvex();
  const updateContribution = useMutation(api.eventCorrections.updateOwnContributedEvent);
  const published = useRef<
    | {
        completion: Extract<EventSubmitCompletion, { kind: "published" }>;
        fields: EventIntakeFields;
        revision?: number;
      }
    | undefined
  >(undefined);
  async function correctPublished(fields: EventIntakeFields) {
    const current = published.current;
    if (!current) throw new Error("CONTRIBUTOR_REQUIRED");
    if (current.revision === undefined)
      current.revision = (
        await convex.query(api.eventCorrections.getOwnContributedEvent, { eventId: current.completion.eventId })
      ).updatedAt;
    const patch = Object.fromEntries(
      Object.entries(fields).filter(
        ([key, value]) =>
          key !== "duplicateAcknowledgements" &&
          authoredSnapshot(value) !== authoredSnapshot(current.fields[key as keyof EventIntakeFields]),
      ),
    );
    if (Object.keys(patch).length) {
      const result = await updateContribution({
        eventId: current.completion.eventId,
        expectedUpdatedAt: current.revision,
        patch: Object.hasOwn(patch, "lineup") ? { ...patch, sharedLineup: true } : patch,
        duplicateAcknowledgements: fields.duplicateAcknowledgements?.map((id) => id as Id<"events">),
      });
      current.revision = result.updatedAt;
      current.fields = fields;
    }
    return current.completion;
  }
  const viewer = useQuery(api.accounts.viewer);
  const loaded = useQuery(api.eventIntake.getEventIntakeDraft, draftId ? { draftId } : "skip");
  const personal = useQuery(
    api.discordPersonalIntake.getSubmission,
    loaded?.personalSubmissionId ? { draftId: loaded._id } : "skip",
  );
  const managedEvents = useQuery(
    api.events.listManagedEvents,
    loaded?.personalSubmissionId ? { limit: 100 } : "skip",
  );
  const ownerPublish = useMutation(api.discordPersonalIntake.publishReviewedDraft);
  const selectTarget = useMutation(api.discordPersonalIntake.selectUpdateTarget);
  const discardPersonal = useMutation(api.discordPersonalIntake.discard);
  const [personalReady, setPersonalReady] = useState(false);
  const [personalBusy, setPersonalBusy] = useState(false);
  const [preparationVersion, setPreparationVersion] = useState<number>();
  const [personalFailed, setPersonalFailed] = useState(false);
  const [preparationExpired, setPreparationExpired] = useState(false);
  const [selectingUpdate, setSelectingUpdate] = useState(false);
  const [artworkChoice, setArtworkChoice] = useState<"keep" | "replace" | "remove" | null>(null);
  const [formEpoch, setFormEpoch] = useState(0);
  const prepareRequested = useRef<string | undefined>(undefined);
  const personalGuard = useRef<((navigate: () => void) => boolean) | undefined>(undefined);
  const save = useMutation(api.eventIntake.saveEventIntakeDraft);
  const publish = useAction(api.eventIntake.publishEventIntake);
  const publishHeld = useMutation(api.eventIntakeHeld.publish);
  const [publishingHeld, setPublishingHeld] = useState(false);
  const saved = useRef<{ draftId: Id<"eventIntakeDrafts">; version: number; fields: string } | null>(null);
  const preparePersonal = useCallback(
    async (options: { attachmentId?: string; skipPoster?: boolean; retry?: boolean } = {}) => {
      if (!loaded) return;
      setPersonalBusy(true);
      setPersonalFailed(false);
      setPreparationExpired(false);
      try {
        const current = await convex.query(api.eventIntake.getEventIntakeDraft, { draftId: loaded._id });
        if (!current) throw new Error("DRAFT_ACCESS");
        const result = await websiteIntakeCommand(
          "discord_source_prepare",
          { draftId: loaded._id, expectedVersion: current.version, ...options },
          AbortSignal.timeout(300_000),
        );
        if (result.preparationStatus === "choose_poster") {
          setPersonalReady(false);
          return;
        }
        if (result.preparationStatus === "processing") return;
        saved.current = null;
        setPreparationVersion(result.version);
        setPersonalFailed(result.preparationStatus === "failed");
      } catch {
        setPersonalFailed(true);
        saved.current = null;
        try {
          const current = await convex.query(api.eventIntake.getEventIntakeDraft, { draftId: loaded._id });
          if (current) setPreparationVersion(current.version);
          else setPersonalReady(true);
        } catch {
          setPersonalReady(true);
        }
      } finally {
        setPersonalBusy(false);
      }
    },
    [convex, loaded],
  );
  useEffect(() => {
    if (!loaded?.personalSubmissionId || !personal) return;
    if (personalBusy) return;
    if (preparationVersion !== undefined) {
      if (loaded.version < preparationVersion) return;
      setPersonalReady(true);
      setFormEpoch((value) => value + 1);
      setPreparationVersion(undefined);
      return;
    }
    if (personal.status === "ready" || personal.status === "failed") {
      setPersonalReady(true);
      return;
    }
    if (
      personal.status === "pending" &&
      personal.attachments.length <= 1 &&
      prepareRequested.current !== loaded._id
    ) {
      prepareRequested.current = loaded._id;
      void preparePersonal();
    }
  }, [loaded, personal, personalBusy, preparationVersion, preparePersonal]);
  useEffect(() => {
    if (personal?.status !== "processing" || !personal.preparationExpiresAt) return;
    const timer = window.setTimeout(
      () => {
        setPreparationExpired(true);
        setPersonalFailed(true);
        setPersonalReady(true);
      },
      Math.max(0, personal.preparationExpiresAt - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [personal?.status, personal?.preparationExpiresAt]);
  const request = useRef<{ key: string; version: number } | null>(null);
  async function saveFields(fields: EventIntakeFields, initialVersion: number) {
    const serialized = JSON.stringify(fields);
    if (saved.current?.fields === serialized) return saved.current;
    const current = saved.current ?? (loaded ? { draftId: loaded._id, version: initialVersion } : null);
    // Time TBA on a connector draft with no start is the form's reading, not a staff decision: publication derives it again.
    const derivedTimeTba = loaded?.connectorId && !loaded.fields.timeTba && !fields.start;
    const result = await save({
      ...(current ? { draftId: current.draftId, expectedVersion: current.version } : {}),
      patch: {
        ...fields,
        ...(fields.lineup !== undefined ? { sharedLineup: true } : {}),
        ...(derivedTimeTba ? { timeTba: undefined } : {}),
      },
    });
    saved.current = { ...result, fields: serialized };
    window.history.replaceState(window.history.state, "", `/events/new?draft=${result.draftId}`);
    return saved.current;
  }
  const guardPersonal = (action: () => void) => {
    if (personalGuard.current) personalGuard.current(action);
    else action();
  };
  const changeTarget = async (eventId?: string) => {
    if (!loaded) return;
    setPersonalBusy(true);
    setPersonalFailed(false);
    try {
      const current = await convex.query(api.eventIntake.getEventIntakeDraft, { draftId: loaded._id });
      if (!current) throw new Error("DRAFT_ACCESS");
      const selected = await selectTarget({
        draftId: loaded._id,
        expectedVersion: current.version,
        ...(eventId ? { eventId: eventId as Id<"events"> } : {}),
      });
      saved.current = null;
      setPreparationVersion(selected.version);
      setSelectingUpdate(Boolean(eventId));
    } catch {
      setPersonalFailed(true);
    } finally {
      setPersonalBusy(false);
    }
  };
  return {
    convex,
    published,
    correctPublished,
    viewer,
    loaded,
    personal,
    managedEvents,
    ownerPublish,
    discardPersonal,
    personalReady,
    personalBusy,
    personalFailed,
    setPersonalFailed,
    preparationExpired,
    selectingUpdate,
    setSelectingUpdate,
    artworkChoice,
    setArtworkChoice,
    formEpoch,
    registerGuard(guard: NonNullable<typeof personalGuard.current>) {
      personalGuard.current = guard;
    },
    publish,
    publishHeld,
    publishingHeld,
    setPublishingHeld,
    saved,
    preparePersonal,
    request,
    saveFields,
    guardPersonal,
    changeTarget,
    preparationVersion,
  };
}

export type IntakeDraft = ReturnType<typeof useEventIntakeDraft>;
