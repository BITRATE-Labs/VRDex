import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { api } from "../../convex/_generated/api";
import { epoch, restrictToOwner, setup } from "./_clubAnalyticsFixture";

it("instance list clock requires category access and returns only fresh server time even without rows or integration", async test => {
  let now = epoch;
  test.mock.method(Date, "now", () => now);
  const s = await setup();
  const args = { communitySlug: "analytics", freshnessNonce: "first-owner" };
  assert.equal(await s.owner.query(api.clubAnalytics.getInstanceListClock, args), now);
  await restrictToOwner(s.owner, "instance_history");
  await assert.rejects(s.staff.query(api.clubAnalytics.getInstanceListClock, args));
  await s.owner.mutation(api.clubStaff.setCategoryVisibility, { communitySlug: "analytics", category: "instance_history", audience: "staff", staffRoleIds: null, expected: { audience: "owner", staffRoleIds: null } });
  assert.equal(await s.staff.query(api.clubAnalytics.getInstanceListClock, args), now);
  await s.t.run(ctx => ctx.db.delete(s.integrationId));
  now += 600_000;
  assert.equal(await s.owner.query(api.clubAnalytics.getInstanceListClock, { ...args, freshnessNonce: "remount" }), now);
  await restrictToOwner(s.owner, "instance_history");
  await assert.rejects(s.staff.query(api.clubAnalytics.getInstanceListClock, args));
  await assert.rejects(s.t.query(api.clubAnalytics.getInstanceListClock, args));
});
async function freshSessionSetup() {
  const s = await setup();
  const sessionId = await s.t.run(ctx => ctx.db.insert("instanceSessions", {
    integrationId: s.integrationId, communityProfileId: s.communityProfileId,
    providerInstanceId: "current", providerLocation: "wrld_example:current", vrchatWorldId: "wrld_example",
    source: "first_party", state: "open", openedAt: epoch, lastObservedAt: epoch + 60_000,
    consecutiveMisses: 0, updatedAt: epoch + 60_000,
  }));
  await s.owner.mutation(api.clubStaff.setCategoryVisibility, {
    communitySlug: "analytics", category: "instance_history", audience: "staff", staffRoleIds: null,
    expected: { audience: "staff", staffRoleIds: null },
  });
  return { ...s, sessionId };
}
it("session liveness is observed, current, inclusive at six minutes and separately retained", async test => {
  let now = epoch + 60_000;
  test.mock.method(Date, "now", () => now);
  const s = await freshSessionSetup();
  const raw = await s.t.run(ctx => ctx.db.get(s.sessionId));
  for (const actor of [s.owner, s.staff]) {
    for (const state of ["active", "degraded"] as const) {
      await s.t.run(ctx => ctx.db.patch(s.integrationId, { state }));
      for (const age of [0, 360_000, 360_001, -1]) {
        now = epoch + 60_000 + age;
        const live = age >= 0 && age <= 360_000;
        const detail = await actor.query(api.clubAnalytics.getInstance, { communitySlug: "analytics", sessionId: s.sessionId, freshnessNonce: `attempt-${age}` });
        assert.equal(detail!.liveObservedAt, live ? raw!.lastObservedAt : null);
        assert.equal(detail!.now, now);
        assert.equal(detail!.state, "open");
        assert.equal(detail!.closedAt, null);
        const list = await actor.query(api.clubAnalytics.listInstances, { communitySlug: "analytics", kind: "live", paginationOpts: { numItems: 10, cursor: null } });
        assert.equal(list.page.length, live ? 1 : 0);
        const history = await actor.query(api.clubAnalytics.listInstances, { communitySlug: "analytics", kind: "history", paginationOpts: { numItems: 10, cursor: null } });
        assert.equal(history.page.length, 1);
      }
    }
  }
  assert.deepEqual(await s.t.run(ctx => ctx.db.get(s.sessionId)), raw);
});
it("session liveness retains coalesced stop evidence through late observations and group-only recovery", async test => {
  const { transitionCoverage } = await import("../../convex/_collectionCoverage");
  const t1 = epoch + 60_000, t2 = epoch + 120_000, t3 = epoch + 180_000,
    t4 = epoch + 240_000, t5 = epoch + 300_000;
  let now = t3;
  test.mock.method(Date, "now", () => now);
  const s = await freshSessionSetup();
  const poll = (at: number, state: "unknown" | "observed") => s.t.run(ctx =>
    transitionCoverage(ctx, s.integrationId, state, at, "first_party", "test",
      state === "unknown" ? "timeout" : undefined));
  const assertLive = async (expected: number | null) => {
    const raw = await s.t.run(ctx => ctx.db.get(s.sessionId));
    for (const actor of [s.owner, s.staff]) {
      const detail = await actor.query(api.clubAnalytics.getInstance, { communitySlug: "analytics", sessionId: s.sessionId });
      assert.equal(detail!.liveObservedAt, expected);
      const live = await actor.query(api.clubAnalytics.listInstances, { communitySlug: "analytics", kind: "live", paginationOpts: { numItems: 10, cursor: null } });
      assert.equal(live.page.length, expected === null ? 0 : 1);
      const history = await actor.query(api.clubAnalytics.listInstances, { communitySlug: "analytics", kind: "history", paginationOpts: { numItems: 10, cursor: null } });
      assert.equal(history.page.length, 1);
      assert.equal(history.page[0]!.lastObservedAt, raw!.lastObservedAt);
      assert.equal(history.page[0]!.state, "open");
      assert.equal(history.page[0]!.closedAt, null);
    }
    assert.deepEqual(await s.t.run(ctx => ctx.db.get(s.sessionId)), raw);
  };
  await poll(t1, "unknown");
  await poll(t3, "unknown");
  await poll(t2, "observed");
  await s.t.run(ctx => ctx.db.patch(s.sessionId, { lastObservedAt: t2 }));
  const windows = await s.t.run(ctx => ctx.db.query("collectionCoverageWindows").collect());
  assert.equal(windows.length, 1);
  assert.equal(windows[0]!.startedAt, t1);
  assert.equal(windows[0]!.updatedAt, t3);
  await assertLive(null);

  now = t4;
  await poll(t4, "observed"); // The group recovers without seeing this session.
  const closedStop = await s.t.run(ctx => ctx.db.get(windows[0]!._id));
  assert.equal(closedStop!.endedAt, t4);
  assert.equal(closedStop!.updatedAt, t4);
  await assertLive(null);
  // Closure overwrites the last-failure time. Use its recovery boundary as a
  // conservative bound instead of reviving late evidence from inside the gap.
  await poll(t4 - 1, "observed");
  await s.t.run(ctx => ctx.db.patch(s.sessionId, { lastObservedAt: t4 - 1 }));
  await assertLive(null);
  await s.t.run(ctx => ctx.db.patch(s.sessionId, { lastObservedAt: t4 }));
  await assertLive(t4);

  now = t5;
  await poll(t5, "observed");
  await s.t.run(ctx => ctx.db.patch(s.sessionId, { lastObservedAt: t5 }));
  await assertLive(t5);
});
it("session freshness ignores group-only success and revokes on collection stop, feature and connection changes", async test => {
  let now = epoch + 61_000;
  test.mock.method(Date, "now", () => now);
  const s = await freshSessionSetup();
  const detail = () => s.owner.query(api.clubAnalytics.getInstance, { communitySlug: "analytics", sessionId: s.sessionId });
  const original = await s.t.run(ctx => ctx.db.get(s.sessionId));
  await s.t.run(ctx => ctx.db.insert("collectionCoverageWindows", {
    integrationId: s.integrationId, state: "unknown", startedAt: now, updatedAt: now,
    source: "first_party", collectorVersion: "disconnect", reason: "disconnected",
  }));
  assert.equal((await detail())!.liveObservedAt, null);
  now += 1000;
  await s.t.run(async ctx => {
    await ctx.db.insert("collectionCoverageWindows", { integrationId: s.integrationId, state: "observed", startedAt: now, updatedAt: now, observedThroughAt: now, source: "first_party", collectorVersion: "test" });
    await ctx.db.insert("communityPopulationObservations", { integrationId: s.integrationId, idempotencyKey: "fresh-group", totalPopulation: 100, activeInstanceCount: 1, worldDistribution: [], observedAt: now, source: "first_party", collectorVersion: "test", coverageState: "observed", fencingToken: 1 });
  });
  assert.equal((await detail())!.liveObservedAt, null, "a new group poll cannot revive an unseen session");
  assert.deepEqual(await s.t.run(ctx => ctx.db.get(s.sessionId)), original);
  await s.t.run(ctx => ctx.db.patch(s.sessionId, { lastObservedAt: now }));
  assert.equal((await detail())!.liveObservedAt, now);
  for (const patch of [{ enabledFeatures: [] }, { state: "disconnecting" }, { state: "auth_required" }, { killSwitchEnabled: true }] as const) {
    await s.t.run(ctx => ctx.db.patch(s.integrationId, patch));
    assert.equal((await detail())!.liveObservedAt, null);
    const live = await s.owner.query(api.clubAnalytics.listInstances, {
      communitySlug: "analytics", kind: "live",
      paginationOpts: { numItems: 1, cursor: null },
    });
    assert.deepEqual(live.page, []);
    assert.equal(live.isDone, true);
    await s.t.run(ctx => ctx.db.patch(s.integrationId, { state: "active", killSwitchEnabled: false, enabledFeatures: ["analytics"] }));
  }
  await s.owner.mutation(api.communityTelemetry.disconnectGroup, { communitySlug: "analytics" });
  assert.equal((await detail())!.liveObservedAt, null);
  assert.equal((await detail())!.state, "open");
  assert.equal((await detail())!.closedAt, null);
  await restrictToOwner(s.owner, "instance_history");
  assert.equal(await s.staff.query(api.clubAnalytics.getInstance, { communitySlug: "analytics", sessionId: s.sessionId }), null);
  await assert.rejects(s.staff.query(api.clubAnalytics.listInstances, { communitySlug: "analytics", kind: "history", paginationOpts: { numItems: 1, cursor: null } }));
  await assert.rejects(s.staff.query(api.clubAnalytics.getInstanceSeries, { communitySlug: "analytics", sessionId: s.sessionId, startAt: epoch, endAt: now, paginationOpts: { numItems: 1, cursor: null } }));
});
it("complete chronological history retains mixed lifecycle rows and fills live pages", async test => {
  const now = epoch + 600_000;
  test.mock.method(Date, "now", () => now);
  const s = await freshSessionSetup();
  const rows = await s.t.run(async ctx => {
    const template = (await ctx.db.get(s.sessionId))!;
    const { _id, _creationTime, ...fields } = template;
    const ids = [s.sessionId];
    // Creation order deliberately differs from openedAt order.
    for (const row of [
      { state: "closed" as const, openedAt: epoch + 2000, lastObservedAt: now, closedAt: now },
      { state: "open" as const, openedAt: epoch + 1000, lastObservedAt: now },
      { state: "open" as const, openedAt: epoch + 3000, lastObservedAt: epoch + 60_000 },
      { state: "open" as const, openedAt: epoch - 1, lastObservedAt: now },
    ]) ids.push(await ctx.db.insert("instanceSessions", { ...fields, ...row }));
    return ids;
  });
  const collect = async (kind: "history" | "live") => {
    let cursor: string | null = null;
    const ids = []; let emptyContinuation = false;
    for (let pageIndex = 0; pageIndex < 10; pageIndex++) {
      const result = await s.owner.query(api.clubAnalytics.listInstances, { communitySlug: "analytics", kind, paginationOpts: { numItems: 1, cursor } });
      ids.push(...result.page.map(row => row.id));
      if (result.isDone) return { ids, emptyContinuation };
      if (!result.page.length) emptyContinuation = true;
      assert.notEqual(result.continueCursor, cursor);
      cursor = result.continueCursor;
    }
    assert.fail("pagination did not finish");
  };
  assert.deepEqual((await collect("history")).ids, [rows[3], rows[1], rows[2], rows[0]]);
  const live = await collect("live");
  assert.deepEqual(live.ids, [rows[2]]);
  assert.equal(live.emptyContinuation, false);
  assert.equal(await s.owner.query(api.clubAnalytics.getInstance, { communitySlug: "analytics", sessionId: rows[4] }), null);
  assert.equal((await s.owner.query(api.clubAnalytics.getInstance, { communitySlug: "analytics", sessionId: rows[1] }))!.closedAt, now);
});
it("first live page finds a long-running instance behind newer closed and stale rows", async test => {
  const now = epoch + 600_000;
  test.mock.method(Date, "now", () => now);
  const s = await freshSessionSetup();
  await s.t.run(async ctx => {
    await ctx.db.patch(s.sessionId, { lastObservedAt: now });
    const { _id, _creationTime, ...fields } = (await ctx.db.get(s.sessionId))!;
    for (let index = 1; index <= 12; index++)
      await ctx.db.insert("instanceSessions", {
        ...fields, providerInstanceId: `closed-${index}`,
        openedAt: epoch + index * 1000, state: "closed", closedAt: now,
      });
    await ctx.db.insert("instanceSessions", {
      ...fields, providerInstanceId: "stale-open",
      openedAt: epoch + 13_000, lastObservedAt: epoch + 60_000,
    });
  });
  const live = await s.owner.query(api.clubAnalytics.listInstances, {
    communitySlug: "analytics", kind: "live",
    paginationOpts: { numItems: 1, cursor: null },
  });
  assert.deepEqual(live.page.map(row => row.id), [s.sessionId]);
  assert.equal(live.isDone, true);
});
describe("club analytics range and permissions", () => {
  it("pages instance history, preserves unknown closed times and rejects foreign sessions", async () => {
    const { t, owner, communityProfileId, integrationId } = await setup();
    const sessions = await t.run(async (ctx) => {
      const ids = [];
      for (let index = 0; index < 12; index++)
        ids.push(
          await ctx.db.insert("instanceSessions", {
            integrationId,
            communityProfileId,
            providerInstanceId: `session-${index}`,
            providerLocation: `wrld_example:session-${index}`,
            vrchatWorldId: "wrld_example",
            source: "first_party",
            state: "closed",
            openedAt: epoch + index,
            lastObservedAt: epoch + 60_000,
            consecutiveMisses: 3,
            updatedAt: epoch + 60_000,
          }),
        );
      return ids;
    });
    const first = await owner.query(api.clubAnalytics.listInstances, {
      communitySlug: "analytics",
      kind: "past",
      paginationOpts: { numItems: 10, cursor: null },
    });
    assert.equal(first.page.length, 10);
    assert.equal(first.isDone, false);
    assert.equal(first.page[0]!.closedAt, null);
    const second = await owner.query(api.clubAnalytics.listInstances, {
      communitySlug: "analytics",
      kind: "past",
      paginationOpts: { numItems: 10, cursor: first.continueCursor },
    });
    assert.equal(second.page.length, 2);
    assert.equal(second.isDone, true);
    await t.run((ctx) => ctx.db.patch(sessions[0]!, { openedAt: epoch - 1 }));
    assert.equal(
      await owner.query(api.clubAnalytics.getInstance, {
        communitySlug: "analytics",
        sessionId: sessions[0]!,
      }),
      null,
    );
    for (const sessionId of ["foo", "", communityProfileId]) {
      assert.equal(
        await owner.query(api.clubAnalytics.getInstance, {
          communitySlug: "analytics",
          sessionId,
        }),
        null,
      );
    }
    await t.run((ctx) => ctx.db.delete(sessions[1]!));
    assert.equal(
      await owner.query(api.clubAnalytics.getInstance, {
        communitySlug: "analytics",
        sessionId: sessions[1]!,
      }),
      null,
    );
    await restrictToOwner(owner, "instance_history");
    const staff = t.withIdentity({
      subject: "user_staff",
      issuer: "https://test.clerk.accounts.dev",
      tokenIdentifier: "https://test.clerk.accounts.dev|user_staff",
    });
    assert.equal(
      await staff.query(api.clubAnalytics.getInstance, {
        communitySlug: "analytics",
        sessionId: sessions[2]!,
      }),
      null,
    );
  });
  it("fills past pages from closed sessions behind newer open sessions", async () => {
    const { t, owner, communityProfileId, integrationId } = await setup();
    const closed = await t.run(async ctx => {
      const ids = [];
      for (let index = 0; index < 3; index++)
        ids.push(await ctx.db.insert("instanceSessions", {
          integrationId, communityProfileId,
          providerInstanceId: `closed-${index}`,
          providerLocation: `wrld_example:closed-${index}`,
          vrchatWorldId: "wrld_example", source: "first_party", state: "closed",
          openedAt: epoch + index * 1000, lastObservedAt: epoch + 20_000,
          closedAt: epoch + 21_000, consecutiveMisses: 3, updatedAt: epoch + 21_000,
        }));
      for (let index = 0; index < 12; index++)
        await ctx.db.insert("instanceSessions", {
          integrationId, communityProfileId,
          providerInstanceId: `open-${index}`,
          providerLocation: `wrld_example:open-${index}`,
          vrchatWorldId: "wrld_example", source: "first_party", state: "open",
          openedAt: epoch + 30_000 + index * 1000,
          lastObservedAt: epoch + 60_000, consecutiveMisses: 0, updatedAt: epoch + 60_000,
        });
      return ids;
    });
    const first = await owner.query(api.clubAnalytics.listInstances, {
      communitySlug: "analytics", kind: "past",
      paginationOpts: { numItems: 2, cursor: null },
    });
    assert.deepEqual(first.page.map(row => row.id), [closed[2], closed[1]]);
    assert.equal(first.isDone, false);
    const second = await owner.query(api.clubAnalytics.listInstances, {
      communitySlug: "analytics", kind: "past",
      paginationOpts: { numItems: 2, cursor: first.continueCursor },
    });
    assert.deepEqual(second.page.map(row => row.id), [closed[0]]);
    assert.equal(second.isDone, true);
  });
});
