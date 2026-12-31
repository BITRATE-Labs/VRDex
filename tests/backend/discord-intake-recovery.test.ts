import assert from "node:assert/strict";
import { beforeEach, it } from "node:test";
import { internal } from "../../convex/_generated/api";
import { AUTHOR_A, AUTHOR_B, message, record, seedDiscordIntake } from "./helpers/discord-intake";

const start = Date.UTC(2026, 10, 2, 14);
const midnight = Date.UTC(2026, 10, 3);
const hour = 3_600_000;
const id = (at: number, offset = 0) => String(((BigInt(at) - 1420070400000n) << 22n) + BigInt(offset));

beforeEach(test => test.mock.timers.enable({ apis: ["Date", "setTimeout"], now: start }));

async function nearLimit(used = 20) {
  const { t, connectorId } = await seedDiscordIntake();
  await t.run(async ctx => {
    for (let i = 0; i < used; i++) {
      await ctx.db.insert("discordIntakeRuns", {
        connectorId, authorId: AUTHOR_B, triggerMessageIds: [], state: "done",
        startedAt: start - hour + i, createdAt: start - hour + i,
      });
    }
  });
  const queued = () => t.run(async ctx => (await ctx.db.query("discordIntakeRuns").collect())
    .filter(row => row.state === "pending"));
  const cursor = async () => (await t.query(internal.discordIntake.listChannelConnectors, {}))[0]?.readAfter;
  return { t, connectorId, queued, cursor };
}

it("keeps acknowledged batches queued and recovers posts from the daily pause after midnight", async test => {
  const { t, connectorId, queued, cursor } = await nearLimit();
  const first = id(start), second = id(start, 1);
  await record(t, "create", message(first, { content: "Friday" }));
  await record(t, "create", message(second, { authorId: AUTHOR_B }));
  assert.equal(await t.mutation(internal.discordIntake.checkpointHistory, {
    connectorId, after: (await cursor())!, through: second,
  }), true);
  const before = await queued();
  assert.equal(before.length, 2);
  for (const row of before) {
    assert.deepEqual(await t.mutation(internal.discordIntake.claimRun, { runId: row._id }),
      { kind: "skip", reason: "binding_cap" });
  }
  assert.equal(await cursor(), undefined);
  const paused = await queued();
  assert.deepEqual(paused.map(row => row._id), before.map(row => row._id));
  for (const row of paused) {
    assert.equal(row.startedAt, undefined);
    const job = await t.run(ctx => ctx.db.system.get(row.scheduledFunctionId!));
    assert.equal(job!.scheduledTime, midnight + 120_000);
  }
  test.mock.timers.setTime(start + hour);
  const missed = message(id(Date.now()), { content: "Saturday" });
  assert.deepEqual(await record(t, "create", missed), { recorded: 0 });
  test.mock.timers.setTime(midnight);
  await t.mutation(internal.discordIntake.resumeConnector, { connectorId });
  assert.equal(await cursor(), second);
  assert.deepEqual(await record(t, "create", missed), { recorded: 1 });
  assert.deepEqual(await record(t, "create", missed), { recorded: 0 });
  const [ari] = (await queued()).filter(run => run.authorId === AUTHOR_A);
  assert.deepEqual(ari.triggerMessageIds, [first, missed.messageId]);
  const claim = await t.mutation(internal.discordIntake.claimRun, { runId: ari._id });
  assert.equal(claim.kind, "run");
  assert.match(claim.modelText, /Friday/);
  assert.doesNotMatch(claim.modelText, /Saturday/);
  assert.deepEqual((await queued()).find(run => run.authorId === AUTHOR_A)?.triggerMessageIds, [missed.messageId]);
});

it("pins the original legacy activation across a daily pause before the first checkpoint", async test => {
  const { t, connectorId, queued, cursor } = await nearLimit();
  await t.run(ctx => ctx.db.patch(connectorId, { discordImportFrom: undefined, updatedAt: start - hour }));
  const activation = await cursor();
  assert.ok(activation);
  await record(t, "create", message(id(start)));
  await t.mutation(internal.discordIntake.claimRun, { runId: (await queued())[0]._id });
  test.mock.timers.setTime(midnight);
  await t.mutation(internal.discordIntake.resumeConnector, { connectorId });
  assert.equal(await cursor(), activation);
});

it("retains an in-flight batch if another author reaches the cap before the draft write", async () => {
  const { t, queued } = await nearLimit(19);
  await record(t, "create", message(id(start)));
  const runId = (await queued())[0]._id;
  assert.equal((await t.mutation(internal.discordIntake.claimRun, { runId })).kind, "run");
  await record(t, "create", message(id(start, 1), { authorId: AUTHOR_B }));
  await t.mutation(internal.discordIntake.claimRun, { runId: (await queued())[0]._id });
  assert.equal(await t.mutation(internal.discordIntake.saveRunDraft, {
    runId, sourceText: "Friday", sourceUrl: "https://discord.com/channels/x",
  }), null);
  assert.equal(await t.run(ctx => ctx.db.query("eventIntakeDrafts").first()), null);
  assert.deepEqual((await queued()).find(row => row.authorId === AUTHOR_A)?.triggerMessageIds, [id(start)]);
});

it("leaves an import switched off by staff closed at the daily reset", async test => {
  const { t, connectorId, queued, cursor } = await nearLimit();
  await record(t, "create", message(id(start)));
  const runId = (await queued())[0]._id;
  await t.mutation(internal.discordIntake.claimRun, { runId });
  await t.run(ctx => ctx.db.patch(connectorId, { direction: "off" }));
  test.mock.timers.setTime(midnight);
  await t.mutation(internal.discordIntake.resumeConnector, { connectorId });
  assert.equal(await cursor(), undefined);
  assert.equal((await t.run(ctx => ctx.db.get(connectorId)))!.state, "paused");
  assert.deepEqual(await t.mutation(internal.discordIntake.claimRun, { runId }),
    { kind: "skip", reason: "connector_inactive" });
  assert.deepEqual(await queued(), []);
});

it("ages unseen deletes from receipt and leaves source records and fresh markers alone", async test => {
  const { t, connectorId } = await seedDiscordIntake();
  const known = id(start - hour), unseen = id(start - hour, 1), fresh = id(start + hour);
  await record(t, "create", message(known, { createdAt: start - hour }));
  for (const messageId of [known, unseen]) await record(t, "delete", { messageId });
  await t.run(ctx => ctx.db.patch(connectorId, { discordReadThrough: unseen }));
  const ids = async () => (await t.run(ctx => ctx.db.query("discordIntakeMessages").collect()))
    .map(row => row.messageId).sort();
  test.mock.timers.setTime(start + hour);
  await record(t, "delete", { messageId: fresh });
  test.mock.timers.setTime(start + 6 * hour - 1);
  await t.mutation(internal.discordIntake.sweepStalledRuns, {});
  assert.deepEqual(await ids(), [known, unseen, fresh]);
  test.mock.timers.setTime(start + 6 * hour);
  await t.mutation(internal.discordIntake.sweepStalledRuns, {});
  assert.deepEqual(await ids(), [known, fresh]);
  assert.deepEqual(await record(t, "create", message(unseen)), { recorded: 0 });
  assert.deepEqual(await record(t, "create", message(fresh)), { recorded: 0 });
  test.mock.timers.setTime(start + 7 * hour);
  await t.mutation(internal.discordIntake.sweepStalledRuns, {});
  assert.deepEqual(await ids(), [known]);
});

it("bounds cleanup across sweeps even if the channel never checkpoints another page", async test => {
  const { t } = await seedDiscordIntake();
  for (let i = 0; i < 101; i++) await record(t, "delete", { messageId: id(start, i) });
  test.mock.timers.setTime(start + 6 * hour);
  const remaining = async () => (await t.run(ctx => ctx.db.query("discordIntakeMessages").collect())).length;
  assert.equal(await remaining(), 101);
  await t.mutation(internal.discordIntake.sweepStalledRuns, {});
  assert.equal(await remaining(), 1);
  await t.mutation(internal.discordIntake.sweepStalledRuns, {});
  assert.equal(await remaining(), 0);
  assert.equal(await t.run(ctx => ctx.db.query("discordIntakeRuns").first()), null);
});
