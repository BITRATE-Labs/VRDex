import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { api, internal } from "../../convex/_generated/api";
import { ownerUpload } from "./_profileGalleryFixture";
import { claimUploadIntent, ownerPngIntent, seedOwnedProfile } from "./_profileAssetFixture";

type OwnedProfile = Awaited<ReturnType<typeof seedOwnedProfile>>;

function seedRemovedAsset(seeded: OwnedProfile, storageKey: string) {
  return seeded.t.run(async (ctx) => ctx.db.insert("profileAssets", {
    profileId: seeded.profileId,
    storageKey,
    mimeType: "image/png",
    byteSize: 128,
    ...ownerUpload(seeded.userId, Date.now()),
    state: "deleted",
    deletedAt: Date.now(),
    updatedAt: Date.now(),
  }));
}

async function finishGalleryUpload(
  seeded: OwnedProfile,
  intent: Parameters<typeof claimUploadIntent>[1],
  contentSha256: string,
) {
  const processingToken = await claimUploadIntent(seeded, intent);
  const completed = await seeded.t.mutation(internal.profileAssets.markUploadIntentUploaded, {
    intentId: intent.intentId,
    uploadToken: intent.uploadToken,
    processingToken,
    mimeType: "image/png",
    byteSize: 128,
    contentSha256,
    width: 20,
    height: 20,
  });
  const gallery = await seeded.t.run(async (ctx) => {
    return await ctx.db
      .query("profileAssetPlacements")
      .withIndex("by_profileId_placement_state_position", (query) =>
        query.eq("profileId", seeded.profileId).eq("placement", "gallery").eq("state", "active"),
      )
      .collect();
  });
  return { completed, gallery };
}

describe("profile media-kit owner management", () => {
  it("keeps owner gallery mutations disabled until the launch flag is enabled", async () => {
    const seeded = await seedOwnedProfile(0);
    const previous = process.env.VRDEX_PROFILE_MEDIA_KIT_ENABLED;
    delete process.env.VRDEX_PROFILE_MEDIA_KIT_ENABLED;

    try {
      await assert.rejects(
        seeded.t.withIdentity(seeded.ownerIdentity).mutation(api.profileAssets.createUploadIntentForOwnedProfile, {
          profileId: seeded.profileId,
          originalFileName: "disabled.png",
          mimeType: "image/png",
          byteSize: 128,
          label: "Disabled image",
          altText: "A test image.",
        }),
        /not enabled/,
      );
    } finally {
      process.env.VRDEX_PROFILE_MEDIA_KIT_ENABLED = previous ?? "true";
    }
  });

  it("enforces owner authority and the active asset quota", async () => {
    const seeded = await seedOwnedProfile(12);

    await assert.rejects(
      seeded.t.withIdentity(seeded.ownerIdentity).mutation(api.profileAssets.createUploadIntentForOwnedProfile, {
        profileId: seeded.profileId,
        originalFileName: "thirteenth.png",
        mimeType: "image/png",
        byteSize: 128,
      }),
      /up to 12/,
    );
    await assert.rejects(
      seeded.t.mutation(internal.profileAssets.createUploadIntentForApiProfileOwner, {
        actorKind: "personal_api_token",
        ownerUserId: seeded.userId,
        slug: "media-owner",
        originalFileName: "api-thirteenth.png",
        mimeType: "image/png",
        byteSize: 128,
      }),
      /up to 12/,
    );
    await assert.rejects(
      seeded.t.withIdentity(seeded.otherIdentity).mutation(api.profileAssets.updateOwnedAssetMetadata, {
        profileId: seeded.profileId,
        assetId: seeded.assetIds[0]!,
        label: "Not allowed",
      }),
      /Only the profile owner/,
    );
  });

  it("enforces quota when a removed asset is restored", async () => {
    const seeded = await seedOwnedProfile(12);
    const deletedAssetId = await seedRemovedAsset(seeded, "profile-assets/test/deleted.png");

    await assert.rejects(
      seeded.t.withIdentity(seeded.ownerIdentity).mutation(api.profileAssets.setOwnedAssetDeleted, {
        profileId: seeded.profileId,
        assetId: deletedAssetId,
        deleted: false,
      }),
      /up to 12/,
    );
  });

  it("keeps pending upload reservations ahead of restores", async () => {
    const seeded = await seedOwnedProfile(11);
    const owner = seeded.t.withIdentity(seeded.ownerIdentity);
    const deletedAssetId = await seedRemovedAsset(seeded, "profile-assets/test/reserved-restore.png");
    await owner.mutation(
      api.profileAssets.createUploadIntentForOwnedProfile,
      ownerPngIntent(seeded.profileId, "reserved.png", {
        label: "Reserved upload",
        altText: "A synthetic reserved upload.",
      }),
    );

    await assert.rejects(owner.mutation(api.profileAssets.setOwnedAssetDeleted, {
      profileId: seeded.profileId,
      assetId: deletedAssetId,
      deleted: false,
    }), /up to 12/);
  });

  it("requires a gallery title before restore", async () => {
    const seeded = await seedOwnedProfile(1);
    const owner = seeded.t.withIdentity(seeded.ownerIdentity);
    await owner.mutation(api.profileAssets.setOwnedAssetDeleted, {
      profileId: seeded.profileId,
      assetId: seeded.assetIds[0]!,
      deleted: true,
    });
    await seeded.t.run(async (ctx) => {
      await ctx.db.patch(seeded.assetIds[0]!, {
        label: "   ",
        altText: "\t",
      });
    });

    await assert.rejects(owner.mutation(api.profileAssets.setOwnedAssetDeleted, {
      profileId: seeded.profileId,
      assetId: seeded.assetIds[0]!,
      deleted: false,
    }), /title/);
  });

  it("appends a new upload after the current gallery order", async () => {
    const seeded = await seedOwnedProfile(2);
    const owner = seeded.t.withIdentity(seeded.ownerIdentity);
    await owner.mutation(api.profileAssets.reorderOwnedGallery, {
      profileId: seeded.profileId,
      assetIds: [seeded.assetIds[1]!, seeded.assetIds[0]!],
    });
    const intent = await owner.mutation(
      api.profileAssets.createUploadIntentForOwnedProfile,
      ownerPngIntent(seeded.profileId, "appended.png", {
        label: "Appended",
        altText: "An appended gallery image.",
      }),
    );
    const { completed, gallery } = await finishGalleryUpload(seeded, intent, "appended-hash");

    assert.deepEqual(
      gallery.sort((first, second) => first.position - second.position).map((item) => item.assetId),
      [seeded.assetIds[1], seeded.assetIds[0], completed.assetIds[0]],
    );
  });

  it("reindexes the gallery around an explicit upload position", async () => {
    const seeded = await seedOwnedProfile(2);
    const owner = seeded.t.withIdentity(seeded.ownerIdentity);
    const intent = await owner.mutation(api.profileAssets.createUploadIntentForOwnedProfile, {
      profileId: seeded.profileId,
      originalFileName: "inserted.png",
      mimeType: "image/png",
      byteSize: 128,
      label: "Inserted",
      altText: "An inserted gallery image.",
      position: 0,
    });
    const { completed, gallery } = await finishGalleryUpload(seeded, intent, "inserted-hash");

    assert.deepEqual(
      gallery.sort((first, second) => first.position - second.position)
        .map((item) => [item.assetId, item.position]),
      [
        [completed.assetIds[0], 0],
        [seeded.assetIds[0], 1],
        [seeded.assetIds[1], 2],
      ],
    );
  });

  it("rejects invalid gallery insertion positions at the Convex boundary", async () => {
    const seeded = await seedOwnedProfile(0);
    const owner = seeded.t.withIdentity(seeded.ownerIdentity);
    for (const position of [-1, 0.5]) {
      await assert.rejects(
        owner.mutation(api.profileAssets.createUploadIntentForOwnedProfile, {
          profileId: seeded.profileId,
          originalFileName: `invalid-${position}.png`,
          mimeType: "image/png",
          byteSize: 128,
          label: "Invalid position",
          altText: "A synthetic invalid-position image.",
          position,
        }),
        /nonnegative integer/,
      );
    }
  });

  it("rejects a stale reorder that omits a concurrently added gallery item", async () => {
    const seeded = await seedOwnedProfile(2);
    const owner = seeded.t.withIdentity(seeded.ownerIdentity);
    const concurrentAssetId = await seeded.t.run(async (ctx) => {
      const now = Date.now();
      const assetId = await ctx.db.insert("profileAssets", {
        profileId: seeded.profileId,
        storageKey: "profile-assets/test/concurrent.png",
        mimeType: "image/png",
        byteSize: 128,
        label: "Concurrent",
        altText: "A concurrently added gallery image.",
        ...ownerUpload(seeded.userId, now),
      });
      await ctx.db.insert("profileAssetPlacements", {
        profileId: seeded.profileId,
        assetId,
        placement: "gallery",
        position: 2,
        state: "active",
        updatedAt: now,
      });
      return assetId;
    });

    await assert.rejects(
      owner.mutation(api.profileAssets.reorderOwnedGallery, {
        profileId: seeded.profileId,
        assetIds: [seeded.assetIds[1]!, seeded.assetIds[0]!],
      }),
      /Gallery changed/,
    );
    const profiles = await owner.query(api.profileAssets.listOwnedMediaKitProfiles, {});
    assert.equal(profiles?.[0]?.assets.some((asset) => asset.assetId === concurrentAssetId), true);
  });

  it("requires a title and accepts optional accessibility text for a public gallery upload", async () => {
    const seeded = await seedOwnedProfile();
    const intent = await seeded.t.withIdentity(seeded.ownerIdentity).mutation(
      api.profileAssets.createUploadIntentForOwnedProfile,
      {
        profileId: seeded.profileId,
        originalFileName: "optional-alt.png",
        mimeType: "image/png",
        byteSize: 128,
        label: "Optional alt",
        placements: ["gallery", "featured"],
      },
    );
    assert.ok(intent.intentId);
    await assert.rejects(
      seeded.t.withIdentity(seeded.ownerIdentity).mutation(api.profileAssets.createUploadIntentForOwnedProfile, {
        profileId: seeded.profileId,
        originalFileName: "featured-only.png",
        mimeType: "image/png",
        byteSize: 128,
        label: "Featured only",
        altText: "A valid but featured-only test image.",
        placements: ["featured"],
      }),
      /must also be a gallery item/,
    );
  });

  it("keeps unplaced assets out of gallery and featured owner controls", async () => {
    const seeded = await seedOwnedProfile(1);
    const owner = seeded.t.withIdentity(seeded.ownerIdentity);
    const unplacedAssetId = await seeded.t.run(async (ctx) => {
      return await ctx.db.insert("profileAssets", {
        profileId: seeded.profileId,
        storageKey: "profile-assets/test/unplaced.png",
        mimeType: "image/png",
        byteSize: 128,
        label: "Unplaced",
        altText: "An unplaced test asset.",
        visibility: "public",
        source: "owner_authored",
        uploadedBy: {
          tokenIdentifier: `api:${seeded.userId}`,
          issuer: "vrdex:api",
          subject: String(seeded.userId),
        },
        uploadedAt: Date.now(),
        state: "active",
        updatedAt: Date.now(),
      });
    });

    const profiles = await owner.query(api.profileAssets.listOwnedMediaKitProfiles, {});
    assert.deepEqual(profiles?.[0]?.assets.map((asset) => asset.assetId), [...seeded.assetIds, unplacedAssetId]);
    assert.equal(profiles?.[0]?.activePublicAssetCount, 2);
    assert.equal(profiles?.[0]?.assets.find((asset) => asset.assetId === unplacedAssetId)?.gallery, false);
    assert.equal(profiles?.[0]?.assets.find((asset) => asset.assetId === unplacedAssetId)?.profileImage, false);
    assert.equal(profiles?.[0]?.assets.find((asset) => asset.assetId === unplacedAssetId)?.primaryLogo, false);
    await assert.rejects(
      owner.mutation(api.profileAssets.setOwnedFeaturedAsset, {
        profileId: seeded.profileId,
        assetId: unplacedAssetId,
      }),
      /titled public gallery item/,
    );
  });

  it("updates metadata, order, featured state, and recoverable deletion", async () => {
    const seeded = await seedOwnedProfile();
    const owner = seeded.t.withIdentity(seeded.ownerIdentity);

    await owner.mutation(api.profileAssets.updateOwnedAssetMetadata, {
      profileId: seeded.profileId,
      assetId: seeded.assetIds[0]!,
      label: "Press portrait",
      altText: "Owner standing under violet light.",
      credit: "Photo by Example",
    });
    await owner.mutation(api.profileAssets.updateOwnedAssetMetadata, {
      profileId: seeded.profileId,
      assetId: seeded.assetIds[0]!,
      label: "Press portrait",
      altText: "",
    });
    await owner.mutation(api.profileAssets.reorderOwnedGallery, {
      profileId: seeded.profileId,
      assetIds: [seeded.assetIds[1]!, seeded.assetIds[0]!],
    });
    await owner.mutation(api.profileAssets.setOwnedFeaturedAsset, {
      profileId: seeded.profileId,
      assetId: seeded.assetIds[0]!,
    });
    await owner.mutation(api.profileAssets.setOwnedAssetDeleted, {
      profileId: seeded.profileId,
      assetId: seeded.assetIds[0]!,
      deleted: true,
    });
    await owner.mutation(api.profileAssets.reorderOwnedGallery, {
      profileId: seeded.profileId,
      assetIds: [seeded.assetIds[1]!],
    });
    let profiles = await owner.query(api.profileAssets.listOwnedMediaKitProfiles, {});
    assert.deepEqual(profiles?.[0]?.assets.map((asset) => asset.assetId), [seeded.assetIds[1], seeded.assetIds[0]]);
    assert.equal(profiles?.[0]?.assets[1]?.state, "deleted");

    await owner.mutation(api.profileAssets.setOwnedAssetDeleted, {
      profileId: seeded.profileId,
      assetId: seeded.assetIds[0]!,
      deleted: false,
    });
    profiles = await owner.query(api.profileAssets.listOwnedMediaKitProfiles, {});
    assert.equal(profiles?.[0]?.assets[1]?.state, "active");
    assert.equal(profiles?.[0]?.assets[1]?.featured, true);
    assert.equal(profiles?.[0]?.assets[1]?.altText, undefined);
    const restoredGallery = await seeded.t.run(async (ctx) => {
      return await ctx.db
        .query("profileAssetPlacements")
        .withIndex("by_assetId", (query) => query.eq("assetId", seeded.assetIds[0]!))
        .collect();
    });
    assert.equal(
      restoredGallery.some((placement) => placement.placement === "gallery" && placement.state === "active"),
      true,
    );
  });
});
