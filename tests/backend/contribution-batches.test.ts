import assert from "node:assert/strict";
import { it } from "node:test";
import { internal } from "../../convex/_generated/api";
import { NOW } from "./_mediaReviewFixture";
import { archiveBatch, assertNoContributionWrites, fixture } from "./_contributionBatchFixture";

it("stages and replays actor-owned items across clients, refusing changed payloads", async () => {
  const f = await fixture();
  const input = { ...f.authority, batchId: f.batch.batchId, items: [f.item] };
  const first = await f.t.mutation(internal.contributionBatches.append, input);
  await f.t.run((ctx) =>
    ctx.db.insert("oauthAccessTokens", {
      tokenId: "other-token",
      clientId: "other",
      subjectType: "user",
      userId: f.s.contributorUserId,
      resource: "https://example.test/mcp",
      scopes: ["mcp:write", "mcp:read", "profile:contribute"],
      status: "active",
      issuedAt: Date.now(),
      expiresAt: Date.now() + 3600000,
    }),
  );
  assert.deepEqual(
    await f.t.mutation(internal.contributionBatches.append, {
      ...input,
      oauthClientId: "other",
      oauthTokenId: "other-token",
    }),
    first,
  );
  await assert.rejects(
    f.t.mutation(internal.contributionBatches.append, {
      ...input,
      items: [{ ...f.item, links: [] }],
    }),
    /CONFLICT/,
  );
  await assert.rejects(
    f.t.mutation(internal.contributionBatches.append, {
      ...input,
      items: Array.from({ length: 51 }, (_, i) => ({
        ...f.item,
        itemKey: String(i),
      })),
    }),
  );
  await f.t.run((ctx) => ctx.db.patch(f.tokenId, { status: "revoked" }));
  await assert.rejects(
    f.t.mutation(internal.contributionBatches.append, input),
    /DELEGATION/,
  );
});
it("merges destinations, preserves provenance, replays durable receipts and rejects stale snapshots", async () => {
  const f = await fixture();
  await f.t.run((ctx) =>
    ctx.db.patch(f.s.profileId, {
      outboundLinks: [
        {
          type: "website",
          url: "https://example.test/original",
          label: "Original",
          source: "owner_authored",
        },
        {
          type: "website",
          url: "https://example.test/original",
          label: "Community copy",
          source: "community_submitted",
          handle: "untouched",
        },
      ],
    }),
  );
  const storedLinks = (await f.t.run((ctx) => ctx.db.get(f.s.profileId)))!
    .outboundLinks!;
  await f.t.mutation(internal.contributionBatches.append, {
    ...f.authority,
    batchId: f.batch.batchId,
    items: [f.item],
  });
  const input = {
    ...f.authority,
    batchId: f.batch.batchId,
    itemKey: "links",
    expectedRevision: 1,
  };
  const result = await f.t.mutation(internal.contributionBatches.submit, input);
  assert.equal(result.operationState, "committed");
  assert.deepEqual(
    await f.t.mutation(internal.contributionBatches.submit, input),
    result,
  );
  const profile = await f.t.run((ctx) => ctx.db.get(f.s.profileId));
  assert.equal(profile?.outboundLinks?.length, 3);
  assert.deepEqual(profile?.outboundLinks?.slice(0, 2), storedLinks);
  await f.t.mutation(internal.contributionBatches.append, {
    ...f.authority,
    batchId: f.batch.batchId,
    items: [{ ...f.item, itemKey: "stale" }],
  });
  const staleInput = { ...input, itemKey: "stale" };
  const stale = await f.t.mutation(
    internal.contributionBatches.submit,
    staleInput,
  );
  assert.equal(stale.operationState, "refused");
  assert.equal(stale.code, "PROFILE_CHANGED");
  assert.deepEqual(
    await f.t.mutation(internal.contributionBatches.submit, staleInput),
    stale,
  );
});
it("does not publish private evidence or ambiguous identities and archives without losing receipts", async () => {
  const f = await fixture();
  await f.t.mutation(internal.contributionBatches.append, {
    ...f.authority,
    batchId: f.batch.batchId,
    items: [
      { ...f.item, source: { ...f.item.source, publication: "private_only" } },
      {
        kind: "profile_create",
        itemKey: "new",
        source: f.item.source,
        identity: { resolution: "ambiguous" },
        profile: { profileType: "person", displayName: "Another DJ" },
      },
    ],
  });
  const input = {
    ...f.authority,
    batchId: f.batch.batchId,
    expectedRevision: 1,
  };
  assert.equal(
    (
      await f.t.mutation(internal.contributionBatches.submit, {
        ...input,
        itemKey: "links",
      })
    ).code,
    "SOURCE_PRIVATE",
  );
  assert.equal(
    (
      await f.t.mutation(internal.contributionBatches.submit, {
        ...input,
        itemKey: "new",
      })
    ).code,
    "NEEDS_REVIEW",
  );
  await archiveBatch(f);
  const batch = await f.t.query(internal.contributionBatches.get, {
    ...f.authority,
    batchId: f.batch.batchId,
  });
  assert.equal(batch.archived, true);
});

it("pages all 1001 rows with bounded reads and isolates other actors", async () => {
  const f = await fixture();
  await f.t.run(async (ctx) => {
    for (let i = 0; i < 1001; i++) {
      const payload = JSON.stringify({
        ...f.item,
        itemKey: `row-${String(i).padStart(4, "0")}`,
      });
      const revisionId = await ctx.db.insert("contributionItemRevisions", {
        actorUserId: f.s.contributorUserId,
        batchId: f.batch.batchId,
        itemKey: `row-${String(i).padStart(4, "0")}`,
        revision: 1,
        payload,
        bytes: payload.length,
        createdAt: NOW,
      });
      await ctx.db.insert("contributionItems", {
        actorUserId: f.s.contributorUserId,
        batchId: f.batch.batchId,
        itemKey: `row-${String(i).padStart(4, "0")}`,
        revision: 1,
        revisionId,
        createdAt: NOW,
      });
    }
  });
  const seen = new Set<string>();
  let cursor: string | null = null;
  do {
    const page = await f.t.query(internal.contributionBatches.items, {
      ...f.authority,
      batchId: f.batch.batchId,
      limit: 40,
      cursor,
    });
    assert.ok(page.page.length <= 40);
    for (const row of page.page) seen.add(row.itemKey);
    cursor = page.isDone ? null : page.cursor;
  } while (cursor);
  assert.equal(seen.size, 1001);
  await assert.rejects(
    f.t.query(internal.contributionBatches.get, {
      ...f.authority,
      actorUserId: f.s.moderatorUserId,
      batchId: f.batch.batchId,
    }),
    /DELEGATION/,
  );
});
it("enforces concurrent capacity, counts terminal rows until archive, retains revision charges", async () => {
  const f = await fixture();
  await f.t.run(async ctx => {
    const usage = await ctx.db.query("contributionManifestUsage").withIndex("by_actor", q => q.eq("actorUserId", f.s.contributorUserId)).unique();
    await ctx.db.patch(usage!._id, { activeRows: 999, retainedRevisions: 999, retainedBytes: 999 });
  });
  const outcomes = await Promise.allSettled(
    ["a", "b"].map((itemKey) =>
      f.t.mutation(internal.contributionBatches.append, {
        ...f.authority,
        batchId: f.batch.batchId,
        items: [{ ...f.item, itemKey }],
      }),
    ),
  );
  assert.equal(outcomes.filter((x) => x.status === "fulfilled").length, 1);
  await archiveBatch(f);
  const usage = await f.t.run((ctx) =>
    ctx.db.query("contributionManifestUsage").unique(),
  );
  assert.equal(usage?.activeRows, 999);
  assert.equal(usage?.retainedRevisions, 1000);
});
it("requires terminal attempts before revision and caps retained revisions and payload bytes", async () => {
  const f = await fixture();
  const privateItem = {
    ...f.item,
    source: { ...f.item.source, publication: "private_only" as const },
  };
  await f.t.mutation(internal.contributionBatches.append, {
    ...f.authority,
    batchId: f.batch.batchId,
    items: [privateItem],
  });
  const input = {
    ...f.authority,
    batchId: f.batch.batchId,
    itemKey: f.item.itemKey,
  };
  assert.equal(
    (
      await f.t.mutation(internal.contributionBatches.revise, {
        ...input,
        expectedRevision: 1,
        item: privateItem,
      })
    ).revision,
    2,
  );
  for (let revision = 2; revision <= 5; revision++) {
    await f.t.mutation(internal.contributionBatches.submit, {
      ...input,
      expectedRevision: revision,
    });
    if (revision < 5)
      await f.t.mutation(internal.contributionBatches.revise, {
        ...input,
        expectedRevision: revision,
        item: {
          ...privateItem,
          source: {
            ...privateItem.source,
            description: `revision ${revision + 1}`,
          },
        },
      });
  }
  await assert.rejects(
    f.t.mutation(internal.contributionBatches.revise, {
      ...input,
      expectedRevision: 5,
      item: f.item,
    }),
    /REVISION_LIMIT/,
  );
  await f.t.run(async (ctx) => {
    const u = await ctx.db.query("contributionManifestUsage").unique();
    await ctx.db.patch(u!._id, { retainedRevisions: 10000 });
  });
  await assert.rejects(
    f.t.mutation(internal.contributionBatches.append, {
      ...f.authority,
      batchId: f.batch.batchId,
      items: [{ ...f.item, itemKey: "extra" }],
    }),
    /CAPACITY/,
  );
  await assert.rejects(
    f.t.mutation(internal.contributionBatches.append, {
      ...f.authority,
      batchId: f.batch.batchId,
      items: [
        {
          ...f.item,
          itemKey: "bytes",
          links: Array.from({ length: 10 }, (_, i) => ({
            type: "website",
            url: `https://example.test/${i}/${"a".repeat(1000)}`,
          })),
        },
      ],
    }),
    /METADATA_LIMIT/,
  );
});

it("resumes a partially submitted mixed collection without creating a second profile", async () => {
  const f = await fixture();
  const create = {
    kind: "profile_create",
    itemKey: "new",
    source: f.item.source,
    identity: {
      resolution: "new_identity",
      evidence: "Distinct public performer identity reviewed",
    },
    profile: { profileType: "person", displayName: "Another DJ" },
  };
  await f.t.mutation(internal.contributionBatches.append, {
    ...f.authority,
    batchId: f.batch.batchId,
    items: [create, { ...f.item, expectedUpdatedAt: 1 }],
  });
  const input = {
    ...f.authority,
    batchId: f.batch.batchId,
    expectedRevision: 1,
  };
  const receipt = await f.t.mutation(internal.contributionBatches.submit, {
    ...input,
    itemKey: "new",
  });
  const refusal = await f.t.mutation(internal.contributionBatches.submit, {
    ...input,
    itemKey: "links",
  });
  assert.equal(refusal.operationState, "refused");
  assert.equal(refusal.code, "PROFILE_CHANGED");
  assert.deepEqual(
    await f.t.mutation(internal.contributionBatches.submit, {
      ...input,
      itemKey: "links",
    }),
    refusal,
  );
  assert.deepEqual(
    await f.t.mutation(internal.contributionBatches.submit, {
      ...input,
      itemKey: "new",
    }),
    receipt,
  );
  const profiles = await f.t.run((ctx) => ctx.db.query("profiles").collect());
  assert.equal(profiles.length, 2);
  const rows = await f.t.query(internal.contributionBatches.reconcilePage, {
    ...f.authority,
    cursor: null,
    kind: "batches",
  });
  assert.equal(rows.activeRows, 2);
  const revs = await f.t.query(internal.contributionBatches.reconcilePage, {
    ...f.authority,
    cursor: null,
    kind: "revisions",
  });
  assert.equal(revs.retainedRevisions, 2);
  assert.ok(revs.retainedBytes > 0);
});
it("refuses suppressed identities without a profile or command receipt", async () => {
  const f = await fixture();
  await f.t.run((ctx) =>
    ctx.db.insert("profileSuppressionRequests", {
      profileType: "person",
      displayName: "Suppressed DJ",
      requestType: "pre_claim_safety",
      state: "accepted",
      createdAt: NOW,
      updatedAt: NOW,
    }),
  );
  await f.t.mutation(internal.contributionBatches.append, {
    ...f.authority,
    batchId: f.batch.batchId,
    items: [
      {
        kind: "profile_create",
        itemKey: "blocked",
        source: f.item.source,
        identity: { resolution: "new_identity", evidence: "Public evidence" },
        profile: { profileType: "person", displayName: "Suppressed DJ" },
      },
    ],
  });
  await assert.rejects(
    f.t.mutation(internal.contributionBatches.submit, {
      ...f.authority,
      batchId: f.batch.batchId,
      itemKey: "blocked",
      expectedRevision: 1,
    }),
  );
  await assertNoContributionWrites(f);
});
it("uses independently authenticated batch readers and binds their reconciliation cursors", async () => {
  const f = await fixture();
  const otherAuthority = {
    ...f.authority,
    actorUserId: f.s.moderatorUserId,
    oauthTokenId: "reviewer-token",
  };
  await f.t.run((ctx) =>
    ctx.db.insert("oauthAccessTokens", {
      tokenId: "reviewer-token",
      clientId: "client",
      subjectType: "user",
      userId: f.s.moderatorUserId,
      resource: "https://example.test/mcp",
      scopes: [
        "mcp:read",
        "mcp:write",
        "profile:contribute",
        "assets:review:read",
      ],
      status: "active",
      issuedAt: Date.now(),
      expiresAt: Date.now() + 600000,
    }),
  );
  const other = await f.t.mutation(internal.contributionBatches.create, {
    ...otherAuthority,
    input: { label: "Other", idempotencyKey: "other" },
  });
  await assert.rejects(
    f.t.query(internal.contributionBatches.get, {
      ...otherAuthority,
      batchId: f.batch.batchId,
    }),
    /BATCH_UNAVAILABLE/,
  );
  const original = await f.t.query(internal.contributionBatches.items, {
    ...f.authority,
    batchId: f.batch.batchId,
    cursor: null,
    limit: 1,
  });
  await assert.rejects(
    f.t.query(internal.contributionBatches.items, {
      ...otherAuthority,
      batchId: other.batchId,
      cursor: original.cursor,
      limit: 1,
    }),
    /CURSOR/,
  );
  const rec = await f.t.query(internal.contributionBatches.reconcilePage, {
    ...f.authority,
    kind: "batches",
    cursor: null,
  });
  await assert.rejects(
    f.t.query(internal.contributionBatches.reconcilePage, {
      ...otherAuthority,
      kind: "batches",
      cursor: rec.cursor,
    }),
    /CURSOR/,
  );
  const assignment = await f.t.run((ctx) =>
    ctx.db.insert("contributionBatchReviewers", {
      batchId: f.batch.batchId,
      reviewerUserId: f.s.moderatorUserId,
      active: true,
      expiresAt: Date.now() + 600000,
    }),
  );
  await assert.rejects(
    f.t.query(internal.contributionBatches.get, {
      ...otherAuthority,
      batchId: f.batch.batchId,
    }),
    /BATCH_UNAVAILABLE/,
  );
  const grant = await f.t.run(async (ctx) => {
    const g = (await ctx.db.query("accountFeatureGrants").first())!;
    await ctx.db.patch(g._id, { feature: "media_reviewer" });
    return g._id;
  });
  assert.equal(
    (
      await f.t.query(internal.contributionBatches.get, {
        ...otherAuthority,
        batchId: f.batch.batchId,
      })
    ).batchId,
    f.batch.batchId,
  );
  const second = await f.t.mutation(internal.contributionBatches.create, {
    ...f.authority,
    input: { label: "Second", idempotencyKey: "second" },
  });
  await f.t.run((ctx) =>
    ctx.db.insert("contributionBatchReviewers", {
      batchId: second.batchId,
      reviewerUserId: f.s.moderatorUserId,
      active: true,
      expiresAt: Date.now() + 600000,
    }),
  );
  const page = await f.t.query(internal.contributionBatches.items, {
    ...otherAuthority,
    batchId: f.batch.batchId,
    cursor: null,
    limit: 1,
  });
  await assert.rejects(
    f.t.query(internal.contributionBatches.items, {
      ...otherAuthority,
      batchId: second.batchId,
      cursor: page.cursor,
      limit: 1,
    }),
    /CURSOR/,
  );
  for (const change of ["expired", "revoked", "grant"]) {
    await f.t.run(async (ctx) => {
      await ctx.db.patch(assignment, {
        active: change !== "revoked",
        expiresAt: change === "expired" ? 0 : Date.now() + 600000,
      });
      await ctx.db.patch(grant, {
        state: change === "grant" ? "revoked" : "active",
      });
    });
    await assert.rejects(
      f.t.query(internal.contributionBatches.get, {
        ...otherAuthority,
        batchId: f.batch.batchId,
      }),
      /BATCH_UNAVAILABLE/,
    );
    await assert.rejects(
      f.t.query(internal.contributionBatches.items, {
        ...otherAuthority,
        batchId: f.batch.batchId,
        cursor: null,
        limit: 1,
      }),
      /BATCH_UNAVAILABLE/,
    );
  }
});
