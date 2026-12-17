import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { convexTest } from "convex-test";

import { api, internal } from "../../convex/_generated/api";
import { NOW, connectPrivateGroup, connectPublicGroup, identity, modules, registerAccount, schema, seedCommunity } from "./_communityTelemetryFixture";

describe("community telemetry control plane", () => {
  it("defers unresolved membership states before releasing their leases", async () => {
    for (const state of ["connecting", "awaiting_approval", "awaiting_invite"] as const) {
      const t = convexTest({ schema, modules });
      await seedCommunity(t);
      const accountId = await registerAccount(t);
      const joinPolicy = state === "awaiting_approval" ? "request" : state === "awaiting_invite" ? "invite" : "free";
      const integrationId = await connectPrivateGroup(t, joinPolicy);
      const claimAt = Date.now() + 1_000;
      const [claim] = await t.mutation(internal.communityTelemetry.claimDueAssignments, {
        collectorAccountId: accountId,
        workerId: "membership-worker",
        now: claimAt,
      }).then(result => result.assignments);
      assert.ok(claim);
      const claimedIntegration = await t.run(ctx => ctx.db.get(integrationId));
      assert.equal(claim.epochStartedAt, claimedIntegration?.telemetryEpochStartedAt ?? claimedIntegration?.createdAt);
      await t.mutation(internal.communityTelemetry.recordMembershipResult, {
        integrationId,
        collectorAccountId: accountId,
        workerId: "membership-worker",
        fencingToken: claim.fencingToken,
        state,
        groupVisibility: "private",
        joinPolicy: state === "awaiting_approval" ? "request" : state === "awaiting_invite" ? "invite" : "free",
        now: claimAt + 1,
      });
      await t.mutation(internal.communityTelemetry.releaseLease, {
        integrationId,
        collectorAccountId: accountId,
        workerId: "membership-worker",
        fencingToken: claim.fencingToken,
        now: claimAt + 2,
      });
      const deferredUntil = (await t.run((ctx) => ctx.db.get(integrationId)))?.nextPollAt;
      assert.equal(deferredUntil, claimAt + 1 + 3 * 60_000);
      assert.deepEqual(await t.mutation(internal.communityTelemetry.claimDueAssignments, {
        collectorAccountId: accountId,
        workerId: "early-worker",
        now: deferredUntil! - 1,
      }).then(result => result.assignments), []);
      assert.equal((await t.mutation(internal.communityTelemetry.claimDueAssignments, {
        collectorAccountId: accountId,
        workerId: "due-worker",
        now: deferredUntil,
      }).then(result => result.assignments)).length, 1);
    }
  });

  it("binds lease operations to the authenticated collector account and trusted server time", async () => {
    const t = convexTest({ schema, modules });
    await seedCommunity(t);
    const firstAccountId = await registerAccount(t, 3, 1);
    const secondAccountId = await registerAccount(t, 3, 2);
    const integrationId = await connectPublicGroup(t);
    const claimAt = Date.now() + 1_000;
    const [claim] = await t.mutation(internal.communityTelemetry.claimDueAssignments, {
      collectorAccountId: firstAccountId,
      workerId: "isolated-worker",
      leaseMs: 30_000,
      now: claimAt,
    }).then(result => result.assignments);
    assert.ok(claim);

    const poll = {
      integrationId,
      workerId: "isolated-worker",
      fencingToken: claim.fencingToken,
      pollId: "account-isolation",
      observedAt: claimAt + 1_000,
      collectorVersion: "test-v1",
      source: "first_party" as const,
      groupMemberCount: 10,
      instances: [],
      nextPollAt: claimAt + 60_000,
    };
    await assert.rejects(t.mutation(internal.communityTelemetry.ingestAggregatePoll, {
      ...poll,
      collectorAccountId: secondAccountId,
      now: claimAt + 2_000,
    }), /lease is stale/);
    await assert.rejects(t.mutation(internal.communityTelemetry.ingestAggregatePoll, {
      ...poll,
      collectorAccountId: firstAccountId,
      now: claimAt + 31_000,
    }), /lease is stale/);
  });

  it("reserves account headroom and turns fleet or account failures into honest gaps", async () => {
    const t = convexTest({ schema, modules });
    await seedCommunity(t);
    await seedCommunity(t, "second-community");
    const accountId = await registerAccount(t, 2);
    const integrationId = await connectPublicGroup(t);
    const claimAt = Date.now() + 1_000;
    const queuedId = await t.withIdentity(identity).mutation(api.communityTelemetry.connectGroup, {
      communitySlug: "second-community", vrchatGroupId: "grp_00000000-0000-4000-8000-000000000002",
      groupVisibility: "public", joinPolicy: "free",
    });
    assert.equal((await t.run(ctx => ctx.db.get(queuedId)))?.assignedCollectorAccountId, undefined);
    assert.equal((await t.run(ctx => ctx.db.get(accountId)))?.assignedGroupCount, 1);
    await t.mutation(internal.communityTelemetry.setIntegrationKillSwitch, {
      integrationId, enabled: true, reason: "test", now: claimAt,
    });
    assert.deepEqual(await t.mutation(internal.communityTelemetry.claimDueAssignments, {
      collectorAccountId: accountId, workerId: "worker", now: claimAt,
    }).then(result => result.assignments), []);
    await t.mutation(internal.communityTelemetry.setIntegrationKillSwitch, {
      integrationId, enabled: false, now: claimAt + 1,
    });
    await t.mutation(internal.communityTelemetry.setCollectorAccountState, {
      collectorAccountId: accountId, state: "ready", killSwitchEnabled: true, now: claimAt + 2,
    });
    assert.deepEqual(await t.mutation(internal.communityTelemetry.claimDueAssignments, {
      collectorAccountId: accountId, workerId: "worker", now: claimAt + 2,
    }).then(result => result.assignments), []);
    await t.mutation(internal.communityTelemetry.setCollectorAccountState, {
      collectorAccountId: accountId, state: "ready", killSwitchEnabled: false, now: claimAt + 3,
    });
    await t.mutation(internal.communityTelemetry.configureFleet, {
      killSwitchEnabled: true, globalRequestsPerMinute: 20, now: claimAt + 4,
    });
    assert.deepEqual(await t.mutation(internal.communityTelemetry.claimDueAssignments, {
      collectorAccountId: accountId, workerId: "worker", now: claimAt + 4,
    }).then(result => result.assignments), []);
    await t.mutation(internal.communityTelemetry.configureFleet, {
      killSwitchEnabled: false, globalRequestsPerMinute: 20, now: claimAt + 5,
    });
    const claims = await t.mutation(internal.communityTelemetry.claimDueAssignments, {
      collectorAccountId: accountId, workerId: "worker", now: claimAt + 5,
    }).then(result => result.assignments);
    assert.equal(claims.length, 1);
    assert.equal(claims[0]?.requestsPerMinute, 4);
    const budgetAt = claimAt + 6;
    await t.mutation(internal.communityTelemetry.configureFleet, {
      killSwitchEnabled: false, globalRequestsPerMinute: 3, now: budgetAt,
    });
    const firstReservation = await t.mutation(internal.communityTelemetry.reserveRequestBudget, {
      integrationId,
      collectorAccountId: accountId,
      workerId: "worker",
      fencingToken: claims[0]!.fencingToken,
      requestCount: 2,
      now: budgetAt,
    });
    assert.equal(firstReservation.granted, true);
    const exhaustedReservation = await t.mutation(internal.communityTelemetry.reserveRequestBudget, {
      integrationId,
      collectorAccountId: accountId,
      workerId: "worker",
      fencingToken: claims[0]!.fencingToken,
      requestCount: 2,
      now: budgetAt + 1,
    });
    assert.equal(exhaustedReservation.granted, false);
    assert.equal(exhaustedReservation.reason, "budget_exhausted");
    const counters = await t.run((ctx) => ctx.db.query("collectorRequestBudgetCounters").collect());
    assert.equal(counters.length, 3);
    assert.ok(counters.every((counter) => counter.requestCount === 2));
    await t.mutation(internal.communityTelemetry.deferAssignment, {
      integrationId,
      collectorAccountId: accountId,
      workerId: "worker",
      fencingToken: claims[0]!.fencingToken,
      nextPollAt: budgetAt + 10 * 60_000,
      now: budgetAt + 2,
    });
    assert.equal(
      (await t.run((ctx) => ctx.db.get(integrationId)))?.nextPollAt,
      budgetAt + 2 + 5 * 60_000,
    );
    const malformedPolls = [
      {
        pollId: "malformed",
        providerInstanceId: "123",
        providerLocation: "wrld_example:123",
        vrchatWorldId: "wrld_example",
        population: -1,
      },
      {
        pollId: "control-character-world",
        providerInstanceId: "123",
        providerLocation: "wrld_example\nforged:123",
        vrchatWorldId: "wrld_example\nforged",
        population: 1,
      },
      {
        pollId: "legacy-person-bearing-location",
        providerInstanceId: "123~hidden(legacy-user-id)",
        providerLocation: "wrld_example:123~hidden(legacy-user-id)",
        vrchatWorldId: "wrld_example",
        population: 1,
      },
      {
        pollId: "person-bearing-location",
        providerInstanceId: "123~hidden(usr_example)",
        providerLocation: "wrld_example:123~hidden(usr_example)",
        vrchatWorldId: "wrld_example",
        population: 1,
      },
      {
        pollId: "wrong-group-location",
        providerInstanceId: "123~group(grp_other)",
        providerLocation: "wrld_example:123~group(grp_other)",
        vrchatWorldId: "wrld_example",
        population: 1,
      },
    ];
    for (const { pollId, ...instance } of malformedPolls) {
      await assert.rejects(t.mutation(internal.communityTelemetry.ingestAggregatePoll, {
        integrationId,
        collectorAccountId: accountId,
        workerId: "worker",
        fencingToken: claims[0]!.fencingToken,
        pollId,
        observedAt: claimAt + 6,
        collectorVersion: "test-v1",
        source: "first_party",
        groupMemberCount: 10,
        instances: [instance],
        nextPollAt: claimAt + 60_000,
      }), /malformed/, pollId);
    }
    await t.mutation(internal.communityTelemetry.recordPollFailure, {
      integrationId,
      collectorAccountId: accountId,
      workerId: "worker",
      fencingToken: claims[0]!.fencingToken,
      statusClass: "401",
      coverageState: "degraded",
      nextPollAt: claimAt + 120_000,
      backoffUntil: claimAt + 120_000,
      collectorVersion: "test-v1",
      detail: "authorization=Bearer must-not-leak",
      now: claimAt + 7,
    });
    const state = await t.run(async (ctx) => ({
      account: await ctx.db.get(accountId),
      integration: await ctx.db.get(integrationId),
      coverage: await ctx.db.query("collectionCoverageWindows").withIndex("by_integrationId_startedAt", (query) => query.eq("integrationId", integrationId)).collect(),
      leases: await ctx.db.query("collectorAccountLeases").withIndex("by_integrationId_state", (query) => query.eq("integrationId", integrationId).eq("state", "released")).collect(),
    }));
    assert.equal(state.account?.state, "auth_required");
    assert.equal(state.integration?.state, "auth_required");
    assert.equal(state.coverage.at(-1)?.state, "degraded");
    assert.equal(state.leases.length, 1);
    assert.deepEqual(await t.mutation(internal.communityTelemetry.claimDueAssignments, {
      collectorAccountId: accountId, workerId: "other-worker", now: claimAt + 8,
    }).then(result => result.assignments), []);
    const rotatedAccountId = await t.mutation(internal.communityTelemetry.registerCollectorAccount, {
      vrchatUserId: "usr_00000000-0000-4000-8000-000000000001",
      accountAlias: "proof-1",
      secretRef: "arn:aws:secretsmanager:us-east-1:000000000000:secret:telemetry-rotated",
      workerKeyHash: "b".repeat(64),
      capacity: 2,
      reservedHeadroom: 1,
      requestsPerMinute: 30,
      now: claimAt + 9,
    });
    assert.equal(rotatedAccountId, accountId);
    const recovered = await t.run(async (ctx) => ({
      account: await ctx.db.get(accountId),
      integration: await ctx.db.get(integrationId),
    }));
    assert.equal(recovered.account?.credentialGeneration, 2);
    assert.equal(recovered.account?.state, "ready");
    assert.equal(recovered.integration?.state, "connecting");
    const recoveredClaims = await t.mutation(internal.communityTelemetry.claimDueAssignments, {
      collectorAccountId: accountId, workerId: "rotated-worker", now: claimAt + 10,
    }).then(result => result.assignments);
    assert.equal(recoveredClaims[0]?.fencingToken, 2);
  });

  it("serializes capacity allocation and safely reassigns work from a quarantined account", async () => {
    const t = convexTest({ schema, modules });
    await seedCommunity(t);
    await seedCommunity(t, "second-community");
    const firstAccountId = await registerAccount(t, 2);
    const connections = await Promise.allSettled([
      connectPrivateGroup(t),
      t.withIdentity(identity).mutation(api.communityTelemetry.connectGroup, {
        communitySlug: "second-community",
        vrchatGroupId: "grp_00000000-0000-4000-8000-000000000002",
        groupVisibility: "private",
        joinPolicy: "request",
      }),
    ]);
    assert.equal(connections.filter((result) => result.status === "fulfilled").length, 2);
    const allocated = await t.run(ctx => ctx.db.query("communityVrchatIntegrations").filter(q => q.neq(q.field("assignedCollectorAccountId"), undefined)).collect());
    assert.equal(allocated.length, 1);
    const integrationId = allocated[0]!._id;
    const claimAt = Date.now() + 1_000;
    const firstClaim = await t.mutation(internal.communityTelemetry.claimDueAssignments, {
      collectorAccountId: firstAccountId,
      workerId: "first-worker",
      now: claimAt,
    }).then(result => result.assignments);
    assert.equal(firstClaim[0]?.fencingToken, 1);

    await t.mutation(internal.communityTelemetry.setCollectorAccountState, {
      collectorAccountId: firstAccountId,
      state: "quarantined",
      result: "operator_quarantine",
      now: claimAt + 1_000,
    });
    assert.deepEqual(await t.mutation(internal.communityTelemetry.claimDueAssignments, {
      collectorAccountId: firstAccountId,
      workerId: "first-worker",
      now: claimAt + 2_000,
    }).then(result => result.assignments), []);
    const secondAccountId = await registerAccount(t, 3, 2);
    assert.equal(await t.mutation(internal.communityTelemetry.reassignIntegration, {
      integrationId,
      targetCollectorAccountId: secondAccountId,
      reason: "source_account_quarantined",
      now: claimAt + 3_000,
    }), secondAccountId);
    const reassigned = await t.run(async (ctx) => ({
      integration: await ctx.db.get(integrationId),
      firstAccount: await ctx.db.get(firstAccountId),
      secondAccount: await ctx.db.get(secondAccountId),
      coverage: await ctx.db.query("collectionCoverageWindows")
        .withIndex("by_integrationId_startedAt", (query) => query.eq("integrationId", integrationId))
        .order("desc")
        .first(),
    }));
    assert.equal(reassigned.integration?.assignedCollectorAccountId, secondAccountId);
    assert.equal(reassigned.integration?.state, "connecting");
    assert.equal(reassigned.firstAccount?.assignedGroupCount, 0);
    assert.equal(reassigned.secondAccount?.assignedGroupCount, 1);
    assert.equal(reassigned.coverage?.state, "unknown");
    assert.equal(reassigned.coverage?.reason, "collector_account_reassigned");
    const secondClaim = await t.mutation(internal.communityTelemetry.claimDueAssignments, {
      collectorAccountId: secondAccountId,
      workerId: "second-worker",
      now: claimAt + 4_000,
    }).then(result => result.assignments);
    assert.equal(secondClaim[0]?.fencingToken, 2);
    await assert.rejects(t.mutation(internal.communityTelemetry.ingestAggregatePoll, {
      integrationId,
      collectorAccountId: firstAccountId,
      workerId: "first-worker",
      fencingToken: 1,
      pollId: "stale-after-reassignment",
      observedAt: claimAt + 5_000,
      collectorVersion: "test-v1",
      source: "first_party",
      groupMemberCount: 10,
      instances: [],
      nextPollAt: claimAt + 60_000,
    }), /lease is stale/);

    await t.mutation(internal.communityTelemetry.registerCollectorAccount, {
      vrchatUserId: "usr_00000000-0000-4000-8000-000000000001",
      accountAlias: "proof-1",
      secretRef: "arn:aws:secretsmanager:us-east-1:000000000000:secret:telemetry-recovered",
      workerKeyHash: "c".repeat(64),
      capacity: 2,
      reservedHeadroom: 1,
      requestsPerMinute: 30,
      now: claimAt + 6_000,
    });
    assert.equal((await t.run((ctx) => ctx.db.get(firstAccountId)))?.state, "quarantined");
  });

  it("treats malformed collector account IDs as unauthorized", async () => {
    const t = convexTest({ schema, modules });
    assert.equal(await t.query(internal.communityTelemetry.collectorWorkerAuthorization, {
      collectorAccountId: "not-a-convex-id",
    }), null);
  });
});

describe("collector account re-registration", () => {
  it("keeps configured limits when a credential rotation omits them", async () => {
    // Recovery re-registers with only the credential fields (see the login
    // host runbook); that must not silently reset an account's limits.
    const t = convexTest({ schema, modules });
    const accountId = await t.mutation(internal.communityTelemetry.registerCollectorAccount, {
      vrchatUserId: "usr_00000000-0000-4000-8000-000000000001",
      accountAlias: "proof-1",
      secretRef: "arn:aws:secretsmanager:us-east-1:000000000000:secret:telemetry-1",
      workerKeyHash: "a".repeat(64),
      capacity: 40,
      reservedHeadroom: 5,
      requestsPerMinute: 12,
      now: NOW,
    });
    const rotatedId = await t.mutation(internal.communityTelemetry.registerCollectorAccount, {
      vrchatUserId: "usr_00000000-0000-4000-8000-000000000001",
      accountAlias: "proof-1",
      secretRef: "arn:aws:secretsmanager:us-east-1:000000000000:secret:telemetry-1",
      workerKeyHash: "b".repeat(64),
      now: NOW + 1,
    });
    assert.equal(rotatedId, accountId);
    const account = await t.run((ctx) => ctx.db.get(accountId));
    assert.equal(account?.capacity, 40);
    assert.equal(account?.reservedHeadroom, 5);
    assert.equal(account?.requestsPerMinute, 12);
    assert.equal(account?.credentialGeneration, 2);
  });
});


describe("collector destination work hint", () => {
  it("returns the stored hint alongside empty assignments and clears it for unavailable collectors", async () => {
    const t = convexTest({ schema, modules });
    const account = await registerAccount(t);
    await t.run(async ctx => { await ctx.db.patch(account, {state: "ready"}); });
    const empty = await t.mutation(internal.communityTelemetry.claimDueAssignments, {
      collectorAccountId: account, workerId: "idle-worker", now: NOW,
    });
    assert.deepEqual(empty, {assignments: [], destinationWorkDueAt: null});
    await t.run(async ctx => {
      await ctx.db.insert("collectorFleetSettings", {
        key: "global", killSwitchEnabled: false, globalRequestsPerMinute: 30,
        destinationWorkDueAt: NOW, updatedAt: NOW,
      });
    });
    const queued = await t.mutation(internal.communityTelemetry.claimDueAssignments, {
      collectorAccountId: account, workerId: "idle-worker", now: NOW,
    });
    assert.deepEqual(queued, {assignments: [], destinationWorkDueAt: NOW});
    await t.run(async ctx => { await ctx.db.patch(account, {killSwitchEnabled: true}); });
    assert.deepEqual(await t.mutation(internal.communityTelemetry.claimDueAssignments, {
      collectorAccountId: account, workerId: "idle-worker", now: NOW,
    }), {assignments: [], destinationWorkDueAt: null});
  });
});

describe("one-at-a-time integration claims", () => {
  it("skips another worker's live oldest lease and claims the next due integration", async () => {
    const t = convexTest({ schema, modules });
    await seedCommunity(t);
    await seedCommunity(t, "second-community");
    const accountId = await registerAccount(t, 3);
    await t.run((ctx) => ctx.db.patch(accountId, { state: "ready" }));
    const firstId = await connectPublicGroup(t);
    const secondId = await t.withIdentity(identity).mutation(api.communityTelemetry.connectGroup, {
      communitySlug: "second-community",
      vrchatGroupId: "grp_00000000-0000-4000-8000-000000000002",
      groupVisibility: "public",
      joinPolicy: "free",
    });
    await t.run(async (ctx) => {
      await ctx.db.patch(firstId, { state: "active", nextPollAt: NOW - 2000 });
      await ctx.db.patch(secondId, { state: "active", nextPollAt: NOW - 1000 });
    });
    const first = await t.mutation(internal.communityTelemetry.claimDueAssignments, {
      collectorAccountId: accountId, workerId: "first-worker", limit: 1, now: NOW,
    });
    assert.deepEqual(first.assignments.map((assignment) => assignment.integrationId), [firstId]);
    const next = await t.mutation(internal.communityTelemetry.claimDueAssignments, {
      collectorAccountId: accountId, workerId: "second-worker", limit: 1, now: NOW + 240_000,
    });
    assert.deepEqual(next.assignments.map((assignment) => assignment.integrationId), [secondId]);
    const leases = await t.run((ctx) => ctx.db.query("collectorAccountLeases").collect());
    assert.equal(leases.length, 2);
    assert.equal(leases.find((lease) => lease.integrationId === firstId)?.workerId, "first-worker");
    assert.equal(leases.find((lease) => lease.integrationId === secondId)?.workerId, "second-worker");
    for (const assignment of [...first.assignments, ...next.assignments])
      await t.mutation(internal.communityTelemetry.releaseLease, {
        integrationId: assignment.integrationId,
        collectorAccountId: accountId,
        workerId: assignment.integrationId === firstId ? "first-worker" : "second-worker",
        fencingToken: assignment.fencingToken,
        now: NOW + 240_001,
      });
    const third = await t.mutation(internal.communityTelemetry.claimDueAssignments, {
      collectorAccountId: accountId, workerId: "first-worker", limit: 1, now: NOW + 240_002,
    });
    assert.deepEqual(third.assignments.map((assignment) => assignment.integrationId), [firstId]);
    await t.mutation(internal.communityTelemetry.releaseLease, {
      integrationId: firstId,
      collectorAccountId: accountId,
      workerId: "first-worker",
      fencingToken: third.assignments[0]!.fencingToken,
      now: NOW + 240_003,
    });
    // The first group remains more overdue, but was just served. The other
    // due group must receive the next lease instead of being starved.
    const fourth = await t.mutation(internal.communityTelemetry.claimDueAssignments, {
      collectorAccountId: accountId, workerId: "first-worker", limit: 1, now: NOW + 240_004,
    });
    assert.deepEqual(fourth.assignments.map((assignment) => assignment.integrationId), [secondId]);
  });
});
