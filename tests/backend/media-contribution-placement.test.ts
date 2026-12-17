import assert from "node:assert/strict";
import { it } from "node:test";
import { convexTest } from "convex-test";
import { api, internal } from "../../convex/_generated/api";
import { modules, schema, seed, createAndUpload } from "./_mediaReviewFixture";
import { getProfileMediaVersion, getPublicProfileMediaKit, selectProfileAssetIdentity } from "../../convex/_profileAssets";
import { fixture, occupyFallback } from "./_mediaContributionFixture";

for (const profileType of ["person", "community"] as const) {
  it(`selects and clears its own ${profileType} primary while keeping gallery and bytes`, async () => {
    const f = await fixture(profileType);
    assert.equal((await f.detail()).canSelectPrimary, true);
    assert.equal((await f.place("select_primary")).operationState, "committed");
    assert.deepEqual(await f.placements(), ["gallery", profileType === "person" ? "profile_image" : "primary_logo"].sort());
    assert.equal((await f.detail()).canClearPrimary, true);
    assert.equal((await f.place("clear_primary")).operationState, "committed");
    assert.deepEqual(await f.placements(), ["gallery"]);
    assert.equal((await f.t.run(ctx => ctx.db.query("profileAssets").first()))?.state, "active");
  });
}

it("replays a command once and refuses changed-key input and stale versions", async () => {
  const f = await fixture();
  const d = await f.detail();
  const input = { submissionId: f.intent.submissionId, expectedContributionVersion: d.contributionVersion, action: "select_primary" as const, idempotencyKey: "selection" };
  const first = await f.actor.mutation(api.profileMediaSubmissions.placeContribution, input);
  assert.deepEqual(await f.actor.mutation(api.profileMediaSubmissions.placeContribution, input), first);
  assert.equal((await f.actor.mutation(api.profileMediaSubmissions.placeContribution, { ...input, action: "clear_primary" })).code, "idempotency_conflict");
  assert.equal((await f.actor.mutation(api.profileMediaSubmissions.placeContribution, { ...input, action: "clear_primary", idempotencyKey: "stale" })).code, "contribution_changed");
});

for (const condition of ["legacy", "revoked", "claimed", "private", "other_contributor"] as const) {
  it(`refuses selection after ${condition}`, async () => {
    const f = await fixture();
    await f.t.run(async ctx => {
      if (condition === "legacy") await ctx.db.patch(f.s.profileId, { avatarImageUrl: "https://example.test/current.webp" });
      if (condition === "revoked") await ctx.db.patch(f.grant, { state: "revoked" });
      if (condition === "claimed") await ctx.db.patch(f.s.profileId, { claimState: "claimed_verified" });
      if (condition === "private") await ctx.db.patch(f.s.profileId, { publicSurfacingState: "opted_out" });
      if (condition === "other_contributor") await ctx.db.patch(f.intent.submissionId, { submitterUserId: f.s.moderatorUserId });
    });
    if (condition === "other_contributor") assert.equal(await f.detail(), null);
    else {
      assert.equal((await f.detail()).canSelectPrimary, false);
      assert.equal((await f.place("select_primary")).operationState, "refused");
    }
    assert.deepEqual(await f.placements(), ["gallery"]);
  });
}

it("same-asset reselection by another authorized actor invalidates publisher undo", async () => {
  const f = await fixture();
  await f.place("select_primary");
  await f.t.run(async ctx => {
    const p = await ctx.db.query("profileAssetPlacements").filter(q => q.eq(q.field("placement"), "profile_image")).first();
    assert.ok(p);
    await ctx.db.patch(p._id, { selectionActorUserId: f.s.moderatorUserId, selectionOperationId: "admin-reselection" });
  });
  assert.equal((await f.detail()).canClearPrimary, false);
  assert.equal((await f.place("clear_primary")).operationState, "refused");
});

it("owner same-asset selection stamps new provenance and retains the contribution gallery", async () => {
  const f = await fixture();
  await f.place("select_primary");
  const d = await f.detail();
  const before = await f.t.run(async ctx => (await ctx.db.query("profileAssetPlacements").collect()).find(p => p.placement === "profile_image" && p.state === "active"));
  await f.t.run(async ctx => {
    await ctx.db.patch(f.s.profileId, { claimState: "claimed_verified" });
    await ctx.db.insert("profileOwners", { profileId: f.s.profileId, userId: f.s.moderatorUserId, roleKey: "owner", state: "active", grantedAt: Date.now(), updatedAt: Date.now() });
  });
  const version = await f.t.run(ctx => getProfileMediaVersion(ctx.db, f.s.profileId));
  await f.t.mutation(internal.profileAssets.manageOwnedMediaForMcpActor, {
    ownerUserId: f.s.moderatorUserId, oauthClientId: "client", oauthTokenId: "token", requestId: "reselect",
    slug: "community-dj", expectedMediaVersion: version, asset: { assetId: d.assetId, placements: ["profile_image"] },
  });
  assert.deepEqual(await f.placements(), ["gallery", "profile_image"]);
  const after = await f.t.run(async ctx => (await ctx.db.query("profileAssetPlacements").collect()).find(p => p.placement === "profile_image" && p.state === "active"));
  assert.equal(after?.selectionActorUserId, f.s.moderatorUserId);
  assert.notEqual(after?.selectionOperationId, before?.selectionOperationId);
  assert.notEqual(await f.t.run(ctx => getProfileMediaVersion(ctx.db, f.s.profileId)), version);
  await f.t.run(ctx => ctx.db.patch(f.s.profileId, { claimState: "unclaimed" }));
  assert.equal((await f.detail()).canClearPrimary, false);
});

it("reviews existing-asset placement without a new upload or published charge", async () => {
  const f = await fixture();
    await occupyFallback(f);
  const d = await f.detail();
  const proposal = await f.actor.mutation(api.profileMediaSubmissions.proposePlacement, {
    submissionId: f.intent.submissionId, expectedContributionVersion: d.contributionVersion, idempotencyKey: "proposal",
  });
  assert.equal(proposal.operationState, "committed");
  const publisherPreview = await f.actor.query(api.profileMediaSubmissions.publisherDetail, { submissionId: proposal.resourceId! });
  assert.ok(publisherPreview);
  assert.equal((await f.actor.mutation(api.profileMediaSubmissions.publish, { submissionId: proposal.resourceId!, expectedReviewVersion: publisherPreview.reviewVersion, idempotencyKey: "publish-placement" })).code, "placement_requires_review");
  const reviewer = f.t.withIdentity(f.s.moderatorIdentity);
  const review = await reviewer.query(api.profileMediaSubmissions.reviewDetail, { submissionId: proposal.resourceId! });
  assert.ok(review?.candidate.rendition);
  const stored = await reviewer.query(api.profileMediaSubmissions.getCandidateForStorage, { submissionId: proposal.resourceId! });
  assert.equal(stored?.storageKey, (await f.t.run(ctx => ctx.db.query("profileAssets").first()))?.storageKey);
  assert.equal((await reviewer.mutation(api.profileMediaSubmissions.decideWithReceipt, {
    submissionId: proposal.resourceId!, expectedReviewVersion: review.reviewVersion, decision: "approve", privateReason: "Correct identity", idempotencyKey: "approve-placement",
  })).operationState, "committed");
  assert.deepEqual(await f.placements(), ["gallery", "profile_image"]);
  assert.equal((await f.t.run(ctx => ctx.db.query("profileAssetUploadIntents").collect())).length, 1);
  assert.equal((await f.t.run(ctx => ctx.db.query("profileAssets").collect())).length, 1);
});

for (const disposition of ["reject", "withdraw"] as const) {
  it(`${disposition} leaves the published asset and its bytes alone`, async () => {
    const f = await fixture();
    await occupyFallback(f);
    const beforeCharge = await f.t.run(ctx => ctx.db.query("contributionUploadReservations").first());
    const d = await f.detail();
    const p = await f.actor.mutation(api.profileMediaSubmissions.proposePlacement, { submissionId: f.intent.submissionId, expectedContributionVersion: d.contributionVersion, idempotencyKey: "proposal" });
    assert.equal(p.operationState, "committed");
    const id = p.resourceId!;
    if (disposition === "withdraw") await f.actor.mutation(api.profileMediaSubmissions.withdraw, { submissionId: id });
    else {
      const reviewer = f.t.withIdentity(f.s.moderatorIdentity);
      const review = await reviewer.query(api.profileMediaSubmissions.reviewDetail, { submissionId: id });
      assert.ok(review);
      await reviewer.mutation(api.profileMediaSubmissions.decideWithReceipt, { submissionId: id, expectedReviewVersion: review.reviewVersion, decision: "reject", privateReason: "Placement declined", publicReason: "Declined", idempotencyKey: "reject" });
    }
    assert.equal((await f.t.run(ctx => ctx.db.get(id)))?.blobDeleteAfter, undefined);
    assert.equal((await f.t.run(ctx => ctx.db.query("mediaPublicationRestrictions").collect())).length, 0);
    assert.equal((await f.t.run(ctx => ctx.db.query("profileAssets").first()))?.state, "active");
    assert.deepEqual(await f.placements(), ["gallery"]);
    assert.deepEqual(await f.t.run(ctx => ctx.db.query("contributionUploadReservations").first()), beforeCharge);
  });
}

it("requires a distinct reviewer and replaces identity at full capacity without moving either gallery item", async () => {
  const f = await fixture();
  const d = await f.detail();
  const beforeBytes = await f.t.run(ctx => ctx.db.query("contributionUploadReservations").first());
  const oldAssetId = await f.t.run(async ctx => {
    const asset = await ctx.db.get(d.assetId);
    assert.ok(asset);
    const { _id, _creationTime, sourceSubmissionId, ...fields } = asset;
    let old;
    for (let i = 0; i < 11; i++) {
      const id = await ctx.db.insert("profileAssets", { ...fields, storageKey: `stored/${i}.webp`, contentSha256: `other-${i}` });
      await ctx.db.insert("profileAssetPlacements", { profileId: f.s.profileId, assetId: id, placement: "gallery", position: i + 1, state: "active", updatedAt: Date.now() });
      if (i === 0) old = id;
    }
    assert.ok(old);
    await selectProfileAssetIdentity(ctx.db, { profileId: f.s.profileId, assetId: old, placement: "profile_image", actorUserId: f.s.moderatorUserId, now: Date.now() });
    await ctx.db.insert("accountFeatureGrants", { userId: f.s.contributorUserId, feature: "super_admin", state: "active", grantedBy: { tokenIdentifier: "test:operator", issuer: "test", subject: "operator" }, grantedAt: Date.now(), updatedAt: Date.now() });
    return old;
  });
  const current = await f.detail();
  const input = { submissionId: f.intent.submissionId, expectedContributionVersion: current.contributionVersion, idempotencyKey: "replacement" };
  const p = await f.actor.mutation(api.profileMediaSubmissions.proposePlacement, input);
  assert.equal(p.operationState, "committed");
  assert.deepEqual(await f.actor.mutation(api.profileMediaSubmissions.proposePlacement, input), p);
  const ownReview = await f.actor.query(api.profileMediaSubmissions.reviewDetail, { submissionId: p.resourceId! });
  assert.ok(ownReview);
  assert.equal((await f.actor.mutation(api.profileMediaSubmissions.decideWithReceipt, { submissionId: p.resourceId!, expectedReviewVersion: ownReview.reviewVersion, decision: "approve", privateReason: "Self", idempotencyKey: "self" })).code, "self_review");
  const reviewer = f.t.withIdentity(f.s.moderatorIdentity);
  const review = await reviewer.query(api.profileMediaSubmissions.reviewDetail, { submissionId: p.resourceId! });
  assert.ok(review);
  assert.equal((await reviewer.mutation(api.profileMediaSubmissions.decideWithReceipt, { submissionId: p.resourceId!, expectedReviewVersion: review.reviewVersion, decision: "approve", privateReason: "Correct replacement", idempotencyKey: "independent" })).operationState, "committed");
  const active = await f.t.run(ctx => ctx.db.query("profileAssetPlacements").filter(q => q.eq(q.field("state"), "active")).collect());
  assert.ok(active.some(p => p.assetId === oldAssetId && p.placement === "gallery"));
  assert.ok(active.some(p => p.assetId === d.assetId && p.placement === "gallery"));
  assert.equal(active.find(p => p.placement === "profile_image")?.assetId, d.assetId);
  assert.equal((await f.t.run(ctx => ctx.db.query("profileAssets").collect())).length, 12);
  assert.deepEqual(await f.t.run(ctx => ctx.db.query("contributionUploadReservations").first()), beforeBytes);
  assert.equal((await f.detail()).canClearPrimary, false);
});

it("treats visible automatic artwork as occupied and refuses hidden authored identity too", async () => {
  const f = await fixture();
  await f.t.run(async ctx => {
    const external = "usr_7023d326-083f-41fe-a3e9-27ea303b50c5";
    await ctx.db.patch(f.s.profileId, { outboundLinks: [{ type: "vrchat_profile", label: "VRChat", url: `https://vrchat.com/home/user/${external}`, source: "community_submitted" }] });
    await ctx.db.insert("profileLinkDestinations", { key: `vrchat_user:${external}`, kind: "vrchat_user", locator: external, provider: "vrchat", status: "resolved", artworkSourceUrl: "https://example.test/icon.webp", artworkType: "user_icon", observedAt: 1 });
  });
  assert.equal((await f.detail()).canSelectPrimary, false);
  assert.equal((await f.place("select_primary")).code, "primary_occupied");
  await f.t.run(async ctx => {
    await ctx.db.patch(f.s.profileId, { outboundLinks: [], fieldVisibility: { mediaKit: "private" } });
    const asset = await ctx.db.query("profileAssets").first();
    assert.ok(asset);
    await selectProfileAssetIdentity(ctx.db, { profileId: f.s.profileId, assetId: asset._id, placement: "primary_logo", actorUserId: f.s.moderatorUserId, now: Date.now() });
  });
  assert.equal((await f.detail()).canSelectPrimary, false);
  assert.equal((await f.place("select_primary")).code, "target_unavailable");
});

it("does not interpret a rejected placement as a digest-wide content rejection", async () => {
  const f = await fixture();
  await occupyFallback(f);
  const d = await f.detail();
  const p = await f.actor.mutation(api.profileMediaSubmissions.proposePlacement, { submissionId: f.intent.submissionId, expectedContributionVersion: d.contributionVersion, idempotencyKey: "proposal" });
  assert.equal(p.operationState, "committed");
  const reviewer = f.t.withIdentity(f.s.moderatorIdentity);
  const review = await reviewer.query(api.profileMediaSubmissions.reviewDetail, { submissionId: p.resourceId! });
  assert.ok(review);
  assert.equal((await reviewer.mutation(api.profileMediaSubmissions.decideWithReceipt, { submissionId: p.resourceId!, expectedReviewVersion: review.reviewVersion, decision: "reject", privateReason: "Placement only", publicReason: "Declined", idempotencyKey: "reject" })).operationState, "committed");
  const second = await seed(f.t);
  const { intent } = await createAndUpload(f.t, second);
  await f.t.run(ctx => ctx.db.insert("accountFeatureGrants", { userId: second.contributorUserId, feature: "trusted_publisher", state: "active", grantedBy: { tokenIdentifier: "test:operator", issuer: "test", subject: "operator" }, grantedAt: Date.now(), updatedAt: Date.now() }));
  const actor = f.t.withIdentity(second.contributorIdentity);
  const pending = await actor.query(api.profileMediaSubmissions.publisherDetail, { submissionId: intent.submissionId });
  assert.ok(pending);
  assert.equal((await actor.mutation(api.profileMediaSubmissions.publish, { submissionId: intent.submissionId, expectedReviewVersion: pending.reviewVersion, idempotencyKey: "another-publication" })).operationState, "committed");
});

it("projects replacement capability for an ordinary contributor only on eligible occupied targets", async () => {
  const f = await fixture();
  await f.t.run(ctx => ctx.db.patch(f.grant, { state: "revoked" }));
  assert.equal((await f.detail()).canProposePlacement, false);
  await f.t.run(ctx => ctx.db.patch(f.s.profileId, { avatarImageUrl: "https://example.test/current.png" }));
  assert.equal((await f.detail()).canSelectPrimary, false);
  assert.equal((await f.detail()).canProposePlacement, true);
  await f.t.run(ctx => ctx.db.patch(f.s.profileId, { claimState: "claimed_verified" }));
  assert.equal((await f.detail()).canProposePlacement, false);
  await f.t.run(ctx => ctx.db.patch(f.s.profileId, { claimState: "unclaimed", publicSurfacingState: "opted_out" }));
  assert.equal((await f.detail()).canProposePlacement, false);
  await f.t.run(async ctx => {
    await ctx.db.patch(f.s.profileId, { publicSurfacingState: "public" });
    await ctx.db.insert("mediaPublicationRestrictions", { profileId: f.s.profileId, kind: "identity", submissionId: f.intent.submissionId, createdAt: Date.now(), actorUserId: f.s.moderatorUserId });
  });
  assert.equal((await f.detail()).canProposePlacement, false);
});

for (const condition of ["disabled_kit", "hidden_kit", "disabled_submissions"] as const) {
  it(`gates new placement and proposals after ${condition}, preserves historical replay and safe undo`, async () => {
    const f = await fixture();
    const initial = await f.detail();
    await f.t.run(ctx => ctx.db.insert("oauthAccessTokens", { tokenId: "placement-token", clientId: "client", subjectType: "user", userId: f.s.contributorUserId, resource: "https://example.test/mcp", scopes: ["mcp:read", "mcp:write", "assets:contribute", "assets:publish"], status: "active", issuedAt: Date.now(), expiresAt: Date.now() + 60_000 }));
    const attestation = { actorUserId: f.s.contributorUserId, oauthTokenId: "placement-token", oauthClientId: "client", emailVerified: true, emailVerificationAttestedAt: Date.now() };
    const priorInput = { submissionId: f.intent.submissionId, expectedContributionVersion: initial.contributionVersion, idempotencyKey: "historical-select", action: "select_primary" as const };
    const prior = await f.actor.mutation(api.profileMediaSubmissions.placeContribution, priorInput);
    assert.equal(prior.operationState, "committed");
    const env = { kit: process.env.VRDEX_PROFILE_MEDIA_KIT_ENABLED, submissions: process.env.VRDEX_PROFILE_MEDIA_SUBMISSIONS_ENABLED };
    if (condition === "hidden_kit") await f.t.run(ctx => ctx.db.patch(f.s.profileId, { fieldVisibility: { mediaKit: "private" } }));
    if (condition === "disabled_kit") process.env.VRDEX_PROFILE_MEDIA_KIT_ENABLED = "false";
    if (condition === "disabled_submissions") process.env.VRDEX_PROFILE_MEDIA_SUBMISSIONS_ENABLED = "false";
    try {
      const detail = await f.detail();
      assert.deepEqual(await f.t.query(internal.profileMediaSubmissions.contributionDetailForMcpActor, { submissionId: f.intent.submissionId, ...attestation }), detail);
      assert.equal(detail.canSelectPrimary, false);
      assert.equal(detail.canProposePlacement, false);
      assert.equal(detail.canClearPrimary, condition !== "disabled_submissions");
      assert.deepEqual(await f.actor.mutation(api.profileMediaSubmissions.placeContribution, priorInput), prior);
      const cleared = await f.place("clear_primary", "new-clear");
      assert.equal(cleared.operationState, condition === "disabled_submissions" ? "refused" : "committed");
      if (condition === "disabled_submissions") assert.equal(cleared.code, "review_disabled");
      const empty = await f.detail();
      assert.equal(empty.canSelectPrimary, false);
      assert.equal((await f.place("select_primary", "new-select")).code, condition === "disabled_submissions" ? "review_disabled" : "target_unavailable");
      await f.t.run(ctx => ctx.db.patch(f.s.profileId, { avatarImageUrl: "https://example.test/current.png" }));
      const mcpSelection = await f.t.mutation(internal.profileMediaSubmissions.placeContributionForMcpActor, { submissionId: f.intent.submissionId, expectedContributionVersion: (await f.detail()).contributionVersion, idempotencyKey: "mcp-new-select", action: "select_primary", ...attestation });
      assert.equal(mcpSelection.code, condition === "disabled_submissions" ? "review_disabled" : "target_unavailable");
      const occupied = await f.detail();
      assert.equal(occupied.canProposePlacement, false);
      const proposal = await f.actor.mutation(api.profileMediaSubmissions.proposePlacement, { submissionId: f.intent.submissionId, expectedContributionVersion: occupied.contributionVersion, idempotencyKey: "new-proposal" });
      assert.equal(proposal.code, condition === "disabled_submissions" ? "review_disabled" : "target_unavailable");
      const mcpProposal = await f.t.mutation(internal.profileMediaSubmissions.proposePlacementForMcpActor, { submissionId: f.intent.submissionId, expectedContributionVersion: occupied.contributionVersion, idempotencyKey: "mcp-new-proposal", ...attestation });
      assert.equal(mcpProposal.code, proposal.code);
    } finally {
      process.env.VRDEX_PROFILE_MEDIA_KIT_ENABLED = env.kit;
      process.env.VRDEX_PROFILE_MEDIA_SUBMISSIONS_ENABLED = env.submissions;
    }
  });
}

for (const unavailable of ["hidden", "disabled"] as const) {
  it(`refuses fresh candidate approval for a ${unavailable} kit, including a fresh inspection and legacy decisions`, async () => {
    const f = await fixture();
    await occupyFallback(f);
    const d = await f.detail();
    const proposal = await f.actor.mutation(api.profileMediaSubmissions.proposePlacement, { submissionId: f.intent.submissionId, expectedContributionVersion: d.contributionVersion, idempotencyKey: "candidate-proposal" });
    const reviewer = f.t.withIdentity(f.s.moderatorIdentity);
    const id = proposal.resourceId!;
    if (unavailable === "hidden") await f.t.run(ctx => ctx.db.patch(f.s.profileId, { fieldVisibility: { mediaKit: "private" } }));
    else process.env.VRDEX_PROFILE_MEDIA_KIT_ENABLED = "false";
    try {
      const fresh = await reviewer.query(api.profileMediaSubmissions.reviewDetail, { submissionId: id });
      assert.ok(fresh);
      assert.equal((await reviewer.mutation(api.profileMediaSubmissions.decideWithReceipt, { submissionId: id, expectedReviewVersion: fresh.reviewVersion, decision: "approve", privateReason: "Checked", idempotencyKey: "unavailable" })).code, "target_unavailable");
      await assert.rejects(reviewer.mutation(api.profileMediaSubmissions.decide, { submissionId: id, expectedProfileUpdatedAt: (await f.t.run(ctx => ctx.db.get(f.s.profileId)))!.updatedAt, decision: "approve", privateReason: "Checked" }), /unavailable/i);
      assert.deepEqual(await f.placements(), ["gallery"]);
      assert.equal((await f.t.run(ctx => ctx.db.query("profileMediaSubmissions").filter(q => q.eq(q.field("candidateAssetId"), d.assetId)).first()))?.status, "submitted");
    } finally { process.env.VRDEX_PROFILE_MEDIA_KIT_ENABLED = "true"; }
  });
}
for (const kind of ["identity", "dispute", "suppression", "rejection"] as const) {
  it(`rechecks current ${kind} restrictions at receipt and legacy candidate approval`, async () => {
    const f = await fixture();
    await occupyFallback(f);
    const d = await f.detail();
    if (kind === "identity" || kind === "dispute") await f.t.run(ctx => ctx.db.patch(d.assetId, { contentSha256: undefined }));
    const freshContribution = await f.detail();
    const p = await f.actor.mutation(api.profileMediaSubmissions.proposePlacement, { submissionId: f.intent.submissionId, expectedContributionVersion: freshContribution.contributionVersion, idempotencyKey: "candidate-proposal" });
    const reviewer = f.t.withIdentity(f.s.moderatorIdentity);
    const before = await reviewer.query(api.profileMediaSubmissions.reviewDetail, { submissionId: p.resourceId! });
    assert.ok(before);
    await f.t.run(async ctx => {
      const asset = await ctx.db.get(d.assetId);
      await ctx.db.insert("mediaPublicationRestrictions", { profileId: f.s.profileId, submissionId: f.intent.submissionId, kind, actorUserId: f.s.moderatorUserId, createdAt: Date.now(), ...(kind === "identity" || kind === "dispute" ? {} : { contentSha256: asset!.contentSha256 }) });
    });
    const after = await reviewer.query(api.profileMediaSubmissions.reviewDetail, { submissionId: p.resourceId! });
    assert.ok(after);
    assert.equal((await reviewer.mutation(api.profileMediaSubmissions.decideWithReceipt, { submissionId: p.resourceId!, expectedReviewVersion: after.reviewVersion, decision: "approve", privateReason: "Checked", idempotencyKey: "restricted" })).code, "publication_restricted");
    await assert.rejects(reviewer.mutation(api.profileMediaSubmissions.decide, { submissionId: p.resourceId!, expectedProfileUpdatedAt: (await f.t.run(ctx => ctx.db.get(f.s.profileId)))!.updatedAt, decision: "approve", privateReason: "Checked" }), /RESTRICTED/);
    assert.deepEqual(await f.placements(), ["gallery"]);
  });
}

it("replays exact committed placement review after kit withdrawal and a later restriction", async () => {
  const f = await fixture();
    await occupyFallback(f); const d = await f.detail();
  const p = await f.actor.mutation(api.profileMediaSubmissions.proposePlacement, { submissionId: f.intent.submissionId, expectedContributionVersion: d.contributionVersion, idempotencyKey: "candidate-proposal" });
  const reviewer = f.t.withIdentity(f.s.moderatorIdentity);
  const detail = await reviewer.query(api.profileMediaSubmissions.reviewDetail, { submissionId: p.resourceId! }); assert.ok(detail);
  const args = { submissionId: p.resourceId!, expectedReviewVersion: detail.reviewVersion, decision: "approve" as const, privateReason: "Checked", idempotencyKey: "approved-review" };
  const receipt = await reviewer.mutation(api.profileMediaSubmissions.decideWithReceipt, args); assert.equal(receipt.operationState, "committed");
  await f.t.run(async ctx => { await ctx.db.patch(f.s.profileId, { fieldVisibility: { mediaKit: "private" } }); await ctx.db.insert("mediaPublicationRestrictions", { profileId: f.s.profileId, submissionId: f.intent.submissionId, kind: "identity", actorUserId: f.s.moderatorUserId, createdAt: Date.now() }); });
  process.env.VRDEX_PROFILE_MEDIA_KIT_ENABLED = "false";
  try { assert.deepEqual(await reviewer.mutation(api.profileMediaSubmissions.decideWithReceipt, args), receipt); }
  finally { process.env.VRDEX_PROFILE_MEDIA_KIT_ENABLED = "true"; }
  assert.deepEqual(await f.placements(), ["gallery", "profile_image"]);
});
it("refuses fresh receipt and legacy approval after an old replacement is rebased onto an empty slot", async () => {
  const f = await fixture(); await occupyFallback(f); const d = await f.detail();
  const proposal = await f.actor.mutation(api.profileMediaSubmissions.proposePlacement, { submissionId: f.intent.submissionId, expectedContributionVersion: d.contributionVersion, idempotencyKey: "occupied" });
  const reviewer = f.t.withIdentity(f.s.moderatorIdentity); await f.t.run(ctx => ctx.db.patch(f.s.profileId, { avatarImageUrl: undefined }));
  const detail = await reviewer.query(api.profileMediaSubmissions.reviewDetail, { submissionId: proposal.resourceId! }); assert.ok(detail);
  await reviewer.mutation(api.profileMediaSubmissions.rebase, { submissionId: proposal.resourceId!, expectedReviewVersion: detail.reviewVersion, idempotencyKey: "empty-rebase" });
  const fresh = await reviewer.query(api.profileMediaSubmissions.reviewDetail, { submissionId: proposal.resourceId! }); assert.ok(fresh);
  const args = { submissionId: proposal.resourceId!, expectedReviewVersion: fresh.reviewVersion, decision: "approve" as const, privateReason: "Checked", idempotencyKey: "empty-review" };
  const refused = await reviewer.mutation(api.profileMediaSubmissions.decideWithReceipt, args); assert.equal(refused.code, "primary_empty");
  assert.deepEqual(await reviewer.mutation(api.profileMediaSubmissions.decideWithReceipt, args), refused);
  await assert.rejects(reviewer.mutation(api.profileMediaSubmissions.decide, { submissionId: proposal.resourceId!, expectedProfileUpdatedAt: (await f.t.run(ctx => ctx.db.get(f.s.profileId)))!.updatedAt, decision: "approve", privateReason: "Checked" }), /occupied/);
  assert.deepEqual(await f.placements(), ["gallery"]);
});

it("expires asset-backed proposals without deleting shared asset bytes or blocking a later hold", async () => {
  const { prepareDueBlobCleanupCore, markBlobCleanupCompleteCore } = await import("../../convex/profileMediaSubmissions");
  const f = await fixture(); await occupyFallback(f); const d = await f.detail();
  const proposal = await f.actor.mutation(api.profileMediaSubmissions.proposePlacement, { submissionId: f.intent.submissionId, expectedContributionVersion: d.contributionVersion, idempotencyKey: "expire-existing" });
  const id = await f.t.run(ctx => ctx.db.normalizeId("profileMediaSubmissions", proposal.resourceId!)!);
  const asset = await f.t.run(ctx => ctx.db.get(d.assetId));
  const subject = { tokenIdentifier: "test:operator", issuer: "test", subject: "operator" };
  await f.t.run(ctx => ctx.db.patch(id, { expiresAt: Date.now() - 100 * 24 * 60 * 60 * 1000 }));
  assert.deepEqual(await f.t.run(ctx => prepareDueBlobCleanupCore(ctx, subject)), []);
  const expired = await f.t.run(ctx => ctx.db.get(id));
  assert.equal(expired?.status, "superseded");
  for (const key of ["blobDeleteAfter", "blobDeletedAt", "blobCleanupToken", "blobCleanupReservedAt"] as const) assert.equal(expired?.[key], undefined);
  // A pre-fix stale reservation must not create a false deletion ledger either.
  await f.t.run(ctx => ctx.db.patch(id, { blobDeleteAfter: 1, blobCleanupToken: "stale" }));
  assert.deepEqual(await f.t.run(ctx => prepareDueBlobCleanupCore(ctx, subject)), []);
  assert.equal((await f.t.run(ctx => markBlobCleanupCompleteCore(ctx, { items: [{ submissionId: id, cleanupToken: "stale" }] }, subject))).completed, 0);
  await f.t.withIdentity(f.s.moderatorIdentity).mutation(api.profileMediaSubmissions.setBlobLegalHold, { submissionId: id, held: true, reason: "Preserve existing asset evidence" });
  assert.ok((await f.t.run(ctx => ctx.db.get(id)))?.legalHoldAt);
  assert.deepEqual(await f.t.run(ctx => ctx.db.get(d.assetId)), asset);
  const audits = await f.t.run(ctx => ctx.db.query("profileAuditEvents").collect());
  assert.equal(audits.filter(row => row.action === "profile_media_submission_expired").length, 1);
  assert.equal(audits.filter(row => row.action === "profile_media_submission_blob_deleted").length, 0);
  const kit = await f.t.run(async ctx => getPublicProfileMediaKit(ctx.db, (await ctx.db.get(f.s.profileId))!));
  assert.ok(kit.galleryAssets.some(row => row.assetId === d.assetId));
});

it("expires upload-backed legacy identity proposals through the blob deletion ledger", async () => {
  const { prepareDueBlobCleanupCore, markBlobCleanupCompleteCore } = await import("../../convex/profileMediaSubmissions");
  const t = convexTest({ schema, modules }); const s = await seed(t); const { intent } = await createAndUpload(t, s);
  await t.run(ctx => ctx.db.patch(intent.submissionId, { requestKind: "identity_placement", requestedPlacement: "profile_image", expiresAt: Date.now() - 100 * 24 * 60 * 60 * 1000 }));
  const subject = { tokenIdentifier: "test:operator", issuer: "test", subject: "operator" };
  const due = await t.run(ctx => prepareDueBlobCleanupCore(ctx, subject));
  assert.equal(due.length, 1); assert.ok(due[0].storageKeys.length > 0);
  assert.equal((await t.run(ctx => markBlobCleanupCompleteCore(ctx, { items: due }, subject))).completed, 1);
  assert.ok((await t.run(ctx => ctx.db.get(intent.submissionId)))?.blobDeletedAt);
  const audits = await t.run(ctx => ctx.db.query("profileAuditEvents").collect());
  assert.equal(audits.filter(row => row.action === "profile_media_submission_expired").length, 1);
  assert.equal(audits.filter(row => row.action === "profile_media_submission_blob_deleted").length, 1);
});
