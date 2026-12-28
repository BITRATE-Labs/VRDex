import {
  candidateWithBatch,
  requireSeedBatch,
  reviewAttribution,
  publicationChecksForCandidate,
} from "./seedImports.records";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, type MutationCtx, type QueryCtx } from "./_generated/server";
import { findSlugOwner, isReservedSlug } from "./_globalSlugs";
import { createProfileSlugBase, getProfileBySlug, validateProfileSlug } from "./_profileSlugs";
import { getSeedImportPublicationBlockers } from "./_seedImports";
import { seedImportPublicationPolicyValidator } from "./_seedImportValidators";
import { hasAcceptedSuppression } from "./_suppressions";
import {
  actorFromArgs,
  appendBatchNote,
  effectiveSurfacedNames,
  getCandidateFields,
  optionalReviewNote,
  optionalValue,
  publicationAuthorizationPatch,
  requireOperatorIdentity,
} from "./seedImports.policy";
import type { QueueCandidateArgs } from "./seedImports.review";
import { v } from "convex/values";

export async function queueCandidate(ctx: MutationCtx, args: QueueCandidateArgs) {
  const { candidate, batch } = await candidateWithBatch(ctx, args.candidateId);

  const proposedSlugValidation =
    candidate.proposedSlug === undefined ? undefined : assignableProfileSlug(candidate.proposedSlug);
  const validProposedSlug =
    proposedSlugValidation !== undefined && proposedSlugValidation.ok ? proposedSlugValidation.slug : undefined;
  const [fields, matchedProfile] = await Promise.all([
    getCandidateFields(ctx, candidate._id),
    candidate.matchedProfileId === undefined ? Promise.resolve(null) : ctx.db.get(candidate.matchedProfileId),
  ]);
  // Same base builder the allocator uses, so reserved or too-short names that
  // findAvailableProfileSlug repairs are checked here too.
  const collisionSlug = validProposedSlug ?? createProfileSlugBase(candidate.proposedDisplayName);
  const slugCollisionProfile = await getProfileBySlug(ctx.db, collisionSlug);
  // Worlds share the root namespace with profiles. Reported separately from
  // `slugCollisionProfile` because that doubles as a merge target and worlds
  // are not mergeable profile records.
  const slugOwnedByOtherEntity = slugCollisionProfile === null && (await findSlugOwner(ctx.db, collisionSlug)) !== null;
  // The shared identity-aware check, not a slug-only lookup. A slug-only hit
  // would reject the legitimate current owner of a slug that some older
  // name-only request happened to record.
  const suppressed = await hasAcceptedSuppression(ctx.db, {
    ...optionalValue("profileId", matchedProfile?._id),
    // The effective post-publication identity, not the union of both. A merge
    // keeps the matched profile's slug and display name and writes neither of the
    // candidate's, so checking those would strand a valid merge against an
    // unrelated slug- or name-only request. Accepted aliases are checked either
    // way, since those genuinely are copied onto the profile.
    slugs: matchedProfile === null ? [collisionSlug] : [matchedProfile.slug],
    displayNames: effectiveSurfacedNames(fields, matchedProfile, candidate.proposedDisplayName),
    profileType: candidate.profileType,
    ...optionalValue("acceptedRequests", args.acceptedRequests),
  });
  const blockers = getSeedImportPublicationBlockers({
    batch,
    candidate,
    fields,
    matchedProfile,
    slugCollisionProfile,
    slugOwnedByOtherEntity,
    ...(await publicationChecksForCandidate(ctx, candidate, proposedSlugValidation, suppressed, args.now)),
  });

  if (blockers.length > 0) {
    return {
      queued: false as const,
      blockers,
    };
  }

  const now = args.now ?? Date.now();
  const reviewer = requireOperatorIdentity(
    await actorFromArgs(ctx, args.reviewer),
    "Queueing a seed import candidate for publication",
  );

  await ctx.db.patch(candidate._id, {
    publicationState: "published_unclaimed",
    ...optionalValue("publicationQueuedBy", reviewer),
    publicationQueuedAt: now,
    ...optionalValue("reviewNote", optionalReviewNote(args.reviewNote)),
    updatedAt: now,
  });

  return {
    queued: true as const,
    candidateId: candidate._id,
    publicationState: "published_unclaimed" as const,
    note: "Publication is queued only; this mutation does not create or update public profiles.",
  };
}

/**
 * A proposed slug, treated as unusable when it is reserved.
 *
 * `validateProfileSlug` is shape-only, because lookups run through it and a
 * reserved name an operator granted still has to resolve. Assignment is the other
 * half of that split: a candidate proposing `support` or `basic` must raise
 * `invalid_proposed_slug` rather than pass review and quietly publish under an
 * allocator-generated suffix the operator never saw.
 */
export function assignableProfileSlug(proposedSlug: string) {
  const validation = validateProfileSlug(proposedSlug);

  return validation.ok && isReservedSlug(validation.slug) ? ({ ok: false, reason: "reserved" } as const) : validation;
}

export const queueCandidatePublication = internalMutation({
  args: {
    candidateId: v.id("seedImportCandidateProfiles"),
    ...reviewAttribution,
  },
  handler: async (ctx, args) => await queueCandidate(ctx, args),
});

/**
 * Relax or restore a batch's publication policy.
 *
 * `private_only` batches are blocked from publication by
 * `getSeedImportPublicationBlockers`. Relaxing a batch to
 * `reviewed_publication_allowed` is an explicit operator decision that the
 * source permits public listing, so a reason note is required and recorded on
 * the batch. Restoring `private_only` re-blocks future publication but does not
 * retract profiles already published from the batch.
 */
export const setBatchPublicationPolicy = internalMutation({
  args: {
    batchId: v.id("seedImportBatches"),
    publicationPolicy: seedImportPublicationPolicyValidator,
    ...reviewAttribution,
  },
  handler: async (ctx, args) => {
    const batch = await requireSeedBatch(ctx, args.batchId);

    const reason = optionalReviewNote(args.reviewNote);

    // Required in both directions. A revocation without one changed the policy while
    // appending nothing, so a previously authorized batch's durable history ended on
    // an authorization despite having been revoked.
    if (reason === undefined) {
      throw new Error(
        args.publicationPolicy === "reviewed_publication_allowed"
          ? "Relaxing a seed import batch to reviewed_publication_allowed requires a reviewNote recording the source permission."
          : "Revoking a seed import batch to private_only requires a reviewNote recording why publication was withdrawn.",
      );
    }

    const now = args.now ?? Date.now();
    const reviewer = requireOperatorIdentity(
      await actorFromArgs(ctx, args.reviewer),
      "Changing a seed import batch publication policy",
    );
    const previousPolicy = batch.publicationPolicy ?? "private_only";

    const authorizationPatch =
      reason === undefined ? {} : publicationAuthorizationPatch(batch, args.publicationPolicy, reason, reviewer, now);
    // The note shares the authorization patch's idempotency signal, so a retry
    // after a lost response does not append a duplicate policy line and trim away
    // earlier source and review context.
    // Both directions share one idempotency signal now that revocations are also
    // recorded, so a repeated call of either kind appends nothing.
    const recordsNewAuthorization = Object.keys(authorizationPatch).length > 0;

    await ctx.db.patch(batch._id, {
      publicationPolicy: args.publicationPolicy,
      ...authorizationPatch,
      ...optionalValue(
        "notes",
        reason === undefined || !recordsNewAuthorization
          ? undefined
          : appendBatchNote(
              batch.notes,
              `Publication policy ${previousPolicy} -> ${args.publicationPolicy} by ${
                reviewer?.displayName ?? reviewer?.subject ?? "unknown operator"
              }: ${reason}`,
            ),
      ),
      updatedAt: now,
    });

    return {
      batchId: batch._id,
      previousPolicy,
      publicationPolicy: args.publicationPolicy,
    };
  },
});

/**
 * Publish a queued candidate as a public unclaimed profile.
 *
 * `queueCandidatePublication` only marks intent; this mutation is what actually
 * creates or promotes the profile, indexes it for search, and records the link
 * back on the candidate. It re-checks every gate at publish time because policy,
 * review state, and suppression requests can all change after queueing.
 *
 * Returns `published: false` with blockers instead of throwing so a bulk
 * publish run can skip ineligible candidates and continue.
 */
export type PublishCandidateArgs = {
  candidateId: Id<"seedImportCandidateProfiles">;
  reviewer?: { tokenIdentifier: string; issuer: string; subject: string; displayName?: string };
  now?: number;
  /** Pre-loaded accepted suppression requests, so a bulk page reads them once. */
  acceptedRequests?: Doc<"profileSuppressionRequests">[];
};

export async function resolveBatch(
  ctx: Pick<QueryCtx, "db">,
  args: { batchId?: Id<"seedImportBatches">; externalBatchId?: string },
) {
  if (args.batchId !== undefined) {
    return await ctx.db.get(args.batchId);
  }

  if (args.externalBatchId === undefined) {
    throw new Error("Provide either batchId or externalBatchId.");
  }

  return await ctx.db
    .query("seedImportBatches")
    .withIndex("by_externalBatchId", (query) => query.eq("externalBatchId", args.externalBatchId as string))
    .unique();
}
