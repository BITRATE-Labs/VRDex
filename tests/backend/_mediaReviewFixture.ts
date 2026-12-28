import type { DatabaseWriter } from "../../convex/_generated/server";
import assert from "node:assert/strict";
import { convexTest } from "convex-test";
import { api, internal } from "../../convex/_generated/api";
import { activeOwner } from "./_communityRecords";
import { schema } from "./_convexTestSchema";
import { newClerkUserId } from "./_clerkTestIdentity";
export const modules = {
  "../../convex/_generated/api.ts": () => import("../../convex/_generated/api"),
  "../../convex/profileAssets.ts": () => import("../../convex/profileAssets"),
  "../../convex/profileMediaSubmissions.ts": () =>
    import("../../convex/profileMediaSubmissions"),
  "../../convex/mcpToolEvents.ts": () => import("../../convex/mcpToolEvents"),
};
export { schema };
export const NOW = Date.parse("2026-08-26T12:00:00.000Z");
export const FIRST_REVIEW_PAGE = {
  paginationOpts: { numItems: 40, cursor: null },
} as const;
export const TARGET_PROFILE_SNAPSHOT = {
  targetProfileSlug: "community-dj",
  targetProfileDisplayName: "Community DJ",
} as const;

export function contributionUploadEnvironment() {
  return {
    VRDEX_CONTRIBUTION_UPLOADS_ENABLED: "true",
    VRDEX_MEDIA_UPLOAD_CLEANUP_READY: "true",
    VRDEX_MEDIA_CLEANUP_URL: "https://example.test/api/internal/media-cleanup",
    VRDEX_MEDIA_CLEANUP_TOKEN: "test",
    VRDEX_PROFILE_MEDIA_SUBMISSIONS_ENABLED: "true",
  } as const;
}

export function enableMediaSubmissions() {
  process.env.VRDEX_PROFILE_MEDIA_SUBMISSIONS_ENABLED = "true";
  process.env.VRDEX_PROFILE_MEDIA_DIRECT_UPLOAD_ENABLED = "true";
  process.env.VRDEX_PROFILE_MEDIA_KIT_ENABLED = "true";
}

export async function createMediaReviewFixture() {
  const t = convexTest({ schema, modules });
  return { t, seeded: await seed(t) };
}

export async function seed(
  t: ReturnType<typeof convexTest>,
  profileType: "person" | "community" = "person",
) {
  return await t.run(async (ctx) => {
    const profileId = await ctx.db.insert("profiles", {
      profileType,
      slug: profileType === "person" ? "community-dj" : "community-club",
      displayName: profileType === "person" ? "Community DJ" : "Community Club",
      sortName: profileType === "person" ? "community dj" : "community club",
      aliases: [],
      tags: [],
      claimState: "unclaimed",
      publicationState: "published",
      publicSurfacingState: "public",
      creationSource: "community",
      ...(profileType === "person"
        ? { person: { roleTags: ["DJ"] } }
        : { community: { categoryTags: [] } }),
      updatedAt: NOW,
    });
    const contributorClerkId = newClerkUserId();
    const contributorUserId = await ctx.db.insert("users", {
      clerkUserId: contributorClerkId,
      email: "contributor@example.test",
      emailVerificationTime: NOW,
    });
    const moderatorClerkId = newClerkUserId();
    const moderatorUserId = await ctx.db.insert("users", {
      clerkUserId: moderatorClerkId,
      email: "moderator@example.test",
      emailVerificationTime: NOW,
    });
    await ctx.db.insert("accountFeatureGrants", {
      userId: moderatorUserId,
      feature: "super_admin",
      state: "active",
      grantedBy: {
        tokenIdentifier: "test:operator",
        issuer: "test",
        subject: "operator",
      },
      grantedAt: NOW,
      updatedAt: NOW,
    });
    return {
      profileId,
      contributorUserId,
      moderatorUserId,
      contributorIdentity: {
        subject: contributorClerkId,
        email: "contributor@example.test",
        emailVerified: true,
        issuer: "test",
        tokenIdentifier: `test|${contributorUserId}`,
      },
      moderatorIdentity: {
        subject: moderatorClerkId,
        email: "moderator@example.test",
        emailVerified: true,
        issuer: "test",
        tokenIdentifier: `test|${moderatorUserId}`,
      },
    };
  });
}

export function processedProposalImage(contentSha256: string) {
  return {
    mimeType: "image/webp" as const,
    byteSize: 512,
    contentSha256,
    width: 800,
    height: 800,
  };
}

export async function createAndUpload(
  t: ReturnType<typeof convexTest>,
  seeded: Awaited<ReturnType<typeof seed>>,
  hash = "proposal-hash",
) {
  const intent = await t
    .withIdentity(seeded.contributorIdentity)
    .mutation(api.profileMediaSubmissions.createUploadIntent, {
      profileId: seeded.profileId,
      requestedPlacement:
        (await t.run((ctx) => ctx.db.get(seeded.profileId)))?.profileType ===
        "community"
          ? "primary_logo"
          : "profile_image",
      originalFileName: "artist.webp",
      mimeType: "image/webp",
      byteSize: 512,
      sourceUrl: "https://artist.example/press",
      altText: "Portrait of Community DJ.",
      credit: "Community DJ press kit",
      expectedProfileUpdatedAt: NOW,
    });
  const pendingSubmission = await t.run((ctx) =>
    ctx.db.get(intent.submissionId),
  );
  const processingToken = `processing-${crypto.randomUUID()}`;
  const claim = await t.mutation(
    internal.profileAssets.claimUploadIntentForStorage,
    {
      intentId: intent.intentId,
      uploadToken: intent.uploadToken,
      processingToken,
    },
  );
  assert.equal(claim.status, "claimed");
  const completed = await t.mutation(
    internal.profileAssets.markUploadIntentUploaded,
    {
      intentId: intent.intentId,
      uploadToken: intent.uploadToken,
      processingToken,
      ...processedProposalImage(hash),
    },
  );
  return { intent, completed, pendingExpiresAt: pendingSubmission?.expiresAt };
}

type ReviewUsers = Awaited<ReturnType<typeof seed>>;

export function profileImageSubmission(seeded: ReviewUsers) {
  const { tokenIdentifier, issuer, subject } = seeded.contributorIdentity;
  return {
    profileId: seeded.profileId,
    ...TARGET_PROFILE_SNAPSHOT,
    submitterUserId: seeded.contributorUserId,
    submitter: { tokenIdentifier, issuer, subject },
    requestedPlacement: "profile_image" as const,
  };
}

export async function claimReviewProfile(
  t: ReturnType<typeof convexTest>,
  seeded: ReviewUsers,
  email: string,
) {
  const subject = newClerkUserId();
  const ownerUserId = await t.run(async ({ db }) => {
    const userId = await db.insert("users", { clerkUserId: subject, email, emailVerificationTime: NOW });
    await db.patch(seeded.profileId, { claimState: "claimed_verified", updatedAt: NOW + 1 });
    await db.insert("profileOwners", activeOwner(seeded.profileId, userId, NOW + 1));
    return userId;
  });
  return {
    subject, email, emailVerified: true, issuer: "test", tokenIdentifier: `test|${ownerUserId}`,
  };
}

export async function assignMediaReview(
  db: DatabaseWriter,
  s: ReviewUsers,
  intent: Awaited<ReturnType<typeof createAndUpload>>["intent"],
) {
  const batchId = await db.insert("contributionBatches", {
    actorUserId: s.contributorUserId,
    idempotencyKey: "collection",
    label: "Collection",
    archived: false,
    rowCount: 1,
    createdAt: NOW,
  });
  const revisionId = await db.insert("contributionItemRevisions", {
    actorUserId: s.contributorUserId,
    batchId,
    itemKey: "one",
    revision: 1,
    payload: JSON.stringify({ kind: "media" }),
    bytes: 10,
    createdAt: NOW,
  });
  await db.insert("contributionItemAttempts", {
    actorUserId: s.contributorUserId,
    revisionId,
    oauthClientId: "fixture",
    submissionId: intent.submissionId,
    intentId: intent.intentId,
    receipt: { operationId: "one", operationState: "committed" },
    createdAt: NOW,
  });
  const assignmentId = await db.insert("contributionBatchReviewers", {
    batchId,
    reviewerUserId: s.moderatorUserId,
    active: true,
    expiresAt: Date.now() + 600000,
  });
  return { batchId, assignmentId };
}

export function completedImageUpload() {
  return {
    mimeType: "image/webp",
    byteSize: 100,
    contentSha256: "b".repeat(64),
    width: 10,
    height: 10,
    sourceMimeType: "image/png",
    sourceByteSize: 512,
    sourceContentSha256: "a".repeat(64),
    downloadMimeType: "image/png",
    downloadByteSize: 200,
    downloadContentSha256: "b".repeat(64),
  };
}

export function profileImageIntent(
  seeded: ReviewUsers,
  originalFileName: string,
  { credit = "Artist press kit", sourceUrl = "https://artist.example/press" } = {},
) {
  return {
    profileId: seeded.profileId,
    requestedPlacement: "profile_image" as const,
    originalFileName,
    mimeType: "image/webp" as const,
    byteSize: 512,
    sourceUrl,
    credit,
    expectedProfileUpdatedAt: NOW,
  };
}
