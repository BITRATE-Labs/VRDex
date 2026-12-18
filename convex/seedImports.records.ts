import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { seedImportAuthSubjectValidator } from "./_seedImportValidators";
import { hasLiveHandoffInvitation, reviewNoteValidator } from "./seedImports.policy";
import { v } from "convex/values";

export const reviewAttribution = {
  reviewer: v.optional(seedImportAuthSubjectValidator),
  reviewNote: reviewNoteValidator,
  now: v.optional(v.number()),
};

export async function requireSeedCandidate(ctx: MutationCtx, candidateId: Id<"seedImportCandidateProfiles">) {
  const candidate = await ctx.db.get(candidateId);

  if (candidate === null) {
    throw new Error("Seed import candidate not found.");
  }
  return candidate;
}

export async function requireSeedBatch(ctx: MutationCtx, batchId: Id<"seedImportBatches">) {
  const batch = await ctx.db.get(batchId);
  if (batch === null) {
    throw new Error("Seed import batch not found.");
  }
  return batch;
}

export async function candidateWithBatch(ctx: MutationCtx, candidateId: Id<"seedImportCandidateProfiles">) {
  const candidate = await requireSeedCandidate(ctx, candidateId);
  const batch = await requireSeedBatch(ctx, candidate.batchId);
  return { candidate, batch };
}

export async function publicationChecksForCandidate(
  ctx: MutationCtx,
  candidate: Doc<"seedImportCandidateProfiles">,
  proposedSlugValidation: { ok: boolean } | undefined,
  suppressed: boolean,
  now: number | undefined,
) {
  return {
    hasInvalidProposedSlug: proposedSlugValidation !== undefined && !proposedSlugValidation.ok,
    hasAcceptedSuppressionRequest: suppressed,
    // Rechecked here: an invitation can be created between queueing and publish.
    hasLiveHandoffInvitation: await hasLiveHandoffInvitation(
      ctx,
      candidate._id,
      candidate.matchedProfileId,
      now ?? Date.now(),
    ),
  };
}
