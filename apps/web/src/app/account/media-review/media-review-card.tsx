import Link from "next/link";
import {
  reviewDecisionSchema,
  type ReviewDecision,
  type ReviewDetail,
  type CommandReceipt,
} from "@vrdex/api-contracts";
import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import type { Id } from "../../../../../../convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { api } from "@convex-generated-api";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Field, Textarea } from "@/components/ui/field";
import { Notice } from "@/components/ui/notice";
import { MediaReviewComparison } from "@/components/media-review-comparison";
import { reviewDecisionMessage, reviewPlacementImage } from "./media-review-view";

export type ReviewRow = FunctionReturnType<typeof api.profileMediaSubmissions.listForReview>["page"][number];

export function ReviewCard({
  row,
  select,
  selected,
  retain,
}: {
  row: ReviewRow;
  select: (decision: ReviewDecision) => void;
  selected?: ReviewDecision;
  retain: (row: ReviewRow, pending: boolean) => void;
}) {
  const detail = useQuery(api.profileMediaSubmissions.reviewDetail, {
    submissionId: row.submissionId,
  });
  const decide = useMutation(api.profileMediaSubmissions.decideWithReceipt);
  const rebase = useMutation(api.profileMediaSubmissions.rebase);
  const suppress = useMutation(api.profileMediaSubmissions.suppressApprovedAsset);
  return (
    <ReviewCardView
      row={row}
      detail={detail}
      decide={(input) => decide({ ...input, submissionId: row.submissionId })}
      rebase={(input) => rebase({ ...input, submissionId: row.submissionId })}
      suppress={suppress}
      select={select}
      selected={selected}
      onPendingChange={(pending) => retain(row, pending)}
    />
  );
}

type ReviewCardProps = {
  row: ReviewRow;
  detail: ReviewDetail | null | undefined;
  decide: (input: ReviewDecision) => Promise<CommandReceipt>;
  rebase: (input: {
    submissionId: string;
    expectedReviewVersion: string;
    idempotencyKey: string;
  }) => Promise<CommandReceipt>;
  suppress: (input: {
    submissionId: Id<"profileMediaSubmissions">;
    reason: string;
  }) => Promise<{ suppressed: boolean }>;
  select: (decision: ReviewDecision) => void;
  selected?: ReviewDecision;
  onPendingChange?: (pending: boolean) => void;
};

function useReviewActions({ row, detail, decide, rebase, suppress, select, onPendingChange }: ReviewCardProps) {
  const [busy, setBusy] = useState(false);
  const [publicDisposition, setPublicDisposition] = useState("");
  const [privateReason, setPrivateReason] = useState("");
  const [suppressionReason, setSuppressionReason] = useState("");
  const [status, setStatus] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);

  const [pending, setPending] = useState<
    | { kind: "decide"; input: ReviewDecision }
    | { kind: "rebase"; input: Parameters<ReviewCardProps["rebase"]>[0] }
    | null
  >(null);

  async function runPending(command: NonNullable<typeof pending>) {
    if (busy) return;
    setPending(command);
    onPendingChange?.(true);
    setBusy(true);
    setStatus(null);
    try {
      const receipt = command.kind === "decide" ? await decide(command.input) : await rebase(command.input);
      const result = reviewDecisionMessage(
        receipt,
        command.kind === "decide" ? command.input.decision : undefined,
      );
      setStatus(
        command.kind === "rebase" && receipt.operationState === "committed" ? "Rebased" : result.message,
      );
      setConflict(result.conflict);
      if (receipt.operationState !== "in_progress") {
        setPending(null);
        onPendingChange?.(false);
      }
    } catch {
      setStatus("Outcome unknown");
    } finally {
      setBusy(false);
    }
  }
  async function submit(decision: "approve" | "reject") {
    if (!detail || pending || busy) return;
    const input = reviewDecisionSchema.safeParse({
      submissionId: row.submissionId,
      expectedReviewVersion: detail.reviewVersion,
      decision,
      idempotencyKey: crypto.randomUUID(),
      publicReason: publicDisposition.trim() || undefined,
      privateReason,
    });
    if (!input.success) return;
    await runPending({ kind: "decide", input: input.data });
  }

  function selectDecision(decision: "approve" | "reject") {
    if (!detail || pending || busy) return;
    select({
      submissionId: row.submissionId,
      expectedReviewVersion: detail.reviewVersion,
      decision,
      privateReason,
      publicReason: publicDisposition.trim() || undefined,
      idempotencyKey: crypto.randomUUID(),
    });
  }
  async function rebaseCandidate() {
    if (!detail || pending || busy) return;
    await runPending({
      kind: "rebase",
      input: {
        submissionId: row.submissionId,
        expectedReviewVersion: detail.reviewVersion,
        idempotencyKey: crypto.randomUUID(),
      },
    });
  }
  async function suppressAsset() {
    if (!window.confirm("Suppress media")) return;
    setBusy(true);
    setStatus(null);
    try {
      const result = await suppress({
        submissionId: row.submissionId,
        reason: suppressionReason,
      });
      setStatus(result.suppressed ? "Suppressed." : "Already suppressed.");
    } catch (error) {
      setStatus(error instanceof Error ? error.message.split("\n")[0] : "Suppression failed.");
    } finally {
      setBusy(false);
    }
  }
  return {
    busy,
    publicDisposition,
    setPublicDisposition,
    privateReason,
    setPrivateReason,
    suppressionReason,
    setSuppressionReason,
    status,
    conflict,
    pending,
    runPending,
    submit,
    selectDecision,
    rebaseCandidate,
    suppressAsset,
  };
}

type ReviewActions = ReturnType<typeof useReviewActions>;

function ReviewSource({ row }: { row: ReviewRow }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div>
        {row.profileIsPublic ? (
          <Link className="text-xl font-semibold hover:underline" href={`/${row.profileSlug}`}>
            {row.profileDisplayName}
          </Link>
        ) : (
          <p className="text-xl font-semibold">{row.profileDisplayName}</p>
        )}
        <p className="mt-1 text-sm text-muted">
          {row.requestKind !== "identity_placement"
            ? "Media kit"
            : row.requestedPlacement === "profile_image"
              ? "Profile image"
              : "Primary logo"}
        </p>
      </div>
      {row.sourceUrl ? (
        <a className="text-sm underline" href={row.sourceUrl} rel="noreferrer" target="_blank">
          Source
        </a>
      ) : (
        <span className="max-w-full break-words text-sm [overflow-wrap:anywhere]">{row.sourceDescription}</span>
      )}
    </div>
  );
}

function CandidatePreview({ row, detail }: Pick<ReviewCardProps, "row" | "detail">) {
  if (detail === undefined)
    return (
      <p aria-busy="true" className="mt-5 text-sm text-muted">
        Loading…
      </p>
    );
  if (!detail) return null;
  return (
    <div className="mt-5">
      {detail.requestKind === "identity_placement" ? (
        <MediaReviewComparison
          candidateAlt={row.altText || `Candidate for ${row.profileDisplayName}`}
          candidateSrc={
            detail.candidate.rendition ? `/api/account/media-review/submissions/${row.submissionId}/file` : null
          }
          currentAlt={`Current image for ${row.profileDisplayName}`}
          currentSrc={reviewPlacementImage(detail)}
        />
      ) : detail.candidate.rendition ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          className="h-64 w-full rounded-card bg-surface-raised object-contain"
          alt={row.altText || "Candidate"}
          src={`/api/account/media-review/submissions/${row.submissionId}/file`}
        />
      ) : (
        <Notice>Unavailable</Notice>
      )}
    </div>
  );
}

function ProposalDetails({ row }: { row: ReviewRow }) {
  return (
    <dl className="mt-5 grid gap-3 text-sm sm:grid-cols-2">
      <div>
        <dt className="text-muted">Credit</dt>
        <dd>{row.credit}</dd>
      </div>
      <div>
        <dt className="text-muted">Alt text</dt>
        <dd>{row.altText || "Not provided"}</dd>
      </div>
      <div>
        <dt className="text-muted">Prior matching proposals</dt>
        <dd>
          {row.priorProposalCount}
          {row.priorProposalCountTruncated ? "+" : ""}
        </dd>
      </div>
      {row.submitterDisplayName || row.submitterEmail ? (
        <div>
          <dt className="text-muted">Submitter</dt>
          <dd>{row.submitterDisplayName || row.submitterEmail}</dd>
          {row.submitterDisplayName && row.submitterEmail ? (
            <dd className="text-xs text-muted">{row.submitterEmail}</dd>
          ) : null}
        </div>
      ) : null}
    </dl>
  );
}

function SuppressionForm({ actions }: { actions: ReviewActions }) {
  const { suppressionReason, setSuppressionReason, busy, status, suppressAsset } = actions;
  return (
    <div className="mt-5 grid gap-4">
      <Field>
        Suppression reason
        <Textarea
          maxLength={1000}
          onChange={(event) => setSuppressionReason(event.target.value)}
          required
          rows={3}
          value={suppressionReason}
        />
      </Field>
      <Button
        disabled={busy || suppressionReason.trim() === ""}
        onClick={() => void suppressAsset()}
        type="button"
        variant="dangerGhost"
      >
        Suppress media
      </Button>
      {status ? <Notice role="status">{status}</Notice> : null}
    </div>
  );
}

function DecisionForm({ detail, actions }: { detail: ReviewCardProps["detail"]; actions: ReviewActions }) {
  const {
    busy,
    pending,
    privateReason,
    setPrivateReason,
    publicDisposition,
    setPublicDisposition,
    rebaseCandidate,
    selectDecision,
    submit,
    status,
  } = actions;
  const locked = busy || pending !== null;
  const requiresDetail = locked || !detail;
  const approvalDisabled = requiresDetail || !privateReason.trim();
  const rejectionDisabled = locked || !privateReason.trim() || !publicDisposition.trim();
  return (
    <div className="mt-5 grid gap-4">
      <Field>
        Public rejection reason
        <Textarea
          disabled={locked}
          maxLength={240}
          onChange={(event) => setPublicDisposition(event.target.value)}
          rows={2}
          value={publicDisposition}
        />
      </Field>
      <Field>
        Private review reason
        <Textarea
          disabled={locked}
          maxLength={1000}
          onChange={(event) => setPrivateReason(event.target.value)}
          required
          rows={3}
          value={privateReason}
        />
      </Field>
      <div className="flex flex-wrap gap-3">
        <Button disabled={requiresDetail} onClick={() => void rebaseCandidate()} type="button" variant="ghost">
          Rebase
        </Button>
        <Button
          disabled={approvalDisabled}
          onClick={() => selectDecision("approve")}
          type="button"
          variant="ghost"
        >
          Select approval
        </Button>
        <Button
          disabled={rejectionDisabled || !detail}
          onClick={() => selectDecision("reject")}
          type="button"
          variant="ghost"
        >
          Select rejection
        </Button>
        <Button
          disabled={approvalDisabled}
          onClick={() => void submit("approve")}
          type="button"
          variant="primary"
        >
          Approve
        </Button>
        <Button
          disabled={rejectionDisabled}
          onClick={() => void submit("reject")}
          type="button"
          variant="dangerGhost"
        >
          Reject
        </Button>
      </div>
      {status ? <Notice role="status">{status}</Notice> : null}
    </div>
  );
}

export function ReviewCardView(props: ReviewCardProps) {
  const { row, detail, selected } = props;
  const actions = useReviewActions(props);
  const { busy, pending, conflict, runPending } = actions;
  return (
    <Card>
      <ReviewSource row={row} />
      <CandidatePreview row={row} detail={detail} />
      <ProposalDetails row={row} />
      {row.contributorNote ? <Notice className="mt-5">{row.contributorNote}</Notice> : null}
      {detail &&
      (detail.targetProfileUpdatedAt !== detail.currentProfileUpdatedAt ||
        conflict ||
        (selected && selected.expectedReviewVersion !== detail.reviewVersion)) ? (
        <Notice className="mt-5" variant="warning">
          Review changed. Inspect the current images before deciding again.
        </Notice>
      ) : null}
      {row.status === "approved" && row.canSuppress ? (
        <SuppressionForm actions={actions} />
      ) : row.status === "submitted" || row.status === "under_review" ? (
        <DecisionForm actions={actions} detail={detail} />
      ) : null}
      {pending ? (
        <div className="mt-4">
          <Button disabled={busy} onClick={() => void runPending(pending)} type="button">
            Retry
          </Button>
        </div>
      ) : null}
    </Card>
  );
}
