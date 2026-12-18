import { normalizeMcpContributionSourceUrl } from "../packages/api-contracts/src/profile-media-source";
import type { AuthSubject } from "./_communityAuthority";
import { effectiveContributionPolicy, submissionAdmissionTimes } from "./_contributionCapacity";
import { resolveContributionPolicy } from "./_contributionPolicy";
import type { Doc, Id } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import { publicKitAvailable } from "./_mediaReview";
import { ConvexError, v } from "convex/values";

export const OPEN_SUBMISSION_STATUSES = ["upload_pending", "submitted", "under_review"] as const;

export const requestedPlacement = v.union(v.literal("profile_image"), v.literal("primary_logo"), v.literal("gallery"));

export const reviewQueueStatus = v.union(
  v.literal("submitted"),
  v.literal("under_review"),
  v.literal("approved"),
  v.literal("rejected"),
);

export function assertContributionsEnabled() {
  if (process.env.VRDEX_PROFILE_MEDIA_SUBMISSIONS_ENABLED !== "true") {
    throw new Error("Profile media contributions are not enabled.");
  }
}

export function sanitizeNote(value: string | undefined, maxLength: number): string | undefined {
  const normalized = value?.trim().replace(/\s+/g, " ");
  return normalized ? normalized.slice(0, maxLength) : undefined;
}

export function mcpContributorSubject(userId: Id<"users">): AuthSubject {
  return {
    tokenIdentifier: `api:${userId}`,
    issuer: "vrdex:api",
    subject: String(userId),
    displayName: "API user",
  };
}

export function rejectMcpMediaSubmission(code: string, message?: string): never {
  throw new ConvexError({ code, ...(message === undefined ? {} : { message }) });
}

export function normalizeMcpSubmissionSourceUrl(value: string) {
  return normalizeMcpContributionSourceUrl(value) ?? rejectMcpMediaSubmission("MCP_MEDIA_SOURCE_INVALID");
}

export function mcpSubmissionSummary(submission: Doc<"profileMediaSubmissions">) {
  return {
    submissionId: submission._id,
    profileSlug: submission.targetProfileSlug,
    profileDisplayName: submission.targetProfileDisplayName,
    requestedPlacement: submission.requestedPlacement,
    status: submission.status,
    ...(submission.publicDisposition === undefined ? {} : { publicDisposition: submission.publicDisposition }),
    createdAt: submission.createdAt,
    updatedAt: submission.updatedAt,
  };
}

export async function openSubmissionCountForUser(ctx: Pick<QueryCtx, "db">, userId: Id<"users">, now: number) {
  const policy = await effectiveContributionPolicy(ctx.db, userId);
  const limit = policy.limits.openActor ?? 1000;
  let count = 0;
  for (const status of OPEN_SUBMISSION_STATUSES) {
    count += (
      await ctx.db
        .query("profileMediaSubmissions")
        .withIndex("by_submitterUserId_status_expiresAt", (query) =>
          query.eq("submitterUserId", userId).eq("status", status).gt("expiresAt", now),
        )
        .take(limit - count)
    ).length;
    if (count >= limit) break;
  }
  return count;
}

export async function openSubmissionCountForProfile(ctx: Pick<QueryCtx, "db">, profileId: Id<"profiles">, now: number) {
  const policy = resolveContributionPolicy({});
  const limit = Math.max(policy.ordinary.openTarget, policy.trusted.openTarget);
  let count = 0;
  for (const status of OPEN_SUBMISSION_STATUSES) {
    count += (
      await ctx.db
        .query("profileMediaSubmissions")
        .withIndex("by_profileId_status_expiresAt", (query) =>
          query.eq("profileId", profileId).eq("status", status).gt("expiresAt", now),
        )
        .take(limit - count)
    ).length;
    if (count >= limit) break;
  }
  return count;
}

export async function submissionRateLimit(
  ctx: Pick<QueryCtx, "db">,
  userId: Id<"users">,
  profileId: Id<"profiles">,
  now: number,
) {
  const policy = await effectiveContributionPolicy(ctx.db, userId);
  if (policy.tier === "superadmin") return null;
  const [recentForUser, recentForProfile] = await Promise.all([
    submissionAdmissionTimes(ctx.db, "actor", userId, now),
    submissionAdmissionTimes(ctx.db, "target", profileId, now),
  ]);
  if (policy.limits.dailyActor !== null && recentForUser.length >= policy.limits.dailyActor) {
    return "user_daily" as const;
  }
  if (policy.limits.dailyTarget !== null && recentForProfile.length >= policy.limits.dailyTarget) {
    return "profile_daily" as const;
  }
  if (
    policy.limits.burst !== null &&
    recentForUser.filter((createdAt) => createdAt > now - policy.limits.burstWindowMs).length >= policy.limits.burst
  ) {
    return "cooldown" as const;
  }
  return null;
}

export async function assertSubmissionRateLimits(
  ctx: Pick<QueryCtx, "db">,
  userId: Id<"users">,
  profileId: Id<"profiles">,
  now: number,
) {
  if ((await submissionRateLimit(ctx, userId, profileId, now)) !== null) {
    throw new Error("Media contribution could not be submitted.");
  }
}

export function assertEligibleTarget(
  profile: Doc<"profiles"> | null,
  placement: "profile_image" | "primary_logo" | "gallery",
  newKitIntake = false,
) {
  if (
    profile === null ||
    profile.publicationState !== "published" ||
    profile.publicSurfacingState !== "public" ||
    (newKitIntake && !publicKitAvailable(profile))
  ) {
    throw new ConvexError({
      code: "MEDIA_TARGET_UNAVAILABLE",
      message: "This profile is not accepting media contributions.",
    });
  }
  if (profile.claimState !== "unclaimed") {
    throw new ConvexError({
      code: "MEDIA_TARGET_CLAIMED",
      message: "This profile has been claimed. Its owner manages its media.",
    });
  }
  if (
    placement !== "gallery" &&
    ((profile.profileType === "person" && placement !== "profile_image") ||
      (profile.profileType === "community" && placement !== "primary_logo"))
  ) {
    throw new ConvexError({
      code: "MEDIA_PLACEMENT_INVALID",
      message: "That media placement is not available for this profile type.",
    });
  }
  return profile;
}

export function publicSubmission(
  submission: Doc<"profileMediaSubmissions">,
  profile: Doc<"profiles">,
  usePublicProfileIdentity = false,
) {
  const profileIsPublic = profile.publicationState === "published" && profile.publicSurfacingState === "public";

  return {
    submissionId: submission._id,
    profileId: profile._id,
    profileSlug: usePublicProfileIdentity && !profileIsPublic ? submission.targetProfileSlug : profile.slug,
    profileDisplayName:
      usePublicProfileIdentity && !profileIsPublic ? submission.targetProfileDisplayName : profile.displayName,
    profileIsPublic,
    profileType: profile.profileType,
    requestKind: submission.requestKind,
    candidateAssetId: submission.candidateAssetId,
    requestedPlacement: submission.requestedPlacement,
    status: submission.status,
    ...(submission.publicationMethod ? { publicationMethod: submission.publicationMethod } : {}),
    sourceUrl: submission.sourceUrl,
    sourceKind: submission.sourceKind,
    sourceDescription: submission.sourceDescription,
    label: submission.label,
    altText: submission.altText,
    credit: submission.credit,
    creditUrl: submission.creditUrl,
    contributorNote: submission.contributorNote,
    publicDisposition: submission.publicDisposition,
    approvedAssetId: submission.approvedAssetId,
    expiresAt: submission.expiresAt,
    targetProfileUpdatedAt: submission.targetProfileUpdatedAt,
    currentProfileUpdatedAt: profile.updatedAt,
    createdAt: submission.createdAt,
    updatedAt: submission.updatedAt,
  };
}

async function currentIdentityCandidate(
  ctx: Pick<QueryCtx, "db">,
  submission: Doc<"profileMediaSubmissions">,
  profile: Doc<"profiles">,
) {
  const candidateAsset =
    submission.requestKind === "identity_placement" && submission.candidateAssetId
      ? await ctx.db.get(submission.candidateAssetId)
      : null;
  return candidateAsset?.profileId === profile._id &&
    candidateAsset.state === "active" &&
    candidateAsset.visibility === "public" &&
    candidateAsset.retiredAt === undefined &&
    candidateAsset.moderatorSuppressedAt === undefined &&
    candidateAsset.contentSha256 === submission.contentSha256
    ? candidateAsset
    : null;
}

export async function reviewSubmission(
  ctx: Pick<QueryCtx, "db">,
  submission: Doc<"profileMediaSubmissions">,
  profile: Doc<"profiles">,
  includeModeratorEvidence: boolean,
) {
  const duplicates =
    submission.contentSha256 === undefined
      ? []
      : await ctx.db
          .query("profileMediaSubmissions")
          .withIndex("by_profileId_contentSha256_createdAt", (query) =>
            query
              .eq("profileId", profile._id)
              .eq("contentSha256", submission.contentSha256)
              .lt("createdAt", submission.createdAt),
          )
          .take(21);
  const priorProposalCount = Math.min(duplicates.length, 20);
  const priorProposalCountTruncated = duplicates.length > priorProposalCount;
  const submitter = includeModeratorEvidence ? await ctx.db.get(submission.submitterUserId) : null;
  const currentCandidate = await currentIdentityCandidate(ctx, submission, profile);

  return {
    ...publicSubmission(submission, profile),
    ...(currentCandidate
      ? {
          label: currentCandidate.label,
          altText: currentCandidate.altText,
          credit: currentCandidate.credit ?? "",
          creditUrl: currentCandidate.creditUrl,
          sourceUrl: currentCandidate.sourceUrl,
          sourceDescription: currentCandidate.sourceDescription,
        }
      : {}),
    priorProposalCount,
    priorProposalCountTruncated,
    canViewCandidate:
      includeModeratorEvidence ||
      submission.status === "submitted" ||
      submission.status === "under_review" ||
      submission.status === "approved",
    canSuppress: includeModeratorEvidence && submission.status === "approved",
    ...(includeModeratorEvidence
      ? {
          submitterDisplayName: submitter?.name,
          submitterEmail: submitter?.email,
          submitterTokenIdentifier: submission.submitter.tokenIdentifier,
          ...(submission.reviewer === undefined
            ? {}
            : { reviewerTokenIdentifier: submission.reviewer.tokenIdentifier }),
          ...(submission.privateReason === undefined ? {} : { privateReason: submission.privateReason }),
        }
      : {}),
  };
}

export async function recentSubmissions(ctx: QueryCtx, userId: Id<"users">) {
  const groups = await Promise.all(
    (["upload_pending", "submitted", "under_review", "approved", "rejected", "withdrawn", "superseded"] as const).map(
      (status) =>
        ctx.db
          .query("profileMediaSubmissions")
          .withIndex("by_submitterUserId_status_createdAt", (query) =>
            query.eq("submitterUserId", userId).eq("status", status),
          )
          .order("desc")
          .take(40),
    ),
  );
  return groups
    .flat()
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 40);
}
