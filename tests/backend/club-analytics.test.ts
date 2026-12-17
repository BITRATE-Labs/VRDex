import { defaultClubVisibility } from "../../convex/_clubModel";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { api } from "../../convex/_generated/api";
import { summarizeSeries, timeBuckets } from "../../convex/_clubAnalyticsMath";
import { epoch, restrictToOwner, setup } from "./_clubAnalyticsFixture";

it('private buckets and paginated series retain an explicit outage break', async () => {
  const s = await setup();
  await s.t.run(async ctx => {
    for (const offset of [0, 120_000, 240_000]) await ctx.db.insert('communityPopulationObservations', {
      integrationId: s.integrationId, idempotencyKey: `gap-${offset}`, totalPopulation: 10,
      activeInstanceCount: 1, worldDistribution: [], observedAt: epoch + offset,
      source: 'first_party', collectorVersion: 'test', coverageState: 'observed', fencingToken: 1,
    });
    await ctx.db.insert('collectionCoverageWindows', { integrationId: s.integrationId,
      state: 'degraded', startedAt: epoch + 30_000, endedAt: epoch + 90_000,
      updatedAt: epoch + 90_000, source: 'first_party', collectorVersion: 'test' });
  });
  const bucket = await s.owner.query(api.clubAnalytics.getBucket, { communitySlug: 'analytics', startAt: epoch, endAt: epoch + 240_000 });
  assert.equal(bucket.population?.coverageRatio, 0.5);
  const first = await s.owner.query(api.clubAnalytics.getSeries, { communitySlug: 'analytics', kind: 'population', startAt: epoch, endAt: epoch + 240_000, paginationOpts: {numItems: 1, cursor: null} });
  const second = await s.owner.query(api.clubAnalytics.getSeries, { communitySlug: 'analytics', kind: 'population', startAt: epoch, endAt: epoch + 240_000, paginationOpts: {numItems: 1, cursor: first.continueCursor} });
  assert.equal(second.page[0]?.breakBefore, true);
});
it("accepts a display attempt nonce and returns server evaluation time", async () => {
  const s = await setup();
  const before = Date.now();
  const result = await s.owner.query(api.clubAnalytics.getContext, {
    communitySlug: "analytics",
    freshnessNonce: "display-attempt",
  });
  assert.ok(result.now >= before && result.now <= Date.now());
});
it("reports when the latest retained group member count was observed", async test => {
  test.mock.method(Date, "now", () => epoch + 8 * 3600_000);
  const s = await setup();
  await s.t.run(ctx => ctx.db.insert("communityMemberCountObservations", {
    integrationId: s.integrationId, communityProfileId: s.communityProfileId,
    idempotencyKey: "quiet-count", vrchatGroupId: "grp_example",
    memberCount: 101, observedAt: epoch + 3600_000, source: "first_party",
    collectorVersion: "test", coverageState: "observed", fencingToken: 1,
  }));
  const current = (await s.owner.query(api.clubAnalytics.getContext, {
    communitySlug: "analytics", freshnessNonce: "quiet-day",
  })).current;
  assert.equal(current.groupMemberCount, 101);
  assert.equal(current.groupMemberObservedAt, epoch + 3600_000);
  assert.equal(current.observedAt, undefined);
});
it("uses the one-member founding baseline only for growth periods containing founding", async test => {
  test.mock.method(Date, "now", () => epoch + 3 * 86400_000);
  const s = await setup();
  const foundedAt = epoch + 1000;
  await s.t.run(async ctx => {
    await ctx.db.insert("vrchatGroupMemberMetadata", { vrchatGroupId: "grp_example", groupCreatedAt: foundedAt, updatedAt: epoch });
    for (const [count, at] of [[12, epoch + 2000], [15, epoch + 86400_000 + 2000]]) {
      await ctx.db.insert("communityMemberCountObservations", {
        integrationId: s.integrationId, communityProfileId: s.communityProfileId,
        idempotencyKey: `count-${at}`, vrchatGroupId: "grp_example",
        memberCount: count!, observedAt: at!, source: "first_party",
        collectorVersion: "test", coverageState: "observed", fencingToken: 1,
      });
    }
  });
  const context = await s.owner.query(api.clubAnalytics.getContext, { communitySlug: "analytics" });
  assert.equal(context.groupCreatedAt, foundedAt);
  const first = await s.owner.query(api.clubAnalytics.getBucket, { communitySlug: "analytics", startAt: epoch, endAt: epoch + 86400_000 });
  assert.equal(first.membership?.netChange, 11);
  const later = await s.owner.query(api.clubAnalytics.getBucket, { communitySlug: "analytics", startAt: epoch + 86400_000, endAt: epoch + 2 * 86400_000 });
  assert.equal(later.membership?.netChange, 3);
  await restrictToOwner(s.owner, "group_size");
  const hiddenCount = await s.staff.query(api.clubAnalytics.getBucket, { communitySlug: "analytics", startAt: epoch, endAt: epoch + 86400_000 });
  assert.equal(hiddenCount.membership?.lastValue, null);
  assert.equal(hiddenCount.membership?.netChange, null);
  const observedDelta = await s.staff.query(api.clubAnalytics.getBucket, { communitySlug: "analytics", startAt: epoch + 86400_000, endAt: epoch + 2 * 86400_000 });
  assert.equal(observedDelta.membership?.netChange, 3);
});
it("event recaps fill visible pages past hidden newer rows and preserve equal-time cursors", async () => {
  const s = await setup();
  await s.t.run(async ctx => {
    const authority = await ctx.db.query("communityAuthorities")
      .withIndex("by_communityProfileId_state", q => q.eq("communityProfileId", s.communityProfileId).eq("state", "active"))
      .first();
    await ctx.db.patch(authority!._id, { capabilities: ["manage_integrations"] });
  });
  await s.t.run(async ctx => {
    for (const [title, offset, publicationState] of [
      ["Published older", 1000, "published"],
      ["Published tie one", 3000, "published"],
      ["Published tie two", 3000, "published"],
      ["Hidden newest", 4000, "draft_private"],
    ] as const) {
      const eventId = await ctx.db.insert("events", {
        title, sortTitle: title.toLowerCase(), startAt: epoch + offset,
        communityProfileId: s.communityProfileId, sourceType: "manual",
        sourceLabel: "test", eventStatus: "scheduled", publicationState,
        updatedAt: epoch,
      });
      await ctx.db.insert("communityTelemetryRollups", {
        communityProfileId: s.communityProfileId, eventId, grain: "event",
        bucketStartAt: epoch + offset, bucketEndAt: epoch + offset + 1000,
        rollupVersion: "community-telemetry-v1", activeInstanceCount: 1,
        peakConcurrency: 10, playerMinutes: 10, coverageRatio: 1,
        worldDistribution: [], computedAt: epoch + offset + 1000,
      });
    }
    const hiddenEventId = await ctx.db.insert("events", {
      title: "More hidden", sortTitle: "more hidden", startAt: epoch + 5000,
      communityProfileId: s.communityProfileId, sourceType: "manual",
      sourceLabel: "test", eventStatus: "scheduled",
      publicationState: "draft_private", updatedAt: epoch,
    });
    for (let index = 0; index < 25; index++)
      await ctx.db.insert("communityTelemetryRollups", {
        communityProfileId: s.communityProfileId, eventId: hiddenEventId,
        grain: "event", bucketStartAt: epoch + 5000 + index,
        bucketEndAt: epoch + 6000 + index,
        rollupVersion: "community-telemetry-v1", activeInstanceCount: 1,
        peakConcurrency: 1, playerMinutes: 1, coverageRatio: 1,
        worldDistribution: [], computedAt: epoch + 6000 + index,
      });
  });
  let cursor: string | null = null;
  const titles: string[] = [];
  for (let index = 0; index < 5; index++) {
    const result = await s.staff.query(api.clubAnalytics.listEventRecaps, {
      communitySlug: "analytics", startAt: epoch, endAt: epoch + 86400_000,
      paginationOpts: { numItems: 1, cursor },
    });
    titles.push(...result.page.map(row => row.title));
    if (result.isDone) break;
    assert.equal(result.page.length, 1, "a visible recap must fill each nonterminal page");
    assert.notEqual(result.continueCursor, cursor);
    if (index === 0) await s.t.run(ctx => ctx.db.delete(result.page[0]!.id));
    cursor = result.continueCursor;
  }
  assert.deepEqual(titles, ["Published tie two", "Published tie one", "Published older"]);
});
describe("analytics temporal math", () => {
  it("uses 23/25-hour local DST days and preserves the repeated hour", () => {
    const spring = timeBuckets(
      Date.parse("2026-03-08T05:00:00Z"),
      Date.parse("2026-03-09T04:00:00Z"),
      "America/New_York",
    );
    assert.equal(spring.length, 1);
    assert.equal(spring[0]!.endAt - spring[0]!.startAt, 23 * 3600_000);
    const fall = timeBuckets(
      Date.parse("2026-11-01T04:00:00Z"),
      Date.parse("2026-11-02T05:00:00Z"),
      "America/New_York",
      "hour",
    );
    assert.equal(fall.length, 25);
    assert.equal(new Set(fall.map((b) => b.startAt)).size, 25);
  });
  it("clips boundary intervals and excludes long gaps and estimates", () => {
    const result = summarizeSeries(
      [
        { at: -120_000, value: 0, coverage: "observed" },
        { at: 120_000, value: 20, coverage: "observed" },
      ],
      0,
      60_000,
    );
    assert.equal(result.average, 12.5);
    assert.equal(result.peak, null);
    assert.equal(result.coverageRatio, 1);
    assert.equal(result.playerHours, 12.5 / 60);
    const missing = summarizeSeries(
      [
        { at: 0, value: 30, coverage: "observed" },
        { at: 360_001, value: 60, coverage: "observed" },
        { at: 420_000, value: 40, coverage: "estimated" },
      ],
      0,
      480_000,
    );
    assert.equal(missing.average, null);
    assert.equal(missing.playerHours, null);
    assert.equal(missing.coverageRatio, 0);
    assert.equal(missing.peak, 60);
    assert.equal(
      summarizeSeries(
        [
          { at: 0, value: 0, coverage: "observed" },
          { at: 60_000, value: 0, coverage: "observed" },
        ],
        0,
        60_000,
      ).average,
      0,
    );
  });
});
describe("club analytics range and permissions", () => {
  it("marks a dense coarse bucket incomplete instead of publishing a truncated summary", async () => {
    const { t, owner, integrationId } = await setup();
    await t.run(async (ctx) => {
      for (let index = 0; index < 5001; index++) {
        await ctx.db.insert("communityPopulationObservations", {
          integrationId,
          idempotencyKey: `dense-${index}`,
          totalPopulation: index,
          activeInstanceCount: 1,
          worldDistribution: [],
          observedAt: epoch + index,
          source: "first_party",
          collectorVersion: "test",
          coverageState: "observed",
          fencingToken: 1,
        });
      }
    });
    const result = await owner.query(api.clubAnalytics.getBucket, {
      communitySlug: "analytics",
      startAt: epoch,
      endAt: epoch + 86400_000,
    });
    assert.equal(result.complete, false);
    assert.equal(result.population, null);
  });

  it("labels member changes as net and independently strips member fields from event recaps", async () => {
    const { t, owner, staff, communityProfileId, integrationId } =
      await setup();
    await t.run(async (ctx) => {
      for (const [offset, memberCount] of [
        [0, 100],
        [120_000, 105],
      ]) {
        await ctx.db.insert("communityMemberCountObservations", {
          integrationId,
          communityProfileId,
          idempotencyKey: `members-${offset}`,
          vrchatGroupId: "grp_example",
          memberCount: memberCount!,
          observedAt: epoch + offset!,
          source: "first_party",
          collectorVersion: "test",
          coverageState: "observed",
          fencingToken: 1,
        });
      }
      const eventId = await ctx.db.insert("events", {
        slug: "test-recap",
        title: "Test recap",
        sortTitle: "test recap",
        startAt: epoch + 60_000,
        communityProfileId,
        sourceType: "manual",
        sourceLabel: "test",
        eventStatus: "scheduled",
        publicationState: "published",
        publishedAt: epoch,
        updatedAt: epoch,
      });
      await ctx.db.insert("communityTelemetryRollups", {
        communityProfileId,
        eventId,
        grain: "event",
        bucketStartAt: epoch + 60_000,
        bucketEndAt: epoch + 180_000,
        rollupVersion: "community-telemetry-v1",
        activeInstanceCount: 1,
        peakConcurrency: 20,
        playerMinutes: 20,
        coverageRatio: 1,
        groupMemberCount: 105,
        groupMemberGrowth: 5,
        worldDistribution: [],
        computedAt: epoch + 180_000,
      });
    });
    const bucket = await staff.query(api.clubAnalytics.getBucket, {
      communitySlug: "analytics",
      startAt: epoch + 60_000,
      endAt: epoch + 180_000,
    });
    assert.equal(bucket.membership?.netChange, 5);
    assert.equal("joins" in bucket.membership!, false);
    for (const category of ["group_size", "membership_movement"] as const) {
      await owner.mutation(api.clubStaff.setCategoryVisibility, {
        communitySlug: "analytics",
        category,
        audience: "owner",
        staffRoleIds: null,
        expected: { audience: "staff", staffRoleIds: null },
      });
    }
    const recaps = await staff.query(api.clubAnalytics.listEventRecaps, {
      communitySlug: "analytics",
      startAt: epoch,
      endAt: epoch + 86400_000,
      paginationOpts: { numItems: 10, cursor: null },
    });
    assert.equal(recaps.page.length, 1);
    assert.equal(recaps.page[0]!.peak, 20);
    assert.equal("groupMemberCount" in recaps.page[0]!, false);
    assert.equal("netChange" in recaps.page[0]!, false);
  });
  it("paginates every observation beyond the legacy 2500 cap and respects the connection epoch", async () => {
    const { t, owner, integrationId } = await setup();
    await t.run(async (ctx) => {
      for (let index = -1; index < 2601; index++)
        await ctx.db.insert("communityPopulationObservations", {
          integrationId,
          idempotencyKey: `sample-${index}`,
          totalPopulation: index < 0 ? 999 : 10,
          activeInstanceCount: 1,
          worldDistribution: [],
          observedAt: epoch + index * 1000,
          source: "first_party",
          collectorVersion: "test",
          coverageState: "observed",
          fencingToken: 1,
        });
    });
    let cursor: string | null = null;
    const points = [];
    let done = false;
    while (!done) {
      const result = await owner.query(api.clubAnalytics.getSeries, {
        communitySlug: "analytics",
        kind: "population",
        startAt: epoch - 60_000,
        endAt: epoch + 3600_000,
        paginationOpts: { numItems: 500, cursor },
      });
      points.push(...result.page);
      cursor = result.continueCursor;
      done = result.isDone;
      assert.equal(result.before, null);
    }
    assert.equal(points.length, 2601);
    assert.equal(
      points.some((p) => p.value === 999),
      false,
    );
    const bucket = await owner.query(api.clubAnalytics.getBucket, {
      communitySlug: "analytics",
      startAt: epoch - 60_000,
      endAt: epoch + 3600_000,
    });
    assert.equal(bucket.complete, true);
    assert.equal(bucket.population!.peak, 10);
    assert.equal(bucket.population!.coverageRatio, 2600_000 / 3660_000);
  });
  it("withholds denied metrics, preserves personal/default preferences and rejects default edits by staff", async () => {
    const { owner, staff } = await setup();
    await restrictToOwner(owner, "population_history");
    await restrictToOwner(owner, "group_size");
    await restrictToOwner(owner, "membership_movement");
    const result = await staff.query(api.clubAnalytics.getBucket, {
      communitySlug: "analytics",
      startAt: epoch,
      endAt: epoch + 86400_000,
    });
    assert.equal(result.population, null);
    assert.equal(result.membership, null);
    await assert.rejects(
      staff.query(api.clubAnalytics.getSeries, {
        communitySlug: "analytics",
        kind: "population",
        startAt: epoch,
        endAt: epoch + 3600_000,
        paginationOpts: { numItems: 10, cursor: null },
      }),
      /category/,
    );
    await owner.mutation(api.clubAnalytics.savePreferences, {
      communitySlug: "analytics",
      scope: "club",
      widgets: ["activity", "membership"],
      rangeDays: 7,
    });
    assert.equal(
      (
        await staff.query(api.clubAnalytics.getContext, {
          communitySlug: "analytics",
        })
      ).preferences.rangeDays,
      7,
    );
    await staff.mutation(api.clubAnalytics.savePreferences, {
      communitySlug: "analytics",
      scope: "personal",
      widgets: ["activity"],
      rangeDays: 90,
    });
    assert.equal(
      (
        await staff.query(api.clubAnalytics.getContext, {
          communitySlug: "analytics",
        })
      ).readableCategories.includes("population_history"),
      false,
    );
    await staff.mutation(api.clubAnalytics.resetPersonalPreferences, {
      communitySlug: "analytics",
    });
    assert.equal(
      (
        await staff.query(api.clubAnalytics.getContext, {
          communitySlug: "analytics",
        })
      ).preferences.rangeDays,
      7,
    );
    await assert.rejects(
      staff.mutation(api.clubAnalytics.savePreferences, {
        communitySlug: "analytics",
        scope: "club",
        widgets: [],
        rangeDays: 30,
      }),
      /owner/,
    );
  });
});

it("rollup readback excludes retained foreign and unresolved history from public, dashboard and paged recaps", async () => {
  const s = await setup();
  const retained = await s.t.run(async ctx => {
    const integration = await ctx.db.get(s.integrationId);
    assert.ok(integration);
    const { _id, _creationTime, ...fields } = integration;
    const foreignId = await ctx.db.insert("communityVrchatIntegrations", { ...fields, state: "disconnected", vrchatGroupId: "grp_foreign" });
    const categories = defaultClubVisibility();
    for (const category of ["population_history", "event_recaps"] as const) categories[category] = { audience: "public", staffRoleIds: null };
    await ctx.db.insert("communityDataVisibility", { communityProfileId: s.communityProfileId, categories, updatedAt: epoch });
    const eventId = await ctx.db.insert("events", { title: "Current event", sortTitle: "current event", slug: "current-event", startAt: epoch,
      communityProfileId: s.communityProfileId, sourceType: "manual", sourceLabel: "test", eventStatus: "scheduled", publicationState: "published", updatedAt: epoch });
    const ids = [];
    for (const grain of ["hour", "day", "event"] as const) {
      const values = { communityProfileId: s.communityProfileId, ...(grain === "event" ? { eventId } : {}), grain, bucketStartAt: epoch, bucketEndAt: epoch + 60000,
        rollupVersion: "community-telemetry-v1", activeInstanceCount: 1, peakConcurrency: 7, playerMinutes: 7, coverageRatio: 1, worldDistribution: [], computedAt: epoch };
      await ctx.db.insert("communityTelemetryRollups", { ...values, integrationId: s.integrationId });
      // Newer foreign rows must not consume the current integration's result/page limit.
      for (let index = 0; index < 170; index++) {
        ids.push(await ctx.db.insert("communityTelemetryRollups", { ...values, integrationId: foreignId, peakConcurrency: 999, bucketStartAt: epoch + index + 1 }));
        ids.push(await ctx.db.insert("communityTelemetryRollups", { ...values, peakConcurrency: 888, bucketStartAt: epoch + index + 1 }));
      }
    }
    return Promise.all(ids.map(id => ctx.db.get(id)));
  });
  const publicTelemetry = await s.t.query(api.communityTelemetry.getPublicForCommunity, { communitySlug: "analytics", now: epoch + 1000 });
  assert.deepEqual(publicTelemetry?.populationHistory?.map(row => row.peakConcurrency), [7]);
  assert.deepEqual(publicTelemetry?.eventRecaps?.map(row => row.peakConcurrency), [7]);
  const dashboard = await s.owner.query(api.communityTelemetry.getPrivateDashboard, { communitySlug: "analytics", now: epoch + 1000 });
  assert.deepEqual(dashboard?.rollups.map(row => row.peakConcurrency), [7, 7, 7]);
  const recaps = await s.owner.query(api.clubAnalytics.listEventRecaps, { communitySlug: "analytics", startAt: epoch, endAt: epoch + 60000,
    paginationOpts: { numItems: 1, cursor: null } });
  assert.deepEqual(recaps.page.map(row => row.peak), [7]);
  const next = await s.owner.query(api.clubAnalytics.listEventRecaps, { communitySlug: "analytics", startAt: epoch, endAt: epoch + 60000,
    paginationOpts: { numItems: 1, cursor: recaps.continueCursor } });
  assert.deepEqual(next.page, []);
  assert.equal(next.isDone, true);
  assert.deepEqual(await s.t.run(ctx => Promise.all(retained.map(row => ctx.db.get(row!._id)))), retained);
});
