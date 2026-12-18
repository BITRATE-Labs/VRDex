"use client";

import { EventEditorPendingContext } from "./use-event-editor-leave-guard";
import Link from "next/link";
import type { ReactNode } from "react";
import { useConvexAuth, useQuery } from "convex/react";
import { api } from "@convex-generated-api";
import { AdminModeControl } from "@/components/ui/admin-mode-control";
import { buttonVariants, Button } from "@/components/ui/button";
import { Card, Eyebrow, SectionTitle } from "@/components/ui/card";
import { Notice } from "@/components/ui/notice";
import { formatZonedDateTimeInput } from "@/lib/calendar/zoned-date-time";
import { EventEditorSteps } from "./event-editor-steps";
import { EventEditorPreview } from "./event-editor-preview";
import { type EditableEvent, storedTimeOccurrence, type EditorProps } from "./event-editor-model";
import { useEventEditorState, type EventEditorState } from "./use-event-editor-state";
import { previewEventClock, lineupEditing, type EditorSectionProps } from "./event-editor-schedule";
import { EditorDetails } from "./event-editor-details";
import { EditorLineup } from "./event-editor-lineup";
import { EditorReview } from "./event-editor-review";
import { editorSubmission } from "./event-editor-submit";

export type { EditableEvent } from "./event-editor-model";

const convexUrl = process.env.NEXT_PUBLIC_CONVEX_URL;

function DisabledEventEditorPanel() {
  return (
    <Card surface="dashed">
      <Eyebrow>Event editor</Eyebrow>
      <SectionTitle className="mt-4 text-2xl tracking-[-0.03em]">Convex URL not configured</SectionTitle>
      <p className="mt-3 text-sm leading-7 text-muted">
        Run <code className="font-mono text-[0.95em]">pnpm bootstrap:backend:local</code> before testing event
        creation locally.
      </p>
    </Card>
  );
}

function SignInRequiredEventEditorPanel() {
  return (
    <Card surface="dashed">
      <Eyebrow>Event editor</Eyebrow>
      <SectionTitle className="mt-4 text-2xl tracking-[-0.03em]">Sign-in required</SectionTitle>
    </Card>
  );
}

function EditorPreview({ editor, display }: EditorSectionProps) {
  const { communitySlug } = editor.inputs;
  const { community, world, location, preview } = editor.details;
  const { eventDate, timeTba, timezone, editingTimezone } = editor.schedule;
  const { performers } = editor.lineup;
  const { previewStart, previewEndAt } = display.clock;
  const { displayRows, timings } = display.runningOrder;
  function previewTime(timestamp: number) {
    const local = formatZonedDateTimeInput(timestamp, timezone || editingTimezone);
    const instantOccurrence = storedTimeOccurrence(timestamp, timezone || editingTimezone);
    return {
      time: local.slice(11, 16),
      dayOffset: Math.round(
        (Date.parse(`${local.slice(0, 10)}T00:00:00Z`) - Date.parse(`${eventDate}T00:00:00Z`)) / 86_400_000,
      ),
      ...(instantOccurrence ? { occurrence: instantOccurrence } : {}),
    };
  }
  const previewFields = {
    ...preview,
    worldSlug: location.worldSlug,
    venueLabel: location.venueLabel,
    communitySlug,
    eventDate,
    timezone: timezone || (previewStart === undefined ? "" : editingTimezone),
    timeTba,
    start: previewStart === undefined ? null : previewTime(previewStart),
    end: previewEndAt === undefined ? null : previewTime(previewEndAt),
    lineup: [
      ...displayRows.map((item, index) => {
        const startAt = timings[index]?.startAt;
        return item.kind === "untimed"
          ? {
              clientKey: item.row.clientKey,
              performerLabel: item.row.performerLabel || performers.person(item.row.personSlug)?.title || "",
            }
          : {
              clientKey: item.row.id,
              performerLabel: item.row.displayLabel || performers.person(item.row.personSlug)?.title || "",
              ...(startAt === undefined
                ? {}
                : previewStart === undefined && timings[index]?.endAt !== undefined
                  ? {
                      relativeTiming: {
                        offsetMinutes: startAt / 60_000,
                        durationMinutes: (timings[index]!.endAt! - startAt) / 60_000,
                      },
                    }
                  : previewStart === undefined
                    ? {}
                    : { start: previewTime(startAt) }),
            };
      }),
    ]
      .filter((row) => row.performerLabel)
      .map((row, position) => ({ ...row, position })),
  };
  return (
    <EventEditorPreview
      editingTimezone={editingTimezone}
      fields={previewFields}
      artwork={preview.artwork || undefined}
      community={community}
      world={world}
    />
  );
}

function EditorNavigation({ editor }: { editor: EventEditorState }) {
  const { activeStep, setActiveStep } = editor.navigation;
  const { status, isPublished, isSubmitting } = editor.persistence;
  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        {activeStep !== "Details" ? (
          <Button
            type="button"
            size="lg"
            variant="secondary"
            onClick={() => setActiveStep(activeStep === "Review" ? "Lineup" : "Details")}
          >
            Back
          </Button>
        ) : null}
        <span className="mr-auto text-sm text-muted">
          {["Details", "Lineup", "Review"].indexOf(activeStep) + 1} / 3
        </span>
        {activeStep !== "Review" ? (
          <Button type="submit" name="intent" value="continue" size="lg">
            Continue
          </Button>
        ) : null}
        <Button disabled={isSubmitting} name="intent" size="lg" type="submit" value="draft" variant="secondary">
          {isPublished ? "Unpublish and save draft" : "Save draft"}
        </Button>
        {status.kind === "success" ? (
          <Link className={buttonVariants({ size: "lg", variant: "secondary" })} href={status.result.eventPath}>
            View {status.result.eventPath}
          </Link>
        ) : null}
      </div>

      {status.kind === "error" ? <Notice variant="error">{status.message}</Notice> : null}
    </>
  );
}

function ConnectedEventEditorForm(props: EditorProps) {
  const editor = useEventEditorState(props);
  const { heading } = editor.inputs;
  const { activeStep, setActiveStep, formRef, pendingInputs, dirty } = editor.navigation;
  const { audit } = editor.records;
  const clock = previewEventClock(editor);
  const display = { clock, runningOrder: lineupEditing(editor, clock) };
  const onSubmit = editorSubmission(editor, display.runningOrder.endConflict);
  if (audit instanceof Error) {
    return (
      <section className="space-y-4">
        <h1 className="text-2xl font-semibold">Edit event</h1>
        <AdminModeControl placement="gate" />
      </section>
    );
  }
  return (
    <EventEditorPendingContext.Provider value={pendingInputs.register}>
      <form ref={formRef} data-event-dirty={dirty} className="grid gap-8" noValidate onSubmit={onSubmit}>
        <EventEditorSteps
          heading={heading}
          steps={["Details", "Lineup", "Review"]}
          activeStep={activeStep}
          onSelect={setActiveStep}
          preview={<EditorPreview editor={editor} display={display} />}
        >
          <EditorDetails editor={editor} display={display} />
          <EditorLineup editor={editor} display={display} />
          <EditorReview editor={editor} display={display} />
        </EventEditorSteps>
        <EditorNavigation editor={editor} />
      </form>
    </EventEditorPendingContext.Provider>
  );
}

export function EventEditorForm({
  communitySlug,
  communityName,
  demoMode = false,
  event,
  heading,
  savedTimezonePreference,
}: {
  communitySlug: string;
  communityName?: string;
  demoMode?: boolean;
  event?: EditableEvent;
  heading?: ReactNode;
  savedTimezonePreference?: string | null;
}) {
  if (demoMode) {
    return (
      <ConnectedEventEditorForm
        communitySlug={communitySlug}
        communityName={communityName}
        demoMode
        event={event}
        heading={heading}
        savedTimezonePreference={savedTimezonePreference}
      />
    );
  }

  if (!convexUrl) {
    return (
      <>
        {heading}
        <DisabledEventEditorPanel />
      </>
    );
  }

  return (
    <AuthenticatedEventEditorForm
      communitySlug={communitySlug}
      communityName={communityName}
      event={event}
      heading={heading}
    />
  );
}

function AuthenticatedEventEditorForm({
  communitySlug,
  communityName,
  event,
  heading,
}: {
  communitySlug: string;
  communityName?: string;
  event?: EditableEvent;
  heading?: ReactNode;
}) {
  const { isAuthenticated, isLoading } = useConvexAuth();

  if (isLoading) {
    return (
      <>
        {heading}
        <p className="text-sm text-muted">Loading sign-in state...</p>
      </>
    );
  }

  if (!isAuthenticated) {
    return (
      <>
        {heading}
        <SignInRequiredEventEditorPanel />
      </>
    );
  }

  return (
    <AuthenticatedConnectedEventEditorForm
      communitySlug={communitySlug}
      communityName={communityName}
      event={event}
      heading={heading}
    />
  );
}

function AuthenticatedConnectedEventEditorForm(props: {
  communitySlug: string;
  communityName?: string;
  event?: EditableEvent;
  heading?: ReactNode;
}) {
  const viewer = useQuery(api.accounts.viewer);
  return <ConnectedEventEditorForm {...props} savedTimezonePreference={viewer?.user.defaultEventTimezone} />;
}
