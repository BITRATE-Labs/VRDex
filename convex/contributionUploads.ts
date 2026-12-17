import { changeContributionCharge } from "./_contributionCapacity";
import type { Doc } from "./_generated/dataModel";
import { internalMutation, type MutationCtx } from "./_generated/server";
import { finalizeProfileAssetUploadIntentUpload, validateProfileAssetByteSize } from "./_profileAssets";
import {
  authorityArgs,
  receipt,
  reservation,
  reservationByIntent,
  target,
  uploadReceiptValidator,
} from "./contributionUploads.authorization";
import { ConvexError, v } from "convex/values";

export { uploadReceiptValidator } from "./contributionUploads.authorization";
export { begin } from "./contributionUploads.admission";

export const claim = internalMutation({
  args: {
    ...authorityArgs,
    intentId: v.id("profileAssetUploadIntents"),
    idempotencyKey: v.string(),
    processingToken: v.string(),
  },
  returns: v.union(
    v.object({ receipt: uploadReceiptValidator }),
    v.object({
      intentId: v.id("profileAssetUploadIntents"),
      quarantineStorageKey: v.string(),
      storageKey: v.string(),
      sourceStorageKey: v.string(),
      downloadStorageKey: v.string(),
      byteLength: v.number(),
      contentType: v.string(),
      sha256: v.string(),
    }),
  ),
  handler: async (ctx, args) => {
    if (!args.idempotencyKey || args.idempotencyKey.length > 128 || args.processingToken.length > 128)
      throw new ConvexError({ code: "UPLOAD_INPUT_INVALID" });
    const row = await reservation(ctx, args.intentId, args);
    if (row.completionKey && row.completionKey !== args.idempotencyKey)
      return { receipt: receipt(row.intentId, "UPLOAD_IDEMPOTENCY_CONFLICT") };
    if (row.receipt) return { receipt: row.receipt };
    const intent = await ctx.db.get(row.intentId);
    if (!intent || intent.issuer !== "mcp_local") throw new ConvexError({ code: "UPLOAD_UNAVAILABLE" });
    await target(
      ctx,
      args.actorUserId,
      row.profileId,
      row.mode,
      intent.placements![0] as "profile_image" | "primary_logo" | "gallery",
      row.expectedUpdatedAt,
    );
    if (row.expiresAt <= Date.now()) return { receipt: await failReservation(ctx, row, "UPLOAD_EXPIRED") };
    if (row.state === "processing")
      return {
        receipt: {
          operationId: String(row.intentId),
          operationState: "in_progress" as const,
        },
      };
    if (row.state !== "pending" || !row.processing) throw new ConvexError({ code: "UPLOAD_UNAVAILABLE" });
    await ctx.db.patch(row._id, {
      state: "processing",
      processingToken: args.processingToken,
      completionKey: args.idempotencyKey,
    });
    await ctx.db.patch(intent._id, {
      processingToken: args.processingToken,
      processingStartedAt: Date.now(),
    });
    return {
      intentId: row.intentId,
      quarantineStorageKey: intent.quarantineStorageKey!,
      storageKey: intent.storageKey,
      sourceStorageKey: intent.sourceStorageKey!,
      downloadStorageKey: intent.downloadStorageKey!,
      byteLength: row.declaredBytes,
      contentType: row.declaredType,
      sha256: row.sha256,
    };
  },
});

export async function failReservation(
  ctx: MutationCtx,
  row: Doc<"contributionUploadReservations">,
  code: string,
  workerStopped = false,
) {
  if (row.receipt) return row.receipt;
  const result = receipt(row.intentId, code);
  if (row.processing) await changeContributionCharge(ctx.db, row, 0, -1);
  await ctx.db.patch(row._id, {
    state: "failed",
    processing: false,
    ...(workerStopped ? { processingToken: undefined } : {}),
    receipt: result,
  });
  if (row.batchRevisionId) {
    const attempt = await ctx.db
      .query("contributionItemAttempts")
      .withIndex("by_revision", (q) => q.eq("revisionId", row.batchRevisionId!))
      .unique();
    if (attempt)
      await ctx.db.patch(attempt._id, {
        receipt: { ...result, operationId: String(row.batchRevisionId) },
      });
  }
  const intent = await ctx.db.get(row.intentId);
  if (workerStopped && row.processingToken !== undefined && intent?.processingToken === row.processingToken)
    await ctx.db.patch(intent._id, {
      processingToken: undefined,
      processingStartedAt: undefined,
    });
  if (intent?.targetSubmissionId) {
    const submission = await ctx.db.get(intent.targetSubmissionId);
    if (submission?.status === "upload_pending")
      await ctx.db.patch(submission._id, {
        status: "withdrawn",
        blobDeleteAfter: row.cleanupAfter,
        updatedAt: Date.now(),
      });
  }
  return result;
}

const processingArgs = {
  intentId: v.id("profileAssetUploadIntents"),
  processingToken: v.string(),
};
export const fail = internalMutation({
  args: processingArgs,
  returns: v.null(),
  handler: async (ctx, args) => {
    const row = await reservationByIntent(ctx, args.intentId);
    if (row && row.processingToken === args.processingToken)
      await failReservation(ctx, row, "UPLOAD_VALIDATION_FAILED", true);
    return null;
  },
});

export const settleSigning = internalMutation({
  args: {
    intentId: v.id("profileAssetUploadIntents"),
    signingToken: v.string(),
    succeeded: v.boolean(),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const row = await reservationByIntent(ctx, args.intentId);
    if (row?.state === "pending" && !row.receipt && row.signingToken === args.signingToken) {
      await ctx.db.patch(row._id, { signingToken: undefined });
      if (!args.succeeded) await failReservation(ctx, row, "UPLOAD_TARGET_UNAVAILABLE");
      return true;
    }
    return false;
  },
});

// Only the acquisition owner may reopen its reservation. Retained bytes and
// concurrency remain charged; a retry must acquire a fresh fence.
export const retryAcquisition = internalMutation({
  args: processingArgs,
  returns: v.null(),
  handler: async (ctx, args) => {
    const row = await reservationByIntent(ctx, args.intentId);
    if (row?.state === "processing" && !row.receipt && row.processingToken === args.processingToken) {
      await ctx.db.patch(row._id, {
        state: "pending",
        processingToken: undefined,
      });
      await ctx.db.patch(row.intentId, {
        processingToken: undefined,
        processingStartedAt: undefined,
      });
    }
    return null;
  },
});

export const complete = internalMutation({
  args: {
    ...authorityArgs,
    intentId: v.id("profileAssetUploadIntents"),
    processingToken: v.string(),
    idempotencyKey: v.string(),
    mimeType: v.string(),
    byteSize: v.number(),
    contentSha256: v.string(),
    width: v.number(),
    height: v.number(),
    sourceMimeType: v.string(),
    sourceByteSize: v.number(),
    sourceContentSha256: v.string(),
    downloadMimeType: v.string(),
    downloadByteSize: v.number(),
    downloadContentSha256: v.string(),
  },
  returns: uploadReceiptValidator,
  handler: async (ctx, args) => {
    const row = await reservation(ctx, args.intentId, args);
    if (row.completionKey && row.completionKey !== args.idempotencyKey)
      return receipt(row.intentId, "UPLOAD_IDEMPOTENCY_CONFLICT");
    if (row.receipt) return row.receipt;
    if (
      row.state !== "processing" ||
      row.processingToken !== args.processingToken ||
      row.completionKey !== args.idempotencyKey
    )
      throw new ConvexError({ code: "UPLOAD_UNAVAILABLE" });
    if (row.expiresAt <= Date.now()) return await failReservation(ctx, row, "UPLOAD_EXPIRED", true);
    const intent = (await ctx.db.get(row.intentId))!;
    await target(
      ctx,
      args.actorUserId,
      row.profileId,
      row.mode,
      intent.placements![0] as "profile_image" | "primary_logo" | "gallery",
      row.expectedUpdatedAt,
    );
    if (
      args.sourceByteSize !== row.declaredBytes ||
      args.sourceContentSha256 !== row.sha256 ||
      args.sourceMimeType !== row.declaredType
    )
      throw new ConvexError({ code: "UPLOAD_SOURCE_MISMATCH" });
    const retained = new Map<string, number>([
      [intent.quarantineStorageKey!, row.declaredBytes],
      [intent.sourceStorageKey!, validateProfileAssetByteSize(args.sourceByteSize)],
      [intent.downloadStorageKey!, validateProfileAssetByteSize(args.downloadByteSize)],
      [intent.storageKey, validateProfileAssetByteSize(args.byteSize)],
    ]);
    const bytes = [...retained.values()].reduce((a, b) => a + b, 0);
    if (bytes > row.chargedBytes) throw new ConvexError({ code: "UPLOAD_RESERVATION_EXCEEDED" });
    const {
      actorUserId: _actor,
      oauthClientId: _client,
      oauthTokenId: _token,
      emailVerified: _verified,
      emailVerificationAttestedAt: _at,
      idempotencyKey: _key,
      ...prepared
    } = args;
    const result = await finalizeProfileAssetUploadIntentUpload(ctx.db, {
      ...prepared,
      uploadToken: intent.uploadToken,
      bridgeAuthorized: true,
      now: Date.now(),
    });
    const committed = {
      operationId: String(row.intentId),
      operationState: "committed" as const,
      resourceId: String(intent.targetSubmissionId ?? result.assetIds[0]),
    };
    await changeContributionCharge(ctx.db, row, bytes - row.chargedBytes, -1);
    await ctx.db.patch(row._id, {
      state: "committed",
      chargedBytes: bytes,
      processing: false,
      processingToken: undefined,
      receipt: committed,
    });
    return committed;
  },
});
