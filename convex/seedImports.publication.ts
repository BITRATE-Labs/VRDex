import { candidateWithBatch, publicationChecksForCandidate } from "./seedImports.records";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, type MutationCtx } from "./_generated/server";
import { findSlugOwner } from "./_globalSlugs";
import { queueProfileLinkDestinations } from "./_profileLinkDestinationCache";
import { createProfileSlugBase, findAvailableProfileSlug, getProfileBySlug } from "./_profileSlugs";
import { createProfileSortName } from "./_profileSubmissions";
import { vocabularyForProfile } from "./_searchDocuments";
import { buildConciergeProfileFieldPatch } from "./_seedHandoffs";
import { getSeedImportPublishBlockers } from "./_seedImports";
import { seedImportAuthSubjectValidator } from "./_seedImportValidators";
import { hasAcceptedSuppression } from "./_suppressions";
import {
  actorFromArgs,
  effectiveSurfacedNames,
  getCandidateFields,
  optionalValue,
  reindexProfileVocabularyDelta,
  requireOperatorIdentity,
} from "./seedImports.policy";
import { assignableProfileSlug, type PublishCandidateArgs } from "./seedImports.queue";
import { v } from "convex/values";

export async function publishCandidate(ctx: MutationCtx, args: PublishCandidateArgs) {
  const { candidate, batch } = await candidateWithBatch(ctx, args.candidateId);

  // Already published: return the existing profile rather than creating a duplicate.
  if (candidate.publishedProfileId !== undefined) {
    const published = await ctx.db.get(candidate.publishedProfileId);

    if (published !== null) {
      return {
        published: true as const,
        alreadyPublished: true as const,
        candidateId: candidate._id,
        profileId: published._id,
        slug: published.slug,
      };
    }
  }
  const target = await resolvePublicationTarget(ctx, candidate);
  const { publisher, blockers } = await publicationChecks(ctx, args, batch, candidate, target);
  if (blockers.length > 0) {
    return { published: false as const, blockers };
  }

  const now = args.now ?? Date.now();
  const { profileId, profile, linkStats } = await publishProfile(ctx, batch, candidate, target, now);
  await ctx.db.patch(candidate._id, {
    publishedProfileId: profileId,
    publishedAt: now,
    publishedBy: publisher,
    matchedProfileId: profileId,
    updatedAt: now,
  });

  return {
    published: true as const,
    alreadyPublished: false as const,
    candidateId: candidate._id,
    profileId,
    slug: profile.slug,
    // Returned rather than scheduled here so a bulk page can coalesce every
    // published profile into a single worlds scan. A world crediting this slug
    // hid the attribution while the profile was not publicly readable.
    reindexKey: { profileType: profile.profileType, profileSlug: profile.slug },
    linksDropped: linkStats.droppedCount,
    linksDeduplicated: linkStats.deduplicatedCount,
  };
}

export const publishQueuedCandidate = internalMutation({
  args: {
    candidateId: v.id("seedImportCandidateProfiles"),
    reviewer: v.optional(seedImportAuthSubjectValidator),
    now: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const result = await publishCandidate(ctx, args);

    if (result.published && result.alreadyPublished === false && result.reindexKey !== undefined) {
      await ctx.scheduler.runAfter(0, internal.suppressions.reindexWorldsCreditingProfile, {
        profiles: [result.reindexKey],
      });
    }

    return result;
  },
});

type Candidate = Doc<"seedImportCandidateProfiles">;
type Batch = Doc<"seedImportBatches">;
type PublicationTarget = Awaited<ReturnType<typeof resolvePublicationTarget>>;

async function resolvePublicationTarget(ctx: MutationCtx, candidate: Candidate) {
  const proposedSlugValidation =
    candidate.proposedSlug === undefined ? undefined : assignableProfileSlug(candidate.proposedSlug);
  const validProposedSlug =
    proposedSlugValidation !== undefined && proposedSlugValidation.ok ? proposedSlugValidation.slug : undefined;
  const matchedProfile = candidate.matchedProfileId === undefined ? null : await ctx.db.get(candidate.matchedProfileId);
  // Collision is checked on the derived base slug too, not just an explicit
  // proposedSlug. Otherwise a candidate with no slug whose name normalizes onto
  // an existing profile silently allocates a suffixed slug and creates a second
  // public profile for the same person instead of asking the operator to match.
  // Built with createProfileSlugBase, the same function findAvailableProfileSlug
  // allocates from. toProfileSlug errors on reserved, too-short, or empty names
  // that the allocator repairs, so using it here would skip the collision check
  // for exactly those repaired names.
  const collisionSlug = validProposedSlug ?? createProfileSlugBase(candidate.proposedDisplayName);
  const slugCollisionProfile = collisionSlug === undefined ? null : await getProfileBySlug(ctx.db, collisionSlug);
  const slugOwnedByOtherEntity =
    collisionSlug !== undefined &&
    slugCollisionProfile === null &&
    (await findSlugOwner(ctx.db, collisionSlug)) !== null;
  const targetSlug =
    matchedProfile?.slug ??
    (await findAvailableProfileSlug(ctx.db, validProposedSlug ?? candidate.proposedDisplayName));
  // Fields are loaded before both the suppression check and the gate: their
  // accepted aliases are part of the identity, and publish-time review states
  // must be re-checked rather than merely filtered.
  const fields = await getCandidateFields(ctx, candidate._id);
  return {
    proposedSlugValidation,
    matchedProfile,
    collisionSlug,
    slugCollisionProfile,
    slugOwnedByOtherEntity,
    targetSlug,
    fields,
  };
}
async function publicationChecks(
  ctx: MutationCtx,
  args: PublishCandidateArgs,
  batch: Batch,
  candidate: Candidate,
  target: PublicationTarget,
) {
  const {
    proposedSlugValidation,
    matchedProfile,
    collisionSlug,
    slugCollisionProfile,
    slugOwnedByOtherEntity,
    targetSlug,
    fields,
  } = target;
  const suppressed = await hasAcceptedSuppression(ctx.db, {
    ...optionalValue("profileId", matchedProfile?._id),
    // Same effective identity as the queue gate: a merge keeps the matched
    // profile's slug and display name, so only a create checks the candidate's.
    slugs:
      matchedProfile === null
        ? [targetSlug, collisionSlug].filter((value): value is string => value !== undefined)
        : [matchedProfile.slug],
    displayNames: effectiveSurfacedNames(fields, matchedProfile, candidate.proposedDisplayName),
    profileType: candidate.profileType,
    ...optionalValue("acceptedRequests", args.acceptedRequests),
  });

  const publisher = requireOperatorIdentity(
    await actorFromArgs(ctx, args.reviewer),
    "Publishing a seed import candidate",
  );

  const blockers = getSeedImportPublishBlockers({
    batch,
    candidate,
    fields,
    matchedProfile,
    slugCollisionProfile,
    slugOwnedByOtherEntity,
    ...(await publicationChecksForCandidate(ctx, candidate, proposedSlugValidation, suppressed, args.now)),
  });
  return { publisher, blockers };
}
async function publishProfile(
  ctx: MutationCtx,
  batch: Batch,
  candidate: Candidate,
  { matchedProfile, targetSlug, fields }: PublicationTarget,
  now: number,
) {
  const acceptedFields = fields.filter((field) => field.reviewState === "accepted");

  // Publication keeps each field's reviewed visibility and never clears fields
  // the candidate did not propose. The concierge defaults do the opposite:
  // everything private, and the accepted selection replaces the whole profile.
  //
  // `linkStats` is threaded here for the same reason the migration threads it:
  // an accepted link whose host no longer matches its provider is dropped by
  // normalization, and a candidate with another visible field publishes anyway.
  // Without this the result said "published" and nothing said a reviewed link
  // had not made it -- a publication path that silently discards data, which is
  // the thing this whole slice exists to stop doing.
  const linkStats = { droppedCount: 0, deduplicatedCount: 0 };
  const publishFieldPatchOptions = {
    fieldVisibilitySource: "reviewed" as const,
    clearUnselectedFields: false,
    sourceType: batch.sourceType,
    linkStats,
  };

  const publicSurfacing = {
    publicationState: "published" as const,
    publicSurfacingState: "public" as const,
    publicSurfacingUpdatedAt: now,
  };

  let profileId: Id<"profiles">;
  // Only a profile that was already publicly readable has contributed vocabulary.
  // Snapshotting a draft_private match's terms as "before" would filter them out
  // of the introduced set, leaving the now-public profile searchable while its
  // facets never reach vocabularyTerms.
  const matchedProfileWasPublic =
    matchedProfile !== null &&
    matchedProfile.publicationState === "published" &&
    matchedProfile.publicSurfacingState === "public";
  const vocabularyBeforeCandidates =
    matchedProfileWasPublic && matchedProfile !== null ? vocabularyForProfile(matchedProfile) : [];

  if (matchedProfile !== null) {
    const existingPerson = matchedProfile as Extract<Doc<"profiles">, { profileType: "person" }>;

    await ctx.db.patch(matchedProfile._id, {
      ...buildConciergeProfileFieldPatch(acceptedFields, existingPerson, publishFieldPatchOptions),
      ...publicSurfacing,
      // Preserve the original first-publication timestamp on a merge.
      publishedAt: matchedProfile.publishedAt ?? now,
      publicSurfacingReason: undefined,
      updatedAt: now,
    });
    profileId = matchedProfile._id;
  } else {
    const fieldPatch = buildConciergeProfileFieldPatch(acceptedFields, undefined, publishFieldPatchOptions);

    profileId = await ctx.db.insert("profiles", {
      ...fieldPatch,
      slug: targetSlug,
      displayName: candidate.proposedDisplayName,
      sortName: createProfileSortName(candidate.proposedDisplayName),
      aliases: fieldPatch.aliases ?? [],
      tags: fieldPatch.tags ?? [],
      outboundLinks: fieldPatch.outboundLinks ?? [],
      claimState: "unclaimed",
      ...publicSurfacing,
      publishedAt: now,
      creationSource: "import",
      profileType: "person",
      person: fieldPatch.person ?? { roleTags: [] },
      // No sourceAttribution: toPublicProfile renders any profile carrying it
      // as "Community submitted", which would be false provenance for an
      // operator import. creationSource already records that it came from one.
      updatedAt: now,
    });
  }

  const profile = await ctx.db.get(profileId);

  if (profile === null) {
    throw new Error("Unable to load published profile.");
  }

  await queueProfileLinkDestinations(ctx, profile, now, { previousProfile: matchedProfile ?? undefined });
  await reindexProfileVocabularyDelta(ctx, vocabularyBeforeCandidates, profile, now);
  return { profileId, profile, linkStats };
}
