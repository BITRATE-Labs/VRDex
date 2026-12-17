"use client";

import {
  decideSelectedReviews,
  reviewDecisionSchema,
  type ReviewDecision,
  type CommandReceipt,
} from "@vrdex/api-contracts";
import { useEffect, useRef, useState } from "react";
import { useMutation, usePaginatedQuery, useQuery } from "convex/react";
import type { Id } from "../../../../../../convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { api } from "@convex-generated-api";
import { Button } from "@/components/ui/button";
import { Card, SectionTitle } from "@/components/ui/card";
import { Field, Select } from "@/components/ui/field";
import { Notice } from "@/components/ui/notice";
import { reviewDecisionMessage } from "./media-review-view";
import { type ReviewRow, ReviewCard } from "./media-review-card";

export { ReviewCardView } from "./media-review-card";

type ReviewAccess = FunctionReturnType<typeof api.profileMediaSubmissions.getReviewAccess> | undefined;

type ReviewStatus = "submitted" | "under_review" | "approved" | "rejected";

function useReviewQueue(access: ReviewAccess, profileId: string, batchId: string) {
  const [queueStatus, setQueueStatus] = useState<ReviewStatus>("submitted");
  const [cleanupStatus, setCleanupStatus] = useState<string | null>(null);
  const effectiveProfileId =
    profileId || (access && !access.superAdmin ? (access.profiles[0]?.profileId ?? "") : "");
  const reviewQueryArgs =
    access === undefined
      ? "skip"
      : batchId
        ? { batchId: batchId as Id<"contributionBatches">, status: queueStatus }
        : access.superAdmin && profileId === ""
          ? { status: queueStatus }
          : effectiveProfileId
            ? {
                profileId: effectiveProfileId as Id<"profiles">,
                status: queueStatus,
              }
            : "skip";
  const {
    results: submissions,
    status: paginationStatus,
    loadMore,
  } = usePaginatedQuery(api.profileMediaSubmissions.listForReview, reviewQueryArgs, { initialNumItems: 40 });

  const checkpoint = useRef({ scope: "", count: 0, emptyPages: 0, loading: false });
  useEffect(() => {
    const scope = `${batchId}:${queueStatus}:${effectiveProfileId}`;
    if (checkpoint.current.scope !== scope || paginationStatus === "LoadingFirstPage")
      checkpoint.current = { scope, count: 0, emptyPages: 0, loading: false };
    const state = checkpoint.current;
    if (!batchId) return;
    if (paginationStatus === "LoadingMore") {
      state.loading = true;
      return;
    }
    if (paginationStatus !== "CanLoadMore") return;
    const empty = submissions.length === state.count;
    const follow = state.loading || submissions.length === 0;
    state.count = submissions.length;
    state.loading = false;
    state.emptyPages = empty ? state.emptyPages + 1 : 0;
    // Bound subscriptions even if a backend cursor makes no progress.
    if (follow && empty && state.emptyPages <= 40) {
      state.loading = true;
      loadMore(40);
    }
  }, [batchId, queueStatus, effectiveProfileId, submissions, paginationStatus, loadMore]);

  async function cleanDueFiles() {
    setCleanupStatus(null);
    const response = await fetch("/api/account/media-review/cleanup", {
      method: "POST",
    });
    const result = (await response.json().catch(() => null)) as {
      completed?: number;
      error?: string;
    } | null;
    setCleanupStatus(
      response.ok ? `${result?.completed ?? 0} candidate files deleted.` : (result?.error ?? "Cleanup failed."),
    );
  }
  function loadNextPage() {
    checkpoint.current.loading = true;
    checkpoint.current.emptyPages = 0;
    loadMore(40);
  }
  return {
    submissions,
    paginationStatus,
    effectiveProfileId,
    queueStatus,
    setQueueStatus,
    cleanupStatus,
    cleanDueFiles,
    loadNextPage,
  };
}

function useMediaReview(runSelected: typeof decideSelectedReviews) {
  const access = useQuery(api.profileMediaSubmissions.getReviewAccess);
  const [profileId, setProfileId] = useState("");
  const [batchId, setBatchId] = useState("");
  const [selected, setSelected] = useState<ReviewDecision[]>([]);
  const [retained, setRetained] = useState<Record<string, ReviewRow>>({});
  function retain(row: ReviewRow, pending: boolean) {
    setRetained((previous) => {
      const next = { ...previous };
      if (pending) next[row.submissionId] = row;
      else delete next[row.submissionId];
      return next;
    });
    if (pending) setSelected((previous) => previous.filter((item) => item.submissionId !== row.submissionId));
  }
  const [labels, setLabels] = useState<Record<string, string>>({});
  const [receipts, setReceipts] = useState<Array<CommandReceipt & { decision?: "approve" | "reject" }>>([]);
  const [busy, setBusy] = useState(false);
  const [selectionError, setSelectionError] = useState<string | null>(null);
  const decide = useMutation(api.profileMediaSubmissions.decideWithReceipt);
  const assignments = usePaginatedQuery(
    api.profileMediaSubmissions.assignedReviewBatches,
    access?.canReviewMedia ? {} : "skip",
    { initialNumItems: 40 },
  );
  const queue = useReviewQueue(access, profileId, batchId);
  const { submissions } = queue;

  function select(input: ReviewDecision) {
    const parsed = reviewDecisionSchema.safeParse({
      ...input,
      publicReason: input.publicReason?.trim() || undefined,
    });
    if (!parsed.success) {
      setSelectionError("Decision failed.");
      return;
    }
    input = parsed.data;
    setSelectionError(null);
    setReceipts((previous) => previous.filter((receipt) => receipt.resourceId !== input.submissionId));
    setLabels((previous) => ({
      ...previous,
      [input.submissionId]:
        submissions.find((row) => row.submissionId === input.submissionId)?.profileDisplayName ?? "Media",
    }));
    setSelected((previous) =>
      previous.some((p) => p.submissionId === input.submissionId)
        ? previous.map((p) => (p.submissionId === input.submissionId ? input : p))
        : previous.length < 20
          ? [...previous, input]
          : previous,
    );
  }
  async function submitSelected() {
    setBusy(true);
    setSelectionError(null);
    try {
      const result = await runSelected({ decisions: selected }, (input) =>
        decide({
          ...input,
          submissionId: input.submissionId as Id<"profileMediaSubmissions">,
        }),
      );
      setReceipts(
        result.receipts.map((receipt, index) => ({
          ...receipt,
          decision: selected[index]!.decision,
        })),
      );
      const committed = new Set(
        result.receipts.flatMap((r, i) =>
          r.operationState === "committed" ? [selected[i]!.idempotencyKey] : [],
        ),
      );
      setSelected((previous) => previous.filter((p) => !committed.has(p.idempotencyKey)));
    } catch {
      setSelectionError("Decision failed.");
    } finally {
      setBusy(false);
    }
  }
  return {
    access,
    batchId,
    setBatchId,
    assignments,
    setProfileId,
    queue,
    selectionError,
    selected,
    setSelected,
    receipts,
    busy,
    labels,
    submitSelected,
    select,
    retain,
    retained,
  };
}

type ReviewState = ReturnType<typeof useMediaReview>;

function ReviewFilters({ state }: { state: ReviewState }) {
  const { access, batchId, setBatchId, assignments, setProfileId } = state;
  const { effectiveProfileId, setQueueStatus, queueStatus, cleanDueFiles } = state.queue;
  return (
    <div className="flex flex-wrap items-end justify-between gap-4">
      <SectionTitle>Media review</SectionTitle>
      <div className="flex flex-wrap items-end gap-3">
        {access?.canReviewMedia ? (
          <Field>
            Collection
            <Select value={batchId} onChange={(event) => setBatchId(event.target.value)}>
              <option value="">None</option>
              {assignments.results.map((batch) => (
                <option key={batch.batchId} value={batch.batchId}>
                  {batch.label}
                </option>
              ))}
            </Select>
            {assignments.status === "CanLoadMore" ? (
              <Button onClick={() => assignments.loadMore(40)} type="button" variant="ghost">
                Load more
              </Button>
            ) : null}
          </Field>
        ) : null}
        {access && (access.superAdmin || access.profiles.length > 1) ? (
          <Field className="min-w-64">
            Queue
            <Select onChange={(event) => setProfileId(event.target.value)} value={effectiveProfileId}>
              {access.superAdmin ? <option value="">All profiles</option> : null}
              {access.profiles.map((profile) => (
                <option key={profile.profileId} value={profile.profileId}>
                  {profile.displayName}
                </option>
              ))}
            </Select>
          </Field>
        ) : null}
        <Field>
          Status
          <Select onChange={(event) => setQueueStatus(event.target.value as ReviewStatus)} value={queueStatus}>
            <option value="submitted">Submitted</option>
            <option value="under_review">Under review</option>
            <option value="approved">Approved</option>
            <option value="rejected">Rejected</option>
          </Select>
        </Field>
        {access?.superAdmin ? (
          <Button onClick={() => void cleanDueFiles()} type="button" variant="ghost">
            Clean due files
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function ReviewNotices({ state }: { state: ReviewState }) {
  const { access, selectionError } = state;
  const { cleanupStatus, submissions, paginationStatus } = state.queue;
  return (
    <>
      {cleanupStatus ? <Notice role="status">{cleanupStatus}</Notice> : null}
      {access === undefined || paginationStatus === "LoadingFirstPage" ? (
        <p aria-busy="true" className="text-sm text-muted">
          Loading…
        </p>
      ) : null}
      {access && !access.superAdmin && !access.canReviewMedia && access.profiles.length === 0 ? (
        <Notice variant="warning">Profile media review access is required.</Notice>
      ) : null}
      {submissions.length === 0 && paginationStatus === "Exhausted" ? <Notice>No results</Notice> : null}
      {selectionError ? (
        <Notice role="status" variant="warning">
          {selectionError}
        </Notice>
      ) : null}
    </>
  );
}

export function MediaReviewPanel({
  runSelected = decideSelectedReviews,
}: { runSelected?: typeof decideSelectedReviews } = {}) {
  const state = useMediaReview(runSelected);
  const { selected, setSelected, receipts, busy, labels, submitSelected, select, retain, retained } = state;
  const { paginationStatus, submissions, loadNextPage } = state.queue;
  return (
    <main className="grid gap-6">
      <ReviewFilters state={state} />
      <ReviewNotices state={state} />
      <ReviewSelection
        labels={labels}
        selected={selected}
        receipts={receipts}
        busy={busy}
        submit={() => void submitSelected()}
        remove={(id) => setSelected((previous) => previous.filter((p) => p.submissionId !== id))}
      />
      <div className="grid gap-4">
        {[
          ...submissions,
          ...Object.values(retained).filter(
            (row) => !submissions.some((item) => item.submissionId === row.submissionId),
          ),
        ].map((row) => (
          <ReviewCard
            key={row.submissionId}
            row={row}
            select={select}
            selected={selected.find((p) => p.submissionId === row.submissionId)}
            retain={retain}
          />
        ))}
      </div>
      {paginationStatus === "CanLoadMore" ? (
        <Button onClick={loadNextPage} type="button" variant="ghost">
          Load more
        </Button>
      ) : null}
    </main>
  );
}

export function ReviewSelection({
  labels,
  selected,
  receipts,
  busy,
  submit,
  remove,
}: {
  labels: Record<string, string>;
  selected: ReviewDecision[];
  receipts: Array<CommandReceipt & { decision?: "approve" | "reject" }>;
  busy: boolean;
  submit: () => void;
  remove: (id: string) => void;
}) {
  if (!selected.length && !receipts.length) return null;
  return (
    <Card>
      <SectionTitle>Selected ({selected.length}/20)</SectionTitle>
      <ul className="mt-4 grid gap-3">
        {selected.map((input) => (
          <li className="flex min-w-0 flex-wrap items-center gap-3 text-sm" key={input.submissionId}>
            <span className="break-all">{labels[input.submissionId] ?? "Media"}</span>
            <span>{input.decision === "approve" ? "Approve" : "Reject"}</span>
            <Button disabled={busy} onClick={() => remove(input.submissionId)} type="button" variant="ghost">
              Remove
            </Button>
          </li>
        ))}
      </ul>
      <Button
        className="mt-4"
        disabled={busy || !selected.length}
        onClick={submit}
        type="button"
        variant="primary"
      >
        Decide selected
      </Button>
      {receipts.map((receipt) => (
        <p role="status" className="mt-3 break-words text-sm" key={receipt.operationId}>
          {labels[receipt.resourceId ?? ""] ?? "Media"}:{" "}
          {reviewDecisionMessage(receipt, receipt.decision).message}
        </p>
      ))}
    </Card>
  );
}
