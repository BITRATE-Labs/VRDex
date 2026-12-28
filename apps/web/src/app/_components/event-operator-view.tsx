"use client";

import Link from "next/link";
import { useConvexAuth, useMutation, useQueries } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useMemo } from "react";
import { api } from "@convex-generated-api";
import { EventBroadcastQuickSwitch } from "./event-broadcast-quick-switch";
import { Button } from "@/components/ui/button";
import { AdminModeControl } from "@/components/ui/admin-mode-control";
import { PageContainer, PageActions, PageShell } from "@/components/ui/page-shell";
import { EventOperatorSources } from "./event-operator-sources";
import type { PublicEvent } from "./event-public-page";
import {
  type ControlsProps,
  useOperatorControls,
  type OperatorControlsState,
} from "./use-event-operator-controls";
import { OperatorHeader, OperatorOutput, BroadcastDetails } from "./event-operator-output";

export type OperatorStatus = FunctionReturnType<typeof api.events.getEventMediaControlStatus>;

export function EventOperatorView({
  currentSlug,
}: {
  currentSlug: string;
  initialStatus: OperatorStatus;
  event?: PublicEvent;
}) {
  const { isAuthenticated } = useConvexAuth();
  // Convex removes access as soon as elevation ends, before the route refreshes.
  const subscriptions = useMemo((): Parameters<typeof useQueries>[0] => {
    if (!isAuthenticated) return {};
    return {
      status: { query: api.events.getEventMediaControlStatus, args: { currentSlug } },
      next: { query: api.events.getNextEventMediaSource, args: { currentSlug } },
    };
  }, [currentSlug, isAuthenticated]);
  const { status, next } = useQueries(subscriptions) as {
    status?: OperatorStatus | Error;
    next?: FunctionReturnType<typeof api.events.getNextEventMediaSource> | Error;
  };
  const queue = useMutation(api.events.queueEventMediaCommand);
  const start = useMutation(api.events.scheduleEventMediaWorker);
  const stop = useMutation(api.events.stopEventMediaWorker);
  const policy = useMutation(api.events.configureEventBroadcastPolicy);
  const configureTwitch = useMutation(api.events.configureTwitchOutput);
  const cancel = useMutation(api.events.cancelEventMediaOperation);
  const create = useMutation(api.eventMediaSources.create);
  const replace = useMutation(api.eventMediaSources.replace);
  const remove = useMutation(api.eventMediaSources.remove);
  const assign = useMutation(api.eventMediaSources.assignToSlot);
  const settings = useMutation(api.eventMediaSettings.configure);
  // A loading/rejected replacement subscription must never restore old authority.
  const current = status;
  if (!isAuthenticated || !current) return null;
  if (current instanceof Error || next instanceof Error) {
    return (
      <PageShell>
        <PageContainer>
          <h1 className="mb-4 text-2xl font-semibold">Broadcast unavailable</h1>
          <AdminModeControl placement="gate" />
        </PageContainer>
      </PageShell>
    );
  }
  return (
    <>
      <EventOperatorControls
        key={current.eventId}
        status={current}
        nextSource={next}
        onCancel={(commandId) =>
          cancel({
            currentSlug,
            commandId,
            idempotencyKey: crypto.randomUUID(),
          })
        }
        onCreate={(input) => create({ currentSlug, ...input })}
        onAssign={(input) => assign({ currentSlug, ...input })}
        onPrepare={(label, url, idempotencyKey) =>
          create({ currentSlug, label, url, idempotencyKey, ...{ temporary: true } })
        }
        onReplace={(source, input, expected) =>
          replace({ currentSlug, sourceId: source.sourceId, ...input, ...expected })
        }
        onRemove={(source, expected) => remove({ currentSlug, sourceId: source.sourceId, ...expected })}
        onSaveSettings={(input) => settings({ currentSlug, ...input })}
        title={current.eventTitle}
        onTwitch={(input) => configureTwitch({ currentSlug, ...input })}
        onCommand={(type, targetSourceKey, expected) =>
          queue({
            currentSlug,
            type,
            targetSourceKey,
            ...expected,
            idempotencyKey: crypto.randomUUID(),
          })
        }
        onStart={(outputKey, schedulePreShow) =>
          start({
            currentSlug,
            outputKey,
            ...(schedulePreShow ? { schedulePreShow: true } : { startImmediately: true }),
          })
        }
        onStop={(sessionId) => stop({ currentSlug, sessionId })}
        onPolicy={(maxOverrunMs) => policy({ currentSlug, policy: { maxOverrunMs } })}
      />
    </>
  );
}

type PanelProps = { controls: OperatorControlsState };

function commandStatus({ failure, stopBusy, view, busy, pending }: OperatorControlsState) {
  if (failure) return "Command failed";
  if (stopBusy || view.session?.status === "stopping") return "Stopping";
  if (view.pending?.phase === "preparing") return "Preparing";
  if (view.pending?.phase === "promoting") return "Promoting";
  return busy || pending ? "Command pending" : "";
}

function CommandFeedback({ controls }: PanelProps) {
  const {
    props: { status },
    change,
    dialog,
    dismissChange,
    confirmChange,
  } = controls;
  return (
    <>
      {change && (
        <dialog
          ref={dialog}
          onCancel={dismissChange}
          aria-labelledby="broadcast-change-title"
          className="m-auto w-full max-w-md rounded-control border border-border bg-surface-strong p-6 text-foreground backdrop:bg-black/60"
        >
          <h2 id="broadcast-change-title" className="text-xl font-semibold">
            {change?.title}
          </h2>
          <p className="my-4 text-sm text-muted">{change?.message}</p>
          <div className="flex gap-3">
            <Button autoFocus onClick={dismissChange}>
              Cancel
            </Button>
            <Button
              variant={change?.label === "Stop broadcast" ? "danger" : "primary"}
              disabled={!status.canControl}
              onClick={() => void confirmChange()}
            >
              {change?.label}
            </Button>
          </div>
        </dialog>
      )}
      <p role="status">{commandStatus(controls)}</p>
    </>
  );
}

function QuickSwitch({ controls }: PanelProps) {
  const {
    props: { onPrepare, status, onCommand },
    view,
    elapsed,
    stopBusy,
    setChange,
    submit,
  } = controls;
  const { session } = view;
  return (
    onPrepare && (
      <EventBroadcastQuickSwitch
        eventPath={status.eventPath}
        now={status.serverNow + elapsed}
        observedSource={view.observedSource}
        disabled={!status.canControl || stopBusy || session?.status === "stopping"}
        canTake={view.canTake}
        onPrepare={onPrepare}
        onTake={(source) => {
          if (!session) return;
          const expected = {
            expectedSessionId: session.sessionId,
            expectedIntentSequence: session.intentSequence ?? 0,
            expectedSourceRevision: source.revision,
          };
          setChange({
            title: `Put ${source.label} on air?`,
            message: "This replaces the current output and pauses automatic switching.",
            label: `Put ${source.label} on air`,
            sessionId: session.sessionId,
            epoch: session.epoch,
            run: () => submit(() => onCommand("switch_source", source.key, expected)),
          });
        }}
      />
    )
  );
}

function authoringVersion(controls: OperatorControlsState, source: OperatorStatus["sources"][number]) {
  const { active, session } = controls.view;
  return {
    expectedSourceRevision: source.revision,
    ...(active && session
      ? { expectedSessionId: session.sessionId, expectedIntentSequence: session.intentSequence ?? 0 }
      : {}),
  };
}

function BroadcastSources({ controls }: PanelProps) {
  const {
    props: { status, nextSource, onCreate, onAssign, onReplace, onRemove },
    view,
    elapsed,
    stopBusy,
    requestCommand,
    setChange,
    cancel,
    submit,
  } = controls;
  const { session, active } = view;
  return (
    <EventOperatorSources
      sources={status.sources}
      control={{
        status,
        canTake: view.canTake,
        canCancel: view.canCancel,
        pending: view.pending ?? null,
        now: status.serverNow + elapsed,
        nextSourceId: nextSource?.sourceId,
        observedSource: view.observedSource,
      }}
      canControl={status.canControl && !stopBusy && session?.status !== "stopping"}
      onTake={(source) => requestCommand("switch_source", source.key, `Put ${source.label} on air`)}
      onCancel={() => {
        if (!session) return;
        setChange({
          title: "Cancel this switch?",
          message: "Keep the current output.",
          label: "Cancel switch",
          sessionId: session.sessionId,
          epoch: session.epoch,
          run: cancel,
        });
      }}
      onCreate={onCreate}
      onAssign={onAssign}
      onReplace={(source, input) => {
        const expected = authoringVersion(controls, source);
        if (!active || !session) return onReplace(source, input, expected);
        return new Promise<boolean>((resolve, reject) =>
          setChange({
            title: `Replace ${source.label}?`,
            message: "Update this input for the broadcast.",
            label: "Replace source",
            sessionId: session.sessionId,
            epoch: session.epoch,
            cancel: () => resolve(false),
            run: async () => {
              const saved = await submit(() => onReplace(source, input, expected));
              if (saved) resolve(true);
              else reject(new Error("Replacement failed"));
            },
          }),
        );
      }}
      onRemove={(source) => {
        const expected = authoringVersion(controls, source);
        if (!active || !session) return onRemove(source, expected);
        setChange({
          title: `Remove ${source.label}?`,
          message: "Remove this source from the broadcast lineup.",
          label: "Remove source",
          sessionId: session.sessionId,
          epoch: session.epoch,
          run: () => submit(() => onRemove(source, expected)),
        });
        return Promise.resolve();
      }}
    />
  );
}

export function EventOperatorControls(props: ControlsProps) {
  const controls = useOperatorControls(props);
  const { status } = props;
  return (
    <PageShell className="py-5">
      <PageContainer max="6xl">
        <div className="ph-no-capture space-y-8" data-ph-no-capture data-testid="event-operator-controls">
          <PageActions>
            <Link href={status.eventPath}>Event</Link>
            <Link href={`${status.eventPath}/host`}>Host view</Link>
            <Link href={`${status.eventPath}/edit`}>Edit event</Link>
          </PageActions>
          <OperatorHeader controls={controls} />
          <OperatorOutput controls={controls} />
          <CommandFeedback controls={controls} />
          <QuickSwitch controls={controls} />
          <BroadcastSources controls={controls} />
          <BroadcastDetails controls={controls} />
        </div>
      </PageContainer>
    </PageShell>
  );
}
