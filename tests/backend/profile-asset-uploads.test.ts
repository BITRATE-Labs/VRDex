import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { api, internal } from "../../convex/_generated/api";
import {
  PROFILE_ASSET_UPLOAD_PROCESSING_LEASE_MS,
  PROFILE_ASSET_UPLOAD_PROCESSING_MAX_ATTEMPTS,
} from "../../convex/_profileAssets";
import { claimUploadIntent, ownerPngIntent, seedOwnedProfile } from "./_profileAssetFixture";

async function uploadReplacement(
  seeded: Parameters<typeof claimUploadIntent>[0],
  intent: Parameters<typeof claimUploadIntent>[1],
  contentSha256: string,
) {
  const processingToken = await claimUploadIntent(seeded, intent);
  return seeded.t.mutation(internal.profileAssets.markUploadIntentUploaded, {
    intentId: intent.intentId,
    uploadToken: intent.uploadToken,
    processingToken,
    mimeType: "image/webp",
    byteSize: 96,
    contentSha256,
    width: 20,
    height: 20,
  });
}

describe("profile media-kit owner management", () => {
  it("releases a failed owner upload reservation for an immediate retry", async () => {
    const seeded = await seedOwnedProfile(11);
    const owner = seeded.t.withIdentity(seeded.ownerIdentity);
    const intent = await owner.mutation(
      api.profileAssets.createUploadIntentForOwnedProfile,
      ownerPngIntent(seeded.profileId, "failed.png", {
        label: "Failed upload",
        altText: "A synthetic failed upload.",
      }),
    );

    assert.equal(await owner.mutation(api.profileAssets.cancelOwnedUploadIntent, {
      intentId: intent.intentId,
      uploadToken: intent.uploadToken,
    }), true);
    await owner.mutation(
      api.profileAssets.createUploadIntentForOwnedProfile,
      ownerPngIntent(seeded.profileId, "retry.png", {
        label: "Retry upload",
        altText: "A synthetic retry upload.",
      }),
    );
  });

  it("expires an upload intent after bounded processing attempts", async () => {
    const seeded = await seedOwnedProfile(0);
    const owner = seeded.t.withIdentity(seeded.ownerIdentity);
    const intent = await owner.mutation(
      api.profileAssets.createUploadIntentForOwnedProfile,
      ownerPngIntent(seeded.profileId, "bounded-attempts.png", {
        label: "Bounded attempts",
        altText: "A synthetic upload used to verify bounded processing attempts.",
      }),
    );

    for (let attempt = 0; attempt < PROFILE_ASSET_UPLOAD_PROCESSING_MAX_ATTEMPTS; attempt += 1) {
      const processingToken = `processing-${attempt}`;
      assert.equal((await seeded.t.mutation(internal.profileAssets.claimUploadIntentForStorage, {
        intentId: intent.intentId,
        uploadToken: intent.uploadToken,
        processingToken,
      })).status, "claimed");
      assert.equal(await seeded.t.mutation(internal.profileAssets.releaseUploadIntentStorageClaim, {
        intentId: intent.intentId,
        uploadToken: intent.uploadToken,
        processingToken,
      }), true);
    }

    assert.equal((await seeded.t.mutation(internal.profileAssets.claimUploadIntentForStorage, {
      intentId: intent.intentId,
      uploadToken: intent.uploadToken,
      processingToken: "processing-exhausted",
    })).status, "not_found");
    const expired = await seeded.t.run(async (ctx) => await ctx.db.get(intent.intentId));
    assert.ok(expired);
    assert.equal(expired.expiresAt < Date.now(), true);
  });

  it("atomically fences storage processing for one upload request", async () => {
    const seeded = await seedOwnedProfile(0);
    const intent = await seeded.t.withIdentity(seeded.ownerIdentity).mutation(
      api.profileAssets.createUploadIntentForOwnedProfile,
      {
        profileId: seeded.profileId,
        originalFileName: "claimed.png",
        mimeType: "image/png",
        byteSize: 128,
        label: "Claimed upload",
        altText: "A synthetic claimed upload.",
      },
    );
    const firstToken = "processing-first";
    assert.equal((await seeded.t.mutation(internal.profileAssets.claimUploadIntentForStorage, {
      intentId: intent.intentId,
      uploadToken: intent.uploadToken,
      processingToken: firstToken,
    })).status, "claimed");
    assert.equal((await seeded.t.mutation(internal.profileAssets.claimUploadIntentForStorage, {
      intentId: intent.intentId,
      uploadToken: intent.uploadToken,
      processingToken: "processing-replay",
    })).status, "in_use");
    assert.equal(await seeded.t.withIdentity(seeded.ownerIdentity).mutation(
      api.profileAssets.cancelOwnedUploadIntent,
      {
        intentId: intent.intentId,
        uploadToken: intent.uploadToken,
      },
    ), false);
    assert.deepEqual(await seeded.t.query(
      internal.profileAssets.getUploadIntentStateForStorageCleanup,
      {
        intentId: intent.intentId,
        uploadToken: intent.uploadToken,
        processingToken: firstToken,
      },
    ), { state: "pending" });
    assert.equal(await seeded.t.query(
      internal.profileAssets.getUploadIntentStateForStorageCleanup,
      {
        intentId: intent.intentId,
        uploadToken: intent.uploadToken,
        processingToken: "processing-replay",
      },
    ), null);
    assert.equal(await seeded.t.mutation(internal.profileAssets.releaseUploadIntentStorageClaim, {
      intentId: intent.intentId,
      uploadToken: intent.uploadToken,
      processingToken: firstToken,
    }), true);
    assert.equal((await seeded.t.mutation(internal.profileAssets.claimUploadIntentForStorage, {
      intentId: intent.intentId,
      uploadToken: intent.uploadToken,
      processingToken: "processing-retry",
    })).status, "claimed");
  });

  it("expires an abandoned storage claim instead of reusing its object target", async () => {
    const seeded = await seedOwnedProfile(0);
    const intent = await seeded.t.withIdentity(seeded.ownerIdentity).mutation(
      api.profileAssets.createUploadIntentForOwnedProfile,
      {
        profileId: seeded.profileId,
        originalFileName: "abandoned.png",
        mimeType: "image/png",
        byteSize: 128,
        label: "Abandoned upload",
        altText: "A synthetic abandoned upload.",
      },
    );
    assert.equal((await seeded.t.mutation(internal.profileAssets.claimUploadIntentForStorage, {
      intentId: intent.intentId,
      uploadToken: intent.uploadToken,
      processingToken: "processing-abandoned",
    })).status, "claimed");
    await seeded.t.run(async (ctx) => {
      await ctx.db.patch(intent.intentId, {
        processingStartedAt: Date.now() - PROFILE_ASSET_UPLOAD_PROCESSING_LEASE_MS - 1,
      });
    });

    assert.equal((await seeded.t.mutation(internal.profileAssets.claimUploadIntentForStorage, {
      intentId: intent.intentId,
      uploadToken: intent.uploadToken,
      processingToken: "processing-new",
    })).status, "not_found");
    const expired = await seeded.t.run(async (ctx) => await ctx.db.get(intent.intentId));
    assert.ok(expired);
    assert.equal(expired.processingToken, "processing-abandoned");
    assert.equal(expired.expiresAt < Date.now(), true);

    const cancellable = await seeded.t.withIdentity(seeded.ownerIdentity).mutation(
      api.profileAssets.createUploadIntentForOwnedProfile,
      {
        profileId: seeded.profileId,
        originalFileName: "abandoned-cancel.png",
        mimeType: "image/png",
        byteSize: 128,
        label: "Abandoned cancel upload",
        altText: "A second synthetic abandoned upload.",
      },
    );
    assert.equal((await seeded.t.mutation(internal.profileAssets.claimUploadIntentForStorage, {
      intentId: cancellable.intentId,
      uploadToken: cancellable.uploadToken,
      processingToken: "processing-cancellable",
    })).status, "claimed");
    await seeded.t.run(async (ctx) => {
      await ctx.db.patch(cancellable.intentId, {
        processingStartedAt: Date.now() - PROFILE_ASSET_UPLOAD_PROCESSING_LEASE_MS - 1,
      });
    });
    assert.equal(await seeded.t.withIdentity(seeded.ownerIdentity).mutation(
      api.profileAssets.cancelOwnedUploadIntent,
      {
        intentId: cancellable.intentId,
        uploadToken: cancellable.uploadToken,
      },
    ), true);
  });

  it("refuses legacy completion when a matching asset was deleted", async () => {
    const seeded = await seedOwnedProfile(1);
    await seeded.t.run(ctx => ctx.db.patch(seeded.assetIds[0]!, { state: "deleted", deletedAt: Date.now() }));
    const intent = await seeded.t.withIdentity(seeded.ownerIdentity).mutation(api.profileAssets.createUploadIntentForOwnedProfile, {
      profileId: seeded.profileId, originalFileName: "deleted-duplicate.png", mimeType: "image/png", byteSize: 128, label: "Duplicate", altText: "Duplicate image.",
    });
    const processingToken = await claimUploadIntent(seeded, intent);
    await assert.rejects(seeded.t.mutation(internal.profileAssets.markUploadIntentUploaded, {
      intentId: intent.intentId, uploadToken: intent.uploadToken, processingToken,
      mimeType: "image/png", byteSize: 128, contentSha256: "hash-0", width: 20, height: 20,
    }), /This image already exists/);
    assert.equal((await seeded.t.run(ctx => ctx.db.get(intent.intentId)))?.state, "pending");
  });

  it("rechecks duplicate content and replaces singleton featured placement during completion", async () => {
    const seeded = await seedOwnedProfile(2);
    const owner = seeded.t.withIdentity(seeded.ownerIdentity);
    await owner.mutation(api.profileAssets.setOwnedFeaturedAsset, {
      profileId: seeded.profileId,
      assetId: seeded.assetIds[0]!,
    });

    const duplicateIntent = await owner.mutation(
      api.profileAssets.createUploadIntentForOwnedProfile,
      ownerPngIntent(seeded.profileId, "duplicate.png", {
        label: "Duplicate",
        altText: "Duplicate image.",
      }),
    );
    const duplicateProcessingToken = await claimUploadIntent(seeded, duplicateIntent);
    await assert.rejects(
      seeded.t.mutation(internal.profileAssets.markUploadIntentUploaded, {
        intentId: duplicateIntent.intentId,
        uploadToken: duplicateIntent.uploadToken,
        processingToken: duplicateProcessingToken,
        mimeType: "image/png",
        byteSize: 128,
        contentSha256: "hash-0",
        width: 20,
        height: 20,
      }),
      /already exists/,
    );

    const featuredIntent = await owner.mutation(api.profileAssets.createUploadIntentForOwnedProfile, {
      profileId: seeded.profileId,
      originalFileName: "new-featured.png",
      mimeType: "image/png",
      byteSize: 128,
      label: "New featured",
      altText: "New featured image.",
      placements: ["gallery", "featured"],
    });
    const featuredProcessingToken = await claimUploadIntent(seeded, featuredIntent);
    const completed = await seeded.t.mutation(internal.profileAssets.markUploadIntentUploaded, {
      intentId: featuredIntent.intentId,
      uploadToken: featuredIntent.uploadToken,
      processingToken: featuredProcessingToken,
      mimeType: "image/png",
      byteSize: 128,
      contentSha256: "new-featured-hash",
      width: 20,
      height: 20,
    });
    const activeFeatured = await seeded.t.run(async (ctx) => {
      return await ctx.db
        .query("profileAssetPlacements")
        .withIndex("by_profileId_placement_state_position", (query) =>
          query.eq("profileId", seeded.profileId).eq("placement", "featured").eq("state", "active"),
        )
        .collect();
    });
    assert.equal(completed.assetIds.length, 1);
    assert.equal(activeFeatured.length, 1);
    assert.equal(activeFeatured[0]?.assetId, completed.assetIds[0]);
  });

  it("treats malformed direct-upload intent IDs as missing", async () => {
    const seeded = await seedOwnedProfile(0);
    assert.equal(await seeded.t.query(internal.profileAssets.getUploadIntentForDirectStorage, {
      intentId: "not-a-convex-id",
      uploadToken: "synthetic-token",
    }), null);
  });

  it("replaces an asset atomically at the active asset quota", async () => {
    const seeded = await seedOwnedProfile(12);
    const owner = seeded.t.withIdentity(seeded.ownerIdentity);
    await owner.mutation(api.profileAssets.setOwnedFeaturedAsset, {
      profileId: seeded.profileId,
      assetId: seeded.assetIds[0]!,
    });
    const intent = await owner.mutation(api.profileAssets.createUploadIntentForOwnedProfile, {
      profileId: seeded.profileId,
      replacesAssetId: seeded.assetIds[0]!,
      originalFileName: "replacement.png",
      mimeType: "image/png",
      byteSize: 128,
      label: "Asset 1",
      altText: "Replacement asset.",
      placements: [],
    });
    await owner.mutation(api.profileAssets.updateOwnedAssetMetadata, {
      profileId: seeded.profileId,
      assetId: seeded.assetIds[0]!,
      label: "Current title",
      caption: "Current caption",
      altText: "Current description.",
      credit: "Current credit",
      creditUrl: "https://example.com/current-credit",
    });
    const completed = await uploadReplacement(seeded, intent, "replacement-hash");
    const state = await seeded.t.run(async (ctx) => {
      const assets = await ctx.db
        .query("profileAssets")
        .withIndex("by_profileId", (query) => query.eq("profileId", seeded.profileId))
        .collect();
      const gallery = await ctx.db
        .query("profileAssetPlacements")
        .withIndex("by_profileId_placement_state_position", (query) =>
          query.eq("profileId", seeded.profileId).eq("placement", "gallery").eq("state", "active"),
        )
        .collect();
      const featured = await ctx.db
        .query("profileAssetPlacements")
        .withIndex("by_profileId_placement_state_position", (query) =>
          query.eq("profileId", seeded.profileId).eq("placement", "featured").eq("state", "active"),
        )
        .collect();
      return { assets, featured, gallery };
    });
    const replacementId = completed.assetIds[0]!;
    assert.equal(state.assets.filter((asset) => asset.state === "active").length, 12);
    assert.equal(state.assets.find((asset) => asset._id === seeded.assetIds[0])?.state, "deleted");
    const replacement = state.assets.find((asset) => asset._id === replacementId);
    assert.equal(replacement?.label, "Current title");
    assert.equal(replacement?.caption, "Current caption");
    assert.equal(replacement?.altText, "Current description.");
    assert.equal(replacement?.credit, "Current credit");
    assert.equal(replacement?.creditUrl, "https://example.com/current-credit");
    assert.equal(state.gallery.find((placement) => placement.position === 0)?.assetId, replacementId);
    assert.equal(state.featured[0]?.assetId, replacementId);
  });

  it("uses entered metadata when replacing explicitly placed identity media", async () => {
    const seeded = await seedOwnedProfile(12);
    const owner = seeded.t.withIdentity(seeded.ownerIdentity);
    await seeded.t.run(async (ctx) => {
      const placement = await ctx.db
        .query("profileAssetPlacements")
        .withIndex("by_assetId", (query) => query.eq("assetId", seeded.assetIds[0]!))
        .unique();
      assert.notEqual(placement, null);
      await ctx.db.patch(placement!._id, { placement: "profile_image" });
    });
    const intent = await owner.mutation(api.profileAssets.createUploadIntentForOwnedProfile, {
      profileId: seeded.profileId,
      replacesAssetId: seeded.assetIds[0]!,
      originalFileName: "new-profile-image.png",
      mimeType: "image/png",
      byteSize: 128,
      label: "New profile image",
      caption: "New caption",
      altText: "New profile image description.",
      credit: "New credit",
      creditUrl: "https://example.com/new-credit",
      placements: ["profile_image"],
    });
    await owner.mutation(api.profileAssets.updateOwnedAssetMetadata, {
      profileId: seeded.profileId,
      assetId: seeded.assetIds[0]!,
      label: "Old title",
      caption: "Old caption",
      altText: "Old description.",
      credit: "Old credit",
      creditUrl: "https://example.com/old-credit",
    });
    const completed = await uploadReplacement(seeded, intent, "identity-replacement-hash");
    const replacement = await seeded.t.run(async (ctx) => ctx.db.get(completed.assetIds[0]!));
    assert.equal(replacement?.label, "New profile image");
    assert.equal(replacement?.caption, "New caption");
    assert.equal(replacement?.altText, "New profile image description.");
    assert.equal(replacement?.credit, "New credit");
    assert.equal(replacement?.creditUrl, "https://example.com/new-credit");
  });

  it("rechecks the media-kit kill switch before finalizing a replacement", async () => {
    const seeded = await seedOwnedProfile(1);
    const owner = seeded.t.withIdentity(seeded.ownerIdentity);
    const intent = await owner.mutation(api.profileAssets.createUploadIntentForOwnedProfile, {
      profileId: seeded.profileId,
      replacesAssetId: seeded.assetIds[0]!,
      originalFileName: "disabled-replacement.png",
      mimeType: "image/png",
      byteSize: 128,
      label: "Replacement",
      placements: [],
    });
    const processingToken = await claimUploadIntent(seeded, intent);
    const previous = process.env.VRDEX_PROFILE_MEDIA_KIT_ENABLED;
    delete process.env.VRDEX_PROFILE_MEDIA_KIT_ENABLED;

    try {
      await assert.rejects(
        seeded.t.mutation(internal.profileAssets.markUploadIntentUploaded, {
          intentId: intent.intentId,
          uploadToken: intent.uploadToken,
          processingToken,
          mimeType: "image/webp",
          byteSize: 96,
          contentSha256: "disabled-replacement-hash",
          width: 20,
          height: 20,
        }),
        /not enabled/,
      );
    } finally {
      process.env.VRDEX_PROFILE_MEDIA_KIT_ENABLED = previous ?? "true";
    }
    const original = await seeded.t.run((ctx) => ctx.db.get(seeded.assetIds[0]!));
    assert.equal(original?.state, "active");
  });

  it("keeps the original active when replacement completion fails", async () => {
    const seeded = await seedOwnedProfile(12);
    const owner = seeded.t.withIdentity(seeded.ownerIdentity);
    const intent = await owner.mutation(api.profileAssets.createUploadIntentForOwnedProfile, {
      profileId: seeded.profileId,
      replacesAssetId: seeded.assetIds[0]!,
      originalFileName: "duplicate-replacement.png",
      mimeType: "image/png",
      byteSize: 128,
      label: "Asset 1",
      placements: [],
    });
    const processingToken = await claimUploadIntent(seeded, intent);
    await assert.rejects(
      seeded.t.mutation(internal.profileAssets.markUploadIntentUploaded, {
        intentId: intent.intentId,
        uploadToken: intent.uploadToken,
        processingToken,
        mimeType: "image/webp",
        byteSize: 96,
        contentSha256: "hash-1",
        width: 20,
        height: 20,
      }),
      /already exists/,
    );
    const original = await seeded.t.run((ctx) => ctx.db.get(seeded.assetIds[0]!));
    assert.equal(original?.state, "active");
  });
});
