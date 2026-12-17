import { internalMutation, internalQuery, query, type DatabaseReader, type DatabaseWriter } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import { finalizedMediaFields, uploadClaimArgs, importLeaseArgs } from "./profileAssets.fields";
import { finalizeProfileAssetUploadIntentUpload } from "./_profileAssets";
import {
  assertProfileMediaKitEnabled,
  profileAssetUploadIntentId,
  requestsGalleryPlacement,
} from "./profileAssets.policy";
import { ConvexError, v } from "convex/values";

export const getUploadIntentForDirectStorage = internalQuery({
  args: {
    intentId: v.string(),
    uploadToken: v.string(),
  },
  handler: async (ctx, args) => {
    const intentId = ctx.db.normalizeId("profileAssetUploadIntents", args.intentId);
    if (intentId === null) {
      return null;
    }
    const intent = await ctx.db.get(intentId);
    const now = Date.now();
    if (
      intent === null ||
      intent.issuer === "mcp_local" ||
      intent.uploadToken !== args.uploadToken ||
      intent.state !== "pending" ||
      intent.expiresAt < now ||
      intent.sourceUrl !== undefined ||
      intent.quarantineStorageKey === undefined
    ) {
      return null;
    }
    return {
      storageKey: intent.quarantineStorageKey,
      mimeType: intent.mimeType,
      byteSize: intent.byteSize,
      expiresAt: intent.expiresAt,
    };
  },
});

type UploadIntent = Doc<"profileAssetUploadIntents">;

function cleanupState(intent: UploadIntent, processingToken: string) {
  if (intent.state === "consumed") {
    return { state: intent.state };
  }
  if (intent.processingToken !== processingToken) {
    return null;
  }
  return { state: intent.state };
}

async function releasePendingLease(db: DatabaseWriter, intent: UploadIntent) {
  if (intent.state !== "pending") return false;
  await db.patch(intent._id, {
    processingToken: undefined,
    processingStartedAt: undefined,
    updatedAt: Date.now(),
  });
  return true;
}

async function hasMatchingAsset(db: DatabaseReader, intent: UploadIntent, contentSha256: string) {
  if (intent.targetProfileId === undefined || intent.state !== "pending" || intent.expiresAt < Date.now()) {
    return false;
  }

  const assets = await db
    .query("profileAssets")
    .withIndex("by_profileId", (query) => query.eq("profileId", intent.targetProfileId!))
    .collect();
  return assets.some((asset) => asset.contentSha256 === contentSha256);
}

export const getUploadIntentStateForStorageCleanup = internalQuery({
  args: uploadClaimArgs,
  handler: async (ctx, args) => {
    const intent = await ctx.db.get(args.intentId);
    if (intent === null || intent.issuer == "mcp_local" || intent.uploadToken !== args.uploadToken) {
      return null;
    }
    return cleanupState(intent, args.processingToken);
  },
});

export const releaseUploadIntentStorageClaim = internalMutation({
  args: uploadClaimArgs,
  handler: async (ctx, args) => {
    const intent = await ctx.db.get(args.intentId);
    if (
      intent === null ||
      intent.issuer === "mcp_local" ||
      intent.uploadToken !== args.uploadToken ||
      intent.processingToken !== args.processingToken
    )
      return false;
    return releasePendingLease(ctx.db, intent);
  },
});

export const markUploadIntentUploaded = internalMutation({
  args: {
    ...uploadClaimArgs,
    ...finalizedMediaFields,
  },
  handler: async (ctx, args) => {
    const intent = await ctx.db.get(args.intentId);
    if (requestsGalleryPlacement(intent?.placements) || intent?.replacesAssetId !== undefined) {
      assertProfileMediaKitEnabled();
    }
    const now = Date.now();

    return await finalizeProfileAssetUploadIntentUpload(ctx.db, { ...args, now });
  },
});

export const hasDuplicateAssetForUpload = query({
  args: {
    intentId: profileAssetUploadIntentId,
    uploadToken: v.string(),
    contentSha256: v.string(),
  },
  handler: async (ctx, args) => {
    const intent = await ctx.db.get(args.intentId);
    if (intent === null || intent.issuer === "mcp_local" || intent.uploadToken !== args.uploadToken) return false;
    return hasMatchingAsset(ctx.db, intent, args.contentSha256);
  },
});

export const hasDuplicateAssetForMcpImport = internalQuery({
  args: {
    ...importLeaseArgs,
    contentSha256: v.string(),
  },
  handler: async (ctx, args) => {
    const intent = await leasedImport(ctx.db, args);
    if (!intent) return false;
    return hasMatchingAsset(ctx.db, intent, args.contentSha256);
  },
});

export const markMcpImportIntentUploaded = internalMutation({
  args: {
    ...importLeaseArgs,
    ...finalizedMediaFields,
  },
  handler: async (ctx, args) => {
    const intent = await leasedImport(ctx.db, args);
    if (!intent) {
      throw new ConvexError("Profile media upload intent was not found.");
    }
    assertProfileMediaKitEnabled();

    try {
      return await finalizeProfileAssetUploadIntentUpload(ctx.db, {
        ...args,
        uploadToken: intent.uploadToken,
        now: Date.now(),
      });
    } catch (error) {
      if (error instanceof ConvexError) {
        const data = error.data;
        if (typeof data === "object" && data !== null && "code" in data && typeof data.code === "string") {
          throw error;
        }
      }
      throw new ConvexError({
        code: "MCP_MEDIA_INVALID",
        message: "Profile media import was rejected during finalization.",
      });
    }
  },
});

export const releaseMcpImportIntentStorageClaim = internalMutation({
  args: importLeaseArgs,
  handler: async (ctx, args) => {
    const intent = await leasedImport(ctx.db, args);
    if (!intent) return false;
    return releasePendingLease(ctx.db, intent);
  },
});

export const getMcpImportIntentStateForStorageCleanup = internalQuery({
  args: importLeaseArgs,
  handler: async (ctx, args) => {
    const intent = await ctx.db.get(args.intentId);
    if (intent === null || intent.mcpIdempotencyKeyHash === undefined) {
      return null;
    }
    return cleanupState(intent, args.processingToken);
  },
});

async function leasedImport(db: DatabaseReader, args: { intentId: UploadIntent["_id"]; processingToken: string }) {
  const intent = await db.get(args.intentId);
  return intent !== null &&
    intent.mcpIdempotencyKeyHash !== undefined &&
    intent.processingToken === args.processingToken
    ? intent
    : null;
}
