import { getAccountFeatureAccess } from "./_accountFeatures";
import { requireActiveBrowserSessionSubject } from "./_browserSessionAuthority";
import type { AuthSubject } from "./_communityAuthority";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { identityEmailVerified, isCurrentEmailVerificationAttestation } from "./_identity";
import { isProfileFieldVisible } from "./_profileFieldVisibility";
import { userOwnsProfile } from "./_profileOwnership";
import { ConvexError, v } from "convex/values";

export type ReviewActor = {
  user: Doc<"users">;
  subject: AuthSubject;
  emailVerified?: boolean;
};

type ReviewDelegation = NonNullable<Parameters<typeof trustedReviewActor>[2]>;

function validDelegation(
  token: Doc<"oauthAccessTokens"> | null,
  userId: Id<"users">,
  attestation: ReviewDelegation,
  scope: NonNullable<Parameters<typeof trustedReviewActor>[3]>,
  write: boolean,
): token is Doc<"oauthAccessTokens"> {
  return !(
    !token ||
    token.subjectType !== "user" ||
    token.userId !== userId ||
    token.clientId !== attestation.oauthClientId ||
    token.status !== "active" ||
    token.expiresAt <= Date.now() ||
    !token.scopes.includes(scope) ||
    !token.scopes.includes(write ? "mcp:write" : "mcp:read") ||
    (attestation.oauthResource !== undefined && token.resource !== attestation.oauthResource)
  );
}

async function activeClient(ctx: QueryCtx | MutationCtx, token: Doc<"oauthAccessTokens">) {
  return !(
    (token.applicationId && (await ctx.db.get(token.applicationId))?.status !== "active") ||
    (token.dynamicClientId && (await ctx.db.get(token.dynamicClientId))?.status !== "active")
  );
}

export async function trustedReviewActor(
  ctx: QueryCtx | MutationCtx,
  userId: Id<"users">,
  attestation?: {
    emailVerified?: boolean;
    emailVerificationAttestedAt?: number;
    oauthTokenId?: string;
    oauthClientId?: string;
    oauthResource?: string;
  },
  scope: "assets:review:read" | "assets:review:write" | "assets:contribute" | "assets:publish" = "assets:review:read",
  write = scope !== "assets:review:read",
): Promise<ReviewActor> {
  if (attestation?.oauthTokenId !== undefined || attestation?.oauthClientId !== undefined) {
    const token = await ctx.db
      .query("oauthAccessTokens")
      .withIndex("by_tokenId", (q) => q.eq("tokenId", attestation.oauthTokenId ?? ""))
      .unique();
    if (!validDelegation(token, userId, attestation, scope, write) || !(await activeClient(ctx, token)))
      throw new ConvexError({ code: "MEDIA_DELEGATION_DENIED" });
  }
  const user = await ctx.db.get(userId);
  if (user === null)
    throw new ConvexError({
      code: "MEDIA_REVIEW_ACTOR_UNAVAILABLE",
      message: "Review actor unavailable.",
    });
  return {
    user,
    emailVerified:
      attestation?.emailVerified === true &&
      isCurrentEmailVerificationAttestation(attestation.emailVerificationAttestedAt),
    subject: {
      tokenIdentifier: `api:${userId}`,
      issuer: "vrdex:api",
      subject: String(userId),
    },
  };
}

export async function browserReviewActor(ctx: QueryCtx | MutationCtx): Promise<ReviewActor> {
  return {
    ...(await requireActiveBrowserSessionSubject(ctx)),
    emailVerified: await identityEmailVerified(ctx),
  };
}

export function assertReviewActorVerified(actor: ReviewActor) {
  if (!actor.user.email || actor.emailVerified !== true)
    throw new ConvexError({
      code: "MEDIA_EMAIL_UNVERIFIED",
      message: "A verified email address is required for media review.",
    });
}

export const reviewActorAttestationArgs = {
  oauthTokenId: v.optional(v.string()),
  oauthClientId: v.optional(v.string()),
  oauthResource: v.optional(v.string()),
  emailVerified: v.optional(v.boolean()),
  emailVerificationAttestedAt: v.optional(v.number()),
};

export function publicKitAvailable(profile: Doc<"profiles">) {
  return (
    process.env.VRDEX_PROFILE_MEDIA_KIT_ENABLED === "true" && isProfileFieldVisible(profile, "mediaKit", "profile_page")
  );
}

export async function reviewerContext(
  ctx: QueryCtx | MutationCtx,
  profile: Doc<"profiles">,
  actor?: ReviewActor,
  submission?: Doc<"profileMediaSubmissions">,
) {
  const currentActor = actor ?? (await browserReviewActor(ctx));
  assertReviewActorVerified(currentActor);
  const { user, subject } = currentActor;
  const access = await getAccountFeatureAccess(ctx.db, user._id);
  const ownsProfile = await userOwnsProfile(ctx.db, profile._id, user._id);
  const assigned =
    submission !== undefined &&
    access.canReviewMedia &&
    profile.claimState === "unclaimed" &&
    profile.publicationState === "published" &&
    profile.publicSurfacingState === "public" &&
    (await hasSubmissionAssignment(ctx, submission, user._id));
  if (!access.superAdmin && !ownsProfile && !assigned) {
    throw new ConvexError({
      code: "MEDIA_REVIEW_ACCESS_REQUIRED",
      message: "Profile media review access is required.",
    });
  }
  if (!access.superAdmin && !assigned && profile.claimState === "unclaimed") {
    throw new ConvexError({
      code: "MEDIA_MODERATOR_REQUIRED",
      message: "Only a moderator can review media for an unclaimed profile.",
    });
  }
  return { user, subject, access, ownsProfile };
}

export async function privateReplacementRequiresElevatedAccess(
  ctx: Pick<QueryCtx, "db">,
  profileId: Id<"profiles">,
  assetId: Id<"profileAssets"> | undefined,
  elevated: boolean,
) {
  if (assetId === undefined || elevated) return false;
  const asset = await ctx.db.get(assetId);
  return asset !== null && asset.profileId === profileId && asset.state === "active" && asset.visibility !== "public";
}

export async function activeBatchAssignment(
  ctx: Pick<QueryCtx, "db">,
  batchId: Id<"contributionBatches">,
  userId: Id<"users">,
) {
  const access = await getAccountFeatureAccess(ctx.db, userId);
  if (!access.canReviewMedia) return false;
  const assignment = await ctx.db
    .query("contributionBatchReviewers")
    .withIndex("by_batch_reviewer", (q) => q.eq("batchId", batchId).eq("reviewerUserId", userId))
    .unique();
  return assignment?.active === true && assignment.expiresAt > Date.now();
}

async function assignmentSource(ctx: Pick<QueryCtx, "db">, submission: Doc<"profileMediaSubmissions">) {
  const candidate =
    submission.requestKind === "identity_placement" && submission.candidateAssetId
      ? await ctx.db.get(submission.candidateAssetId)
      : null;
  const source = candidate?.sourceSubmissionId ? await ctx.db.get(candidate.sourceSubmissionId) : null;
  return source &&
    source.status === "approved" &&
    source.requestKind !== "identity_placement" &&
    candidate?.profileId === submission.profileId &&
    source.profileId === submission.profileId &&
    source.submitterUserId === submission.submitterUserId &&
    source.approvedAssetId === candidate?._id
    ? source
    : submission;
}

export async function hasSubmissionAssignment(
  ctx: Pick<QueryCtx, "db">,
  submission: Doc<"profileMediaSubmissions">,
  userId: Id<"users">,
) {
  const assignedSubmission = await assignmentSource(ctx, submission);
  const attempt = await ctx.db
    .query("contributionItemAttempts")
    .withIndex("by_submissionId", (q) => q.eq("submissionId", assignedSubmission._id))
    .unique();
  const revision = attempt ? await ctx.db.get(attempt.revisionId) : null;
  return (
    revision !== null &&
    revision.actorUserId === submission.submitterUserId &&
    (await activeBatchAssignment(ctx, revision.batchId, userId))
  );
}
