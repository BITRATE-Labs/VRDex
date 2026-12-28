import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx } from "./_generated/server";
import {
  canBulkAcceptSeedImportCandidate,
  canBulkAcceptSeedImportField,
  canBulkApproveSeedImportBatch,
  candidatePublicationStateForReviewState,
  hasSeedFieldContent,
  isPubliclyReadableProfile,
} from "./_seedImports";
import { seedImportAuthSubjectValidator } from "./_seedImportValidators";
import {
  BULK_PUBLISH_MAX_PAGE_SIZE,
  PREVIEW_CANDIDATE_READ_CAP,
  PREVIEW_FIELD_SAMPLE_CANDIDATES,
  actorFromArgs,
  appendBatchNote,
  getCandidateFields,
  optionalReviewNote,
  optionalValue,
  publicationAuthorizationPatch,
} from "./seedImports.policy";
import { publishCandidate } from "./seedImports.publication";
import { queueCandidate, resolveBatch } from "./seedImports.queue";
import { v, type ObjectType } from "convex/values";

/**
 * Read-only publication preview for a whole batch.
 *
 * Counts only. Never returns candidate names, field values, or source rows, so
 * it is safe to run against production from an operator terminal.
 */
export const previewBatchPublication = internalQuery({
  args: {
    batchId: v.optional(v.id("seedImportBatches")),
    externalBatchId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const batch = await resolveBatch(ctx, args);

    if (batch === null) {
      throw new Error("Seed import batch not found.");
    }

    // Both reads are capped. An import may carry thousands of candidates with tens
    // of fields each, and a preview that blows the query's read limit would block
    // publishing rather than inform it.
    const candidateRows = await ctx.db
      .query("seedImportCandidateProfiles")
      .withIndex("by_batchId", (query) => query.eq("batchId", batch._id))
      .take(PREVIEW_CANDIDATE_READ_CAP + 1);

    const truncated = candidateRows.length > PREVIEW_CANDIDATE_READ_CAP;
    const candidates = truncated ? candidateRows.slice(0, PREVIEW_CANDIDATE_READ_CAP) : candidateRows;

    const tally = (values: string[]) =>
      values.reduce<Record<string, number>>((counts, value) => {
        counts[value] = (counts[value] ?? 0) + 1;
        return counts;
      }, {});

    // Field stats need one query per candidate, so they are sampled.
    const fieldStatsSampleSize = Math.min(candidates.length, PREVIEW_FIELD_SAMPLE_CANDIDATES);
    const fieldReviewStates: string[] = [];

    const acceptedFieldVisibilities: string[] = [];
    let publiclyVisibleFieldCount = 0;
    // Candidates `no_publicly_visible_field` would actually refuse, as opposed to
    // fields that happen to be invisible. The gate exempts a merge into a profile
    // the public can already read, so a batch of those has no visible seed field
    // and publishes anyway -- while the driver, reading the field count alone,
    // told the operator publication was blocked and to run `--set-visibility`.
    // That is the worst shape of wrong answer: one recommending an irreversible
    // privacy change to fix a problem that is not there.
    let blockedOnNoVisibleFieldCount = 0;

    for (const candidate of candidates.slice(0, fieldStatsSampleSize)) {
      const fields = await getCandidateFields(ctx, candidate._id);
      const accepted = fields.filter((field) => field.reviewState === "accepted");
      const matchedProfile =
        candidate.matchedProfileId === undefined ? null : await ctx.db.get(candidate.matchedProfileId);

      // Only candidates a publication run would actually process.
      // `bulkPublishBatch` filters out rows that already published, so counting
      // them here reported a blocker for work that is finished -- and the driver
      // then recommended `--set-visibility` to unblock a publication that is not
      // pending, which would have made those profiles' private fields public for
      // nothing.
      //
      // The same argument reaches further than that filter did. A candidate the
      // publish gate refuses on its own facts never gets as far as asking whether
      // a field is visible, and no visibility change makes it: rejected review,
      // a rejected or suppressed publication state, a claim, or a community
      // candidate this slice cannot publish at all. Counting those recommended
      // an irreversible privacy reclassification that unblocks nothing.
      const canReachVisibleFieldGate =
        candidate.reviewState === "accepted" &&
        candidate.claimState === "unclaimed" &&
        candidate.profileType === "person" &&
        candidate.publicationState !== "rejected" &&
        candidate.publicationState !== "suppressed";

      if (
        canReachVisibleFieldGate &&
        candidate.publishedProfileId === undefined &&
        !isPubliclyReadableProfile(matchedProfile) &&
        !accepted.some((field) => field.visibility !== "private" && hasSeedFieldContent(field))
      ) {
        blockedOnNoVisibleFieldCount += 1;
      }

      fieldReviewStates.push(...fields.map((field) => field.reviewState));
      acceptedFieldVisibilities.push(...accepted.map((field) => field.visibility));
      // The same predicate `no_publicly_visible_field` uses, so the preview and
      // the gate cannot disagree. Counting by visibility alone reported content
      // for a public `tags: []` and then refused the batch anyway, which is a
      // dry run that says the opposite of what happens.
      publiclyVisibleFieldCount += accepted.filter(
        (field) => field.visibility !== "private" && hasSeedFieldContent(field),
      ).length;
    }

    return {
      externalBatchId: batch.externalBatchId,
      sourceName: batch.sourceName,
      batchReviewState: batch.reviewState,
      publicationPolicy: batch.publicationPolicy ?? "private_only",
      candidateCount: candidates.length,
      candidateCountComplete: !truncated,
      candidateReviewStates: tally(candidates.map((candidate) => candidate.reviewState)),
      candidatePublicationStates: tally(candidates.map((candidate) => candidate.publicationState)),
      candidateProfileTypes: tally(candidates.map((candidate) => candidate.profileType)),
      alreadyPublishedCount: candidates.filter((candidate) => candidate.publishedProfileId !== undefined).length,
      fieldStatsSampledCandidates: fieldStatsSampleSize,
      // Whether the field counters saw the whole batch. Both the candidate list
      // and the per-candidate field sample can stop short, and a reader cannot
      // tell "no candidate is blocked" from "none of the first fifty was" without
      // this -- which is the difference between a reassurance and a guess.
      // `!truncated` as well as the sample size. The candidate list itself stops
      // short on a large batch, so a sample that covered every candidate it was
      // handed still has not seen the batch -- and a reader cannot tell "no
      // candidate is blocked" from "none of the ones we looked at was" without
      // this. That is the difference between a reassurance and a guess.
      fieldStatsComplete: !truncated && fieldStatsSampleSize === candidates.length,
      fieldCount: fieldReviewStates.length,
      fieldReviewStates: tally(fieldReviewStates),
      // What the preview could not say before: "100 fields accepted" reads as
      // content going live, and every one of those fields can still be private.
      // Publication carries the reviewed visibility through, so this is the
      // number that predicts whether anyone will see anything.
      acceptedFieldVisibilities: tally(acceptedFieldVisibilities),
      publiclyVisibleFieldCount,
      blockedOnNoVisibleFieldCount,
    };
  },
});

const bulkPublishArgs = {
  batchId: v.optional(v.id("seedImportBatches")),
  externalBatchId: v.optional(v.string()),
  reason: v.string(),
  acceptFields: v.optional(v.boolean()),
  limit: v.optional(v.number()),
  cursor: v.optional(v.string()),
  reviewer: v.optional(seedImportAuthSubjectValidator),
  now: v.optional(v.number()),
};
type BulkRequest = ObjectType<typeof bulkPublishArgs>;
type Reviewer = NonNullable<Awaited<ReturnType<typeof actorFromArgs>>>;
type Batch = Doc<"seedImportBatches">;
type Candidate = Doc<"seedImportCandidateProfiles">;

/**
 * Publish a whole batch in pages.
 *
 * Runs the same per-candidate path as the single-candidate mutations, including
 * the queue-time gate, so bulk publishing cannot skip the field-safety checks
 * (`unsafe_public_field`, `owner_confirmed_field_without_claim`,
 * `field_needs_correction`) that gate a one-off publish.
 *
 * `acceptFields` is the trusted-source shortcut: it accepts candidates and
 * fields that are still `unreviewed`, and deliberately leaves `rejected` and
 * `needs_correction` alone because those record a real review decision.
 *
 * Call repeatedly, passing back `nextCursor`, until `remaining` reaches zero.
 * Paging is cursor-based rather than "first unpublished": a permanently blocked
 * candidate never gets a `publishedProfileId`, so offset paging would re-select
 * the same page forever and never reach the rest of the batch.
 */
export const bulkPublishBatch = internalMutation({
  args: bulkPublishArgs,
  handler: async (ctx, args) => {
    const batch = await resolveBatch(ctx, args);

    if (batch === null) {
      throw new Error("Seed import batch not found.");
    }

    const reason = optionalReviewNote(args.reason);

    if (reason === undefined) {
      throw new Error("Bulk publishing requires a reason recording the source permission.");
    }

    const now = args.now ?? Date.now();
    const reviewer = await actorFromArgs(ctx, args.reviewer);

    // Enforced in the backend, not just the CLI wrapper: this mutation approves a
    // batch and publishes public profiles, so it must never record its actions as
    // an unknown operator.
    if (reviewer === undefined) {
      throw new Error(
        "Bulk publishing requires an operator identity. Pass reviewer when calling outside a browser session.",
      );
    }

    // ponytail: capped at 50 because --accept-fields patches every field of every
    // candidate in this page and then rescans them in the queue and publish gates,
    // all in one Convex transaction. Split field acceptance into its own paged
    // mutation if batches ever need larger pages.
    const limit = Math.max(1, Math.min(args.limit ?? 10, BULK_PUBLISH_MAX_PAGE_SIZE));

    // Batch-level prerequisites and the run's audit note. The note is written on
    // the first page of a run (no cursor yet) regardless of whether the
    // prerequisites needed changing, so the required reason is always recorded
    // even when the batch was already approved and relaxed.
    const isFirstPage = args.cursor === undefined;
    const needsPrerequisites =
      batch.reviewState !== "approved" ||
      (batch.publicationPolicy ?? "private_only") !== "reviewed_publication_allowed";

    // Prerequisites are only relaxed on the first page. Restoring private_only or
    // changing the review state mid-run is the kill switch, so a later page stops
    // rather than quietly re-enabling publication. Checked before the explicit-state
    // validation below so a mid-run rejection reports a halt instead of throwing.
    if (!isFirstPage && needsPrerequisites) {
      return {
        externalBatchId: batch.externalBatchId,
        processed: 0,
        published: 0,
        skipped: [] as Array<{ externalCandidateId: string; blockers: string[] }>,
        nextCursor: null,
        isDone: true as const,
        haltedByPolicyChange: true as const,
      };
    }

    assertBulkApprovalAllowed(batch);
    if (isFirstPage) await recordBulkApproval(ctx, batch, reason, reviewer, needsPrerequisites, now);
    return publishBulkPage(ctx, batch, args, reviewer, limit, now);
  },
});

function assertBulkApprovalAllowed(batch: Batch) {
  // A batch that was authorized and then rolled back -- to private_only, or out
  // of approved -- was stopped deliberately. Auto-restoring either would let a
  // timed-out first-page retry undo the kill switch, so resuming must be an
  // explicit operator action.
  const previouslyAuthorized = (batch.publicationAuthorizations ?? []).length > 0;

  if (previouslyAuthorized && (batch.publicationPolicy ?? "private_only") !== "reviewed_publication_allowed") {
    throw new Error(
      "This batch was revoked to private_only after being authorized. Relax it explicitly with seedImports:setBatchPublicationPolicy before bulk publishing again.",
    );
  }

  if (previouslyAuthorized && batch.reviewState !== "approved") {
    throw new Error(
      `This batch was moved to "${batch.reviewState}" after being authorized. Re-approve it explicitly with seedImports:setBatchReviewState before bulk publishing again.`,
    );
  }

  if (!canBulkApproveSeedImportBatch(batch.reviewState)) {
    throw new Error(
      `Batch review state "${batch.reviewState}" is an explicit review decision. Move it with seedImports:setBatchReviewState before bulk publishing.`,
    );
  }
}
async function recordBulkApproval(
  ctx: MutationCtx,
  batch: Batch,
  reason: string,
  reviewer: Reviewer,
  needsPrerequisites: boolean,
  now: number,
) {
  const authorizationPatch = publicationAuthorizationPatch(
    batch,
    "reviewed_publication_allowed",
    reason,
    reviewer,
    now,
  );

  await ctx.db.patch(batch._id, {
    ...authorizationPatch,
    ...(needsPrerequisites
      ? {
          reviewState: "approved" as const,
          publicationPolicy: "reviewed_publication_allowed" as const,
          reviewedBy: reviewer,
          reviewedAt: now,
        }
      : {}),
    // Skipped when the authorization patch is a no-op, i.e. the batch already
    // carries this policy and reason. A cursor-less retry after a lost response
    // would otherwise append the note again, and a long reason repeated a few
    // times trims away the source and review context appendBatchNote exists to
    // preserve.
    ...(Object.keys(authorizationPatch).length === 0
      ? {}
      : optionalValue(
          "notes",
          appendBatchNote(
            batch.notes,
            `Bulk publish by ${reviewer?.displayName ?? reviewer?.subject ?? "unknown operator"}: ${reason}`,
          ),
        )),
    updatedAt: now,
  });
}

async function acceptCandidateFields(ctx: MutationCtx, candidate: Candidate, reviewer: Reviewer, now: number) {
  const fields = await getCandidateFields(ctx, candidate._id);

  for (const field of fields) {
    if (canBulkAcceptSeedImportField(field.reviewState)) {
      await ctx.db.patch(field._id, {
        reviewState: "accepted",
        reviewedAt: now,
        ...optionalValue("reviewedBy", reviewer),
        updatedAt: now,
      });
    }
  }
  if (canBulkAcceptSeedImportCandidate(candidate.reviewState)) {
    await ctx.db.patch(candidate._id, {
      reviewState: "accepted",
      publicationState: candidatePublicationStateForReviewState("accepted"),
      ...optionalValue("reviewer", reviewer),
      reviewedAt: now,
      updatedAt: now,
    });
  }
}

async function publishBulkPage(
  ctx: MutationCtx,
  batch: Batch,
  args: BulkRequest,
  reviewer: Reviewer,
  limit: number,
  now: number,
) {
  const pageResult = await ctx.db
    .query("seedImportCandidateProfiles")
    .withIndex("by_batchId", (query) => query.eq("batchId", batch._id))
    .paginate({ numItems: limit, cursor: args.cursor ?? null });
  const page = pageResult.page.filter((candidate) => candidate.publishedProfileId === undefined);

  // Read once per page rather than once per candidate: the name-based suppression
  // check has no index to use, and this page may hold 50 candidates.
  const acceptedRequests = await ctx.db
    .query("profileSuppressionRequests")
    .withIndex("by_state_createdAt", (query) => query.eq("state", "accepted"))
    .collect();

  let published = 0;
  // Accumulated across the page for the same reason the migration reports them:
  // a link dropped by normalization does not block publication when the
  // candidate has other visible content, so without a count the run says
  // "published 50" and nothing says a reviewed link was discarded on the way.
  let linksDropped = 0;
  let linksDeduplicated = 0;
  const skipped: Array<{ externalCandidateId: string; blockers: string[] }> = [];
  const reindexKeys: Array<{
    profileType: Doc<"profiles">["profileType"];
    profileSlug: string;
  }> = [];

  for (const candidate of page) {
    if (args.acceptFields === true) await acceptCandidateFields(ctx, candidate, reviewer, now);
    const publishResult = await publishBatchCandidate(ctx, candidate, reviewer, acceptedRequests, now);
    if (publishResult.published) {
      published += 1;
      linksDropped += publishResult.linksDropped ?? 0;
      linksDeduplicated += publishResult.linksDeduplicated ?? 0;

      if (publishResult.reindexKey !== undefined) {
        reindexKeys.push(publishResult.reindexKey);
      }
    } else {
      skipped.push({
        externalCandidateId: candidate.externalCandidateId,
        blockers: publishResult.blockers,
      });
    }
  }

  // One scan for the whole page rather than one per published profile.
  if (reindexKeys.length > 0) {
    await ctx.scheduler.runAfter(0, internal.suppressions.reindexWorldsCreditingProfile, {
      profiles: reindexKeys,
    });
  }

  return {
    externalBatchId: batch.externalBatchId,
    processed: page.length,
    published,
    linksDropped,
    linksDeduplicated,
    skipped,
    nextCursor: pageResult.isDone ? null : pageResult.continueCursor,
    isDone: pageResult.isDone,
  };
}

async function publishBatchCandidate(
  ctx: MutationCtx,
  candidate: Candidate,
  reviewer: Reviewer,
  acceptedRequests: Doc<"profileSuppressionRequests">[],
  now: number,
) {
  const input = { candidateId: candidate._id, ...optionalValue("reviewer", reviewer), acceptedRequests, now };
  // Manual review can already have queued this candidate. Preserve its review note.
  if (candidate.publicationState !== "published_unclaimed") {
    const result = await queueCandidate(ctx, input);
    if (!result.queued) return { published: false as const, blockers: result.blockers };
  }
  return await publishCandidate(ctx, input);
}
