import assert from "node:assert/strict";
import { beforeEach, it } from "node:test";
import { internal } from "../../convex/_generated/api";
import { M1, M2, message, record, seedDiscordIntake } from "./helpers/discord-intake";

beforeEach(test => test.mock.timers.enable({ apis: ["setTimeout"] }));

it("keeps the newest edit when a live update beats startup history, including a repeated edit timestamp", async () => {
  const { t } = await seedDiscordIntake();
  const createdAt = Date.now() - 3_000, editedAt = createdAt + 2_000;
  const post = message(M1, { content: "Friday", createdAt });
  const edit = { ...post, content: "Saturday", editedAt };
  await record(t, "update", edit);
  const snapshot = () => t.run(async ({ db }) => ({
    message: await db.query("discordIntakeMessages").unique(),
    run: await db.query("discordIntakeRuns").unique(),
  }));
  const expected = await snapshot();
  for (const payload of [post, { ...post, editedAt: editedAt - 1 }, { ...post, editedAt }, edit]) {
    assert.deepEqual(await record(t, "create", payload), { recorded: 0 });
  }
  assert.deepEqual(await record(t, "update", { ...post, editedAt: editedAt - 1 }), { recorded: 0 });
  assert.deepEqual(await snapshot(), expected);
  assert.deepEqual(await record(t, "create", { ...post, content: "Sunday", editedAt: editedAt + 1 }), { recorded: 1 });
  assert.equal((await snapshot()).message!.content, "Sunday");
});

it("tracks a later unchanged revision without extending the debounce or accepting intermediate edits", async () => {
  const { t } = await seedDiscordIntake();
  const createdAt = Date.now() - 3_000;
  const post = message(M1, { createdAt, content: "Friday" });
  await record(t, "create", post);
  const scheduled = () => t.run(ctx => ctx.db.system.query("_scheduled_functions").collect());
  const jobs = await scheduled();
  await record(t, "update", { ...post, editedAt: createdAt + 2_000 });
  await record(t, "update", { ...post, content: "Saturday", editedAt: createdAt + 1_000 });
  assert.deepEqual(await scheduled(), jobs);
  assert.equal((await t.run(ctx => ctx.db.query("discordIntakeMessages").unique()))!.content, "Friday");
});

it("never lets a history create replace an unversioned gateway update", async () => {
  const { t } = await seedDiscordIntake();
  const post = message(M1);
  await record(t, "update", { ...post, content: "Corrected" });
  assert.deepEqual(await record(t, "create", post), { recorded: 0 });
  assert.equal((await t.run(ctx => ctx.db.query("discordIntakeMessages").unique()))!.content, "Corrected");
});

it("ignores delayed relays while import is off, and only a fresh edit can revive a prior activation's post", async () => {
  const { t, connectorId } = await seedDiscordIntake();
  const now = Date.now();
  const post = message(M1, { createdAt: now - 10_000, content: "Before" });
  await record(t, "create", post);
  await t.run(ctx => ctx.db.patch(connectorId, { direction: "off" }));
  const old = { ...post, content: "While off", editedAt: now - 5_000 };
  assert.deepEqual(await record(t, "update", old), { recorded: 0 });
  await t.run(ctx => ctx.db.patch(connectorId, { direction: "import", discordImportFrom: now }));
  assert.deepEqual(await record(t, "create", old), { recorded: 0 });
  const row = () => t.run(ctx => ctx.db.query("discordIntakeMessages").unique());
  assert.equal((await row())!.content, "Before");
  assert.deepEqual(await record(t, "update", { ...post, content: "After", editedAt: now }), { recorded: 1 });
  assert.equal((await row())!.content, "After");
});

it("remembers an in-scope delete that beats the create and never schedules the deleted post", async () => {
  const { t, connectorId } = await seedDiscordIntake();
  const createdAt = Date.now() - 1_000;
  const snowflake = (at: number) => String((BigInt(at) - 1420070400000n) << 22n);
  const id = snowflake(createdAt);
  await t.run(ctx => ctx.db.patch(connectorId, { discordImportFrom: createdAt }));
  await record(t, "delete", { messageId: snowflake(createdAt - 1) });
  await record(t, "delete", { messageId: id });
  await record(t, "delete", { messageId: id });
  await record(t, "create", message(id, { createdAt }));
  await record(t, "update", message(id, { createdAt, editedAt: Date.now() }));
  const row = await t.run(ctx => ctx.db.query("discordIntakeMessages").unique());
  assert.equal(row?.messageId, id);
  assert.ok(row.deletedAt);
  assert.equal(row.content, "");
  assert.deepEqual(row.attachments, []);
  assert.deepEqual(await t.run(ctx => ctx.db.query("discordIntakeRuns").collect()), []);
});

it("only keeps unseen deletes ahead of the history cursor, including within the same millisecond", async () => {
  const { t, connectorId } = await seedDiscordIntake();
  const createdAt = Date.now() - 1_000;
  const id = (offset: bigint) => String(((BigInt(createdAt) - 1420070400000n) << 22n) + offset);
  await record(t, "create", message(id(0n), { createdAt }));
  await t.run(ctx => ctx.db.patch(connectorId, { discordReadThrough: id(2n) }));
  for (const offset of [0n, 1n, 2n, 3n]) await record(t, "delete", { messageId: id(offset) });
  assert.deepEqual(await record(t, "create", message(id(1n), { createdAt })), { recorded: 0 });
  assert.deepEqual(await record(t, "create", message(id(3n), { createdAt })), { recorded: 0 });
  const rows = await t.run(ctx => ctx.db.query("discordIntakeMessages").collect());
  assert.deepEqual(rows.map(row => row.messageId).sort(), [id(0n), id(3n)]);
  assert.ok(rows.every(row => row.deletedAt !== undefined && !row.content && !row.attachments.length));
  const run = await t.run(ctx => ctx.db.query("discordIntakeRuns").unique());
  assert.deepEqual(run?.triggerMessageIds, [id(0n)]);
});

it("accepts a live edit that adds text to a skipped post on a completed page", async () => {
  const { t, connectorId } = await seedDiscordIntake();
  const createdAt = Date.now() - 1_000;
  const id = String((BigInt(createdAt) - 1420070400000n) << 22n);
  await t.run(ctx => ctx.db.patch(connectorId, { discordReadThrough: id }));
  const edit = message(id, { createdAt, content: "Doors at 22:00", editedAt: Date.now() });
  assert.deepEqual(await record(t, "update", edit), { recorded: 1 });
  assert.deepEqual(await record(t, "create", edit), { recorded: 0 });
  assert.equal((await t.run(ctx => ctx.db.query("discordIntakeMessages").unique()))?.content, edit.content);
});

it("ignores unseen empty revisions without delaying an author's pending announcement", async () => {
  const { t, connectorId } = await seedDiscordIntake();
  const now = Date.now();
  await record(t, "create", message(M1, { createdAt: now - 3_000 }));
  const snapshot = () => t.run(async ({ db }) => ({
    messages: await db.query("discordIntakeMessages").collect(),
    run: await db.query("discordIntakeRuns").unique(),
    jobs: await db.system.query("_scheduled_functions").collect(),
  }));
  const pending = await snapshot();
  assert.deepEqual(pending.run?.triggerMessageIds, [M1]);
  const empty = message(M2, { createdAt: now - 2_000, editedAt: now - 1_000, content: "  " });
  const rejected = { url: "https://example.org/flyer.png", contentType: "image/png", byteLength: 123 };
  assert.deepEqual(await record(t, "create", empty), { recorded: 0 });
  assert.deepEqual(await record(t, "create", { ...empty, attachments: [rejected] }), { recorded: 0 });
  await t.run(ctx => ctx.db.patch(connectorId, { discordReadThrough: M2 }));
  assert.deepEqual(await record(t, "update", empty), { recorded: 0 });
  assert.deepEqual(await snapshot(), pending);
  assert.deepEqual(await record(t, "update", { ...empty, editedAt: now, content: "New flyer" }), { recorded: 1 });
  assert.deepEqual((await snapshot()).run?.triggerMessageIds, [M1, M2]);
});

it("excludes a known post cleared by history from the next announcement's evidence", async () => {
  const { t } = await seedDiscordIntake();
  const now = Date.now();
  const post = message(M2, { createdAt: now - 2_000 });
  await record(t, "create", message(M1, { createdAt: now - 3_000 }));
  await record(t, "create", post);
  assert.deepEqual(await record(t, "create", { ...post, content: "", editedAt: now }), { recorded: 1 });
  const run = await t.run(ctx => ctx.db.query("discordIntakeRuns").unique());
  const claim = await t.mutation(internal.discordIntake.claimRun, { runId: run!._id });
  assert.equal(claim.kind, "run");
  if (claim.kind === "run") {
    assert.ok(claim.sourceUrl.endsWith("/" + M1));
    assert.equal(claim.modelText.includes(M2), false);
    assert.deepEqual(claim.timeSources.map(source => source.id), [M1]);
  }
});

it("clears a blanked post without consuming an extraction and accepts a later image-only edit", async () => {
  const { t } = await seedDiscordIntake();
  const now = Date.now();
  const post = message(M1, { createdAt: now - 3_000 });
  await record(t, "create", post);
  await record(t, "update", { ...post, content: "  ", editedAt: now - 2_000 });
  const runId = (await t.run(ctx => ctx.db.query("discordIntakeRuns").unique()))!._id;
  assert.deepEqual(await t.mutation(internal.discordIntake.claimRun, { runId }), { kind: "skip", reason: "trigger_empty" });
  assert.equal((await t.run(ctx => ctx.db.get(runId)))?.startedAt, undefined);
  assert.deepEqual(await record(t, "create", post), { recorded: 0 });
  const image = { url: "https://cdn.discordapp.com/attachments/1/2/flyer.png", contentType: "image/png", byteLength: 123 };
  await record(t, "update", { ...post, content: "", editedAt: now, attachments: [image] });
  const next = await t.run(ctx => ctx.db.query("discordIntakeRuns").filter(q => q.eq(q.field("state"), "pending")).unique());
  const claim = await t.mutation(internal.discordIntake.claimRun, { runId: next!._id });
  assert.equal(claim.kind, "run");
  if (claim.kind === "run") assert.deepEqual(claim.posters, [image]);
});
