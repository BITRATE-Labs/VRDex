import type { OperatorStatus } from "../app/_components/event-operator-view";
import { eventBroadcastObservationFresh } from "./event-broadcast-observation";
import { feedStatusLabels, reportedSourceState, type SourceObservation } from "./event-source-observations";
export type OperatorSession = OperatorStatus["sessions"][number];
export type OperatorSource = OperatorStatus["sources"][number];
export function operatorViewState(
  status: OperatorStatus,
  elapsedMs: number,
  submitting = false,
  stopping = false,
) {
  const session = status.program?.activeSessionId
    ? status.sessions.find(
        (row) => row.sessionId === status.program?.activeSessionId,
      )
    : status.sessions.find(
        (row) => !row.connectionTest && ["ended", "error"].includes(row.status),
      );
  const active = Boolean(
    session && !["ended", "error"].includes(session.status),
  );
  const stopPending = stopping || session?.status === "stopping";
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
      ? session.observedSourceRevision !== undefined &&
        session.observedSlotKey !== undefined
      : session.status === "hold");
  const sourceLabel = (id?: string, revision?: number) => {
    const source = status.sources.find((row) => row.sourceId === id);
    return source
      ? `${source.label}${revision === undefined ? "" : ` · r${revision}`}`
      : id
        ? "Source unavailable"
        : "Slate";
  };
  const intent = session?.committedIntent;
  const pending = session?.pendingOperation;
  const canStop = status.canControl && active && !stopPending;
  const now = status.serverNow + elapsedMs;
  const waitingForDispatch = session?.status === "scheduled" && !session.dispatchId;
  const scheduledAt = waitingForDispatch && session.scheduledStartAt !== undefined && session.scheduledStartAt > now
    ? session.scheduledStartAt : undefined;
  const starting = session?.status === "starting" || (waitingForDispatch && scheduledAt === undefined);
  const canOperate = canStop && !waitingForDispatch && !session?.connectionTest;
  const offAir = session?.status === "ended" ||
    (session?.status === "error" && !status.outputConfigurationLocked) ||
    (!status.program?.activeSessionId && !status.outputConfigurationLocked);
  const lifecycleDeadline = session?.leaseExpiresAt ??
    (starting ? session?.readyDeadlineAt :
      session?.stopRequestedAt === undefined ? undefined : session.stopRequestedAt + 30_000);
  const lifecycleFresh = Boolean((starting || session?.status === "stopping") &&
    Number.isFinite(now) && elapsedMs >= 0 && lifecycleDeadline !== undefined &&
    Number.isFinite(lifecycleDeadline) && lifecycleDeadline > now);
  const awaitingOutput = !session || session.programObservedAt !== undefined && !observationFresh ||
    session.status === "error" || starting && !lifecycleFresh
      ? "Output unconfirmed"
      : "Waiting for signal";
  const observedSource = encoded && session?.currentSourceId && session.observedSourceRevision !== undefined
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
    actual: encoded
      ? sourceLabel(session?.currentSourceId, session?.observedSourceRevision)
      : offAir || scheduledAt !== undefined ? "Off air"
        : lifecycleFresh ? starting ? "Starting" : "Stopping"
        : awaitingOutput,
    desired:
      intent?.kind === "manual"
        ? sourceLabel(intent.sourceId, intent.revision)
        : intent?.kind === "automatic"
          ? "Automatic"
          : intent?.kind === "slate"
            ? "Slate"
            : "No mode requested",
    pendingLabel:
      pending?.target?.kind === "source"
        ? sourceLabel(
            pending.target.source.sourceId,
            pending.target.source.revision,
          )
        : pending?.target?.kind === "slate"
          ? "Slate"
          : "None",
    canTake: canOperate && !submitting && !pending,
    canCancel: canOperate && pending?.phase === "preparing",
    canCut: canOperate,
    canStop,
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
export function resourceFresh(
  session: OperatorSession | undefined,
  now: number,
) {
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
  const session = status.sessions.find(
    (row) => row.sessionId === status.program?.activeSessionId,
  );
  const current =
    status.sources.find((row) => row.sourceId === session?.currentSourceId) ??
    (status.currentSlot
      ? status.sources.find(
          (row) => row.eventSlotId === status.currentSlot?.slotId,
        )
      : undefined);
  const next = status.sources.find(row => row.sourceId === nextSourceId) ??
    (status.nextSlot
      ? status.sources.find(row => row.eventSlotId === status.nextSlot?.slotId)
      : undefined);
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
