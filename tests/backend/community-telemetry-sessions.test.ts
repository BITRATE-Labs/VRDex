import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { convexTest } from "convex-test";

import { api, internal } from "../../convex/_generated/api";
import {
  connectPrivateGroup,
  connectPublicGroup,
  grantVisibilityOwner,
  identity,
  modules,
  registerAccount,
  schema,
  seedCommunity,
} from "./_communityTelemetryFixture";

describe("community telemetry control plane", () => {
  it("closes a provider-confirmed instance immediately without dropping its remaining occupants or duplicating history", async test => {
    const t = convexTest({ schema, modules });
    await seedCommunity(t);
    const collectorAccountId = await registerAccount(t);
    const integrationId = await connectPublicGroup(t);
    const now = Date.now() + 1000;
    const [claim] = (await t.mutation(internal.communityTelemetry.claimDueAssignments, { collectorAccountId, workerId: "closure-worker", now })).assignments;
    assert.ok(claim);
    const instance = { providerInstanceId: "one", providerLocation: "wrld_example:one", vrchatWorldId: "wrld_example", population: 4 };
    const poll = { integrationId, collectorAccountId, workerId: "closure-worker", fencingToken: claim.fencingToken, collectorVersion: "test", source: "first_party" as const, groupMemberCount: 50, nextPollAt: now + 60_000, now };
    await t.mutation(internal.communityTelemetry.ingestAggregatePoll, { ...poll, pollId: "before-connection", observedAt: now - 2000, instances: [instance] });
    assert.deepEqual(await t.run(ctx => ctx.db.query("instanceSessions").collect()), []);
    await t.mutation(internal.communityTelemetry.ingestAggregatePoll, { ...poll, pollId: "open", observedAt: now, instances: [instance] });
    for (const offset of [1000, 2000]) {
      await t.mutation(internal.communityTelemetry.ingestAggregatePoll, { ...poll, now: now + offset, pollId: `closed-${offset}`, observedAt: now + offset, instances: [{ ...instance, population: offset === 2000 ? 8 : 4, closedAt: now + offset - 500 }] });
    }
    const sessions = await t.run(ctx => ctx.db.query("instanceSessions").collect());
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0]!.state, "closed");
    assert.equal(sessions[0]!.closedAt, now + 500);
    await grantVisibilityOwner(t);
    test.mock.method(Date, "now", () => now + 2000);
    const live = await t.withIdentity(identity).query(api.clubAnalytics.listInstances, {
      communitySlug: "faceless", kind: "live", paginationOpts: { numItems: 10, cursor: null },
    });
    assert.deepEqual(live.page, []);
    const detail = await t.withIdentity(identity).query(api.clubAnalytics.getInstance, {
      communitySlug: "faceless", sessionId: sessions[0]!._id,
    });
    assert.equal(detail?.liveObservedAt, null);
    assert.equal(detail?.closedAt, now + 500);
    const observations = await t.run(ctx => ctx.db.query("communityPopulationObservations").collect());
    assert.deepEqual(observations.map(row => [row.totalPopulation, row.activeInstanceCount]), [[4, 1], [4, 0], [8, 0]]);
    const summaryPage = await t.withIdentity(identity).query(api.clubAnalytics.getInstanceSummaryPage, {
      communitySlug: "faceless", sessionId: sessions[0]!._id, startAt: now, endAt: now + 3000, paginationOpts: { numItems: 100, cursor: null },
    });
    assert.equal(Math.max(...summaryPage.page.map(segment => segment.peak ?? 0)), 8);
    await t.mutation(internal.communityTelemetry.ingestAggregatePoll, { ...poll, pollId: "closed-2000", observedAt: now + 2000, now: now + 30_000, nextPollAt: now + 90_000, instances: [{ ...instance, closedAt: now + 500 }] });
    const afterDuplicate = await t.run(ctx => ctx.db.get(integrationId));
    assert.equal(afterDuplicate!.nextPollAt, now + 90_000);
    assert.equal(afterDuplicate!.lastSuccessfulObservationAt, now + 2000);
    const oldEvent = await t.run(async ctx => {
      const eventId = await ctx.db.insert("events", { title: "Old lobby", sortTitle: "old lobby", startAt: now - 20 * 86400_000, endAt: now - 19 * 86400_000,
        communityProfileId: sessions[0]!.communityProfileId, sourceType: "manual", sourceLabel: "test", eventStatus: "scheduled", publicationState: "published", updatedAt: now });
      await ctx.db.insert("eventInstanceAssociations", { eventId, sessionId: sessions[0]!._id, communityProfileId: sessions[0]!.communityProfileId!, source: "manual", confidence: 1, state: "confirmed", createdAt: now, updatedAt: now });
      return eventId;
    });
    await t.mutation(internal.communityTelemetry.ingestAggregatePoll, { ...poll, pollId: "old-event-tail", observedAt: now + 2500, instances: [{ ...instance, population: 8, closedAt: now + 500 }] });
    const scheduled = await t.run(ctx => ctx.db.system.query("_scheduled_functions").collect());
    assert.ok(scheduled.some(job => job.name.includes("recomputeRollup") && job.args.some(arg => arg.eventId === oldEvent)), "closed-session tails refresh even when the event is outside the recent picker");
    await t.mutation(internal.communityTelemetry.ingestAggregatePoll, { ...poll, pollId: "older-open", observedAt: now + 1000, instances: [instance] });
    assert.equal((await t.run(ctx => ctx.db.query("instanceSessions").collect())).length, 1);
    const alreadyClosed = { ...instance, providerInstanceId: "two", providerLocation: "wrld_example:two", population: 6, closedAt: now - 1000 };
    await t.mutation(internal.communityTelemetry.ingestAggregatePoll, { ...poll, pollId: "found-closed", observedAt: now + 3000, instances: [alreadyClosed] });
    const discovered = await t.run(ctx => ctx.db.query("instanceSessions").filter(q => q.eq(q.field("providerInstanceId"), "two")).unique());
    assert.ok(discovered);
    const discoveredSummary = await t.withIdentity(identity).query(api.clubAnalytics.getInstanceSummaryPage, {
      communitySlug: "faceless", sessionId: discovered._id, startAt: now, endAt: now + 4000, paginationOpts: { numItems: 100, cursor: null },
    });
    assert.equal(discoveredSummary.page[0]!.peak, 6);
  });

  it("retains one long-lived session across missing polls and splits only after confirmed closure", async test => {
    const t = convexTest({ schema, modules });
    let now = Date.parse("2026-11-07T23:30:00.000Z");
    test.mock.method(Date, "now", () => now);
    await seedCommunity(t);
    const collectorAccountId = await registerAccount(t);
    const integrationId = await connectPublicGroup(t);
    await grantVisibilityOwner(t);
    const instance = { providerInstanceId: "long-lived", providerLocation: "wrld_example:long-lived", vrchatWorldId: "wrld_example", population: 16 };
    const openedAt = now;
    const ingest = async (at: number, instances: Array<typeof instance & { closedAt?: number }>) => {
      now = at;
      const [claim] = (await t.mutation(internal.communityTelemetry.claimDueAssignments, {
        collectorAccountId, workerId: "continuity-worker", now,
      })).assignments;
      assert.ok(claim);
      await t.mutation(internal.communityTelemetry.ingestAggregatePoll, {
        integrationId, collectorAccountId, workerId: "continuity-worker", fencingToken: claim.fencingToken,
        pollId: String(at), collectorVersion: "test", source: "first_party", groupMemberCount: 50,
        observedAt: at, now, nextPollAt: at + 1, instances,
      });
      await t.mutation(internal.communityTelemetry.releaseLease, {
        integrationId, collectorAccountId, workerId: "continuity-worker", fencingToken: claim.fencingToken, now,
      });
    };
    const history = () => t.withIdentity(identity).query(api.clubAnalytics.listInstances, {
      communitySlug: "faceless", kind: "history", paginationOpts: { numItems: 3, cursor: null },
    });
    const live = () => t.withIdentity(identity).query(api.clubAnalytics.listInstances, {
      communitySlug: "faceless", kind: "live", paginationOpts: { numItems: 10, cursor: null },
    });
    await ingest(openedAt, [instance]);
    const sessionId = (await history()).page[0]!.id;
    // Repeated group-only success must not renew the missing instance's freshness.
    for (const minutes of [2, 5, 8]) await ingest(openedAt + minutes * 60_000, []);
    const missing = (await history()).page;
    assert.equal(missing.length, 1);
    assert.equal(missing[0]!.state, "open");
    assert.equal(missing[0]!.closedAt, null);
    assert.equal(missing[0]!.lastObservedAt, openedAt);
    assert.equal(missing[0]!.liveObservedAt, null);
    assert.deepEqual((await live()).page, []);
    assert.equal((await t.run(ctx => ctx.db.get(sessionId)))!.updatedAt, openedAt);

    // Six omissions/returns cross local and UTC midnight over a 27-hour lobby.
    for (const hours of [1, 5, 10, 15, 20, 27]) {
      const at = openedAt + hours * 60 * 60_000;
      await ingest(at - 8 * 60_000, []);
      await ingest(at - 4 * 60_000, []);
      await ingest(at, [instance]);
      const rows = (await history()).page;
      assert.equal(rows.length, 1);
      assert.equal(rows[0]!.id, sessionId);
      assert.equal(rows[0]!.openedAt, openedAt);
      assert.equal(rows[0]!.lastObservedAt, at);
      assert.equal(rows[0]!.liveObservedAt, at);
      assert.equal((await live()).page[0]!.id, sessionId);
    }
    const series = await t.withIdentity(identity).query(api.clubAnalytics.getInstanceSeries, {
      communitySlug: "faceless", sessionId, startAt: openedAt, endAt: now + 1,
      paginationOpts: { numItems: 100, cursor: null },
    });
    assert.equal(series.page.length, 7);
    assert.equal(series.page[0]!.at, openedAt);
    const summary = await t.withIdentity(identity).query(api.clubAnalytics.getInstanceSummaryPage, {
      communitySlug: "faceless", sessionId, startAt: openedAt, endAt: now + 1,
      paginationOpts: { numItems: 100, cursor: null },
    });
    assert(summary.page.every(segment => segment.observedDuration === 0));

    const closedAt = now + 60_000;
    await ingest(closedAt, [{ ...instance, closedAt }]);
    await ingest(closedAt + 60_000, [{ ...instance, closedAt }]);
    assert.equal((await history()).page.length, 1);
    assert.equal((await history()).page[0]!.closedAt, closedAt);
    await ingest(closedAt + 120_000, [instance]);
    const reopened = (await history()).page;
    assert.equal(reopened.length, 2);
    assert.notEqual(reopened[0]!.id, sessionId);
    assert.equal(reopened[0]!.openedAt, closedAt + 120_000);
    assert.equal(reopened[1]!.id, sessionId);
    assert.equal(reopened[1]!.closedAt, closedAt);
  });

  it("starts a new session after reconnect and backfills a world discovered later", async () => {
    const t = convexTest({ schema, modules });
    const communityProfileId = await seedCommunity(t);
    const accountId = await registerAccount(t);
    const vrchatGroupId = "grp_00000000-0000-4000-8000-000000000001";
    const vrchatWorldId = "wrld_00000000-0000-4000-8000-000000000001";
    const providerInstanceId = `12345~group(${vrchatGroupId})`;
    const providerLocation = `${vrchatWorldId}:${providerInstanceId}`;
    const integrationId = await t.withIdentity(identity).mutation(api.communityTelemetry.connectGroup, {
      communitySlug: "faceless",
      vrchatGroupId,
      groupVisibility: "public",
      joinPolicy: "free",
    });
    const oldSessionId = await t.run(async (ctx) => {
      const integration = await ctx.db.get(integrationId);
      assert.ok(integration);
      const openedAt = integration.telemetryEpochStartedAt ?? integration.createdAt;
      const sessionId = await ctx.db.insert("instanceSessions", {
        integrationId,
        communityProfileId,
        providerInstanceId,
        providerLocation,
        vrchatWorldId,
        source: "first_party",
        state: "open",
        openedAt,
        lastObservedAt: openedAt,
        consecutiveMisses: 0,
        updatedAt: openedAt,
      });
      await ctx.db.patch(integrationId, {
        state: "disconnected",
        assignedCollectorAccountId: undefined,
        nextPollAt: undefined,
        disconnectedAt: openedAt,
        updatedAt: openedAt,
      });
      await ctx.db.patch(accountId, { assignedGroupCount: 0, updatedAt: openedAt });
      return sessionId;
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
    assert.equal(await t.withIdentity(identity).mutation(api.communityTelemetry.connectGroup, {
      communitySlug: "faceless",
      vrchatGroupId,
      groupVisibility: "public",
      joinPolicy: "free",
    }), integrationId);
    const integration = await t.run((ctx) => ctx.db.get(integrationId));
    assert.ok(integration?.telemetryEpochStartedAt);
    const claimAt = integration.telemetryEpochStartedAt + 1_000;
    const [claim] = await t.mutation(internal.communityTelemetry.claimDueAssignments, {
      collectorAccountId: accountId,
      workerId: "reconnect-worker",
      now: claimAt,
    }).then(result => result.assignments);
    assert.ok(claim);
    const poll = {
      integrationId,
      collectorAccountId: accountId,
      workerId: "reconnect-worker",
      fencingToken: claim.fencingToken,
      collectorVersion: "test-v1",
      source: "first_party" as const,
      groupMemberCount: 10,
      instances: [{ providerInstanceId, providerLocation, vrchatWorldId, population: 4 }],
      nextPollAt: claimAt + 60_000,
    };
    await t.mutation(internal.communityTelemetry.ingestAggregatePoll, {
      ...poll,
      pollId: "reconnect-poll-1",
      observedAt: claimAt + 1_000,
      now: claimAt + 1_000,
    });
    const newSession = await t.run(async (ctx) => {
      const sessions = await ctx.db
        .query("instanceSessions")
        .withIndex("by_integrationId_providerLocation_state_openedAt", (query) =>
          query
            .eq("integrationId", integrationId)
            .eq("providerLocation", providerLocation)
            .eq("state", "open")
            .gte("openedAt", integration.telemetryEpochStartedAt!),
        )
        .collect();
      assert.equal(sessions.length, 1);
      return sessions[0]!;
    });
    assert.notEqual(newSession._id, oldSessionId);
    assert.ok(newSession.openedAt >= integration.telemetryEpochStartedAt);
    assert.equal(newSession.worldId, undefined);

    const worldId = await t.run((ctx) => ctx.db.insert("worlds", {
      slug: "late-world",
      displayName: "Late World",
      sortName: "late world",
      tags: [],
      vrchatWorldId,
      visibilityStatus: "public",
      platformCompatibility: [],
      media: [],
      creatorAttributions: [],
      outboundLinks: [],
      publicationState: "published",
      creationSource: "self",
      updatedAt: claimAt + 2_000,
    }));
    await t.mutation(internal.communityTelemetry.ingestAggregatePoll, {
      ...poll,
      pollId: "reconnect-poll-2",
      observedAt: claimAt + 2_000,
      now: claimAt + 2_000,
    });
    assert.equal((await t.run((ctx) => ctx.db.get(newSession._id)))?.worldId, worldId);
  });

  it("fences workers, deduplicates polls, preserves missing instances, and retains historical observations", async () => {
    const t = convexTest({ schema, modules });
    await seedCommunity(t);
    const accountId = await registerAccount(t);
    const integrationId = await connectPrivateGroup(t);
    const rollupStart = Math.ceil(Date.now() / (60 * 60_000)) * 60 * 60_000;
    const claimAt = rollupStart + 1_000;
    const firstClaims = await t.mutation(internal.communityTelemetry.claimDueAssignments, {
      collectorAccountId: accountId,
      workerId: "worker-one",
      now: claimAt,
    }).then(result => result.assignments);
    assert.equal(firstClaims.length, 1);
    assert.equal(firstClaims[0]?.fencingToken, 1);

    const poll = {
      integrationId,
      collectorAccountId: accountId,
      workerId: "worker-one",
      fencingToken: 1,
      collectorVersion: "test-v1",
      source: "first_party" as const,
      groupMemberCount: 100,
      groupCreatedAt: claimAt - 86_400_000,
      nextPollAt: claimAt + 60_000,
      now: claimAt + 1_000,
    };
    await t.run(ctx => ctx.db.patch(integrationId, { enabledFeatures: ["posts"] }));
    await assert.rejects(t.mutation(internal.communityTelemetry.ingestAggregatePoll, {
      ...poll, pollId: "disabled-poll", observedAt: claimAt + 1_000, instances: [],
    }), /Analytics collection is disabled/);
    await t.run(ctx => ctx.db.patch(integrationId, { enabledFeatures: ["analytics", "posts"] }));
    const first = await t.mutation(internal.communityTelemetry.ingestAggregatePoll, {
      ...poll,
      pollId: "poll-1",
      observedAt: claimAt + 1_000,
      instances: [{
        providerInstanceId: "12345~group(grp_00000000-0000-4000-8000-000000000001)",
        providerLocation: "wrld_00000000-0000-4000-8000-000000000001:12345~group(grp_00000000-0000-4000-8000-000000000001)",
        vrchatWorldId: "wrld_00000000-0000-4000-8000-000000000001",
        population: 12,
      }, {
        providerInstanceId: "12345~group(grp_00000000-0000-4000-8000-000000000001)",
        providerLocation: "wrld_00000000-0000-4000-8000-000000000002:12345~group(grp_00000000-0000-4000-8000-000000000001)",
        vrchatWorldId: "wrld_00000000-0000-4000-8000-000000000002",
        population: 5,
      }],
    });
    assert.equal(first.duplicate, false);
    const groupSnapshots = await t.run(ctx => ctx.db.query("vrchatGroupMemberSnapshots")
      .withIndex("by_vrchatGroupId_observedAt", q => q.eq("vrchatGroupId", "grp_00000000-0000-4000-8000-000000000001")).collect());
    assert.deepEqual(groupSnapshots.map(row => [row.memberCount, row.observedAt, row.groupCreatedAt]), [
      [100, claimAt + 1_000, claimAt - 86_400_000],
    ]);
    await grantVisibilityOwner(t);
    await t.withIdentity(identity).mutation(api.communityTelemetry.setPublicMetric, {
      communitySlug: "faceless", metric: "currentPopulation", enabled: true,
    });
    const publicCurrent = await t.query(api.communityTelemetry.getPublicForCommunity, {
      communitySlug: "faceless", now: claimAt + 2_000,
    });
    assert.ok(publicCurrent);
    assert.equal(publicCurrent.currentPopulation?.value, 17);
    await t.run(ctx => ctx.db.patch(integrationId, { enabledFeatures: ["posts"] }));
    const disabledCurrent = await t.query(api.communityTelemetry.getPublicForCommunity, {
      communitySlug: "faceless", now: claimAt + 2_000,
    });
    assert.equal(disabledCurrent, null);
    await t.run(ctx => ctx.db.patch(integrationId, { enabledFeatures: ["analytics", "posts"] }));
    assert.equal("groupMemberCount" in publicCurrent!, false);
    const publicAtQuietCadence = await t.query(api.communityTelemetry.getPublicForCommunity, {
      communitySlug: "faceless", now: claimAt + 5 * 60_000,
    });
    assert.ok(publicAtQuietCadence);
    assert.equal(publicAtQuietCadence.freshness, "current");
    assert.equal(publicAtQuietCadence.currentPopulation?.value, 17);
    const publicStale = await t.query(api.communityTelemetry.getPublicForCommunity, {
      communitySlug: "faceless", now: claimAt + 7 * 60_000,
    });
    assert.ok(publicStale);
    assert.equal(publicStale.freshness, "stale");
    assert.equal("currentPopulation" in publicStale!, false);
    assert.equal((await t.mutation(internal.communityTelemetry.ingestAggregatePoll, {
      ...poll,
      pollId: "poll-1",
      observedAt: claimAt + 1_000,
      instances: [],
    })).duplicate, true);

    await t.mutation(internal.communityTelemetry.ingestAggregatePoll, {
      ...poll, pollId: "poll-2", observedAt: claimAt + 61_000, instances: [],
    });
    await t.mutation(internal.communityTelemetry.ingestAggregatePoll, {
      ...poll, pollId: "poll-3", observedAt: claimAt + 121_000, instances: [],
    });
    await t.mutation(internal.communityTelemetry.ingestAggregatePoll, {
      ...poll,
      pollId: "poll-4",
      observedAt: claimAt + 181_000,
      instances: [{
        providerInstanceId: "12345~group(grp_00000000-0000-4000-8000-000000000001)",
        providerLocation: "wrld_00000000-0000-4000-8000-000000000001:12345~group(grp_00000000-0000-4000-8000-000000000001)",
        vrchatWorldId: "wrld_00000000-0000-4000-8000-000000000001",
        population: 3,
      }],
    });
    const compacted = await t.run(async (ctx) => ({
      population: await ctx.db.query("communityPopulationObservations").collect(),
      members: await ctx.db.query("communityMemberCountObservations").collect(),
      sessions: await ctx.db.query("instanceSessions").collect(),
    }));
    assert.deepEqual(compacted.population.map((point) => point.totalPopulation), [17, 0, 0, 3]);
    assert.equal(compacted.members.length, 1);
    assert.equal(compacted.sessions.length, 2);
    assert.equal(compacted.sessions.filter((session) => session.providerInstanceId.startsWith("12345")).length, 2);
    assert.equal(new Set(compacted.sessions.map((session) => session.providerLocation)).size, 2);
    assert.equal(compacted.sessions.filter((session) => session.state === "closed").length, 0);

    const rollupId = await t.mutation(internal.communityTelemetry.recomputeRollup, {
      communityProfileId: (await t.run((ctx) => ctx.db.query("profiles").withIndex("by_slug", (query) => query.eq("slug", "faceless")).unique()))!._id,
      grain: "hour",
      bucketStartAt: rollupStart,
      bucketEndAt: rollupStart + 60 * 60_000,
      now: claimAt + 182_000,
    });
    const initialRollup = await t.run((ctx) => ctx.db.get(rollupId));
    assert.equal(initialRollup?.peakConcurrency, 17);
    await grantVisibilityOwner(t);
    await t.withIdentity(identity).mutation(api.communityTelemetry.setPublicMetric, {
      communitySlug: "faceless", metric: "populationHistory", enabled: true,
    });
    const publicHistory = await t.query(api.communityTelemetry.getPublicForCommunity, {
      communitySlug: "faceless", now: claimAt + 182_000,
    });
    assert.ok(publicHistory);
    assert.equal(publicHistory.populationHistory?.length, 1);
    assert.equal("groupMemberCount" in publicHistory!.populationHistory![0]!, false);
    assert.equal("groupMemberGrowth" in publicHistory!.populationHistory![0]!, false);
    await t.run((ctx) => ctx.db.insert("communityPopulationObservations", {
      integrationId,
      idempotencyKey: "late-poll",
      totalPopulation: 20,
      activeInstanceCount: 2,
      worldDistribution: [],
      observedAt: claimAt + 30_000,
      source: "first_party",
      collectorVersion: "test-v1",
      coverageState: "observed",
      fencingToken: 1,
    }));
    const recomputedId = await t.mutation(internal.communityTelemetry.recomputeRollup, {
      communityProfileId: initialRollup!.communityProfileId,
      grain: "hour",
      bucketStartAt: rollupStart,
      bucketEndAt: rollupStart + 60 * 60_000,
      now: claimAt + 183_000,
    });
    assert.equal(recomputedId, rollupId);
    assert.equal((await t.run((ctx) => ctx.db.get(rollupId)))?.peakConcurrency, 20);

    await t.mutation(internal.communityTelemetry.releaseLease, {
      integrationId, collectorAccountId: accountId, workerId: "worker-one", fencingToken: 1, now: claimAt + 182_000,
    });
    await t.run(async (ctx) => ctx.db.patch(integrationId, { nextPollAt: claimAt + 182_000 }));
    const secondClaims = await t.mutation(internal.communityTelemetry.claimDueAssignments, {
      collectorAccountId: accountId,
      workerId: "worker-two",
      now: claimAt + 183_000,
    }).then(result => result.assignments);
    assert.equal(secondClaims[0]?.fencingToken, 2);
    await assert.rejects(
      t.mutation(internal.communityTelemetry.ingestAggregatePoll, {
        ...poll, pollId: "stale-poll", observedAt: claimAt + 184_000, instances: [],
      }),
      /lease is stale/,
    );
    const health = await t.query(internal.communityTelemetry.fleetHealth, {});
    assert.equal(JSON.stringify(health).includes("secret:telemetry"), false);
    assert.equal(JSON.stringify(health).includes("a".repeat(64)), false);
    const retainedRaw = await t.run(async (ctx) => ({
      aggregate: await ctx.db.query("communityPopulationObservations")
        .withIndex("by_integrationId_observedAt", (query) => query.eq("integrationId", integrationId).lt("observedAt", rollupStart + 60 * 60_000))
        .collect(),
      instances: await ctx.db.query("instancePopulationObservations")
        .withIndex("by_integrationId_observedAt", (query) => query.eq("integrationId", integrationId).lt("observedAt", rollupStart + 60 * 60_000))
        .collect(),
    }));
    // Historical rollups must preserve exact observations beyond the old 90-day cutoff.
    assert.ok(retainedRaw.aggregate.length > 0);
    assert.ok(retainedRaw.instances.length > 0);
    const futureNow = rollupStart + 100 * 24 * 60 * 60_000;
    assert.ok([...retainedRaw.aggregate, ...retainedRaw.instances]
      .every((point) => point.observedAt < futureNow - 90 * 24 * 60 * 60_000));
    for (const grain of ["hour", "day"] as const) {
      const duration = (grain === "hour" ? 1 : 24) * 60 * 60_000;
      const bucketStartAt = Math.floor(rollupStart / duration) * duration;
      const historicalRollupId = await t.mutation(internal.communityTelemetry.recomputeRollup, {
        communityProfileId: initialRollup!.communityProfileId,
        grain, bucketStartAt, bucketEndAt: bucketStartAt + duration, now: futureNow,
      });
      assert.ok(await t.run((ctx) => ctx.db.get(historicalRollupId)));
      for (const point of [...retainedRaw.aggregate, ...retainedRaw.instances]) {
        assert.deepEqual(await t.run((ctx) => ctx.db.get(point._id)), point);
      }
    }
    await t.withIdentity(identity).mutation(api.communityTelemetry.disconnectGroup, { communitySlug: "faceless" });
    assert.equal(await t.query(api.communityTelemetry.getPublicForCommunity, { communitySlug: "faceless", now: claimAt + 125_000 }), null);
    await assert.rejects(t.withIdentity(identity).mutation(api.communityTelemetry.setPublicMetric, {
      communitySlug: "faceless", metric: "currentPopulation", enabled: true,
    }), /disconnecting or disconnected/);
    const cleanupClaims = await t.mutation(internal.communityTelemetry.claimDueAssignments, {
      collectorAccountId: accountId, workerId: "worker-three", now: claimAt + 185_000,
    }).then(result => result.assignments);
    const disconnectClaim = cleanupClaims[0];
    assert.ok(disconnectClaim);
    assert.equal(disconnectClaim.state, "disconnecting");
    assert.equal(disconnectClaim.fencingToken, 3);
    await t.mutation(internal.communityTelemetry.recordMembershipResult, {
      integrationId, collectorAccountId: accountId, workerId: "worker-three", fencingToken: 3, state: "disconnected",
      groupVisibility: "private", joinPolicy: "request", detail: "service_account_left_group", now: claimAt + 186_000,
    });
    const account = await t.run((ctx) => ctx.db.get(accountId));
    assert.equal(account?.assignedGroupCount, 0);
    assert.equal((await t.run((ctx) => ctx.db.get(integrationId)))?.assignedCollectorAccountId, undefined);
  });
});
