import Link from "next/link";
import { Button } from "@/components/ui/button";
import { CopyValueRow } from "@/components/ui/copy-value-row";
import { EventOperatorPreview } from "./event-operator-preview";
import { Radio, ArrowUpRight } from "lucide-react";
import { ViewerLocalEventDateTime } from "./viewer-local-event-times";
import { EventOperatorDiagnostics } from "./event-operator-diagnostics";
import { EventStreamSettings } from "./event-stream-settings";
import { NEW_PROGRAM_MEDIA_SETTINGS } from "../../../../../workers/restream/broadcast-profiles.mjs";
import { type OperatorStatus } from "./event-operator-view";
import { type OperatorControlsState } from "./use-event-operator-controls";

type PanelProps = { controls: OperatorControlsState };

export function OperatorHeader({ controls }: PanelProps) {
  const {
    props: { status, title },
    view: { session, active, scheduledAt },
    workerStatus,
    stopBusy,
    setChange,
    confirmAndStop,
  } = controls;
  return (
    <header className="flex flex-wrap items-center justify-between gap-4">
      <div>
        <Link className="text-sm text-muted" href={status.eventPath}>
          {title ?? status.eventTitle}
        </Link>
        <h1 className="mt-2 text-4xl font-semibold tracking-tight">Broadcast</h1>
      </div>
      <div className="flex items-center gap-4">
        <span className="text-sm" role="status">
          {workerStatus}
        </span>
        <Button
          variant="secondary"
          disabled={stopBusy || !status.canControl || !active || session?.status === "stopping"}
          onClick={() =>
            session &&
            setChange({
              title: scheduledAt === undefined ? "Stop this broadcast?" : "Cancel scheduled start?",
              message: scheduledAt === undefined ? "The output will stop." : "The slate will stay offline.",
              label: scheduledAt === undefined ? "Stop broadcast" : "Cancel scheduled start",
              sessionId: session.sessionId,
              epoch: session.epoch,
              run: confirmAndStop,
            })
          }
        >
          {scheduledAt === undefined ? "Stop" : "Cancel start"}
        </Button>
      </div>
    </header>
  );
}

function OutputPreview({ controls }: PanelProps) {
  const {
    props: { title, status },
    view: { active, session, observationFresh },
    actualLabel,
    outputInput,
    outputLink,
    destination,
  } = controls;
  const preview = active && observationFresh && outputInput && outputLink;
  return (
    <>
      <div className="mb-4 flex items-center justify-between">
        <h2 className="text-lg font-semibold">Output</h2>
        {preview && <span className="text-sm text-muted">{actualLabel}</span>}
      </div>
      {preview ? (
        <EventOperatorPreview
          source={{ label: destination?.label ?? "Output", input: outputInput, publicUrl: outputLink.url }}
        />
      ) : (
        <div className="flex aspect-video flex-col items-center justify-center gap-3 rounded-control border border-border bg-[#070b12] text-white">
          <Radio aria-hidden="true" className="size-10 text-accent" />
          <strong className="text-xl">{session?.status === "error" ? "Error" : actualLabel}</strong>
          {!active && <span className="text-sm text-slate-400">{title ?? status.eventTitle}</span>}
        </div>
      )}
    </>
  );
}

function OutputActions({ controls }: PanelProps) {
  const {
    view,
    props: { status, onCommand, nextSource },
    cue,
    disabled,
    requestCommand,
    submit,
    cutBusy,
  } = controls;
  const { active, session } = view;
  return (
    <div className="mt-4 flex flex-wrap gap-3">
      {active && session?.status === "hold" && session.resumeSource && (
        <Button
          disabled={disabled}
          onClick={() =>
            requestCommand(
              "resume_previous",
              status.sources.find((source) => source.sourceId === session.resumeSource?.sourceId)?.key,
              "Resume previous source",
            )
          }
        >
          Resume previous source
        </Button>
      )}
      {cue && (
        <Button
          disabled={disabled}
          onClick={() =>
            submit(() =>
              onCommand("go_opening", cue.opening.key, {
                expectedSessionId: cue.session.sessionId,
                expectedIntentSequence: cue.session.intentSequence ?? 0,
                expectedSourceRevision: cue.opening.revision,
              }),
            )
          }
        >
          Go
        </Button>
      )}
      {!cue && (
        <Button
          disabled={disabled || !active || !nextSource}
          onClick={() =>
            requestCommand(
              "switch_next",
              nextSource?.key,
              nextSource ? `Next DJ: ${nextSource.label}` : "Next DJ",
            )
          }
        >
          {nextSource ? `Next DJ: ${nextSource.label}` : "Next"}
        </Button>
      )}
      <Button
        variant="secondary"
        disabled={disabled || !active}
        onClick={() => requestCommand("hold_current", undefined, "Hold current")}
      >
        Hold current
      </Button>
      <Button
        variant="secondary"
        disabled={!view.canCut || cutBusy}
        onClick={() => requestCommand("switch_hold", undefined, "Hold slate")}
      >
        Cut to slate
      </Button>
      <Button
        variant="secondary"
        disabled={disabled || !active}
        onClick={() => requestCommand("set_automatic_mode", undefined, "Return to auto")}
      >
        Return to auto
      </Button>
    </div>
  );
}

function BroadcastOutput({ controls }: PanelProps) {
  const {
    props: { status, nextSource },
    view: { active, scheduledAt },
    actualLabel,
    switchingLabel,
  } = controls;
  return (
    <section className="min-w-0" aria-label="Broadcast output">
      <OutputPreview controls={controls} />
      <dl className="flex flex-wrap gap-8 border-b border-border py-4">
        <div>
          <dt className="text-xs text-muted">On air</dt>
          <dd className="mt-1 text-sm font-medium">
            {active && scheduledAt === undefined ? actualLabel : "None"}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted">Up next</dt>
          <dd className="mt-1 text-sm font-medium">
            {nextSource?.label ?? status.nextSlot?.displayLabel ?? "End of lineup"}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted">Switching</dt>
          <dd className="mt-1 text-sm font-medium">{switchingLabel}</dd>
        </div>
      </dl>
      <OutputActions controls={controls} />
    </section>
  );
}

type Destination = OperatorStatus["outputs"][number];

function testStatus(destination: Destination) {
  if (destination.testState === "not_tested") return "Not tested";
  if (destination.testState === "failed") return "Test failed";
  if (destination.testState === "passed") return "Test passed";
  return destination.state;
}

function DestinationPicker({ controls, destination }: PanelProps & { destination: Destination }) {
  const {
    props: { status },
    view: { active },
    setupPath,
    outputHealth,
    readyOutputs,
    outputKey,
    setOutputKey,
  } = controls;
  return (
    <>
      <div className="mb-4 flex items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">Destination</h2>
        {status.canControl && !status.outputConfigurationLocked && (
          <Link className="text-sm text-muted" href={setupPath}>
            Edit connection
          </Link>
        )}
      </div>
      <div className="mb-4 flex items-center justify-between gap-3">
        <strong className="text-sm">{destination.label}</strong>
        <span className="text-sm text-muted">
          {active ? outputHealth(destination) : testStatus(destination)}
        </span>
      </div>
      {!active && readyOutputs.length > 1 && (
        <label className="mb-4 grid gap-2 text-sm">
          Primary output
          <select
            aria-label="Primary output"
            className="rounded-control border border-border bg-surface p-2"
            value={outputKey}
            onChange={(e) => setOutputKey(e.target.value)}
          >
            <option value="">Select output</option>
            {readyOutputs.map((row) => (
              <option key={row.outputId} value={row.key}>
                {row.label}
              </option>
            ))}
          </select>
        </label>
      )}
    </>
  );
}

function DestinationControls({ controls }: PanelProps) {
  const {
    props: { onStart, status, onSaveSettings },
    view: { scheduledAt, active, session },
    submit,
    selectedOutput,
    startDisabled,
    canSchedulePreShow,
    destinationLinks,
  } = controls;
  return (
    <>
      {scheduledAt !== undefined && (
        <div className="space-y-1 text-sm text-muted">
          <p>
            Slate starts <ViewerLocalEventDateTime timestamp={scheduledAt} />
          </p>
          <p>Cancel start to edit the destination.</p>
        </div>
      )}
      {!active && (
        <div className="grid gap-2">
          <Button
            className="w-full"
            disabled={startDisabled}
            onClick={() => submit(() => onStart(selectedOutput))}
          >
            Start
          </Button>
          {canSchedulePreShow && (
            <Button
              variant="secondary"
              className="w-full"
              disabled={startDisabled}
              onClick={() => submit(() => onStart(selectedOutput, true))}
            >
              Start slate 20 minutes early
            </Button>
          )}
        </div>
      )}
      {destinationLinks.length > 0 && (
        <div className="mt-4 border-t border-border pt-1">
          {destinationLinks.map((link) => (
            <CopyValueRow
              key={`${link.platform}:${link.url}`}
              label={link.label ?? `${link.platform} URL`}
              value={link.url}
            />
          ))}
        </div>
      )}
      <details className="mt-5 border-t border-border pt-3">
        <summary className="cursor-pointer text-sm">Stream settings</summary>
        <div className="pt-4">
          <EventStreamSettings
            embedded
            settings={status.program?.mediaSettings ?? NEW_PROGRAM_MEDIA_SETTINGS}
            activeSettings={active ? session?.mediaSettings : undefined}
            canControl={status.canControl}
            onSave={onSaveSettings}
          />
        </div>
      </details>
    </>
  );
}

function DestinationPanel({ controls }: PanelProps) {
  const {
    destination,
    setupPath,
    props: { status },
  } = controls;
  return (
    <aside className="min-w-0 rounded-control border border-border bg-surface p-5" aria-label="Destination">
      {destination ? (
        <>
          <DestinationPicker controls={controls} destination={destination} />
          <DestinationControls controls={controls} />
        </>
      ) : (
        <Link
          aria-disabled={!status.canControl}
          href={status.canControl ? setupPath : status.eventPath}
          className="flex min-h-[100px] items-center gap-4 rounded-control bg-gradient-to-br from-accent/15 to-surface p-1"
        >
          <Radio aria-hidden="true" className="size-8 shrink-0 text-accent" />
          <span className="flex-1 text-lg font-semibold">Set up broadcast</span>
          <ArrowUpRight aria-hidden="true" className="size-5" />
        </Link>
      )}
    </aside>
  );
}

export function OperatorOutput({ controls }: PanelProps) {
  return (
    <div className="grid items-start gap-8 min-[850px]:grid-cols-[minmax(0,1fr)_310px]">
      <BroadcastOutput controls={controls} />
      <DestinationPanel controls={controls} />
    </div>
  );
}

function HandoffPolicy({ controls }: PanelProps) {
  const {
    props: { onPolicy },
    view: { active },
    disabled,
    overrun,
    setOverrun,
    submit,
  } = controls;
  return (
    <section className="space-y-3">
      <h2 className="text-xl font-semibold">Handoff policy</h2>
      <label className="block text-sm">
        Maximum overrun (minutes)
        <input
          className="ml-3 w-24 rounded border border-border bg-surface p-2"
          type="number"
          min="0"
          max="1440"
          value={overrun}
          placeholder="Off"
          onChange={(e) => setOverrun(e.target.value)}
        />
      </label>
      <Button
        variant="secondary"
        disabled={disabled || Boolean(active)}
        onClick={() => submit(() => onPolicy(overrun === "" ? undefined : Number(overrun) * 60000))}
      >
        Save policy
      </Button>
    </section>
  );
}

export function BroadcastDetails({ controls }: PanelProps) {
  const {
    props: { status, onSaveSettings },
    view,
    elapsed,
    destination,
    observedMode,
    workerStatus,
    outputHealth,
  } = controls;
  const { session, active, scheduledAt } = view;
  return (
    <details className="border-t border-border pt-4">
      <summary className="cursor-pointer text-sm text-muted">Broadcast details</summary>
      <div className="mt-5 space-y-6">
        <dl className="grid grid-cols-2 gap-6 border-y border-border py-6 sm:grid-cols-4">
          <div>
            <dt className="text-sm text-muted">Scheduled now</dt>
            <dd>{status.currentSlot?.displayLabel ?? "None"}</dd>
          </div>
          <div>
            <dt className="text-sm text-muted">Scheduled next</dt>
            <dd>{status.nextSlot?.displayLabel ?? "None"}</dd>
          </div>
          <div>
            <dt className="text-sm text-muted">Desired source</dt>
            <dd>{view.desired}</dd>
          </div>
          <div>
            <dt className="text-sm text-muted">Observed output</dt>
            <dd>{view.actual}</dd>
          </div>
          <div>
            <dt className="text-sm text-muted">Pending source</dt>
            <dd>{view.pendingLabel}</dd>
          </div>
          <div>
            <dt className="text-sm text-muted">Worker</dt>
            <dd>{workerStatus}</dd>
          </div>
          <div>
            <dt className="text-sm text-muted">Observed mode</dt>
            <dd>{view.offAir || scheduledAt !== undefined ? "None" : observedMode}</dd>
          </div>
          <div>
            <dt className="text-sm text-muted">Session deadline</dt>
            <dd>
              {session?.runtimeDeadlineAt ? (
                <ViewerLocalEventDateTime timestamp={session.runtimeDeadlineAt} />
              ) : (
                "None"
              )}
            </dd>
          </div>
        </dl>
        {!destination && (
          <EventStreamSettings
            settings={status.program?.mediaSettings ?? NEW_PROGRAM_MEDIA_SETTINGS}
            activeSettings={active ? session?.mediaSettings : undefined}
            canControl={status.canControl}
            onSave={onSaveSettings}
          />
        )}
        <section className="space-y-3">
          <h2 className="text-lg font-semibold">Output health</h2>
          {status.outputs.map((output) => (
            <div
              key={output.outputId}
              className="flex justify-between gap-3 border-b border-border py-2 text-sm"
            >
              <span>{output.label}</span>
              <span>{outputHealth(output)}</span>
            </div>
          ))}
        </section>
        <EventOperatorDiagnostics session={session} now={status.serverNow + elapsed} />
        <HandoffPolicy controls={controls} />
        <section className="space-y-3">
          <h2 className="text-xl font-semibold">Commands</h2>
          {status.commands.slice(0, 10).map((command) => (
            <div
              className="flex flex-wrap justify-between gap-3 border-b border-border py-2 text-sm"
              key={command.commandId}
            >
              <span>{command.commandType.replaceAll("_", " ")}</span>
              <span>{command.controlOutcome === "superseded" ? "superseded" : command.status}</span>
            </div>
          ))}
        </section>
      </div>
    </details>
  );
}
