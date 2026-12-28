import assert from "node:assert/strict";
import { it } from "node:test";
import { makeFunctionReference } from "convex/server";
import { api } from "../../convex/_generated/api";
import { controlFixture, projectedControlFixture, worker } from "./_eventBroadcastControlFixture";

const migrationRef = makeFunctionReference<"mutation">(
  "eventMediaControlMigration:backfill",
);
for (const status of [
  "scheduled",
  "starting",
  "live",
  "hold",
  "fallback",
  "stopping",
] as const)
  it(`migration rejects ${status} sessions even without active pointer`, async () => {
    const f = await controlFixture();
    await f.t.run(async ({ db }) => {
      await db.patch(f.args.sessionId, { status });
      await db.patch(f.output.programId, { activeSessionId: undefined });
    });
    await assert.rejects(
      f.t.mutation(migrationRef, { batchSize: 1 }),
      /no open sessions/,
    );
  });
it("migration is bounded, idempotent, preserves disabled/internal rows and normalizes known manual only", async () => {
  const f = await controlFixture();
  await f.t.run(async ({ db }) => {
    await db.patch(f.args.sessionId, {
      status: "ended",
      committedIntent: undefined,
      broadcastMode: "manual",
      currentSourceId: f.sourceId,
    });
    await db.patch(f.sourceId, { input: undefined, revision: undefined });
  });
  const step = { phase: "eventMediaSessions", batchSize: 1 };
  assert.equal((await f.t.mutation(migrationRef, step)).processed, 1);
  assert.equal(
    (await f.receipt(f.args.sessionId)).committedIntent.kind,
    "manual",
  );
  const before = await f.receipt(f.args.sessionId);
  await f.t.mutation(migrationRef, step);
  assert.deepEqual(await f.receipt(f.args.sessionId), before);
  await assert.rejects(
    f.t.mutation(migrationRef, { batchSize: 101 }),
    /between/,
  );
  const old = await f.t.run(async ({ db }) => {
    await db.patch(f.sourceId, { state: "disabled" });
    await db.patch(f.args.sessionId, { committedIntent: undefined });
    const internal = await db.insert("eventMediaSources", {
      programId: f.output.programId,
      eventId: f.event.eventId,
      key: "internal",
      position: 2,
      type: "rtmp_source",
      purpose: "program",
      state: "ready",
      label: "Internal",
      publicUrl: "rtmp://operator.example/live",
      createdAt: 1,
      updatedAt: 1,
    });
    const command = await db.insert("eventMediaCommands", {
      programId: f.output.programId,
      eventId: f.event.eventId,
      commandType: "switch_source",
      status: "claimed",
      sequence: 77,
      targetSourceId: f.sourceId,
      publicFallbackLinks: [],
      actorSurface: "worker",
      createdAt: 1,
      updatedAt: 1,
    });
    return { internal, command };
  });
  await f.t.mutation(migrationRef, {
    phase: "eventMediaSources",
    batchSize: 100,
  });
  assert.equal((await f.receipt(f.sourceId)).state, "disabled");
  assert.equal((await f.receipt(old.internal)).input, undefined);
  await f.t.mutation(migrationRef, step);
  assert.equal(
    (await f.receipt(f.args.sessionId)).committedIntent.kind,
    "slate",
  );
  await f.t.mutation(migrationRef, { phase: "eventMediaCommands" });
  const command = await f.receipt(old.command);
  assert.equal(command.status, "cancelled");
  assert.equal(command.sequence, 77);
  await f.t.mutation(migrationRef, { phase: "eventMediaCommands" });
  assert.deepEqual(await f.receipt(old.command), command);
});

it("migration rejects legacy failed tasks without confirmed stop", async () => {
  const f = await controlFixture();
  await f.t.run((ctx) =>
    ctx.db.patch(f.args.sessionId, {
      status: "ended",
      workerTaskId: "legacy-task",
      workerTaskStatus: "failed",
    }),
  );
  await assert.rejects(f.t.mutation(migrationRef, {}), /stop.*confirmed/i);
});
it("migration allows confirmed task stop even if a later diagnostic says failed", async () => {
  const f = await controlFixture();
  await f.t.run((ctx) =>
    ctx.db.patch(f.args.sessionId, {
      status: "ended",
      workerTaskId: "task",
      workerTaskStatus: "failed",
      dispatchId: "dispatch",
      dispatchStopConfirmedAt: Date.now(),
    }),
  );
  assert.equal(
    (await f.t.mutation(migrationRef, { batchSize: 1 })).processed,
    1,
  );
});
for (const visibility of ["removed", "hidden"] as const)
  it(`migration never revives ${visibility} public profile links or old commands`, async () => {
    const f = await projectedControlFixture();
    await f.t.run(async ({ db }) => {
      await db.patch(
        f.profile.person,
        visibility === "removed"
          ? { outboundLinks: [] }
          : { fieldVisibility: { outboundLinks: "private" } },
      );
      await db.patch(f.args.sessionId, {
        status: "ended",
        committedIntent: undefined,
        broadcastMode: "manual",
        currentSourceId: f.projectedSource.id,
        observedSourceRevision: f.projectedSource.revision,
      });
    });
    const profileBefore = await f.receipt(f.profile.person);
    await f.t.mutation(migrationRef, { phase: "eventMediaSources" });
    await f.t.mutation(migrationRef, { phase: "eventMediaSessions" });
    await f.t.mutation(migrationRef, { phase: "eventMediaCommands" });
    assert.deepEqual(await f.receipt(f.profile.person), profileBefore);
    assert.equal(
      (await f.receipt(f.args.sessionId)).committedIntent.kind,
      "slate",
    );
    assert.equal((await f.receipt(f.operation.commandId)).status, "cancelled");
    const next = await f.owner.mutation(api.events.scheduleEventMediaWorker, {
      currentSlug: f.event.slug,
      startImmediately: true,
    });
    const lease = await f.t.mutation(worker("acquireSession"), {
      ...f.args,
      sessionId: next.sessionId,
      epoch: 0,
    });
    assert.deepEqual(lease.configuration.committedIntent, {
      kind: "automatic",
    });
    assert.equal(
      lease.configuration.sources.some(
        (s: { id: string }) => s.id === f.projectedSource.id,
      ),
      false,
    );
    assert.equal(
      (
        await f.t.mutation(worker("claimCommands"), {
          ...f.args,
          sessionId: next.sessionId,
          epoch: lease.epoch,
        })
      ).commands.some((c: { _id: string }) => c._id === f.operation.commandId),
      false,
    );
  });
