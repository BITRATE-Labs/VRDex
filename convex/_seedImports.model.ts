import type { Doc, Id } from "./_generated/dataModel";
import type { DatabaseWriter } from "./_generated/server";
import { isPubliclySurfaced } from "./_profileSurfacing";

export type SeedImportFixture = {
  batchId: string;
  sourceName: string;
  sourceType: SeedImportSourceType;
  sourceContact?: string;
  receivedAt: string;
  sourceObservedAt?: string;
  publicationPolicy?: "private_only" | "reviewed_publication_allowed";
  reviewState?: SeedImportBatchReviewState;
  notes?: string;
  candidates: SeedImportFixtureCandidate[];
};

export type SeedImportFixtureCandidate = {
  candidateId: string;
  profileType: "person" | "community";
  proposedDisplayName: string;
  proposedSlug?: string;
  publicationState?: SeedImportCandidatePublicationState;
  claimState?: SeedImportClaimState;
  matchedProfileId?: Id<"profiles">;
  fields: SeedImportFixtureField[];
};

export type SeedImportFixtureField = {
  fieldKey: string;
  value: unknown;
  sourceLabel: string;
  sourceUrl?: string;
  sourceType: SeedImportSourceType;
  sourceObservedAt?: string;
  lastCheckedAt?: string;
  confidence: SeedImportFieldConfidence;
  reviewState?: SeedImportFieldReviewState;
  visibility: SeedImportFieldVisibility;
};

export type PermissionedSeedImport = {
  permissioned: true;
  batchId: string;
  sourceName: string;
  sourceType: "partner" | "manual" | "import";
  sourceContact?: string;
  receivedAt: string;
  sourceObservedAt?: string;
  candidates: Array<{
    candidateId: string;
    proposedDisplayName: string;
    proposedSlug?: string;
    fields: Array<{
      fieldKey: string;
      value: unknown;
      sourceLabel: string;
      sourceUrl?: string;
      sourceType: "partner" | "manual" | "import";
      sourceObservedAt?: string;
      lastCheckedAt?: string;
      confidence: "low" | "medium" | "high";
      visibility: SeedImportFieldVisibility;
    }>;
  }>;
};

type SeedImportSourceType = "partner" | "manual" | "import" | "community" | "moderator";

export type SeedImportBatchReviewState = "draft" | "ready_for_review" | "approved" | "rejected" | "superseded";

export type SeedImportCandidateReviewState = "unreviewed" | "accepted" | "rejected" | "needs_correction";

export type SeedImportCandidatePublicationState =
  | "draft_private"
  | "review_pending"
  | "published_unclaimed"
  | "rejected"
  | "suppressed";

type SeedImportClaimState = "unclaimed" | "claimed_unverified" | "claimed_verified";

type SeedImportFieldConfidence = "low" | "medium" | "high" | "owner_confirmed";

export type SeedImportFieldReviewState = "unreviewed" | "accepted" | "rejected" | "needs_correction";

type SeedImportFieldVisibility = "public" | "unlisted" | "private";

export type NormalizedSeedImport = {
  externalBatchId: string;
  sourceName: string;
  sourceType: SeedImportSourceType;
  sourceContact?: string;
  receivedAt: number;
  sourceObservedAt?: number;
  publicationPolicy: "private_only" | "reviewed_publication_allowed";
  reviewState: SeedImportBatchReviewState;
  notes?: string;
  candidates: NormalizedSeedImportCandidate[];
};

export type NormalizedSeedImportCandidate = {
  externalCandidateId: string;
  profileType: "person" | "community";
  proposedDisplayName: string;
  proposedSlug?: string;
  reviewState: "unreviewed";
  publicationState: SeedImportCandidatePublicationState;
  claimState: SeedImportClaimState;
  matchedProfileId?: Id<"profiles">;
  fields: NormalizedSeedImportField[];
};

export type NormalizedSeedImportField = {
  fieldKey: string;
  value: unknown;
  sourceLabel: string;
  sourceUrl?: string;
  sourceType: SeedImportSourceType;
  sourceObservedAt?: number;
  lastCheckedAt?: number;
  confidence: SeedImportFieldConfidence;
  reviewState: SeedImportFieldReviewState;
  visibility: SeedImportFieldVisibility;
};

export type SeedImportPublicationBlocker =
  | "source_private_only"
  | "batch_not_approved"
  | "candidate_not_accepted"
  | "candidate_not_pending_publication"
  | "candidate_already_queued_for_publication"
  | "candidate_rejected_or_suppressed"
  | "candidate_claim_not_unclaimed"
  | "invalid_proposed_slug"
  | "matched_profile_claimed"
  | "matched_profile_not_publicly_surfaceable"
  | "suppression_request_blocks_publication"
  | "slug_collision_blocks_publication"
  | "field_unreviewed"
  | "field_needs_correction"
  | "owner_confirmed_field_without_claim"
  | "unsafe_public_field"
  | "candidate_not_queued_for_publication"
  | "candidate_profile_type_unsupported"
  | "matched_profile_type_mismatch"
  | "publication_not_authorized"
  | "field_exceeds_public_profile_limits"
  | "display_name_outside_public_limits"
  | "no_publicly_visible_field"
  | "live_handoff_invitation_blocks_publication";

export type SeedImportPublicationCandidate = Pick<
  Doc<"seedImportCandidateProfiles">,
  "reviewState" | "publicationState" | "claimState" | "matchedProfileId" | "proposedSlug"
> & {
  proposedDisplayName?: string;
  profileType?: Doc<"seedImportCandidateProfiles">["profileType"];
};

export type SeedImportPublicationField = Pick<
  Doc<"seedImportCandidateFields">,
  "fieldKey" | "value" | "sourceUrl" | "confidence" | "reviewState" | "visibility"
>;

export type SeedImportPublicationProfile = Pick<Doc<"profiles">, "_id" | "claimState" | "publicSurfacingState"> &
  // Optional because the queue gate's callers do not all load it, and its absence
  // must read as "not known to be published" rather than as published.
  Partial<Pick<Doc<"profiles">, "publicationState">>;

/**
 * Whether a merge target is a page the public can already read.
 *
 * Surfacing is not publication. `publicSurfacingState: "public"` only says
 * nobody opted this profile out; a legacy `draft_private` row can carry it and
 * still 404 for everyone. The gates check surfacing because that is the decision
 * an operator makes, so anything reasoning about what a *reader* sees has to ask
 * for both.
 */
export function isPubliclyReadableProfile(profile: SeedImportPublicationProfile | null | undefined): boolean {
  return profile !== null && profile !== undefined && isPubliclySurfaced(profile);
}

export type SeedImportFixtureWriter = Pick<DatabaseWriter, "insert">;

export const SAFE_PUBLIC_IMPORT_FIELD_KEYS = new Set([
  "aliases",
  "tags",
  "genres",
  "headline",
  "bio",
  "about",
  "region",
  "timezone",
  "outboundLinks",
  "person.pronouns",
  "person.roleTags",
  "community.subtype",
  "community.categoryTags",
]);
