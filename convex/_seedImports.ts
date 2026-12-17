import type { Doc } from "./_generated/dataModel";
import {
  isPubliclyReadableProfile,
  type SeedImportCandidatePublicationState,
  type SeedImportCandidateReviewState,
  type SeedImportPublicationBlocker,
  type SeedImportPublicationCandidate,
  type SeedImportPublicationField,
  type SeedImportPublicationProfile,
} from "./_seedImports.model";
import {
  displayNameOutsidePublicLimits,
  exceedsPublicProfileLimits,
  hasSeedFieldContent,
  isMappableSeedImportField,
  isSafePublicSeedImportField,
} from "./_seedImports.publication";

export {
  type SeedImportFixture,
  type SeedImportFixtureCandidate,
  type SeedImportFixtureField,
  type PermissionedSeedImport,
  type NormalizedSeedImport,
  type NormalizedSeedImportCandidate,
  type SeedImportPublicationBlocker,
  isPubliclyReadableProfile,
} from "./_seedImports.model";
export { normalizeSafePrivateSeedFieldValue, normalizePermissionedSeedImport } from "./_seedImports.normalization";
export {
  FAKE_SEED_IMPORT_FIXTURE_KEY,
  FAKE_SEED_IMPORT_FIXTURES,
  assertFakeSeedImportFixture,
  normalizeSeedImportFixture,
  createSeedImportDocumentsFromFixture,
} from "./_seedImports.fixtures";
export {
  createSeedImportDocuments,
  seedImportCandidateFingerprint,
  createSeedImportCandidateDocuments,
} from "./_seedImports.documents";
export {
  isSafePublicSeedImportField,
  canBulkAcceptSeedImportField,
  canBulkAcceptSeedImportCandidate,
  canBulkApproveSeedImportBatch,
  exceedsPublicProfileLimits,
  isMappableSeedImportField,
  displayNameOutsidePublicLimits,
  hasSeedFieldContent,
} from "./_seedImports.publication";

export function getSeedImportFieldBlockers(
  fields: SeedImportPublicationField[],
  options?: {
    /**
     * True when publication merges into an existing profile instead of creating
     * one, which exempts the display-name-only gate below.
     */
    mergesIntoExistingProfile?: boolean;
  },
): SeedImportPublicationBlocker[] {
  const blockers = new Set<SeedImportPublicationBlocker>();

  for (const field of fields) checkPublicationField(field, blockers);

  // Publication carries each field's reviewed visibility, and `toPublicProfile`
  // omits private ones. A candidate whose accepted fields are all private
  // publishes a profile holding a display name and a slug, which is what batch
  // nwinn_2026_07_16_ad79dca17a did to 405 people: every gate passed, the
  // preview reported a hundred accepted fields, and none of them could be seen.
  //
  // `unlisted` counts as visible -- it renders on the profile page and is only
  // held back from discovery, which is a deliberate choice rather than an
  // accident.
  //
  // Emptiness is checked, not just visibility: a public `tags: []` beside a
  // private set of links satisfies "has a non-private field" while publishing
  // exactly the display-name-only profile this gate exists to stop.
  //
  // Zero accepted fields fails too. An accepted candidate whose every field was
  // rejected reaches no other gate -- `field_unreviewed` and the rest only fire
  // on fields that exist -- and publishes a name and a slug, which is the
  // outcome this refuses by definition rather than a case to exempt.
  //
  // Create-only, like `invalid_proposed_slug`, `slug_collision_blocks_publication`
  // and `display_name_outside_public_limits` above it. A merge writes into a
  // profile that already exists and, because both gates refuse a match that is
  // not publicly surfaced, one that is already public with its own content --
  // so it cannot produce the display-name-only page this refuses. Private-only
  // seed data merging into a live profile is an ordinary thing to want, and
  // blocking it stranded exactly the operator decision `matchCandidateToProfile`
  // exists to record.
  const acceptedFields = fields.filter((field) => field.reviewState === "accepted");

  if (
    options?.mergesIntoExistingProfile !== true &&
    !acceptedFields.some((field) => field.visibility !== "private" && hasSeedFieldContent(field))
  ) {
    blockers.add("no_publicly_visible_field");
  }

  return [...blockers];
}

/**
 * Whether somebody recorded permission to publish this batch.
 *
 * A relaxed policy alone is not authorization. Legacy and fixture batches can
 * carry `reviewed_publication_allowed` with no recorded reason, and acting on
 * one would put seed values on public profiles with nothing establishing that
 * the source permitted it. `setBatchPublicationPolicy` is what records that.
 *
 * An authorization entry specifically, not a non-empty list: the list also
 * records revocations, so a batch authorized and later revoked must not read as
 * authorized here.
 *
 * One function rather than the same predicate written at each gate, because
 * three gates decide this -- queue, publish, and re-derive -- and the third was
 * written without it.
 */
export function hasPublicationAuthorization(
  batch: Pick<Doc<"seedImportBatches">, "publicationAuthorizations">,
): boolean {
  return (batch.publicationAuthorizations ?? []).some(
    (record) => (record.policy ?? "reviewed_publication_allowed") === "reviewed_publication_allowed",
  );
}

type CommonPublicationCheck = {
  batch: Pick<Doc<"seedImportBatches">, "publicationPolicy" | "reviewState" | "publicationAuthorizations">;
  matchedProfile?: (SeedImportPublicationProfile & { profileType?: Doc<"profiles">["profileType"] }) | null;
  hasInvalidProposedSlug?: boolean;
  hasAcceptedSuppressionRequest?: boolean;
  hasLiveHandoffInvitation?: boolean;
  slugCollisionProfile?: SeedImportPublicationProfile | null;
  /** A world or event holds the slug. Collides, but is not a merge target. */
  slugOwnedByOtherEntity?: boolean;
};
type PublishCheck = Parameters<typeof getSeedImportPublishBlockers>[0];
type QueueCheck = Parameters<typeof getSeedImportPublicationBlockers>[0];
type PublicationCheck = PublishCheck | QueueCheck;
type Blockers = Set<SeedImportPublicationBlocker>;
function publicationPrerequisites(args: PublicationCheck) {
  const blockers: Blockers = new Set();
  // Missing policy fails closed at both queue and publish time.
  if ((args.batch.publicationPolicy ?? "private_only") !== "reviewed_publication_allowed") {
    blockers.add("source_private_only");
  }

  if (!hasPublicationAuthorization(args.batch)) {
    blockers.add("publication_not_authorized");
  }

  if (args.batch.reviewState !== "approved") {
    blockers.add("batch_not_approved");
  }

  if (args.candidate.reviewState !== "accepted") {
    blockers.add("candidate_not_accepted");
  }
  return blockers;
}
function checkPublicationField(field: SeedImportPublicationField, blockers: Blockers) {
  if (field.reviewState === "unreviewed") {
    blockers.add("field_unreviewed");
  }

  if (field.reviewState === "needs_correction") {
    blockers.add("field_needs_correction");
  }

  if (field.reviewState === "accepted" && field.confidence === "owner_confirmed") {
    blockers.add("owner_confirmed_field_without_claim");
  }

  // Visibility is deliberately not part of this condition, and the mapper's own
  // normalization is run here rather than only checking key/URL shape. The mapper
  // throws for unsupported keys *and* malformed values at any visibility, and a
  // throw inside a bulk page rolls back every candidate in it instead of
  // reporting one blocker and continuing.
  if (field.reviewState === "accepted" && (!isSafePublicSeedImportField(field) || !isMappableSeedImportField(field))) {
    blockers.add("unsafe_public_field");
  }

  if (field.reviewState === "accepted" && exceedsPublicProfileLimits(field)) {
    blockers.add("field_exceeds_public_profile_limits");
  }
}
function checkProposedSlug(args: PublicationCheck, blockers: Blockers) {
  // Create-only, like the slug-collision and display-name checks: a merge keeps the
  // matched profile's slug and never allocates from the proposal, and there is no
  // mutation for correcting a proposed slug, so blocking would strand the match.
  if (args.hasInvalidProposedSlug === true && (args.matchedProfile === null || args.matchedProfile === undefined)) {
    blockers.add("invalid_proposed_slug");
  }
}
function checkPublishMatch(args: PublishCheck, blockers: Blockers) {
  if (args.matchedProfile !== null && args.matchedProfile !== undefined) {
    if (args.matchedProfile.claimState !== "unclaimed") {
      blockers.add("matched_profile_claimed");
    }

    // A person candidate matched to a community profile would feed a community
    // document to the person-only mapper and fail schema validation on write.
    if (
      args.matchedProfile.profileType !== undefined &&
      args.matchedProfile.profileType !== args.candidate.profileType
    ) {
      blockers.add("matched_profile_type_mismatch");
    }

    // Re-checked at publish time, not just at queue time: a merge resets
    // publicSurfacingState to public, so a profile opted out or suppressed after
    // queueing would have its explicit surfacing decision erased.
    if (args.matchedProfile.publicSurfacingState !== "public") {
      blockers.add("matched_profile_not_publicly_surfaceable");
    }
  }
}
function checkQueueMatch(args: QueueCheck, blockers: Blockers) {
  const matchedProfile = args.matchedProfile ?? args.slugCollisionProfile;
  if (matchedProfile !== null && matchedProfile !== undefined) {
    if (matchedProfile.claimState !== "unclaimed") {
      blockers.add("matched_profile_claimed");
    }

    if (matchedProfile.publicSurfacingState !== "public") {
      blockers.add("matched_profile_not_publicly_surfaceable");
    }
  }

  // Rejected before queueing, not only at publish: queueing mutates the candidate
  // out of the private review lookup, so a cross-type match would strand it there.
  if (
    args.matchedProfile !== null &&
    args.matchedProfile !== undefined &&
    args.matchedProfile.profileType !== undefined &&
    args.candidate.profileType !== undefined &&
    args.matchedProfile.profileType !== args.candidate.profileType
  ) {
    blockers.add("matched_profile_type_mismatch");
  }
}
function checkSlugCollision(args: PublicationCheck, blockers: Blockers) {
  // Only when creating a new profile. A deliberate match merges into the matched
  // profile and keeps its existing slug, so the colliding slug is never written --
  // blocking there would strand the exact same-name case that
  // matchCandidateToProfile exists to resolve.
  if (
    (args.matchedProfile === null || args.matchedProfile === undefined) &&
    ((args.slugCollisionProfile !== null && args.slugCollisionProfile !== undefined) ||
      args.slugOwnedByOtherEntity === true)
  ) {
    blockers.add("slug_collision_blocks_publication");
  }
}
function checkExistingDecisions(args: PublicationCheck, blockers: Blockers) {
  if (args.hasAcceptedSuppressionRequest === true) {
    blockers.add("suppression_request_blocks_publication");
  }

  if (args.hasLiveHandoffInvitation === true) {
    blockers.add("live_handoff_invitation_blocks_publication");
  }
}
function checkDisplayName(args: PublicationCheck, blockers: Blockers) {
  // Create-only: a merge preserves the matched profile's existing displayName and
  // never writes the candidate's, so the public bound does not apply there.
  if (
    (args.matchedProfile === null || args.matchedProfile === undefined) &&
    args.candidate.proposedDisplayName !== undefined &&
    displayNameOutsidePublicLimits(args.candidate.proposedDisplayName)
  ) {
    blockers.add("display_name_outside_public_limits");
  }
}
function checkCandidateFields(args: PublicationCheck, blockers: Blockers) {
  for (const blocker of getSeedImportFieldBlockers(args.fields ?? [], {
    // Publicly readable, not merely matched. The exemption rests on the merge
    // target already being a page a reader can open, and the match gates check
    // surfacing rather than publication -- so a legacy `draft_private` row
    // carrying `publicSurfacingState: "public"` would have skipped the
    // visible-field gate and published exactly the display-name-only page it
    // exists to refuse.
    mergesIntoExistingProfile: isPubliclyReadableProfile(args.matchedProfile),
  })) {
    blockers.add(blocker);
  }
}
/**
 * Publish-time gates for a candidate that was already queued for publication.
 *
 * Distinct from `getSeedImportPublicationBlockers`, which gates the *queue*
 * step: that one rejects a candidate already in `published_unclaimed`, while
 * this one requires it. Policy, review state, and suppression requests are all
 * re-checked here because any of them can change between queue and publish.
 */
export function getSeedImportPublishBlockers(
  args: CommonPublicationCheck & {
    candidate: SeedImportPublicationCandidate & Pick<Doc<"seedImportCandidateProfiles">, "profileType">;
    fields?: SeedImportPublicationField[];
  },
): SeedImportPublicationBlocker[] {
  const blockers = publicationPrerequisites(args);
  if (args.candidate.publicationState !== "published_unclaimed") {
    blockers.add("candidate_not_queued_for_publication");
  }

  if (args.candidate.claimState !== "unclaimed") {
    blockers.add("candidate_claim_not_unclaimed");
  }

  // ponytail: person-only for this slice. Community candidates need a community
  // field mapper; they are skipped rather than half-published.
  if (args.candidate.profileType !== "person") {
    blockers.add("candidate_profile_type_unsupported");
  }
  checkProposedSlug(args, blockers);
  checkPublishMatch(args, blockers);
  checkSlugCollision(args, blockers);
  checkExistingDecisions(args, blockers);
  checkDisplayName(args, blockers);
  checkCandidateFields(args, blockers);
  return [...blockers];
}

export function getSeedImportPublicationBlockers(
  args: CommonPublicationCheck & {
    candidate: SeedImportPublicationCandidate;
    fields: SeedImportPublicationField[];
  },
): SeedImportPublicationBlocker[] {
  const blockers = publicationPrerequisites(args);
  if (args.candidate.publicationState === "published_unclaimed") {
    blockers.add("candidate_already_queued_for_publication");
  } else if (args.candidate.publicationState === "rejected" || args.candidate.publicationState === "suppressed") {
    blockers.add("candidate_rejected_or_suppressed");
  } else if (args.candidate.publicationState !== "review_pending") {
    blockers.add("candidate_not_pending_publication");
  }

  if (args.candidate.claimState !== "unclaimed") {
    blockers.add("candidate_claim_not_unclaimed");
  }
  checkProposedSlug(args, blockers);
  checkQueueMatch(args, blockers);
  checkExistingDecisions(args, blockers);
  // Also checked here, not only at publish: queueing mutates the candidate's
  // publication state, so a community candidate would be moved out of the private
  // draft/review lookup and then merely skipped at publish.
  if (args.candidate.profileType !== undefined && args.candidate.profileType !== "person") {
    blockers.add("candidate_profile_type_unsupported");
  }
  checkDisplayName(args, blockers);
  checkSlugCollision(args, blockers);
  checkCandidateFields(args, blockers);
  return [...blockers];
}

export function candidatePublicationStateForReviewState(
  reviewState: SeedImportCandidateReviewState,
): SeedImportCandidatePublicationState {
  if (reviewState === "accepted") {
    return "review_pending";
  }

  if (reviewState === "rejected") {
    return "rejected";
  }

  return "draft_private";
}
