import { requireSeedCandidate, requireSeedBatch, reviewAttribution } from "./seedImports.records";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery } from "./_generated/server";
import { candidatePublicationStateForReviewState } from "./_seedImports";
import {
  seedImportAuthSubjectValidator,
  seedImportBatchReviewStateValidator,
  seedImportCandidateReviewStateValidator,
  seedImportFieldReviewStateValidator,
} from "./_seedImportValidators";
import {
  actorFromArgs,
  hasLiveHandoffInvitation,
  optionalReviewNote,
  optionalValue,
  reviewNoteValidator,
} from "./seedImports.policy";
import { v } from "convex/values";

export const getBatchReviewSnapshot = internalQuery({
  args: {
    batchId: v.id("seedImportBatches"),
  },
  handler: async (ctx, args) => {
    const batch = await ctx.db.get(args.batchId);

    if (batch === null) {
      return null;
    }

    const candidates = await ctx.db
      .query("seedImportCandidateProfiles")
      .withIndex("by_batchId", (query) => query.eq("batchId", batch._id))
      .collect();
    const candidateFields = await Promise.all(
      candidates.map(async (candidate) => ({
        candidate,
        fields: await ctx.db
          .query("seedImportCandidateFields")
          .withIndex("by_candidateId", (query) => query.eq("candidateId", candidate._id))
          .collect(),
      })),
    );

    return {
      batch,
      candidates: candidateFields,
    };
  },
});

export const listBatchesForReview = internalQuery({
  args: {
    reviewState: v.optional(seedImportBatchReviewStateValidator),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const limit = Math.max(1, Math.min(args.limit ?? 25, 100));
    const reviewState = args.reviewState;

    if (reviewState !== undefined) {
      return await ctx.db
        .query("seedImportBatches")
        .withIndex("by_reviewState_receivedAt", (query) => query.eq("reviewState", reviewState))
        .order("desc")
        .take(limit);
    }

    return await ctx.db.query("seedImportBatches").order("desc").take(limit);
  },
});

export const listCandidateFields = internalQuery({
  args: {
    candidateId: v.id("seedImportCandidateProfiles"),
  },
  handler: async (ctx, args) => {
    return await ctx.db
      .query("seedImportCandidateFields")
      .withIndex("by_candidateId", (query) => query.eq("candidateId", args.candidateId))
      .collect();
  },
});

export const setBatchReviewState = internalMutation({
  args: {
    batchId: v.id("seedImportBatches"),
    reviewState: seedImportBatchReviewStateValidator,
    ...reviewAttribution,
  },
  handler: async (ctx, args) => {
    const batch = await requireSeedBatch(ctx, args.batchId);

    const now = args.now ?? Date.now();
    const reviewer = await actorFromArgs(ctx, args.reviewer);
    const reviewed =
      args.reviewState === "approved" || args.reviewState === "rejected" || args.reviewState === "superseded";

    await ctx.db.patch(batch._id, {
      reviewState: args.reviewState,
      reviewedBy: reviewed ? reviewer : undefined,
      reviewedAt: reviewed ? now : undefined,
      ...optionalValue("notes", optionalReviewNote(args.reviewNote)),
      updatedAt: now,
    });

    return { batchId: batch._id, reviewState: args.reviewState };
  },
});

export const setCandidateReviewState = internalMutation({
  args: {
    candidateId: v.id("seedImportCandidateProfiles"),
    reviewState: seedImportCandidateReviewStateValidator,
    ...reviewAttribution,
  },
  handler: async (ctx, args) => {
    const candidate = await requireSeedCandidate(ctx, args.candidateId);

    requireUnpublishedCandidate(candidate);

    const now = args.now ?? Date.now();
    const reviewer = await actorFromArgs(ctx, args.reviewer);
    const reviewed = args.reviewState !== "unreviewed";

    await ctx.db.patch(candidate._id, {
      reviewState: args.reviewState,
      publicationState: candidatePublicationStateForReviewState(args.reviewState),
      reviewer: reviewed ? reviewer : undefined,
      reviewedAt: reviewed ? now : undefined,
      reviewNote: reviewed ? optionalReviewNote(args.reviewNote) : undefined,
      updatedAt: now,
    });

    return {
      candidateId: candidate._id,
      reviewState: args.reviewState,
      publicationState: candidatePublicationStateForReviewState(args.reviewState),
    };
  },
});

/**
 * Review state is immutable once a candidate has published.
 *
 * Re-running publication cannot reconcile a review reversal: the copied data is
 * already on a public profile and the idempotent early return would report
 * success while leaving it there. Withdrawing published data goes through
 * `suppressions:resolveProfileSuppression`, which actually retracts it.
 */
function requireUnpublishedCandidate(candidate: Doc<"seedImportCandidateProfiles">): void {
  if (candidate.publishedProfileId !== undefined) {
    throw new Error(
      "This candidate has already published. Retract the profile with suppressions:resolveProfileSuppression instead of changing review state.",
    );
  }
}

export const setCandidateFieldReviewState = internalMutation({
  args: {
    fieldId: v.id("seedImportCandidateFields"),
    reviewState: seedImportFieldReviewStateValidator,
    reviewer: v.optional(seedImportAuthSubjectValidator),
    reviewNote: reviewNoteValidator,
    lastCheckedAt: v.optional(v.number()),
    now: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const field = await ctx.db.get(args.fieldId);

    if (field === null) {
      throw new Error("Seed import candidate field not found.");
    }

    const fieldCandidate = await ctx.db.get(field.candidateId);

    if (fieldCandidate !== null) {
      requireUnpublishedCandidate(fieldCandidate);
    }

    const now = args.now ?? Date.now();
    const reviewer = await actorFromArgs(ctx, args.reviewer);
    const reviewed = args.reviewState !== "unreviewed";

    if (args.lastCheckedAt !== undefined && args.lastCheckedAt > now) {
      throw new Error("Field lastCheckedAt cannot be in the future.");
    }

    await ctx.db.patch(field._id, {
      reviewState: args.reviewState,
      reviewedBy: reviewed ? reviewer : undefined,
      reviewedAt: reviewed ? now : undefined,
      ...optionalValue("lastCheckedAt", args.lastCheckedAt),
      reviewNote: reviewed ? optionalReviewNote(args.reviewNote) : undefined,
      updatedAt: now,
    });

    return { fieldId: field._id, reviewState: args.reviewState };
  },
});

export const matchCandidateToProfile = internalMutation({
  args: {
    candidateId: v.id("seedImportCandidateProfiles"),
    matchedProfileId: v.optional(v.id("profiles")),
    ...reviewAttribution,
  },
  handler: async (ctx, args) => {
    const candidate = await requireSeedCandidate(ctx, args.candidateId);

    requireUnpublishedCandidate(candidate);

    // Matching is frozen while an invitation is live. An invitation created before
    // the match carries no profileId, so repointing the candidate afterwards leaves
    // the by_profileId index unable to see it: publishing another candidate into the
    // same profile would expose this one's private destination, and acceptance would
    // then fail because the invitation's profile no longer matches its candidate.
    // Only this candidate's own invitations. Including the matched profile's would
    // stop candidate A unmatching from a profile whose invitation belongs to
    // candidate B, even though unmatching removes that conflict rather than
    // creating one. The profile-indexed check stays at the publication gates.
    if (await hasLiveHandoffInvitation(ctx, candidate._id, undefined, args.now ?? Date.now())) {
      throw new Error(
        "This candidate has a live handoff invitation. Revoke it with seedHandoffs:revokeInvitation before changing its match.",
      );
    }

    if (args.matchedProfileId !== undefined) {
      const profile = await ctx.db.get(args.matchedProfileId);

      if (profile === null) {
        throw new Error("Matched profile not found.");
      }
    }

    const now = args.now ?? Date.now();
    const reviewer = await actorFromArgs(ctx, args.reviewer);

    await ctx.db.patch(candidate._id, {
      matchedProfileId: args.matchedProfileId,
      ...optionalValue("reviewer", reviewer),
      reviewedAt: now,
      ...optionalValue("reviewNote", optionalReviewNote(args.reviewNote)),
      updatedAt: now,
    });

    return { candidateId: candidate._id, matchedProfileId: args.matchedProfileId };
  },
});

export type QueueCandidateArgs = {
  candidateId: Id<"seedImportCandidateProfiles">;
  reviewer?: { tokenIdentifier: string; issuer: string; subject: string; displayName?: string };
  reviewNote?: string;
  now?: number;
  /** Pre-loaded accepted suppression requests, so a bulk page reads them once. */
  acceptedRequests?: Doc<"profileSuppressionRequests">[];
};
