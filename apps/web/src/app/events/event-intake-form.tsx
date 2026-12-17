"use client";

import { type ReactNode } from "react";
import { PersonalIntakeControls } from "./personal-intake-controls";
import Link from "next/link";
import { useConvexAuth } from "convex/react";
import { heldImportTimeTba } from "../../../../../packages/api-contracts/src/event-intake";
import { Notice } from "@/components/ui/notice";
import { EventIntakeFieldsForm } from "./event-intake-fields";
import { useEventIntakeDraft, type IntakeDraft } from "./use-event-intake-draft";
import { intakeSourceAction, publishIntake } from "./event-intake-commands";

export { EventIntakeFieldsForm } from "./event-intake-fields";
export { IntakeTime } from "./intake-time";
export type { EventSubmitCompletion } from "./use-event-intake-state";

function preparingSubmission({ personal, personalBusy, preparationExpired }: IntakeDraft) {
  return personalBusy || (personal?.status === "processing" && !preparationExpired);
}

function personalPresentation(draft: IntakeDraft, loaded: NonNullable<IntakeDraft["loaded"]>) {
  const { personal, personalFailed, selectingUpdate, artworkChoice } = draft;
  return {
    busy: preparingSubmission(draft),
    failed: personalFailed || personal?.status === "failed",
    attachments: loaded.fields.posterSourceId === undefined ? (personal?.attachments ?? []) : [],
    mode: personal?.target || selectingUpdate ? ("update" as const) : ("create" as const),
    eventId: personal?.target?.eventId,
    artwork: artworkChoice ?? (loaded.artworkAssetId ? ("replace" as const) : ("keep" as const)),
  };
}

function personalIntakeControls(draft: IntakeDraft) {
  const {
    loaded,
    personalReady,
    managedEvents,
    guardPersonal,
    preparePersonal,
    changeTarget,
    setSelectingUpdate,
    setArtworkChoice,
    discardPersonal,
    saved,
    setPersonalFailed,
  } = draft;
  return loaded?.personalSubmissionId ? (
    <PersonalIntakeControls
      ready={personalReady}
      {...personalPresentation(draft, loaded)}
      events={(managedEvents ?? []).map((event) => ({ eventId: event.eventId, title: event.title }))}
      onPrepare={(options) =>
        guardPersonal(() => {
          void preparePersonal(options);
        })
      }
      onMode={(mode) =>
        guardPersonal(() => {
          if (mode === "create") void changeTarget();
          else setSelectingUpdate(true);
        })
      }
      onEvent={(eventId) =>
        guardPersonal(() => {
          if (eventId) void changeTarget(eventId);
        })
      }
      onArtwork={setArtworkChoice}
      onDiscard={() =>
        guardPersonal(() => {
          void discardPersonal({
            draftId: loaded._id,
            expectedVersion: saved.current?.version ?? loaded.version,
          })
            .then(() => {
              window.location.assign("/account/events");
            })
            .catch(() => setPersonalFailed(true));
        })
      }
    />
  ) : null;
}

function draftFields(draft: IntakeDraft, initialCommunitySlug?: string) {
  const { loaded } = draft;
  // A connector import with no clock is date-only, the same reading row Publish takes.
  const connectorFields = loaded?.connectorId
    ? { ...loaded.fields, timeTba: heldImportTimeTba(loaded.fields) }
    : undefined;
  return connectorFields ?? loaded?.fields ?? { communitySlug: initialCommunitySlug, timeTba: false };
}

function ConnectedIntake({
  draftId,
  initialCommunitySlug,
  heading,
}: {
  draftId?: string;
  initialCommunitySlug?: string;
  heading?: ReactNode;
}) {
  const draft = useEventIntakeDraft(draftId);
  const { loaded, publishingHeld, personal, personalReady } = draft;
  if (draftId && loaded === undefined)
    return (
      <>
        {heading}
        <p aria-busy="true">Loading draft…</p>
      </>
    );
  // Published imports can read as null before their redirect runs.
  if (draftId && loaded === null && !publishingHeld)
    return (
      <>
        {heading}
        <Notice>Unavailable</Notice>
      </>
    );
  const personalControls = personalIntakeControls(draft);
  if (loaded?.personalSubmissionId && (!personal || !personalReady))
    return (
      <>
        {heading}
        {personalControls}
      </>
    );
  return (
    <DraftEditor
      draft={draft}
      draftId={draftId}
      heading={heading}
      initialCommunitySlug={initialCommunitySlug}
      personalControls={personalControls}
    />
  );
}

function DraftEditor({
  draft,
  draftId,
  heading,
  initialCommunitySlug,
  personalControls,
}: {
  draft: IntakeDraft;
  draftId?: string;
  heading?: ReactNode;
  initialCommunitySlug?: string;
  personalControls: ReactNode;
}) {
  const { loaded, personal } = draft;
  const { preparationVersion, formEpoch, registerGuard, viewer, published, correctPublished, saveFields } =
    draft;
  const sourceAction = intakeSourceAction(draft);
  return (
    <fieldset
      disabled={preparingSubmission(draft) || preparationVersion !== undefined}
      className="m-0 min-w-0 border-0 p-0"
    >
      <EventIntakeFieldsForm
        key={formEpoch}
        heading={heading}
        sourceControls={personalControls}
        personalImport={Boolean(loaded?.personalSubmissionId)}
        correction={Boolean(personal?.target)}
        onGuardChange={registerGuard}
        savedTimezonePreference={viewer?.user.defaultEventTimezone}
        newDraft={!draftId}
        connectorDraft={Boolean(loaded?.connectorId)}
        initialFields={draftFields(draft, initialCommunitySlug)}
        initialRevision={loaded?.version}
        onSource={sourceAction}
        initialArtworkSourceId={loaded?.artworkSourceId}
        onSave={async (fields, revision) => {
          if (published.current) await correctPublished(fields);
          else await saveFields(fields, revision);
        }}
        onPublish={(fields, revision) => publishIntake(draft, fields, revision)}
      />
    </fieldset>
  );
}

export function EventIntakeForm(props: {
  draftId?: string;
  initialCommunitySlug?: string;
  heading?: ReactNode;
}) {
  const auth = useConvexAuth();
  if (auth.isLoading)
    return (
      <>
        {props.heading}
        <p aria-busy="true">Loading…</p>
      </>
    );
  if (!auth.isAuthenticated)
    return (
      <>
        {props.heading}
        <Link
          href={`/sign-in?returnTo=${encodeURIComponent(`/events/new?${new URLSearchParams({ ...(props.draftId ? { draft: props.draftId } : {}), ...(props.initialCommunitySlug ? { community: props.initialCommunitySlug } : {}) })}`)}`}
        >
          Sign in
        </Link>
      </>
    );
  return (
    <div className="ph-no-capture" data-ph-no-capture>
      <ConnectedIntake {...props} />
    </div>
  );
}
