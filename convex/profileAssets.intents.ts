import { apiWriteAuditActorKindValidator, recordApiWriteAuditEvent } from "./_apiWriteAuditEvents";
import { requireActiveBrowserSessionSubject } from "./_browserSessionAuthority";
import type { Doc } from "./_generated/dataModel";
import { internalMutation, mutation, type MutationCtx } from "./_generated/server";
import { requireUser } from "./_identity";
import { requireMcpAttributionText, requireSha256Hex } from "./_mcpWriteReceipts";
import {
  PROFILE_ASSET_UPLOAD_PROCESSING_LEASE_MS,
  PROFILE_ASSET_UPLOAD_PROCESSING_MAX_ATTEMPTS,
  assertProfileAssetIntentCapacity,
  assertProfileMediaVersion,
  createProfileAssetUploadIntentRecord,
} from "./_profileAssets";
import { userOwnsProfile } from "./_profileOwnership";
import { buildOwnedMediaInventory } from "./profileAssets.inventory";
import {
  apiOwnerAuthSubject,
  assertMcpProfileAssetIntentCapacity,
  assertProfileMediaKitEnabled,
  profileAssetAttachMetadataArgs,
  profileAssetPlacement,
  profileAssetUploadIntentArgs,
  profileAssetUploadIntentId,
  profileId,
  profileMediaDirectUploadEnabled,
  profilePath,
  rejectMcpMediaMutation,
  requestsGalleryPlacement,
  requireApiOwnedClaimedProfileBySlug,
  requireMcpOwnedClaimedProfileBySlug,
  requireOwnedAppearanceProfile,
} from "./profileAssets.policy";
import { ConvexError, v, type ObjectType } from "convex/values";
import { uploadClaimArgs, importLeaseArgs } from "./profileAssets.fields";

export const createUploadIntent = internalMutation({
  args: profileAssetUploadIntentArgs,
  handler: async (ctx, args) => {
    const { subject } = await requireActiveBrowserSessionSubject(ctx);
    const now = Date.now();

    return await createProfileAssetUploadIntentRecord(ctx.db, {
      requestedBy: subject,
      ...args,
      purpose: "owner_publish",
      now,
    });
  },
});

function uploadDetails(
  args: ObjectType<typeof profileAssetUploadIntentArgs> & ObjectType<typeof profileAssetAttachMetadataArgs>,
) {
  return {
    originalFileName: args.originalFileName,
    sourceUrl: args.sourceUrl,
    mimeType: args.mimeType,
    byteSize: args.byteSize,
    label: args.label,
    caption: args.caption,
    altText: args.altText,
    credit: args.credit,
    creditUrl: args.creditUrl,
  };
}

export const createUploadIntentForApiProfileOwner = internalMutation({
  args: {
    actorKind: apiWriteAuditActorKindValidator,
    ownerUserId: v.id("users"),
    slug: v.string(),
    ...profileAssetUploadIntentArgs,
    ...profileAssetAttachMetadataArgs,
  },
  handler: async (ctx, args) => {
    if (requestsGalleryPlacement(args.placements)) {
      assertProfileMediaKitEnabled();
    }
    const profile = await requireApiOwnedClaimedProfileBySlug(ctx, args.slug, args.ownerUserId);
    const now = Date.now();
    await assertProfileAssetIntentCapacity(ctx.db, profile._id, now);
    const intent = await createProfileAssetUploadIntentRecord(ctx.db, {
      requestedBy: apiOwnerAuthSubject(args.ownerUserId),
      targetProfileId: profile._id,
      ...uploadDetails(args),
      placements: args.placements,
      position: args.position,
      source: "owner_authored",
      purpose: "owner_publish",
      now,
    });
    await recordApiWriteAuditEvent(ctx.db, {
      action: "profile_asset_upload_intent_created",
      actorKind: args.actorKind,
      ownerUserId: args.ownerUserId,
      resourceType: "profile_asset_upload_intent",
      routeClass: "asset_upload_intent",
      targetProfileId: profile._id,
      targetIntentId: intent.intentId,
      now,
    });

    return {
      profileId: profile._id,
      slug: profile.slug,
      profileType: profile.profileType,
      profilePath: profilePath(profile),
      intentId: intent.intentId,
      uploadToken: intent.uploadToken,
      uploadUrl: `/api/v0/profile-assets/upload-intents/${intent.intentId}`,
      ...(args.sourceUrl === undefined && profileMediaDirectUploadEnabled()
        ? { directUploadUrl: `/api/v0/profile-assets/upload-intents/${intent.intentId}/direct-upload` }
        : {}),
      uploadTokenHeader: "x-vrdex-upload-token",
      expiresAt: intent.expiresAt,
    };
  },
});

export const createImportIntentForMcpOwner = internalMutation({
  args: {
    ownerUserId: v.id("users"),
    oauthClientId: v.string(),
    oauthTokenId: v.string(),
    requestId: v.string(),
    idempotencyKeyHash: v.string(),
    requestFingerprint: v.string(),
    slug: v.string(),
    expectedMediaVersion: v.string(),
    sourceUrl: v.string(),
    label: v.optional(v.string()),
    caption: v.optional(v.string()),
    altText: v.optional(v.string()),
    credit: v.optional(v.string()),
    creditUrl: v.optional(v.string()),
    placements: v.array(profileAssetPlacement),
  },
  handler: async (ctx, args) => {
    assertProfileMediaKitEnabled();
    const oauthClientId = requireMcpAttributionText(args.oauthClientId, "OAuth client id", 256);
    const idempotencyKeyHash = requireSha256Hex(args.idempotencyKeyHash, "Idempotency key hash");
    const requestFingerprint = requireSha256Hex(args.requestFingerprint, "Request fingerprint");
    const existing = await ctx.db
      .query("profileAssetUploadIntents")
      .withIndex("by_mcp_owner_client_key", (query) =>
        query
          .eq("mcpOwnerUserId", args.ownerUserId)
          .eq("mcpOauthClientId", oauthClientId)
          .eq("mcpIdempotencyKeyHash", idempotencyKeyHash),
      )
      .unique();

    if (existing !== null) {
      if (existing.mcpRequestFingerprint !== requestFingerprint) {
        throw new ConvexError({ code: "MCP_WRITE_DENIED" });
      }
      if (existing.targetProfileId === undefined) {
        throw new ConvexError({ code: "MCP_WRITE_DENIED" });
      }
      const profile = await ctx.db.get(existing.targetProfileId);

      if (
        profile === null ||
        profile.claimState === "unclaimed" ||
        !(await userOwnsProfile(ctx.db, profile._id, args.ownerUserId))
      ) {
        throw new ConvexError({ code: "MCP_WRITE_DENIED" });
      }
      if (existing.state === "consumed" && existing.mcpAssetIds !== undefined) {
        return {
          status: "completed" as const,
          assetIds: existing.mcpAssetIds,
          media: await buildOwnedMediaInventory(ctx.db, profile),
        };
      }
      if (existing.expiresAt < Date.now()) {
        return { status: "expired" as const };
      }

      return { status: "pending" as const, intentId: existing._id };
    }

    if (args.placements.length === 0) {
      rejectMcpMediaMutation("Imported profile media requires at least one placement.");
    }
    let sourceUrl: URL;
    try {
      sourceUrl = new URL(args.sourceUrl);
    } catch {
      return rejectMcpMediaMutation("Profile media source URL is invalid.");
    }
    if (sourceUrl.search || sourceUrl.hash) {
      rejectMcpMediaMutation("Profile media source URLs must not contain query parameters or fragments.");
    }

    const profile = await requireMcpOwnedClaimedProfileBySlug(ctx, args.slug, args.ownerUserId);
    await assertProfileMediaVersion(ctx.db, profile._id, args.expectedMediaVersion);
    const now = Date.now();
    await assertMcpProfileAssetIntentCapacity(ctx.db, profile._id, now);
    const intent = await createProfileAssetUploadIntentRecord(ctx.db, {
      requestedBy: apiOwnerAuthSubject(args.ownerUserId),
      targetProfileId: profile._id,
      sourceUrl: args.sourceUrl,
      label: args.label,
      caption: args.caption,
      altText: args.altText,
      credit: args.credit,
      creditUrl: args.creditUrl,
      placements: args.placements,
      source: "owner_authored",
      purpose: "owner_publish",
      now,
    });
    await ctx.db.patch(intent.intentId, {
      mcpOwnerUserId: args.ownerUserId,
      mcpOauthClientId: oauthClientId,
      mcpOauthTokenId: requireMcpAttributionText(args.oauthTokenId, "OAuth token id", 256),
      mcpRequestId: requireMcpAttributionText(args.requestId, "Request id", 256),
      mcpIdempotencyKeyHash: idempotencyKeyHash,
      mcpRequestFingerprint: requestFingerprint,
      mcpExpectedMediaVersion: args.expectedMediaVersion,
    });
    await recordApiWriteAuditEvent(ctx.db, {
      action: "profile_asset_upload_intent_created",
      actorKind: "user_delegated_oauth",
      ownerUserId: args.ownerUserId,
      oauthClientId,
      oauthTokenId: args.oauthTokenId,
      requestId: args.requestId,
      idempotencyKeyHash,
      mcpToolName: "vrdex_profile_media_manage",
      resourceType: "profile_asset_upload_intent",
      routeClass: "authenticated_mcp_write",
      targetProfileId: profile._id,
      now,
    });

    return { status: "pending" as const, intentId: intent.intentId };
  },
});

export const createUploadIntentForOwnedProfile = mutation({
  args: {
    profileId,
    replacesAssetId: v.optional(v.id("profileAssets")),
    ...profileAssetUploadIntentArgs,
    ...profileAssetAttachMetadataArgs,
  },
  handler: async (ctx, args) => {
    assertProfileMediaKitEnabled();
    const profile = await requireOwnedAppearanceProfile(ctx, args.profileId);

    if (profile.claimState === "unclaimed") {
      throw new Error("Claim this profile before adding media.");
    }

    const { user } = await requireUser(ctx);
    const now = Date.now();
    if (args.replacesAssetId !== undefined) {
      const replacedAsset = await ctx.db.get(args.replacesAssetId);
      if (replacedAsset === null || replacedAsset.profileId !== profile._id || replacedAsset.state !== "active") {
        throw new Error("The media being replaced is no longer active.");
      }
      const existingReplacement = await ctx.db
        .query("profileAssetUploadIntents")
        .withIndex("by_targetProfileId_state_expiresAt", (query) =>
          query.eq("targetProfileId", profile._id).eq("state", "pending").gt("expiresAt", now),
        )
        .filter((query) => query.eq(query.field("replacesAssetId"), args.replacesAssetId))
        .first();
      if (existingReplacement !== null) {
        throw new Error("This media already has a replacement in progress.");
      }
    }
    await assertProfileAssetIntentCapacity(ctx.db, profile._id, now, args.replacesAssetId === undefined ? 1 : 0);
    const intent = await createProfileAssetUploadIntentRecord(ctx.db, {
      requestedBy: apiOwnerAuthSubject(user._id),
      targetProfileId: profile._id,
      ...(args.replacesAssetId !== undefined ? { replacesAssetId: args.replacesAssetId } : {}),
      ...uploadDetails(args),
      placements: args.placements ?? ["gallery"],
      position: args.position,
      source: "owner_authored",
      purpose: "owner_publish",
      now,
    });

    await ctx.db.insert("profileAuditEvents", {
      profileId: profile._id,
      action: "profile_asset_upload_intent_created",
      actor: apiOwnerAuthSubject(user._id),
      sourceType: "owner",
      note: "Owner started a profile media upload.",
      createdAt: now,
    });

    return {
      ...intent,
      uploadUrl: `/api/v0/profile-assets/upload-intents/${intent.intentId}`,
      ...(args.sourceUrl === undefined && profileMediaDirectUploadEnabled()
        ? { directUploadUrl: `/api/v0/profile-assets/upload-intents/${intent.intentId}/direct-upload` }
        : {}),
      uploadTokenHeader: "x-vrdex-upload-token",
    };
  },
});

export const cancelOwnedUploadIntent = mutation({
  args: {
    intentId: profileAssetUploadIntentId,
    uploadToken: v.string(),
  },
  handler: async (ctx, args) => {
    assertProfileMediaKitEnabled();
    const { user } = await requireUser(ctx);
    const intent = await ctx.db.get(args.intentId);

    if (
      intent === null ||
      intent.issuer === "mcp_local" ||
      intent.uploadToken !== args.uploadToken ||
      intent.targetProfileId === undefined ||
      intent.state !== "pending" ||
      intent.requestedBy.issuer !== "vrdex:api" ||
      intent.requestedBy.subject !== String(user._id) ||
      !(await userOwnsProfile(ctx.db, intent.targetProfileId, user._id))
    ) {
      return false;
    }

    const now = Date.now();
    if (
      intent.processingToken !== undefined &&
      (intent.processingStartedAt === undefined ||
        intent.processingStartedAt > now - PROFILE_ASSET_UPLOAD_PROCESSING_LEASE_MS)
    ) {
      return false;
    }
    await ctx.db.patch(intent._id, {
      expiresAt: Math.min(intent.expiresAt, now - 1),
      updatedAt: now,
    });
    return true;
  },
});

async function claimProfileAssetUploadIntentForStorage(
  ctx: MutationCtx,
  intent: Doc<"profileAssetUploadIntents">,
  processingToken: string,
) {
  const now = Date.now();

  if (intent.state !== "pending" || intent.expiresAt < now) {
    return { status: "not_found" as const };
  }

  if (intent.processingToken !== undefined) {
    if (
      intent.processingStartedAt !== undefined &&
      intent.processingStartedAt <= now - PROFILE_ASSET_UPLOAD_PROCESSING_LEASE_MS
    ) {
      await ctx.db.patch(intent._id, {
        expiresAt: Math.min(intent.expiresAt, now - 1),
        updatedAt: now,
      });
      return { status: "not_found" as const };
    }
    return { status: "in_use" as const };
  }

  const processingAttempts = intent.processingAttempts ?? 0;
  if (processingAttempts >= PROFILE_ASSET_UPLOAD_PROCESSING_MAX_ATTEMPTS) {
    await ctx.db.patch(intent._id, {
      expiresAt: Math.min(intent.expiresAt, now - 1),
      updatedAt: now,
    });
    return { status: "not_found" as const };
  }

  await ctx.db.patch(intent._id, {
    processingToken,
    processingStartedAt: now,
    processingAttempts: processingAttempts + 1,
    updatedAt: now,
  });

  return {
    status: "claimed" as const,
    intentId: intent._id,
    originalFileName: intent.originalFileName,
    sourceUrl: intent.sourceUrl,
    mimeType: intent.mimeType,
    byteSize: intent.byteSize,
    storageKey: intent.storageKey,
    quarantineStorageKey: intent.quarantineStorageKey,
    sourceStorageKey: intent.sourceStorageKey,
    downloadStorageKey: intent.downloadStorageKey,
    expiresAt: intent.expiresAt,
  };
}

export const claimUploadIntentForStorage = internalMutation({
  args: uploadClaimArgs,
  handler: async (ctx, args) => {
    const intent = await ctx.db.get(args.intentId);

    if (intent === null || intent.issuer == "mcp_local" || intent.uploadToken !== args.uploadToken) {
      return { status: "not_found" as const };
    }

    return await claimProfileAssetUploadIntentForStorage(ctx, intent, args.processingToken);
  },
});

export const claimMcpImportIntentForStorage = internalMutation({
  args: importLeaseArgs,
  handler: async (ctx, args) => {
    const intent = await ctx.db.get(args.intentId);

    if (
      intent === null ||
      intent.mcpOwnerUserId === undefined ||
      intent.mcpOauthClientId === undefined ||
      intent.mcpIdempotencyKeyHash === undefined ||
      intent.sourceUrl === undefined
    ) {
      return { status: "not_found" as const };
    }

    return await claimProfileAssetUploadIntentForStorage(ctx, intent, args.processingToken);
  },
});
