import { getAccountFeatureAccess } from "./_accountFeatures";
import type { Doc, Id } from "./_generated/dataModel";
import { internalQuery, query, type QueryCtx } from "./_generated/server";
import {
  activeBatchAssignment,
  assertReviewActorVerified,
  browserReviewActor,
  reviewActorAttestationArgs,
  reviewerContext,
  trustedReviewActor,
  type ReviewActor,
} from "./_mediaReview";
import { readScopedPagination, writeScopedPagination } from "./_reviewCursor";
import { reviewSubmission } from "./profileMediaSubmissions.policy";
import { reviewPageArgs, reviewPageValidator } from "./profileMediaSubmissions.validators";
import type { PaginationOptions } from "convex/server";
import { v } from "convex/values";

type BatchReviewCursor = {
  nativeCursor: string | null;
  revisionIds: string[];
  submissionIds: string[] | null;
  sourceIsDone: boolean;
  replacementCursor: string | null;
  replacementDone: boolean;
};

function readBatchReviewIds(value: unknown, maximum: number): string[] {
  if (!Array.isArray(value) || value.length > maximum) throw new Error();
  const ids: string[] = [];
  for (const id of value) {
    if (typeof id !== "string" || !id || ids.includes(id)) throw new Error();
    ids.push(id);
  }
  return ids;
}

function isCursorPart(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}
function readBatchCursorFields(input: unknown) {
  if (!input || typeof input !== "object" || Object.keys(input).length !== 7) throw new Error();
  const value = input as Record<string, unknown>;
  const { kind, nativeCursor, revisionIds, submissionIds, sourceIsDone, replacementCursor, replacementDone } = value;
  if (
    kind !== "batch_review_v3" ||
    !isCursorPart(nativeCursor) ||
    !isCursorPart(replacementCursor) ||
    typeof sourceIsDone !== "boolean" ||
    typeof replacementDone !== "boolean" ||
    !("revisionIds" in value) ||
    !("submissionIds" in value)
  )
    throw new Error();
  return { nativeCursor, revisionIds, submissionIds, sourceIsDone, replacementCursor, replacementDone };
}
function readBatchReviewCursor(cursor: string | null): BatchReviewCursor {
  if (cursor === null)
    return {
      nativeCursor: null,
      revisionIds: [],
      submissionIds: null,
      sourceIsDone: false,
      replacementCursor: null,
      replacementDone: false,
    };
  try {
    const value = readBatchCursorFields(JSON.parse(cursor));
    const revisionIds = readBatchReviewIds(value.revisionIds, 40);
    const submissionIds = value.submissionIds === null ? null : readBatchReviewIds(value.submissionIds, 41);
    if (submissionIds !== null && (!submissionIds.length || !revisionIds.length)) throw new Error();
    return {
      nativeCursor: value.nativeCursor,
      revisionIds,
      submissionIds,
      sourceIsDone: value.sourceIsDone,
      replacementCursor: value.replacementCursor,
      replacementDone: value.replacementDone,
    };
  } catch {
    throw new Error("PAGE_CURSOR_INVALID");
  }
}

function writeBatchReviewCursor(checkpoint: BatchReviewCursor) {
  return JSON.stringify({ kind: "batch_review_v3", ...checkpoint });
}

type ReviewRequest = {
  batchId?: Id<"contributionBatches">;
  profileId?: Id<"profiles">;
  status?: "submitted" | "under_review" | "approved" | "rejected";
  paginationOpts: PaginationOptions;
};
type ReviewStatus = NonNullable<ReviewRequest["status"]>;
type Submission = Doc<"profileMediaSubmissions">;
type Revision = Doc<"contributionItemRevisions">;

async function loadBatchRevisions(ctx: QueryCtx, batch: Doc<"contributionBatches">, paginationOpts: PaginationOptions) {
  const requestedReadLimit = paginationOpts.maximumRowsRead;
  if (requestedReadLimit !== undefined && (!Number.isInteger(requestedReadLimit) || requestedReadLimit < 1))
    throw new Error("Invalid review page.");
  // endCursor overrides numItems in native pagination, so bound the source
  // pipeline independently before capturing any remaining revision IDs.
  const maximumRowsRead = Math.min(requestedReadLimit ?? 40, 40);
  const checkpoint = readBatchReviewCursor(paginationOpts.cursor);
  const end = paginationOpts.endCursor == null ? null : readBatchReviewCursor(paginationOpts.endCursor);
  const { cursor: _cursor, endCursor: _endCursor, ...revisionOptions } = paginationOpts;
  const loadRevision = async (value: string) => {
    const id = ctx.db.normalizeId("contributionItemRevisions", value);
    const revision = id ? await ctx.db.get(id) : null;
    if (!revision || revision.batchId !== batch._id) throw new Error("PAGE_CURSOR_INVALID");
    return revision;
  };
  if (end) await Promise.all(end.revisionIds.map(loadRevision));
  // Capture one native source page. Freeze only its remaining revision IDs and
  // the current source's remaining row IDs, then revalidate them on every call.
  const revisions = checkpoint.revisionIds.length
    ? {
        page: await Promise.all(checkpoint.revisionIds.map(loadRevision)),
        isDone: checkpoint.sourceIsDone,
        continueCursor: checkpoint.nativeCursor ?? "",
        splitCursor: null,
        pageStatus: null,
      }
    : await ctx.db
        .query("contributionItemRevisions")
        .withIndex("by_batch_key_revision", (q) => q.eq("batchId", batch._id))
        .paginate({
          ...revisionOptions,
          maximumRowsRead,
          cursor: checkpoint.nativeCursor,
          ...(end ? { endCursor: end.nativeCursor } : {}),
        });
  return { revisions, revisionOptions, maximumRowsRead, checkpoint, end };
}

async function loadBatchSource(ctx: QueryCtx, rev: Revision, status: ReviewStatus) {
  const attempt = await ctx.db
    .query("contributionItemAttempts")
    .withIndex("by_revision", (q) => q.eq("revisionId", rev._id))
    .unique();
  const source = attempt?.submissionId ? await ctx.db.get(attempt.submissionId) : null;
  if (!source || rev.actorUserId !== source.submitterUserId) return null;
  // Assignment provenance must be unique, just as in reviewerContext.
  const sourceAttempts = await ctx.db
    .query("contributionItemAttempts")
    .withIndex("by_submissionId", (q) => q.eq("submissionId", source._id))
    .take(2);
  if (sourceAttempts.length !== 1 || sourceAttempts[0].revisionId !== rev._id) return null;
  const candidate = source.approvedAssetId ? await ctx.db.get(source.approvedAssetId) : null;
  const inheritedEligible =
    source.status === "approved" &&
    source.requestKind !== "identity_placement" &&
    candidate &&
    candidate.profileId === source.profileId &&
    candidate.sourceSubmissionId === source._id &&
    (status === "submitted" || status === "under_review");
  return { source, candidate, inheritedEligible };
}

type BatchSource = NonNullable<Awaited<ReturnType<typeof loadBatchSource>>>;
type BatchProgress = Pick<BatchReviewCursor, "replacementCursor" | "replacementDone" | "submissionIds"> & {
  paginated: boolean;
  pendingRevisions: Revision[];
  page: Awaited<ReturnType<typeof reviewSubmission>>[];
};
type RevisionPage = Awaited<ReturnType<typeof loadBatchRevisions>>;
type ReviewScope = {
  status: ReviewStatus;
  currentActor: ReviewActor;
  superAdmin: boolean;
  args: ReviewRequest;
};

function advanceRevision(state: BatchProgress) {
  state.pendingRevisions.shift();
  state.submissionIds = null;
  state.replacementCursor = null;
  state.replacementDone = false;
}

function batchSubmissionLoader(ctx: QueryCtx, { source, candidate }: BatchSource) {
  const linked = (row: Doc<"profileMediaSubmissions">) =>
    row.profileId === source.profileId &&
    row.submitterUserId === source.submitterUserId &&
    (row._id === source._id || (row.requestKind === "identity_placement" && row.candidateAssetId === candidate?._id));
  const loadRows = async (ids: string[]) =>
    await Promise.all(
      ids.map(async (value) => {
        const id = ctx.db.normalizeId("profileMediaSubmissions", value);
        const row = id ? await ctx.db.get(id) : null;
        if (!row || !linked(row)) throw new Error("PAGE_CURSOR_INVALID");
        return row;
      }),
    );
  return { linked, loadRows };
}

async function loadRevisionRows(
  ctx: QueryCtx,
  state: BatchProgress,
  { end, revisionOptions, maximumRowsRead }: RevisionPage,
  rev: Revision,
  target: BatchSource,
  status: ReviewStatus,
) {
  const { source, candidate, inheritedEligible } = target;
  const { linked, loadRows } = batchSubmissionLoader(ctx, target);
  let rows: Submission[];
  if (state.submissionIds !== null) rows = await loadRows(state.submissionIds);
  else if (inheritedEligible && candidate) {
    // Convex permits one native pagination per query. Checkpoint the source
    // page before starting a replacement page, and resume without truncation.
    if (state.paginated) return null;
    const inherited = await ctx.db
      .query("profileMediaSubmissions")
      .withIndex("by_candidateAssetId_status_expiresAt", (q) =>
        q.eq("candidateAssetId", candidate._id).eq("status", status).gt("expiresAt", Date.now()),
      )
      .paginate({
        ...revisionOptions,
        cursor: state.replacementCursor,
        numItems: 40,
        maximumRowsRead,
        ...(end?.revisionIds[0] === rev._id && end.replacementCursor !== null
          ? { endCursor: end.replacementCursor }
          : {}),
      });
    state.paginated = true;
    state.replacementCursor = inherited.continueCursor;
    state.replacementDone = inherited.isDone;
    rows = [source, ...inherited.page].filter(linked).sort((a, b) => a._id.localeCompare(b._id));
  } else {
    state.replacementDone = true;
    rows = [source];
  }
  const endingRows =
    end?.revisionIds[0] === rev._id && end.replacementCursor === state.replacementCursor ? end.submissionIds : null;
  if (endingRows !== null) await loadRows(endingRows);
  return { rows, endingRows };
}

async function visibleBatchReview(
  ctx: QueryCtx,
  { args, status, currentActor, superAdmin }: ReviewScope,
  { source, inheritedEligible }: BatchSource,
  submission: Submission,
) {
  if (
    (submission._id !== source._id && !inheritedEligible) ||
    submission.status !== status ||
    (args.profileId && submission.profileId !== args.profileId) ||
    (["submitted", "under_review"].includes(status) && submission.expiresAt <= Date.now())
  )
    return null;
  const profile = await ctx.db.get(submission.profileId);
  if (!profile) return null;
  try {
    await reviewerContext(ctx, profile, currentActor, submission);
  } catch {
    return null;
  }
  return await reviewSubmission(ctx, submission, profile, superAdmin);
}

async function appendRevision(
  ctx: QueryCtx,
  scope: ReviewScope,
  state: BatchProgress,
  revisionPage: RevisionPage,
  rev: Revision,
  target: BatchSource,
) {
  const data = await loadRevisionRows(ctx, state, revisionPage, rev, target, scope.status);
  if (!data) return "paused";
  const { rows, endingRows } = data;
  let processed = 0;
  for (const submission of rows) {
    if (state.page.length === scope.args.paginationOpts.numItems) break;
    if (endingRows !== null && submission._id.localeCompare(endingRows[0]) >= 0) return "ended";
    processed++;
    const review = await visibleBatchReview(ctx, scope, target, submission);
    if (review) state.page.push(review);
  }
  state.submissionIds = rows.slice(processed).map((row) => row._id);
  if (state.submissionIds.length) return "paused";
  state.submissionIds = null;
  if (target.inheritedEligible && !state.replacementDone) return "paused";
  advanceRevision(state);
  return endingRows !== null ? "ended" : "continue";
}

async function collectBatchReviews(
  ctx: QueryCtx,
  scope: ReviewScope,
  state: BatchProgress,
  revisionPage: RevisionPage,
) {
  const { end } = revisionPage;
  while (state.pendingRevisions.length) {
    const rev = state.pendingRevisions[0];
    if (state.page.length === scope.args.paginationOpts.numItems) break;
    if (
      state.submissionIds === null &&
      end?.revisionIds[0] === rev._id &&
      end.submissionIds === null &&
      end.replacementCursor === state.replacementCursor
    )
      return true;
    const target = await loadBatchSource(ctx, rev, scope.status);
    if (!target) {
      advanceRevision(state);
      continue;
    }
    const result = await appendRevision(ctx, scope, state, revisionPage, rev, target);
    if (result !== "continue") return result === "ended";
  }
  return false;
}

function batchReviewPage(
  state: BatchProgress,
  { revisions, end }: RevisionPage,
  reachedEnd: boolean,
  paginationOpts: PaginationOptions,
  scope: string,
) {
  const { pendingRevisions, submissionIds: pendingRows, replacementCursor, replacementDone, page } = state;
  const next: BatchReviewCursor =
    reachedEnd && end
      ? end
      : {
          nativeCursor: revisions.continueCursor,
          sourceIsDone: revisions.isDone,
          revisionIds: pendingRevisions.map((rev) => rev._id),
          submissionIds: pendingRows,
          replacementCursor,
          replacementDone,
        };
  const paused = next.revisionIds.length > 0;
  const reachedNativeEnd = !paused && end?.revisionIds.length === 0 && next.nativeCursor === end.nativeCursor;
  return {
    ...writeScopedPagination(
      {
        ...revisions,
        isDone: reachedEnd || reachedNativeEnd || (!paused && revisions.isDone),
        continueCursor:
          (reachedEnd || reachedNativeEnd) && paginationOpts.endCursor != null
            ? paginationOpts.endCursor
            : writeBatchReviewCursor(next),
        splitCursor:
          paused || !revisions.splitCursor
            ? null
            : writeBatchReviewCursor({
                nativeCursor: revisions.splitCursor,
                revisionIds: [],
                submissionIds: null,
                sourceIsDone: false,
                replacementCursor: null,
                replacementDone: false,
              }),
        pageStatus: paused ? null : revisions.pageStatus,
      },
      scope,
    ),
    page,
  };
}

async function reviewBatch(
  ctx: QueryCtx,
  batchId: Id<"contributionBatches">,
  args: ReviewRequest,
  status: ReviewStatus,
  currentActor: ReviewActor,
  paginationOpts: PaginationOptions,
  scope: string,
) {
  const batch = await ctx.db.get(batchId);
  const access = await getAccountFeatureAccess(ctx.db, currentActor.user._id);
  if (!batch || (!access.superAdmin && !(await activeBatchAssignment(ctx, batch._id, currentActor.user._id))))
    throw new Error("BATCH_UNAVAILABLE");
  const revisionPage = await loadBatchRevisions(ctx, batch, paginationOpts);
  const { checkpoint, revisions } = revisionPage;
  const state: BatchProgress = {
    pendingRevisions: [...revisions.page],
    submissionIds: checkpoint.submissionIds,
    replacementCursor: checkpoint.replacementCursor,
    replacementDone: checkpoint.replacementDone,
    paginated: checkpoint.revisionIds.length === 0,
    page: [],
  };
  const reachedEnd = await collectBatchReviews(
    ctx,
    { args, status, currentActor, superAdmin: access.superAdmin },
    state,
    revisionPage,
  );
  return batchReviewPage(state, revisionPage, reachedEnd, paginationOpts, scope);
}

async function authorizedReviewPage(ctx: QueryCtx, args: ReviewRequest, actor?: ReviewActor) {
  if (
    !Number.isInteger(args.paginationOpts.numItems) ||
    args.paginationOpts.numItems < 1 ||
    args.paginationOpts.numItems > 40 ||
    (args.paginationOpts.cursor?.length ?? 0) > 8192 ||
    (args.paginationOpts.endCursor?.length ?? 0) > 8192
  )
    throw new Error("Invalid review page.");
  const status = args.status ?? "submitted";
  const currentActor = actor ?? (await browserReviewActor(ctx));
  assertReviewActorVerified(currentActor);
  const scope = JSON.stringify([currentActor.user._id, args.batchId ?? null, args.profileId ?? null, status]);
  const paginationOpts = readScopedPagination(args.paginationOpts, scope);
  if (args.batchId) return reviewBatch(ctx, args.batchId, args, status, currentActor, paginationOpts, scope);
  return reviewByProfileOrStatus(ctx, args, status, paginationOpts, scope, actor);
}

async function reviewByProfileOrStatus(
  ctx: QueryCtx,
  args: ReviewRequest,
  status: ReviewStatus,
  paginationOpts: PaginationOptions,
  scope: string,
  actor?: ReviewActor,
) {
  let submissionsPage;
  let includeModeratorEvidence = false;
  if (args.profileId !== undefined) {
    const profile = await ctx.db.get(args.profileId);
    if (profile === null) {
      return { page: [], isDone: true, continueCursor: "" };
    }
    const reviewAccess = await reviewerContext(ctx, profile, actor);
    includeModeratorEvidence = reviewAccess.access.superAdmin;
    submissionsPage = await ctx.db
      .query("profileMediaSubmissions")
      .withIndex("by_profileId_status_expiresAt", (query) =>
        query
          .eq("profileId", profile._id)
          .eq("status", status)
          .gt("expiresAt", status === "submitted" || status === "under_review" ? Date.now() : 0),
      )
      .order("asc")
      .paginate(paginationOpts);
  } else {
    const currentActor = actor ?? (await browserReviewActor(ctx));
    assertReviewActorVerified(currentActor);
    const { user } = currentActor;
    const access = await getAccountFeatureAccess(ctx.db, user._id);
    if (!access.superAdmin) throw new Error("Super admin access is required.");
    includeModeratorEvidence = true;
    submissionsPage = await ctx.db
      .query("profileMediaSubmissions")
      .withIndex("by_status_expiresAt", (query) =>
        query
          .eq("status", status)
          .gt("expiresAt", status === "submitted" || status === "under_review" ? Date.now() : 0),
      )
      .order("asc")
      .paginate(paginationOpts);
  }
  const page = await Promise.all(
    submissionsPage.page.map(async (submission) => {
      const profile = await ctx.db.get(submission.profileId);
      return profile === null ? null : await reviewSubmission(ctx, submission, profile, includeModeratorEvidence);
    }),
  ).then((items) => items.filter((item) => item !== null));
  return {
    ...writeScopedPagination(submissionsPage, scope),
    page,
  };
}

export const listForReview = query({
  args: reviewPageArgs,
  returns: reviewPageValidator,
  handler: async (ctx, args) => authorizedReviewPage(ctx, args),
});

export const listForReviewForMcpActor = internalQuery({
  args: { ...reviewActorAttestationArgs, ...reviewPageArgs, actorUserId: v.id("users") },
  returns: reviewPageValidator,
  handler: async (
    ctx,
    { actorUserId, emailVerified, emailVerificationAttestedAt, oauthTokenId, oauthClientId, oauthResource, ...args },
  ) =>
    authorizedReviewPage(
      ctx,
      args,
      await trustedReviewActor(ctx, actorUserId, {
        emailVerified,
        emailVerificationAttestedAt,
        oauthTokenId,
        oauthClientId,
        oauthResource,
      }),
    ),
});
