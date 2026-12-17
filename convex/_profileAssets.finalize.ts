import { recordApiWriteAuditEvent } from "./_apiWriteAuditEvents";
import { assertCapacityNotRevoked, settleLegacyContribution } from "./_contributionCapacity";
import type { Doc, Id } from "./_generated/dataModel";
import type { DatabaseWriter } from "./_generated/server";
import { consumeProfileAssetUploads } from "./_profileAssets.consume";
import {
  PROFILE_MEDIA_SUBMISSION_RETENTION_MS,
  assertProfileMediaVersion,
  type ProfileAssetPlacement,
} from "./_profileAssets.model";
import {
  assetMetadataFields,
  normalizeProfileAssetMimeType,
  validateProfileAssetByteSize,
  type AssetMetadata,
} from "./_profileAssets.validation";
import { userOwnsProfile } from "./_profileOwnership";
import { ConvexError } from "convex/values";

type FinalizeInput = {
  intentId: Id<"profileAssetUploadIntents">;
  uploadToken: string;
  bridgeAuthorized?: boolean;
  processingToken: string;
  mimeType: string;
  byteSize: number;
  sourceMimeType?: string;
  sourceByteSize?: number;
  sourceContentSha256?: string;
  downloadMimeType?: string;
  downloadByteSize?: number;
  downloadContentSha256?: string;
  contentSha256?: string;
  width?: number;
  height?: number;
  now: number;
};
type UploadIntent = Doc<"profileAssetUploadIntents">;

async function pendingUpload(db: DatabaseWriter, input: FinalizeInput) {
  const intent = await db.get(input.intentId);

  if (
    intent === null ||
    (intent.issuer === "mcp_local" && !input.bridgeAuthorized) ||
    intent.uploadToken !== input.uploadToken ||
    intent.processingToken !== input.processingToken
  ) {
    throw new ConvexError("Profile media upload intent was not found.");
  }

  if (intent.state !== "pending" || intent.expiresAt < input.now) {
    throw new ConvexError("Profile media upload intent is no longer pending.");
  }
  return intent;
}

async function assertProposalAvailable(db: DatabaseWriter, intent: UploadIntent) {
  if (process.env.VRDEX_CONTRIBUTION_INTAKE_PAUSED === "true") throw new Error("CONTRIBUTION_INTAKE_PAUSED");
  const contribution = intent.targetSubmissionId ? await db.get(intent.targetSubmissionId) : null;
  const profile = contribution ? await db.get(contribution.profileId) : null;
  if (
    !contribution ||
    !profile ||
    intent.targetProfileId !== profile._id ||
    profile.claimState !== "unclaimed" ||
    profile.publicationState !== "published" ||
    profile.publicSurfacingState !== "public"
  )
    throw new ConvexError({ code: "MEDIA_RESOURCE_UNAVAILABLE", message: "Media contribution unavailable." });
  await assertCapacityNotRevoked(db, contribution.submitterUserId, contribution.createdAt);
}

async function assertOwnerUpload(db: DatabaseWriter, intent: UploadIntent) {
  if (intent.targetProfileId !== undefined && intent.purpose !== "community_proposal") {
    const profile = await db.get(intent.targetProfileId);
    if (
      intent.requestedBy.issuer !== "vrdex:api" ||
      profile === null ||
      profile.claimState === "unclaimed" ||
      !(await userOwnsProfile(db, intent.targetProfileId, intent.requestedBy.subject as Id<"users">))
    ) {
      throw new ConvexError("You do not have permission to update this profile.");
    }
  }
}

async function rejectExistingAsset(db: DatabaseWriter, intent: UploadIntent, input: FinalizeInput) {
  if (intent.targetProfileId !== undefined && input.contentSha256 !== undefined) {
    const existingAsset = await db
      .query("profileAssets")
      .withIndex("by_profileId_contentSha256_state", (query) =>
        query.eq("profileId", intent.targetProfileId!).eq("contentSha256", input.contentSha256!),
      )
      .first();
    if (existingAsset !== null) {
      throw new ConvexError("This image already exists in the profile media kit.");
    }
  }
}

async function markUploaded(db: DatabaseWriter, intent: UploadIntent, input: FinalizeInput) {
  await db.patch(intent._id, {
    mimeType: normalizeProfileAssetMimeType(input.mimeType),
    byteSize: validateProfileAssetByteSize(input.byteSize),
    ...(input.sourceMimeType !== undefined
      ? { sourceMimeType: normalizeProfileAssetMimeType(input.sourceMimeType) }
      : {}),
    ...(input.sourceByteSize !== undefined
      ? { sourceByteSize: validateProfileAssetByteSize(input.sourceByteSize) }
      : {}),
    ...(input.sourceContentSha256 !== undefined ? { sourceContentSha256: input.sourceContentSha256 } : {}),
    ...(input.downloadMimeType !== undefined
      ? { downloadMimeType: normalizeProfileAssetMimeType(input.downloadMimeType) }
      : {}),
    ...(input.downloadByteSize !== undefined
      ? { downloadByteSize: validateProfileAssetByteSize(input.downloadByteSize) }
      : {}),
    ...(input.downloadContentSha256 !== undefined ? { downloadContentSha256: input.downloadContentSha256 } : {}),
    ...(input.contentSha256 !== undefined ? { contentSha256: input.contentSha256 } : {}),
    ...(input.width !== undefined ? { width: input.width } : {}),
    ...(input.height !== undefined ? { height: input.height } : {}),
    state: "uploaded",
    processingToken: undefined,
    processingStartedAt: undefined,
    uploadedAt: input.now,
    updatedAt: input.now,
  });
}

async function rejectDuplicateProposal(
  db: DatabaseWriter,
  submission: Doc<"profileMediaSubmissions">,
  input: FinalizeInput,
) {
  if (input.contentSha256 !== undefined) {
    const matchingSubmissions = await Promise.all(
      (["submitted", "under_review", "approved"] as const).map((status) =>
        db
          .query("profileMediaSubmissions")
          .withIndex("by_profileId_contentSha256_status", (query) =>
            query.eq("profileId", submission.profileId).eq("contentSha256", input.contentSha256).eq("status", status),
          )
          .first(),
      ),
    );
    if (matchingSubmissions.some((candidate) => candidate !== null)) {
      throw new ConvexError("This image was already proposed for the profile.");
    }
  }
}

async function finalizeProposal(db: DatabaseWriter, intent: UploadIntent, input: FinalizeInput) {
  if (intent.targetSubmissionId === undefined || intent.targetProfileId === undefined) {
    throw new ConvexError("Community proposal upload target is invalid.");
  }
  const submission = await db.get(intent.targetSubmissionId);
  if (
    submission === null ||
    submission.profileId !== intent.targetProfileId ||
    submission.uploadIntentId !== intent._id ||
    submission.status !== "upload_pending"
  ) {
    throw new ConvexError("Community proposal is no longer accepting this upload.");
  }
  await rejectDuplicateProposal(db, submission, input);
  await settleLegacyContribution(db, intent, input);
  if (
    submission.requestKind !== "identity_placement" &&
    (submission.requestKind !== "kit_asset" || submission.requestedPlacement !== "gallery")
  ) {
    await db.patch(submission._id, {
      requestKind: "kit_asset",
      requestedPlacement: "gallery",
      reviewRevision: (submission.reviewRevision ?? 0) + 1,
    });
    await db.patch(intent._id, {
      placements: ["gallery"],
      ...(intent.sourceUrl === undefined ? { sourceUrl: submission.sourceUrl } : {}),
    });
  }
  await db.patch(submission._id, {
    status: "submitted",
    ...(input.contentSha256 !== undefined ? { contentSha256: input.contentSha256 } : {}),
    expiresAt: input.now + PROFILE_MEDIA_SUBMISSION_RETENTION_MS,
    updatedAt: input.now,
  });
  return { ok: true as const, assetIds: [] as Id<"profileAssets">[] };
}

async function retireReplacement(db: DatabaseWriter, intent: UploadIntent, input: FinalizeInput) {
  let replacementPlacements: ProfileAssetPlacement[] | undefined;
  let replacementPosition: number | undefined;
  let replacementMetadata: AssetMetadata | undefined;
  if (intent.replacesAssetId !== undefined) {
    const replacedAsset = await db.get(intent.replacesAssetId);
    if (
      replacedAsset === null ||
      replacedAsset.profileId !== intent.targetProfileId ||
      replacedAsset.state !== "active"
    ) {
      throw new ConvexError("The media being replaced is no longer active.");
    }
    const placements = await db
      .query("profileAssetPlacements")
      .withIndex("by_assetId", (query) => query.eq("assetId", replacedAsset._id))
      .collect();
    const activePlacements = placements.filter((placement) => placement.state === "active");
    replacementMetadata = {
      label: replacedAsset.label,
      caption: replacedAsset.caption,
      altText: replacedAsset.altText,
      credit: replacedAsset.credit,
      creditUrl: replacedAsset.creditUrl,
    };
    replacementPlacements = activePlacements.map((placement) => placement.placement);
    replacementPosition = activePlacements.find((placement) => placement.placement === "gallery")?.position;
    await Promise.all(
      activePlacements.map((placement) => db.patch(placement._id, { state: "deleted", updatedAt: input.now })),
    );
    await db.patch(replacedAsset._id, {
      state: "deleted",
      deletedAt: input.now,
      retiredAt: input.now,
      updatedAt: input.now,
    });
  }
  return { replacementPlacements, replacementPosition, replacementMetadata };
}

async function attachOwnerUpload(
  db: DatabaseWriter,
  intent: UploadIntent,
  profileId: Id<"profiles">,
  input: FinalizeInput,
) {
  const { replacementPlacements, replacementPosition, replacementMetadata } = await retireReplacement(
    db,
    intent,
    input,
  );
  const preserveCurrentReplacementMetadata =
    intent.replacesAssetId !== undefined && (intent.placements?.length ?? 0) === 0;
  const uploadMetadata = preserveCurrentReplacementMetadata ? (replacementMetadata ?? intent) : intent;
  return await consumeProfileAssetUploads(db, {
    profileId,
    bridgeAuthorized: input.bridgeAuthorized,
    requestedBy: intent.requestedBy,
    uploads: [
      {
        intentId: intent._id,
        uploadToken: input.uploadToken,
        ...assetMetadataFields(uploadMetadata),
        placements: replacementPlacements ?? intent.placements ?? [],
        ...((replacementPosition ?? intent.position) !== undefined
          ? { position: replacementPosition ?? intent.position }
          : {}),
      },
    ],
    source: intent.source ?? "owner_authored",
    now: input.now,
  });
}

async function recordOwnerUpload(
  db: DatabaseWriter,
  intent: UploadIntent,
  profileId: Id<"profiles">,
  input: FinalizeInput,
  assetIds: Id<"profileAssets">[],
) {
  if (intent.mcpIdempotencyKeyHash !== undefined) {
    await db.patch(intent._id, { mcpAssetIds: assetIds });
  }
  await db.insert("profileAuditEvents", {
    profileId: profileId,
    action: "api_profile_asset_uploaded",
    actor: intent.requestedBy,
    sourceType: "owner",
    note:
      intent.mcpIdempotencyKeyHash === undefined
        ? "Public API profile asset upload intent consumed."
        : "Hosted MCP profile media import completed.",
    createdAt: input.now,
  });

  if (intent.requestedBy.issuer === "vrdex:api") {
    await recordCompletedUpload(db, intent, profileId, input, assetIds);
  }
}

export async function finalizeProfileAssetUploadIntentUpload(db: DatabaseWriter, input: FinalizeInput) {
  const intent = await pendingUpload(db, input);
  if (intent.purpose === "community_proposal") await assertProposalAvailable(db, intent);
  else await assertOwnerUpload(db, intent);
  await rejectExistingAsset(db, intent, input);
  await markUploaded(db, intent, input);
  if (intent.purpose === "community_proposal") return await finalizeProposal(db, intent, input);
  if (intent.targetProfileId === undefined) {
    return { ok: true as const, assetIds: [] as Id<"profileAssets">[] };
  }

  if (intent.mcpExpectedMediaVersion !== undefined) {
    await assertProfileMediaVersion(db, intent.targetProfileId, intent.mcpExpectedMediaVersion);
  }
  const assetIds = await attachOwnerUpload(db, intent, intent.targetProfileId, input);
  if (assetIds.length) await recordOwnerUpload(db, intent, intent.targetProfileId, input, assetIds);
  return { ok: true as const, assetIds };
}

async function recordCompletedUpload(
  db: DatabaseWriter,
  intent: UploadIntent,
  profileId: Id<"profiles">,
  input: FinalizeInput,
  assetIds: Id<"profileAssets">[],
) {
  await recordApiWriteAuditEvent(db, {
    action: "profile_asset_upload_completed",
    actorKind: intent.mcpIdempotencyKeyHash === undefined ? "upload_token" : "user_delegated_oauth",
    resourceType: "profile_asset",
    routeClass: intent.mcpIdempotencyKeyHash === undefined ? "asset_upload_intent" : "authenticated_mcp_write",
    targetProfileId: profileId,
    ...(intent.mcpIdempotencyKeyHash === undefined ? { targetIntentId: intent._id } : {}),
    assetIds,
    ...(intent.mcpOwnerUserId === undefined ? {} : { ownerUserId: intent.mcpOwnerUserId }),
    ...(intent.mcpOauthClientId === undefined ? {} : { oauthClientId: intent.mcpOauthClientId }),
    ...(intent.mcpOauthTokenId === undefined ? {} : { oauthTokenId: intent.mcpOauthTokenId }),
    ...(intent.mcpRequestId === undefined ? {} : { requestId: intent.mcpRequestId }),
    ...(intent.mcpIdempotencyKeyHash === undefined
      ? {}
      : {
          idempotencyKeyHash: intent.mcpIdempotencyKeyHash,
          mcpToolName: "vrdex_profile_media_manage" as const,
        }),
    now: input.now,
  });
}
