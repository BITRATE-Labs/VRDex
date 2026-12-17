import { reviewRestrictionReads } from "./_trustedPublication.restrictions";
import type { Doc } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import { hash } from "./_mediaReview.receipts";
import { getPublicProfileMediaKit } from "./_profileAssets";
import { isProfileFieldVisible } from "./_profileFieldVisibility";
import { automaticProfileImage, profileImageSources } from "./_profileImageFallback";
import { parseProfileLinkDestination } from "./_profileLinkDestination";

export async function outwardReviewSnapshot(
  ctx: Pick<QueryCtx, "db">,
  submission: Doc<"profileMediaSubmissions">,
  profile: Doc<"profiles">,
  elevated = false,
) {
  const { identityOccupied, effectiveIdentityPlacement, ...snapshot } = await reviewSnapshot(ctx, submission, profile);
  if (submission.requestKind !== "identity_placement") return { ...snapshot, currentPlacement: null };
  const placement = snapshot.currentPlacement;
  const asset = placement ? await ctx.db.get(placement.assetId) : null;
  const field =
    submission.requestedPlacement === "profile_image"
      ? "avatarImageUrl"
      : submission.requestedPlacement === "banner"
        ? "bannerImageUrl"
        : "mediaKit";
  return {
    ...snapshot,
    currentPlacement:
      !elevated &&
      (!asset ||
        asset.visibility !== "public" ||
        asset.state !== "active" ||
        asset.retiredAt !== undefined ||
        asset.moderatorSuppressedAt !== undefined ||
        profile.publicationState !== "published" ||
        profile.publicSurfacingState !== "public" ||
        !isProfileFieldVisible(profile, field, "profile_page"))
        ? null
        : placement,
  };
}

type Profile = Doc<"profiles">;
type Submission = Doc<"profileMediaSubmissions">;
type Asset = Doc<"profileAssets">;
type Placement = Doc<"profileAssetPlacements">;

function identityPlacement(row: Placement) {
  return row.placement === "profile_image" || row.placement === "primary_logo";
}
function reviewProfileFields(profile: Profile) {
  return {
    profileType: profile.profileType,
    slug: profile.slug,
    displayName: profile.displayName,
    claimState: profile.claimState,
    publicationState: profile.publicationState,
    publicSurfacingState: profile.publicSurfacingState,
    fieldVisibility: profile.fieldVisibility,
    identityDestinations: identityDestinations(profile),
  };
}

function identityDestinations(profile: Profile) {
  return (profile.outboundLinks ?? [])
    .flatMap((link) => {
      const destination = parseProfileLinkDestination(link);
      return destination ? [destination.key] : [];
    })
    .sort();
}
async function reviewIdentity(ctx: Pick<QueryCtx, "db">, profile: Profile) {
  const authoredPlacements = await ctx.db
    .query("profileAssetPlacements")
    .withIndex("by_profileId_state", (q) => q.eq("profileId", profile._id).eq("state", "active"))
    .collect();
  const hasAuthoredProfileImage = authoredPlacements.some(identityPlacement);
  const currentAutomaticImageUrl =
    (await automaticProfileImage(ctx.db, profile, "profile_page", hasAuthoredProfileImage)) ?? null;
  const mediaKit = await getPublicProfileMediaKit(ctx.db, profile);
  const effective =
    mediaKit.compactDisplay === "logo"
      ? (mediaKit.primaryLogo ?? mediaKit.profileImage)
      : (mediaKit.profileImage ?? mediaKit.primaryLogo);
  const effectiveIdentityPlacement = effective
    ? effective === mediaKit.primaryLogo
      ? ("primary_logo" as const)
      : ("profile_image" as const)
    : null;
  const effectiveAsset = effective ? await ctx.db.get(effective.assetId) : null;
  const legacyUrl = isProfileFieldVisible(profile, "avatarImageUrl", "profile_page")
    ? profile.avatarImageUrl
    : undefined;
  const currentImage = displayedIdentity(effectiveAsset, legacyUrl, currentAutomaticImageUrl);
  return { authoredPlacements, currentAutomaticImageUrl, effectiveIdentityPlacement, effectiveAsset, currentImage };
}
function displayedIdentity(
  effectiveAsset: Asset | null,
  legacyUrl: string | undefined,
  currentAutomaticImageUrl: string | null,
) {
  return effectiveAsset
    ? {
        kind: "managed" as const,
        assetId: effectiveAsset._id,
        contentSha256: effectiveAsset.downloadContentSha256 ?? effectiveAsset.contentSha256 ?? null,
      }
    : legacyUrl
      ? { kind: "legacy" as const, url: legacyUrl }
      : currentAutomaticImageUrl
        ? { kind: "automatic" as const, url: currentAutomaticImageUrl }
        : null;
}
function existingAssetReady(
  candidateAsset: Asset | null,
  submission: Submission,
  profile: Profile,
): candidateAsset is Asset {
  return (
    candidateAsset !== null &&
    candidateAsset.profileId === profile._id &&
    candidateAsset.state === "active" &&
    candidateAsset.visibility === "public" &&
    candidateAsset.retiredAt === undefined &&
    candidateAsset.moderatorSuppressedAt === undefined &&
    candidateAsset.contentSha256 === submission.contentSha256
  );
}
function uploadedCandidateReady(
  intent: Doc<"profileAssetUploadIntents"> | null,
  submission: Submission,
  profile: Profile,
) {
  return (
    intent !== null &&
    intent.purpose === "community_proposal" &&
    intent.targetSubmissionId === submission._id &&
    intent.targetProfileId === profile._id &&
    (intent.state === "uploaded" || intent.state === "consumed") &&
    submission.blobDeletedAt === undefined &&
    submission.blobCleanupToken === undefined &&
    intent.contentSha256 === submission.contentSha256
  );
}
function identityEvidence(
  kitAsset: boolean,
  {
    placement,
    currentAsset,
    currentAutomaticImageUrl,
    authoredPlacements,
    artworkEvidence,
    currentImage,
    effectiveIdentityPlacement,
    effectiveAsset,
  }: Awaited<ReturnType<typeof reviewIdentity>> & {
    placement: Placement | null;
    currentAsset: Asset | null;
    artworkEvidence: (Doc<"profileLinkDestinations"> | null)[];
  },
) {
  return {
    placement: kitAsset ? undefined : placement,
    currentAsset: kitAsset ? undefined : currentAsset,
    currentAutomaticImageUrl: kitAsset ? undefined : currentAutomaticImageUrl,
    authoredPlacements: kitAsset ? undefined : authoredPlacements.filter(identityPlacement),
    artworkEvidence: kitAsset
      ? undefined
      : artworkEvidence.map(
          (row) =>
            row && {
              key: row.key,
              kind: row.kind,
              locator: row.locator,
              provider: row.provider,
              status: row.status,
              entityId: row.entityId,
              artworkSourceUrl: row.artworkSourceUrl,
              artworkType: row.artworkType,
              observedAt: row.observedAt,
            },
        ),
    currentImage: kitAsset ? undefined : currentImage,
    effectiveIdentityPlacement: kitAsset ? undefined : effectiveIdentityPlacement,
    effectiveAsset: kitAsset ? undefined : effectiveAsset,
  };
}
function displayedPlacement(
  placement: Placement | null,
  currentAsset: Asset | null,
  profile: Profile,
  currentAutomaticImageUrl: string | null,
) {
  return {
    currentPlacement:
      placement === null
        ? null
        : {
            assetId: placement.assetId,
            placementId: placement._id,
            credit: currentAsset?.credit ?? null,
            sourceUrl: currentAsset?.sourceUrl ?? null,
          },
    currentAvatarImageUrl: isProfileFieldVisible(profile, "avatarImageUrl", "profile_page")
      ? (profile.avatarImageUrl ?? null)
      : null,
    currentAutomaticImageUrl,
  };
}
function candidateProjection(submission: Submission, candidateReady: boolean, candidateAsset: Asset | null) {
  return {
    rendition: candidateReady ? { submissionId: submission._id, kind: "stored_candidate" as const } : null,
    sourceUrl: candidateAsset ? candidateAsset.sourceUrl : submission.sourceUrl,
    sourceKind: submission.sourceKind,
    sourceDescription: candidateAsset ? candidateAsset.sourceDescription : submission.sourceDescription,
    credit: candidateAsset ? (candidateAsset.credit ?? "") : submission.credit,
    contentSha256: submission.contentSha256 ?? null,
  };
}

async function reviewCandidate(ctx: Pick<QueryCtx, "db">, submission: Submission, profile: Profile) {
  const intent = submission.uploadIntentId === undefined ? null : await ctx.db.get(submission.uploadIntentId);
  const candidateAsset =
    submission.requestKind === "identity_placement" && submission.candidateAssetId
      ? await ctx.db.get(submission.candidateAssetId)
      : null;
  const existingCandidateReady = existingAssetReady(candidateAsset, submission, profile);
  const candidateReady = existingCandidateReady || uploadedCandidateReady(intent, submission, profile);
  return { intent, candidateAsset, existingCandidateReady, candidateReady };
}

export function displayedPlacementChanged(
  submission: Submission,
  snapshot: Awaited<ReturnType<typeof reviewSnapshot>>,
) {
  return (
    (snapshot.effectiveIdentityPlacement !== null &&
      snapshot.effectiveIdentityPlacement !== submission.requestedPlacement) ||
    (snapshot.effectiveIdentityPlacement === null && snapshot.currentImage === null && snapshot.identityOccupied)
  );
}

export async function reviewSnapshot(
  ctx: Pick<QueryCtx, "db">,
  submission: Doc<"profileMediaSubmissions">,
  profile: Doc<"profiles">,
) {
  const placement = await ctx.db
    .query("profileAssetPlacements")
    .withIndex("by_profileId_placement_state_position", (q) =>
      q.eq("profileId", profile._id).eq("placement", submission.requestedPlacement).eq("state", "active"),
    )
    .first();
  const currentAsset = placement === null ? null : await ctx.db.get(placement.assetId);
  const { authoredPlacements, currentAutomaticImageUrl, effectiveIdentityPlacement, effectiveAsset, currentImage } =
    await reviewIdentity(ctx, profile);
  const { intent, candidateAsset, existingCandidateReady, candidateReady } = await reviewCandidate(
    ctx,
    submission,
    profile,
  );
  // The hash binds the stored rendition and provenance, current target and placement,
  // and explicit rebase revision. Advisory startReview is deliberately excluded.
  const artworkEvidence = await Promise.all(
    profileImageSources(profile, "profile_page").map((source) =>
      ctx.db
        .query("profileLinkDestinations")
        .withIndex("by_key", (q) => q.eq("key", source.key))
        .unique(),
    ),
  );
  const kitAsset = submission.requestKind !== "identity_placement";
  const placementTargetVersion = await hash({
    profileId: profile._id,
    ...reviewProfileFields(profile),
    placement,
    currentImage,
    effectiveIdentityPlacement,
    currentAutomaticImageUrl,
    currentAsset: currentAsset && {
      id: currentAsset._id,
      credit: currentAsset.credit,
      sourceUrl: currentAsset.sourceUrl,
      state: currentAsset.state,
      visibility: currentAsset.visibility,
      retiredAt: currentAsset.retiredAt,
      moderatorSuppressedAt: currentAsset.moderatorSuppressedAt,
    },
    identityPlacements: authoredPlacements.filter(identityPlacement),
  });
  const restrictions = await Promise.all(reviewRestrictionReads(ctx, profile._id, submission.contentSha256));
  const reviewVersion = await hash({
    candidate: {
      id: submission._id,
      submitterUserId: submission.submitterUserId,
      contributorNote: submission.contributorNote,
      publicationEvidenceId: submission.publicationEvidenceId,
      originalFileName: submission.originalFileName,
      uploadIntentId: submission.uploadIntentId,
      hash: submission.contentSha256,
      sourceUrl: submission.sourceUrl,
      sourceKind: submission.sourceKind,
      sourceDescription: submission.sourceDescription,
      credit: submission.credit,
      creditUrl: submission.creditUrl,
      label: submission.label,
      altText: submission.altText,
      expiresAt: submission.expiresAt,
      targetProfileUpdatedAt: kitAsset || submission.candidateAssetId ? undefined : submission.targetProfileUpdatedAt,
      targetPlacementAssetId: kitAsset ? undefined : submission.targetPlacementAssetId,
      requestedPlacement: submission.requestedPlacement,
      requestKind: submission.requestKind,
      candidateAssetId: submission.candidateAssetId,
      targetPlacementVersion: submission.targetPlacementVersion,
    },
    intent,
    candidateAsset,
    restrictions: restrictions.map(Boolean),
    profile:
      kitAsset || submission.candidateAssetId
        ? {
            id: profile._id,
            ...reviewProfileFields(profile),
            ...(!kitAsset ? { avatarImageUrl: profile.avatarImageUrl } : {}),
          }
        : profile,
    ...identityEvidence(kitAsset, {
      placement,
      currentAsset,
      currentAutomaticImageUrl,
      authoredPlacements,
      artworkEvidence,
      currentImage,
      effectiveIdentityPlacement,
      effectiveAsset,
    }),
    revision: submission.reviewRevision ?? 0,
  });
  return {
    identityOccupied: authoredPlacements.some(identityPlacement) || currentImage !== null,
    placementTargetVersion,
    effectiveIdentityPlacement,
    reviewVersion,
    currentImage,
    ...displayedPlacement(placement, currentAsset, profile, currentAutomaticImageUrl),
    candidate: candidateProjection(submission, candidateReady, existingCandidateReady ? candidateAsset : null),
  };
}
