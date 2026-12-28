import type { FunctionArgs, FunctionReturnType } from "convex/server";
import assert from "node:assert/strict";
import { it } from "node:test";
import { convexTest } from "convex-test";
import { api, internal } from "../../convex/_generated/api";
import { seed } from "./_mediaReviewFixture";
import { getPublicProfileMediaKit, selectProfileAssetIdentity } from "../../convex/_profileAssets";
import { contributionAttestation, fixture, occupyFallback } from "./_mediaContributionFixture";

for (const trusted of [false, true]) for (const mcp of [false, true]) {
  it(`durably refuses empty replacement for ${trusted ? "trusted" : "ordinary"} ${mcp ? "MCP" : "browser"} contributors`, async () => {
    const f = await fixture("person", !trusted); const d = await f.detail();
    const attestation = await contributionAttestation(f);
    const args = { submissionId: f.intent.submissionId, expectedContributionVersion: d.contributionVersion, idempotencyKey: "empty" };
    const call = () => mcp ? f.t.mutation(internal.profileMediaSubmissions.proposePlacementForMcpActor, { ...args, ...attestation }) : f.actor.mutation(api.profileMediaSubmissions.proposePlacement, args);
    const receipt = await call(); assert.equal(receipt.code, "primary_empty"); assert.equal(receipt.operationState, "refused");
    await occupyFallback(f); assert.deepEqual(await call(), receipt);
    assert.equal((await f.t.run(ctx => ctx.db.query("profileMediaSubmissions").collect())).length, 1);
  });
}
it("inherits only the original batch assignment for a candidate replacement", async () => {
  const f = await fixture(); await occupyFallback(f); const d = await f.detail();
  const assignment = await f.t.run(async ctx => {
    const grants = await ctx.db.query("accountFeatureGrants").collect();
    for (const grant of grants) if (grant.userId === f.s.moderatorUserId) await ctx.db.patch(grant._id, { state: "revoked" });
    await ctx.db.insert("accountFeatureGrants", { userId: f.s.moderatorUserId, feature: "media_reviewer", state: "active", grantedAt: Date.now(), updatedAt: Date.now(), grantedBy: { issuer: "test", subject: "operator", tokenIdentifier: "test:operator" } });
    const batchId = await ctx.db.insert("contributionBatches", { actorUserId: f.s.contributorUserId, idempotencyKey: "source-batch", label: "Source", archived: false, rowCount: 1, createdAt: Date.now() });
    const revisionId = await ctx.db.insert("contributionItemRevisions", { actorUserId: f.s.contributorUserId, batchId, itemKey: "source", revision: 1, payload: "{}", bytes: 2, createdAt: Date.now() });
    await ctx.db.insert("contributionItemAttempts", { actorUserId: f.s.contributorUserId, revisionId, oauthClientId: "client", submissionId: f.intent.submissionId, receipt: { operationId: "source", operationState: "committed" }, createdAt: Date.now() });
    return { id: await ctx.db.insert("contributionBatchReviewers", { batchId, reviewerUserId: f.s.moderatorUserId, active: true, expiresAt: Date.now() + 60_000 }), batchId };
  });
  const p = await f.actor.mutation(api.profileMediaSubmissions.proposePlacement, { submissionId: f.intent.submissionId, expectedContributionVersion: d.contributionVersion, idempotencyKey: "assigned-replacement" });
  const reviewer = f.t.withIdentity(f.s.moderatorIdentity); const detail = await reviewer.query(api.profileMediaSubmissions.reviewDetail, { submissionId: p.resourceId! }); assert.ok(detail);
  const foreign = await seed(f.t, "community");
  await f.t.run(async ctx => {
    const proposal = (await ctx.db.get(ctx.db.normalizeId("profileMediaSubmissions", p.resourceId!)!))!;
    const { _id, _creationTime, ...fields } = proposal;
    await ctx.db.insert("profileMediaSubmissions", { ...fields, profileId: foreign.profileId });
    await ctx.db.insert("profileMediaSubmissions", { ...fields, submitterUserId: f.s.moderatorUserId });
    await ctx.db.insert("profileMediaSubmissions", { ...fields, status: "rejected" });
  });
  const listArgs = { batchId: assignment.batchId, status: "submitted" as const, paginationOpts: { cursor: null, numItems: 40 } };
  const queue = await reviewPage(reviewer, listArgs);
  assert.deepEqual(queue.page.map(row => row.submissionId), [p.resourceId]);
  const mcpQueue = await mcpReviewPage(f.t, { ...listArgs, actorUserId: f.s.moderatorUserId, emailVerified: true, emailVerificationAttestedAt: Date.now() });
  assert.deepEqual(mcpQueue.page.map(row => row.submissionId), [p.resourceId]);
  assert.equal(await f.t.run(ctx => ctx.db.query("contributionItemAttempts").withIndex("by_submissionId", q => q.eq("submissionId", ctx.db.normalizeId("profileMediaSubmissions", p.resourceId!)!)).first()), null);
  await f.t.run(ctx => ctx.db.patch(assignment.id, { active: false }));
  await assert.rejects(reviewPage(reviewer, listArgs), /BATCH_UNAVAILABLE/);
  await assert.rejects(reviewer.query(api.profileMediaSubmissions.reviewDetail, { submissionId: p.resourceId! }), /ACCESS_REQUIRED/);
  await f.t.run(ctx => ctx.db.patch(assignment.id, { active: true }));
  assert.equal((await reviewer.mutation(api.profileMediaSubmissions.decideWithReceipt, { submissionId: p.resourceId!, expectedReviewVersion: detail.reviewVersion, decision: "approve", privateReason: "Assigned replacement checked", idempotencyKey: "assigned-approve" })).operationState, "committed");
});

it("resumes bounded batch expansion across revisions without dropped or duplicate proposals and rechecks cursor authority", async () => {
  const f = await fixture(); await occupyFallback(f); const d = await f.detail();
  const proposed = await f.actor.mutation(api.profileMediaSubmissions.proposePlacement, {
    submissionId: f.intent.submissionId, expectedContributionVersion: d.contributionVersion, idempotencyKey: "queue-proposal",
  });
  const other = await seed(f.t, "community");
  const setup = await f.t.run(async ctx => {
    const grants = await ctx.db.query("accountFeatureGrants").collect();
    const grant = grants.find(g => g.userId === f.s.moderatorUserId)!;
    await ctx.db.patch(grant._id, { feature: "media_reviewer" });
    const batchId = await ctx.db.insert("contributionBatches", { actorUserId: f.s.contributorUserId,
      idempotencyKey: "pagination", label: "Source", archived: false, rowCount: 3, createdAt: Date.now() });
    const addRevision = async (itemKey: string, submissionId?: typeof f.intent.submissionId) => {
      const revisionId = await ctx.db.insert("contributionItemRevisions", { actorUserId: f.s.contributorUserId,
        batchId, itemKey, revision: 1, payload: "{}", bytes: 2, createdAt: Date.now() });
      if (submissionId) await ctx.db.insert("contributionItemAttempts", { actorUserId: f.s.contributorUserId,
        revisionId, oauthClientId: "client", submissionId, receipt: { operationId: itemKey, operationState: "committed" }, createdAt: Date.now() });
    };
    await addRevision("a-source", f.intent.submissionId);
    await addRevision("b-nonmatching");
    const proposalId = ctx.db.normalizeId("profileMediaSubmissions", proposed.resourceId!)!;
    const { _id, _creationTime, ...proposal } = (await ctx.db.get(proposalId))!;
    const ids = [proposalId];
    for (let i = 0; i < 3; i++) ids.push(await ctx.db.insert("profileMediaSubmissions", { ...proposal, createdAt: Date.now() + i }));
    await ctx.db.insert("profileMediaSubmissions", { ...proposal, status: "under_review" });
    await ctx.db.insert("profileMediaSubmissions", { ...proposal, expiresAt: Date.now() - 1 });
    const foreignId = await ctx.db.insert("profileMediaSubmissions", { ...proposal, profileId: other.profileId });
    const { _id: sourceId, _creationTime: sourceTime, ...source } = (await ctx.db.get(f.intent.submissionId))!;
    const secondSource = await ctx.db.insert("profileMediaSubmissions", { ...source, profileId: other.profileId });
    const { _id: assetId, _creationTime: assetTime, ...asset } = (await ctx.db.get(d.assetId))!;
    const secondAsset = await ctx.db.insert("profileAssets", { ...asset, profileId: other.profileId, sourceSubmissionId: secondSource });
    await ctx.db.patch(secondSource, { approvedAssetId: secondAsset });
    const secondProposal = await ctx.db.insert("profileMediaSubmissions", { ...proposal, profileId: other.profileId, candidateAssetId: secondAsset });
    await addRevision("c-source", secondSource);
    const assignment = await ctx.db.insert("contributionBatchReviewers", { batchId, reviewerUserId: f.s.moderatorUserId, active: true, expiresAt: Date.now() + 60000 });
    return { batchId, assignment, grantId: grant._id, ids, secondProposal, foreignId };
  });
  const reviewer = f.t.withIdentity(f.s.moderatorIdentity);
  const args = { batchId: setup.batchId, status: "submitted" as const, paginationOpts: { cursor: null, numItems: 1 } };
  const first = await reviewPage(reviewer, args);
  assert.equal(first.page.length, 1); assert.equal(first.isDone, false);
  const full = await reviewPage(reviewer, { ...args, paginationOpts: { cursor: null, numItems: 20 } });
  assert.deepEqual(full.page.map(row => row.submissionId).sort(), [...setup.ids, setup.secondProposal].sort());
  assert.equal(full.isDone, true);
  const buffered = await reviewPage(reviewer, { ...args, paginationOpts: { cursor: null, numItems: 3 } });
  assert.equal(buffered.page.length, 3);
  const bufferedIds = buffered.page.map(row => row.submissionId);
  let bufferedPage = buffered;
  for (let n = 0; !bufferedPage.isDone && n < 10; n++) {
    bufferedPage = await reviewPage(reviewer, { ...args, paginationOpts: { cursor: bufferedPage.continueCursor, numItems: 1 } });
    assert.ok(bufferedPage.page.length <= 1);
    bufferedIds.push(...bufferedPage.page.map(row => row.submissionId));
  }
  assert.equal(bufferedPage.isDone, true);
  assert.deepEqual([...bufferedIds].sort(), [...setup.ids, setup.secondProposal].sort());
  assert.equal(new Set(bufferedIds).size, bufferedIds.length);
  const bounded = await reviewPage(reviewer, {
    ...args, paginationOpts: { ...args.paginationOpts, numItems: 40, endCursor: first.continueCursor },
  });
  assert.deepEqual(bounded.page, first.page); assert.equal(bounded.isDone, true);
  const scope = JSON.parse(first.continueCursor);
  const inner = JSON.parse(scope.cursor);
  const foreignRevision = await f.t.run(async ctx => {
    const batchId = await ctx.db.insert("contributionBatches", { actorUserId: f.s.contributorUserId,
      idempotencyKey: "foreign-cursor", label: "Other", archived: false, rowCount: 1, createdAt: Date.now() });
    return await ctx.db.insert("contributionItemRevisions", { actorUserId: f.s.contributorUserId,
      batchId, itemKey: "other", revision: 1, payload: "{}", bytes: 2, createdAt: Date.now() });
  });
  for (const cursor of ["malformed", JSON.stringify({ ...scope, cursor: "{}" }),
    JSON.stringify({ ...scope, cursor: JSON.stringify({ ...inner, revisionIds: [foreignRevision] }) }),
    JSON.stringify({ ...scope, cursor: JSON.stringify({ ...inner, submissionIds: [...inner.submissionIds, ...inner.submissionIds] }) }),
    JSON.stringify({ ...scope, cursor: JSON.stringify({ ...inner, submissionIds: [setup.foreignId] }) })])
    await assert.rejects(reviewPage(reviewer, { ...args, paginationOpts: { cursor, numItems: 1 } }), /CURSOR/);
  await assert.rejects(reviewPage(reviewer, {
    ...args, paginationOpts: { cursor: null, numItems: 1,
      endCursor: JSON.stringify({ ...scope, cursor: JSON.stringify({ ...inner, revisionIds: [foreignRevision] }) }) },
  }), /CURSOR/);
  for (const change of [{ status: "under_review" as const }, { profileId: other.profileId }])
    await assert.rejects(reviewPage(reviewer, { ...args, ...change, paginationOpts: { cursor: first.continueCursor, numItems: 1 } }), /CURSOR/);
  for (const numItems of [0, 41, 1.5])
    await assert.rejects(reviewPage(reviewer, { ...args, paginationOpts: { cursor: null, numItems } }), /Invalid review page/);
  const seen = first.page.map(row => row.submissionId);
  let page = first;
  for (let i = 0; !page.isDone && i < 12; i++) {
    page = await reviewPage(reviewer, { ...args, paginationOpts: { cursor: page.continueCursor, numItems: 1 } });
    assert.ok(page.page.length <= 1); seen.push(...page.page.map(row => row.submissionId));
  }
  assert.equal(page.isDone, true);
  assert.deepEqual([...seen].sort(), [...setup.ids, setup.secondProposal].sort());
  assert.equal(new Set(seen).size, seen.length);
  const changing = setup.ids.filter(id => id !== first.page[0].submissionId);
  await f.t.run(async ctx => {
    await ctx.db.patch(first.page[0].submissionId, { status: "rejected" });
    await ctx.db.patch(changing[0], { expiresAt: Date.now() - 1 });
    await ctx.db.patch(changing[1], { status: "under_review" });
  });
  const resumed = await reviewPage(reviewer, { ...args, paginationOpts: { cursor: first.continueCursor, numItems: 40 } });
  assert.deepEqual(resumed.page.map(row => row.submissionId), [changing[2], setup.secondProposal]);
  const matching = await reviewPage(reviewer, {
    ...args, profileId: f.s.profileId, paginationOpts: { cursor: null, numItems: 40 },
  });
  assert.deepEqual(matching.page.map(row => row.submissionId), [changing[2]]);
  const otherStatus = await reviewPage(reviewer, {
    ...args, status: "under_review", paginationOpts: { cursor: null, numItems: 40 },
  });
  assert.equal(otherStatus.page.length, 2);
  await f.t.run(ctx => ctx.db.patch(setup.assignment, { active: false }));
  await assert.rejects(reviewPage(reviewer, { ...args, paginationOpts: { cursor: first.continueCursor, numItems: 1 } }), /BATCH_UNAVAILABLE/);
  await f.t.run(async ctx => { await ctx.db.patch(setup.assignment, { active: true }); await ctx.db.patch(setup.grantId, { state: "revoked" }); });
  await assert.rejects(reviewPage(reviewer, { ...args, paginationOpts: { cursor: first.continueCursor, numItems: 1 } }), /BATCH_UNAVAILABLE/);
  await f.t.run(async ctx => {
    await ctx.db.patch(setup.grantId, { state: "active" });
    const revisionId = await ctx.db.insert("contributionItemRevisions", { actorUserId: f.s.contributorUserId,
      batchId: setup.batchId, itemKey: "duplicate-source", revision: 2, payload: "{}", bytes: 2, createdAt: Date.now() });
    await ctx.db.insert("contributionItemAttempts", { actorUserId: f.s.contributorUserId, revisionId,
      oauthClientId: "client", submissionId: f.intent.submissionId, receipt: { operationId: "duplicate", operationState: "committed" }, createdAt: Date.now() });
  });
  const uniqueOnly = await reviewPage(reviewer, { ...args, paginationOpts: { cursor: null, numItems: 40 } });
  assert.deepEqual(uniqueOnly.page.map(row => row.submissionId), [setup.secondProposal]);
});
it("unbatched replacement refuses an ordinary reviewer and keeps distinct admin review", async () => {
  const f = await fixture(); await occupyFallback(f); const d = await f.detail();
  const p = await f.actor.mutation(api.profileMediaSubmissions.proposePlacement, { submissionId: f.intent.submissionId, expectedContributionVersion: d.contributionVersion, idempotencyKey: "unbatched" });
  const grant = await f.t.run(async ctx => { const old = (await ctx.db.query("accountFeatureGrants").collect()).find(g => g.userId === f.s.moderatorUserId)!; await ctx.db.patch(old._id, { feature: "media_reviewer" }); return old._id; });
  const reviewer = f.t.withIdentity(f.s.moderatorIdentity);
  await assert.rejects(reviewer.query(api.profileMediaSubmissions.reviewDetail, { submissionId: p.resourceId! }), /ACCESS_REQUIRED/);
  await f.t.run(ctx => ctx.db.patch(grant, { feature: "super_admin" }));
  const detail = await reviewer.query(api.profileMediaSubmissions.reviewDetail, { submissionId: p.resourceId! }); assert.ok(detail);
  assert.equal((await reviewer.mutation(api.profileMediaSubmissions.decideWithReceipt, { submissionId: p.resourceId!, expectedReviewVersion: detail.reviewVersion, decision: "approve", privateReason: "Admin checked", idempotencyKey: "admin" })).operationState, "committed");
});
for (const managed of [false, true]) for (const mcp of [false, true]) {
  it(`admits ${mcp ? "MCP" : "browser"} replacement with ${managed ? "managed" : "visible fallback"} identity occupancy`, async () => {
    const f = await fixture("person", true); const d = await f.detail();
    if (!managed) await occupyFallback(f);
    else await f.t.run(async ctx => { const asset = (await ctx.db.get(d.assetId))!; const { _id, _creationTime, sourceSubmissionId, ...fields } = asset; const id = await ctx.db.insert("profileAssets", { ...fields, storageKey: "other.webp", source: "owner_authored" }); await selectProfileAssetIdentity(ctx.db, { profileId: f.s.profileId, assetId: id, placement: "profile_image", actorUserId: f.s.moderatorUserId, now: Date.now() }); });
    const fresh = await f.detail(); assert.equal(fresh.canProposePlacement, true);
    const args = { submissionId: f.intent.submissionId, expectedContributionVersion: fresh.contributionVersion, idempotencyKey: "occupied" };
    const receipt = mcp ? await f.t.mutation(internal.profileMediaSubmissions.proposePlacementForMcpActor, { ...args, ...await contributionAttestation(f) }) : await f.actor.mutation(api.profileMediaSubmissions.proposePlacement, args);
    assert.equal(receipt.operationState, "committed");
    const reviewer = f.t.withIdentity(f.s.moderatorIdentity); const review = await reviewer.query(api.profileMediaSubmissions.reviewDetail, { submissionId: receipt.resourceId! }); assert.ok(review);
    assert.equal((await reviewer.mutation(api.profileMediaSubmissions.decideWithReceipt, { submissionId: receipt.resourceId!, expectedReviewVersion: review.reviewVersion, decision: "approve", privateReason: "Replacement checked", idempotencyKey: "approve" })).operationState, "committed");
  });
}
it("hidden fallback artwork leaves an empty replacement target", async () => {
  const f = await fixture(); await f.t.run(ctx => ctx.db.patch(f.s.profileId, { avatarImageUrl: "https://example.test/hidden.png", fieldVisibility: { avatarImageUrl: "private" } }));
  const d = await f.detail(); assert.equal(d.canProposePlacement, false);
  assert.equal((await f.actor.mutation(api.profileMediaSubmissions.proposePlacement, { submissionId: f.intent.submissionId, expectedContributionVersion: d.contributionVersion, idempotencyKey: "hidden-fallback" })).code, "primary_empty");
});

for (const profileType of ["person", "community"] as const) for (const bothSlots of [false, true]) for (const logoPreferred of [false, true]) {
  it(`replaces the resolved picture for ${profileType}, both slots ${bothSlots}, logo preference ${logoPreferred}`, async () => {
    const f = await fixture(profileType); const d = await f.detail();
    const renderedSlot = logoPreferred ? "primary_logo" : "profile_image";
    await f.t.run(async ctx => {
      const asset = (await ctx.db.get(d.assetId))!;
      const { _id, _creationTime, sourceSubmissionId, ...fields } = asset;
      for (const placement of ["profile_image", "primary_logo"] as const) {
        if (!bothSlots && placement !== renderedSlot) continue;
        const oldId = await ctx.db.insert("profileAssets", { ...fields, storageKey: `${placement}-old.webp`, source: "owner_authored" });
        await selectProfileAssetIdentity(ctx.db, { profileId: f.s.profileId, assetId: oldId, placement, actorUserId: f.s.moderatorUserId, now: Date.now() });
      }
      await ctx.db.insert("profileAssetDisplayPreferences", { profileId: f.s.profileId, compactDisplay: logoPreferred ? "logo" : "profile_image", updatedAt: Date.now() });
    });
    const resolved = () => f.t.run(async ctx => {
      const kit = await getPublicProfileMediaKit(ctx.db, (await ctx.db.get(f.s.profileId))!);
      return kit.compactDisplay === "logo" ? kit.primaryLogo ?? kit.profileImage : kit.profileImage ?? kit.primaryLogo;
    });
    assert.notEqual((await resolved())?.assetId, d.assetId);
    const fresh = await f.detail(); assert.equal(fresh.canProposePlacement, true);
    const proposal = await f.actor.mutation(api.profileMediaSubmissions.proposePlacement, { submissionId: f.intent.submissionId, expectedContributionVersion: fresh.contributionVersion, idempotencyKey: "resolved" });
    assert.equal(proposal.operationState, "committed");
    const row = await f.t.run(ctx => ctx.db.get(ctx.db.normalizeId("profileMediaSubmissions", proposal.resourceId!)!));
    assert.equal(row?.requestedPlacement, renderedSlot);
    const reviewer = f.t.withIdentity(f.s.moderatorIdentity);
    const review = await reviewer.query(api.profileMediaSubmissions.reviewDetail, { submissionId: proposal.resourceId! }); assert.ok(review);
    assert.equal((await reviewer.mutation(api.profileMediaSubmissions.decideWithReceipt, { submissionId: proposal.resourceId!, expectedReviewVersion: review.reviewVersion, decision: "approve", privateReason: "Distinct replacement reviewed", idempotencyKey: "approve-resolved" })).operationState, "committed");
    assert.equal((await resolved())?.assetId, d.assetId);
  });
}

for (const change of ["preference", "visibility"] as const) {
  it(`refuses approval into the old displayed slot after ${change}, fresh inspection and rebase`, async () => {
    const f = await fixture("community"); const d = await f.detail();
    await f.t.run(async ctx => {
      const asset = (await ctx.db.get(d.assetId))!; const { _id, _creationTime, sourceSubmissionId, ...fields } = asset;
      for (const placement of ["profile_image", "primary_logo"] as const) {
        const old = await ctx.db.insert("profileAssets", { ...fields, storageKey: `${placement}.webp`, source: "owner_authored" });
        await selectProfileAssetIdentity(ctx.db, { profileId: f.s.profileId, assetId: old, placement, actorUserId: f.s.moderatorUserId, now: Date.now() });
      }
    });
    const fresh = await f.detail();
    const proposal = await f.actor.mutation(api.profileMediaSubmissions.proposePlacement, { submissionId: f.intent.submissionId, expectedContributionVersion: fresh.contributionVersion, idempotencyKey: "before-display-change" });
    const reviewer = f.t.withIdentity(f.s.moderatorIdentity);
    const before = await reviewer.query(api.profileMediaSubmissions.reviewDetail, { submissionId: proposal.resourceId! }); assert.ok(before);
    await f.t.run(async ctx => {
      if (change === "preference") await ctx.db.insert("profileAssetDisplayPreferences", { profileId: f.s.profileId, compactDisplay: "logo", updatedAt: Date.now() });
      else await ctx.db.patch(f.s.profileId, { fieldVisibility: { avatarImageUrl: "private" } });
    });
    const changed = await reviewer.query(api.profileMediaSubmissions.reviewDetail, { submissionId: proposal.resourceId! }); assert.ok(changed);
    assert.notEqual(changed.reviewVersion, before.reviewVersion);
    assert.equal((await reviewer.mutation(api.profileMediaSubmissions.rebase, { submissionId: proposal.resourceId!, expectedReviewVersion: changed.reviewVersion, idempotencyKey: "rebase-display" })).operationState, "committed");
    const rebased = await reviewer.query(api.profileMediaSubmissions.reviewDetail, { submissionId: proposal.resourceId! }); assert.ok(rebased);
    const input = { submissionId: proposal.resourceId!, expectedReviewVersion: rebased.reviewVersion, decision: "approve" as const, privateReason: "Checked new display", idempotencyKey: "approve-old-slot" };
    assert.equal((await reviewer.mutation(api.profileMediaSubmissions.decideWithReceipt, input)).code, "placement_changed");
    await assert.rejects(reviewer.mutation(api.profileMediaSubmissions.decide, { submissionId: proposal.resourceId!, decision: "approve", expectedProfileUpdatedAt: rebased.currentProfileUpdatedAt, privateReason: "Legacy boundary checked" }), /displayed identity placement changed/);
    const kit = await f.t.run(async ctx => getPublicProfileMediaKit(ctx.db, (await ctx.db.get(f.s.profileId))!));
    assert.notEqual((kit.compactDisplay === "logo" ? kit.primaryLogo ?? kit.profileImage : kit.profileImage ?? kit.primaryLogo)?.assetId, d.assetId);
  });
}

it("refuses hidden-only managed replacement after fresh inspection and rebase at both approval boundaries", async () => {
  const f = await fixture("community"); const d = await f.detail();
  await f.t.run(async ctx => {
    const asset = (await ctx.db.get(d.assetId))!; const { _id, _creationTime, sourceSubmissionId, ...fields } = asset;
    const old = await ctx.db.insert("profileAssets", { ...fields, storageKey: "only-picture.webp", source: "owner_authored" });
    await selectProfileAssetIdentity(ctx.db, { profileId: f.s.profileId, assetId: old, placement: "profile_image", actorUserId: f.s.moderatorUserId, now: Date.now() });
  });
  const fresh = await f.detail();
  const proposal = await f.actor.mutation(api.profileMediaSubmissions.proposePlacement, { submissionId: f.intent.submissionId, expectedContributionVersion: fresh.contributionVersion, idempotencyKey: "before-hidden-only" });
  const reviewer = f.t.withIdentity(f.s.moderatorIdentity);
  await f.t.run(ctx => ctx.db.patch(f.s.profileId, { fieldVisibility: { avatarImageUrl: "private" } }));
  const changed = await reviewer.query(api.profileMediaSubmissions.reviewDetail, { submissionId: proposal.resourceId! }); assert.ok(changed);
  assert.equal(changed.currentImage, null);
  assert.equal((await reviewer.mutation(api.profileMediaSubmissions.rebase, { submissionId: proposal.resourceId!, expectedReviewVersion: changed.reviewVersion, idempotencyKey: "rebase-hidden-only" })).operationState, "committed");
  const rebased = await reviewer.query(api.profileMediaSubmissions.reviewDetail, { submissionId: proposal.resourceId! }); assert.ok(rebased);
  assert.equal((await reviewer.mutation(api.profileMediaSubmissions.decideWithReceipt, { submissionId: proposal.resourceId!, expectedReviewVersion: rebased.reviewVersion, decision: "approve", privateReason: "Hidden only target checked", idempotencyKey: "refuse-hidden-only" })).code, "placement_changed");
  await assert.rejects(reviewer.mutation(api.profileMediaSubmissions.decide, { submissionId: proposal.resourceId!, expectedProfileUpdatedAt: rebased.currentProfileUpdatedAt, decision: "approve", privateReason: "Hidden only legacy target checked" }), /displayed identity placement changed/);
  const hidden = await f.detail();
  assert.equal(hidden.canProposePlacement, false);
  assert.equal(hidden.canSelectPrimary, false);
  assert.equal((await f.actor.mutation(api.profileMediaSubmissions.proposePlacement, { submissionId: f.intent.submissionId, expectedContributionVersion: hidden.contributionVersion, idempotencyKey: "new-hidden-only" })).code, "primary_empty");
  assert.equal((await f.place("select_primary")).code, "primary_occupied");
});

it("keeps visible automatic artwork replacement valid with no managed rendered slot", async () => {
  const f = await fixture();
  await f.t.run(async ctx => {
    const external = "usr_7023d326-083f-41fe-a3e9-27ea303b50c5";
    await ctx.db.patch(f.s.profileId, { outboundLinks: [{ type: "vrchat_profile", label: "VRChat", url: `https://vrchat.com/home/user/${external}`, source: "community_submitted" }] });
    await ctx.db.insert("profileLinkDestinations", { key: `vrchat_user:${external}`, kind: "vrchat_user", locator: external, provider: "vrchat", status: "resolved", artworkSourceUrl: "https://example.test/icon.webp", artworkType: "user_icon", observedAt: 1 });
  });
  const d = await f.detail(); assert.equal(d.canProposePlacement, true);
  const p = await f.actor.mutation(api.profileMediaSubmissions.proposePlacement, { submissionId: f.intent.submissionId, expectedContributionVersion: d.contributionVersion, idempotencyKey: "automatic-control" });
  const reviewer = f.t.withIdentity(f.s.moderatorIdentity);
  const review = await reviewer.query(api.profileMediaSubmissions.reviewDetail, { submissionId: p.resourceId! }); assert.ok(review);
  assert.equal(review.currentImage?.kind, "automatic");
  assert.equal((await reviewer.mutation(api.profileMediaSubmissions.decideWithReceipt, { submissionId: p.resourceId!, expectedReviewVersion: review.reviewVersion, decision: "approve", privateReason: "Visible automatic control checked", idempotencyKey: "approve-automatic" })).operationState, "committed");
  const kit = await f.t.run(async ctx => getPublicProfileMediaKit(ctx.db, (await ctx.db.get(f.s.profileId))!));
  assert.equal(kit.profileImage?.assetId, d.assetId);
});

// Batch review may pause at a source/replacement checkpoint before yielding rows.
async function readReviewPage(
  read: (pagination: FunctionArgs<typeof api.profileMediaSubmissions.listForReview>["paginationOpts"]) => Promise<FunctionReturnType<typeof api.profileMediaSubmissions.listForReview>>,
  pagination: FunctionArgs<typeof api.profileMediaSubmissions.listForReview>["paginationOpts"],
) {
  let cursor = pagination.cursor;
  const rows: FunctionReturnType<typeof api.profileMediaSubmissions.listForReview>["page"] = [];
  for (let i = 0; i < 100; i++) {
    const result = await read({ ...pagination, cursor, numItems: pagination.numItems - rows.length });
    rows.push(...result.page);
    if (result.isDone || rows.length === pagination.numItems) return { ...result, page: rows };
    assert.notEqual(result.continueCursor, cursor);
    cursor = result.continueCursor;
  }
  throw new Error("Review pagination did not progress");
}
async function reviewPage(
  actor: ReturnType<ReturnType<typeof convexTest>["withIdentity"]>,
  args: FunctionArgs<typeof api.profileMediaSubmissions.listForReview>,
) {
  return readReviewPage(paginationOpts => actor.query(api.profileMediaSubmissions.listForReview, { ...args, paginationOpts }), args.paginationOpts);
}
async function mcpReviewPage(
  t: ReturnType<typeof convexTest>,
  args: FunctionArgs<typeof internal.profileMediaSubmissions.listForReviewForMcpActor>,
) {
  return readReviewPage(paginationOpts => t.query(internal.profileMediaSubmissions.listForReviewForMcpActor, { ...args, paginationOpts }), args.paginationOpts);
}
