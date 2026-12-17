import { ArrowUpRight } from "lucide-react";
import { eventTimezoneLabel } from "@/lib/event-timezones";
import type { ChangeEvent } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Field, FieldText, Input, Select } from "@/components/ui/field";
import { Notice } from "@/components/ui/notice";
import { ViewerLocalEventDateTime } from "../_components/viewer-local-event-times";
import { EventWatchFields } from "./event-media-fields";
import { EditorSection } from "./event-editor-steps";
import { EventCommunitySummary } from "./event-editor-preview";
import {
  applyVrcdnOutputAccountDefaults,
  eventEditorErrorMessage,
  optionalString,
  eventTargetValue,
  eventTargetChecked,
} from "./event-editor-model";
import { type EventEditorState } from "./use-event-editor-state";
import { type EditorSectionProps } from "./event-editor-schedule";
import { EditorDisclosure } from "./event-editor-details";
import { EditorConflict } from "./event-editor-lineup";

function formatPrivateTimestamp(timestamp: number | undefined): string {
  if (timestamp === undefined) {
    return "Not set";
  }

  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(timestamp));
}

function formatMachineValue(value: string | number | undefined): string {
  if (value === undefined) {
    return "Not recorded";
  }

  return String(value).replaceAll("_", " ");
}

function shortTaskId(value: string | undefined): string {
  if (value === undefined) {
    return "Not recorded";
  }

  return value.split("/").at(-1) ?? value;
}

function chooseVisibleWorkerSession<Session extends { status: string; updatedAt: number }>(
  sessions: Session[],
): Session | undefined {
  return (
    sessions.find((session) => ["starting", "live", "hold", "fallback", "stopping"].includes(session.status)) ??
    sessions[0]
  );
}

function OutputSettings({ editor }: { editor: EventEditorState }) {
  const { event } = editor.inputs;
  const { watchMode } = editor.media;
  const {
    vrcdnOutput,
    setVrcdnOutput,
    setPersistedVrcdnOutput,
    authoredVrcdnOutputFieldsRef,
    vrcdnOutputStatus,
    setVrcdnOutputStatus,
    updateVrcdnOutputField,
    configureVrcdnOutput,
  } = editor.output;
  const { outputs, vrcdnOutputAccounts, eventMediaControlStatus } = editor.records;
  const { currentSlug, startTransition } = editor.persistence;
  async function onSaveVrcdnOutput() {
    if (event === undefined || watchMode !== "event_stream") {
      return;
    }

    setVrcdnOutputStatus({ kind: "submitting" });

    try {
      const outputAccount = optionalString(vrcdnOutput.outputAccount);
      const label = optionalString(vrcdnOutput.label);
      const browserUrl = optionalString(vrcdnOutput.browserUrl);
      const standaloneUrl = optionalString(vrcdnOutput.standaloneUrl);
      const pcUrl = optionalString(vrcdnOutput.pcUrl);

      if (outputAccount === undefined) {
        throw new Error("Output account is required.");
      }

      if (label === undefined) {
        throw new Error("Output label is required.");
      }

      if (browserUrl === undefined) {
        throw new Error("Watch preview URL is required.");
      }

      if (!vrcdnOutput.authorized) {
        throw new Error("Confirm you are authorized to publish this output.");
      }

      await configureVrcdnOutput({
        currentSlug: currentSlug!,
        key: "main-vrcdn",
        label,
        outputAccountKey: outputAccount,
        playbackLinks: [
          { platform: "browser" as const, label, url: browserUrl },
          ...(standaloneUrl === undefined
            ? []
            : [{ platform: "standalone" as const, label: "Quest stream", url: standaloneUrl }]),
          ...(pcUrl === undefined ? [] : [{ platform: "pc" as const, label: "PC stream", url: pcUrl }]),
        ],
        sourceConsentAccepted: true,
        destinationAuthorityAccepted: true,
        providerRulesAccepted: true,
        rightsClearedMediaAccepted: true,
      });

      // This command persists only output configuration, using the values captured
      // by this request. Newer output and event edits keep their own dirty state.
      setPersistedVrcdnOutput(vrcdnOutput);
      startTransition(() => setVrcdnOutputStatus({ kind: "success" }));
    } catch (error) {
      startTransition(() => setVrcdnOutputStatus({ kind: "error", message: eventEditorErrorMessage(error) }));
    }
  }

  const vrcdnOutputAccountOptions = vrcdnOutputAccounts ?? [];
  const vrcdnOutputAccountsLoading = outputs === undefined;
  const canSaveVrcdnOutput =
    eventMediaControlStatus?.outputConfigurationLocked === false &&
    vrcdnOutputStatus.kind !== "submitting" &&
    !vrcdnOutputAccountsLoading &&
    vrcdnOutputAccountOptions.length > 0;

  function onVrcdnOutputAccountChange(changeEvent: ChangeEvent<HTMLSelectElement>) {
    const value = eventTargetValue(changeEvent);
    authoredVrcdnOutputFieldsRef.current.add("outputAccount");
    const account = vrcdnOutputAccountOptions.find((option) => option.key === value);

    if (account === undefined) {
      setVrcdnOutput((current) => ({ ...current, outputAccount: value }));
      return;
    }

    setVrcdnOutput((current) => applyVrcdnOutputAccountDefaults(current, account));
  }

  return (
    <Card className="grid gap-4" padding="sm" surface="strong">
      <div>
        <h3 className="text-xl font-semibold tracking-[-0.03em]">VRCDN output</h3>
        <p className="mt-2 text-xs leading-5 text-muted">
          Managed output links can be promoted when the event watch surface is enabled.
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field>
          Output account
          <Select
            disabled={vrcdnOutputAccountsLoading || vrcdnOutputAccountOptions.length === 0}
            onChange={onVrcdnOutputAccountChange}
            value={vrcdnOutput.outputAccount}
          >
            {vrcdnOutputAccountsLoading ? <option value="">Loading accounts...</option> : null}
            {!vrcdnOutputAccountsLoading && vrcdnOutputAccountOptions.length === 0 ? (
              <option value="">
                {outputs instanceof Error ? "Accounts unavailable" : "No accounts configured"}
              </option>
            ) : null}
            {vrcdnOutputAccountOptions.map((account) => (
              <option key={account.key} value={account.key}>
                {account.label}
              </option>
            ))}
          </Select>
          <FieldText>Use the output account assigned for this event.</FieldText>
        </Field>
        <Field>
          Output label
          <Input
            onChange={(changeEvent) => {
              const value = eventTargetValue(changeEvent);
              updateVrcdnOutputField("label", value);
            }}
            placeholder="Event stream"
            value={vrcdnOutput.label}
          />
        </Field>
      </div>

      <Field>
        Watch preview URL
        <Input
          onChange={(changeEvent) => {
            const value = eventTargetValue(changeEvent);
            updateVrcdnOutputField("browserUrl", value);
          }}
          placeholder="https://panel.vrcdn.live/preview/name"
          value={vrcdnOutput.browserUrl}
        />
      </Field>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field>
          Quest stream URL
          <Input
            onChange={(changeEvent) => {
              const value = eventTargetValue(changeEvent);
              updateVrcdnOutputField("standaloneUrl", value);
            }}
            placeholder="https://stream.vrcdn.live/live/name.live.ts"
            value={vrcdnOutput.standaloneUrl}
          />
        </Field>
        <Field>
          PC stream URL
          <Input
            onChange={(changeEvent) => {
              const value = eventTargetValue(changeEvent);
              updateVrcdnOutputField("pcUrl", value);
            }}
            placeholder="rtspt://stream.vrcdn.live/live/name"
            value={vrcdnOutput.pcUrl}
          />
        </Field>
      </div>

      <label className="flex gap-3 rounded-control border border-border bg-surface-strong p-4 text-sm leading-6">
        <input
          checked={vrcdnOutput.authorized}
          className="mt-1 h-4 w-4 flex-none accent-accent"
          onChange={(changeEvent) => {
            const checked = eventTargetChecked(changeEvent);
            updateVrcdnOutputField("authorized", checked);
          }}
          type="checkbox"
        />
        <span>I confirm I am authorized to publish this event through the selected output account.</span>
      </label>

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <Button disabled={!canSaveVrcdnOutput} onClick={onSaveVrcdnOutput} type="button" variant="secondary">
          {vrcdnOutputStatus.kind === "submitting" ? "Saving output..." : "Save output account"}
        </Button>
        {vrcdnOutputStatus.kind === "success" ? <span className="text-sm text-muted">Output saved.</span> : null}
      </div>

      {vrcdnOutputStatus.kind === "error" ? <Notice variant="error">{vrcdnOutputStatus.message}</Notice> : null}
    </Card>
  );
}

function WorkerStatus({ editor }: { editor: EventEditorState }) {
  const { eventMediaControlStatus } = editor.records;
  const visibleWorkerSession = chooseVisibleWorkerSession(eventMediaControlStatus?.sessions ?? []);
  const visibleWorkerOutput = eventMediaControlStatus?.outputs.find(
    (output) => output.outputId === visibleWorkerSession?.outputId,
  );

  return (
    // Private — worker runtime, task id, status reasons, artifact labels and
    // URLs, and the output-account key — as is the VRCDN output card above
    // it. Both are covered by `app/events/layout.tsx` rather than marked
    // here: marking one card at a time is exactly how the card above kept
    // leaking after this one was fixed.
    <Card className="grid gap-4" padding="sm" surface="dashed">
      <div>
        <h3 className="text-xl font-semibold tracking-[-0.03em]">Worker status</h3>
        <p className="mt-2 text-xs leading-5 text-muted">
          Private event-media status for the selected output account.
        </p>
      </div>

      {eventMediaControlStatus === undefined ? (
        <p className="text-sm text-muted">Loading worker status...</p>
      ) : eventMediaControlStatus.program === null ? (
        <p className="text-sm text-muted">No worker has been scheduled for this event.</p>
      ) : (
        <>
          <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-control border border-border bg-surface-strong p-3">
              <dt className="text-xs text-muted">State</dt>
              <dd className="mt-1 text-sm font-medium capitalize text-foreground">
                {formatMachineValue(eventMediaControlStatus.program.state)}
              </dd>
            </div>
            <div className="rounded-control border border-border bg-surface-strong p-3">
              <dt className="text-xs text-muted">Output</dt>
              <dd className="mt-1 text-sm font-medium text-foreground">
                {visibleWorkerOutput?.label ?? "Not selected"}
              </dd>
            </div>
            <div className="rounded-control border border-border bg-surface-strong p-3">
              <dt className="text-xs text-muted">Session</dt>
              <dd className="mt-1 text-sm font-medium capitalize text-foreground">
                {formatMachineValue(visibleWorkerSession?.status)}
              </dd>
            </div>
            <div className="rounded-control border border-border bg-surface-strong p-3">
              <dt className="text-xs text-muted">Task</dt>
              <dd className="mt-1 text-sm font-medium capitalize text-foreground">
                {formatMachineValue(visibleWorkerSession?.workerTaskStatus)}
              </dd>
            </div>
          </dl>

          {visibleWorkerSession === undefined ? (
            <p className="text-sm text-muted">No worker session has reported status yet.</p>
          ) : (
            <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <div className="rounded-control border border-border bg-surface-strong p-3">
                <dt className="text-xs text-muted">Scheduled start</dt>
                <dd className="mt-1 text-sm text-foreground">
                  {formatPrivateTimestamp(visibleWorkerSession.scheduledStartAt)}
                </dd>
              </div>
              <div className="rounded-control border border-border bg-surface-strong p-3">
                <dt className="text-xs text-muted">Ready deadline</dt>
                <dd className="mt-1 text-sm text-foreground">
                  {formatPrivateTimestamp(visibleWorkerSession.readyDeadlineAt)}
                </dd>
              </div>
              <div className="rounded-control border border-border bg-surface-strong p-3">
                <dt className="text-xs text-muted">Last update</dt>
                <dd className="mt-1 text-sm text-foreground">
                  {formatPrivateTimestamp(visibleWorkerSession.updatedAt)}
                </dd>
              </div>
              <div className="rounded-control border border-border bg-surface-strong p-3">
                <dt className="text-xs text-muted">Worker runtime</dt>
                <dd className="mt-1 text-sm text-foreground">
                  {formatMachineValue(visibleWorkerSession.workerRuntime)}
                </dd>
              </div>
              <div className="rounded-control border border-border bg-surface-strong p-3">
                <dt className="text-xs text-muted">Task ID</dt>
                <dd className="mt-1 break-all font-mono text-xs text-foreground">
                  {shortTaskId(visibleWorkerSession.workerTaskId)}
                </dd>
              </div>
              <div className="rounded-control border border-border bg-surface-strong p-3">
                <dt className="text-xs text-muted">Queued commands</dt>
                <dd className="mt-1 text-sm text-foreground">{eventMediaControlStatus.queuedCommandCount}</dd>
              </div>
            </dl>
          )}

          {visibleWorkerSession?.workerTaskStatusReason ? (
            <Notice>{visibleWorkerSession.workerTaskStatusReason}</Notice>
          ) : null}

          {visibleWorkerSession?.artifactLinks.length ? (
            <div className="grid gap-2">
              <h4 className="text-sm font-semibold text-foreground">Artifacts</h4>
              <div className="grid gap-2">
                {visibleWorkerSession.artifactLinks.map((artifact) =>
                  artifact.url.startsWith("https://") ? (
                    <a
                      className="rounded-control border border-border bg-surface-strong px-3 py-2 text-sm font-medium text-foreground underline-offset-4 hover:underline"
                      href={artifact.url}
                      key={`${artifact.type}:${artifact.url}`}
                      rel="noreferrer"
                      target="_blank"
                    >
                      {artifact.label}
                    </a>
                  ) : (
                    <code
                      className="break-all rounded-control border border-border bg-surface-strong px-3 py-2 text-xs text-foreground"
                      key={`${artifact.type}:${artifact.url}`}
                    >
                      {artifact.label}: {artifact.url}
                    </code>
                  ),
                )}
              </div>
            </div>
          ) : (
            <p className="text-sm text-muted">No artifacts recorded.</p>
          )}
        </>
      )}
    </Card>
  );
}

function EventOperations({ editor }: { editor: EventEditorState }) {
  const { communitySlug, event } = editor.inputs;
  const { eventAudit } = editor.records;
  const {
    setEventCancelled,
    currentSlug,
    setStatus,
    savedEventVersionRef,
    cancellationReason,
    setCancellationReason,
    eventStatus,
    setEventStatus,
    isPublished,
    startTransition,
    isSubmitting,
  } = editor.persistence;
  async function onSetCancelled(cancelled: boolean) {
    if (event === undefined) {
      return;
    }
    if (cancelled && !window.confirm("Cancel event")) return;

    setStatus({ kind: "submitting" });
    try {
      const result = await setEventCancelled({
        currentSlug: currentSlug!,
        cancelled,
        ...(cancelled ? { reason: cancellationReason } : {}),
      });
      if (savedEventVersionRef.current === result.previousUpdatedAt)
        savedEventVersionRef.current = result.updatedAt;
      setEventStatus(result.eventStatus);
      startTransition(() =>
        setStatus({
          kind: "success",
          result: {
            eventPath: isPublished
              ? `/${communitySlug}/events/${currentSlug}`
              : `/${communitySlug}/events/${currentSlug}/edit`,
            slug: currentSlug!,
          },
        }),
      );
    } catch (error) {
      startTransition(() => setStatus({ kind: "error", message: eventEditorErrorMessage(error) }));
    }
  }

  return (
    <EditorDisclosure title="Operations">
      <Card className="grid gap-3" padding="sm" surface="dashed">
        <Field>
          Cancellation reason
          <Input
            onChange={(changeEvent) => setCancellationReason(changeEvent.currentTarget.value)}
            value={cancellationReason}
          />
        </Field>
        <div className="flex flex-wrap gap-2">
          <Button
            disabled={isSubmitting || eventStatus === "cancelled"}
            onClick={() => void onSetCancelled(true)}
            type="button"
            variant="secondary"
          >
            Cancel event
          </Button>
          <Button
            disabled={isSubmitting || eventStatus !== "cancelled"}
            onClick={() => void onSetCancelled(false)}
            type="button"
            variant="secondary"
          >
            Restore event
          </Button>
        </div>
      </Card>

      <Card className="grid gap-3" padding="sm" surface="dashed">
        <h3 className="text-lg font-semibold">Change history</h3>
        {eventAudit === undefined ? (
          <p className="text-sm text-muted">Loading history…</p>
        ) : eventAudit.length === 0 ? (
          <p className="text-sm text-muted">No history</p>
        ) : (
          <ol className="grid gap-3">
            {eventAudit.map((row, index) => (
              <li
                className="border-t border-border pt-3 first:border-t-0 first:pt-0"
                key={`${row.createdAt}:${row.action}:${index}`}
              >
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="font-medium capitalize">{formatMachineValue(row.action)}</span>
                  <ViewerLocalEventDateTime className="text-xs text-muted" timestamp={row.createdAt} />
                </div>
                <p className="mt-1 text-xs text-muted">
                  {row.actorDisplayName ?? formatMachineValue(row.actorSurface)}
                  {row.changedFields.length > 0 ? ` · ${row.changedFields.join(", ")}` : ""}
                </p>
                {row.reason ? <p className="mt-1 text-sm">{row.reason}</p> : null}
              </li>
            ))}
          </ol>
        )}
      </Card>
    </EditorDisclosure>
  );
}

function PublishButton({ editor }: { editor: EventEditorState }) {
  const { event } = editor.inputs;
  const { isPublished, isSubmitting } = editor.persistence;
  return (
    <Button
      disabled={isSubmitting}
      name="intent"
      size="lg"
      type="submit"
      value="publish"
      variant="primary"
      className="min-h-14 gap-4 justify-self-start px-7 text-base shadow-lg shadow-accent/20 hover:shadow-accent/30"
    >
      {isSubmitting ? "Saving..." : isPublished ? "Save changes" : event ? "Save and publish" : "Publish event"}
      <ArrowUpRight aria-hidden="true" className="size-5" />
    </Button>
  );
}

export function EditorReview({ editor, display }: EditorSectionProps) {
  const { event } = editor.inputs;
  const { activeStep, setActiveStep } = editor.navigation;
  const { community, world, location, preview } = editor.details;
  const { eventDate, timeTba, editingTimezone } = editor.schedule;
  const { watchSurfaceEnabled, setWatchSurfaceEnabled, watchMode, setWatchMode } = editor.media;
  const { previewStart, displayedStart } = display.clock;
  return (
    <div hidden={activeStep !== "Review"} data-editor-step="Review" className="space-y-8">
      <EditorSection title="Review">
        {activeStep === "Review" ? <PublishButton editor={editor} /> : null}
        <EditorConflict editor={editor} display={display} />
        <h3 className="break-words text-2xl font-semibold">{preview.title}</h3>
        <dl className="grid gap-3 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-muted">{timeTba ? "Date" : "Starts"}</dt>
            <dd>{timeTba ? eventDate : displayedStart.replace("T", " ")}</dd>
          </div>
          {!timeTba ? (
            <div>
              <dt className="text-muted">Time zone</dt>
              <dd>{eventTimezoneLabel(editingTimezone, previewStart)}</dd>
            </div>
          ) : null}
          <div>
            <dt className="text-muted">Community</dt>
            <dd>
              <EventCommunitySummary community={community} />
            </dd>
          </div>
          {location.venueLabel || world?.title ? (
            <div>
              <dt className="text-muted">Where</dt>
              <dd>{location.venueLabel || world?.title}</dd>
            </div>
          ) : null}
        </dl>
        <div className="flex flex-wrap gap-3">
          {(["Details", "Lineup"] as const).map((step) => (
            <Button key={step} type="button" variant="secondary" onClick={() => setActiveStep(step)}>
              Edit {step.toLowerCase()}
            </Button>
          ))}
        </div>
      </EditorSection>
      <EditorDisclosure title="Advanced">
        <EventWatchFields
          enabled={watchSurfaceEnabled}
          mode={watchMode}
          onEnabledChange={setWatchSurfaceEnabled}
          onModeChange={setWatchMode}
        />
        {event !== undefined && watchMode === "event_stream" ? (
          <>
            <OutputSettings editor={editor} />
            <WorkerStatus editor={editor} />
          </>
        ) : null}
        {event !== undefined ? <EventOperations editor={editor} /> : null}
      </EditorDisclosure>
    </div>
  );
}
