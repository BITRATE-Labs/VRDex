import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { ConvexError } from "convex/values";

import { api, internal } from "../../convex/_generated/api";
import { newClerkUserId } from "./_clerkTestIdentity";

import {
  enableMediaSubmissions,
  claimReviewProfile,
  createMediaReviewFixture,
  NOW,
  FIRST_REVIEW_PAGE,
  profileImageIntent,
  createAndUpload,
} from "./_mediaReviewFixture";

enableMediaSubmissions();

describe("unclaimed-profile media submissions", () => {
  it("bounds normalized browser source URLs before admission and round-trips the maximum accepted URL", async () => {
    const { t, seeded } = await createMediaReviewFixture();
    const actor = t.withIdentity(seeded.contributorIdentity);
    const prefix = "https://source.example/";
    const exact = prefix + "a".repeat(4096 - prefix.length);
    const input = { profileId: seeded.profileId, requestedPlacement: "gallery" as const,
      originalFileName: "artist.webp", mimeType: "image/webp", byteSize: 512,
      sourceUrl: exact, credit: "Artist", expectedProfileUpdatedAt: NOW };
    const before = await t.run(async ctx => ({ submissions: await ctx.db.query("profileMediaSubmissions").collect(),
      intents: await ctx.db.query("profileAssetUploadIntents").collect(), reservations: await ctx.db.query("contributionUploadReservations").collect() }));
    for (const sourceUrl of [exact + "a", prefix + "é".repeat(800)]) {
      assert.ok(new URL(sourceUrl).href.length > 4096);
      await assert.rejects(actor.mutation(api.profileMediaSubmissions.createUploadIntent, { ...input, sourceUrl }), /MEDIA_SOURCE_URL_TOO_LONG/);
    }
    assert.deepEqual(await t.run(async ctx => ({ submissions: await ctx.db.query("profileMediaSubmissions").collect(),
      intents: await ctx.db.query("profileAssetUploadIntents").collect(), reservations: await ctx.db.query("contributionUploadReservations").collect() })), before);
    const created = await actor.mutation(api.profileMediaSubmissions.createUploadIntent, input);
    assert.equal((await t.run(ctx => ctx.db.get(created.submissionId)))?.sourceUrl, exact);
    assert.equal((await t.run(ctx => ctx.db.get(created.intentId)))?.sourceUrl, exact);
    assert.equal((await actor.query(api.profileMediaSubmissions.getMine, { submissionId: created.submissionId }))?.sourceUrl, exact);
  });
  for (const disposition of ["reject", "withdraw"] as const) {
    it(`schedules retained upload bytes after ${disposition} of an upload-backed identity proposal`, async () => {
      const { t, seeded } = await createMediaReviewFixture();
      const { intent } = await createAndUpload(t, seeded);
      await t.run(ctx => ctx.db.patch(intent.submissionId, { requestKind: "identity_placement" }));
      if (disposition === "withdraw") {
        assert.equal(await t.withIdentity(seeded.contributorIdentity).mutation(
          api.profileMediaSubmissions.withdraw, { submissionId: intent.submissionId },
        ), true);
      } else {
        const reviewer = t.withIdentity(seeded.moderatorIdentity);
        const detail = await reviewer.query(api.profileMediaSubmissions.reviewDetail, { submissionId: intent.submissionId });
        assert.ok(detail);
        assert.equal((await reviewer.mutation(api.profileMediaSubmissions.decideWithReceipt, {
          submissionId: intent.submissionId, expectedReviewVersion: detail.reviewVersion,
          decision: "reject", privateReason: "Placement declined", publicReason: "Declined", idempotencyKey: "reject-uploaded-placement",
        })).operationState, "committed");
      }
      const stored = await t.run(ctx => ctx.db.get(intent.submissionId));
      assert.equal(stored?.status, disposition === "reject" ? "rejected" : "withdrawn");
      assert.equal(stored?.uploadIntentId, intent.intentId);
      assert.equal(stored?.candidateAssetId, undefined);
      assert.ok((stored?.blobDeleteAfter ?? 0) > Date.now());
      assert.ok((stored?.blobDeleteAfter ?? 0) <= Date.now() + 30 * 24 * 60 * 60 * 1000);
      assert.equal((await t.run(ctx => ctx.db.get(intent.intentId)))?.state, "uploaded");
    });
  }
  it("does not revive a contribution withdrawn while its upload is processing", async () => {
    const { t, seeded } = await createMediaReviewFixture();
    const intent = await t.withIdentity(seeded.contributorIdentity).mutation(
      api.profileMediaSubmissions.createUploadIntent,
      profileImageIntent(seeded, "artist.webp", { credit: "Community DJ press kit" }),
    );
    const processingToken = `processing-${crypto.randomUUID()}`;
    assert.equal(
      (
        await t.mutation(internal.profileAssets.claimUploadIntentForStorage, {
          intentId: intent.intentId,
          uploadToken: intent.uploadToken,
          processingToken,
        })
      ).status,
      "claimed",
    );
    await t.withIdentity(seeded.contributorIdentity).mutation(
      api.profileMediaSubmissions.withdraw,
      { submissionId: intent.submissionId },
    );

    await assert.rejects(
      t.mutation(internal.profileAssets.markUploadIntentUploaded, {
        intentId: intent.intentId,
        uploadToken: intent.uploadToken,
        processingToken,
        mimeType: "image/webp",
        byteSize: 512,
        contentSha256: "withdrawn-upload-hash",
        width: 800,
        height: 800,
      }),
      /no longer accepting this upload/i,
    );
    const stored = await t.run((ctx) => ctx.db.get(intent.submissionId));
    assert.equal(stored?.status, "withdrawn");
  });

  it("keeps a processed proposal private until a moderator approves it", async () => {
    const { t, seeded } = await createMediaReviewFixture();
    const { intent, completed, pendingExpiresAt } = await createAndUpload(t, seeded);

    assert.deepEqual(completed.assetIds, []);
    const before = await t.run(async (ctx) => ({
      assets: await ctx.db.query("profileAssets").collect(),
      submission: await ctx.db.get(intent.submissionId),
    }));
    assert.equal(before.assets.length, 0);
    assert.ok(before.submission);
    assert.equal(before.submission.status, "submitted");
    assert.equal(before.submission.contentSha256, "proposal-hash");
    assert.equal(pendingExpiresAt, intent.expiresAt);
    assert.ok((before.submission.expiresAt ?? 0) - intent.expiresAt > 29 * 24 * 60 * 60 * 1_000);

    const queue = await t.withIdentity(seeded.moderatorIdentity).query(
      api.profileMediaSubmissions.listForReview,
      FIRST_REVIEW_PAGE,
    );
    assert.equal(queue.page.length, 1);
    const proposal = queue.page[0];
    assert.ok(proposal);
    assert.equal(proposal.profileDisplayName, "Community DJ");
    assert.equal(proposal.submitterEmail, "contributor@example.test");
    assert.equal(proposal.priorProposalCount, 0);
    assert.equal("privateReason" in proposal, false);
    const candidate = await t.withIdentity(seeded.moderatorIdentity).query(
      api.profileMediaSubmissions.getCandidateForStorage,
      { submissionId: intent.submissionId },
    );
    assert.ok(candidate);
    assert.equal(candidate.mimeType, "image/webp");
    assert.match(candidate.storageKey ?? "", /profile-assets\//);

    const decision = await t.withIdentity(seeded.moderatorIdentity).mutation(
      api.profileMediaSubmissions.decide,
      {
        submissionId: intent.submissionId,
        decision: "approve",
        expectedProfileUpdatedAt: NOW,
        finalPlacement: "profile_image",
        label: "Reviewed portrait",
        altText: "Reviewed portrait of Community DJ.",
        credit: "Reviewed artist credit",
        creditUrl: "https://artist.example/credits",
        privateReason: "Official artist-controlled press source verified.",
      },
    );
    assert.equal(decision.status, "approved");
    const after = await t.run(async (ctx) => ({
      asset: await ctx.db.get(decision.assetId),
      placements: await ctx.db
        .query("profileAssetPlacements")
        .withIndex("by_profileId_state", (query) =>
          query.eq("profileId", seeded.profileId).eq("state", "active"),
        )
        .collect(),
      submission: await ctx.db.get(intent.submissionId),
    }));
    assert.ok(after.asset);
    assert.equal(after.asset.source, "community_submitted");
    assert.equal(after.asset.visibility, "public");
    assert.equal(after.asset.label, "Reviewed portrait");
    assert.equal(after.asset.altText, "Reviewed portrait of Community DJ.");
    assert.equal(after.asset.credit, "Reviewed artist credit");
    assert.equal(after.asset.creditUrl, "https://artist.example/credits");
    assert.equal(after.placements[0]?.placement, "gallery");
    assert.equal(after.submission?.approvedAssetId, decision.assetId);

    const publicProfile = await t.query(api.profileAssets.listPublicBySlug, {
      slug: "community-dj",
    });
    assert.ok(publicProfile);
    assert.equal(publicProfile.mediaKit.profileImage, undefined);
    assert.equal(publicProfile.mediaKit.galleryAssets[0]?.assetId, decision.assetId);
    assert.notEqual(
      await t.query(api.profileAssets.getPublicAssetForStorage, {
        slug: "community-dj",
        assetId: decision.assetId,
      }),
      null,
    );

    const unrelatedClerkId = newClerkUserId();
    const unrelatedUserId = await t.run((ctx) =>
      ctx.db.insert("users", {
        clerkUserId: unrelatedClerkId,
        email: "unrelated@example.test",
        emailVerificationTime: NOW,
      }),
    );
    await assert.rejects(
      t.withIdentity({
        subject: unrelatedClerkId,
        email: "unrelated@example.test",
        emailVerified: true,
        issuer: "test",
        tokenIdentifier: `test|${unrelatedUserId}`,
      }).mutation(api.profileMediaSubmissions.suppressApprovedAsset, {
        submissionId: intent.submissionId,
        reason: "Trying to remove media without moderator access.",
      }),
      /super admin access is required/i,
    );

    const ownerIdentity = await claimReviewProfile(t, seeded, "claiming-owner@example.test");
    const owner = t.withIdentity(ownerIdentity);
    const ownedProfiles = await owner.query(api.profileAssets.listOwnedMediaKitProfiles, {});
    assert.equal(ownedProfiles?.[0]?.assets[0]?.source, "community_submitted");
    await owner.mutation(api.profileAssets.setOwnedAssetDeleted, {
      profileId: seeded.profileId,
      assetId: decision.assetId,
      deleted: true,
    });
    assert.equal(
      await t.query(api.profileAssets.getPublicAssetForStorage, {
        slug: "community-dj",
        assetId: decision.assetId,
      }),
      null,
    );
  });

  it("moves a submitted proposal into the browser review queue", async () => {
    const { t, seeded } = await createMediaReviewFixture();
    const { intent } = await createAndUpload(t, seeded);

    assert.equal(
      await t.withIdentity(seeded.moderatorIdentity).mutation(
        api.profileMediaSubmissions.startReview,
        { submissionId: intent.submissionId },
      ),
      true,
    );
    const queue = await t.withIdentity(seeded.moderatorIdentity).query(
      api.profileMediaSubmissions.listForReview,
      { status: "under_review", ...FIRST_REVIEW_PAGE },
    );
    assert.deepEqual(queue.page.map((row) => row.submissionId), [intent.submissionId]);
  });

  it("rejects a review decision after the proposal expires", async () => {
    const { t, seeded } = await createMediaReviewFixture();
    const { intent } = await createAndUpload(t, seeded);
    await t.run((ctx) =>
      ctx.db.patch(intent.submissionId, { expiresAt: Date.now() - 1 }),
    );

    await assert.rejects(
      t.withIdentity(seeded.moderatorIdentity).mutation(api.profileMediaSubmissions.decide, {
        submissionId: intent.submissionId,
        decision: "approve",
        expectedProfileUpdatedAt: NOW,
        privateReason: "This should be too late.",
      }),
      /has expired/i,
    );
    assert.equal((await t.run((ctx) => ctx.db.query("profileAssets").collect())).length, 0);
  });

  it("does not let an unrelated contributor review or approve a proposal", async () => {
    const { t, seeded } = await createMediaReviewFixture();
    const { intent } = await createAndUpload(t, seeded);

    await assert.rejects(
      t.withIdentity(seeded.contributorIdentity).query(api.profileMediaSubmissions.listForReview, {
        profileId: seeded.profileId,
        ...FIRST_REVIEW_PAGE,
      }),
      /review access is required/i,
    );
    await assert.rejects(
      t.withIdentity(seeded.contributorIdentity).query(
        api.profileMediaSubmissions.getCandidateForStorage,
        { submissionId: intent.submissionId },
      ),
      (error: unknown) => {
        assert.ok(error instanceof ConvexError);
        assert.equal(error.data.code, "MEDIA_REVIEW_ACCESS_REQUIRED");
        return true;
      },
    );
    await assert.rejects(
      t.withIdentity(seeded.contributorIdentity).mutation(api.profileMediaSubmissions.decide, {
        submissionId: intent.submissionId,
        decision: "approve",
        expectedProfileUpdatedAt: NOW,
        privateReason: "Trying to self-approve.",
      }),
      /review access is required/i,
    );
    await t.run((ctx) =>
      ctx.db.insert("accountFeatureGrants", {
        userId: seeded.contributorUserId,
        feature: "super_admin",
        state: "active",
        grantedBy: { tokenIdentifier: "test:operator", issuer: "test", subject: "operator" },
        grantedAt: NOW,
        updatedAt: NOW,
      }),
    );
    await assert.rejects(
      t.withIdentity(seeded.contributorIdentity).mutation(api.profileMediaSubmissions.decide, {
        submissionId: intent.submissionId,
        decision: "approve",
        expectedProfileUpdatedAt: NOW,
        privateReason: "Trying again with moderator access.",
      }),
      /cannot decide your own/i,
    );
  });

  it("lets a super admin suppress approved contributed media without erasing the audit trail", async () => {
    const { t, seeded } = await createMediaReviewFixture();
    const { intent } = await createAndUpload(t, seeded);
    const decision = await t.withIdentity(seeded.moderatorIdentity).mutation(
      api.profileMediaSubmissions.decide,
      {
        submissionId: intent.submissionId,
        decision: "approve",
        expectedProfileUpdatedAt: NOW,
        privateReason: "Approved for the profile.",
      },
    );
    assert.equal(decision.status, "approved");
    const approvedQueue = await t.withIdentity(seeded.moderatorIdentity).query(
      api.profileMediaSubmissions.listForReview,
      { status: "approved", ...FIRST_REVIEW_PAGE },
    );
    assert.equal(approvedQueue.page[0]?.canSuppress, true);
    assert.notEqual(
      await t.query(api.profileAssets.getPublicAssetForStorage, {
        slug: "community-dj",
        assetId: decision.assetId,
      }),
      null,
    );

    assert.deepEqual(
      await t.withIdentity(seeded.moderatorIdentity).mutation(
        api.profileMediaSubmissions.suppressApprovedAsset,
        {
          submissionId: intent.submissionId,
          reason: "Disputed community contribution.",
        },
      ),
      { suppressed: true },
    );
    assert.equal(
      await t.query(api.profileAssets.getPublicAssetForStorage, {
        slug: "community-dj",
        assetId: decision.assetId,
      }),
      null,
    );
    const ownerIdentity = await claimReviewProfile(t, seeded, "owner-after-suppression@example.test");
    await assert.rejects(
      t.withIdentity(ownerIdentity).mutation(api.profileAssets.setOwnedAssetDeleted, {
        profileId: seeded.profileId,
        assetId: decision.assetId,
        deleted: false,
      }),
      /moderator-suppressed media cannot be restored/i,
    );
    const ownerInventory = await t.withIdentity(ownerIdentity).query(api.profileAssets.listOwnedMediaKitProfiles, {});
    assert.deepEqual(ownerInventory?.[0]?.assets, []);
    const audit = await t.run((ctx) =>
      ctx.db
        .query("profileAuditEvents")
        .withIndex("by_profileId_createdAt", (query) => query.eq("profileId", seeded.profileId))
        .collect(),
    );
    assert.equal(audit.at(-1)?.action, "profile_media_submission_asset_suppressed");
    assert.equal(audit.at(-1)?.note, "Disputed community contribution.");
  });

  it("lets the new owner decide a still-pending submission after claim", async () => {
    const { t, seeded } = await createMediaReviewFixture();
    const { intent } = await createAndUpload(t, seeded);
    const ownerIdentity = await claimReviewProfile(t, seeded, "owner@example.test");

    const queue = await t.withIdentity(ownerIdentity).query(
      api.profileMediaSubmissions.listForReview,
      { profileId: seeded.profileId, ...FIRST_REVIEW_PAGE },
    );
    assert.equal(queue.page.length, 1);
    assert.equal("submitterEmail" in (queue.page[0] ?? {}), false);
    assert.equal("submitterTokenIdentifier" in (queue.page[0] ?? {}), false);
    assert.notEqual(
      await t.withIdentity(ownerIdentity).query(
        api.profileMediaSubmissions.getCandidateForStorage,
        { submissionId: intent.submissionId },
      ),
      null,
    );
    await t.withIdentity(ownerIdentity).mutation(api.profileMediaSubmissions.decide, {
      submissionId: intent.submissionId,
      decision: "reject",
      expectedProfileUpdatedAt: NOW + 1,
      publicDisposition: "Please coordinate directly with the profile owner.",
      privateReason: "Owner declined this community contribution.",
    });
    const rejectedQueue = await t.withIdentity(ownerIdentity).query(
      api.profileMediaSubmissions.listForReview,
      { profileId: seeded.profileId, status: "rejected", ...FIRST_REVIEW_PAGE },
    );
    assert.equal(rejectedQueue.page.length, 1);
    assert.equal(rejectedQueue.page[0]?.canViewCandidate, false);
    assert.equal("submitterEmail" in (rejectedQueue.page[0] ?? {}), false);
    assert.equal(
      await t.withIdentity(ownerIdentity).query(
        api.profileMediaSubmissions.getCandidateForStorage,
        { submissionId: intent.submissionId },
      ),
      null,
    );
    const mine = await t.withIdentity(seeded.contributorIdentity).query(
      api.profileMediaSubmissions.listMine,
      {},
    );
    assert.equal(mine[0]?.status, "rejected");
    assert.equal(mine[0]?.publicDisposition, "Please coordinate directly with the profile owner.");
    assert.equal("privateReason" in (mine[0] ?? {}), false);
  });
});

for (const change of ["claimed_verified", "suppressed"] as const) {
  it(`browser completion refuses a fresh ${change} target change without changing submission state`, async () => {
    const { t, seeded: s } = await createMediaReviewFixture();
    const intent = await t.withIdentity(s.contributorIdentity).mutation(api.profileMediaSubmissions.createUploadIntent, {
      profileId: s.profileId, requestedPlacement: "profile_image", originalFileName: "artist.webp",
      mimeType: "image/webp", byteSize: 512, sourceUrl: "https://artist.example/press", credit: "Artist",
      expectedProfileUpdatedAt: NOW,
    });
    await t.mutation(internal.profileAssets.claimUploadIntentForStorage, {
      intentId: intent.intentId, uploadToken: intent.uploadToken, processingToken: "worker",
    });
    await t.run(ctx => ctx.db.patch(s.profileId, change === "claimed_verified" ? { claimState: change } :
      { publicSurfacingState: change }));
    await assert.rejects(t.mutation(internal.profileAssets.markUploadIntentUploaded, {
      intentId: intent.intentId, uploadToken: intent.uploadToken, processingToken: "worker",
      mimeType: "image/webp", byteSize: 512, contentSha256: "candidate", width: 32, height: 32,
    }));
    assert.equal((await t.run(ctx => ctx.db.get(intent.submissionId)))?.status, "upload_pending");
    assert.equal((await t.run(ctx => ctx.db.get(intent.intentId)))?.state, "pending");
  });
}
