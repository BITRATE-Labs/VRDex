import assert from "node:assert/strict";
import { it } from "node:test";
import { makeFunctionReference } from "convex/server";
import { authorizeClaim, queued, ref, submittedOverHttp } from "./_clubOperationFixture";

it("disconnect settles future and claimed actions without touching submitted outcomes", async (test) => {
  const s = await queued();
  const claim = await s.t.mutation(ref("claim"), s.worker);
  assert.equal(claim.operationId, s.operationId);
  const futureIds = await s.t.run(async (ctx) => {
    const { _id, _creationTime, ...base } = (await ctx.db.get(s.operationId))!;
    const ids = [];
    for (let i = 0; i < 55; i++)
      ids.push(await ctx.db.insert("clubOperations", {
        ...base, requestId: `future_${i}`, batchId: `future_${i}`,
        schedule: { kind: "fixed", dueAt: Date.now() + 3600_000 },
        dueAt: Date.now() + 3600_000, readyAt: Date.now() + 3600_000,
        state: "pending", claim: undefined,
      }));
    await ctx.db.insert("clubOperations", {
      ...base, requestId: "submitted_future", batchId: "submitted_future",
      state: "submitted", submittedAt: Date.now(),
    });
    return ids;
  });
  await s.owner.mutation(makeFunctionReference<any>("communityTelemetry:disconnectGroup"), {
    communitySlug: "connection-club",
  });
  assert.equal((await s.t.run((ctx) => ctx.db.get(s.operationId)))!.state, "rejected");
  await assert.rejects(s.owner.mutation(ref("edit"), {
    operationId: futureIds[54], expectedRevision: 1,
    payload: (await s.t.run((ctx) => ctx.db.get(futureIds[54])))!.payload,
    schedule: { kind: "fixed", dueAt: Date.now() + 3600_000 },
  }), /Connection unavailable|no longer pending/);
  test.mock.timers.tick(1);
  await s.t.finishInProgressScheduledFunctions();
  for (const id of futureIds) {
    const job = (await s.t.run((ctx) => ctx.db.get(id)))!;
    assert.equal(job.state, "rejected");
    assert.equal(job.code, "connection_changed");
    assert.equal(job.claim, undefined);
  }
  const submitted = await s.t.run((ctx) => ctx.db.query("clubOperations")
    .withIndex("by_community_requestId", (q) =>
      q.eq("communityProfileId", s.communityProfileId).eq("requestId", "submitted_future"))
    .unique());
  assert.equal(submitted!.state, "submitted");
});
it("cancellation rejects a stale reviewed revision without changing the edited action", async () => {
  const s = await queued();
  const original = await s.t.run((ctx) => ctx.db.get(s.operationId));
  const editedPayload = { ...original!.payload, title: "Edited post" };
  await s.owner.mutation(ref("edit"), {
    operationId: s.operationId,
    expectedRevision: original!.revision,
    payload: editedPayload,
    schedule: original!.schedule,
  });
  const edited = await s.t.run((ctx) => ctx.db.get(s.operationId));
  await assert.rejects(
    s.owner.mutation(ref("cancel"), {
      operationId: s.operationId,
      expectedRevision: original!.revision,
    }),
    /Refresh to continue/,
  );
  assert.deepEqual(await s.t.run((ctx) => ctx.db.get(s.operationId)), edited);
  await s.owner.mutation(ref("cancel"), {
    operationId: s.operationId,
    expectedRevision: edited!.revision,
  });
  assert.equal((await s.t.run((ctx) => ctx.db.get(s.operationId)))!.state, "cancelled");
});
it("telemetry-only failures preserve management availability and fresh authorization", async () => {
  const s = await queued();
  await s.t.run((ctx) =>
    ctx.db.patch(s.integrationId, { enabledFeatures: ["analytics", "posts"] }),
  );
  const now = Date.now();
  const failure = makeFunctionReference<any>(
    "communityTelemetry:recordPollFailure",
  );
  for (let i = 0; i < 5; i++)
    await s.t.mutation(failure, {
      integrationId: s.integrationId,
      collectorAccountId: s.collectorAccountId,
      workerId: "worker",
      fencingToken: 1,
      telemetryOnly: true,
      statusClass: "403",
      coverageState: "unknown",
      detail: "visibility",
      collectorVersion: "test",
      nextPollAt: now + 3600000,
      backoffUntil: now + 3600000,
      now: now + i,
    });
  const state = await s.t.run(async (ctx) => ({
    integration: await ctx.db.get(s.integrationId),
    coverage: await ctx.db.query("collectionCoverageWindows").collect(),
  }));
  assert.equal(state.integration!.state, "active");
  assert.equal(state.integration!.consecutiveFailures, 5);
  assert.equal(state.integration!.backoffUntil, undefined);
  assert.equal(state.integration!.nextPollAt, now + 4 + 60000);
  assert.equal(state.coverage.at(-1)!.state, "unknown");
  const claim = await s.t.mutation(ref("claim"), s.worker);
  assert.equal(claim.operationId, s.operationId);
  await s.t.run((ctx) =>
    ctx.db.patch(s.integrationId, { enabledFeatures: ["analytics"] }),
  );
  const denied = await authorizeClaim(s, claim.nonce);
  assert.equal(denied.authorized, false);
});
for (const [statusClass, detail] of [
  ["401", "authentication"],
  ["429", "rate_limit"],
  ["403", "membership"],
]) {
  it(`telemetry-only flag cannot suppress ${detail} lifecycle and backoff`, async () => {
    const s = await queued();
    const now = Date.now();
    await s.t.run((ctx) =>
      ctx.db.patch(s.integrationId, {
        enabledFeatures: ["analytics", "posts"],
        consecutiveFailures: 2,
      }),
    );
    await s.t.mutation(
      makeFunctionReference<any>("communityTelemetry:recordPollFailure"),
      {
        integrationId: s.integrationId,
        collectorAccountId: s.collectorAccountId,
        workerId: "worker",
        fencingToken: 1,
        telemetryOnly: true,
        statusClass,
        detail,
        coverageState: "degraded",
        collectorVersion: "test",
        now,
        nextPollAt: now + 300000,
        backoffUntil: now + 300000,
      },
    );
    const state = await s.t.run(async (ctx) => ({
      integration: await ctx.db.get(s.integrationId),
      account: await ctx.db.get(s.collectorAccountId),
    }));
    assert.equal(
      state.integration!.state,
      statusClass === "401" ? "auth_required" : "degraded",
    );
    assert.equal(state.integration!.backoffUntil, now + 300000);
    if (statusClass === "401")
      assert.equal(state.account!.state, "auth_required");
  });
}

it("HTTP worker failure forwards analytics-only phase without disabling management", async () => {
  const s = await submittedOverHttp();
  await s.t.run((ctx) => ctx.db.patch(s.integrationId, { consecutiveFailures: 2 }));
  const response = await s.request("failure", {
    telemetryOnly: true, statusClass: "403", detail: "visibility", coverageState: "unknown",
    collectorVersion: "test", nextPollAt: Date.now() + 3600000, backoffUntil: Date.now() + 3600000,
  });
  assert.equal(response.status, 200);
  const integration = await s.t.run((ctx) => ctx.db.get(s.integrationId));
  assert.equal(integration!.consecutiveFailures, 3);
  assert.equal(integration!.state, "active");
  assert.equal(integration!.backoffUntil, undefined);
});

for (const unavailable of ["disabled", "killed", "no-lease", "expired-claim"] as const) {
  it(`independent deadline sweep expires unsent work with ${unavailable}`, async (test) => {
    const s = await queued();
    const job = (await s.t.run(ctx => ctx.db.get(s.operationId)))!;
    await s.t.run(async ctx => {
      if (unavailable === "disabled") await ctx.db.patch(s.collectorAccountId, { state: "retired" });
      if (unavailable === "killed") await ctx.db.insert("collectorFleetSettings", { key: "global", globalRequestsPerMinute: 100, killSwitchEnabled: true, updatedAt: Date.now() });
      if (unavailable === "no-lease") await ctx.db.delete(s.leaseId);
      if (unavailable === "expired-claim") await ctx.db.patch(job._id, { state: "claimed", claim: { nonce: "expired", collectorAccountId: s.collectorAccountId, credentialGeneration: 1, workerId: "worker", fencingToken: 1, expiresAt: job.dueAt + 1 } });
    });
    test.mock.method(Date, "now", () => job.dueAt + 15 * 60_000);
    await s.t.mutation(ref("expireUnsent"), { state: unavailable === "expired-claim" ? "claimed" : "pending" });
    assert.equal((await s.t.run(ctx => ctx.db.get(job._id)))!.state, unavailable === "expired-claim" ? "claimed" : "pending");
    test.mock.method(Date, "now", () => job.dueAt + 15 * 60_000 + 1);
    await s.t.mutation(ref("expireUnsent"), { state: unavailable === "expired-claim" ? "claimed" : "pending" });
    // The bounded first pass schedules the claimed pass.
    test.mock.timers.tick(0);
    await s.t.finishInProgressScheduledFunctions();
    const expired = (await s.t.run(ctx => ctx.db.get(job._id)))!;
    assert.equal(expired.state, "missed");
    assert.equal(expired.code, "late_window_elapsed");
    assert.equal(expired.claim, undefined);
    await s.t.mutation(ref("expireUnsent"), { state: unavailable === "expired-claim" ? "claimed" : "pending" });
    const notifications = await s.t.run(ctx => ctx.db.query("clubOperationNotifications").collect());
    assert.equal(notifications.length, 1);
    assert.equal(notifications[0].outcome, "missed");
  });
}

for (const kind of ["immediate", "fixed", "event_relative"] as const) {
  it(`deadline sweep respects a revision-aware ${kind} edit and current event timing`, async (test) => {
    const s = await queued();
    const original = (await s.t.run(ctx => ctx.db.get(s.operationId)))!;
    const editAt = original.dueAt + 10 * 60_000;
    test.mock.method(Date, "now", () => editAt);
    const eventId = await s.t.run(ctx => ctx.db.insert("events", { slug: "deadline-event", title: "Deadline event", sortTitle: "deadline event", sourceType: "manual", sourceLabel: "test", communityProfileId: s.communityProfileId, startAt: editAt + 3600_000, publicationState: "published", eventStatus: "scheduled", updatedAt: editAt }));
    const schedule = kind === "immediate" ? { kind } : kind === "fixed" ? { kind, dueAt: editAt + 3600_000 } : { kind, eventId, offsetMs: 0 };
    await s.owner.mutation(ref("edit"), { operationId: s.operationId, expectedRevision: 1, payload: original.payload, schedule, ...(kind === "event_relative" ? { reviewedDueAt: editAt + 3600_000 } : {}) });
    test.mock.method(Date, "now", () => original.dueAt + 15 * 60_000 + 1);
    await s.t.mutation(ref("expireUnsent"), { state: "pending", scanStartedAt: editAt });
    assert.equal((await s.t.run(ctx => ctx.db.get(s.operationId)))!.state, "pending");
    let dueAt = (await s.t.run(ctx => ctx.db.get(s.operationId)))!.dueAt;
    if (kind === "event_relative") {
      // Simulate an event update before its asynchronous rebase page arrives.
      await s.t.run(ctx => ctx.db.patch(eventId, { startAt: dueAt + 3600_000 }));
      test.mock.method(Date, "now", () => dueAt + 15 * 60_000 + 1);
      await s.t.mutation(ref("expireUnsent"), { state: "pending" });
      assert.equal((await s.t.run(ctx => ctx.db.get(s.operationId)))!.state, "pending");
      await s.t.run(ctx => ctx.db.patch(eventId, { startAt: dueAt - 3600_000 }));
      dueAt -= 3600_000;
    }
    test.mock.method(Date, "now", () => dueAt + 15 * 60_000 + 1);
    await s.t.mutation(ref("expireUnsent"), { state: "pending" });
    assert.equal((await s.t.run(ctx => ctx.db.get(s.operationId)))!.state, "missed");
  });
}

it("deadline sweep preserves cancelled, submitted and terminal work and serializes with submission", async (test) => {
  const s = await queued();
  const original = (await s.t.run(ctx => ctx.db.get(s.operationId)))!;
  await s.t.mutation(ref("claim"), s.worker);
  const claimed = (await s.t.run(ctx => ctx.db.get(s.operationId)))!;
  const target = { ...s.worker, operationId: s.operationId, nonce: claimed.claim!.nonce };
  await s.t.mutation(ref("authorizeSubmission"), { ...target, authority: s.authority });
  const submitted = (await s.t.run(ctx => ctx.db.get(s.operationId)))!;
  assert.equal(submitted.state, "submitted");
  test.mock.method(Date, "now", () => original.dueAt + 15 * 60_000 + 1);
  for (const state of ["pending", "claimed"] as const) await s.t.mutation(ref("expireUnsent"), { state });
  assert.deepEqual(await s.t.run(ctx => ctx.db.get(s.operationId)), submitted);
  for (const state of ["cancelled", "succeeded", "rejected", "indeterminate", "missed"] as const) {
    await s.t.run(ctx => ctx.db.patch(s.operationId, { state }));
    const before = await s.t.run(ctx => ctx.db.get(s.operationId));
    for (const unsent of ["pending", "claimed"] as const) await s.t.mutation(ref("expireUnsent"), { state: unsent });
    assert.deepEqual(await s.t.run(ctx => ctx.db.get(s.operationId)), before);
  }
  // The reverse transaction order clears the claim before authorization.
  await s.t.run(ctx => ctx.db.patch(s.operationId, { state: "claimed", submittedAt: undefined, claim: claimed.claim }));
  await s.t.mutation(ref("expireUnsent"), { state: "claimed" });
  assert.equal((await s.t.run(ctx => ctx.db.get(s.operationId)))!.state, "missed");
  await s.t.run(ctx => ctx.db.patch(s.leaseId, { expiresAt: Date.now() + 60_000 }));
  const outcome = await s.t.mutation(ref("authorizeSubmission"), { ...target, authority: { ...s.authority, observedAt: Date.now() } });
  assert.equal(outcome.authorized, false);
  assert.equal(outcome.code, "claim_unavailable");
  assert.equal((await s.t.run(ctx => ctx.db.query("clubOperationNotifications").collect())).length, 1);
});
