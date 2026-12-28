import type { Doc } from "./_generated/dataModel";
import { insertMediaSubmission, effectiveContributionPolicy } from "./_contributionCapacity";
import { publicationRestrictions } from "./_trustedPublication";
import { ConvexError } from "convex/values";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { getAccountFeatureAccess } from "./_accountFeatures";
import { assertReviewActorVerified, hash, publicKitAvailable, reviewSnapshot, type ReviewActor } from "./_mediaReview";
import {
  selectProfileAssetIdentity,
  PROFILE_MEDIA_SUBMISSION_RETENTION_MS,
  sanitizeProfileAssetLabel,
  sanitizeProfileAssetAltText,
  sanitizeProfileAssetCredit,
  sanitizeProfileAssetCreditUrl,
  normalizeProfileAssetSourceUrl,
} from "./_profileAssets";
import { isProfileFieldVisible } from "./_profileFieldVisibility";
import {
  assertSubmissionRateLimits,
  openSubmissionCountForUser,
  openSubmissionCountForProfile,
} from "./profileMediaSubmissions.policy";
import {
  contributionCommandBaseSchema,
  contributionPlacementCommandSchema,
  contributionManageCommandSchema,
  contributionMetadataPatchSchema,
  type ContributionCommandBase,
  type ContributionPlacementCommand,
  type ContributionManageCommand,
  type PublishedContributionDetail,
  type CommandReceipt,
} from "../packages/api-contracts/src/media-review";

function availableContribution(asset: Doc<"profileAssets">, allowDeleted: boolean) {
  return (
    (allowDeleted || asset.state === "active") &&
    asset.visibility === "public" &&
    asset.retiredAt === undefined &&
    asset.moderatorSuppressedAt === undefined
  );
}
async function publishedAsset(
  ctx: QueryCtx | MutationCtx,
  submissionId: string,
  actor: ReviewActor,
  allowDeleted: boolean,
) {
  assertReviewActorVerified(actor);
  const id = ctx.db.normalizeId("profileMediaSubmissions", submissionId);
  const submission = id ? await ctx.db.get(id) : null;
  const profile = submission ? await ctx.db.get(submission.profileId) : null;
  const asset = submission?.approvedAssetId ? await ctx.db.get(submission.approvedAssetId) : null;
  if (
    !submission ||
    !profile ||
    !asset ||
    submission.submitterUserId !== actor.user._id ||
    submission.status !== "approved" ||
    submission.requestKind === "identity_placement" ||
    asset.sourceSubmissionId !== submission._id ||
    asset.profileId !== profile._id ||
    !availableContribution(asset, allowDeleted)
  )
    throw new ConvexError({ code: "MEDIA_RESOURCE_UNAVAILABLE", message: "Published contribution unavailable." });
  return { submission, profile, asset };
}

type PublishedAsset = Awaited<ReturnType<typeof publishedAsset>>;
async function identityPlacement(ctx: QueryCtx | MutationCtx, { profile, submission, asset }: PublishedAsset) {
  const defaultPlacement = profile.profileType === "person" ? ("profile_image" as const) : ("primary_logo" as const);
  const identitySnapshot = await reviewSnapshot(
    ctx,
    {
      ...submission,
      requestKind: "identity_placement",
      candidateAssetId: asset._id,
      requestedPlacement: defaultPlacement,
    },
    profile,
  );
  const placement = identitySnapshot.effectiveIdentityPlacement ?? defaultPlacement;
  const snapshot =
    placement === defaultPlacement
      ? identitySnapshot
      : await reviewSnapshot(
          ctx,
          {
            ...submission,
            requestKind: "identity_placement",
            candidateAssetId: asset._id,
            requestedPlacement: placement,
          },
          profile,
        );
  const current = await ctx.db
    .query("profileAssetPlacements")
    .withIndex("by_profileId_placement_state_position", (q) =>
      q.eq("profileId", profile._id).eq("placement", placement).eq("state", "active"),
    )
    .first();
  return { placement, snapshot, current };
}

function canCopyMetadata(asset: Doc<"profileAssets">) {
  let copyMetadataValid = contributionMetadataPatchSchema.safeParse({
    label: asset.label,
    altText: asset.altText,
    credit: asset.credit,
    creditUrl: asset.creditUrl,
    sourceUrl: asset.sourceUrl,
    sourceDescription: asset.sourceDescription,
  }).success;
  if (copyMetadataValid) {
    try {
      sanitizeProfileAssetCreditUrl(asset.creditUrl);
      normalizeProfileAssetSourceUrl(asset.sourceUrl);
    } catch {
      copyMetadataValid = false;
    }
  }
  return copyMetadataValid;
}

async function publicationRights(
  ctx: QueryCtx | MutationCtx,
  actor: ReviewActor,
  { profile, asset }: PublishedAsset,
  current: Doc<"profileAssetPlacements"> | null,
) {
  const access = await getAccountFeatureAccess(ctx.db, actor.user._id);
  const restrictions = await publicationRestrictions(ctx, profile._id, asset.contentSha256);
  const publicUnclaimed =
    profile.claimState === "unclaimed" &&
    profile.publicationState === "published" &&
    profile.publicSurfacingState === "public";
  const publisher = access.canPublishMedia && publicUnclaimed && !restrictions.some(Boolean);
  const ownSelection =
    !!current &&
    current.assetId === asset._id &&
    current.selectionActorUserId === actor.user._id &&
    current.selectionOperationId?.startsWith("contribution-primary:") === true;
  const kitVisible = publicUnclaimed && isProfileFieldVisible(profile, "mediaKit", "profile_page");
  return { publicUnclaimed, publisher, restrictions, ownSelection, kitVisible };
}

async function activePlacements(ctx: QueryCtx | MutationCtx, actor: ReviewActor, asset: Doc<"profileAssets">) {
  const assetPlacements = await ctx.db
    .query("profileAssetPlacements")
    .withIndex("by_assetId_state", (q) => q.eq("assetId", asset._id).eq("state", "active"))
    .take(20);
  const protectedSelection =
    assetPlacements.length === 20 ||
    assetPlacements.some(
      (row) =>
        row.placement !== "gallery" ||
        (row.selectionActorUserId !== undefined && row.selectionActorUserId !== actor.user._id),
    );
  return { assetPlacements, protectedSelection };
}

async function contributionState(
  ctx: QueryCtx | MutationCtx,
  submissionId: string,
  actor: ReviewActor,
  allowDeleted = false,
) {
  const published = await publishedAsset(ctx, submissionId, actor, allowDeleted);
  const { profile, asset, submission } = published;
  const { placement, snapshot, current } = await identityPlacement(ctx, published);
  const { publicUnclaimed, publisher, restrictions, ownSelection, kitVisible } = await publicationRights(
    ctx,
    actor,
    published,
    current,
  );
  const { assetPlacements, protectedSelection } = await activePlacements(ctx, actor, asset);
  const submissionsEnabled = process.env.VRDEX_PROFILE_MEDIA_SUBMISSIONS_ENABLED === "true";
  const newPlacementAvailable = submissionsEnabled && publicKitAvailable(profile);
  const ownKitOnly =
    submissionsEnabled &&
    publicKitAvailable(profile) &&
    kitVisible &&
    !restrictions.some(Boolean) &&
    asset.state === "active" &&
    !protectedSelection;
  const copyMetadataValid = canCopyMetadata(asset);
  return {
    submission,
    profile,
    asset,
    copyMetadataValid,
    placement,
    snapshot,
    current,
    publisher,
    submissionsEnabled,
    newPlacementAvailable,
    publicUnclaimed,
    restrictions,
    ownSelection,
    kitVisible,
    ownKitOnly,
    protectedSelection,
    version: await hash({
      asset,
      source: submission,
      placement: current,
      assetPlacements,
      picture: snapshot.currentImage,
      restrictions,
      publicUnclaimed,
      revision: snapshot.reviewVersion,
    }),
  };
}

export async function publishedContributionDetail(
  ctx: QueryCtx | MutationCtx,
  submissionId: string,
  actor: ReviewActor,
): Promise<PublishedContributionDetail> {
  const s = await contributionState(ctx, submissionId, actor);
  const metadata = s.kitVisible ? s.asset : s.submission;
  return {
    submissionId: s.submission._id,
    assetId: s.asset._id,
    profileId: s.profile._id,
    profileSlug: s.profile.slug,
    contributionVersion: s.version,
    metadata: {
      label: metadata.label ?? "Image",
      altText: metadata.altText,
      credit: metadata.credit ?? "",
      creditUrl: metadata.creditUrl,
      sourceUrl: metadata.sourceUrl,
      sourceDescription: metadata.sourceDescription,
    },
    canSelectPrimary: s.newPlacementAvailable && s.publisher && !s.snapshot.identityOccupied,
    canClearPrimary: s.submissionsEnabled && s.publisher && s.ownSelection,
    canProposePlacement:
      s.copyMetadataValid &&
      s.newPlacementAvailable &&
      s.publicUnclaimed &&
      !s.restrictions.some(Boolean) &&
      !s.ownSelection &&
      s.snapshot.currentImage !== null,
    canEditMetadata: s.ownKitOnly,
    canRemove: s.ownKitOnly && s.submission.legalHoldAt === undefined,
  };
}

type Contribution = Awaited<ReturnType<typeof contributionState>>;

async function recoverReceipt(
  ctx: MutationCtx,
  args: ContributionCommandBase,
  actor: ReviewActor,
  inputHash: string,
  hasAuthority: () => boolean,
): Promise<CommandReceipt | undefined> {
  const previous = await ctx.db
    .query("mediaReviewReceipts")
    .withIndex("by_actorUserId_idempotencyKey", (q) =>
      q.eq("actorUserId", actor.user._id).eq("idempotencyKey", args.idempotencyKey),
    )
    .unique();
  if (!previous) return;
  if (!hasAuthority())
    return { operationId: previous.receipt.operationId, operationState: "refused", code: "authority_changed" };
  return previous.inputHash === inputHash
    ? previous.receipt
    : { operationId: previous.receipt.operationId, operationState: "refused", code: "idempotency_conflict" };
}

async function rememberReceipt(
  ctx: MutationCtx,
  args: ContributionCommandBase,
  actor: ReviewActor,
  s: Contribution,
  inputHash: string,
  receipt: CommandReceipt,
) {
  await ctx.db.insert("mediaReviewReceipts", {
    actorUserId: actor.user._id,
    submissionId: s.submission._id,
    idempotencyKey: args.idempotencyKey,
    inputHash,
    receipt,
    createdAt: Date.now(),
  });
  return receipt;
}

function proposalRefusal(s: Contribution) {
  if (s.snapshot.currentImage === null) return "primary_empty";
  if (!s.copyMetadataValid) return "invalid_metadata";
}
function placementRefusal(s: Contribution, args: ContributionCommandBase, proposal: boolean, selecting: boolean) {
  if (process.env.VRDEX_PROFILE_MEDIA_SUBMISSIONS_ENABLED !== "true") return "review_disabled";
  if (!s.publicUnclaimed) return "target_unavailable";
  if (s.restrictions.some(Boolean)) return "publication_restricted";
  if (!proposal && !s.publisher) return "publisher_required";
  if (s.version !== args.expectedContributionVersion) return "contribution_changed";
  if ((proposal || selecting) && !s.newPlacementAvailable) return "target_unavailable";
  if (proposal) return proposalRefusal(s);
  if (selecting && s.snapshot.identityOccupied) return "primary_occupied";
  if (!selecting && !s.ownSelection) return "selection_changed";
}

async function proposalLimit(ctx: MutationCtx, s: Contribution, actor: ReviewActor) {
  const now = Date.now();
  const policy = await effectiveContributionPolicy(ctx.db, actor.user._id);
  if (
    (policy.limits.openActor !== null &&
      (await openSubmissionCountForUser(ctx, actor.user._id, now)) >= policy.limits.openActor) ||
    (policy.limits.openTarget !== null &&
      (await openSubmissionCountForProfile(ctx, s.profile._id, now)) >= policy.limits.openTarget)
  )
    return "proposal_capacity";
  try {
    await assertSubmissionRateLimits(ctx, actor.user._id, s.profile._id, now);
  } catch {
    return "proposal_rate_limited";
  }
}

async function commitPlacement(
  ctx: MutationCtx,
  s: Contribution,
  actor: ReviewActor,
  receipt: CommandReceipt,
  proposal: boolean,
  selecting: boolean,
) {
  const now = Date.now();
  if (proposal)
    receipt.resourceId = await insertMediaSubmission(ctx.db, {
      requestKind: "identity_placement",
      candidateAssetId: s.asset._id,
      profileId: s.profile._id,
      targetProfileSlug: s.profile.slug,
      targetProfileDisplayName: s.profile.displayName,
      submitterUserId: actor.user._id,
      submitter: actor.subject,
      requestedPlacement: s.placement,
      targetProfileUpdatedAt: s.profile.updatedAt,
      targetPlacementAssetId: s.current?.assetId,
      targetPlacementVersion: s.snapshot.placementTargetVersion,
      sourceUrl: s.asset.sourceUrl,
      sourceKind: s.submission.sourceKind,
      sourceDescription: s.asset.sourceDescription,
      credit: s.asset.credit ?? s.submission.credit,
      creditUrl: s.asset.creditUrl,
      label: s.asset.label,
      altText: s.asset.altText,
      contentSha256: s.asset.contentSha256,
      status: "submitted",
      expiresAt: now + PROFILE_MEDIA_SUBMISSION_RETENTION_MS,
      createdAt: now,
      updatedAt: now,
    });
  else if (selecting)
    await selectProfileAssetIdentity(ctx.db, {
      profileId: s.profile._id,
      assetId: s.asset._id,
      placement: s.placement,
      actorUserId: actor.user._id,
      operationId: receipt.operationId,
      now,
    });
  else await ctx.db.patch(s.current!._id, { state: "deleted", updatedAt: now });
  await ctx.db.insert("profileAuditEvents", {
    profileId: s.profile._id,
    action: proposal
      ? "profile_media_placement_proposed"
      : selecting
        ? "profile_media_primary_selected"
        : "profile_media_primary_cleared",
    actor: actor.subject,
    sourceType: "community",
    createdAt: now,
  });
}

async function command(
  ctx: MutationCtx,
  input: ContributionCommandBase | ContributionPlacementCommand,
  actor: ReviewActor,
  proposal: boolean,
): Promise<CommandReceipt> {
  const args = proposal ? contributionCommandBaseSchema.parse(input) : contributionPlacementCommandSchema.parse(input);
  const s = await contributionState(ctx, args.submissionId, actor);
  const inputHash = await hash({ command: proposal ? "propose_placement" : "place_contribution", ...args });
  const previous = await recoverReceipt(
    ctx,
    args,
    actor,
    inputHash,
    () => s.publicUnclaimed && (proposal || s.publisher) && !s.restrictions.some(Boolean),
  );
  if (previous) return previous;
  const selecting = "action" in args && args.action === "select_primary";
  const code =
    placementRefusal(s, args, proposal, selecting) ?? (proposal ? await proposalLimit(ctx, s, actor) : undefined);
  const receipt: CommandReceipt = {
    operationId: !proposal && selecting ? `contribution-primary:${crypto.randomUUID()}` : crypto.randomUUID(),
    operationState: code ? "refused" : "committed",
    resourceId: s.submission._id,
    ...(code ? { code } : {}),
  };
  if (!code) await commitPlacement(ctx, s, actor, receipt, proposal, selecting);
  return rememberReceipt(ctx, args, actor, s, inputHash, receipt);
}
export function contributionPlacementCommand(
  ctx: MutationCtx,
  input: ContributionPlacementCommand,
  actor: ReviewActor,
) {
  return command(ctx, input, actor, false);
}
export function proposeContributionPlacement(ctx: MutationCtx, input: ContributionCommandBase, actor: ReviewActor) {
  return command(ctx, input, actor, true);
}

function managementRefusal(s: Contribution, args: ContributionManageCommand) {
  if (
    process.env.VRDEX_PROFILE_MEDIA_SUBMISSIONS_ENABLED !== "true" ||
    process.env.VRDEX_PROFILE_MEDIA_KIT_ENABLED !== "true"
  )
    return "review_disabled";
  if (!s.kitVisible) return "target_unavailable";
  if (s.restrictions.some(Boolean)) return "publication_restricted";
  if (!s.ownKitOnly) return "asset_protected";
  if (args.action === "remove" && s.submission.legalHoldAt !== undefined) return "legal_hold";
  if (s.version !== args.expectedContributionVersion) return "contribution_changed";
}
function metadata(s: Contribution) {
  return {
    label: s.asset.label,
    altText: s.asset.altText,
    credit: s.asset.credit,
    creditUrl: s.asset.creditUrl,
    sourceUrl: s.asset.sourceUrl,
    sourceDescription: s.asset.sourceDescription,
  };
}
const cleanMetadata = {
  label: sanitizeProfileAssetLabel,
  altText: sanitizeProfileAssetAltText,
  credit: sanitizeProfileAssetCredit,
  creditUrl: sanitizeProfileAssetCreditUrl,
  sourceUrl: normalizeProfileAssetSourceUrl,
  sourceDescription: (value: string | undefined) => value?.trim().replace(/\s+/g, " ") || undefined,
};
function updateMetadata(after: ReturnType<typeof metadata>, args: ContributionManageCommand) {
  if (args.action !== "update_metadata") return;
  try {
    if (!Object.keys(args.metadata).length) throw new Error("Metadata change required.");
    for (const key of ["label", "altText", "credit", "creditUrl", "sourceUrl", "sourceDescription"] as const) {
      if (!Object.prototype.hasOwnProperty.call(args.metadata, key)) continue;
      const value = args.metadata[key] ?? undefined;
      after[key] = cleanMetadata[key](value);
    }
    if (!after.label || !after.credit || (!after.sourceUrl && !after.sourceDescription))
      throw new Error("Title, credit and provenance required.");
  } catch {
    return "invalid_metadata";
  }
}
export async function contributionManageCommand(
  ctx: MutationCtx,
  input: ContributionManageCommand,
  actor: ReviewActor,
): Promise<CommandReceipt> {
  const args = contributionManageCommandSchema.parse(input);
  // Logical deletion must still permit exact-input recovery of its durable receipt.
  const s = await contributionState(ctx, args.submissionId, actor, true);
  const inputHash = await hash({ command: "manage_contribution", ...args });
  const previous = await recoverReceipt(
    ctx,
    args,
    actor,
    inputHash,
    () => s.kitVisible && !s.restrictions.some(Boolean) && !s.protectedSelection,
  );
  if (previous) return previous;
  const before = metadata(s);
  const after = { ...before };
  const code = managementRefusal(s, args) ?? updateMetadata(after, args);
  const receipt: CommandReceipt = {
    operationId: crypto.randomUUID(),
    operationState: code ? "refused" : "committed",
    resourceId: s.submission._id,
    ...(code ? { code } : {}),
  };
  if (!code) {
    const now = Date.now();
    const updatedAt = Math.max(now, s.asset.updatedAt + 1);
    await ctx.db.patch(
      s.asset._id,
      args.action === "remove" ? { state: "deleted", deletedAt: now, updatedAt } : { ...after, updatedAt },
    );
    await ctx.db.insert("profileAuditEvents", {
      profileId: s.profile._id,
      action:
        args.action === "remove" ? "profile_media_contribution_removed" : "profile_media_contribution_metadata_updated",
      actor: actor.subject,
      sourceType: "community",
      note: JSON.stringify({
        assetId: s.asset._id,
        operationId: receipt.operationId,
        before,
        after: args.action === "remove" ? { state: "deleted" } : after,
      }),
      createdAt: now,
    });
  }
  return rememberReceipt(ctx, args, actor, s, inputHash, receipt);
}
