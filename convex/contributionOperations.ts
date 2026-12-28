import { v } from "convex/values";
import { contributionItemInputSchema } from "../packages/api-contracts/src/contribution-batches";
import { internalMutation, internalQuery, type MutationCtx } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import { getAccountFeatureAccess } from "./_accountFeatures";
import { changeContributionCharge, reservationBytes } from "./_contributionCapacity";
const DAY = 86400000;
type Revision = Doc<"contributionItemRevisions">;
type Submission = Doc<"profileMediaSubmissions">;
type Intent = Doc<"profileAssetUploadIntents">;
type Reservation = Doc<"contributionUploadReservations">;

async function revisionOnHold(ctx: MutationCtx, row: Revision) {
  const attempt = await ctx.db
    .query("contributionItemAttempts")
    .withIndex("by_revision", (q) => q.eq("revisionId", row._id))
    .unique();
  const submission = attempt?.submissionId ? await ctx.db.get(attempt.submissionId) : null;
  return (
    row.legalHoldAt !== undefined ||
    submission?.legalHoldAt !== undefined ||
    (submission && ["upload_pending", "submitted", "under_review"].includes(submission.status))
  );
}
function retainedKind(row: Revision) {
  let kind = row.kind;
  if (kind === undefined) {
    // Corrupt legacy payloads must not poison an entire cleanup page. They
    // remain fail-closed for replay when no scope metadata can be recovered.
    try {
      const parsed = contributionItemInputSchema.safeParse(JSON.parse(row.payload));
      if (parsed.success) kind = parsed.data.kind;
    } catch {
      /* Unrecoverable legacy JSON. */
    }
  }
  return kind;
}
async function expireRevisions(ctx: MutationCtx, revisions: Revision[]) {
  let expired = 0,
    held = 0,
    bytes = 0;
  for (const row of revisions) {
    if (row.payloadExpiredAt !== undefined) continue;
    if (await revisionOnHold(ctx, row)) {
      held++;
      continue;
    }
    const kind = retainedKind(row);
    await ctx.db.patch(row._id, {
      kind,
      payload: "",
      bytes: 0,
      payloadExpiredAt: Date.now(),
    });
    expired++;
    bytes += row.bytes;
  }
  return { expired, held, bytes };
}
async function releaseManifestUsage(
  ctx: MutationCtx,
  batch: Doc<"contributionBatches">,
  expired: number,
  bytes: number,
) {
  const usage = await ctx.db
    .query("contributionManifestUsage")
    .withIndex("by_actor", (q) => q.eq("actorUserId", batch.actorUserId))
    .unique();
  if (expired) {
    if (!usage || usage.retainedRevisions < expired || usage.retainedBytes < bytes)
      throw new Error("BATCH_ACCOUNTING_INVALID");
    await ctx.db.patch(usage._id, {
      retainedRevisions: usage.retainedRevisions - expired,
      retainedBytes: usage.retainedBytes - bytes,
    });
  }
}

export const expirePayloads = internalMutation({
  args: {},
  returns: v.object({
    scanned: v.number(),
    expired: v.number(),
    held: v.number(),
  }),
  handler: async (ctx) => {
    const batch = await ctx.db
      .query("contributionBatches")
      .withIndex("by_payloadCleanupAfter", (q) => q.gt("payloadCleanupAfter", 0).lte("payloadCleanupAfter", Date.now()))
      .first();
    if (!batch) return { scanned: 0, expired: 0, held: 0 };
    const page = await ctx.db
      .query("contributionItemRevisions")
      .withIndex("by_batch_key_revision", (q) => q.eq("batchId", batch._id))
      .paginate({ numItems: 40, cursor: batch.payloadCleanupCursor ?? null });
    const { expired, held, bytes } = await expireRevisions(ctx, page.page);
    await releaseManifestUsage(ctx, batch, expired, bytes);
    const hasHeld = batch.payloadCleanupHeld || held > 0;
    await ctx.db.patch(batch._id, {
      payloadCleanupAfter: page.isDone ? (hasHeld ? Date.now() + DAY : undefined) : Date.now(),
      payloadCleanupCursor: page.isDone ? undefined : page.continueCursor,
      payloadCleanupHeld: page.isDone ? undefined : hasHeld,
    });
    return { scanned: page.page.length, expired, held };
  },
});
function inventoryTotals() {
  return {
    bytes: 0,
    heldBytes: 0,
    publishedBytes: 0,
    processing: 0,
    failedReservedBytes: 0,
    oldestPendingAt: null as number | null,
    oldestCleanupAt: null as number | null,
    reviewed24h: 0,
  };
}
function recordCapacity(totals: ReturnType<typeof inventoryTotals>, row: Reservation, submission: Submission | null) {
  totals.bytes += row.chargedBytes;
  totals.publishedBytes += row.publishedBytes ?? 0;
  totals.processing += row.processing ? 1 : 0;
  if (submission?.legalHoldAt !== undefined) totals.heldBytes += row.chargedBytes;
  if (row.state === "failed") totals.failedReservedBytes += row.chargedBytes;
  if (row.chargedBytes > 0 && row.cleanupAfter <= Date.now())
    totals.oldestCleanupAt = Math.min(totals.oldestCleanupAt ?? row.cleanupAfter, row.cleanupAfter);
}
function recordReview(totals: ReturnType<typeof inventoryTotals>, submission: Submission | null) {
  if (submission && ["submitted", "under_review", "upload_pending"].includes(submission.status))
    totals.oldestPendingAt = Math.min(totals.oldestPendingAt ?? submission.createdAt, submission.createdAt);
  if (submission && ["approved", "rejected"].includes(submission.status) && submission.updatedAt > Date.now() - DAY)
    totals.reviewed24h++;
}
function inventoryObject(row: Reservation, intent: Intent | null) {
  return {
    intentId: row.intentId,
    actorUserId: row.actorUserId,
    profileId: row.profileId,
    chargedBytes: row.chargedBytes,
    publishedBytes: row.publishedBytes ?? 0,
    ledgerVersion: row.ledgerVersion ?? 0,
    keys: intent
      ? [intent.quarantineStorageKey, intent.sourceStorageKey, intent.downloadStorageKey, intent.storageKey].filter(
          Boolean,
        )
      : [],
  };
}
export const inventory = internalQuery({
  args: {
    adminUserId: v.id("users"),
    cursor: v.union(v.string(), v.null()),
    limit: v.number(),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    if (!(await getAccountFeatureAccess(ctx.db, args.adminUserId)).superAdmin)
      throw new Error("CAPACITY_ADMIN_REQUIRED");
    if (!Number.isInteger(args.limit) || args.limit < 1 || args.limit > 40) throw new Error("CAPACITY_PAGE_INVALID");
    const page = await ctx.db
      .query("contributionUploadReservations")
      .paginate({ cursor: args.cursor, numItems: args.limit });
    let reads = 1;
    const totals = inventoryTotals();
    const objects = [];
    for (const row of page.page) {
      const intent = await ctx.db.get(row.intentId);
      reads++;
      const submission = intent?.targetSubmissionId ? await ctx.db.get(intent.targetSubmissionId) : null;
      if (intent?.targetSubmissionId) reads++;
      recordCapacity(totals, row, submission);
      recordReview(totals, submission);
      objects.push(inventoryObject(row, intent));
    }
    return {
      cursor: page.continueCursor,
      isDone: page.isDone,
      scope: "page",
      scanned: page.page.length,
      reads,
      ...totals,
      objects,
    };
  },
});
// Account existing reservations in bounded, repeatable batches; never creates grants or enables policy.
export const backfill = internalMutation({
  args: { cursor: v.union(v.string(), v.null()) },
  returns: v.any(),
  handler: async (ctx, args) => {
    const page = await ctx.db.query("contributionUploadReservations").paginate({ cursor: args.cursor, numItems: 40 });
    let bytes = 0,
      processing = 0,
      updated = 0;
    for (const row of page.page) {
      if (row.ledgerVersion === 1) continue;
      bytes += row.chargedBytes;
      processing += row.processing ? 1 : 0;
      updated++;
      await ctx.db.patch(row._id, { ledgerVersion: 1 });
    }
    if (updated) {
      const old = await ctx.db
        .query("contributionCapacity")
        .withIndex("by_scope", (q) => q.eq("scope", "deployment"))
        .unique();
      if (old)
        await ctx.db.patch(old._id, {
          bytes: old.bytes + bytes,
          processing: old.processing + processing,
        });
      else
        await ctx.db.insert("contributionCapacity", {
          scope: "deployment",
          bytes,
          processing,
        });
    }
    return {
      cursor: page.continueCursor,
      isDone: page.isDone,
      updated,
      bytes,
      processing,
    };
  },
});
function legacyUsage(submission: Submission, intent: Intent) {
  const processing = submission.status === "upload_pending" && intent.state === "pending";
  const known = (intent.byteSize ?? 0) + (intent.sourceByteSize ?? 0) + (intent.downloadByteSize ?? 0);
  const published = submission.status === "approved";
  const committed = intent.state === "uploaded" || (intent.state === "consumed" && published);
  const bytes =
    submission.blobDeletedAt !== undefined
      ? 0
      : processing
        ? reservationBytes(intent.byteSize ?? 12 * 1024 * 1024)
        : known || reservationBytes(12 * 1024 * 1024);
  const privateBytes = published ? 0 : bytes;
  return { published, processing, committed, bytes, privateBytes };
}
type LegacyUsage = ReturnType<typeof legacyUsage>;
async function chargeLegacyUpload(ctx: MutationCtx, submission: Submission, usage: LegacyUsage) {
  const { published, bytes, privateBytes, processing } = usage;
  await changeContributionCharge(
    ctx.db,
    {
      actorUserId: submission.submitterUserId,
      profileId: submission.profileId,
      ledgerVersion: 1,
    },
    privateBytes,
    processing ? 1 : 0,
  );
  if (published && bytes) {
    const scope = "published",
      old = await ctx.db
        .query("contributionCapacity")
        .withIndex("by_scope", (q) => q.eq("scope", scope))
        .unique();
    if (old) await ctx.db.patch(old._id, { bytes: old.bytes + bytes });
    else
      await ctx.db.insert("contributionCapacity", {
        scope,
        bytes,
        processing: 0,
      });
  }
}
async function recordLegacyUpload(ctx: MutationCtx, submission: Submission, intent: Intent, usage: LegacyUsage) {
  const { published, bytes, privateBytes, processing, committed } = usage;
  await ctx.db.insert("contributionUploadReservations", {
    intentId: intent._id,
    actorUserId: submission.submitterUserId,
    profileId: submission.profileId,
    ledgerVersion: 1,
    oauthClientId: intent.mcpOauthClientId ?? "browser",
    idempotencyKey: intent.mcpIdempotencyKeyHash ?? String(intent._id),
    fingerprint: intent.mcpRequestFingerprint ?? String(intent._id),
    mode: "contributor",
    expectedUpdatedAt: submission.targetProfileUpdatedAt,
    declaredBytes: intent.byteSize ?? 12 * 1024 * 1024,
    declaredType: intent.mimeType ?? "image/unknown",
    sha256: "legacy",
    chargedBytes: privateBytes,
    publishedBytes: published ? bytes : undefined,
    quarantineBytes: 0,
    processing,
    state: processing ? "pending" : committed ? "committed" : "failed",
    expiresAt: intent.expiresAt,
    cleanupAfter: intent.expiresAt + DAY,
    createdAt: submission.createdAt,
    ...(!processing
      ? {
          receipt: {
            operationId: String(intent._id),
            operationState: committed ? ("committed" as const) : ("refused" as const),
            resourceId: String(submission._id),
          },
        }
      : {}),
  });
}

export const backfillSubmissions = internalMutation({
  args: { cursor: v.union(v.string(), v.null()) },
  returns: v.any(),
  handler: async (ctx, args) => {
    const page = await ctx.db.query("profileMediaSubmissions").paginate({ cursor: args.cursor, numItems: 40 });
    let updated = 0,
      unresolved = 0;
    for (const submission of page.page) {
      if (!submission.uploadIntentId) {
        if (submission.blobDeletedAt === undefined) unresolved++;
        continue;
      }
      if (
        await ctx.db
          .query("contributionUploadReservations")
          .withIndex("by_intentId", (q) => q.eq("intentId", submission.uploadIntentId!))
          .unique()
      )
        continue;
      const intent = await ctx.db.get(submission.uploadIntentId);
      if (!intent) {
        unresolved++;
        continue;
      }
      const usage = legacyUsage(submission, intent);
      await chargeLegacyUpload(ctx, submission, usage);
      await recordLegacyUpload(ctx, submission, intent, usage);
      updated++;
    }
    return {
      cursor: page.continueCursor,
      isDone: page.isDone,
      updated,
      unresolved,
    };
  },
});

// Schedule old archived manifests without changing existing cursors or hold decisions.
export const backfillArchivedPayloads = internalMutation({
  args: { cursor: v.union(v.string(), v.null()) },
  returns: v.object({
    cursor: v.string(),
    isDone: v.boolean(),
    updated: v.number(),
    unresolved: v.number(),
  }),
  handler: async (ctx, args) => {
    const page = await ctx.db.query("contributionBatches").paginate({ cursor: args.cursor, numItems: 40 });
    let updated = 0,
      unresolved = 0;
    for (const batch of page.page) {
      if (!batch.archived || batch.payloadRetentionVersion === 1) continue;
      if (batch.payloadCleanupAfter !== undefined) {
        await ctx.db.patch(batch._id, { payloadRetentionVersion: 1 });
        updated++;
        continue;
      }
      if (!Number.isSafeInteger(batch.archivedAt) || batch.archivedAt! <= 0 || batch.archivedAt! > Date.now()) {
        unresolved++;
        continue;
      }
      await ctx.db.patch(batch._id, {
        payloadRetentionVersion: 1,
        payloadCleanupAfter: batch.archivedAt! + 30 * DAY,
      });
      updated++;
    }
    return {
      cursor: page.continueCursor,
      isDone: page.isDone,
      updated,
      unresolved,
    };
  },
});
