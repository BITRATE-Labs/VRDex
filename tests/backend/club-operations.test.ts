import { insertStaffAuthority, publishingStaff, staffSubject } from "./_connectedClubFixture";
import assert from "node:assert/strict";
import { it } from "node:test";
import { makeFunctionReference } from "convex/server";
import { authorizeClaim, queued, ref } from "./_clubOperationFixture";

it("preflight retry validation retains zero, short and exact-deadline delays", async test => {
  const now = Date.now();
  test.mock.method(Date, "now", () => now);
  for (const delay of [-1, Infinity, NaN]) {
    const s = await queued();
    const claim = await s.t.mutation(ref("claim"), s.worker);
    await assert.rejects(s.t.mutation(ref("deferClaim"), { ...s.worker, operationId: s.operationId, nonce: claim.nonce, code: "rate_limit", retryAfterMs: delay }), /Invalid preflight retry delay/);
    assert.equal((await s.t.run(ctx => ctx.db.get(s.operationId)))!.state, "claimed");
  }
  for (const delay of [0, 1000, 15 * 60_000]) {
    const s = await queued();
    const claim = await s.t.mutation(ref("claim"), s.worker);
    const result = await s.t.mutation(ref("deferClaim"), { ...s.worker, operationId: s.operationId, nonce: claim.nonce, code: "rate_limit", retryAfterMs: delay });
    assert.deepEqual(result, { recorded: true, retryAt: now + Math.max(1000, delay) });
    assert.equal((await s.t.run(ctx => ctx.db.get(s.operationId)))!.state, "pending");
    assert.deepEqual(await s.t.run(ctx => ctx.db.query("clubOperationNotifications").collect()), []);
  }
});
it("long provider delays settle the exact claim once without truncating backoff", async () => {
  for (const retryAfterMs of [30 * 60_000, 60 * 60_000, Number.MAX_VALUE]) {
    const s = await queued();
    const claim = await s.t.mutation(ref("claim"), s.worker);
    const args = { ...s.worker, operationId: s.operationId, nonce: claim.nonce,
      code: "rate_limit", retryAfterMs };
    assert.deepEqual(await s.t.mutation(ref("deferClaim"), args), { recorded: true, retryAt: null });
    assert.deepEqual(await s.t.mutation(ref("deferClaim"), args), { recorded: false, retryAt: null });
    const job = await s.t.run(ctx => ctx.db.get(s.operationId));
    assert.equal(job!.state, "missed");
    assert.equal(job!.code, "late_window_elapsed");
    assert.equal(job!.claim, undefined);
    assert.equal(job!.retryAt, undefined);
    const notices = await s.t.run(ctx => ctx.db.query("clubOperationNotifications").collect());
    assert.equal(notices.length, 1);
    assert.equal(notices[0].outcome, "missed");
    assert.equal(await s.t.mutation(ref("claim"), s.worker), null);
    if (retryAfterMs !== Number.MAX_VALUE) {
      const now = Date.now();
      await s.t.mutation(makeFunctionReference<any>("communityTelemetry:recordPollFailure"), {
        integrationId: s.integrationId, collectorAccountId: s.collectorAccountId,
        workerId: s.worker.workerId, fencingToken: s.worker.fencingToken,
        statusClass: "429", coverageState: "degraded", detail: "rate_limit",
        nextPollAt: now + retryAfterMs, backoffUntil: now + retryAfterMs,
        collectorVersion: "test", now,
      });
      const integration = await s.t.run(ctx => ctx.db.get(s.integrationId));
      assert.equal(integration!.backoffUntil, now + retryAfterMs);
      assert.equal(integration!.nextPollAt, now + retryAfterMs);
    }
  }
});
it("paginates authorized operations past newer hidden actions", async () => {
  const s = await queued();
  const subject = staffSubject();
  await s.t.run(async ctx => {
    await insertStaffAuthority(ctx.db, s, subject, ["publish_posts"]);
    const { _id, _creationTime, ...row } = (await ctx.db.get(s.operationId))!;
    void _id; void _creationTime;
    for (let index = 0; index < 25; index++)
      await ctx.db.insert("clubOperations", {
        ...row, requestId: `hidden-${index}`,
        payload: { kind: "create_instance", worldId: "wrld_44444444-4444-4444-4444-444444444444", access: "members", region: "us" },
      });
  });
  const page = await s.t.withIdentity(subject).query(ref("list"), {
    communityProfileId: s.communityProfileId,
    paginationOpts: { numItems: 10, cursor: null },
  });
  assert.deepEqual(page.page.map((row: { id: string }) => row.id), [s.operationId]);
  assert.equal(page.isDone, true);
});
it("applies the action view before choosing a page", async () => {
  const s = await queued();
  const actor = s.owner;
  await s.t.run(async ({ db }) => {
    const { _id, _creationTime, ...row } = (await db.get(s.operationId))!;
    void _id; void _creationTime;
    for (let index = 1; index <= 25; index++) {
      await db.insert("clubOperations", {
        ...row, requestId: "completed-" + index, state: "succeeded",
        createdAt: row.createdAt + index,
      });
    }
  });
  const args = { communityProfileId: s.communityProfileId, paginationOpts: { numItems: 2, cursor: null } };
  const pending = await actor.query(ref("list"), { ...args, view: "pending" });
  assert.deepEqual(pending.page.map((row: { id: string }) => row.id), [s.operationId]);
  const history = await actor.query(ref("list"), { ...args, view: "history" });
  assert.deepEqual(history.page.map((row: { state: string }) => row.state), ["succeeded", "succeeded"]);
  assert.equal(history.isDone, false);
});
it("more than100 deferred targets cannot hide a runnable target", async () => {
  const s = await queued();
  const readyId = await s.t.run(async (ctx) => {
    const stored = await ctx.db.get(s.operationId);
    const { _id, _creationTime, ...job } = stored!;
    await ctx.db.patch(s.operationId, {
      retryAt: Date.now() + 60000,
      readyAt: Date.now() + 60000,
    });
    for (let i = 0; i < 101; i++)
      await ctx.db.insert("clubOperations", {
        ...job,
        requestId: `deferred_${i}`,
        readyAt: Date.now() + 60000,
        retryAt: Date.now() + 60000,
      });
    return await ctx.db.insert("clubOperations", {
      ...job,
      requestId: "ready_after_deferred",
      readyAt: Date.now(),
    });
  });
  assert.equal(
    (await s.t.mutation(ref("claim"), s.worker)).operationId,
    readyId,
  );
});
it("claims survive rate-budget waits over60 seconds but never outlive their lease", async () => {
  const s = await queued();
  const now = Date.now();
  await s.t.run((ctx) => ctx.db.patch(s.leaseId, { expiresAt: now + 300000 }));
  const claim = await s.t.mutation(ref("claim"), s.worker);
  const stored = await s.t.run((ctx) => ctx.db.get(s.operationId));
  assert.equal(claim.executeBefore, stored!.dueAt + 15 * 60000);
  assert.ok(stored!.claim!.expiresAt > now + 60000);
  assert.ok(stored!.claim!.expiresAt <= now + 241000);
  const realNow = Date.now;
  try {
    Date.now = () => now + 90000;
    assert.deepEqual(
      await s.t.mutation(ref("authorizeSubmission"), {
        ...s.worker,
        operationId: s.operationId,
        nonce: claim.nonce,
        authority: { ...s.authority, observedAt: Date.now() },
      }),
      { authorized: true, code: null },
    );
  } finally {
    Date.now = realNow;
  }
  const other = await queued();
  const otherClaim = await other.t.mutation(ref("claim"), other.worker);
  await other.t.run((ctx) => ctx.db.patch(other.leaseId, { expiresAt: 0 }));
  assert.deepEqual(
    await other.t.mutation(ref("authorizeSubmission"), {
      ...other.worker,
      operationId: other.operationId,
      nonce: otherClaim.nonce,
      authority: other.authority,
    }),
    { authorized: false, code: "claim_unavailable" },
  );
});
it("preflight retries preserve schedule, are bounded, and cannot requeue submitted writes", async () => {
  const s = await queued();
  const original = (await s.t.run((ctx) => ctx.db.get(s.operationId)))!.dueAt;
  for (let i = 0; i < 3; i++) {
    const claim = await s.t.mutation(ref("claim"), s.worker);
    assert.ok(claim);
    const result = await s.t.mutation(ref("deferClaim"), {
      ...s.worker,
      operationId: s.operationId,
      nonce: claim.nonce,
      code: "rate_limit",
      retryAfterMs: 1000,
    });
    assert.equal(result.recorded, true);
    const job = await s.t.run((ctx) => ctx.db.get(s.operationId));
    assert.equal(job!.dueAt, original);
    if (i < 2) {
      assert.equal(await s.t.mutation(ref("claim"), s.worker), null);
      await s.t.run((ctx) =>
        ctx.db.patch(s.operationId, { retryAt: 0, readyAt: 0 }),
      );
    } else assert.equal(job!.code, "preflight_retries_exhausted");
  }
  const other = await queued();
  const claim = await other.t.mutation(ref("claim"), other.worker);
  await other.t.mutation(ref("authorizeSubmission"), {
    ...other.worker,
    operationId: other.operationId,
    nonce: claim.nonce,
    authority: other.authority,
  });
  assert.deepEqual(
    await other.t.mutation(ref("deferClaim"), {
      ...other.worker,
      operationId: other.operationId,
      nonce: claim.nonce,
      code: "network",
      retryAfterMs: 1000,
    }),
    { recorded: false, retryAt: null },
  );
});
it("releasing telemetry leases restores immediate and future queued operation wakeups", async () => {
  for (const delay of [0, 120000]) {
    const s = await queued();
    const now = Date.now();
    await s.t.run(async (ctx) => {
      await ctx.db.patch(s.operationId, {
        dueAt: now + delay,
        readyAt: now + delay,
      });
      await ctx.db.patch(s.integrationId, { nextPollAt: now + 300000 });
    });
    const { workerKeyHash, epochStartedAt, ...lease } = s.worker;
    await s.t.mutation(
      makeFunctionReference<any>("communityTelemetry:releaseLease"),
      { ...lease, now },
    );
    assert.equal(
      (await s.t.run((ctx) => ctx.db.get(s.integrationId)))!.nextPollAt,
      now + delay,
    );
  }
});
it("rebases an event moved later before considering its old time missed", async () => {
  const s = await queued();
  const now = Date.now();
  const eventId = await s.t.run(async (ctx) => {
    const eventId = await ctx.db.insert("events", {
      title: "Event",
      sortTitle: "event",
      startAt: now + 3600000,
      communityProfileId: s.communityProfileId,
      sourceType: "manual",
      sourceLabel: "test",
      eventStatus: "scheduled",
      publicationState: "published",
      updatedAt: now,
    });
    await ctx.db.patch(s.operationId, {
      eventId,
      schedule: { kind: "event_relative", eventId, offsetMs: 0 },
      dueAt: now - 3600000,
    });
    return eventId;
  });
  assert.equal(await s.t.mutation(ref("claim"), s.worker), null);
  const job = await s.t.run((ctx) => ctx.db.get(s.operationId));
  assert.equal(job!.state, "pending");
  assert.equal(job!.dueAt, now + 3600000);
  await s.t.run(async (ctx) => {
    await ctx.db.patch(eventId, { eventStatus: "cancelled" });
    await ctx.db.patch(s.operationId, {
      dueAt: Date.now(),
      readyAt: Date.now(),
    });
  });
  assert.equal(await s.t.mutation(ref("claim"), s.worker), null);
  assert.equal(
    (await s.t.run((ctx) => ctx.db.get(s.operationId)))!.state,
    "cancelled",
  );
});
it("preflight failure records a rejection without submission and cannot affect another nonce", async () => {
  const s = await queued();
  const job = await s.t.mutation(ref("claim"), s.worker);
  assert.deepEqual(
    await s.t.mutation(ref("rejectClaim"), {
      ...s.worker,
      operationId: s.operationId,
      nonce: "wrong",
      code: "authentication",
    }),
    { recorded: false },
  );
  assert.deepEqual(
    await s.t.mutation(ref("rejectClaim"), {
      ...s.worker,
      operationId: s.operationId,
      nonce: job.nonce,
      code: "authentication",
    }),
    { recorded: true },
  );
  assert.equal(
    (await s.t.run((ctx) => ctx.db.get(s.operationId)))!.submittedAt,
    undefined,
  );
});
it("editing another actor's job requires scheduling authority and reattributes execution", async () => {
  const s = await queued();
  const { staff } = await publishingStaff(s);
  const payload = {
    kind: "publish_post",
    title: "Changed",
    text: "Changed body",
    visibility: "group",
    sendNotification: false,
  };
  const schedule = { kind: "fixed", dueAt: Date.now() };
  await assert.rejects(
    staff.mutation(ref("edit"), {
      expectedRevision: 1,
      operationId: s.operationId,
      payload,
      schedule,
    }),
  );
  await s.t.run((ctx) =>
    ctx.db.patch(s.roleId, {
      permissions: ["publish_posts", "manage_scheduled_actions"],
    }),
  );
  await staff.mutation(ref("edit"), {
    expectedRevision: 1,
    operationId: s.operationId,
    payload,
    schedule,
  });
  assert.equal(
    (await s.t.run((ctx) => ctx.db.get(s.operationId)))!.actor.subject,
    "staff",
  );
  const job = await s.t.mutation(ref("claim"), s.worker);
  await s.t.run((ctx) => ctx.db.patch(s.roleId, { permissions: [] }));
  assert.deepEqual(
    await s.t.mutation(ref("authorizeSubmission"), {
      ...s.worker,
      operationId: s.operationId,
      nonce: job.nonce,
      authority: s.authority,
    }),
    { authorized: false, code: "staff_permission" },
  );
});
for (const exitBeforeDispatch of [false, true]) {
  it(`checks queued operation Admin mode at dispatch (exited: ${exitBeforeDispatch})`, async () => {
    const s = await queued();
    const identity = {
      subject: "admin", issuer: "https://test.clerk.accounts.dev",
      tokenIdentifier: "https://test.clerk.accounts.dev|admin", emailVerified: true, sid: "sess_clubAdmin",
    };
    await s.t.run(async ctx => {
      const userId = await ctx.db.insert("users", { clerkUserId: identity.subject, email: "admin@example.test" });
      await ctx.db.insert("accountFeatureGrants", {
        userId, feature: "super_admin", state: "active",
        grantedBy: { subject: "root", issuer: "test", tokenIdentifier: "test|root" },
        grantedAt: Date.now(), updatedAt: Date.now(),
      });
    });
    const admin = s.t.withIdentity(identity);
    const setEnabled = makeFunctionReference<any>("adminMode:setEnabled");
    const job = (await s.t.run(ctx => ctx.db.get(s.operationId)))!;
    const input = {
      communityProfileId: s.communityProfileId, requestId: "admin_request_001",
      payloads: [job.payload], schedule: { kind: "fixed", dueAt: Date.now() },
    };
    await assert.rejects(admin.mutation(ref("enqueue"), input), /access/);
    await admin.mutation(setEnabled, { enabled: true });
    const [operationId] = await admin.mutation(ref("enqueue"), input);
    await s.owner.mutation(ref("cancel"), { operationId: s.operationId, expectedRevision: 1 });
    const claim = await s.t.mutation(ref("claim"), s.worker);
    assert.equal(claim.operationId, operationId);
    if (exitBeforeDispatch) await admin.mutation(setEnabled, { enabled: false });
    assert.deepEqual(await s.t.mutation(ref("authorizeSubmission"), {
      ...s.worker, operationId, nonce: claim.nonce, authority: s.authority,
    }), { authorized: !exitBeforeDispatch, code: exitBeforeDispatch ? "staff_permission" : null });
  });
}

it("claims, authorizes, completes once and never replays submitted writes", async () => {
  const s = await queued();
  const claim = await s.t.mutation(ref("claim"), s.worker);
  assert.equal(claim.operationId, s.operationId);
  assert.deepEqual(
    await authorizeClaim(s, claim.nonce),
    { authorized: true, code: null },
  );
  assert.equal(await s.t.mutation(ref("claim"), s.worker), null);
  assert.deepEqual(
    await s.t.mutation(ref("complete"), {
      ...s.worker,
      operationId: s.operationId,
      nonce: claim.nonce,
      status: "succeeded",
    }),
    { recorded: true },
  );
  assert.deepEqual(
    await s.t.mutation(ref("complete"), {
      ...s.worker,
      operationId: s.operationId,
      nonce: claim.nonce,
      status: "succeeded",
    }),
    { recorded: false },
  );
});
it("authorized but definitively unsent completion is rejected and never automatically replayed", async () => {
  const s = await queued();
  const claim = await s.t.mutation(ref("claim"), s.worker);
  await authorizeClaim(s, claim.nonce);
  assert.deepEqual(
    await s.t.mutation(ref("complete"), {
      ...s.worker,
      operationId: s.operationId,
      nonce: claim.nonce,
      status: "rejected",
      code: "submission_not_attempted",
    }),
    { recorded: true },
  );
  assert.equal(await s.t.mutation(ref("claim"), s.worker), null);
  const stored = await s.t.run((ctx) => ctx.db.get(s.operationId));
  assert.equal(stored!.state, "rejected");
  assert.equal(stored!.code, "submission_not_attempted");
});
it("feature revocation between claim and submit prevents the write", async () => {
  const s = await queued();
  const claim = await s.t.mutation(ref("claim"), s.worker);
  await s.t.run((ctx) =>
    ctx.db.patch(s.integrationId, { enabledFeatures: [] }),
  );
  assert.deepEqual(
    await authorizeClaim(s, claim.nonce),
    { authorized: false, code: "feature_disabled" },
  );
});
it("submission timeout is indeterminate, while an expired unsubmitted claim can recover", async () => {
  const s = await queued();
  let claim = await s.t.mutation(ref("claim"), s.worker);
  await s.t.run(async (ctx) => {
    const job = await ctx.db.get(s.operationId);
    await ctx.db.patch(s.operationId, {
      claim: { ...job!.claim!, expiresAt: 0 },
    });
  });
  const recovered = await s.t.mutation(ref("claim"), s.worker);
  assert.notEqual(recovered.nonce, claim.nonce);
  claim = recovered;
  await authorizeClaim(s, claim.nonce);
  await s.t.run(async (ctx) => {
    const job = await ctx.db.get(s.operationId);
    await ctx.db.patch(s.operationId, {
      claim: { ...job!.claim!, expiresAt: 0 },
    });
  });
  assert.equal(await s.t.mutation(ref("claim"), s.worker), null);
  assert.equal(
    (await s.t.run((ctx) => ctx.db.get(s.operationId)))!.state,
    "indeterminate",
  );
});
it("expired grace is missed and cross-account claims are denied", async () => {
  const s = await queued();
  assert.equal(
    await s.t.mutation(ref("claim"), { ...s.worker, workerKeyHash: "foreign" }),
    null,
  );
  await s.t.run((ctx) =>
    ctx.db.patch(s.operationId, { dueAt: Date.now() - 16 * 60000 }),
  );
  assert.equal(await s.t.mutation(ref("claim"), s.worker), null);
  assert.equal(
    (await s.t.run((ctx) => ctx.db.get(s.operationId)))!.state,
    "missed",
  );
});
it("rejects bulk bans and invalid provider targets before persisting a batch", async () => {
  const s = await queued();
  const payload = {
    kind: "ban_member",
    targetUserId: "usr_44444444-4444-4444-4444-444444444444",
  };
  await assert.rejects(
    s.owner.mutation(ref("enqueue"), {
      communityProfileId: s.communityProfileId,
      requestId: "invalid_batch",
      payloads: [payload, payload],
      schedule: { kind: "fixed", dueAt: Date.now() },
    }),
  );
  assert.equal(
    (
      await s.t.run((ctx) =>
        ctx.db
          .query("clubOperations")
          .withIndex("by_community_requestId", (q) =>
            q
              .eq("communityProfileId", s.communityProfileId)
              .eq("requestId", "invalid_batch"),
          )
          .take(101),
      )
    ).length,
    0,
  );
});
