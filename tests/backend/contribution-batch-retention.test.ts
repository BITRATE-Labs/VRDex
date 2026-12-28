import assert from "node:assert/strict";
import { it } from "node:test";
import { retainedBatchUsage } from "../../convex/_contributionCapacity";
import { internal } from "../../convex/_generated/api";
import { archiveBatch, fixture } from "./_contributionBatchFixture";

it("bounds envelope bytes and refuses incomplete admission counts while retaining replay and exact reconciliation", async () => {
  const f = await fixture(12 * 1024 * 1024);
  await f.t.run(async ctx => {
    const usage = await ctx.db.query("contributionManifestUsage").withIndex("by_actor", q => q.eq("actorUserId", f.s.contributorUserId)).unique();
    await ctx.db.patch(usage!._id, { retainedBatches: undefined });
    for (let n = 0; n < 12; n++) await ctx.db.insert("contributionBatches", {
      actorUserId: f.s.contributorUserId, idempotencyKey: `large-${n}`, label: "Legacy",
      archived: true, rowCount: 0, createdAt: n, payloadCleanupCursor: "x".repeat(900000),
    });
  });
  const usage = await f.t.run(ctx => retainedBatchUsage(ctx.db, f.s.contributorUserId, 1000));
  assert.equal(usage.isLowerBound, true);
  assert.ok(usage.count < 13);
  await assert.rejects(f.t.mutation(internal.contributionBatches.create, {
    ...f.authority, input: { idempotencyKey: "new", label: "Collection" },
  }), /BATCH_ENVELOPE_COUNT_INCOMPLETE/);
  assert.equal((await f.t.mutation(internal.contributionBatches.create, {
    ...f.authority, input: { idempotencyKey: "batch", label: "Collection" },
  })).batchId, f.batch.batchId);
  let cursor: string | null = null, count = 0;
  do {
    const page = await f.t.query(internal.contributionBatches.reconcilePage, { ...f.authority, kind: "batches", cursor });
    count += page.retainedBatches;
    cursor = page.isDone ? null : page.cursor;
  } while (cursor);
  assert.equal(count, 13);
});
it("bounds retained batch envelopes across archive and legacy rows while preserving replay", async () => {
  const f = await fixture();
  await f.t.run(async ctx => {
    const usage = await ctx.db.query("contributionManifestUsage").withIndex("by_actor", q => q.eq("actorUserId", f.s.contributorUserId)).unique();
    await ctx.db.patch(usage!._id, { retainedBatches: undefined });
    for (let n = 1; n < 1000; n++) await ctx.db.insert("contributionBatches", {
      actorUserId: f.s.contributorUserId, idempotencyKey: `legacy-${n}`, label: "Legacy",
      archived: true, rowCount: 0, createdAt: n,
    });
  });
  const create = { ...f.authority, input: { idempotencyKey: "over", label: "Over" } };
  await assert.rejects(f.t.mutation(internal.contributionBatches.create, create), /BATCH_ENVELOPE_LIMIT/);
  await archiveBatch(f);
  await assert.rejects(f.t.mutation(internal.contributionBatches.create, create), /BATCH_ENVELOPE_LIMIT/);
  assert.equal((await f.t.mutation(internal.contributionBatches.create, {
    ...f.authority, input: { idempotencyKey: "batch", label: "Collection" },
  })).batchId, f.batch.batchId);
  let cursor: string | null = null, retainedBatches = 0;
  do {
    const page = await f.t.query(internal.contributionBatches.reconcilePage, {
      ...f.authority, kind: "batches", cursor,
    });
    retainedBatches += page.retainedBatches;
    assert.equal(page.activeRows, 0);
    cursor = page.isDone ? null : page.cursor;
  } while (cursor);
  assert.equal(retainedBatches, 1000);
  try {
    const grant = await f.t.run(ctx => ctx.db.insert("accountFeatureGrants", {
      userId: f.s.contributorUserId, feature: "trusted_contributor", state: "active",
      grantedBy: { tokenIdentifier: "test:operator", issuer: "test", subject: "operator" },
      grantedAt: Date.now(), updatedAt: Date.now(),
    }));
    await f.t.mutation(internal.contributionBatches.create, create);
    await f.t.run(ctx => ctx.db.patch(grant, { state: "revoked", revokedAt: Date.now() }));
    await assert.rejects(f.t.mutation(internal.contributionBatches.create, {
      ...f.authority, input: { idempotencyKey: "downgraded", label: "Over" },
    }), /BATCH_ENVELOPE_LIMIT/);
  } finally {
    delete process.env.CONVEX_DEPLOYMENT;
  }
});

it("archives above a downgraded retained ceiling without releasing retained charges", async () => {
  const f = await fixture();
  await f.t.mutation(internal.contributionBatches.append, {
    ...f.authority,
    batchId: f.batch.batchId,
    items: [f.item],
  });
  await f.t.run(async (ctx) => {
    const usage = await ctx.db.query("contributionManifestUsage").unique();
    await ctx.db.patch(usage!._id, {
      activeRows: 1001,
      retainedRevisions: 10001,
      retainedBytes: 81920001,
    });
  });
  await archiveBatch(f);
  const usage = await f.t.run((ctx) =>
    ctx.db.query("contributionManifestUsage").unique(),
  );
  assert.equal(usage?.activeRows, 1000);
  assert.equal(usage?.retainedRevisions, 10001);
  assert.equal(usage?.retainedBytes, 81920001);
});

it("migrates old archived payload deadlines in bounded pages, preserving holds and unknown dates", async () => {
  const f = await fixture();
  await f.t.mutation(internal.contributionBatches.append, {
    ...f.authority,
    batchId: f.batch.batchId,
    items: [f.item, { ...f.item, itemKey: "held" }],
  });
  const archivedAt = Date.now() - 31 * 86400000;
  await f.t.run(async (ctx) => {
    await ctx.db.patch(f.batch.batchId, { archived: true, archivedAt });
    const revisions = await ctx.db.query("contributionItemRevisions").collect();
    await ctx.db.patch(revisions.find((r) => r.itemKey === "held")!._id, {
      legalHoldAt: Date.now(),
    });
    for (let i = 0; i < 41; i++)
      await ctx.db.insert("contributionBatches", {
        actorUserId: f.s.contributorUserId,
        idempotencyKey: `old-${i}`,
        label: "old",
        archived: true,
        rowCount: 0,
        createdAt: 1,
        ...(i === 40 ? {} : { archivedAt }),
      });
  });
  let cursor: string | null = null,
    updated = 0,
    unresolved = 0,
    pages = 0;
  for (;;) {
    const page = await f.t.mutation(
      internal.contributionOperations.backfillArchivedPayloads,
      { cursor },
    );
    pages++;
    updated += page.updated;
    unresolved += page.unresolved;
    if (page.isDone) break;
    cursor = page.cursor;
  }
  assert.equal(pages, 2);
  assert.equal(updated, 41);
  assert.equal(unresolved, 1);
  assert.equal(
    (await f.t.run((ctx) => ctx.db.get(f.batch.batchId)))?.payloadCleanupAfter,
    archivedAt + 30 * 86400000,
  );
  const expired = await f.t.mutation(
    internal.contributionOperations.expirePayloads,
    {},
  );
  assert.equal(expired.expired, 1);
  assert.equal(expired.held, 1);
  const batch = (await f.t.run((ctx) => ctx.db.get(f.batch.batchId)))!;
  assert.ok(batch.payloadCleanupAfter! > Date.now());
  await f.t.mutation(internal.contributionOperations.backfillArchivedPayloads, {
    cursor: null,
  });
  assert.equal(
    (await f.t.run((ctx) => ctx.db.get(f.batch.batchId)))?.payloadCleanupAfter,
    batch.payloadCleanupAfter,
  );
});

it("trusted envelope counter reaches 10000 without scanning retained payloads and preserves replay and archive", async () => {
  const f = await fixture(32000);
  await f.t.run(async ctx => {
    await ctx.db.insert("accountFeatureGrants", { userId: f.s.contributorUserId, feature: "trusted_contributor", state: "active",
      grantedBy: { tokenIdentifier: "test:operator", issuer: "test", subject: "operator" }, grantedAt: Date.now(), updatedAt: Date.now() });
    const usage = await ctx.db.query("contributionManifestUsage").withIndex("by_actor", q => q.eq("actorUserId", f.s.contributorUserId)).unique();
    await ctx.db.patch(usage!._id, { retainedBatches: 9000 });
  });
  for (let offset = 1; offset < 9000; offset += 250) await f.t.run(async ctx => {
    for (let i = offset; i < Math.min(offset + 250, 9000); i++) await ctx.db.insert("contributionBatches", {
      actorUserId: f.s.contributorUserId, idempotencyKey: `tracked-${i}`, label: "Tracked",
      archived: true, rowCount: 0, createdAt: i, payloadCleanupCursor: "x".repeat(1000),
    });
  });
  for (let i = 9000; i < 9999; i++) await f.t.mutation(internal.contributionBatches.create, {
    ...f.authority, input: { idempotencyKey: `tracked-${i}`, label: "Tracked" },
  });
  const outcomes = await Promise.allSettled(["last-a", "last-b"].map(idempotencyKey => f.t.mutation(internal.contributionBatches.create, {
    ...f.authority, input: { idempotencyKey, label: "Tracked" },
  })));
  assert.equal(outcomes.filter(result => result.status === "fulfilled").length, 1);
  assert.match(String((outcomes.find(result => result.status === "rejected") as PromiseRejectedResult).reason), /BATCH_ENVELOPE_LIMIT/);
  await archiveBatch(f);
  assert.equal((await f.t.mutation(internal.contributionBatches.create, { ...f.authority, input: { idempotencyKey: "batch", label: "Collection" } })).batchId, f.batch.batchId);
  await assert.rejects(f.t.mutation(internal.contributionBatches.create, { ...f.authority, input: { idempotencyKey: "over", label: "Over" } }), /BATCH_ENVELOPE_LIMIT/);
  assert.deepEqual(await f.t.run(ctx => retainedBatchUsage(ctx.db, f.s.contributorUserId, 100)), { count: 10000, isLowerBound: false });
});
