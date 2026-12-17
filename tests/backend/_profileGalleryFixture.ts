import type { Id } from "../../convex/_generated/dataModel";
import type { DatabaseWriter } from "../../convex/_generated/server";
import { activeOwner } from "./_communityRecords";

export function ownerUpload(userId: Id<"users">, now: number) {
  return {
    visibility: "public" as const,
    source: "owner_authored" as const,
    uploadedBy: { tokenIdentifier: `api:${userId}`, issuer: "vrdex:api", subject: String(userId) },
    uploadedAt: now,
    state: "active" as const,
    updatedAt: now,
  };
}

type GalleryImage = {
  storageKey: string;
  sourceStorageKey?: string;
  sourceUrl?: string;
  contentSha256: string;
  mimeType: "image/png" | "image/webp";
  altText: string;
};

export async function seedOwnedGallery(
  db: DatabaseWriter,
  userId: Id<"users">,
  now: number,
  profile: { slug: string; displayName: string; sortName: string },
  assetCount: number,
  imageAt: (index: number) => GalleryImage,
) {
  const profileId = await db.insert("profiles", {
    ...profile, aliases: [], tags: [],
    claimState: "claimed_verified",
    publicationState: "published",
    publicSurfacingState: "public",
    creationSource: "self",
    profileType: "person",
    person: { roleTags: [] },
    updatedAt: now,
  });
  await db.insert("profileOwners", activeOwner(profileId, userId, now));
  const assetIds: Id<"profileAssets">[] = [];
  for (let index = 0; index < assetCount; index += 1) {
    const assetId = await db.insert("profileAssets", {
      profileId, ...imageAt(index), byteSize: 128, label: `Asset ${index + 1}`,
      ...ownerUpload(userId, now),
    });
    assetIds.push(assetId);
    await db.insert("profileAssetPlacements", {
      profileId, assetId, placement: "gallery", position: index, state: "active", updatedAt: now,
    });
  }
  return { profileId, assetIds };
}
