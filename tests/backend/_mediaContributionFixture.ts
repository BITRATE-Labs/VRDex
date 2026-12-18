import type { Id } from "../../convex/_generated/dataModel";
import assert from "node:assert/strict";
import { convexTest } from "convex-test";
import { api } from "../../convex/_generated/api";
import {
  enableMediaSubmissions,
  modules,
  schema,
  seed,
  createAndUpload,
} from "./_mediaReviewFixture";

enableMediaSubmissions();

export async function retimeSubmission(t: ReturnType<typeof convexTest>, submissionId: Id<"profileMediaSubmissions">, createdAt: number) {
  await t.run(async ctx => {
    const submission = (await ctx.db.get(submissionId))!;
    await ctx.db.patch(submissionId, { createdAt });
    for (const scope of [`actor:${submission.submitterUserId}`, `target:${submission.profileId}`]) {
      const ledger = await ctx.db.query("contributionCapacity").withIndex("by_scope", q => q.eq("scope", scope)).unique();
      if (ledger?.submissionTimes) await ctx.db.patch(ledger._id, {
        submissionTimes: ledger.submissionTimes.map(time => time === submission.createdAt ? createdAt : time),
      });
    }
  });
}
export async function fixture(profileType: "person" | "community" = "person", independentlyApproved = false) {
  const t = convexTest({ schema, modules });
  const s = await seed(t, profileType);
  const { intent } = await createAndUpload(t, s);
  const grant = await t.run(ctx => ctx.db.insert("accountFeatureGrants", {
    userId: s.contributorUserId, feature: "trusted_publisher", state: "active",
    grantedBy: { tokenIdentifier: "test:operator", issuer: "test", subject: "operator" },
    grantedAt: Date.now(), updatedAt: Date.now(),
  }));
  const actor = t.withIdentity(s.contributorIdentity);
  if (independentlyApproved) await t.run(ctx => ctx.db.patch(grant, { state: "revoked" }));
  const reviewer = independentlyApproved ? t.withIdentity(s.moderatorIdentity) : actor;
  const pending = await reviewer.query(independentlyApproved ? api.profileMediaSubmissions.reviewDetail : api.profileMediaSubmissions.publisherDetail, { submissionId: intent.submissionId });
  assert.ok(pending);
  assert.equal((await reviewer.mutation(independentlyApproved ? api.profileMediaSubmissions.decideWithReceipt : api.profileMediaSubmissions.publish, {
    submissionId: intent.submissionId, expectedReviewVersion: pending.reviewVersion, idempotencyKey: "publish",
    ...(independentlyApproved ? { decision: "approve", privateReason: "Independently reviewed" } : {}),
  })).operationState, "committed");
  await retimeSubmission(t, intent.submissionId, Date.now() - 60_000);
  const detail = () => actor.query(api.profileMediaSubmissions.contributionDetail, { submissionId: intent.submissionId });
  const place = async (action: "select_primary" | "clear_primary", idempotencyKey = crypto.randomUUID()) => {
    const d = await detail();
    return actor.mutation(api.profileMediaSubmissions.placeContribution, {
      submissionId: intent.submissionId, expectedContributionVersion: d.contributionVersion, action, idempotencyKey,
    });
  };
  const placements = () => t.run(async ctx => (await ctx.db.query("profileAssetPlacements").collect()).filter(p => p.state === "active").map(p => p.placement).sort());
  return { t, s, intent, grant, actor, detail, place, placements };
}

export async function occupyFallback(f: Awaited<ReturnType<typeof fixture>>) {
  await f.t.run(ctx => ctx.db.patch(f.s.profileId, { avatarImageUrl: "https://example.test/current.png" }));
}
export async function contributionAttestation(f: Awaited<ReturnType<typeof fixture>>) {
  await f.t.run(ctx => ctx.db.insert("oauthAccessTokens", { tokenId: "replacement-token", clientId: "client", subjectType: "user", userId: f.s.contributorUserId,
    resource: "https://example.test/mcp", scopes: ["mcp:read", "mcp:write", "assets:contribute"], status: "active", issuedAt: Date.now(), expiresAt: Date.now() + 60_000 }));
  return { actorUserId: f.s.contributorUserId, oauthTokenId: "replacement-token", oauthClientId: "client", emailVerified: true, emailVerificationAttestedAt: Date.now() };
}
