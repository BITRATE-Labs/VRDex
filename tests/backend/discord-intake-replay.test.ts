import assert from "node:assert/strict";
import { beforeEach, it } from "node:test";
import { M1, message, record, seedDiscordIntake } from "./helpers/discord-intake";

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
