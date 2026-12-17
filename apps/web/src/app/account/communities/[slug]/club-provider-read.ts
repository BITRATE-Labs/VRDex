"use client";

import { useEffect, useMemo, useReducer, useState } from "react";
import { useMutation, useQueries } from "convex/react";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { useOptionalClubWorkspace } from "./club-workspace";
import { api } from "@convex-generated-api";
import type { Id } from "../../../../../../../convex/_generated/dataModel";

export type ProviderReadParams = FunctionArgs<
  typeof api.clubProviderReads.request
>["params"];
export type ProviderReadResult = NonNullable<
  FunctionReturnType<typeof api.clubProviderReads.get>
>;
export type ProviderItem = NonNullable<
  ProviderReadResult["result"]
>["items"][number];

type ReadTicket = {
  key: string;
  id?: Id<"clubProviderReadRequests">;
  error?: string;
  attempt?: { nonce: string; startedAt: number };
};

type Observation = {
  nonce: string;
  requestId: Id<"clubProviderReadRequests">;
  observedAt: number;
  deadline: number;
};

type ReadResult = ProviderReadResult | Error | null | undefined;

function subscriptionKey(
  communityProfileId: Id<"profiles">,
  params: ProviderReadParams | null,
  revision: number,
  workspace: ReturnType<typeof useOptionalClubWorkspace>,
) {
  const integration = workspace?.integration;
  return JSON.stringify([
    communityProfileId, params, revision, workspace?.actor, workspace?.readableCategories,
    workspace?.visibility, workspace?.connectionState,
    integration && [
      integration._id, integration.telemetryEpochStartedAt, integration.createdAt,
      integration.state, integration.killSwitchEnabled, integration.assignedCollectorAccountId,
      integration.enabledFeatures,
    ],
  ]);
}

function providerObservation(result: ReadResult) {
  const read = result && !(result instanceof Error) ? result : null;
  const pending = read?.state === "pending" || read?.state === "running";
  return { read, pending };
}

function observationStatus(
  read: ProviderReadResult | null,
  requestId: ReadTicket["id"],
  attempt: ReadTicket["attempt"],
  observation: Observation | null,
  pendingNonce: string | null,
) {
  const observationResult = read?.result;
  const sameAttempt =
    attempt !== undefined &&
    attempt.nonce === observation?.nonce &&
    requestId === observation?.requestId;
  const needsFreshEvaluation =
    read?.state === "succeeded" &&
    (attempt?.nonce === pendingNonce ||
      (sameAttempt &&
        observationResult != null &&
        observationResult.observedAt !== observation?.observedAt));
  return { sameAttempt, needsFreshEvaluation };
}

function observationDeadline(
  read: ProviderReadResult | null,
  requestId: ReadTicket["id"],
  attempt: ReadTicket["attempt"],
  observation: Observation | null,
  sameAttempt: boolean,
  needsFreshEvaluation: boolean,
) {
  const observationResult = read?.result;
  // Accept the first deadline once per attempt and observation. Reactive query
  // updates have already aged the remainder, so do not charge that time again.
  // Replays, including larger durations, cannot renew the accepted deadline.
  const eligible =
    attempt &&
    requestId &&
    read?.state === "succeeded" &&
    read.fresh &&
    observationResult &&
    read.remainingFreshMs > 0 &&
    !needsFreshEvaluation;
  if (!eligible) return { deadline: 0 };
  if (sameAttempt) return { deadline: observation?.deadline ?? 0 };
  return {
    deadline: 0,
    nextObservation: {
      nonce: attempt.nonce,
      requestId,
      observedAt: observationResult.observedAt,
      // Anchor before the query, conservatively charging transport time.
      deadline: attempt.startedAt + read.remainingFreshMs,
    },
  };
}

function providerReadStatus(
  ticket: ReadTicket | null,
  key: string,
  result: ReadResult,
  params: ProviderReadParams | null,
  read: ProviderReadResult | null,
  pending: boolean,
) {
  const error =
    ticket?.key === key && ticket.error
      ? ticket.error
      : result instanceof Error
        ? result.message
        : result === null
          ? "Data expired. Refresh to continue."
          : result?.state === "failed"
            ? "Unable to load data. Try refreshing."
            : null;
  return {
    data: read ? read.result : null,
    error,
    loading: params !== null && !error && (!read || pending),
  };
}

export function useClubProviderRead(
  communityProfileId: Id<"profiles">,
  params: ProviderReadParams | null,
) {
  const request = useMutation(api.clubProviderReads.request);
  const [revision, refresh] = useReducer((value: number) => value + 1, 0);
  const workspace = useOptionalClubWorkspace();
  const key = subscriptionKey(communityProfileId, params, revision, workspace);
  const [ticket, setTicket] = useState<ReadTicket | null>(null);
  const [previousKey, setPreviousKey] = useState(key);
  if (previousKey !== key) {
    setPreviousKey(key);
    setTicket(null);
  }
  const [pendingNonce, setPendingNonce] = useState<string | null>(null);
  const [observation, setObservation] = useState<Observation | null>(null);
  const [freshDeadline, setFreshDeadline] = useState(0);
  useEffect(() => {
    const [profile, parameters] = JSON.parse(key) as [
      Id<"profiles">,
      ProviderReadParams | null,
      number,
    ];
    if (!parameters) return;
    let active = true;
    void request({ communityProfileId: profile, params: parameters })
      .then((id) => {
        if (active)
          setTicket({
            key,
            id,
            attempt: { nonce: crypto.randomUUID(), startedAt: performance.now() },
          });
      })
      .catch((cause) => {
        if (active)
          setTicket({
            key,
            error:
              cause instanceof Error ? cause.message : "Unable to load data.",
          });
      });
    return () => {
      active = false;
    };
  }, [key, request]);
  const requestId = ticket?.key === key ? ticket.id : undefined;
  const attempt = ticket?.key === key ? ticket.attempt : undefined;
  const queries = useMemo<
    Record<
      string,
      {
        query: typeof api.clubProviderReads.get;
        args: FunctionArgs<typeof api.clubProviderReads.get>;
      }
    >
  >(
    () =>
      Object.fromEntries(
        requestId && attempt
          ? [
              [
                "read",
                {
                  query: api.clubProviderReads.get,
                  args: { requestId, freshnessNonce: attempt.nonce },
                },
              ],
            ]
          : [],
      ),
    [requestId, attempt],
  );
  const result = useQueries(queries).read as ReadResult;
  const { read, pending } = providerObservation(result);
  if (pending && attempt && pendingNonce !== attempt.nonce)
    setPendingNonce(attempt.nonce);
  const { sameAttempt, needsFreshEvaluation } = observationStatus(read, requestId, attempt, observation, pendingNonce);
  useEffect(() => {
    if (!needsFreshEvaluation) return;
    // The observation happened after this subscription began. Re-evaluate once
    // so time spent waiting for the worker does not consume the new evidence.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setTicket((current) =>
      current?.key === key
        ? {
            ...current,
            attempt: { nonce: crypto.randomUUID(), startedAt: performance.now() },
          }
        : current,
    );
  }, [key, needsFreshEvaluation]);
  const { deadline, nextObservation } = observationDeadline(
    read, requestId, attempt, observation, sameAttempt, needsFreshEvaluation,
  );
  if (nextObservation) setObservation(nextObservation);
  useEffect(() => {
    const remaining = deadline - performance.now();
    // Synchronize readiness with the external monotonic clock after evaluation.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setFreshDeadline(remaining > 0 ? deadline : 0);
    if (remaining <= 0) return;
    const timer = setTimeout(
      () => setFreshDeadline(0),
      Math.max(0, Math.ceil(remaining)),
    );
    return () => clearTimeout(timer);
  }, [deadline]);
  return {
    requestId,
    ...providerReadStatus(ticket, key, result, params, read, pending),
    fresh: !needsFreshEvaluation && deadline > 0 && freshDeadline === deadline,
    refresh,
  };
}
