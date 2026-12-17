import assert from "node:assert/strict";
import { it } from "node:test";
import { api, internal } from "../../convex/_generated/api";
import { completedImageUpload, createAndUpload } from "./_mediaReviewFixture";
import {
  archiveBatch,
  assertNoContributionWrites,
  expireBatchForCleanup,
  fixture,
  profileImageItem,
} from "./_contributionBatchFixture";

it("identifies the stored revision scope for recovery before submitting with a narrower token", async () => {
  const f = await fixture();
  await f.t.mutation(internal.contributionBatches.append, { ...f.authority, batchId: f.batch.batchId, items: [f.item] });
  await f.t.run(ctx => ctx.db.patch(f.tokenId, { scopes: ["mcp:write", "assets:contribute"] }));
  await assert.rejects(f.t.mutation(internal.contributionBatches.submit, {
    ...f.authority, batchId: f.batch.batchId, itemKey: f.item.itemKey, expectedRevision: 1,
  }), { data: { code: "BATCH_DELEGATION_DENIED", requiredScope: "profile:contribute" } });
  assert.equal((await f.t.run(ctx => ctx.db.query("contributionItemAttempts").collect())).length, 0);
});
it("replays direct completion after actual batch payload purge with retained authority metadata", async () => {
  const f = await fixture();
  process.env.VRDEX_CONTRIBUTION_UPLOADS_ENABLED = "true";
  process.env.VRDEX_MEDIA_UPLOAD_CLEANUP_READY = "true";
  process.env.VRDEX_MEDIA_CLEANUP_URL = "https://example.test/api/internal/media-cleanup";
  process.env.VRDEX_MEDIA_CLEANUP_TOKEN = "test";
  process.env.VRDEX_PROFILE_MEDIA_SUBMISSIONS_ENABLED = "true";
  await f.t.mutation(internal.contributionBatches.append, {
    ...f.authority,
    batchId: f.batch.batchId,
    items: [profileImageItem(f, "url")],
  });
  const { transport, ...upload } = await f.t.mutation(
    internal.contributionBatches.mediaRequest,
    {
      ...f.authority,
      batchId: f.batch.batchId,
      itemKey: "image",
      expectedRevision: 1,
    },
  );
  const begun = await f.t.mutation(internal.contributionUploads.begin, {
    ...f.authority,
    ...upload,
  });
  assert.ok(begun.intentId);
  const claim = {
    ...f.authority,
    intentId: begun.intentId,
    processingToken: "worker",
    idempotencyKey: "complete",
  };
  await f.t.mutation(internal.contributionUploads.claim, claim);
  const complete = {
    ...claim,
    ...completedImageUpload(),
  };
  const receipt = await f.t.mutation(
    internal.contributionUploads.complete,
    complete,
  );
  const submission = (await f.t.run((ctx) =>
    ctx.db.query("profileMediaSubmissions").first(),
  ))!;
  await f.t
    .withIdentity(f.s.contributorIdentity)
    .mutation(api.profileMediaSubmissions.withdraw, {
      submissionId: submission._id,
    });
  await expireBatchForCleanup(f);
  assert.deepEqual(
    await f.t.mutation(internal.contributionOperations.expirePayloads, {}),
    { expired: 1, held: 0, scanned: 1 },
  );
  const revision = (await f.t.run((ctx) =>
    ctx.db.query("contributionItemRevisions").first(),
  ))!;
  assert.equal(revision.payload, "");
  assert.equal(revision.kind, "media");
  const reconciled = await f.t.query(internal.contributionBatches.reconcilePage, {
    ...f.authority, kind: "revisions", cursor: null,
  });
  assert.equal(reconciled.retainedRevisions, 0);
  assert.equal(reconciled.retainedBytes, 0);
  assert.deepEqual(
    (await f.t.mutation(internal.contributionUploads.claim, claim)).receipt,
    receipt,
  );
  assert.deepEqual(
    await f.t.mutation(internal.contributionUploads.complete, complete),
    receipt,
  );
  assert.equal(
    (
      await f.t.mutation(internal.contributionUploads.claim, {
        ...claim,
        idempotencyKey: "different",
      })
    ).receipt?.code,
    "UPLOAD_IDEMPOTENCY_CONFLICT",
  );
  await assert.rejects(
    f.t.mutation(internal.contributionUploads.claim, {
      ...claim,
      actorUserId: f.s.moderatorUserId,
    }),
    /UNAVAILABLE/,
  );
  await f.t.run((ctx) => ctx.db.patch(f.tokenId, { status: "revoked" }));
  await assert.rejects(
    f.t.mutation(internal.contributionUploads.claim, claim),
    /DELEGATION/,
  );
  await f.t.run(async (ctx) => {
    await ctx.db.patch(f.tokenId, { status: "active" });
    await ctx.db.patch(revision._id, { kind: undefined });
  });
  await assert.rejects(
    f.t.mutation(internal.contributionUploads.claim, claim),
    /UPLOAD_BATCH_UNAVAILABLE/,
  );
});
it("replays committed and refused receipts after actual archived payload expiry", async () => {
  for (const refused of [false, true]) {
    const f = await fixture();
    await f.t.mutation(internal.contributionBatches.append, {
      ...f.authority,
      batchId: f.batch.batchId,
      items: [
        {
          ...f.item,
          ...(refused
            ? { source: { ...f.item.source, publication: "private_only" } }
            : {}),
        },
      ],
    });
    const args = {
      ...f.authority,
      batchId: f.batch.batchId,
      itemKey: "links",
      expectedRevision: 1,
    };
    const receipt = await f.t.mutation(
      internal.contributionBatches.submit,
      args,
    );
    await expireBatchForCleanup(f);
    assert.equal(
      (await f.t.mutation(internal.contributionOperations.expirePayloads, {}))
        .expired,
      1,
    );
    assert.deepEqual(
      await f.t.mutation(internal.contributionBatches.submit, args),
      receipt,
    );
    await f.t.run((ctx) =>
      ctx.db.insert("oauthAccessTokens", {
        tokenId: "replacement",
        clientId: "replacement",
        subjectType: "user",
        userId: f.s.contributorUserId,
        resource: "https://example.test/mcp",
        scopes: ["mcp:read", "mcp:write", "profile:contribute"],
        status: "active",
        issuedAt: Date.now(),
        expiresAt: Date.now() + 600000,
      }),
    );
    assert.deepEqual(
      await f.t.mutation(internal.contributionBatches.submit, {
        ...args,
        oauthClientId: "replacement",
        oauthTokenId: "replacement",
      }),
      receipt,
    );
    assert.equal(
      (
        await f.t.run((ctx) =>
          ctx.db.query("contributionItemAttempts").collect(),
        )
      ).length,
      1,
    );
    await f.t.run((ctx) => ctx.db.patch(f.tokenId, { status: "revoked" }));
    await assert.rejects(
      f.t.mutation(internal.contributionBatches.submit, args),
      /DELEGATION/,
    );
  }
});
it("allows correction after actual submission expiry while active attempts stay blocked", async () => {
  const f = await fixture();
  process.env.VRDEX_PROFILE_MEDIA_SUBMISSIONS_ENABLED = "true";
  process.env.VRDEX_PROFILE_MEDIA_DIRECT_UPLOAD_ENABLED = "true";
  process.env.VRDEX_PROFILE_MEDIA_KIT_ENABLED = "true";
  const { intent } = await createAndUpload(f.t, f.s);
  await f.t.mutation(internal.contributionBatches.append, {
    ...f.authority,
    batchId: f.batch.batchId,
    items: [f.item],
  });
  await f.t.run(async (ctx) => {
    const rev = (await ctx.db.query("contributionItemRevisions").first())!;
    await ctx.db.insert("contributionItemAttempts", {
      actorUserId: f.s.contributorUserId,
      revisionId: rev._id,
      oauthClientId: "client",
      submissionId: intent.submissionId,
      receipt: { operationId: "test", operationState: "committed" },
      createdAt: Date.now(),
    });
  });
  const args = {
    ...f.authority,
    batchId: f.batch.batchId,
    itemKey: "links",
    expectedRevision: 1,
    item: f.item,
  };
  await assert.rejects(
    f.t.mutation(internal.contributionBatches.revise, args),
    /NOT_TERMINAL/,
  );
  await f.t.run(async (ctx) => {
    await ctx.db.patch(intent.submissionId, { expiresAt: Date.now() - 1 });
    const { prepareDueBlobCleanupCore } =
      await import("../../convex/profileMediaSubmissions");
    await prepareDueBlobCleanupCore(ctx, {
      issuer: "test",
      subject: "operator",
      tokenIdentifier: "test:operator",
    });
  });
  assert.equal(
    (await f.t.run((ctx) => ctx.db.get(intent.submissionId)))?.status,
    "superseded",
  );
  assert.equal(
    (await f.t.mutation(internal.contributionBatches.revise, args)).revision,
    2,
  );
});

it("links media admission and completion to one exact revision and follows a created profile", async () => {
  const f = await fixture();
  process.env.VRDEX_CONTRIBUTION_UPLOADS_ENABLED = "true";
  process.env.VRDEX_MEDIA_UPLOAD_CLEANUP_READY = "true";
  process.env.VRDEX_MEDIA_CLEANUP_URL = "https://example.test/api/internal/media-cleanup";
  process.env.VRDEX_MEDIA_CLEANUP_TOKEN = "test";
  process.env.VRDEX_PROFILE_MEDIA_SUBMISSIONS_ENABLED = "true";
  const create = {
    kind: "profile_create",
    itemKey: "new",
    source: f.item.source,
    identity: {
      resolution: "new_identity",
      evidence: "Public identity inspected",
    },
    profile: { profileType: "community", displayName: "New Club" },
  };
  const media = {
    kind: "media",
    itemKey: "logo",
    source: f.item.source,
    dependsOnItemKey: "new",
    placement: "primary_logo",
    transport: "local",
    credit: "Artist",
    contentType: "image/png",
    byteLength: 512,
    sha256: "a".repeat(64),
  };
  await f.t.mutation(internal.contributionBatches.append, {
    ...f.authority,
    batchId: f.batch.batchId,
    items: [create, media],
  });
  const input = {
    ...f.authority,
    batchId: f.batch.batchId,
    itemKey: "logo",
    expectedRevision: 1,
  };
  await assert.rejects(
    f.t.mutation(internal.contributionBatches.mediaRequest, input),
    /DEPENDENCY/,
  );
  const created = await f.t.mutation(internal.contributionBatches.submit, {
    ...input,
    itemKey: "new",
  });
  const request = await f.t.mutation(
    internal.contributionBatches.mediaRequest,
    input,
  );
  assert.equal(request.profileId, created.resourceId);
  assert.equal(request.placement, "primary_logo");
  const { transport, ...upload } = request;
  const begun = await f.t.mutation(internal.contributionUploads.begin, {
    ...f.authority,
    ...upload,
  });
  await assert.rejects(
    f.t.mutation(internal.contributionUploads.begin, {
      ...f.authority,
      ...upload,
      sha256: "b".repeat(64),
    }),
    /CONFLICT/,
  );
  await assert.rejects(
    f.t.mutation(internal.contributionBatches.revise, {
      ...input,
      item: media,
    }),
    /NOT_TERMINAL/,
  );
  const page = await f.t.query(internal.contributionBatches.items, {
    ...f.authority,
    batchId: f.batch.batchId,
    limit: 40,
    cursor: null,
  });
  assert.equal(
    page.page.find((r) => r.itemKey === "logo")?.mediaStatus,
    "upload_pending",
  );
  const claim = {
    ...f.authority,
    intentId: begun.intentId,
    processingToken: "worker",
    idempotencyKey: "seal",
  };
  await f.t.mutation(internal.contributionUploads.claim, claim);
  await archiveBatch(f);
  const receipt = await f.t.mutation(internal.contributionUploads.complete, {
    ...claim,
    ...completedImageUpload(),
  });
  assert.equal(receipt.operationState, "committed");
  const attempts = await f.t.run((ctx) =>
    ctx.db.query("contributionItemAttempts").collect(),
  );
  assert.equal(attempts.length, 2);
});

it("replays pending URL admission and rejects cross-item upload keys", async () => {
  const f = await fixture();
  process.env.VRDEX_CONTRIBUTION_UPLOADS_ENABLED = "true";
  process.env.VRDEX_MEDIA_UPLOAD_CLEANUP_READY = "true";
  process.env.VRDEX_MEDIA_CLEANUP_URL = "https://example.test/api/internal/media-cleanup";
  process.env.VRDEX_MEDIA_CLEANUP_TOKEN = "test";
  process.env.VRDEX_PROFILE_MEDIA_SUBMISSIONS_ENABLED = "true";
  const media = profileImageItem(f, "url");
  await f.t.mutation(internal.contributionBatches.append, {
    ...f.authority,
    batchId: f.batch.batchId,
    items: [media, { ...media, itemKey: "second" }],
  });
  const input = {
    ...f.authority,
    batchId: f.batch.batchId,
    itemKey: "image",
    expectedRevision: 1,
  };
  const { transport, ...request } = await f.t.mutation(
    internal.contributionBatches.mediaRequest,
    input,
  );
  await f.t.mutation(internal.contributionUploads.begin, {
    ...f.authority,
    ...request,
  });
  assert.equal(
    (await f.t.mutation(internal.contributionBatches.submit, input)).code,
    "URL_UPLOAD_REQUIRED",
  );
  const second = await f.t.mutation(internal.contributionBatches.mediaRequest, {
    ...input,
    itemKey: "second",
  });
  const { transport: ignored, ...secondRequest } = second;
  await assert.rejects(
    f.t.mutation(internal.contributionUploads.begin, {
      ...f.authority,
      ...secondRequest,
      idempotencyKey: request.idempotencyKey,
    }),
    /CONFLICT/,
  );
});

it("does not create a linked item attempt when the actor's refusal budget is full", async () => {
  const f = await fixture();
  Object.assign(process.env, {
    VRDEX_CONTRIBUTION_UPLOADS_ENABLED: "true",
    VRDEX_MEDIA_UPLOAD_CLEANUP_READY: "true",
    VRDEX_MEDIA_CLEANUP_URL: "https://example.test/api/internal/media-cleanup",
    VRDEX_MEDIA_CLEANUP_TOKEN: "test",
    VRDEX_PROFILE_MEDIA_SUBMISSIONS_ENABLED: "true",
  });
  await f.t.mutation(internal.contributionBatches.append, {
    ...f.authority,
    batchId: f.batch.batchId,
    items: [profileImageItem(f, "local")],
  });
  const { transport: _transport, ...request } = await f.t.mutation(
    internal.contributionBatches.mediaRequest,
    { ...f.authority, batchId: f.batch.batchId, itemKey: "image", expectedRevision: 1 },
  );
  await f.t.run(async ctx => {
    for (let i = 0; i < 256; i++) await ctx.db.insert("contributionAdmissionRefusals", {
      actorUserId: f.s.contributorUserId, clientId: "client", key: `old-${i}`,
      fingerprint: "old", receipt: { operationId: `old-${i}`,
        operationState: "refused", code: "CONTRIBUTION_ACTOR_BYTES" }, createdAt: 1,
    });
    await ctx.db.insert("contributionCapacity", {
      scope: `actor:${f.s.contributorUserId}`, bytes: 0, processing: 0, byteLimit: 0,
    });
  });
  await assert.rejects(f.t.mutation(internal.contributionUploads.begin, {
    ...f.authority, ...request,
  }), /UPLOAD_REFUSAL_RECEIPT_LIMIT/);
  assert.equal((await f.t.run(ctx => ctx.db.query("contributionItemAttempts").collect())).length, 0);
});

it("rolls publication back when storing its receipt unexpectedly fails", async () => {
  const f = await fixture();
  await f.t.mutation(internal.contributionBatches.append, {
    ...f.authority,
    batchId: f.batch.batchId,
    items: [
      {
        kind: "profile_create",
        itemKey: "new",
        source: f.item.source,
        identity: { resolution: "new_identity", evidence: "Public evidence" },
        profile: { profileType: "person", displayName: "Transaction DJ" },
      },
    ],
  });
  const { submit } = await import("../../convex/contributionBatches");
  await assert.rejects(
    f.t.run(async (ctx) => {
      const insert = ctx.db.insert.bind(ctx.db);
      const db = new Proxy(ctx.db, {
        get(target, key) {
          if (key === "insert")
            return async (
              table: Parameters<typeof insert>[0],
              value: Parameters<typeof insert>[1],
            ) => {
              if (table === "contributionItemAttempts")
                throw Error("Receipt storage failed");
              return insert(table, value);
            };
          return Reflect.get(target, key);
        },
      });
      return submit._handler(
        { ...ctx, db },
        {
          ...f.authority,
          batchId: f.batch.batchId,
          itemKey: "new",
          expectedRevision: 1,
        },
      );
    }),
    /Receipt storage failed/,
  );
  await assertNoContributionWrites(f);
});
