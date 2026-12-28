import { requireMediaAdministrator } from "./profileMediaSubmissions.authority";
import type { AuthSubject } from "./_communityAuthority";
import { changeContributionCharge } from "./_contributionCapacity";
import type { Id } from "./_generated/dataModel";
import { mutation, type MutationCtx } from "./_generated/server";
import { isAssetBackedPlacement } from "./_mediaSubmissionCleanup";
import { PROFILE_MEDIA_SUBMISSION_RETENTION_MS } from "./_profileAssets";
import { OPEN_SUBMISSION_STATUSES, sanitizeNote } from "./profileMediaSubmissions.policy";
import { submissionId } from "./profileMediaSubmissions.validators";
import { v } from "convex/values";

export async function prepareDueBlobCleanupCore(ctx: MutationCtx, subject: AuthSubject, scheduled = false) {
  const now = Date.now();

  for (const status of OPEN_SUBMISSION_STATUSES) {
    const oldest = await ctx.db
      .query("profileMediaSubmissions")
      .withIndex("by_status_expiresAt", (query) => query.eq("status", status).lte("expiresAt", now))
      .order("asc")
      .take(50);
    for (const submission of oldest) {
      if (submission.expiresAt > now || submission.blobDeleteAfter !== undefined) continue;
      await ctx.db.patch(submission._id, {
        status: "superseded",
        ...(isAssetBackedPlacement(submission)
          ? {}
          : { blobDeleteAfter: submission.expiresAt + PROFILE_MEDIA_SUBMISSION_RETENTION_MS }),
        updatedAt: now,
      });
      await ctx.db.insert("profileAuditEvents", {
        profileId: submission.profileId,
        action: "profile_media_submission_expired",
        actor: subject,
        sourceType: "moderator",
        createdAt: now,
      });
    }
  }

  const due = await ctx.db
    .query("profileMediaSubmissions")
    .withIndex("by_cleanupEligibility_blobDeleteAfter", (query) =>
      query
        .eq("blobDeletedAt", undefined)
        .eq("legalHoldAt", undefined)
        .gt("blobDeleteAfter", 0)
        .lte("blobDeleteAfter", now),
    )
    .take(200);
  for (const submission of due) {
    if (isAssetBackedPlacement(submission))
      await ctx.db.patch(submission._id, {
        blobDeleteAfter: undefined,
        blobCleanupToken: undefined,
        blobCleanupReservedAt: undefined,
        updatedAt: now,
      });
  }
  const eligible = due
    .filter(
      (submission) =>
        !isAssetBackedPlacement(submission) &&
        submission.blobDeleteAfter !== undefined &&
        submission.blobDeleteAfter <= now &&
        submission.legalHoldAt === undefined &&
        submission.blobDeletedAt === undefined,
    )
    .slice(0, 20);
  return await Promise.all(
    eligible.map(async (submission) => {
      const cleanupToken = submission.blobCleanupToken ?? `${submission._id}:${now}`;
      // Move leased work behind older due rows so a failed storage batch cannot
      // permanently occupy the bounded scheduled queue. The token authorizes
      // confirmation after deletion, including during this retry backoff.
      if (scheduled) await ctx.db.patch(submission._id, { blobDeleteAfter: now + 10 * 60 * 1000 });
      if (submission.blobCleanupToken === undefined) {
        await ctx.db.patch(submission._id, {
          blobCleanupToken: cleanupToken,
          blobCleanupReservedAt: now,
          updatedAt: now,
        });
      }
      const intent = submission.uploadIntentId === undefined ? null : await ctx.db.get(submission.uploadIntentId);
      return {
        submissionId: submission._id,
        cleanupToken,
        storageKeys:
          intent === null
            ? []
            : [
                intent.storageKey,
                intent.sourceStorageKey,
                intent.downloadStorageKey,
                intent.quarantineStorageKey,
              ].filter((key): key is string => key !== undefined),
      };
    }),
  );
}

export async function markBlobCleanupCompleteCore(
  ctx: MutationCtx,
  args: { items: { submissionId: Id<"profileMediaSubmissions">; cleanupToken: string }[] },
  subject: AuthSubject,
) {
  if (args.items.length > 20) throw new Error("Cleanup batch is too large.");
  const now = Date.now();
  let completed = 0;
  const items = new Map(args.items.map((item) => [item.submissionId, item.cleanupToken]));
  for (const [id, cleanupToken] of items) {
    const submission = await ctx.db.get(id);
    if (
      submission === null ||
      isAssetBackedPlacement(submission) ||
      submission.blobCleanupToken !== cleanupToken ||
      submission.blobDeleteAfter === undefined ||
      submission.legalHoldAt !== undefined ||
      submission.blobDeletedAt !== undefined
    ) {
      continue;
    }
    if (submission.uploadIntentId) {
      const reservation = await ctx.db
        .query("contributionUploadReservations")
        .withIndex("by_intentId", (q) => q.eq("intentId", submission.uploadIntentId!))
        .unique();
      if (reservation) {
        await changeContributionCharge(ctx.db, reservation, -reservation.chargedBytes, reservation.processing ? -1 : 0);
        await ctx.db.patch(reservation._id, { chargedBytes: 0, quarantineBytes: 0, processing: false });
      }
    }
    await ctx.db.patch(id, {
      blobDeletedAt: now,
      blobDeleteAfter: undefined,
      blobCleanupToken: undefined,
      blobCleanupReservedAt: undefined,
      updatedAt: now,
    });
    await ctx.db.insert("profileAuditEvents", {
      profileId: submission.profileId,
      action: "profile_media_submission_blob_deleted",
      actor: subject,
      sourceType: "moderator",
      createdAt: now,
    });
    completed += 1;
  }
  return { completed };
}

export const prepareDueBlobCleanup = mutation({
  args: {},
  handler: async (ctx) => {
    const { subject } = await requireMediaAdministrator(ctx);
    return prepareDueBlobCleanupCore(ctx, subject);
  },
});

export const markBlobCleanupComplete = mutation({
  args: { items: v.array(v.object({ submissionId, cleanupToken: v.string() })) },
  handler: async (ctx, args) => {
    const { subject } = await requireMediaAdministrator(ctx);
    return markBlobCleanupCompleteCore(ctx, args, subject);
  },
});

export const setBlobLegalHold = mutation({
  args: {
    submissionId,
    held: v.boolean(),
    reason: v.string(),
  },
  handler: async (ctx, args) => {
    const { subject } = await requireMediaAdministrator(ctx);
    const reason = sanitizeNote(args.reason, 1_000);
    if (reason === undefined) throw new Error("A legal-hold reason is required.");
    const submission = await ctx.db.get(args.submissionId);
    if (submission === null) throw new Error("Media contribution not found.");
    if (args.held && submission.blobDeletedAt !== undefined) {
      throw new Error("Candidate file has already been deleted.");
    }
    if (args.held && submission.uploadIntentId) {
      const reservation = await ctx.db
        .query("contributionUploadReservations")
        .withIndex("by_intentId", (q) => q.eq("intentId", submission.uploadIntentId!))
        .unique();
      if (reservation?.cleanupToken) throw new Error("Candidate file cleanup is already in progress.");
    }
    if (args.held && submission.blobCleanupToken !== undefined) {
      throw new Error("Candidate file cleanup is already in progress.");
    }
    const now = Date.now();
    await ctx.db.patch(submission._id, {
      legalHoldAt: args.held ? now : undefined,
      updatedAt: now,
    });
    await ctx.db.insert("profileAuditEvents", {
      profileId: submission.profileId,
      action: args.held ? "profile_media_submission_legal_hold_set" : "profile_media_submission_legal_hold_cleared",
      actor: subject,
      sourceType: "moderator",
      note: reason,
      createdAt: now,
    });
    return { held: args.held };
  },
});
