import type { Doc, Id } from "./_generated/dataModel";
import type { DatabaseWriter } from "./_generated/server";
import {
  selectProfileAssetIdentity,
  type ProfileAssetAuthSubject,
  type ProfileAssetPlacement,
  type ProfileAssetUploadInput,
} from "./_profileAssets.model";
import { authSubjectsMatch } from "./_profileAssets.uploads";
import {
  assertProfileAssetCapacity,
  assetMetadataFields,
  sanitizedAssetMetadata,
  validateProfileAssetGalleryPlacements,
  validateProfileAssetPosition,
} from "./_profileAssets.validation";

type AttachInput = {
  profileId: Id<"profiles">;
  requestedBy: ProfileAssetAuthSubject;
  uploads: ProfileAssetUploadInput[];
  source: Doc<"profileAssets">["source"];
  approvedSubmissionId?: Id<"profileMediaSubmissions">;
  selectionActorUserId?: Id<"users">;
  bridgeAuthorized?: boolean;
  now: number;
};
type UploadIntent = Doc<"profileAssetUploadIntents">;

async function loadAttachableIntent(db: DatabaseWriter, input: AttachInput, upload: ProfileAssetUploadInput) {
  const intent = await db.get(upload.intentId);

  if (
    intent === null ||
    (intent.issuer === "mcp_local" && !input.bridgeAuthorized && input.approvedSubmissionId === undefined) ||
    intent.uploadToken !== upload.uploadToken
  ) {
    throw new Error("Profile media upload intent was not found.");
  }

  if (!authSubjectsMatch(intent.requestedBy, input.requestedBy)) {
    throw new Error("Profile media upload intent belongs to another user.");
  }

  const isCommunityProposal = intent.purpose === "community_proposal";
  if (
    isCommunityProposal !== (input.approvedSubmissionId !== undefined) ||
    (isCommunityProposal && intent.targetSubmissionId !== input.approvedSubmissionId)
  ) {
    throw new Error("Community-proposed media requires an approved submission.");
  }

  if (intent.state !== "uploaded" || (!isCommunityProposal && intent.expiresAt < input.now)) {
    throw new Error("Profile media upload intent is not ready to attach.");
  }
  return intent;
}

function uploadedFileFields(intent: UploadIntent) {
  return {
    storageKey: intent.storageKey,
    ...(intent.sourceStorageKey !== undefined && intent.sourceContentSha256 !== undefined
      ? { sourceStorageKey: intent.sourceStorageKey }
      : {}),
    ...(intent.downloadStorageKey !== undefined && intent.downloadContentSha256 !== undefined
      ? { downloadStorageKey: intent.downloadStorageKey }
      : {}),
    ...(intent.originalFileName !== undefined ? { originalFileName: intent.originalFileName } : {}),
    ...(intent.sourceUrl !== undefined ? { sourceUrl: intent.sourceUrl } : {}),
    mimeType: intent.mimeType,
    byteSize: intent.byteSize,
    ...(intent.sourceMimeType !== undefined ? { sourceMimeType: intent.sourceMimeType } : {}),
    ...(intent.sourceByteSize !== undefined ? { sourceByteSize: intent.sourceByteSize } : {}),
    ...(intent.sourceContentSha256 !== undefined ? { sourceContentSha256: intent.sourceContentSha256 } : {}),
    ...(intent.downloadMimeType !== undefined ? { downloadMimeType: intent.downloadMimeType } : {}),
    ...(intent.downloadByteSize !== undefined ? { downloadByteSize: intent.downloadByteSize } : {}),
    ...(intent.downloadContentSha256 !== undefined ? { downloadContentSha256: intent.downloadContentSha256 } : {}),
  };
}

async function insertUploadedAsset(
  db: DatabaseWriter,
  input: AttachInput,
  upload: ProfileAssetUploadInput,
  intent: UploadIntent,
) {
  const metadata = sanitizedAssetMetadata(upload);
  validateProfileAssetGalleryPlacements(upload.placements, metadata.label);
  return await db.insert("profileAssets", {
    ...(input.approvedSubmissionId === undefined ? {} : { sourceSubmissionId: input.approvedSubmissionId }),
    ...(input.approvedSubmissionId === undefined
      ? {}
      : {
          sourceDescription: (await db.get(input.approvedSubmissionId))?.sourceDescription,
        }),
    profileId: input.profileId,
    ...uploadedFileFields(intent),
    ...assetMetadataFields(metadata),
    ...(intent.contentSha256 !== undefined ? { contentSha256: intent.contentSha256 } : {}),
    ...(intent.width !== undefined ? { width: intent.width } : {}),
    ...(intent.height !== undefined ? { height: intent.height } : {}),
    visibility: "public",
    source: input.source,
    uploadedBy: input.requestedBy,
    uploadedAt: intent.uploadedAt ?? input.now,
    state: "active",
    updatedAt: input.now,
  });
}

export async function replaceSinglePlacement(
  db: DatabaseWriter,
  input: Pick<AttachInput, "profileId" | "now">,
  placement: ProfileAssetPlacement,
) {
  const existing = await db
    .query("profileAssetPlacements")
    .withIndex("by_profileId_placement_state_position", (query) =>
      query.eq("profileId", input.profileId).eq("placement", placement).eq("state", "active"),
    )
    .collect();
  await Promise.all(existing.map((current) => db.patch(current._id, { state: "deleted", updatedAt: input.now })));
  for (const replacedAssetId of new Set(existing.map((current) => current.assetId))) {
    const remainingPlacement = await db
      .query("profileAssetPlacements")
      .withIndex("by_assetId", (query) => query.eq("assetId", replacedAssetId))
      .filter((query) => query.eq(query.field("state"), "active"))
      .first();
    if (remainingPlacement === null) {
      const replacedAsset = await db.get(replacedAssetId);
      if (replacedAsset !== null && replacedAsset.retiredAt === undefined) {
        await db.patch(replacedAssetId, {
          state: "deleted",
          deletedAt: replacedAsset.deletedAt ?? input.now,
          retiredAt: input.now,
          updatedAt: input.now,
        });
      }
    }
  }
}

async function reservePlacementPosition(
  db: DatabaseWriter,
  input: AttachInput,
  upload: ProfileAssetUploadInput,
  placement: ProfileAssetPlacement,
) {
  let position = 0;
  const existingOrderedPlacements = await db
    .query("profileAssetPlacements")
    .withIndex("by_profileId_placement_state_position", (query) =>
      query.eq("profileId", input.profileId).eq("placement", placement).eq("state", "active"),
    )
    .collect();
  if (upload.position !== undefined) {
    const requestedPosition = validateProfileAssetPosition(upload.position)!;
    const ordered = existingOrderedPlacements.sort(
      (first, second) => first.position - second.position || String(first._id).localeCompare(String(second._id)),
    );
    position = Math.min(requestedPosition, ordered.length);
    await Promise.all(
      ordered.map((current, index) => {
        const nextPosition = index >= position ? index + 1 : index;
        return current.position === nextPosition
          ? Promise.resolve()
          : db.patch(current._id, { position: nextPosition, updatedAt: input.now });
      }),
    );
  } else {
    position = existingOrderedPlacements.reduce((next, current) => Math.max(next, current.position + 1), 0);
  }
  return position;
}

async function selectIdentity(
  db: DatabaseWriter,
  input: AttachInput,
  assetId: Id<"profileAssets">,
  placement: "profile_image" | "primary_logo",
) {
  const actor =
    input.selectionActorUserId ??
    (input.requestedBy.issuer === "vrdex:api"
      ? db.normalizeId("users", input.requestedBy.subject)
      : (
          await db
            .query("users")
            .withIndex("clerkUserId", (q) => q.eq("clerkUserId", input.requestedBy.subject))
            .unique()
        )?._id);
  await selectProfileAssetIdentity(db, {
    profileId: input.profileId,
    assetId,
    placement,
    actorUserId: actor ?? undefined,
    now: input.now,
  });
}

async function attachPlacements(
  db: DatabaseWriter,
  input: AttachInput,
  upload: ProfileAssetUploadInput,
  assetId: Id<"profileAssets">,
  seenPlacementKeys: Set<string>,
) {
  for (const placement of upload.placements) {
    if (placement === "profile_image" || placement === "primary_logo") {
      if (seenPlacementKeys.has(placement)) continue;
      seenPlacementKeys.add(placement);
      await selectIdentity(db, input, assetId, placement);
      continue;
    }
    const orderedMultiPlacement = placement === "additional_logo" || placement === "gallery";
    const key = orderedMultiPlacement ? `${placement}:${assetId}` : placement;
    if (seenPlacementKeys.has(key)) {
      continue;
    }

    seenPlacementKeys.add(key);
    if (!orderedMultiPlacement) await replaceSinglePlacement(db, input, placement);
    const position = orderedMultiPlacement ? await reservePlacementPosition(db, input, upload, placement) : 0;
    await db.insert("profileAssetPlacements", {
      profileId: input.profileId,
      assetId,
      placement,
      position,
      state: "active",
      updatedAt: input.now,
    });
  }
}

export async function consumeProfileAssetUploads(
  db: DatabaseWriter,
  input: AttachInput,
): Promise<Id<"profileAssets">[]> {
  const assetIds: Id<"profileAssets">[] = [];
  const seenPlacementKeys = new Set<string>();

  for (const upload of input.uploads) {
    const intent = await loadAttachableIntent(db, input, upload);
    const assetId = await insertUploadedAsset(db, input, upload, intent);
    await attachPlacements(db, input, upload, assetId, seenPlacementKeys);
    await db.patch(intent._id, {
      state: "consumed",
      consumedAt: input.now,
      updatedAt: input.now,
    });
    assetIds.push(assetId);
  }

  await assertProfileAssetCapacity(db, input.profileId, 0);
  return assetIds;
}
