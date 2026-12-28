import assert from "node:assert/strict";
import { it } from "node:test";
import { makeFunctionReference } from "convex/server";
import { api } from "../../convex/_generated/api";
import { newClerkUserId } from "./_clerkTestIdentity";
import { controlFixture, worker } from "./_eventBroadcastControlFixture";

it("promotion commits before ack, and duplicate completion cannot rewrite evidence", async () => {
  const f = await controlFixture();
  await f.t.mutation(worker("observeProgram"), {
    ...f.args, intentSequence: 0, state: "hold", outputMs: 10,
    publishing: true, outputId: f.output.outputId,
  });
  const c = await f.take();
  assert.equal((await f.receipt(f.args.sessionId)).broadcastMode, "automatic");
  assert.equal((await f.begin(c.commandId)).kind, "ok");
  assert.equal((await f.receipt(f.args.sessionId)).broadcastMode, "automatic");
  assert.equal((await f.promote(c.commandId)).kind, "ok");
  assert.deepEqual((await f.receipt(f.args.sessionId)).committedIntent, {
    kind: "manual", sourceId: f.sourceId, revision: 1,
  });
  assert.equal((await f.receipt(f.args.sessionId)).broadcastMode, "automatic");
  assert.equal((await f.ack(c.commandId)).kind, "ok");
  assert.equal((await f.receipt(f.args.sessionId)).broadcastMode, "manual");
  const command = await f.receipt(c.commandId);
  assert.equal((await f.t.mutation(worker("observeProgram"), {
    ...f.args, intentSequence: command.sequence, state: "fallback", outputMs: 200,
    publishing: true, outputId: f.output.outputId,
  })).kind, "ok");
  const newer = await f.receipt(f.args.sessionId);
  assert.equal(newer.broadcastMode, "manual");
  assert.equal((await f.ack(c.commandId)).duplicate, true);
  assert.deepEqual(await f.receipt(f.args.sessionId), newer);
  assert.equal((await f.ack(c.commandId, { outputMs: 101 })).kind, "superseded");
  assert.deepEqual(await f.receipt(f.args.sessionId), newer);
});
for (const phase of ["preparing", "promoting", "cut"] as const)
  it(`periodic slate cannot establish mode during pending ${phase}`, async () => {
    const f = await controlFixture();
    const request = {
      ...f.args, intentSequence: 0, state: "hold", outputMs: 10,
      publishing: true, outputId: f.output.outputId,
    };
    await f.t.mutation(worker("observeProgram"), request);
    const c = phase === "cut"
      ? await f.owner.mutation(api.events.queueEventMediaCommand, {
          currentSlug: f.event.slug, type: "switch_hold", idempotencyKey: "cut",
        })
      : await f.take();
    await f.begin(c.commandId);
    if (phase === "promoting") await f.promote(c.commandId);
    const before = await f.receipt(f.args.sessionId);
    assert.equal((await f.t.mutation(worker("observeProgram"), {
      ...request, intentSequence: before.intentSequence, outputMs: 20,
    })).kind, "superseded");
    assert.deepEqual(await f.receipt(f.args.sessionId), before);
  });
for (const promoteFirst of [false, true])
  it(`Cut supersedes ${promoteFirst ? "promoting" : "preparing"} receipt`, async () => {
    const f = await controlFixture();
    const c = await f.take();
    await f.begin(c.commandId);
    if (promoteFirst) await f.promote(c.commandId);
    await f.owner.mutation(api.events.queueEventMediaCommand, {
      currentSlug: f.event.slug,
      type: "switch_hold",
      idempotencyKey: "cut",
    });
    assert.equal((await f.promote(c.commandId)).kind, "superseded");
    const lateAck = await f.ack(c.commandId);
    const session = await f.receipt(f.args.sessionId);
    assert.equal(session.committedIntent.kind, "slate");
    assert.equal(lateAck.kind, "superseded");
    assert.ok(session.leaseExpiresAt > Date.now());
  });
it("preparation deadline starts once and takeover retains identity", async () => {
  const f = await controlFixture();
  const c = await f.take();
  await f.begin(c.commandId);
  const original = await f.receipt(c.commandId);
  await f.begin(c.commandId);
  assert.equal(
    (await f.receipt(c.commandId)).preparationExpiresAt,
    original.preparationExpiresAt,
  );
  await f.t.run((ctx) => ctx.db.patch(f.args.sessionId, { leaseExpiresAt: 0 }));
  const a = { ...f.args, workerId: "replacement" };
  const lease = await f.t.mutation(worker("acquireSession"), a);
  await f.t.mutation(worker("beginPreparation"), {
    ...a,
    epoch: lease.epoch,
    commandId: c.commandId,
    sequence: original.sequence,
  });
  assert.equal(
    (await f.receipt(c.commandId)).preparationExpiresAt,
    original.preparationExpiresAt,
  );
});
it("expired preparation retains automatic intent", async () => {
  const f = await controlFixture();
  await f.t.mutation(worker("observeProgram"), {
    ...f.args, intentSequence: 0, state: "hold", outputMs: 10,
    publishing: true, outputId: f.output.outputId,
  });
  const c = await f.take();
  await f.begin(c.commandId);
  await f.t.run((ctx) =>
    ctx.db.patch(c.commandId, { preparationExpiresAt: Date.now() - 1 }),
  );
  assert.deepEqual(await f.promote(c.commandId), {
    kind: "failed",
    reason: "expired",
  });
  assert.deepEqual((await f.receipt(f.args.sessionId)).committedIntent, {
    kind: "automatic",
  });
  assert.equal((await f.receipt(f.args.sessionId)).broadcastMode, "automatic");
});
for (const promoteFirst of [false, true])
  it(`removal atomically settles ${promoteFirst ? "committed" : "pending"} target`, async () => {
    const f = await controlFixture();
    const c = await f.take();
    await f.begin(c.commandId);
    if (promoteFirst) await f.promote(c.commandId);
    await f.owner.mutation(
      makeFunctionReference<"mutation">("eventMediaSources:remove"),
      { currentSlug: f.event.slug, sourceId: f.sourceId },
    );
    assert.equal((await f.receipt(f.sourceId)).state, "disabled");
    const s = await f.receipt(f.args.sessionId);
    assert.equal(s.committedIntent.kind, promoteFirst ? "slate" : "automatic");
    assert.equal(s.pendingControlCommandId, undefined);
    assert.notEqual((await f.promote(c.commandId)).kind, "ok");
  });
const cancelRef = makeFunctionReference<"mutation">(
  "events:cancelEventMediaOperation",
);
for (const phase of ["preparing", "promoting"] as const)
  it(`Cancel eligibility in ${phase}`, async () => {
    const f = await controlFixture();
    const c = await f.take();
    await f.begin(c.commandId);
    if (phase === "promoting") await f.promote(c.commandId);
    const cancel = () =>
      f.owner.mutation(cancelRef, {
        currentSlug: f.event.slug,
        commandId: c.commandId,
        idempotencyKey: "cancel",
      });
    if (phase === "promoting") await assert.rejects(cancel(), /preparing/);
    else {
      assert.deepEqual(await cancel(), { kind: "cancelled" });
      assert.deepEqual(await cancel(), { kind: "cancelled" });
      assert.equal((await f.promote(c.commandId)).kind, "cancelled");
      await f.take("retry");
    }
  });
it("ending Admin mode fences a still-preparing switch", async (test) => {
  test.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
  const f = await controlFixture();
  const subject = newClerkUserId();
  await f.t.run(async ({ db }) => {
    const now = Date.now();
    const userId = await db.insert("users", { clerkUserId: subject, email: "admin@example.test" });
    await db.insert("accountFeatureGrants", {
      userId, state: "active", feature: "super_admin", grantedAt: now, updatedAt: now,
      grantedBy: { issuer: "test", subject: "operator", tokenIdentifier: "test|operator" },
    });
  });
  const admin = f.t.withIdentity({ subject, sid: "sess_control", emailVerified: true, issuer: "test", tokenIdentifier: `test|${subject}` });
  await admin.mutation(api.adminMode.setEnabled, { enabled: true });
  const command = await admin.mutation(api.events.queueEventMediaCommand, {
    currentSlug: f.event.slug, type: "switch_source", targetSourceKey: "source_a", idempotencyKey: "admin-take",
  });
  assert.equal((await f.begin(command.commandId)).kind, "ok");
  await admin.mutation(api.adminMode.setEnabled, { enabled: false });
  assert.deepEqual(await f.promote(command.commandId), { kind: "failed", reason: "actor_revoked" });
  assert.equal((await f.receipt(f.args.sessionId)).committedIntent.kind, "automatic");
});

for (const authority of ["owner", "delegate"] as const)
  for (const committed of [false, true])
    it(`${authority} revocation ${committed ? "after" : "before"} promotion`, async () => {
      const f = await controlFixture();
      if (authority === "delegate")
        await f.t.run(async ({ db }) => {
          const owner = (await db.query("profileOwners").collect())[0];
          const user = (await db.get(owner.userId))!;
          await db.delete(owner._id);
          await db.insert("communityAuthorities", {
            communityProfileId: owner.profileId,
            subjectTokenIdentifier: `test|${user.clerkUserId}`,
            subject: {
              subject: user.clerkUserId,
              issuer: "test",
              tokenIdentifier: `test|${user.clerkUserId}`,
            },
            capabilities: ["manage_event_media"],
            state: "active",
            grantedAt: Date.now(),
            updatedAt: Date.now(),
          });
        });
      const c = await f.take();
      await f.begin(c.commandId);
      if (committed) await f.promote(c.commandId);
      await f.t.run(async ({ db }) => {
        for (const row of await db.query("profileOwners").collect())
          await db.delete(row._id);
        for (const row of await db.query("communityAuthorities").collect())
          await db.patch(row._id, { state: "revoked" });
      });
      if (committed) {
        assert.equal((await f.promote(c.commandId)).kind, "ok");
        assert.equal((await f.ack(c.commandId)).kind, "ok");
      } else {
        assert.deepEqual(await f.promote(c.commandId), {
          kind: "failed",
          reason: "actor_revoked",
        });
        assert.equal(
          (await f.receipt(f.args.sessionId)).committedIntent.kind,
          "automatic",
        );
      }
    });
for (const committed of [false, true])
  it(`destination revocation fences ${committed ? "completion" : "grant"}`, async () => {
    const f = await controlFixture();
    await f.t.mutation(worker("observeProgram"), {
      ...f.args, intentSequence: 0, state: "hold", outputMs: 10,
      publishing: true, outputId: f.output.outputId,
    });
    const c = await f.take();
    await f.begin(c.commandId);
    if (committed) await f.promote(c.commandId);
    await f.t.run((ctx) =>
      ctx.db.patch(f.output.outputId, { state: "disabled" }),
    );
    assert.deepEqual(
      committed ? await f.ack(c.commandId) : await f.promote(c.commandId),
      { kind: "fenced", reason: "destination" },
    );
    assert.equal((await f.receipt(f.args.sessionId)).broadcastMode, "automatic");
  });
for (const stopFirst of [false, true])
  it(`Stop outranks Cut ${stopFirst ? "before" : "after"} admission`, async () => {
    const f = await controlFixture();
    await f.t.mutation(worker("observeProgram"), {
      ...f.args, intentSequence: 0, state: "hold", outputMs: 10,
      publishing: true, outputId: f.output.outputId,
    });
    const c = await f.take();
    await f.begin(c.commandId);
    await f.promote(c.commandId);
    const cut = () =>
      f.owner.mutation(api.events.queueEventMediaCommand, {
        currentSlug: f.event.slug,
        type: "switch_hold",
        idempotencyKey: "cut",
      });
    if (!stopFirst) await cut();
    await f.owner.mutation(api.events.stopEventMediaWorker, {
      currentSlug: f.event.slug,
      sessionId: f.args.sessionId,
    });
    await assert.rejects(cut(), /stopp/);
    await assert.rejects(f.take("late"), /stopp/);
    await assert.rejects(
      f.owner.mutation(cancelRef, {
        currentSlug: f.event.slug,
        commandId: c.commandId,
        idempotencyKey: "cancel",
      }),
      /stopp/,
    );
    assert.deepEqual(await f.ack(c.commandId), {
      kind: "fenced",
      reason: "stopped",
    });
    assert.equal((await f.receipt(f.args.sessionId)).broadcastMode, "automatic");
    const claims = await f.t.mutation(worker("claimCommands"), f.args);
    assert.equal(claims.commands[0].commandType, "stop_program");
  });
for (const prior of ["manual", "slate"] as const)
  it(`failed Return to auto preserves ${prior} intent`, async () => {
    const f = await controlFixture();
    const c = await f.take();
    await f.begin(c.commandId);
    await f.promote(c.commandId);
    await f.ack(c.commandId);
    if (prior === "slate") {
      const cut = await f.owner.mutation(api.events.queueEventMediaCommand, {
        currentSlug: f.event.slug,
        type: "switch_hold",
        idempotencyKey: "cut",
      });
      await f.begin(cut.commandId);
      await f.ack(cut.commandId, {
        outputMs: 101,
        observedSourceId: null,
        sourceRevision: undefined,
        slotKey: undefined,
        observedState: "hold",
      });
    }
    const beforeMode = (await f.receipt(f.args.sessionId)).broadcastMode;
    assert.equal(beforeMode, prior === "slate" ? "hold" : "manual");
    const before = (await f.receipt(f.args.sessionId)).committedIntent;
    const auto = await f.owner.mutation(api.events.queueEventMediaCommand, {
      currentSlug: f.event.slug,
      type: "set_automatic_mode",
      idempotencyKey: "auto",
    });
    await f.begin(auto.commandId);
    const row = await f.receipt(auto.commandId);
    assert.equal(row.controlTarget.kind, "slate");
    const result = await f.t.mutation(worker("acknowledgeCommand"), {
      ...f.args,
      commandId: auto.commandId,
      sequence: row.sequence,
      outcome: "failed",
      failureReason: "source_unavailable",
    });
    assert.equal(result.kind, "failed");
    assert.deepEqual(
      (await f.receipt(f.args.sessionId)).committedIntent,
      before,
    );
    assert.equal((await f.receipt(f.args.sessionId)).broadcastMode, beforeMode);
  });
it("promoting takeover keeps phase, original expiry and committed target after timeout", async () => {
  const f = await controlFixture();
  const c = await f.take();
  await f.begin(c.commandId);
  await f.promote(c.commandId);
  const original = await f.receipt(c.commandId);
  await f.t.run((ctx) => ctx.db.patch(f.args.sessionId, { leaseExpiresAt: 0 }));
  const next = { ...f.args, workerId: "new" };
  const lease = await f.t.mutation(worker("acquireSession"), next);
  await f.t.mutation(worker("beginPreparation"), {
    ...next,
    epoch: lease.epoch,
    commandId: c.commandId,
    sequence: original.sequence,
  });
  assert.equal((await f.receipt(c.commandId)).controlPhase, "promoting");
  assert.equal(
    (await f.receipt(c.commandId)).preparationExpiresAt,
    original.preparationExpiresAt,
  );
  await assert.rejects(
    f.owner.mutation(cancelRef, {
      currentSlug: f.event.slug,
      commandId: c.commandId,
      idempotencyKey: "cancel",
    }),
    /preparing/,
  );
  await f.t.run((ctx) =>
    ctx.db.patch(c.commandId, { preparationExpiresAt: 0 }),
  );
  assert.deepEqual(
    await f.t.mutation(worker("promoteOperation"), {
      ...next,
      epoch: lease.epoch,
      commandId: c.commandId,
      sequence: original.sequence,
      target: original.controlTarget,
    }),
    { kind: "failed", reason: "expired" },
  );
  assert.equal(
    (await f.receipt(f.args.sessionId)).committedIntent.kind,
    "manual",
  );
  assert.deepEqual(await f.ack(c.commandId), {
    kind: "fenced",
    reason: "lease",
  });
});
