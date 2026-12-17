import assert from "node:assert/strict";

import { convexTest } from "convex-test";

import { internal } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { schema } from "./_convexTestSchema";

import { newClerkUserId } from "./_clerkTestIdentity";
import { seedOwnedGallery } from "./_profileGalleryFixture";

process.env.VRDEX_PROFILE_MEDIA_KIT_ENABLED = "true";
process.env.VRDEX_PROFILE_MEDIA_DIRECT_UPLOAD_ENABLED = "true";
process.env.VRDEX_PROFILE_MEDIA_ACCESSIBILITY_GENERATION_ENABLED = "true";

const modules = {
  "../../convex/_generated/api.ts": () => import("../../convex/_generated/api"),
  "../../convex/profileAssets.ts": () => import("../../convex/profileAssets"),
  "../../convex/profiles.ts": () => import("../../convex/profiles"),
};

function verifiedIdentity(subject: string, userId: Id<"users">) {
  return { subject, emailVerified: true, issuer: "test", tokenIdentifier: `test|${userId}` };
}

export async function seedOwnedProfile(assetCount = 2) {
  const t = convexTest({ schema, modules });
  const now = Date.now();
  const seeded = await t.run(async (ctx) => {
    const clerkUserId = newClerkUserId();
    const userId = await ctx.db.insert("users", {
      clerkUserId: clerkUserId,
      email: "media-owner@example.test",
      emailVerificationTime: now,
    });
    const clerkUserId2 = newClerkUserId();
    const otherUserId = await ctx.db.insert("users", {
      clerkUserId: clerkUserId2,
      email: "media-other@example.test",
      emailVerificationTime: now,
    });
    const { profileId, assetIds } = await seedOwnedGallery(
      ctx.db, userId, now,
      { slug: "media-owner", displayName: "Media Owner", sortName: "media owner" },
      assetCount,
      (index) => ({
        storageKey: `profile-assets/test/${index}.png`,
        mimeType: "image/png",
        contentSha256: `hash-${index}`,
        altText: `Test asset ${index + 1}.`,
      }),
    );
    return {
      profileId,
      userId,
      assetIds,
      ownerIdentity: verifiedIdentity(clerkUserId, userId),
      otherIdentity: verifiedIdentity(clerkUserId2, otherUserId),
    };
  });
  return { t, ...seeded };
}

type UploadIntent = { intentId: Id<"profileAssetUploadIntents">; uploadToken: string };
type OwnedProfile = Awaited<ReturnType<typeof seedOwnedProfile>>;

export async function claimUploadIntent(
  seeded: OwnedProfile,
  intent: UploadIntent,
) {
  const processingToken = `processing-${crypto.randomUUID()}`;
  const claimed = await seeded.t.mutation(internal.profileAssets.claimUploadIntentForStorage, {
    intentId: intent.intentId,
    uploadToken: intent.uploadToken,
    processingToken,
  });
  assert.equal(claimed.status, "claimed");
  return processingToken;
}

export function completeOwnerUpload(
  seeded: OwnedProfile,
  intent: UploadIntent,
  processingToken: string,
  image: { mimeType: "image/png" | "image/webp"; byteSize: number; contentSha256: string },
) {
  return seeded.t.mutation(internal.profileAssets.markUploadIntentUploaded, {
    intentId: intent.intentId,
    uploadToken: intent.uploadToken,
    processingToken,
    ...image,
    width: 20,
    height: 20,
  });
}

export function ownerPngIntent(
  profileId: Id<"profiles">,
  originalFileName: string,
  description: { label: string; altText: string },
) {
  return { profileId, originalFileName, mimeType: "image/png" as const, byteSize: 128, ...description };
}
