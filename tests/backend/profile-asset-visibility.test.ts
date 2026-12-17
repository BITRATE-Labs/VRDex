import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import type { DatabaseWriter } from "../../convex/_generated/server";
import { seedOwnedProfile } from "./_profileAssetFixture";
import { ownerUpload } from "./_profileGalleryFixture";

async function changePlacement(
  db: DatabaseWriter,
  assetId: Id<"profileAssets">,
  placement: "profile_image" | "primary_logo",
) {
  const existing = await db.query("profileAssetPlacements")
    .withIndex("by_assetId", (query) => query.eq("assetId", assetId))
    .unique();
  assert.notEqual(existing, null);
  await db.patch(existing!._id, { placement });
}

describe("profile media-kit owner management", () => {
  it("authorizes owner previews without requiring public profile visibility", async () => {
    const seeded = await seedOwnedProfile(1);
    await seeded.t.run(async (ctx) => {
      await ctx.db.patch(seeded.profileId, {
        publicSurfacingState: "suppressed",
      });
      await ctx.db.patch(seeded.assetIds[0]!, { visibility: "private" });
    });

    const ownerAsset = await seeded.t.withIdentity(seeded.ownerIdentity).query(
      api.profileAssets.getOwnedAssetForStorage,
      { profileId: seeded.profileId, assetId: seeded.assetIds[0]! },
    );
    const otherAsset = await seeded.t.withIdentity(seeded.otherIdentity).query(
      api.profileAssets.getOwnedAssetForStorage,
      { profileId: seeded.profileId, assetId: seeded.assetIds[0]! },
    );

    assert.equal(ownerAsset?.storageKey, "profile-assets/test/0.png");
    assert.equal("sourceStorageKey" in (ownerAsset ?? {}), false);
    assert.equal("sourceMimeType" in (ownerAsset ?? {}), false);
    assert.equal("sourceByteSize" in (ownerAsset ?? {}), false);
    assert.equal(otherAsset, null);
  });

  it("blocks direct public asset URLs when every placement is private", async () => {
    const seeded = await seedOwnedProfile(1);
    const assetId = seeded.assetIds[0]!;
    const publicAsset = () => seeded.t.query(api.profileAssets.getPublicAssetForStorage, {
      slug: "media-owner", assetId,
    });

    await seeded.t.run(async (ctx) => {
      await ctx.db.patch(seeded.profileId, {
        fieldVisibility: { mediaKit: "private" },
      });
    });
    assert.equal(
      await publicAsset(),
      null,
    );

    await seeded.t.run(async (ctx) => {
      await ctx.db.patch(seeded.profileId, {
        fieldVisibility: { mediaKit: "unlisted" },
      });
    });
    assert.notEqual(
      await publicAsset(),
      null,
    );

    await seeded.t.run(async (ctx) => {
      await changePlacement(ctx.db, assetId, "profile_image");
      await ctx.db.patch(seeded.profileId, {
        fieldVisibility: { avatarImageUrl: "public", mediaKit: "private" },
      });
    });
    assert.notEqual(
      await publicAsset(),
      null,
    );

    await seeded.t.run(async (ctx) => {
      await ctx.db.patch(seeded.profileId, {
        fieldVisibility: { avatarImageUrl: "private", mediaKit: "private" },
      });
    });
    assert.equal(
      await publicAsset(),
      null,
    );
  });

  it("keeps unlisted managed media on the profile page and out of share cards", async () => {
    const seeded = await seedOwnedProfile(1);
    const assetId = seeded.assetIds[0]!;

    await seeded.t.run(async (ctx) => {
      await changePlacement(ctx.db, assetId, "primary_logo");
      await ctx.db.patch(seeded.profileId, {
        fieldVisibility: { mediaKit: "unlisted" },
      });
    });

    const publicProfile = await seeded.t.query(api.profiles.getPublicBySlug, {
      slug: "media-owner",
      includeShareCard: true,
      includeTelemetry: false,
    });
    assert.equal(publicProfile?.mediaKit.primaryLogo?.assetId, assetId);
    assert.equal(publicProfile?.shareCard?.avatarImageUrl, undefined);

    const shareCard = await seeded.t.query(api.profiles.getPublicShareCardBySlug, {
      slug: "media-owner",
    });
    assert.equal(shareCard?.entityType, "profile");
    assert.equal(shareCard?.profile?.avatarImageUrl, undefined);
    const ownedProfiles = await seeded.t.withIdentity(seeded.ownerIdentity).query(
      api.profileAssets.listOwnedMediaKitProfiles,
      {},
    );
    assert.equal(ownedProfiles?.[0]?.assets[0]?.primaryLogo, true);
    assert.equal(ownedProfiles?.[0]?.assets[0]?.profileImage, false);
  });

  it("uses a managed primary logo as a community profile identity", async () => {
    const seeded = await seedOwnedProfile(0);
    const { assetId, profileId } = await seeded.t.run(async (ctx) => {
      const now = Date.now();
      const profileId = await ctx.db.insert("profiles", {
        profileType: "community",
        slug: "managed-community",
        displayName: "Managed Community",
        sortName: "managed community",
        aliases: [],
        tags: [],
        community: { categoryTags: [] },
        avatarImageUrl: "https://legacy.example.test/community.png",
        claimState: "claimed_verified",
        publicationState: "published",
        publicSurfacingState: "public",
        creationSource: "self",
        updatedAt: now,
      });
      const createdAssetId = await ctx.db.insert("profileAssets", {
        profileId,
        storageKey: "profile-assets/test/community-logo.png",
        mimeType: "image/png",
        byteSize: 128,
        label: "Managed community logo",
        ...ownerUpload(seeded.userId, now),
      });
      await ctx.db.insert("profileAssetPlacements", {
        profileId,
        assetId: createdAssetId,
        placement: "primary_logo",
        position: 0,
        state: "active",
        updatedAt: now,
      });
      return { assetId: createdAssetId, profileId };
    });

    const publicProfile = await seeded.t.query(api.profiles.getPublicBySlug, {
      slug: "managed-community",
      includeTelemetry: false,
    });
    assert.equal(publicProfile?.mediaKit.primaryLogo?.assetId, assetId);
    assert.equal(publicProfile?.avatarImageUrl, publicProfile?.mediaKit.primaryLogo?.imageUrl);
    assert.notEqual(publicProfile?.avatarImageUrl, "https://legacy.example.test/community.png");

    await seeded.t.run(async (ctx) => {
      await ctx.db.patch(profileId, {
        fieldVisibility: { avatarImageUrl: "private", mediaKit: "public" },
      });
    });
    const privateAvatarProfile = await seeded.t.query(api.profiles.getPublicBySlug, {
      slug: "managed-community",
      includeTelemetry: false,
    });
    assert.equal(privateAvatarProfile?.mediaKit.primaryLogo?.assetId, assetId);
    assert.equal(privateAvatarProfile?.avatarImageUrl, undefined);
  });

  it("omits privately placed asset metadata from the public media-kit list", async () => {
    const seeded = await seedOwnedProfile(2);
    await seeded.t.run(async (ctx) => {
      const profileImagePlacement = await ctx.db
        .query("profileAssetPlacements")
        .withIndex("by_assetId", (query) => query.eq("assetId", seeded.assetIds[0]!))
        .unique();
      assert.notEqual(profileImagePlacement, null);
      await ctx.db.patch(profileImagePlacement!._id, { placement: "profile_image" });
      await ctx.db.patch(seeded.profileId, {
        fieldVisibility: { avatarImageUrl: "private", mediaKit: "public" },
      });
    });

    const result = await seeded.t.query(api.profileAssets.listPublicBySlug, {
      slug: "media-owner",
    });
    assert.equal(result?.mediaKit.profileImage, undefined);
    assert.deepEqual(
      result?.mediaKit.assets.map((asset) => asset.assetId),
      [seeded.assetIds[1]],
    );
  });

  it("retains public credit while omitting private source provenance from anonymous profile and kit responses", async () => {
    const seeded = await seedOwnedProfile(1);
    await seeded.t.run(ctx => ctx.db.patch(seeded.assetIds[0]!, {
      credit: "Public photographer", creditUrl: "https://photographer.example/",
      sourceUrl: "https://discord.com/channels/private/message?signature=private-query",
      sourceDescription: "Private source-message context",
    }));
    const kit = await seeded.t.query(api.profileAssets.listPublicBySlug, { slug: "media-owner" });
    const profile = await seeded.t.query(api.profiles.getPublicBySlug, { slug: "media-owner" });
    for (const response of [kit, profile]) {
      assert.ok(response);
      const asset = response.mediaKit.assets.find((asset) => asset.assetId === seeded.assetIds[0]);
      assert.ok(asset);
      assert.equal(asset.credit, "Public photographer");
      assert.equal(asset.creditUrl, "https://photographer.example/");
      const serialized = JSON.stringify(response);
      assert.ok(!serialized.includes("private-query"));
      assert.ok(!serialized.includes("Private source-message context"));
      assert.ok(!serialized.includes("discord.com/channels/private"));
    }
  });
});

it("projects current revision and selected public artwork eligibility without widening hidden assets", async () => {
  const { t, profileId, assetIds } = await seedOwnedProfile(2);
  const args = { slug: "media-owner", assetId: assetIds[0]! };
  const gallery = await t.query(api.profileAssets.getPublicAssetForStorage, args);
  assert.equal(gallery?.nowPlayingEligible, false);
  await t.run(async ctx => {
    const placement = await ctx.db.query("profileAssetPlacements").withIndex("by_assetId", q => q.eq("assetId", assetIds[0]!)).unique();
    await ctx.db.patch(placement!._id, { placement: "profile_image" });
  });
  const selected = await t.query(api.profileAssets.getPublicAssetForStorage, args);
  assert.equal(selected?.nowPlayingEligible, true);
  assert.equal(typeof selected?.revision, "string");
  await t.run(async ctx => { await ctx.db.patch(assetIds[0]!, { visibility: "private" }); });
  assert.equal(await t.query(api.profileAssets.getPublicAssetForStorage, args), null);
  await t.run(async ctx => {
    await ctx.db.patch(assetIds[0]!, { visibility: "public", updatedAt: 123 });
    await ctx.db.patch(profileId, { fieldVisibility: { avatarImageUrl: "private" } });
  });
  assert.equal(await t.query(api.profileAssets.getPublicAssetForStorage, args), null);
  await t.run(async ctx => { await ctx.db.patch(profileId, { fieldVisibility: {} }); });
  assert.equal((await t.query(api.profileAssets.getPublicAssetForStorage, args))?.revision, "123");
  await t.run(async ctx => { await ctx.db.patch(profileId, { publicSurfacingState: "suppressed" }); });
  assert.equal(await t.query(api.profileAssets.getPublicAssetForStorage, args), null);
});
