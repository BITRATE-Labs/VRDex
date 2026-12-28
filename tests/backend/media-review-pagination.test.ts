import assert from "node:assert/strict";
import { it } from "node:test";
import { api } from "../../convex/_generated/api";
import { NOW } from "./_mediaReviewFixture";
import {
  readScopedPagination,
  writeScopedPagination,
} from "../../convex/_reviewCursor";
import { fixture } from "./_mediaReviewAssignmentFixture";

it("pages own lifecycle beyond forty, isolates cursors and provides an ordinary contributor exact lookup", async () => {
  const f = await fixture();
  await f.t.run(async (ctx) => {
    const row = (await ctx.db.get(f.intent.submissionId))!;
    const { _id, _creationTime, ...value } = row;
    for (let i = 0; i < 45; i++)
      await ctx.db.insert("profileMediaSubmissions", {
        ...value,
        status: i % 2 ? "rejected" : "approved",
        createdAt: Date.now() + i,
        publicDisposition: `result-${i}`,
        uploadIntentId: undefined,
      });
  });
  const actor = f.t.withIdentity(f.s.contributorIdentity);
  const first = await actor.query(api.profileMediaSubmissions.listMinePage, {
    paginationOpts: { cursor: null, numItems: 40 },
  });
  assert.equal(first.page.length, 40);
  assert.equal(first.isDone, false);
  const next = await actor.query(api.profileMediaSubmissions.listMinePage, {
    paginationOpts: { cursor: first.continueCursor, numItems: 40 },
  });
  assert.equal(next.page.length, 6);
  await assert.rejects(
    f.actor.query(api.profileMediaSubmissions.listMinePage, {
      paginationOpts: { cursor: first.continueCursor, numItems: 40 },
    }),
    /CURSOR/,
  );
  const filtered = await actor.query(api.profileMediaSubmissions.listMinePage, {
    status: "rejected",
    paginationOpts: { cursor: null, numItems: 40 },
  });
  assert.equal(filtered.page.length, 22);
  const exact = await actor.query(api.profileMediaSubmissions.getMine, {
    submissionId: f.intent.submissionId,
  });
  assert.ok(exact?.reviewVersion);
  assert.equal(exact?.batchId, f.batchId);
  assert.equal(
    await f.actor.query(api.profileMediaSubmissions.getMine, {
      submissionId: f.intent.submissionId,
    }),
    null,
  );
  const batch = await actor.query(api.profileMediaSubmissions.listMinePage, {
    batchId: f.batchId,
    paginationOpts: { cursor: null, numItems: 40 },
  });
  assert.ok(batch.page.every((row) => row.batchId === f.batchId));
});
it("binds review cursors to authenticated actors, batches and status filters", async () => {
  const f = await fixture();
  const second = await f.t.run(async (ctx) => {
    const id = await ctx.db.insert("contributionBatches", {
      actorUserId: f.s.contributorUserId,
      idempotencyKey: "second",
      label: "Second",
      archived: false,
      rowCount: 0,
      createdAt: NOW,
    });
    await ctx.db.insert("contributionBatchReviewers", {
      batchId: id,
      reviewerUserId: f.s.moderatorUserId,
      active: true,
      expiresAt: Date.now() + 60000,
    });
    return id;
  });
  const page = await f.actor.query(api.profileMediaSubmissions.listForReview, {
    batchId: f.batchId,
    paginationOpts: { cursor: null, numItems: 1 },
  });
  assert.equal(page.page.length, 1);
  await assert.rejects(
    f.actor.query(api.profileMediaSubmissions.listForReview, {
      batchId: second,
      paginationOpts: { cursor: page.continueCursor, numItems: 1 },
    }),
    /CURSOR/,
  );
  await assert.rejects(
    f.actor.query(api.profileMediaSubmissions.listForReview, {
      batchId: f.batchId,
      status: "rejected",
      paginationOpts: { cursor: page.continueCursor, numItems: 1 },
    }),
    /CURSOR/,
  );
  await assert.rejects(
    f.t
      .withIdentity(f.s.contributorIdentity)
      .query(api.profileMediaSubmissions.listForReview, {
        batchId: f.batchId,
        paginationOpts: { cursor: null, numItems: 1 },
      }),
    /BATCH_UNAVAILABLE/,
  );
  await f.t.run((ctx) => ctx.db.patch(f.assignmentId, { active: false }));
  await assert.rejects(
    f.actor.query(api.profileMediaSubmissions.listForReview, {
      batchId: f.batchId,
      paginationOpts: { cursor: page.continueCursor, numItems: 1 },
    }),
    /BATCH_UNAVAILABLE/,
  );
});
it("returns twenty ordinary assigned submissions in one requested source page", async () => {
  const f = await fixture();
  await f.t.run(async ctx => {
    const { _id, _creationTime, ...fields } = (await ctx.db.get(f.intent.submissionId))!;
    for (let n = 0; n < 19; n++) {
      const submissionId = await ctx.db.insert("profileMediaSubmissions", { ...fields, createdAt: NOW + n });
      const revisionId = await ctx.db.insert("contributionItemRevisions", {
        actorUserId: f.s.contributorUserId, batchId: f.batchId, itemKey: `ordinary-${n}`, revision: 1,
        payload: "{}", bytes: 2, createdAt: NOW,
      });
      await ctx.db.insert("contributionItemAttempts", { actorUserId: f.s.contributorUserId, revisionId,
        oauthClientId: "fixture", submissionId, receipt: { operationId: `ordinary-${n}`, operationState: "committed" }, createdAt: NOW });
    }
  });
  const page = await f.actor.query(api.profileMediaSubmissions.listForReview, {
    batchId: f.batchId, paginationOpts: { cursor: null, numItems: 20 },
  });
  assert.equal(page.page.length, 20); assert.equal(page.isDone, true);
  assert.equal(new Set(page.page.map(row => row.submissionId)).size, 20);
});
async function addOrdinaryRangeSources(f: Awaited<ReturnType<typeof fixture>>, count: number, prefix: string) {
  return await f.t.run(async ctx => {
    const { _id, _creationTime, ...fields } = (await ctx.db.get(f.intent.submissionId))!;
    const ids = [];
    for (let n = 0; n < count; n++) {
      const submissionId = await ctx.db.insert("profileMediaSubmissions", { ...fields, createdAt: NOW + n });
      ids.push(submissionId);
      const itemKey = `${prefix}-${String(n).padStart(3, "0")}`;
      const revisionId = await ctx.db.insert("contributionItemRevisions", {
        actorUserId: f.s.contributorUserId, batchId: f.batchId, itemKey,
        revision: 1, payload: "{}", bytes: 2, createdAt: NOW,
      });
      await ctx.db.insert("contributionItemAttempts", { actorUserId: f.s.contributorUserId, revisionId,
        oauthClientId: "fixture", submissionId, receipt: { operationId: itemKey, operationState: "committed" }, createdAt: NOW });
    }
    return ids;
  });
}
for (const numItems of [1, 40]) {
  it(`bounds a native eighty-row endpoint and traverses all eighty/81 assigned rows at page size ${numItems}`, async () => {
    const f = await fixture();
    const added = await addOrdinaryRangeSources(f, 80, "range");
    const get = (cursor: string | null, size: number, endCursor?: string, maximumRowsRead?: number) =>
      f.actor.query(api.profileMediaSubmissions.listForReview, { batchId: f.batchId,
        paginationOpts: { cursor, numItems: size, ...(endCursor === undefined ? {} : { endCursor }),
          ...(maximumRowsRead === undefined ? {} : { maximumRowsRead }) } });
    const first = await get(null, 40); const second = await get(first.continueCursor, 40);
    assert.equal(first.page.length, 40); assert.equal(second.page.length, 40);
    const endpoint = second.continueCursor;
    const ranged = await get(null, numItems, endpoint, 1000);
    assert.equal(ranged.page.length, numItems);
    const initialCheckpoint = JSON.parse(JSON.parse(ranged.continueCursor).cursor);
    assert.equal(ranged.page.length + initialCheckpoint.revisionIds.length, 40);
    const collect = async (endCursor?: string) => {
      const ids = ranged.page.map(row => row.submissionId);
      let page = ranged;
      for (let n = 0; !page.isDone && n < 100; n++) {
        const checkpoint = JSON.parse(JSON.parse(page.continueCursor).cursor);
        assert.ok(checkpoint.revisionIds.length <= 40);
        assert.ok(checkpoint.submissionIds === null || checkpoint.submissionIds.length <= 11);
        assert.ok(page.continueCursor.length <= 8192);
        page = await get(page.continueCursor, numItems, endCursor);
        assert.ok(page.page.length <= numItems);
        ids.push(...page.page.map(row => row.submissionId));
      }
      assert.equal(page.isDone, true);
      assert.equal(new Set(ids).size, ids.length);
      return ids;
    };
    assert.deepEqual((await collect(endpoint)).sort(), [...first.page, ...second.page].map(row => row.submissionId).sort());
    assert.deepEqual((await collect()).sort(), [f.intent.submissionId, ...added].sort());
    const smaller = await get(null, 40, endpoint, 3);
    assert.equal(smaller.page.length, 3);
    assert.equal(smaller.pageStatus, "SplitRequired"); assert.ok(smaller.splitCursor);
    const left = await get(null, 40, smaller.splitCursor, 3);
    const right = await get(smaller.splitCursor, 40, smaller.continueCursor, 3);
    assert.deepEqual([...left.page, ...right.page].map(row => row.submissionId), smaller.page.map(row => row.submissionId));
    for (const maximumRowsRead of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])
      await assert.rejects(get(null, numItems, endpoint, maximumRowsRead), /Invalid review page/);
    await f.t.run(ctx => ctx.db.patch(f.assignmentId, { active: false }));
    await assert.rejects(get(ranged.continueCursor, numItems, endpoint), /BATCH_UNAVAILABLE/);
  });
  it(`bounds and completes a captured endpoint after its twenty-row range grows to 81 rows at page size ${numItems}`, async () => {
    const f = await fixture();
    await addOrdinaryRangeSources(f, 20, "stable");
    const get = (cursor: string | null, size: number, endCursor?: string) =>
      f.actor.query(api.profileMediaSubmissions.listForReview, { batchId: f.batchId,
        paginationOpts: { cursor, numItems: size, ...(endCursor === undefined ? {} : { endCursor }) } });
    const initial = await get(null, 20);
    assert.equal(initial.page.length, 20); assert.equal(initial.isDone, false);
    const growth = await addOrdinaryRangeSources(f, 61, "growth");
    const ids = [];
    let cursor: string | null = null;
    let done = false;
    for (let n = 0; !done && n < 100; n++) {
      const page = await get(cursor, numItems, initial.continueCursor);
      assert.ok(page.page.length <= numItems);
      const checkpoint = JSON.parse(JSON.parse(page.continueCursor).cursor);
      assert.ok(checkpoint.revisionIds.length <= 40);
      assert.ok(checkpoint.submissionIds === null || checkpoint.submissionIds.length <= 11);
      ids.push(...page.page.map(row => row.submissionId));
      cursor = page.continueCursor; done = page.isDone;
    }
    assert.equal(done, true); assert.equal(ids.length, 81); assert.equal(new Set(ids).size, 81);
    assert.deepEqual(ids.sort(), [...initial.page.map(row => row.submissionId), ...growth].sort());
  });
}
it("traverses past nonmatching indexed revisions instead of truncating the filtered queue", async () => {
  const f = await fixture();
  await f.t.run(async (ctx) => {
    await ctx.db.insert("contributionItemRevisions", {
      actorUserId: f.s.contributorUserId,
      batchId: f.batchId,
      itemKey: "aaa",
      revision: 1,
      payload: "{}",
      bytes: 2,
      createdAt: NOW,
    });
  });
  const first = await f.actor.query(api.profileMediaSubmissions.listForReview, {
    batchId: f.batchId,
    paginationOpts: { cursor: null, numItems: 1 },
  });
  assert.equal(first.page.length, 0);
  assert.equal(first.isDone, false);
  const second = await f.actor.query(
    api.profileMediaSubmissions.listForReview,
    {
      batchId: f.batchId,
      paginationOpts: { cursor: first.continueCursor, numItems: 1 },
    },
  );
  assert.equal(second.page.length, 1);
});
it("round-trips both reactive split children for global and assigned review pages", async () => {
  const f = await fixture();
  await f.t.run(async (ctx) => {
    const original = (await ctx.db.get(f.intent.submissionId))!;
    const { _id, _creationTime, ...submission } = original;
    void _id;
    void _creationTime;
    for (let n = 0; n < 6; n++) {
      const submissionId = await ctx.db.insert("profileMediaSubmissions", {
        ...submission,
        createdAt: NOW + n,
      });
      const revisionId = await ctx.db.insert("contributionItemRevisions", {
        actorUserId: f.s.contributorUserId,
        batchId: f.batchId,
        itemKey: `split-${n}`,
        revision: 1,
        payload: '{"kind":"media"}',
        bytes: 16,
        createdAt: NOW,
      });
      await ctx.db.insert("contributionItemAttempts", {
        actorUserId: f.s.contributorUserId,
        revisionId,
        oauthClientId: "fixture",
        submissionId,
        receipt: { operationId: `split-${n}`, operationState: "committed" },
        createdAt: NOW,
      });
    }
  });
  for (const batchId of [f.batchId, undefined]) {
    if (!batchId)
      await f.t.run((ctx) =>
        ctx.db.patch(f.grantId, { feature: "super_admin" }),
      );
    const args = {
      ...(batchId ? { batchId } : {}),
      paginationOpts: { cursor: null, numItems: 40, maximumRowsRead: 4 },
    };
    const parent = await f.actor.query(
      api.profileMediaSubmissions.listForReview,
      args,
    );
    assert.ok(parent.splitCursor);
    assert.ok(parent.pageStatus);
    const first = await f.actor.query(
      api.profileMediaSubmissions.listForReview,
      {
        ...args,
        paginationOpts: {
          ...args.paginationOpts,
          endCursor: parent.splitCursor,
        },
      },
    );
    const second = await f.actor.query(
      api.profileMediaSubmissions.listForReview,
      {
        ...args,
        paginationOpts: {
          ...args.paginationOpts,
          cursor: parent.splitCursor,
          endCursor: parent.continueCursor,
        },
      },
    );
    assert.deepEqual(
      [...first.page, ...second.page].map((r) => r.submissionId),
      parent.page.map((r) => r.submissionId),
    );
    await assert.rejects(
      f.actor.query(api.profileMediaSubmissions.listForReview, {
        ...args,
        status: "rejected",
        paginationOpts: {
          ...args.paginationOpts,
          endCursor: parent.splitCursor,
        },
      }),
      /CURSOR/,
    );
  }
});
it("round-trips assignment split children and scopes the ending cursor", async () => {
  const f = await fixture();
  await f.t.run(async (ctx) => {
    for (let n = 0; n < 6; n++) {
      const batchId = await ctx.db.insert("contributionBatches", {
        actorUserId: f.s.contributorUserId,
        idempotencyKey: `split-${n}`,
        label: `Split ${n}`,
        archived: false,
        rowCount: 0,
        createdAt: NOW,
      });
      await ctx.db.insert("contributionBatchReviewers", {
        batchId,
        reviewerUserId: f.s.moderatorUserId,
        active: true,
        expiresAt: Date.now() + 60000,
      });
    }
  });
  await f.t.run(async ({ db }) => {
    for (let n = 0; n < 6; n++) {
      const batchId = await db.insert("contributionBatches", {
        actorUserId: f.s.contributorUserId,
        idempotencyKey: "expired-" + n, label: "Expired " + n,
        archived: false, rowCount: 0, createdAt: NOW,
      });
      await db.insert("contributionBatchReviewers", {
        batchId, reviewerUserId: f.s.moderatorUserId, active: true, expiresAt: Date.now() - 1000,
      });
    }
  });
  const opts = { cursor: null, numItems: 40, maximumRowsRead: 4 };
  const parent = await f.actor.query(
    api.profileMediaSubmissions.assignedReviewBatches,
    { paginationOpts: opts },
  );
  assert.ok(parent.splitCursor);
  assert.equal(parent.page.length, 4);
  assert.ok(parent.page.every(row => !row.label.startsWith("Expired")));
  const first = await f.actor.query(
    api.profileMediaSubmissions.assignedReviewBatches,
    { paginationOpts: { ...opts, endCursor: parent.splitCursor } },
  );
  const second = await f.actor.query(
    api.profileMediaSubmissions.assignedReviewBatches,
    {
      paginationOpts: {
        ...opts,
        cursor: parent.splitCursor,
        endCursor: parent.continueCursor,
      },
    },
  );
  assert.deepEqual(
    [...first.page, ...second.page].map((r) => r.batchId),
    parent.page.map((r) => r.batchId),
  );
  await assert.rejects(
    f.actor.query(api.profileMediaSubmissions.listForReview, {
      batchId: f.batchId,
      paginationOpts: { ...opts, endCursor: parent.splitCursor },
    }),
    /CURSOR/,
  );
  const noEnd = await f.actor.query(
    api.profileMediaSubmissions.assignedReviewBatches,
    { paginationOpts: { cursor: null, numItems: 40 } },
  );
  const nullEnd = await f.actor.query(
    api.profileMediaSubmissions.assignedReviewBatches,
    { paginationOpts: { cursor: null, numItems: 40, endCursor: null } },
  );
  assert.deepEqual(noEnd, nullEnd);
});
it("preserves omitted and null split/end cursors in the pagination protocol", () => {
  const omitted = writeScopedPagination({ continueCursor: "end" }, "scope");
  assert.equal(Object.hasOwn(omitted, "splitCursor"), false);
  const explicitNull = writeScopedPagination(
    { continueCursor: "end", splitCursor: null },
    "scope",
  );
  assert.equal(explicitNull.splitCursor, null);
  const start = { cursor: null, numItems: 40 };
  assert.equal(
    Object.hasOwn(readScopedPagination(start, "scope"), "endCursor"),
    false,
  );
  assert.equal(
    readScopedPagination({ ...start, endCursor: null }, "scope").endCursor,
    null,
  );
  const split = writeScopedPagination(
    { continueCursor: "end", splitCursor: "middle" },
    "scope",
  );
  assert.deepEqual(
    readScopedPagination(
      { ...start, cursor: split.splitCursor, endCursor: split.continueCursor },
      "scope",
    ),
    { ...start, cursor: "middle", endCursor: "end" },
  );
});

for (const count of [20, 55]) {
  it(`resumes every inherited replacement in a ${count}-item queue one row at a time`, async () => {
    const f = await fixture();
    const detail = await f.actor.query(api.profileMediaSubmissions.reviewDetail, { submissionId: f.intent.submissionId });
    assert.ok(detail);
    await f.actor.mutation(api.profileMediaSubmissions.decideWithReceipt, {
      submissionId: f.intent.submissionId, expectedReviewVersion: detail.reviewVersion,
      decision: "approve", privateReason: "Reviewed original", idempotencyKey: "source-approved",
    });
    const expected = await f.t.run(async ctx => {
      const source = await ctx.db.get(f.intent.submissionId);
      assert.ok(source?.approvedAssetId);
      const { _id, _creationTime, ...fields } = source;
      await ctx.db.insert("accountFeatureGrants", {
        userId: f.s.contributorUserId, feature: count === 20 ? "trusted_contributor" : "super_admin", state: "active",
        grantedBy: { issuer: "test", subject: "operator", tokenIdentifier: "test:operator" },
        grantedAt: Date.now(), updatedAt: Date.now(),
      });
      const ids = [];
      for (let i = 0; i < count; i++) ids.push(await ctx.db.insert("profileMediaSubmissions", {
        ...fields, status: "submitted", requestKind: "identity_placement", requestedPlacement: "profile_image",
        candidateAssetId: source.approvedAssetId, approvedAssetId: undefined,
        expiresAt: Date.now() + 600000, createdAt: Date.now() + i,
      }));
      return ids;
    });
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let pageNumber = 0; pageNumber < count + 10; pageNumber++) {
      const page = await f.actor.query(api.profileMediaSubmissions.listForReview, {
        batchId: f.batchId, paginationOpts: { cursor, numItems: 1 },
      });
      seen.push(...page.page.map(row => row.submissionId));
      if (page.isDone) break;
      assert.notEqual(page.continueCursor, cursor);
      cursor = page.continueCursor;
    }
    assert.deepEqual(seen.slice().sort(), expected.slice().sort());
    assert.equal(new Set(seen).size, count);
    // A split window ending inside one replacement page must replay exactly.
    let start: string | null = null;
    let parent = await f.actor.query(api.profileMediaSubmissions.listForReview, {
      batchId: f.batchId, paginationOpts: { cursor: start, numItems: 10 },
    });
    if (!parent.page.length && !parent.isDone) {
      start = parent.continueCursor;
      parent = await f.actor.query(api.profileMediaSubmissions.listForReview, {
        batchId: f.batchId, paginationOpts: { cursor: start, numItems: 10 },
      });
    }
    const window: string[] = [];
    let next = start;
    for (let i = 0; i < 15; i++) {
      const split = await f.actor.query(api.profileMediaSubmissions.listForReview, {
        batchId: f.batchId, paginationOpts: { cursor: next, endCursor: parent.continueCursor, numItems: 1 },
      });
      window.push(...split.page.map(row => row.submissionId));
      if (split.isDone) break;
      next = split.continueCursor;
    }
    assert.deepEqual(window, parent.page.map(row => row.submissionId));
    if (count === 55) {
      await f.t.run(ctx => ctx.db.patch(parent.page[0].submissionId, { status: "rejected" }));
      const replay = await f.actor.query(api.profileMediaSubmissions.listForReview, {
        batchId: f.batchId, paginationOpts: { cursor: start, endCursor: parent.continueCursor, numItems: 10 },
      });
      assert.deepEqual(replay.page.map(row => row.submissionId), parent.page.slice(1).map(row => row.submissionId));
      assert.equal(replay.continueCursor, parent.continueCursor);
    }
  });
}
