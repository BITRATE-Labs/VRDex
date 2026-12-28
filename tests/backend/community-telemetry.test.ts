import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { convexTest } from "convex-test";

import { api, internal } from "../../convex/_generated/api";
import cronsModule from "../../convex/crons";

import { newClerkUserId } from "./_clerkTestIdentity";
import {
  NOW,
  connectPublicGroup,
  grantVisibilityOwner,
  identity,
  modules,
  registerAccount,
  schema,
  seedCommunity,
} from "./_communityTelemetryFixture";
import { activeOwner, privateMetrics } from "./_communityRecords";

async function seedRetainedTelemetry() {
  const t = convexTest({ schema, modules });
  const communityProfileId = await seedCommunity(t);
  await registerAccount(t);
  const integrationId = await connectPublicGroup(t);
  const ownerIdentity = await t.run(async (ctx) => {
    const integration = (await ctx.db.get(integrationId))!;
    const startAt = integration.telemetryEpochStartedAt ?? integration.createdAt;
    const observedAt = startAt + 120_000;
    const ownerClerkUserId = newClerkUserId();
    const ownerId = await ctx.db.insert("users", {
      clerkUserId: ownerClerkUserId,
      email: "telemetry-owner@example.test",
      emailVerificationTime: NOW,
    });
    await ctx.db.insert("profileOwners", activeOwner(communityProfileId, ownerId, NOW));
    await ctx.db.patch(integrationId, {
      enabledFeatures: ["analytics", "posts"],
      lastSuccessfulObservationAt: observedAt,
      publicMetrics: {
        currentPopulation: true, populationHistory: true, groupMemberCount: true,
        groupMemberGrowth: true, eventRecaps: true,
      },
    });
    await ctx.db.insert("communityPopulationObservations", {
      integrationId, idempotencyKey: "public-disable-population", totalPopulation: 17,
      activeInstanceCount: 2, worldDistribution: [], observedAt,
      source: "first_party", collectorVersion: "test-v1", coverageState: "observed", fencingToken: 1,
    });
    for (const [index, memberCount] of [100, 105].entries()) {
      await ctx.db.insert("communityMemberCountObservations", {
        integrationId, communityProfileId, idempotencyKey: `public-disable-member-${index}`,
        vrchatGroupId: integration.vrchatGroupId, memberCount,
        observedAt: observedAt - (1 - index) * 60_000,
        source: "first_party", collectorVersion: "test-v1", coverageState: "observed", fencingToken: 1,
      });
    }
    const eventId = await ctx.db.insert("events", {
      slug: "retained-recap", title: "Retained Recap", sortTitle: "retained recap",
      startAt: startAt + 30_000, endAt: observedAt, communityProfileId,
      sourceType: "manual", sourceLabel: "test", eventStatus: "scheduled",
      publicationState: "published", publishedAt: startAt, updatedAt: startAt,
    });
    for (const grain of ["hour", "event"] as const) {
      await ctx.db.insert("communityTelemetryRollups", {
        communityProfileId, ...(grain === "event" ? { eventId } : {}), grain,
        bucketStartAt: startAt + 30_000, bucketEndAt: observedAt,
        rollupVersion: "community-telemetry-v1", currentPopulation: 17,
        activeInstanceCount: 2, peakConcurrency: 18, playerMinutes: 60,
        coverageRatio: 1, groupMemberCount: 105, groupMemberGrowth: 5,
        worldDistribution: [], computedAt: observedAt,
      });
    }
    return { subject: ownerClerkUserId, issuer: "test", emailVerified: true };
  });
  return { t, integrationId, ownerIdentity };
}

describe("community telemetry control plane", () => {
  it("retains independent private diagnostics without changing population or legacy rows", async () => {
    const t = convexTest({ schema, modules });
    await seedCommunity(t);
    const collectorAccountId = await registerAccount(t);
    const integrationId = await connectPublicGroup(t);
    await grantVisibilityOwner(t);
    const now = Date.now() + 1000;
    const [claim] = (await t.mutation(internal.communityTelemetry.claimDueAssignments, { collectorAccountId, workerId: "diagnostics-worker", now })).assignments;
    assert.ok(claim);
    const instance = { providerInstanceId: "paired", providerLocation: "wrld_example:paired", vrchatWorldId: "wrld_example", population: 4 };
    const poll = { integrationId, collectorAccountId, workerId: "diagnostics-worker", fencingToken: claim.fencingToken, collectorVersion: "test", source: "first_party" as const, groupMemberCount: 50, nextPollAt: now + 60_000, now };
    const samples = [{}, { userCount: null, queueSize: null, platforms: null }, { userCount: 95, queueSize: 120, platforms: { standalonewindows: 82, android: 0, future_platform: 3 } }, { userCount: 0, queueSize: 0, platforms: {} }];
    for (const [index, diagnostics] of samples.entries()) {
      await t.mutation(internal.communityTelemetry.ingestAggregatePoll, { ...poll, pollId: `paired-${index}`, observedAt: now + index, instances: [{ ...instance, ...diagnostics }] });
    }
    const rows = await t.run(ctx => ctx.db.query("instancePopulationObservations").collect());
    assert.equal(rows.length, 4);
    for (const row of rows.slice(0, 2)) for (const key of ["userCount", "queueSize", "platforms"]) assert.equal(Object.hasOwn(row, key), false);
    assert.equal(rows[2]!.userCount, 95);
    assert.equal(rows[2]!.queueSize, 120);
    assert.deepEqual(rows[2]!.platforms, { standalonewindows: 82, android: 0, future_platform: 3 });
    assert.equal(rows[3]!.queueSize, 0);
    const args = { communitySlug: "faceless", sessionId: rows[0]!.sessionId, startAt: now + 1, endAt: now + 3, paginationOpts: { numItems: 10, cursor: null } };
    const series = await t.withIdentity(identity).query(api.clubAnalytics.getInstanceSeries, args);
    assert.equal(series.page[1]!.userCount, 95);
    assert.equal(series.page[1]!.queueSize, 120);
    assert.deepEqual(series.page[1]!.platforms, { standalonewindows: 82, android: 0, future_platform: 3 });
    assert.equal(Object.hasOwn(series.before!, "queueSize"), false);
    assert.equal(series.after!.queueSize, 0);
    await assert.rejects(t.query(api.clubAnalytics.getInstanceSeries, args));
    await assert.rejects(t.withIdentity({ subject: "unrelated", issuer: "test", tokenIdentifier: "test|unrelated" }).query(api.clubAnalytics.getInstanceSeries, args));
    assert.deepEqual((await t.run(ctx => ctx.db.query("communityPopulationObservations").collect())).map(row => row.totalPopulation), [4, 4, 4, 4]);
    const dashboard = await t.withIdentity(identity).query(api.communityTelemetry.getPrivateDashboard, { communitySlug: "faceless", now: now + 3 });
    assert.ok(dashboard);
    for (const row of dashboard.instancePopulation) for (const key of ["userCount", "queueSize", "platforms"]) assert.equal(Object.hasOwn(row, key), false);
    await t.run(ctx => ctx.db.patch(integrationId, { publicMetrics: { currentPopulation: true, populationHistory: true, groupMemberCount: false, groupMemberGrowth: false, eventRecaps: false } }));
    const publicView = await t.query(api.communityTelemetry.getPublicForCommunity, { communitySlug: "faceless", now: now + 3 });
    assert.equal(publicView?.currentPopulation?.value, 4);
    assert.equal(/userCount|queueSize|platforms/.test(JSON.stringify(publicView)), false);
    for (const diagnostics of [{ userCount: -1 }, { queueSize: 1.5 }, { userCount: Number.MAX_SAFE_INTEGER + 1 }, { platforms: { windows: -1 } }, { platforms: { windows: Number.MAX_SAFE_INTEGER + 1 } }, { platforms: { "bad key": 1 } }, { platforms: { usr_private: 1 } }, { platforms: { USR_private: 1 } }, { platforms: { ["a".repeat(65)]: 1 } }, { platforms: Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`platform${i}`, 0])) }]) {
      await assert.rejects(t.mutation(internal.communityTelemetry.ingestAggregatePoll, { ...poll, pollId: "invalid", observedAt: now + 5, instances: [{ ...instance, ...diagnostics }] }));
    }
    assert.equal((await t.run(ctx => ctx.db.query("instancePopulationObservations").collect())).length, 4);
  });

  it("schedules telemetry rollups without scheduling raw-history deletion", () => {
    const crons = (cronsModule as unknown as { default?: typeof cronsModule }).default ?? cronsModule;
    const jobs = JSON.parse(crons.export());
    for (const state of ["pending", "claimed"]) {
      const deadline = jobs[`expire unsent club operations: ${state}`];
      assert.equal(deadline.name, "clubOperations:expireUnsent");
      assert.deepEqual(deadline.args, [{ state }]);
      assert.equal(deadline.schedule.minutes, 1);
    }
    assert.ok(jobs["community telemetry rollups"]);
    assert.equal(jobs["community telemetry raw compaction"], undefined);
    assert.equal(JSON.stringify(jobs).includes("scheduleTelemetryCompaction"), false);
  });

  it("enforces authority and keeps every public metric private by default", async () => {
    const t = convexTest({ schema, modules });
    await seedCommunity(t);
    await registerAccount(t);

    await assert.rejects(
      t.mutation(api.communityTelemetry.connectGroup, {
        communitySlug: "faceless",
        vrchatGroupId: "grp_00000000-0000-4000-8000-000000000001",
        groupVisibility: "public",
        joinPolicy: "free",
      }),
      /signed-in user/,
    );

    await connectPublicGroup(t);

    const dashboard = await t.withIdentity(identity).query(api.communityTelemetry.getPrivateDashboard, {
      communitySlug: "faceless",
      now: NOW,
    });
    assert.deepEqual(dashboard?.integration.publicMetrics, privateMetrics());
    assert.equal(await t.query(api.communityTelemetry.getPublicForCommunity, { communitySlug: "faceless", now: NOW }), null);
    await assert.rejects(
      t.query(api.communityTelemetry.getPrivateDashboard, { communitySlug: "faceless", now: NOW }),
      /do not have access/,
    );
  });

  it("rejects malformed group IDs and conflicting connection retries", async () => {
    const t = convexTest({ schema, modules });
    await seedCommunity(t);
    const accountId = await registerAccount(t);
    const connect = (vrchatGroupId: string, groupVisibility: "public" | "private", joinPolicy: "free" | "request" | "invite") =>
      t.withIdentity(identity).mutation(api.communityTelemetry.connectGroup, {
        communitySlug: "faceless", vrchatGroupId, groupVisibility, joinPolicy,
      });
    const firstGroup = "grp_00000000-0000-4000-8000-000000000001";
    const secondGroup = "grp_00000000-0000-4000-8000-000000000002";

    await assert.rejects(connect("grp_not-a-real-id", "public", "free"), /VRChat group ID is invalid/);
    const attempts = await Promise.allSettled([
      connect(firstGroup, "public", "free"),
      connect(secondGroup, "private", "request"),
    ]);
    assert.equal(attempts.filter((attempt) => attempt.status === "fulfilled").length, 1);
    assert.equal(attempts.filter((attempt) => attempt.status === "rejected").length, 1);
    const integration = await t.run(async (ctx) =>
      (await ctx.db.query("communityVrchatIntegrations").collect())[0]);
    assert.ok(integration);
    assert.equal(await connect(integration.vrchatGroupId, integration.groupVisibility, integration.joinPolicy), integration._id);
    await assert.rejects(connect(integration.vrchatGroupId === firstGroup ? secondGroup : firstGroup,
      integration.groupVisibility, integration.joinPolicy), /Refresh to continue\./);
    await assert.rejects(connect(integration.vrchatGroupId,
      integration.groupVisibility === "public" ? "private" : "public", integration.joinPolicy),
    /Refresh to continue\./);
    await assert.rejects(connect(integration.vrchatGroupId, integration.groupVisibility,
      integration.joinPolicy === "free" ? "request" : "free"),
    /Refresh to continue\./);
    await t.run((ctx) => ctx.db.patch(integration._id, { state: "blocked" }));
    await assert.rejects(connect(integration.vrchatGroupId, integration.groupVisibility, integration.joinPolicy),
      /Refresh to continue\./);
    await t.withIdentity(identity).mutation(api.communityTelemetry.disconnectGroup, { communitySlug: "faceless" });
    assert.equal((await t.run((ctx) => ctx.db.get(integration._id)))?.state, "disconnecting");
    await assert.rejects(connect(integration.vrchatGroupId, integration.groupVisibility, integration.joinPolicy),
      /Refresh to continue\./);
    await t.run(async (ctx) => {
      assert.equal((await ctx.db.query("communityVrchatIntegrations").collect()).length, 1);
      assert.equal((await ctx.db.get(accountId))?.assignedGroupCount, 1);
    });
  });

  it("hides retained public telemetry when analytics is disabled while owners and staff keep history", async () => {
    const { t, integrationId, ownerIdentity } = await seedRetainedTelemetry();
    const now = await t.run(async (ctx) => (await ctx.db.get(integrationId))!.lastSuccessfulObservationAt! + 1_000);
    const publicRead = () => t.query(api.communityTelemetry.getPublicForCommunity, { communitySlug: "faceless", now });
    const profileRead = () => t.query(api.profiles.getPublicBySlug, { slug: "faceless", now });
    const enabled = await publicRead();
    assert.ok(enabled);
    assert.equal(enabled.currentPopulation?.value, 17);
    assert.equal(enabled.populationHistory?.[0]?.groupMemberGrowth, 5);
    assert.equal(enabled.groupMemberCount?.value, 105);
    assert.equal(enabled.groupMemberGrowth?.value, 5);
    const recap = enabled.eventRecaps?.[0];
    assert.ok(recap);
    assert.equal(recap.groupMemberCount, 105);
    assert.equal(recap.groupMemberGrowth, 5);
    assert.deepEqual((await profileRead())?.telemetry, enabled);

    for (const enabledFeatures of [["posts"], []] as const) {
      await t.run((ctx) => ctx.db.patch(integrationId, { enabledFeatures: [...enabledFeatures] }));
      assert.equal(await publicRead(), null);
      assert.equal((await profileRead())?.telemetry, undefined);
      const ownerHistory = await t.withIdentity(ownerIdentity).query(api.communityTelemetry.getPrivateDashboard, {
        communitySlug: "faceless", now,
      });
      const staffHistory = await t.withIdentity(identity).query(api.communityTelemetry.getPrivateDashboard, {
        communitySlug: "faceless", now,
      });
      for (const history of [ownerHistory, staffHistory]) {
        assert.ok(history);
        assert.equal(history.population.length, 1);
        assert.equal(history.memberCounts.length, 2);
        assert.equal(history.rollups.length, 2);
      }
    }
    await t.run((ctx) => ctx.db.patch(integrationId, { enabledFeatures: undefined }));
    assert.equal((await publicRead())?.eventRecaps?.length, 1);
    const staleHistory = await t.query(api.communityTelemetry.getPublicForCommunity, {
      communitySlug: "faceless", now: now + 7 * 60_000,
    });
    assert.ok(staleHistory);
    assert.equal(staleHistory.freshness, "stale");
    assert.equal(staleHistory.currentPopulation, undefined);
    assert.equal(staleHistory.populationHistory?.length, 1);
    await t.run((ctx) => ctx.db.patch(integrationId, { enabledFeatures: ["analytics"] }));
    const restored = await profileRead();
    assert.ok(restored?.telemetry);
    assert.ok(restored.telemetry.populationHistory);
    assert.equal(restored.telemetry.populationHistory.length, 1);
  });

  it("allows the singleton community owner to manage telemetry without a delegated authority row", async () => {
    const t = convexTest({ schema, modules });
    const communityProfileId = await seedCommunity(t);
    const ownerIdentity = await t.run(async (ctx) => {
      const clerkUserId2 = newClerkUserId();
      const userId = await ctx.db.insert("users", {
        clerkUserId: clerkUserId2,
        name: "Community Owner",
        email: "owner@example.com",
        emailVerificationTime: NOW,
      });
      await ctx.db.insert("profileOwners", activeOwner(communityProfileId, userId, NOW));
      return { subject: clerkUserId2, emailVerified: true, issuer: "test", tokenIdentifier: `test|${userId}` };
    });
    await registerAccount(t);

    await t.withIdentity(ownerIdentity).mutation(api.communityTelemetry.connectGroup, {
      communitySlug: "faceless",
      vrchatGroupId: "grp_00000000-0000-4000-8000-000000000001",
      groupVisibility: "public",
      joinPolicy: "free",
    });
    const dashboard = await t.withIdentity(ownerIdentity).query(api.communityTelemetry.getPrivateDashboard, {
      communitySlug: "faceless",
      now: NOW,
    });
    assert.equal(dashboard?.community.slug, "faceless");
  });
});

it("preserves canonical group identity and history when a disconnected community connects a different group", async () => {
  const t = convexTest({ schema, modules });
  const communityProfileId = await seedCommunity(t);
  const accountId = await registerAccount(t);
  const oldGroup = "grp_00000000-0000-4000-8000-000000000001";
  const newGroup = "grp_00000000-0000-4000-8000-000000000002";
  const connect = (vrchatGroupId: string) => t.withIdentity(identity).mutation(api.communityTelemetry.connectGroup, {
    communitySlug: "faceless", vrchatGroupId, groupVisibility: "public", joinPolicy: "free",
  });
  const oldId = await connect(oldGroup);
  const history = await t.run(async ctx => {
    await ctx.db.patch(oldId, { state: "disconnected", assignedCollectorAccountId: undefined });
    await ctx.db.patch(accountId, { assignedGroupCount: 0 });
    const policyId = (await ctx.db.query("vrchatGroupObservationPolicies").withIndex("by_vrchatGroupId", q => q.eq("vrchatGroupId", oldGroup)).unique())!._id;
    await ctx.db.patch(policyId, {decision: {kind: "stopped", reason: "disconnected", actor: "migration", at: NOW}});
    const observationId = await ctx.db.insert("communityPopulationObservations", { integrationId: oldId, idempotencyKey: "relink-history", totalPopulation: 7,
      activeInstanceCount: 1, worldDistribution: [], observedAt: NOW, source: "first_party", collectorVersion: "test", coverageState: "observed", fencingToken: 1 });
    return { policyId, observationId };
  });
  const snapshot = () => t.run(async ctx => ({ integration: await ctx.db.get(oldId), policy: await ctx.db.get(history.policyId), observation: await ctx.db.get(history.observationId) }));
  const before = await snapshot();
  const newId = await connect(newGroup);
  assert.notEqual(newId, oldId);
  assert.deepEqual(await snapshot(), before);
  assert.equal((await t.withIdentity(identity).query(api.communityTelemetry.getPrivateDashboard, { communitySlug: "faceless" }))?.integration.vrchatGroupId, newGroup);
  assert.equal((await t.withIdentity(identity).query(api.clubConnection.get, { communityProfileId }))?.integrationId, newId);
  assert.equal(await connect(newGroup), newId);
  await t.run(async ctx => {
    await ctx.db.patch(newId, { state: "disconnected", assignedCollectorAccountId: undefined });
    await ctx.db.patch(accountId, { assignedGroupCount: 0 });
  });
  assert.equal((await t.withIdentity(identity).query(api.clubConnection.get, { communityProfileId }))?.integrationId, newId);
  await assert.rejects(connect(oldGroup), /stopped.*Resume/);
  assert.deepEqual(await snapshot(), before);
  assert.equal((await t.withIdentity(identity).query(api.clubConnection.get, { communityProfileId }))?.integrationId, newId);
});
