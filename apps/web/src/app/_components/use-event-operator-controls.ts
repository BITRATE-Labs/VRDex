import type { FunctionReturnType, FunctionArgs } from "convex/server";
import { useEffect, useRef, useState } from "react";
import { api } from "@convex-generated-api";
import { type PreparedBroadcastSource } from "./event-broadcast-quick-switch";
import { parseBroadcastInputUrl } from "../../../../../convex/_broadcastInputUrl";
import { eventBroadcastObservationFresh } from "@/lib/event-broadcast-observation";
import { operatorViewState } from "@/lib/event-operator-state";
import { type LineupAssignment, type SourceAuthoring } from "./event-operator-sources";
import { type StreamSettings } from "./event-stream-settings";
import { type OperatorStatus } from "./event-operator-view";

type Command =
  | "go_opening"
  | "resume_previous"
  | "switch_next"
  | "switch_source"
  | "switch_hold"
  | "hold_current"
  | "set_automatic_mode";

type TwitchInput = {
  key: string;
  label: string;
  channel: string;
  outputAccountKey: string;
  simulcastEnabled: boolean;
  sourceConsentAccepted: boolean;
  destinationAuthorityAccepted: boolean;
  providerRulesAccepted: boolean;
  rightsClearedMediaAccepted: boolean;
};
type CommandExpected = Pick<
  FunctionArgs<typeof api.events.queueEventMediaCommand>,
  "expectedSourceRevision" | "expectedSessionId" | "expectedIntentSequence"
>;
type AuthoringExpected = Pick<
  FunctionArgs<typeof api.eventMediaSources.remove>,
  "expectedSourceRevision" | "expectedSessionId" | "expectedIntentSequence"
>;
export type ControlsProps = {
  nextSource?: FunctionReturnType<typeof api.events.getNextEventMediaSource>;
  onPrepare?: (label: string, url: string, idempotencyKey: string) => Promise<PreparedBroadcastSource>;
  title?: string;
  onTwitch: (input: TwitchInput) => Promise<unknown>;
  status: OperatorStatus;
  onCommand: (type: Command, key?: string, expected?: CommandExpected) => Promise<unknown>;
  onStart: (key: string, schedulePreShow?: boolean) => Promise<unknown>;
  onStop: (id: OperatorStatus["sessions"][number]["sessionId"]) => Promise<unknown>;
  onPolicy: (maxOverrunMs?: number) => Promise<unknown>;
  onCancel: (id: OperatorStatus["commands"][number]["commandId"]) => Promise<unknown>;
  onCreate: (input: SourceAuthoring) => Promise<unknown>;
  onAssign?: (input: LineupAssignment) => Promise<unknown>;
  onReplace: (
    source: OperatorStatus["sources"][number],
    input: SourceAuthoring,
    expected?: AuthoringExpected,
  ) => Promise<unknown>;
  onRemove: (source: OperatorStatus["sources"][number], expected?: AuthoringExpected) => Promise<unknown>;
  onSaveSettings: (input: StreamSettings) => Promise<unknown>;
};

type OperatorView = ReturnType<typeof operatorViewState>;

function workerLabel(view: OperatorView) {
  const { session, observationFresh, scheduledAt } = view;
  if (scheduledAt !== undefined) return "Scheduled";
  if (!session || session.status === "ended") return "Stopped";
  if (session.status === "error") return "Worker failed";
  if (view.lifecycleFresh) return view.starting ? "Starting" : "Stopping";
  if (observationFresh) return session.status === "hold" ? "On slate" : session.status;
  return session.programObservedAt !== undefined ||
    session.leaseExpiresAt !== undefined ||
    (view.starting && session.readyDeadlineAt !== undefined)
    ? "No recent worker report"
    : "Waiting for worker";
}

function currentMode({ session, observationFresh, scheduledAt, active }: OperatorView) {
  const observedMode =
    observationFresh && session?.broadcastMode
      ? session.broadcastMode
      : session?.programObservedAt !== undefined
        ? "Mode unconfirmed"
        : "Waiting for report";
  const switchingLabel = scheduledAt !== undefined || !active ? "Automatic" : observedMode;
  return { observedMode, switchingLabel };
}

function commandState(status: OperatorStatus, view: OperatorView, busy: boolean, stopBusy: boolean) {
  const { session } = view;
  const sessionCommands = status.commands.filter(
    (row) => row.sessionId === undefined || row.sessionId === session?.sessionId,
  );
  const pending = sessionCommands.some((row) => ["queued", "claimed"].includes(row.status));
  const sessionPending = sessionCommands.some(
    (row) =>
      row.sessionId !== undefined &&
      row.sessionId === session?.sessionId &&
      ["queued", "claimed"].includes(row.status),
  );
  const disabled =
    busy ||
    view.waitingForDispatch ||
    Boolean(session?.connectionTest) ||
    Boolean(view.pending) ||
    !status.canControl ||
    stopBusy ||
    session?.status === "stopping";
  return { pending, sessionPending, disabled };
}

function openingCue(
  status: OperatorStatus,
  { active, observationFresh, session }: OperatorView,
  elapsed: number,
) {
  const opening = status.openingSource;
  const openingPhase =
    active &&
    observationFresh &&
    session?.status === "hold" &&
    session.broadcastMode === "automatic" &&
    !session.currentSourceId &&
    status.serverNow + elapsed < (status.lineupSlots[0]?.startAt ?? 0);
  const showGo = openingPhase && opening && status.serverNow + elapsed < opening.expiresAt;
  return showGo ? { opening, session } : undefined;
}

function commandSource(
  type: Command,
  key: string | undefined,
  { status, nextSource }: ControlsProps,
  session: NonNullable<OperatorView["session"]>,
) {
  if (type === "switch_next") return nextSource;
  if (type === "hold_current") return status.sources.find((row) => row.sourceId === session.currentSourceId);
  return key ? status.sources.find((row) => row.key === key) : undefined;
}

function commandMessage(type: Command) {
  if (type === "switch_next") return "Advance the lineup. The current automatic or manual mode stays the same.";
  if (type === "set_automatic_mode") return "Resume following the event lineup.";
  if (type === "resume_previous") return "Return to the previous source. Automatic switching stays paused.";
  if (type === "switch_source") return "Put this source on air and pause automatic switching.";
  return "Pause automatic switching and hold this output.";
}

function liveOutputHealth(status: OperatorStatus, view: OperatorView, elapsed: number) {
  const { session, scheduledAt } = view;
  return function outputHealth(output: OperatorStatus["outputs"][number]) {
    if (output.authorized === false) return "Not authorized";
    if (view.offAir || scheduledAt !== undefined) return "Off air";
    const observed = session?.outputHealth.find((row) => row.outputId === output.outputId);
    const fresh = outputReportIsFresh(status, session, elapsed);
    if (fresh && observed) return observed.status;
    if (view.lifecycleFresh && session?.outputId === output.outputId) {
      return view.starting ? "Starting" : "Stopping";
    }
    return observed && session?.outputHealthObservedAt !== undefined
      ? "Output unconfirmed"
      : "No output report";
  };
}

function outputReportIsFresh(status: OperatorStatus, session: OperatorView["session"], elapsed: number) {
  return eventBroadcastObservationFresh({
    serverNow: status.serverNow,
    elapsedMs: elapsed,
    leaseExpiresAt: session?.leaseExpiresAt,
    observedAt: session?.outputHealthObservedAt,
    status: session?.status,
  });
}

function availableOutputs(status: OperatorStatus, outputKey: string, busy: boolean, sessionPending: boolean) {
  const usableOutputs = status.outputs.filter(
    (row) => row.authorized !== false && ["ready", "active"].includes(row.state),
  );
  const primaryOutputs = usableOutputs.filter((row) => !row.simulcastEnabled);
  const readyOutputs = primaryOutputs.length ? primaryOutputs : usableOutputs;
  const selectedOutput = readyOutputs.length === 1 ? readyOutputs[0].key : outputKey;
  const startDisabled =
    busy || sessionPending || !status.canControl || status.outputConfigurationLocked || !selectedOutput;
  return { readyOutputs, selectedOutput, startDisabled };
}

function selectedDestination(status: OperatorStatus, active: boolean, selectedOutput: string) {
  const destination =
    (active ? status.outputs.find((row) => row.outputId === status.program?.currentOutputId) : undefined) ??
    status.outputs.find((row) => row.key === selectedOutput) ??
    status.outputs[0];
  const outputLink =
    destination?.playbackLinks.find((link) => link.platform === "standalone") ?? destination?.playbackLinks[0];
  const destinationLinks =
    destination?.playbackLinks.filter(
      (link) =>
        link.platform !== "browser" ||
        !destination.playbackLinks.some((other) => other.platform !== "browser" && other.url === link.url),
    ) ?? [];
  let outputInput: OperatorStatus["sources"][number]["input"];
  try {
    outputInput = outputLink ? parseBroadcastInputUrl(outputLink.url) : undefined;
  } catch {
    /* Keep the public playback link available. */
  }
  return { destination, outputLink, destinationLinks, outputInput };
}

export function useOperatorControls(props: ControlsProps) {
  const { status, onStop, onCommand, onCancel } = props;
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const stopLock = useRef(false);
  const cutLock = useRef(false);
  const cancelLock = useRef(false);
  const [cutBusy, setCutBusy] = useState(false);
  const [stopBusy, setStopBusy] = useState(false);
  const [failure, setFailure] = useState(false);
  const [change, setChange] = useState<{
    title: string;
    message: string;
    label: string;
    sessionId: string;
    epoch?: number;
    run: () => Promise<unknown>;
    cancel?: () => void;
  } | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (change) dialog.current?.showModal();
    else dialog.current?.close();
  }, [change]);
  const [outputKey, setOutputKey] = useState("");
  const [overrun, setOverrun] = useState(
    status.program?.broadcastPolicy?.maxOverrunMs === undefined
      ? ""
      : String(status.program.broadcastPolicy.maxOverrunMs / 60000),
  );
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    setElapsed(0);
    const receivedAt = performance.now();
    const timer = setInterval(() => setElapsed(performance.now() - receivedAt), 1000);
    return () => clearInterval(timer);
  }, [status.serverNow]);
  const view = operatorViewState(status, elapsed, busy, stopBusy);
  const { session, active } = view;
  const canSchedulePreShow =
    status.preShowStartAt !== undefined && status.preShowStartAt > status.serverNow + elapsed;
  const workerStatus = workerLabel(view);
  const { observedMode, switchingLabel } = currentMode(view);
  const { pending, sessionPending, disabled } = commandState(status, view, busy, stopBusy);
  const cue = openingCue(status, view, elapsed);

  async function submit(action: () => Promise<unknown>) {
    if (lock.current || stopLock.current || !status.canControl || session?.status === "stopping") return false;
    lock.current = true;
    setBusy(true);
    setFailure(false);
    try {
      await action();
      return true;
    } catch {
      setFailure(true);
      return false;
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  async function confirmAndStop() {
    if (stopLock.current || !status.canControl || !session) return;
    stopLock.current = true;
    setStopBusy(true);
    setFailure(false);
    try {
      await onStop(session.sessionId);
    } catch {
      setFailure(true);
    } finally {
      stopLock.current = false;
      setStopBusy(false);
      setChange(null);
    }
  }
  async function cut(expected?: CommandExpected) {
    if (cutLock.current || stopLock.current || !view.canCut) return;
    cutLock.current = true;
    setCutBusy(true);
    setFailure(false);
    try {
      await onCommand("switch_hold", undefined, expected);
    } catch {
      setFailure(true);
    } finally {
      cutLock.current = false;
      setCutBusy(false);
    }
  }
  async function cancel() {
    if (cancelLock.current || stopLock.current || !view.canCancel || !view.pending) return;
    cancelLock.current = true;
    setFailure(false);
    try {
      await onCancel(view.pending.commandId);
    } catch {
      setFailure(true);
    } finally {
      cancelLock.current = false;
    }
  }
  function requestCommand(type: Command, key?: string, label?: string) {
    if (!session || !status.canControl) return;
    const source = commandSource(type, key, props, session);
    const capturedKey = type === "hold_current" ? (source?.key ?? "hold-slate") : key;
    const expected = {
      expectedSessionId: session.sessionId,
      expectedIntentSequence: session.intentSequence ?? 0,
      ...(source ? { expectedSourceRevision: source.revision } : {}),
    };
    setChange({
      title: label ?? "Change broadcast?",
      label: label ?? "Confirm",
      sessionId: session.sessionId,
      epoch: session.epoch,
      message: commandMessage(type),
      run: () =>
        type === "switch_hold" ? cut(expected) : submit(() => onCommand(type, capturedKey, expected)),
    });
  }
  async function confirmChange() {
    if (
      !change ||
      !status.canControl ||
      change.sessionId !== session?.sessionId ||
      change.epoch !== session?.epoch
    ) {
      change?.cancel?.();
      setChange(null);
      setFailure(true);
      return;
    }
    const action = change.run;
    setChange(null);
    await action();
  }
  function dismissChange() {
    change?.cancel?.();
    setChange(null);
  }
  const outputHealth = liveOutputHealth(status, view, elapsed);
  const { readyOutputs, selectedOutput, startDisabled } = availableOutputs(
    status,
    outputKey,
    busy,
    sessionPending,
  );
  const actualLabel = view.observedSource
    ? (status.sources.find(
        (source) =>
          source.sourceId === view.observedSource?.sourceId && source.revision === view.observedSource.revision,
      )?.label ?? view.actual)
    : view.actual;
  const destination = selectedDestination(status, active, selectedOutput);
  const setupPath = `${status.eventPath}/operate/setup`;
  return {
    props,
    view,
    workerStatus,
    observedMode,
    switchingLabel,
    elapsed,
    busy,
    stopBusy,
    cutBusy,
    disabled,
    failure,
    pending,
    change,
    setChange,
    dialog,
    submit,
    requestCommand,
    confirmAndStop,
    confirmChange,
    dismissChange,
    cancel,
    outputKey,
    setOutputKey,
    overrun,
    setOverrun,
    readyOutputs,
    selectedOutput,
    startDisabled,
    outputHealth,
    cue,
    canSchedulePreShow,
    actualLabel,
    setupPath,
    ...destination,
  };
}

export type OperatorControlsState = ReturnType<typeof useOperatorControls>;
