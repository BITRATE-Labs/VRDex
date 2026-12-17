import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { ConvexError } from "convex/values";

import { api, internal } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { assertProfileAssetIntentCapacity } from "../../convex/_profileAssets";

import {
  enableMediaSubmissions,
  createMediaReviewFixture,
  NOW,
  profileImageIntent,
  profileImageSubmission,
  createAndUpload,
} from "./_mediaReviewFixture";

enableMediaSubmissions();

describe("unclaimed-profile media submissions", () => {
  it("cleans terminal candidate files after retention and skips a legal hold", async () => {
    const { t, seeded } = await createMediaReviewFixture();
    const { intent } = await createAndUpload(t, seeded);
    await t.withIdentity(seeded.contributorIdentity).mutation(
      api.profileMediaSubmissions.withdraw,
      { submissionId: intent.submissionId },
    );
    await t.run((ctx) =>
      ctx.db.patch(intent.submissionId, { blobDeleteAfter: Date.now() - 1 }),
    );
    await t.run(async (ctx) => {
      for (let index = 0; index < 200; index += 1) {
        await ctx.db.insert("profileMediaSubmissions", {
          ...profileImageSubmission(seeded),
          sourceUrl: `https://artist.example/cleanup-blocker-${index}`,
          credit: "Artist",
          status: "withdrawn",
          targetProfileUpdatedAt: NOW,
          expiresAt: Date.now() - 86_400_000,
          blobDeleteAfter: Date.now() - 60_000,
          ...(index < 100
            ? { blobDeletedAt: Date.now() - 30_000 }
            : { legalHoldAt: Date.now() - 30_000 }),
          createdAt: NOW - index,
          updatedAt: NOW - index,
        });
      }
      for (let index = 0; index < 201; index += 1) {
        await ctx.db.insert("profileMediaSubmissions", {
          ...profileImageSubmission(seeded),
          sourceUrl: `https://artist.example/published-${index}`,
          credit: "Artist",
          status: "approved",
          targetProfileUpdatedAt: NOW,
          expiresAt: Date.now() + 86_400_000,
          createdAt: NOW + index,
          updatedAt: NOW + index,
        });
      }
    });
    const protectedSubmissionId = await t.run((ctx) =>
      ctx.db.insert("profileMediaSubmissions", {
        ...profileImageSubmission(seeded),
        sourceUrl: "https://artist.example/new",
        credit: "Artist",
        status: "submitted",
        targetProfileUpdatedAt: NOW,
        expiresAt: Date.now() + 86_400_000,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }),
    );
    await t.withIdentity(seeded.moderatorIdentity).mutation(
      api.profileMediaSubmissions.setBlobLegalHold,
      {
        submissionId: intent.submissionId,
        held: true,
        reason: "Dispute under review.",
      },
    );
    assert.deepEqual(
      await t.withIdentity(seeded.moderatorIdentity).mutation(
        api.profileMediaSubmissions.prepareDueBlobCleanup,
        {},
      ),
      [],
    );
    await t.withIdentity(seeded.moderatorIdentity).mutation(
      api.profileMediaSubmissions.setBlobLegalHold,
      {
        submissionId: intent.submissionId,
        held: false,
        reason: "Dispute resolved.",
      },
    );
    const due = await t.withIdentity(seeded.moderatorIdentity).mutation(
      api.profileMediaSubmissions.prepareDueBlobCleanup,
      {},
    );
    assert.equal(due[0]?.submissionId, intent.submissionId);
    assert.match(due[0]?.storageKeys[0] ?? "", /profile-assets\//);
    assert.equal(typeof due[0]?.cleanupToken, "string");
    const retriedDue = await t.withIdentity(seeded.moderatorIdentity).mutation(
      api.profileMediaSubmissions.prepareDueBlobCleanup,
      {},
    );
    assert.equal(retriedDue[0]?.cleanupToken, due[0]?.cleanupToken);
    await assert.rejects(
      t.withIdentity(seeded.moderatorIdentity).mutation(
        api.profileMediaSubmissions.setBlobLegalHold,
        {
          submissionId: intent.submissionId,
          held: true,
          reason: "Too late to hold this reserved cleanup.",
        },
      ),
      /cleanup is already in progress/i,
    );
    assert.deepEqual(
      await t.withIdentity(seeded.moderatorIdentity).mutation(
        api.profileMediaSubmissions.markBlobCleanupComplete,
        {
          items: [{ submissionId: intent.submissionId, cleanupToken: "wrong-token" }],
        },
      ),
      { completed: 0 },
    );
    assert.deepEqual(
      await t.withIdentity(seeded.moderatorIdentity).mutation(
        api.profileMediaSubmissions.markBlobCleanupComplete,
        {
          items: [{
            submissionId: intent.submissionId,
            cleanupToken: due[0]!.cleanupToken,
          }],
        },
      ),
      { completed: 1 },
    );
    const stored = await t.run((ctx) => ctx.db.get(intent.submissionId));
    assert.equal(typeof stored?.blobDeletedAt, "number");
    assert.equal(stored?.blobDeleteAfter, undefined);
    assert.equal(stored?.blobCleanupToken, undefined);
    const protectedSubmission = await t.run((ctx) => ctx.db.get(protectedSubmissionId));
    assert.equal(protectedSubmission?.blobDeletedAt, undefined);
    await assert.rejects(
      t.withIdentity(seeded.moderatorIdentity).mutation(
        api.profileMediaSubmissions.setBlobLegalHold,
        {
          submissionId: intent.submissionId,
          held: true,
          reason: "The file is already gone.",
        },
      ),
      /already been deleted/i,
    );
  });

  it("returns structured errors for recoverable contribution validation", async () => {
    const { t, seeded } = await createMediaReviewFixture();
    const base = {
      profileId: seeded.profileId,
      requestedPlacement: "profile_image" as const,
      originalFileName: "artist.webp",
      mimeType: "image/webp",
      byteSize: 512,
      sourceUrl: "https://artist.example/press",
      credit: "Artist press kit",
      expectedProfileUpdatedAt: NOW,
    };
    await assert.rejects(
      t.withIdentity({ ...seeded.contributorIdentity, emailVerified: false }).mutation(
        api.profileMediaSubmissions.createUploadIntent,
        base,
      ),
      (error) => {
        assert.ok(error instanceof ConvexError);
        assert.equal((error.data as { code?: string }).code, "MEDIA_EMAIL_UNVERIFIED");
        return true;
      },
    );
    await assert.rejects(
      t.withIdentity(seeded.contributorIdentity).mutation(
        api.profileMediaSubmissions.createUploadIntent,
        { ...base, expectedProfileUpdatedAt: NOW - 1 },
      ),
      (error) => {
        assert.ok(error instanceof ConvexError);
        assert.equal((error.data as { code?: string }).code, "MEDIA_PROFILE_CHANGED");
        return true;
      },
    );
    await t.run((ctx) => ctx.db.patch(seeded.profileId, { claimState: "claimed_verified" }));
    await assert.rejects(
      t.withIdentity(seeded.contributorIdentity).mutation(
        api.profileMediaSubmissions.createUploadIntent,
        base,
      ),
      (error) => {
        assert.ok(error instanceof ConvexError);
        assert.equal((error.data as { code?: string }).code, "MEDIA_TARGET_CLAIMED");
        return true;
      },
    );
  });

  it("does not count expired proposals against open submission slots", async () => {
    const { t, seeded } = await createMediaReviewFixture();
    await t.run(async (ctx) => {
      for (let index = 0; index < 2; index += 1) {
        await ctx.db.insert("profileMediaSubmissions", {
          ...profileImageSubmission(seeded),
          sourceUrl: `https://artist.example/expired-${index}`,
          credit: "Artist",
          status: "upload_pending",
          targetProfileUpdatedAt: NOW,
          expiresAt: Date.now() - 1,
          createdAt: NOW - index,
          updatedAt: NOW - index,
        });
      }
    });

    const created = await t.withIdentity(seeded.contributorIdentity).mutation(
      api.profileMediaSubmissions.createUploadIntent,
      profileImageIntent(seeded, "fresh.webp", {
        sourceUrl: "https://artist.example/fresh",
        credit: "Artist",
      }),
    );
    assert.equal(typeof created.submissionId, "string");
  });

  it("bounds repeated submissions even after earlier rows are withdrawn", async () => {
    const { t, seeded } = await createMediaReviewFixture();
    const now = Date.now();
    await t.run(async (ctx) => {
      for (let index = 0; index < 6; index += 1) {
        await ctx.db.insert("profileMediaSubmissions", {
          ...profileImageSubmission(seeded),
          sourceUrl: "https://artist.example/press",
          credit: "Artist press kit",
          status: "withdrawn",
          targetProfileUpdatedAt: NOW,
          expiresAt: now + 30 * 24 * 60 * 60 * 1_000,
          createdAt: now - index * 1_000,
          updatedAt: now - index * 1_000,
        });
      }
    });

    await assert.rejects(
      t.withIdentity(seeded.contributorIdentity).mutation(
        api.profileMediaSubmissions.createUploadIntent,
      profileImageIntent(seeded, "artist.webp"),
      ),
      /could not be submitted/i,
    );
  });

  it("finds a live duplicate after older terminal rows with the same hash", async () => {
    const { t, seeded } = await createMediaReviewFixture();
    const now = Date.now();
    await t.run(async (ctx) => {
      for (const status of ["rejected", "withdrawn", "submitted"] as const) {
        await ctx.db.insert("profileMediaSubmissions", {
          ...profileImageSubmission(seeded),
          sourceUrl: "https://artist.example/press",
          credit: "Artist press kit",
          status,
          targetProfileUpdatedAt: NOW,
          contentSha256: "reused-hash",
          expiresAt: now + 30 * 24 * 60 * 60 * 1_000,
          createdAt: now - 60_000,
          updatedAt: now - 60_000,
        });
      }
    });
    const intent = await t.withIdentity(seeded.contributorIdentity).mutation(
      api.profileMediaSubmissions.createUploadIntent,
      profileImageIntent(seeded, "duplicate.webp"),
    );
    const processingToken = `processing-${crypto.randomUUID()}`;
    await t.mutation(internal.profileAssets.claimUploadIntentForStorage, {
      intentId: intent.intentId,
      uploadToken: intent.uploadToken,
      processingToken,
    });

    await assert.rejects(
      t.mutation(internal.profileAssets.markUploadIntentUploaded, {
        intentId: intent.intentId,
        uploadToken: intent.uploadToken,
        processingToken,
        mimeType: "image/webp",
        byteSize: 512,
        contentSha256: "reused-hash",
        width: 800,
        height: 800,
      }),
      /already proposed/i,
    );
  });

  it("cannot attach a purpose-bound proposal through the ordinary asset consumer", async () => {
    const { t, seeded } = await createMediaReviewFixture();
    const { intent } = await createAndUpload(t, seeded);
    const storedIntent = await t.run((ctx) => ctx.db.get(intent.intentId));
    assert(storedIntent !== null);

    await assert.rejects(
      t.run(async (ctx) => {
        const { consumeProfileAssetUploads } = await import("../../convex/_profileAssets");
        await consumeProfileAssetUploads(ctx.db, {
          profileId: seeded.profileId,
          requestedBy: storedIntent.requestedBy,
          uploads: [{
            intentId: intent.intentId as Id<"profileAssetUploadIntents">,
            uploadToken: intent.uploadToken,
            placements: ["profile_image"],
          }],
          source: "community_submitted",
          now: NOW,
        });
      }),
      /requires an approved submission/i,
    );
  });

  it("excludes community proposals from owner capacity but includes legacy owner intents", async () => {
    const { t, seeded } = await createMediaReviewFixture();
    await t.withIdentity(seeded.contributorIdentity).mutation(
      api.profileMediaSubmissions.createUploadIntent,
      profileImageIntent(seeded, "proposal.webp"),
    );
    await t.run(async (ctx) => {
      await ctx.db.patch(seeded.profileId, { claimState: "claimed_verified" });
      for (let index = 0; index < 12; index += 1) {
        await ctx.db.insert("profileAssets", {
          profileId: seeded.profileId,
          storageKey: `profile-assets/claimed-${index}.webp`,
          mimeType: "image/webp",
          byteSize: 512,
          visibility: "public",
          source: "owner_authored",
          uploadedBy: { tokenIdentifier: "test:owner", issuer: "test", subject: "owner" },
          uploadedAt: NOW,
          state: "active",
          updatedAt: NOW,
        });
      }
      await assertProfileAssetIntentCapacity(ctx.db, seeded.profileId, Date.now(), 0);
      const now = Date.now();
      await ctx.db.insert("profileAssetUploadIntents", {
        uploadToken: "legacy-owner-upload",
        requestedBy: {
          tokenIdentifier: "test:owner",
          issuer: "test",
          subject: "owner",
        },
        targetProfileId: seeded.profileId,
        mimeType: "image/webp",
        byteSize: 512,
        storageKey: "profile-assets/legacy-owner-upload.webp",
        state: "pending",
        createdAt: now,
        expiresAt: now + 60_000,
        updatedAt: now,
      });
      await assert.rejects(
        () => assertProfileAssetIntentCapacity(ctx.db, seeded.profileId, now, 0),
        /up to 12 active media items/i,
      );
    });
  });
});
