import type { OperatorStatus } from "../app/_components/event-operator-view";
import { eventBroadcastObservationFresh } from "./event-broadcast-observation";
import { feedStatusLabels, reportedSourceState, type SourceObservation } from "./event-source-observations";
export type OperatorSession = OperatorStatus["sessions"][number];
export type OperatorSource = OperatorStatus["sources"][number];

function selectedSession(status: OperatorStatus) {
  const session = status.program?.activeSessionId
    ? status.sessions.find((row) => row.sessionId === status.program?.activeSessionId)
    : status.sessions.find((row) => !row.connectionTest && ["ended", "error"].includes(row.status));
  const active = Boolean(session && !["ended", "error"].includes(session.status));
  return { session, active };
}

function operatorObservation(status: OperatorStatus, session: OperatorSession | undefined, elapsedMs: number) {
  const observationFresh = eventBroadcastObservationFresh({
    serverNow: status.serverNow,
    elapsedMs,
    leaseExpiresAt: session?.leaseExpiresAt,
    observedAt: session?.programObservedAt,
    status: session?.status,
  });
  const encoded =
    observationFresh &&
    session?.observedOutputMs !== undefined &&
    (session.currentSourceId
      ? session.observedSourceRevision !== undefined && session.observedSlotKey !== undefined
      : session.status === "hold");
  return { observationFresh, encoded };
}

function sourceLabel(status: OperatorStatus, id?: string, revision?: number) {
  const source = status.sources.find((row) => row.sourceId === id);
  return source
    ? `${source.label}${revision === undefined ? "" : ` · r${revision}`}`
    : id
      ? "Source unavailable"
      : "Slate";
}

function dispatchState(session: OperatorSession | undefined, now: number) {
  const waitingForDispatch = session?.status === "scheduled" && !session.dispatchId;
  const scheduledAt =
    waitingForDispatch && session.scheduledStartAt !== undefined && session.scheduledStartAt > now
      ? session.scheduledStartAt
      : undefined;
  const starting = session?.status === "starting" || (waitingForDispatch && scheduledAt === undefined);
  return { waitingForDispatch, scheduledAt, starting };
}

function isOffAir(status: OperatorStatus, session: OperatorSession | undefined) {
  return (
    session?.status === "ended" ||
    (session?.status === "error" && !status.outputConfigurationLocked) ||
    (!status.program?.activeSessionId && !status.outputConfigurationLocked)
  );
}

function lifecycleDeadline(session: OperatorSession | undefined, starting: boolean) {
  return (
    session?.leaseExpiresAt ??
    (starting
      ? session?.readyDeadlineAt
      : session?.stopRequestedAt === undefined
        ? undefined
        : session.stopRequestedAt + 30_000)
  );
}

function lifecycleIsFresh(
  session: OperatorSession | undefined,
  now: number,
  elapsedMs: number,
  starting: boolean,
) {
  const deadline = lifecycleDeadline(session, starting);
  return Boolean(
    (starting || session?.status === "stopping") &&
    Number.isFinite(now) &&
    elapsedMs >= 0 &&
    deadline !== undefined &&
    Number.isFinite(deadline) &&
    deadline > now,
  );
}

function outputLabel(
  status: OperatorStatus,
  session: OperatorSession | undefined,
  { encoded, observationFresh }: ReturnType<typeof operatorObservation>,
  { starting, scheduledAt }: ReturnType<typeof dispatchState>,
  offAir: boolean,
  lifecycleFresh: boolean,
) {
  if (encoded) return sourceLabel(status, session?.currentSourceId, session?.observedSourceRevision);
  if (offAir || scheduledAt !== undefined) return "Off air";
  if (lifecycleFresh) return starting ? "Starting" : "Stopping";
  return !session ||
    (session.programObservedAt !== undefined && !observationFresh) ||
    session.status === "error" ||
    (starting && !lifecycleFresh)
    ? "Output unconfirmed"
    : "Waiting for signal";
}

function desiredLabel(status: OperatorStatus, intent: OperatorSession["committedIntent"]) {
  if (intent?.kind === "manual") return sourceLabel(status, intent.sourceId, intent.revision);
  if (intent?.kind === "automatic") return "Automatic";
  return intent?.kind === "slate" ? "Slate" : "No mode requested";
}

function pendingLabel(status: OperatorStatus, pending: OperatorSession["pendingOperation"] | undefined) {
  if (pending?.target?.kind === "source") {
    return sourceLabel(status, pending.target.source.sourceId, pending.target.source.revision);
  }
  return pending?.target?.kind === "slate" ? "Slate" : "None";
}

function operatorPermissions(
  status: OperatorStatus,
  session: OperatorSession | undefined,
  active: boolean,
  stopping: boolean,
  submitting: boolean,
  waitingForDispatch: boolean,
) {
  const stopPending = stopping || session?.status === "stopping";
  const pending = session?.pendingOperation;
  const canStop = status.canControl && active && !stopPending;
  const canOperate = canStop && !waitingForDispatch && !session?.connectionTest;
  return {
    canTake: canOperate && !submitting && !pending,
    canCancel: canOperate && pending?.phase === "preparing",
    canCut: canOperate,
    canStop,
  };
}

export function operatorViewState(
  status: OperatorStatus,
  elapsedMs: number,
  submitting = false,
  stopping = false,
) {
  const { session, active } = selectedSession(status);
  const observation = operatorObservation(status, session, elapsedMs);
  const { observationFresh, encoded } = observation;
  const intent = session?.committedIntent;
  const pending = session?.pendingOperation;
  const now = status.serverNow + elapsedMs;
  const dispatch = dispatchState(session, now);
  const { scheduledAt, waitingForDispatch, starting } = dispatch;
  const offAir = isOffAir(status, session);
  const lifecycleFresh = lifecycleIsFresh(session, now, elapsedMs, starting);
  const observedSource =
    encoded && session?.currentSourceId && session.observedSourceRevision !== undefined
      ? { sourceId: session.currentSourceId, revision: session.observedSourceRevision }
      : undefined;
  return {
    session,
    scheduledAt,
    waitingForDispatch,
    starting,
    active,
    observationFresh,
    lifecycleFresh,
    offAir,
    observedSource,
    pending,
    actual: outputLabel(status, session, observation, dispatch, offAir, lifecycleFresh),
    desired: desiredLabel(status, intent),
    pendingLabel: pendingLabel(status, pending),
    ...operatorPermissions(status, session, active, stopping, submitting, waitingForDispatch),
  };
}

export function operatorSourceAvailability(
  source: Pick<OperatorSource, "sourceId" | "revision" | "input">,
  observation: SourceObservation | undefined,
  now: number,
  observedSource?: { sourceId: string; revision: number },
) {
  const state = reportedSourceState(observation, now);
  const label = feedStatusLabels[state];
  if (state === "offline" || state === "unavailable") return label;
  if (observedSource?.sourceId === source.sourceId && observedSource.revision === source.revision) return "On air";
  // Direct video has no provider liveness probe; decoder readiness is separate.
  if (source.input?.kind === "direct_media") return "Direct video";
  return label;
}

export function resourceFresh(session: OperatorSession | undefined, now: number) {
  const resources = session?.resources;
  return Boolean(
    resources?.fresh &&
    resources.observedAt !== undefined &&
    now >= resources.observedAt &&
    now - resources.observedAt < resources.staleAfterMs,
  );
}

export function operatorStatusWindow(
  status: OperatorStatus,
  preview: OperatorSource | undefined,
  nextSourceId?: string,
) {
  const session = status.sessions.find((row) => row.sessionId === status.program?.activeSessionId);
  const current =
    status.sources.find((row) => row.sourceId === session?.currentSourceId) ??
    (status.currentSlot
      ? status.sources.find((row) => row.eventSlotId === status.currentSlot?.slotId)
      : undefined);
  const next =
    status.sources.find((row) => row.sourceId === nextSourceId) ??
    (status.nextSlot ? status.sources.find((row) => row.eventSlotId === status.nextSlot?.slotId) : undefined);
  return [
    ...new Map(
      [current, next, preview]
        .filter((row): row is OperatorSource =>
          Boolean(row?.input && row.input.kind !== "direct_media" && row.publicUrl && row.hasPublicUrl),
        )
        .map((row) => [row.sourceId, row]),
    ).values(),
  ];
}
