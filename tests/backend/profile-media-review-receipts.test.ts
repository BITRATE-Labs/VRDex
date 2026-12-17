import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";

import {
  enableMediaSubmissions,
  createMediaReviewFixture,
  NOW,
  createAndUpload,
} from "./_mediaReviewFixture";

enableMediaSubmissions();

type ReviewFixture = Awaited<ReturnType<typeof createMediaReviewFixture>>;

async function loadReview(
  t: ReviewFixture["t"],
  seeded: ReviewFixture["seeded"],
  submissionId: Id<"profileMediaSubmissions">,
) {
  const reviewer = t.withIdentity(seeded.moderatorIdentity);
  const detail = await reviewer.query(api.profileMediaSubmissions.reviewDetail, { submissionId });
  assert.ok(detail);
  return { reviewer, detail };
}

function galleryAsset(profileId: Id<"profiles">, storageKey: string) {
  return {
    profileId, storageKey, mimeType: "image/webp", byteSize: 100,
    visibility: "public" as const,
    source: "owner_authored" as const,
    uploadedBy: { tokenIdentifier: "test:owner", issuer: "test", subject: "owner" },
    uploadedAt: NOW,
    state: "active" as const,
    updatedAt: NOW,
  };
}

describe("shared review receipts", () => {
  it("commits once and replays the same receipt after a lost response", async () => {
    const { t, seeded } = await createMediaReviewFixture();
    const { intent } = await createAndUpload(t, seeded);
    const { reviewer, detail } = await loadReview(t, seeded, intent.submissionId);
    const command = {
      submissionId: intent.submissionId,
      expectedReviewVersion: detail.reviewVersion,
      decision: "approve" as const,
      privateReason: "Verified credit",
      idempotencyKey: "lost-response",
    };
    const first = await reviewer.mutation(
      api.profileMediaSubmissions.decideWithReceipt,
      command,
    );
    assert.equal(first.operationState, "committed");
    assert.deepEqual(
      await reviewer.mutation(
        api.profileMediaSubmissions.decideWithReceipt,
        command,
      ),
      first,
    );
    const second = await reviewer.mutation(
      api.profileMediaSubmissions.decideWithReceipt,
      { ...command, idempotencyKey: "second-review" },
    );
    assert.equal(second.code, "already_decided");
    const assets = await t.run((ctx) =>
      ctx.db.query("profileAssets").collect(),
    );
    assert.equal(assets.length, 1);
    assert.equal(
      (
        await reviewer.mutation(api.profileMediaSubmissions.decideWithReceipt, {
          ...command,
          privateReason: "Changed",
        })
      ).code,
      "idempotency_conflict",
    );
  });
  it("persists a stale refusal even after the profile is restored", async () => {
    const { t, seeded } = await createMediaReviewFixture();
    const { intent } = await createAndUpload(t, seeded);
    const { reviewer, detail } = await loadReview(t, seeded, intent.submissionId);
    await t.run((ctx) =>
      ctx.db.patch(seeded.profileId, { displayName: "Changed identity", updatedAt: NOW + 1 }),
    );
    const command = {
      submissionId: intent.submissionId,
      expectedReviewVersion: detail.reviewVersion,
      decision: "approve" as const,
      privateReason: "Verified credit",
      idempotencyKey: "stale",
    };
    const receipt = await reviewer.mutation(
      api.profileMediaSubmissions.decideWithReceipt,
      command,
    );
    assert.equal(receipt.code, "review_changed");
    await t.run((ctx) => ctx.db.patch(seeded.profileId, { displayName: "Community DJ", updatedAt: NOW }));
    assert.deepEqual(
      await reviewer.mutation(
        api.profileMediaSubmissions.decideWithReceipt,
        command,
      ),
      receipt,
    );
  });
});

it("persists capacity refusal after capacity becomes available", async () => {
  const { t, seeded } = await createMediaReviewFixture();
  const { intent } = await createAndUpload(t, seeded);
  const assets = await t.run(async (ctx) => {
    const result: Id<"profileAssets">[] = [];
    for (let i = 0; i < 12; i++)
      result.push(
        await ctx.db.insert("profileAssets", galleryAsset(seeded.profileId, `gallery/${i}.webp`)),
      );
    return result;
  });
  const { reviewer, detail } = await loadReview(t, seeded, intent.submissionId);
  const command = {
    submissionId: intent.submissionId,
    expectedReviewVersion: detail.reviewVersion,
    decision: "approve" as const,
    privateReason: "Ready",
    idempotencyKey: "full",
  };
  const receipt = await reviewer.mutation(
    api.profileMediaSubmissions.decideWithReceipt,
    command,
  );
  assert.equal(receipt.code, "capacity_exceeded");
  await t.run((ctx) => ctx.db.patch(assets[0]!, { state: "deleted" }));
  assert.deepEqual(
    await reviewer.mutation(
      api.profileMediaSubmissions.decideWithReceipt,
      command,
    ),
    receipt,
  );
  assert.equal(
    (await t.run((ctx) => ctx.db.get(intent.submissionId)))?.approvedAssetId,
    undefined,
  );
  assert.equal(
    (await t.run((ctx) => ctx.db.get(intent.intentId)))?.state,
    "uploaded",
  );
});

it("does not credit singleton retirement when the old asset still has a gallery placement", async () => {
  const { t, seeded } = await createMediaReviewFixture();
  await t.run(async (ctx) => {
    for (let i = 0; i < 12; i++) {
      const assetId = await ctx.db.insert("profileAssets", galleryAsset(seeded.profileId, `capacity/${i}.webp`));
      if (i === 0)
        for (const placement of ["profile_image", "gallery"] as const)
          await ctx.db.insert("profileAssetPlacements", {
            profileId: seeded.profileId,
            assetId,
            placement,
            position: 0,
            state: "active",
            updatedAt: NOW,
          });
    }
  });
  const { intent } = await createAndUpload(t, seeded);
  const { reviewer, detail } = await loadReview(t, seeded, intent.submissionId);
  const receipt = await reviewer.mutation(
    api.profileMediaSubmissions.decideWithReceipt,
    {
      submissionId: intent.submissionId,
      expectedReviewVersion: detail.reviewVersion,
      decision: "approve",
      privateReason: "Ready",
      idempotencyKey: "shared-placement-full",
    },
  );
  assert.equal(receipt.code, "capacity_exceeded");
  assert.equal(
    (await t.run((ctx) => ctx.db.get(intent.intentId)))?.state,
    "uploaded",
  );
});
