import assert from "node:assert/strict";
import { beforeEach, it, type TestContext } from "node:test";
import { createConnectorCache } from "../../apps/discord-gateway/src/connectorCache";
import { fetchConnectors, relayBulkDelete, relayConnected } from "../../apps/discord-gateway/src/relay";
import { api, internal } from "../../convex/_generated/api";
import { clerkTestIdentity, newClerkUserId } from "./_clerkTestIdentity";
import { grantCommunityRole } from "./_eventConnectorFixture";
import { AUTHOR_A, AUTHOR_B, CHANNEL, GUILD, SECRET, message, record, seedDiscordIntake } from "./helpers/discord-intake";

const start = Date.UTC(2026, 10, 2, 14);
const midnight = Date.UTC(2026, 10, 3);
const hour = 3_600_000;
const id = (at: number, offset = 0) => String(((BigInt(at) - 1420070400000n) << 22n) + BigInt(offset));

beforeEach(test => test.mock.timers.enable({ apis: ["Date", "setTimeout"], now: start }));

async function nearLimit(used = 20, mode: "hold" | "autopublish" = "hold") {
  const { t, connectorId, clerkUserId, communityProfileId, authorityUserId } = await seedDiscordIntake({ mode });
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
  return { t, connectorId, clerkUserId, communityProfileId, authorityUserId, queued, cursor };
}

function gateway(test: TestContext, t: Awaited<ReturnType<typeof nearLimit>>["t"]) {
  const local = "https://gateway.invalid";
  const prior = { CONVEX_SITE_URL: process.env.CONVEX_SITE_URL, DISCORD_INTAKE_SECRET: process.env.DISCORD_INTAKE_SECRET };
  Object.assign(process.env, { CONVEX_SITE_URL: local, DISCORD_INTAKE_SECRET: SECRET });
  test.after(() => {
    for (const [key, value] of Object.entries(prior)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  test.mock.method(globalThis, "fetch", (url: string | URL, init?: RequestInit) => {
    const destination = new URL(String(url));
    assert.equal(destination.origin, local);
    return t.fetch(destination.pathname + destination.search, init);
  });
  return createConnectorCache({ fetchConnectors });
}

for (const action of ["update", "delete"] as const) {
  it(`honors a gateway ${action} behind the acknowledged cursor during a daily pause`, async test => {
    const { t, connectorId, queued, cursor } = await nearLimit(20, "autopublish");
    const cache = gateway(test, t);
    const post = message(id(start), { content: "Friday at 9" });
    const target = { id: post.messageId, guildId: GUILD, channelId: CHANNEL };
    await record(t, "create", post);
    assert.equal(await t.mutation(internal.discordIntake.checkpointHistory, {
      connectorId, after: (await cursor())!, through: post.messageId,
    }), true);
    const runId = (await queued())[0]._id;
    const claim = () => t.mutation(internal.discordIntake.claimRun, { runId });
    assert.deepEqual(await claim(), { kind: "skip", reason: "binding_cap" });
    const deferred = await queued();
    test.mock.timers.setTime(start + hour);
    assert.deepEqual(await fetchConnectors(), [], "the full history sweep stays paused");
    assert.equal((await cache.get(target))[0]?.state, "paused");
    const revision = { ...post, editedAt: Date.now(), content: "Saturday at 10" };
    if (action === "delete") await relayBulkDelete(cache.get, [target]);
    else await relayConnected(cache.get, action, target, () => revision);
    assert.deepEqual(await queued(), deferred, "the accepted batch keeps its original reset job");
    test.mock.timers.setTime(midnight);
    await t.mutation(internal.discordIntake.resumeConnector, { connectorId });
    assert.equal(await cursor(), post.messageId);
    const result = await claim();
    if (action === "delete") {
      assert.deepEqual(result, { kind: "skip", reason: "trigger_deleted" });
      assert.equal(await t.run(ctx => ctx.db.query("events").first()), null);
      assert.equal(await t.run(ctx => ctx.db.query("eventIntakeDrafts").first()), null);
    } else {
      assert.equal(result.kind, "run");
      assert.match(result.modelText, /Saturday at 10/);
      assert.doesNotMatch(result.modelText, /Friday at 9/);
    }
  });
}

it("defers corrections to previously processed posts without taking new content during the pause", async test => {
  const { t, connectorId, queued } = await nearLimit(19);
  const first = message(id(start)), second = message(id(start, 1));
  await record(t, "create", first);
  await record(t, "create", second);
  const completed = (await queued())[0]._id;
  assert.equal((await t.mutation(internal.discordIntake.claimRun, { runId: completed })).kind, "run");
  await t.run(ctx => ctx.db.patch(completed, { state: "done", finishedAt: start }));
  await record(t, "create", message(id(start, 2), { authorId: AUTHOR_B }));
  assert.deepEqual(await t.mutation(internal.discordIntake.claimRun, { runId: (await queued())[0]._id }),
    { kind: "skip", reason: "binding_cap" });
  test.mock.timers.setTime(start + hour);
  const unseen = message(id(Date.now()), { editedAt: Date.now() });
  for (const action of ["create", "update"] as const)
    assert.deepEqual(await record(t, action, unseen), { recorded: 0 });
  assert.equal((await t.run(ctx => ctx.db.query("discordIntakeMessages").collect())).length, 3);
  const edit = { ...first, content: "New time", editedAt: Date.now() };
  assert.deepEqual(await record(t, "update", edit), { recorded: 1 });
  const authorRun = async () => (await queued()).find(run => run.authorId === AUTHOR_A)!;
  const pending = await authorRun();
  assert.equal(pending.startedAt, undefined);
  const job = await t.run(ctx => ctx.db.system.get(pending.scheduledFunctionId!));
  assert.equal(job?.scheduledTime, midnight + 120_000);
  assert.deepEqual(await record(t, "update", { ...edit, content: "Stale", editedAt: Date.now() - 1 }), { recorded: 0 });
  assert.deepEqual(await record(t, "delete", second), { recorded: 1 });
  assert.deepEqual(await record(t, "delete", second), { recorded: 0 });
  assert.deepEqual(await authorRun(), { ...pending, triggerMessageIds: [first.messageId, second.messageId] });
  test.mock.timers.setTime(midnight);
  await t.mutation(internal.discordIntake.resumeConnector, { connectorId });
  const claim = await t.mutation(internal.discordIntake.claimRun, { runId: pending._id });
  assert.equal(claim.kind, "run");
  assert.match(claim.modelText, /New time/);
  assert.doesNotMatch(claim.modelText, /Stale/);
});

it("rechecks a cached daily pause before storing a correction or deletion", async test => {
  const { t, connectorId, queued } = await nearLimit();
  const cache = gateway(test, t);
  const post = message(id(start));
  const target = { id: post.messageId, guildId: GUILD, channelId: CHANNEL };
  await record(t, "create", post);
  await t.mutation(internal.discordIntake.claimRun, { runId: (await queued())[0]._id });
  assert.equal((await cache.get(target))[0]?.revisionsOnly, true);
  const original = await t.run(ctx => ctx.db.query("discordIntakeMessages").unique());
  for (const change of [
    { state: "paused", direction: "import", lastError: "authority_lost" },
    { state: "paused", direction: "off", lastError: "binding_cap" },
    { state: "removed", direction: "import", lastError: "binding_cap" },
  ] as const) {
    await t.run(ctx => ctx.db.patch(connectorId, change));
    await relayConnected(cache.get, "update", target, () => ({ ...post, content: "Stale edit", editedAt: Date.now() }));
    await relayBulkDelete(cache.get, [target]);
    assert.deepEqual(await t.run(ctx => ctx.db.query("discordIntakeMessages").unique()), original);
  }
});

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

it("a staff Resume during the daily pause keeps the acknowledged queue and cannot bypass the cap", async test => {
  const { t, connectorId, communityProfileId, authorityUserId, queued, cursor } = await nearLimit();
  const other = newClerkUserId();
  await t.run(async ctx => {
    await ctx.db.insert("users", { clerkUserId: other });
    await grantCommunityRole(ctx.db, communityProfileId, other, "second-manager", ["manage_integrations"]);
  });
  const manager = t.withIdentity(clerkTestIdentity(other));
  const through = id(start);
  await record(t, "create", message(through, { content: "Friday" }));
  assert.equal(await t.mutation(internal.discordIntake.checkpointHistory, {
    connectorId, after: (await cursor())!, through,
  }), true);
  const runId = (await queued())[0]._id;
  const claim = () => t.mutation(internal.discordIntake.claimRun, { runId });
  const capped = { kind: "skip", reason: "binding_cap" };
  assert.deepEqual(await claim(), capped);
  for (const offset of [1, 2]) {
    test.mock.timers.setTime(start + offset * hour);
    await manager.mutation(api.eventConnectors.update, { connectorId, state: "active" });
    assert.equal(await cursor(), through);
    assert.equal((await t.run(ctx => ctx.db.get(connectorId)))?.authorityUserId, authorityUserId);
    assert.deepEqual(await claim(), capped);
  }
  test.mock.timers.setTime(midnight);
  await t.mutation(internal.discordIntake.resumeConnector, { connectorId });
  const next = await claim();
  assert.equal(next.kind, "run");
  assert.match(next.modelText, /Friday/);
});

it("a real Off interval resets history even when staff switch off during a cap pause", async test => {
  const { t, connectorId, clerkUserId, queued, cursor } = await nearLimit();
  const manager = t.withIdentity(clerkTestIdentity(clerkUserId));
  await record(t, "create", message(id(start)));
  const runId = (await queued())[0]._id;
  await t.mutation(internal.discordIntake.claimRun, { runId });
  await manager.mutation(api.eventConnectors.update, { connectorId, direction: "off" });
  test.mock.timers.setTime(midnight);
  await manager.mutation(api.eventConnectors.update, { connectorId, direction: "import", state: "active" });
  assert.equal(await cursor(), id(midnight, -1));
  assert.deepEqual(await t.mutation(internal.discordIntake.claimRun, { runId }),
    { kind: "skip", reason: "superseded" });
});

it("pins the original legacy activation across a daily pause before the first checkpoint", async test => {
  const { t, connectorId, queued, cursor } = await nearLimit();
  await t.run(ctx => ctx.db.patch(connectorId, { discordImportFrom: undefined, updatedAt: start - hour }));
  assert.equal(await cursor(), undefined);
  await record(t, "create", message(id(start)));
  const activation = await cursor();
  assert.equal(activation, id(start - hour, -1));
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

it("a live clear that beats history prevents an older snapshot from publishing", async test => {
  const { t } = await seedDiscordIntake({ mode: "autopublish" });
  const post = message(id(start - hour), { createdAt: start - hour, content: "Cancelled Friday announcement" });
  const clear = { ...post, editedAt: start, content: "" };
  assert.deepEqual(await record(t, "update", clear), { recorded: 0 });
  assert.deepEqual(await record(t, "create", post), { recorded: 0 });
  assert.deepEqual(await record(t, "update", { ...post, editedAt: start - 1 }), { recorded: 0 });
  assert.equal(await t.run(ctx => ctx.db.query("discordIntakeRuns").first()), null);
  test.mock.timers.setTime(start + 1);
  const latest = { ...post, editedAt: start + 1, content: "Saturday instead" };
  assert.deepEqual(await record(t, "update", latest), { recorded: 1 });
  const run = await t.run(ctx => ctx.db.query("discordIntakeRuns").unique());
  const claim = await t.mutation(internal.discordIntake.claimRun, { runId: run!._id });
  assert.equal(claim.kind, "run");
  if (claim.kind === "run") assert.deepEqual(claim.timeSources.map(source => source.text), [latest.content]);
});

it("expires anonymous clears from the latest receipt and never queues a subsequent delete", async test => {
  const { t } = await seedDiscordIntake();
  const posts = [0, 1, 2].map(offset => message(id(start, offset), { createdAt: start, content: "", editedAt: start }));
  for (const post of posts) await record(t, "update", post);
  const markers = () => t.run(ctx => ctx.db.query("discordIntakeMessages").collect());
  assert.equal((await markers()).length, 3);
  assert.ok((await markers()).every(row => !row.authorId && !row.authorDisplayName && !row.content && !row.attachments.length));
  test.mock.timers.setTime(start + hour);
  await record(t, "update", { ...posts[1], editedAt: start + 1, content: "  " });
  await record(t, "delete", { messageId: posts[2].messageId });
  await record(t, "update", { ...posts[2], content: "withdrawn", editedAt: start + hour });
  test.mock.timers.setTime(start + 6 * hour);
  await t.mutation(internal.discordIntake.sweepStalledRuns, {});
  assert.deepEqual((await markers()).map(row => row.messageId).sort(), [posts[1].messageId, posts[2].messageId]);
  test.mock.timers.setTime(start + 7 * hour);
  await t.mutation(internal.discordIntake.sweepStalledRuns, {});
  assert.deepEqual(await markers(), []);
  assert.equal(await t.run(ctx => ctx.db.query("discordIntakeRuns").first()), null);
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
