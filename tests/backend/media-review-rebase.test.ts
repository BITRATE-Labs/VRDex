import assert from "node:assert/strict";
import { it } from "node:test";
import { convexTest } from "convex-test";
import { api, internal } from "../../convex/_generated/api";
import {
  modules,
  schema,
  seed,
  createAndUpload,
  NOW,
} from "./_mediaReviewFixture";
import { decideSelectedReviews } from "../../packages/api-contracts/src/media-review";
import { fixture } from "./_mediaReviewAssignmentFixture";
import { activeOwner } from "./_communityRecords";

it("compares the effective alternate managed slot for person and community without changing decision placement", async () => {
  for (const type of ["person", "community"] as const) {
    const t = convexTest({ schema, modules });
    const s = await seed(t, type);
    const { intent } = await createAndUpload(t, s);
    const alt = type === "person" ? "primary_logo" : "profile_image";
    const assetId = await t.run(async (ctx) => {
      await ctx.db.patch(intent.submissionId, {
        requestedPlacement:
          type === "person" ? "profile_image" : "primary_logo",
      });
      const assetId = await ctx.db.insert("profileAssets", {
        profileId: s.profileId,
        storageKey: "alternate.webp",
        downloadStorageKey: "alternate.png",
        mimeType: "image/webp",
        downloadMimeType: "image/png",
        downloadContentSha256: "c".repeat(64),
        contentSha256: "c".repeat(64),
        byteSize: 100,
        visibility: "public",
        source: "owner_authored",
        uploadedBy: {
          issuer: "test",
          subject: "owner",
          tokenIdentifier: "test:owner",
        },
        uploadedAt: Date.now(),
        state: "active",
        updatedAt: Date.now(),
      });
      await ctx.db.insert("profileAssetPlacements", {
        profileId: s.profileId,
        assetId,
        placement: alt,
        position: 0,
        state: "active",
        updatedAt: Date.now(),
      });
      return assetId;
    });
    const args = {
      actorUserId: s.moderatorUserId,
      emailVerified: true,
      emailVerificationAttestedAt: Date.now(),
      submissionId: intent.submissionId,
    };
    const d = await t.query(
      internal.profileMediaSubmissions.reviewDetailForMcpActor,
      args,
    );
    assert.equal(d?.currentPlacement, null);
    assert.equal(d?.currentImage?.kind, "managed");
    if (d?.currentImage?.kind === "managed")
      assert.equal(d.currentImage.assetId, assetId);
    assert.equal(
      (await t.query(internal.profileMediaSubmissions.currentForMcpActor, args))
        ?.storageKey,
      "alternate.png",
    );
    const reviewer = t.withIdentity(s.moderatorIdentity);
    const storageArgs = { submissionId: intent.submissionId, assetId, expectedReviewVersion: d!.reviewVersion };
    assert.equal((await reviewer.query(api.profileMediaSubmissions.getCurrentForStorage, storageArgs))?.storageKey, "alternate.png");
    assert.equal(await reviewer.query(api.profileMediaSubmissions.getCurrentForStorage, { ...storageArgs, expectedReviewVersion: "stale" }), null);
    await assert.rejects(t.withIdentity(s.contributorIdentity).query(api.profileMediaSubmissions.getCurrentForStorage, storageArgs), /ACCESS_REQUIRED/);
    await t.run(ctx => ctx.db.patch(s.profileId, { publicSurfacingState: "opted_out" }));
    const privateDetail = await reviewer.query(api.profileMediaSubmissions.reviewDetail, { submissionId: intent.submissionId });
    const privateArgs = { ...storageArgs, expectedReviewVersion: privateDetail!.reviewVersion };
    assert.equal((await reviewer.query(api.profileMediaSubmissions.getCurrentForStorage, privateArgs))?.storageKey, "alternate.png");
    assert.equal(await reviewer.query(api.profileMediaSubmissions.getCurrentForStorage, storageArgs), null);
    await t.run(async ctx => {
      await ctx.db.patch(s.profileId, { claimState: "claimed_verified" });
      await ctx.db.insert("profileOwners", activeOwner(s.profileId, s.contributorUserId, NOW));
    });
    const owner = t.withIdentity(s.contributorIdentity);
    const ownerDetail = await owner.query(api.profileMediaSubmissions.reviewDetail, { submissionId: intent.submissionId });
    assert.equal((await owner.query(api.profileMediaSubmissions.getCurrentForStorage, { ...storageArgs, expectedReviewVersion: ownerDetail!.reviewVersion }))?.storageKey, "alternate.png");
  }
});
it("refuses assigned approval of a private replacement with a stable receipt, including the legacy decision", async () => {
  const f = await fixture();
  const assetId = await f.t.run(async (ctx) => {
    const id = await ctx.db.insert("profileAssets", {
      profileId: f.s.profileId,
      storageKey: "private.webp",
      mimeType: "image/webp",
      byteSize: 100,
      visibility: "private",
      state: "active",
      source: "owner_authored",
      uploadedAt: NOW,
      updatedAt: NOW,
      uploadedBy: { issuer: "test", subject: "owner", tokenIdentifier: "test:owner" },
    });
    await ctx.db.insert("profileAssetPlacements", {
      profileId: f.s.profileId, assetId: id, placement: "profile_image",
      position: 0, state: "active", updatedAt: NOW,
    });
    await ctx.db.patch(f.intent.submissionId, { requestKind: "identity_placement", requestedPlacement: "profile_image", targetPlacementAssetId: id });
    return id;
  });
  const detail = await f.actor.query(api.profileMediaSubmissions.reviewDetail, {
    submissionId: f.intent.submissionId,
  });
  assert.ok(detail);
  assert.equal(detail.currentPlacement, null);
  assert.equal(await f.actor.query(api.profileMediaSubmissions.getCurrentForStorage, {
    submissionId: f.intent.submissionId,
    assetId,
    expectedReviewVersion: detail.reviewVersion,
  }), null);
  const command = {
    submissionId: f.intent.submissionId,
    expectedReviewVersion: detail.reviewVersion,
    decision: "approve" as const,
    privateReason: "Reviewed",
    idempotencyKey: "private-replacement",
  };
  const refused = await f.actor.mutation(api.profileMediaSubmissions.decideWithReceipt, command);
  assert.equal(refused.operationState, "refused");
  assert.equal(refused.code, "private_replacement_requires_owner_or_admin");
  assert.deepEqual(await f.actor.mutation(api.profileMediaSubmissions.decideWithReceipt, command), refused);
  await assert.rejects(f.actor.mutation(api.profileMediaSubmissions.decide, {
    submissionId: f.intent.submissionId,
    decision: "approve",
    expectedProfileUpdatedAt: NOW,
    privateReason: "Reviewed",
  }), /private replacement/i);
  assert.equal((await f.t.run((ctx) => ctx.db.get(assetId)))?.state, "active");
  assert.equal((await f.t.run((ctx) => ctx.db.get(f.intent.submissionId)))?.status, "submitted");
  await f.t.run((ctx) => ctx.db.patch(f.grantId, { feature: "super_admin" }));
  const approved = await f.actor.mutation(api.profileMediaSubmissions.decideWithReceipt, {
    ...command, idempotencyKey: "admin-private-replacement",
  });
  assert.equal(approved.operationState, "committed");
});
it("rebases target changes explicitly, increments version and refuses donor or claimed target", async () => {
  const f = await fixture();
  const args = { submissionId: f.intent.submissionId };
  await f.t.run((ctx) => ctx.db.patch(f.s.profileId, { updatedAt: NOW + 1 }));
  const before = await f.actor.query(
    api.profileMediaSubmissions.reviewDetail,
    args,
  );
  assert.ok(before);
  const r = await f.actor.mutation(api.profileMediaSubmissions.rebase, {
    ...args,
    expectedReviewVersion: before.reviewVersion,
    idempotencyKey: "rebase",
  });
  assert.equal(r.operationState, "committed");
  const after = await f.actor.query(
    api.profileMediaSubmissions.reviewDetail,
    args,
  );
  assert.ok(after);
  assert.notEqual(after.reviewVersion, before.reviewVersion);
  assert.equal(after.targetProfileUpdatedAt, NOW + 1);
  assert.equal(
    (await f.t.run((ctx) => ctx.db.get(f.intent.submissionId)))?.status,
    "submitted",
  );
  await assert.rejects(
    f.t
      .withIdentity(f.s.contributorIdentity)
      .mutation(api.profileMediaSubmissions.rebase, {
        ...args,
        expectedReviewVersion: after.reviewVersion,
        idempotencyKey: "donor",
      }),
  );
  await f.t.run((ctx) =>
    ctx.db.patch(f.s.profileId, { claimState: "claimed_verified" }),
  );
  await assert.rejects(
    f.actor.mutation(api.profileMediaSubmissions.rebase, {
      ...args,
      expectedReviewVersion: after.reviewVersion,
      idempotencyKey: "claimed",
    }),
  );
});
it("placement changes require a new explicit rebase and previously viewed versions fail", async () => {
  const f = await fixture();
  await f.t.run(ctx => ctx.db.patch(f.intent.submissionId, { requestKind: "identity_placement", requestedPlacement: "profile_image" }));
  const args = { submissionId: f.intent.submissionId };
  const before = await f.actor.query(
    api.profileMediaSubmissions.reviewDetail,
    args,
  );
  assert.ok(before);
  await f.t.run(async (ctx) => {
    const assetId = await ctx.db.insert("profileAssets", {
      profileId: f.s.profileId,
      state: "active",
      visibility: "public",
      source: "owner_authored",
      storageKey: "current.png",
      mimeType: "image/png",
      byteSize: 100,
      uploadedBy: {
        tokenIdentifier: "test:reviewer",
        subject: "reviewer",
        issuer: "test",
      },
      uploadedAt: NOW,
      updatedAt: NOW,
    });
    await ctx.db.insert("profileAssetPlacements", {
      profileId: f.s.profileId,
      assetId,
      placement: "profile_image",
      state: "active",
      position: 0,
      updatedAt: NOW,
    });
  });
  const stale = await f.actor.mutation(api.profileMediaSubmissions.rebase, {
    ...args,
    expectedReviewVersion: before.reviewVersion,
    idempotencyKey: "stale",
  });
  assert.equal(stale.code, "review_changed");
  const current = await f.actor.query(
    api.profileMediaSubmissions.reviewDetail,
    args,
  );
  assert.ok(current);
  const r = await f.actor.mutation(api.profileMediaSubmissions.rebase, {
    ...args,
    expectedReviewVersion: current.reviewVersion,
    idempotencyKey: "placement",
  });
  assert.equal(r.operationState, "committed");
  const audit = await f.t.run((ctx) =>
    ctx.db.query("mediaReviewRebases").first(),
  );
  assert.ok(audit?.currentPlacementAssetId);
  assert.equal(audit.priorPlacementAssetId, undefined);
});
it("commits each selected item independently across a transaction rollback", async () => {
  const f = await fixture();
  await f.t.run((ctx) => ctx.db.patch(f.grantId, { feature: "super_admin" }));
  const second = await createAndUpload(f.t, await seed(f.t), "second-hash");
  const firstDetail = await f.actor.query(
    api.profileMediaSubmissions.reviewDetail,
    { submissionId: f.intent.submissionId },
  );
  const secondDetail = await f.actor.query(
    api.profileMediaSubmissions.reviewDetail,
    { submissionId: second.intent.submissionId },
  );
  assert.ok(firstDetail && secondDetail);
  const decisions = [
    {
      submissionId: f.intent.submissionId,
      expectedReviewVersion: firstDetail.reviewVersion,
      decision: "reject" as const,
      privateReason: "Examined one",
      publicReason: "Declined",
      idempotencyKey: "one",
    },
    {
      submissionId: second.intent.submissionId,
      expectedReviewVersion: secondDetail.reviewVersion,
      decision: "reject" as const,
      privateReason: "Examined two",
      publicReason: "Declined",
      idempotencyKey: "two",
    },
  ];
  const result = await decideSelectedReviews({ decisions }, async (input) => {
    if (input.idempotencyKey === "one") {
      return await f.t.run(async (ctx) => {
        const { decideReviewCommand } =
          await import("../../convex/_mediaReview");
        const { trustedReviewActor } =
          await import("../../convex/_mediaReview");
        await decideReviewCommand(
          ctx,
          input,
          await trustedReviewActor(ctx, f.s.moderatorUserId, {
            emailVerified: true,
            emailVerificationAttestedAt: Date.now(),
          }),
        );
        throw new Error("Injected transaction failure");
      });
    }
    return await f.actor.mutation(
      api.profileMediaSubmissions.decideWithReceipt,
      { ...input, submissionId: second.intent.submissionId },
    );
  });
  assert.deepEqual(
    result.receipts.map((r) => r.operationState),
    ["in_progress", "committed"],
  );
  assert.equal(
    (await f.t.run((ctx) => ctx.db.get(f.intent.submissionId)))?.status,
    "submitted",
  );
  assert.equal(
    (await f.t.run((ctx) => ctx.db.get(second.intent.submissionId)))?.status,
    "rejected",
  );
  assert.equal(
    (await f.t.run((ctx) => ctx.db.query("mediaReviewReceipts").collect()))
      .length,
    1,
  );
});
