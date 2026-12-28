import type { Id } from "./_generated/dataModel";
import { internalMutation, internalQuery } from "./_generated/server";
import {
  SIGNED_TRANSFER_SKEW_MS,
  type FixtureIntent,
  type FixtureSubmission,
  type FixtureReservation,
  fixtureArgs,
  pendingFixtureUpload,
} from "./e2eMedia.fixture";
import { cleanupRows } from "./e2eMedia.scope";
import { v } from "convex/values";

function hasRejectionDeadline(submission: FixtureSubmission | undefined): submission is FixtureSubmission {
  return (
    submission?.status === "rejected" &&
    submission.blobDeletedAt === undefined &&
    submission.blobCleanupToken === undefined &&
    submission.blobDeleteAfter !== undefined &&
    !(submission.blobDeleteAfter <= Date.now())
  );
}

function matchesRejectedImport(
  intent: FixtureIntent | undefined,
  submission: FixtureSubmission,
  profileId: Id<"profiles">,
): intent is FixtureIntent {
  return (
    !!intent &&
    intent.issuer === undefined &&
    intent.state === "uploaded" && // Rejected URL proposals retain their uploaded intent.
    intent.originalFileName === undefined &&
    intent.targetProfileId === profileId &&
    intent.targetSubmissionId === submission._id &&
    intent.mcpActorUserId === submission.submitterUserId &&
    intent.mcpIdempotencyKeyHash !== undefined &&
    intent.sourceUrl !== undefined &&
    intent.sourceUrl === submission.sourceUrl &&
    intent.requestedBy.issuer === "vrdex:api"
  );
}

// Exercise retention cleanup with one rejected, run-linked URL import. This
// staging fixture changes only the deadline, never the production policy.
export const makeRejectedFixtureDue = internalMutation({
  args: { ...fixtureArgs, submissionId: v.id("profileMediaSubmissions") },
  handler: async (ctx, args) => {
    const data = await cleanupRows(ctx, args);
    const submission = data.submissions.find((row) => row._id === args.submissionId);
    const intent = data.intents.find((row) => row._id === submission?.uploadIntentId);
    const reservation = data.reservations.find((row) => row.intentId === intent?._id);
    if (
      data.submissions.length !== 1 ||
      data.intents.length !== 1 ||
      !hasRejectionDeadline(submission) ||
      !matchesRejectedImport(intent, submission, args.profileId) ||
      reservation?.state !== "committed" ||
      !intent.quarantineStorageKey ||
      data.storageKeys.length === 0
    )
      throw new Error("Exact rejected URL fixture required.");
    await ctx.db.patch(submission._id, { blobDeleteAfter: Date.now() - 1 });
    return { storageKeys: data.storageKeys };
  },
});

export const inspectRejectedFixtureDeletion = internalQuery({
  args: { ...fixtureArgs, submissionId: v.id("profileMediaSubmissions") },
  handler: async (ctx, args) => {
    const data = await cleanupRows(ctx, args);
    const submission = data.submissions.find((row) => row._id === args.submissionId);
    if (data.submissions.length !== 1 || !submission || submission.status !== "rejected")
      throw new Error("Exact rejected URL fixture required.");
    return { blobDeleted: submission.blobDeletedAt !== undefined, storageKeys: data.storageKeys };
  },
});

function pendingLocalTransfer(
  intent: FixtureIntent,
  submission: FixtureSubmission,
  profileId: Id<"profiles">,
  now: number,
) {
  return (
    intent.issuer === "mcp_local" &&
    intent.state === "pending" &&
    intent.targetProfileId === profileId &&
    intent.targetSubmissionId === submission._id &&
    submission.sourceKind === "local" &&
    (submission.status === "upload_pending" ||
      (submission.status === "superseded" &&
        submission.expiresAt < now &&
        submission.blobDeletedAt === undefined &&
        submission.blobDeleteAfter !== undefined))
  );
}

function reclaimableReservation(reservation: FixtureReservation, intent: FixtureIntent, now: number) {
  return (
    reservation.expiresAt === intent.expiresAt &&
    reservation.cleanupAfter === intent.expiresAt + 24 * 60 * 60 * 1000 &&
    !(reservation.chargedBytes <= 0 || reservation.quarantineBytes <= 0) &&
    reservation.publishedBytes === undefined &&
    !(now < intent.expiresAt + SIGNED_TRANSFER_SKEW_MS || reservation.cleanupAfter <= now)
  );
}

// Advance only a signed, abandoned local transfer after its S3 POST can no
// longer be replayed. The worker must reclaim its object and capacity.
export const makePendingFixtureDue = internalMutation({
  args: { ...fixtureArgs, intentId: v.id("profileAssetUploadIntents") },
  handler: async (ctx, args) => {
    const data = await cleanupRows(ctx, args, true);
    const intent = data.intents.find((row) => row._id === args.intentId);
    const reservation = data.reservations.find((row) => row.intentId === args.intentId);
    const submission = data.submissions.find((row) => row.uploadIntentId === args.intentId);
    const now = Date.now();
    if (
      data.intents.length !== 1 ||
      data.reservations.length !== 1 ||
      data.submissions.length !== 1 ||
      !intent ||
      !reservation ||
      !submission ||
      !pendingLocalTransfer(intent, submission, args.profileId, now) ||
      !pendingFixtureUpload(data, reservation) ||
      !intent.quarantineStorageKey ||
      !reclaimableReservation(reservation, intent, now)
    )
      throw new Error("Exact expired pending upload fixture required.");
    await ctx.db.patch(reservation._id, { cleanupAfter: now - 1 });
    return { storageKey: intent.quarantineStorageKey };
  },
});

export const inspectPendingFixtureCleanup = internalQuery({
  args: { ...fixtureArgs, intentId: v.id("profileAssetUploadIntents") },
  handler: async (ctx, args) => {
    const data = await cleanupRows(ctx, args);
    const reservation = data.reservations.find((row) => row.intentId === args.intentId);
    if (data.intents.length !== 1 || data.reservations.length !== 1 || data.submissions.length !== 1 || !reservation)
      throw new Error("Exact pending upload fixture required.");
    const [actor, target] = await Promise.all([
      ctx.db
        .query("contributionCapacity")
        .withIndex("by_scope", (q) => q.eq("scope", `actor:${reservation.actorUserId}`))
        .unique(),
      ctx.db
        .query("contributionCapacity")
        .withIndex("by_scope", (q) => q.eq("scope", `target:${args.profileId}`))
        .unique(),
    ]);
    return {
      state: reservation.state,
      code: reservation.receipt?.code,
      chargedBytes: reservation.chargedBytes,
      quarantineBytes: reservation.quarantineBytes,
      processing: reservation.processing,
      cleanupLeaseActive: reservation.cleanupToken !== undefined || reservation.cleanupLeaseUntil !== undefined,
      cleanupDeferred: reservation.cleanupAfter > Date.now() + 23 * 60 * 60 * 1000,
      actorBytes: actor?.bytes ?? 0,
      actorProcessing: actor?.processing ?? 0,
      targetBytes: target?.bytes ?? 0,
      targetProcessing: target?.processing ?? 0,
    };
  },
});
