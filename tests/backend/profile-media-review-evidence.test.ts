import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";

import {
  enableMediaSubmissions,
  claimReviewProfile,
  createMediaReviewFixture,
  NOW,
  FIRST_REVIEW_PAGE,
  profileImageSubmission,
  TARGET_PROFILE_SNAPSHOT,
  createAndUpload,
} from "./_mediaReviewFixture";

enableMediaSubmissions();

describe("unclaimed-profile media submissions", () => {
  it("scopes duplicate review evidence to the profile before applying its bound", async () => {
    const { t, seeded } = await createMediaReviewFixture();
    const now = Date.now();
    const targetSubmissionId = await t.run(async (ctx) => {
      const unrelatedProfileId = await ctx.db.insert("profiles", {
        profileType: "person",
        slug: "unrelated-dj",
        displayName: "Unrelated DJ",
        sortName: "unrelated dj",
        aliases: [],
        tags: [],
        claimState: "unclaimed",
        publicationState: "published",
        publicSurfacingState: "public",
        creationSource: "community",
        person: { roleTags: ["DJ"] },
        updatedAt: NOW,
      });
      const insertSubmission = (profileId: Id<"profiles">, createdAt: number) =>
        ctx.db.insert("profileMediaSubmissions", {
          profileId,
          ...(profileId === seeded.profileId
            ? TARGET_PROFILE_SNAPSHOT
            : {
                targetProfileSlug: "unrelated-dj",
                targetProfileDisplayName: "Unrelated DJ",
              }),
          submitterUserId: seeded.contributorUserId,
          submitter: {
            tokenIdentifier: seeded.contributorIdentity.tokenIdentifier,
            issuer: seeded.contributorIdentity.issuer,
            subject: seeded.contributorIdentity.subject,
          },
          requestedPlacement: "profile_image",
          sourceUrl: "https://artist.example/press",
          credit: "Artist press kit",
          status: "submitted",
          targetProfileUpdatedAt: NOW,
          contentSha256: "widely-reused-hash",
          expiresAt: now + 30 * 24 * 60 * 60 * 1_000,
          createdAt,
          updatedAt: createdAt,
        });
      for (let index = 0; index < 21; index += 1) {
        await insertSubmission(unrelatedProfileId, now - 30_000 + index);
      }
      await insertSubmission(seeded.profileId, now - 1_000);
      return await insertSubmission(seeded.profileId, now);
    });

    const queue = await t.withIdentity(seeded.moderatorIdentity).query(
      api.profileMediaSubmissions.listForReview,
      { profileId: seeded.profileId, ...FIRST_REVIEW_PAGE },
    );
    assert.equal(
      queue.page.find((row) => row.submissionId === targetSubmissionId)?.priorProposalCount,
      1,
    );
    assert.equal(
      queue.page.find((row) => row.submissionId === targetSubmissionId)?.priorProposalCountTruncated,
      false,
    );
  });

  for (const { title, contentSha256, order, expected, truncated } of [
    {
      title: "marks saturated duplicate evidence instead of presenting a capped count as exact",
      contentSha256: "saturated-hash",
      order: "earlier",
      expected: 20,
      truncated: true,
    },
    {
      title: "does not count later matching submissions as prior evidence",
      contentSha256: "later-duplicates-hash",
      order: "later",
      expected: 0,
      truncated: false,
    },
  ] as const) {
    it(title, async () => {
      const { t, seeded } = await createMediaReviewFixture();
      const now = Date.now();
      const targetSubmissionId = await t.run(async (ctx) => {
        const insertSubmission = (createdAt: number) =>
          ctx.db.insert("profileMediaSubmissions", {
            ...profileImageSubmission(seeded),
            sourceUrl: "https://artist.example/press",
            credit: "Artist press kit",
            status: "submitted",
            targetProfileUpdatedAt: NOW,
            contentSha256,
            expiresAt: now + 30 * 24 * 60 * 60 * 1_000,
            createdAt,
            updatedAt: createdAt,
          });
        if (order === "earlier") {
          for (let index = 0; index < 21; index += 1) {
            await insertSubmission(now - 30_000 + index);
          }
          return insertSubmission(now);
        }
        const submissionId = await insertSubmission(now);
        for (let index = 0; index < 21; index += 1) {
          await insertSubmission(now + index + 1);
        }
        return submissionId;
      });

      const queue = await t.withIdentity(seeded.moderatorIdentity).query(
        api.profileMediaSubmissions.listForReview,
        { profileId: seeded.profileId, ...FIRST_REVIEW_PAGE },
      );
      const row = queue.page.find((candidate) => candidate.submissionId === targetSubmissionId);
      assert.equal(row?.priorProposalCount, expected);
      assert.equal(row?.priorProposalCountTruncated, truncated);
    });
  }

  it("returns up to forty contributions from one status", async () => {
    const { t, seeded } = await createMediaReviewFixture();
    await t.run(async (ctx) => {
      for (let index = 0; index < 30; index += 1) {
        await ctx.db.insert("profileMediaSubmissions", {
          ...profileImageSubmission(seeded),
          sourceUrl: "https://artist.example/press",
          credit: "Artist press kit",
          status: "approved",
          targetProfileUpdatedAt: NOW,
          expiresAt: NOW + 30 * 24 * 60 * 60 * 1_000,
          createdAt: NOW + index,
          updatedAt: NOW + index,
        });
      }
    });

    const mine = await t.withIdentity(seeded.contributorIdentity).query(
      api.profileMediaSubmissions.listMine,
      {},
    );
    assert.equal(mine.length, 30);
  });

  it("keeps the public target name shown at submission time after a private rename", async () => {
    const { t, seeded } = await createMediaReviewFixture();
    await createAndUpload(t, seeded);
    await t.run((ctx) =>
      ctx.db.patch(seeded.profileId, {
        slug: "private-rename",
        displayName: "Private Rename",
        publicationState: "draft_private",
        publicSurfacingState: "suppressed",
        updatedAt: NOW + 1,
      }),
    );

    const mine = await t.withIdentity(seeded.contributorIdentity).query(
      api.profileMediaSubmissions.listMine,
      {},
    );
    assert.equal(mine[0]?.profileSlug, "community-dj");
    assert.equal(mine[0]?.profileDisplayName, "Community DJ");
    assert.equal(mine[0]?.profileIsPublic, false);
  });

  it("does not let approval replace a newer singleton placement", async () => {
    const { t, seeded } = await createMediaReviewFixture();
    const { intent } = await createAndUpload(t, seeded);
    await t.run(async (ctx) => {
      const assetId = await ctx.db.insert("profileAssets", {
        profileId: seeded.profileId,
        storageKey: "profile-assets/owner/newer.webp",
        mimeType: "image/webp",
        byteSize: 512,
        contentSha256: "newer-owner-image",
        visibility: "public",
        source: "owner_authored",
        uploadedBy: {
          tokenIdentifier: "owner:newer-image",
          issuer: "test",
          subject: "owner",
        },
        uploadedAt: NOW + 1,
        state: "active",
        updatedAt: NOW + 1,
      });
      await ctx.db.insert("profileAssetPlacements", {
        profileId: seeded.profileId,
        assetId,
        placement: "profile_image",
        position: 0,
        state: "active",
        updatedAt: NOW + 1,
      });
    });

    const decision = await t.withIdentity(seeded.moderatorIdentity).mutation(api.profileMediaSubmissions.decide, {
      submissionId: intent.submissionId, decision: "approve", expectedProfileUpdatedAt: NOW, privateReason: "Add to kit.",
    });
    assert.equal(decision.status, "approved");
    const placements = await t.run(ctx => ctx.db.query("profileAssetPlacements").collect());
    assert.equal(placements.filter(p => p.placement === "profile_image" && p.state === "active").length, 1);
    assert.equal(placements.filter(p => p.placement === "gallery").length, 1);
  });

  it("does not retire existing deleted artwork when adding to the kit", async () => {
    const { t, seeded } = await createMediaReviewFixture();
    const oldAssetId = await t.run(async (ctx) => {
      await ctx.db.patch(seeded.profileId, {
        fieldVisibility: { avatarImageUrl: "private" },
      });
      const assetId = await ctx.db.insert("profileAssets", {
        profileId: seeded.profileId,
        storageKey: "profile-assets/community/old-private.webp",
        mimeType: "image/webp",
        byteSize: 512,
        contentSha256: "old-private-image",
        visibility: "public",
        source: "community_submitted",
        uploadedBy: {
          tokenIdentifier: "moderator:old-image",
          issuer: "test",
          subject: "moderator",
        },
        uploadedAt: NOW - 1,
        state: "active",
        updatedAt: NOW - 1,
      });
      await ctx.db.insert("profileAssetPlacements", {
        profileId: seeded.profileId,
        assetId,
        placement: "profile_image",
        position: 0,
        state: "active",
        updatedAt: NOW - 1,
      });
      return assetId;
    });
    const { intent } = await createAndUpload(t, seeded, "replacement-image");
    await t.run((ctx) =>
      ctx.db.patch(oldAssetId, {
        state: "deleted",
        deletedAt: NOW,
        updatedAt: NOW,
      }),
    );

    const decision = await t.withIdentity(seeded.moderatorIdentity).mutation(
      api.profileMediaSubmissions.decide,
      {
        submissionId: intent.submissionId,
        decision: "approve",
        expectedProfileUpdatedAt: NOW,
        privateReason: "Replacement approved.",
      },
    );
    assert.equal(decision.status, "approved");
    const retiredAsset = await t.run((ctx) => ctx.db.get(oldAssetId));
    assert.equal(retiredAsset?.state, "deleted");
    assert.equal(retiredAsset?.retiredAt, undefined);
    assert.equal(
      await t.query(api.profileAssets.getPublicAssetForStorage, {
        slug: "community-dj",
        assetId: oldAssetId,
      }),
      null,
    );

    const ownerIdentity = await claimReviewProfile(t, seeded, "owner@example.test");
    const owner = t.withIdentity(ownerIdentity);
    const ownedProfiles = await owner.query(api.profileAssets.listOwnedMediaKitProfiles, {});
    assert.equal(
      ownedProfiles?.[0]?.assets.some((asset) => asset.assetId === oldAssetId),
      true,
    );
  });

  it("refuses additive kit publication when twelve active assets use capacity", async () => {
    const { t, seeded } = await createMediaReviewFixture();
    await t.run(async (ctx) => {
      for (let index = 0; index < 12; index += 1) {
        const assetId = await ctx.db.insert("profileAssets", {
          profileId: seeded.profileId,
          storageKey: `profile-assets/existing-${index}.webp`,
          mimeType: "image/webp",
          byteSize: 512,
          contentSha256: `existing-${index}`,
          visibility: "public",
          source: "community_submitted",
          uploadedBy: { tokenIdentifier: "test:moderator", issuer: "test", subject: "moderator" },
          uploadedAt: NOW - 1,
          state: "active",
          updatedAt: NOW - 1,
        });
        if (index === 0) {
          await ctx.db.insert("profileAssetPlacements", {
            profileId: seeded.profileId,
            assetId,
            placement: "profile_image",
            position: 0,
            state: "active",
            updatedAt: NOW - 1,
          });
        }
      }
    });
    const { intent } = await createAndUpload(t, seeded, "twelfth-slot-replacement");

    const reviewer = t.withIdentity(seeded.moderatorIdentity);
    const detail = await reviewer.query(api.profileMediaSubmissions.reviewDetail, { submissionId: intent.submissionId });
    assert.ok(detail);
    const receipt = await reviewer.mutation(api.profileMediaSubmissions.decideWithReceipt, {
      submissionId: intent.submissionId, expectedReviewVersion: detail.reviewVersion, decision: "approve",
      privateReason: "Replacement approved.", idempotencyKey: "replacement-at-capacity",
    });
    assert.equal(receipt.code, "capacity_exceeded");

    const activeAssets = await t.run((ctx) =>
      ctx.db
        .query("profileAssets")
        .withIndex("by_profileId_state_visibility", (query) =>
          query.eq("profileId", seeded.profileId).eq("state", "active").eq("visibility", "public"),
        )
        .collect(),
    );
    assert.equal(activeAssets.length, 12);
  });
});
