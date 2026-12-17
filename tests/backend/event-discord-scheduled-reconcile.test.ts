import assert from "node:assert/strict";
import { it } from "node:test";
import { convexTest } from "convex-test";
import { internal } from "../../convex/_generated/api";
import type { Doc } from "../../convex/_generated/dataModel";
import {
  DAY,
  EVENT_LINE,
  GUILD,
  LIVE,
  OTHER,
  PATH,
  all,
  applyReconcile,
  discordEvent,
  fakeDiscord,
  heldRows,
  importJob,
  iso,
  linkOf,
  modules,
  patchLink,
  runJob,
  said,
  schema,
  seed,
  weekly,
} from "./_discordScheduledEventFixture";

const pendingOf = async (t: ReturnType<typeof convexTest>, kind: Doc<"eventSyncJobs">["kind"]) => (await all(t, "eventSyncJobs")).filter((job) => job.kind === kind && job.state === "pending");

it("reconcile links matching Discord events without creating anything", async (test) => {
  let s!: Awaited<ReturnType<typeof seed>>;
  const calls = fakeDiscord(test, (call) => (call.method === "GET" && call.path === PATH ? Response.json([
    discordEvent(s.now + 2 * DAY, { name: "AFTERGLOW HARBOR SESSIONS" }),
    discordEvent(s.now + 3 * DAY, { id: OTHER, name: "Harbor Sunrise" }),
    discordEvent(s.now - DAY, { id: "555555555555555555", name: "Last Week", status: 2 }),
  ]) : undefined));
  const t = convexTest({ schema, modules });
  s = await seed(t, [{}, { title: "Second Night", sortTitle: "second night", startAt: Date.now() + 5 * DAY }]);
  assert.equal((await runJob(t, { connectorId: s.connectorId, kind: "reconcile" }))?.state, "done");
  assert.deepEqual(said(calls), [`GET ${PATH}`]);
  assert.equal((await linkOf(t, s.eventIds[0]))?.externalId, LIVE);
  const imports = await pendingOf(t, "import_item");
  assert.deepEqual(imports.map((job) => [job.payload.action, job.payload.event.id]), [["create", OTHER]]);
  // The runner queues these before the reconcile links anything, and the upsert's own list-and-match prevents duplicates.
  assert.deepEqual(new Set((await pendingOf(t, "export_upsert")).map((job) => job.eventId)), new Set(s.eventIds));
  assert.deepEqual(await all(t, "eventIntakeDrafts"), []);
});

it("reconcile queues a series once, however many nights are unmatched, and links the matched night", async () => {
  const t = convexTest({ schema, modules });
  const s = await seed(t, [{}]);
  const start = s.now + 2 * DAY;
  const series = discordEvent(start, { id: OTHER, recurrence_rule: weekly(start) });
  assert.deepEqual(await applyReconcile(t, s.connectorId, [series]), { linked: 1, imports: 1 });
  const link = await linkOf(t, s.eventIds[0]);
  assert.deepEqual([link?.externalId, link?.externalSeriesId], [`${OTHER}:${iso(start).slice(0, 10)}`, OTHER]);
  const imports = await pendingOf(t, "import_item");
  assert.equal(imports.length, 1);
  assert.equal(imports[0].payload.externalIds.length, 8);
  assert.ok(!imports[0].payload.externalIds.includes(link?.externalId));
});

for (const connector of [{ direction: "import", mode: "hold" }, { direction: "import", mode: "autopublish" }, { direction: "bidirectional", mode: "hold" }, { direction: "bidirectional", mode: "autopublish" }] as const) {
  it(`an edited linked night keeps its edit after a reconcile imports a sibling night (${connector.direction}, ${connector.mode})`, async () => {
    const t = convexTest({ schema, modules });
    const start = Date.now() + 2 * DAY;
    const night = `${OTHER}:${iso(start).slice(0, 10)}`;
    const s = await seed(t, [{ startAt: start, link: night, title: "Edited in VRDex", sortTitle: "edited in vrdex" }], connector);
    await patchLink(t, s.eventIds[0], { externalSeriesId: OTHER });
    const series = discordEvent(start, { id: OTHER, recurrence_rule: { ...weekly(start), count: 2 } });
    assert.deepEqual(await applyReconcile(t, s.connectorId, [series]), { linked: 0, imports: 1 });
    const [job] = await pendingOf(t, "import_item");
    await t.action(internal.eventSync.runJob, { jobId: job._id });
    assert.deepEqual([(await t.run((ctx) => ctx.db.get(job._id)))?.lastError], [undefined]);

    const event = await t.run((ctx) => ctx.db.get(s.eventIds[0]));
    assert.deepEqual([event?.title, event?.updatedAt], ["Edited in VRDex", 1]);
    const link = await linkOf(t, s.eventIds[0]);
    assert.deepEqual([link?.draftId, link?.lastImportedAt], [undefined, undefined]);
    const sibling = (await all(t, "eventSyncLinks")).filter((row) => row.externalId !== night);
    assert.equal(sibling.length, 1);
    assert.ok(connector.mode === "hold" ? sibling[0].draftId : sibling[0].eventId);
    if (connector.mode === "hold") assert.equal((await all(t, "eventIntakeDrafts")).length, 1);
  });
}

for (const connector of [{ direction: "import", mode: "hold" }, { direction: "import", mode: "autopublish" }, { direction: "bidirectional", mode: "hold" }, { direction: "bidirectional", mode: "autopublish" }] as const) {
  it(`a status-only series packet leaves an edited night alone (${connector.direction}, ${connector.mode})`, async () => {
    const t = convexTest({ schema, modules });
    const start = Date.now() + 2 * DAY;
    const s = await seed(t, [{ startAt: start }], connector);
    const series = (overrides = {}) => discordEvent(start, { id: OTHER, description: EVENT_LINE, recurrence_rule: { ...weekly(start), count: 1 }, ...overrides });
    await importJob(t, s.connectorId, "create", series());
    assert.ok((await linkOf(t, s.eventIds[0]))?.lastImportedHash);
    const updatedAt = Date.now() - 1;
    await t.run((ctx) => ctx.db.patch(s.eventIds[0], { title: "Edited in VRDex", sortTitle: "edited in vrdex", updatedAt }));
    const receivedAt = Date.now() + 1;
    assert.equal((await importJob(t, s.connectorId, "update", series({ status: 2 }), receivedAt))?.state, "done");
    const event = await t.run((ctx) => ctx.db.get(s.eventIds[0]));
    assert.deepEqual([event?.title, event?.updatedAt], ["Edited in VRDex", updatedAt]);
    assert.deepEqual(await all(t, "eventIntakeDrafts"), []);
    assert.equal((await linkOf(t, s.eventIds[0]))?.externalUpdatedAt, receivedAt);
  });
}

it("a real series edit on Discord still overwrites an edited night, and the walk stores what it read", async () => {
  const t = convexTest({ schema, modules });
  const start = Date.now() + 2 * DAY;
  const s = await seed(t, [{ startAt: start }], { direction: "import", mode: "autopublish" });
  const series = (overrides = {}) => discordEvent(start, { id: OTHER, description: EVENT_LINE, recurrence_rule: { ...weekly(start), count: 1 }, ...overrides });
  await importJob(t, s.connectorId, "create", series());
  const stored = (await linkOf(t, s.eventIds[0]))?.lastImportedHash;
  await t.run((ctx) => ctx.db.patch(s.eventIds[0], { title: "Edited in VRDex", sortTitle: "edited in vrdex" }));
  await importJob(t, s.connectorId, "update", series({ name: "Harbor Sessions Live" }), Date.now() + 1);
  assert.equal((await t.run((ctx) => ctx.db.get(s.eventIds[0])))?.title, "Harbor Sessions Live");
  assert.notEqual((await linkOf(t, s.eventIds[0]))?.lastImportedHash, stored);
});

it("a night held for review stores the hash of the edit its draft took, so an edit back still reaches the draft", async () => {
  const t = convexTest({ schema, modules });
  const s = await seed(t, []);
  const start = s.now + DAY;
  const series = (name: string) => discordEvent(start, { id: OTHER, name, recurrence_rule: { ...weekly(start), count: 1 } });
  await importJob(t, s.connectorId, "create", series("Harbor Sunrise"), 100);
  const [{ lastImportedHash }] = await all(t, "eventSyncLinks");
  assert.ok(lastImportedHash);
  await importJob(t, s.connectorId, "update", series("Harbor Sunset"), 200);
  assert.notEqual((await all(t, "eventSyncLinks"))[0].lastImportedHash, lastImportedHash);
  await importJob(t, s.connectorId, "update", series("Harbor Sunrise"), 300);
  assert.equal((await all(t, "eventSyncLinks"))[0].lastImportedHash, lastImportedHash);
  const [row] = await heldRows(t, s.communityProfileId);
  assert.equal(row.kind === "new" && row.title, "Harbor Sunrise");
});

it("a one-off stores no night hash", async () => {
  const t = convexTest({ schema, modules });
  const s = await seed(t, []);
  await importJob(t, s.connectorId, "create", discordEvent(s.now + DAY, { id: OTHER, name: "Harbor Sunrise" }));
  assert.equal((await all(t, "eventSyncLinks"))[0].lastImportedHash, undefined);
});

it("flags the old nights of a moved series and leaves past nights and every event alone", async () => {
  const t = convexTest({ schema, modules });
  const start = Date.now() + 2 * DAY;
  const moved = start + DAY;
  const dated = (at: number) => `${OTHER}:${iso(at).slice(0, 10)}`;
  const s = await seed(t, [{ startAt: start }]);
  const series = (at: number) => discordEvent(at, { id: OTHER, description: EVENT_LINE, recurrence_rule: weekly(at) });
  const longerId = `${OTHER}0:${iso(start).slice(0, 10)}`;
  await t.run(async (ctx) => {
    for (const externalId of [dated(s.now - 7 * DAY), dated(s.now), longerId]) await ctx.db.insert("eventSyncLinks", { connectorId: s.connectorId, externalId, state: "linked", createdAt: s.now, updatedAt: s.now });
  });
  const receivedAt = Date.now();
  await importJob(t, s.connectorId, "create", series(start), receivedAt);
  const before = await t.run((ctx) => ctx.db.get(s.eventIds[0]));
  const oldNights = (await all(t, "eventSyncLinks")).map((link) => link.externalId).filter((id) => id >= dated(start) && id.startsWith(`${OTHER}:`));
  assert.ok(oldNights.length > 1);
  await importJob(t, s.connectorId, "update", series(moved), receivedAt + 1);
  const states = Object.fromEntries((await all(t, "eventSyncLinks")).map((link) => [link.externalId, link.state]));
  for (const night of oldNights) assert.equal(states[night], "external_deleted", night);
  assert.deepEqual([states[dated(s.now - 7 * DAY)], states[dated(s.now)], states[longerId]], ["linked", "linked", "linked"]);
  assert.equal(states[dated(moved)], "linked");
  assert.deepEqual(await t.run((ctx) => ctx.db.get(s.eventIds[0])), before);
  // Relay jobs are not serialised: the older packet running last must not flag the nights that replaced it.
  await importJob(t, s.connectorId, "update", series(start), receivedAt);
  assert.equal((await all(t, "eventSyncLinks")).find((link) => link.externalId === dated(moved))?.state, "linked");
});

it("a reconcile's job for a series flags nothing", async () => {
  const t = convexTest({ schema, modules });
  const start = Date.now() + 2 * DAY;
  const night = `${OTHER}:${iso(start + DAY).slice(0, 10)}`;
  const s = await seed(t, [{ startAt: start + DAY, link: night }]);
  await patchLink(t, s.eventIds[0], { externalSeriesId: OTHER });
  const series = discordEvent(start, { id: OTHER, recurrence_rule: { ...weekly(start), count: 1 } });
  await runJob(t, { connectorId: s.connectorId, kind: "import_item", payload: { action: "create", event: series, receivedAt: Date.now(), externalIds: [`${OTHER}:${iso(start).slice(0, 10)}`] } });
  assert.equal((await linkOf(t, s.eventIds[0]))?.state, "linked");
});

it("the first relayed walk of a series, with no stored hash, files every night", async () => {
  const t = convexTest({ schema, modules });
  const start = Date.now() + 2 * DAY;
  const night = `${OTHER}:${iso(start).slice(0, 10)}`;
  const s = await seed(t, [{ startAt: start, link: night, title: "Edited in VRDex", sortTitle: "edited in vrdex" }], { direction: "import" });
  await patchLink(t, s.eventIds[0], { externalSeriesId: OTHER });
  await importJob(t, s.connectorId, "update", discordEvent(start, { id: OTHER, recurrence_rule: { ...weekly(start), count: 2 } }));
  assert.equal((await all(t, "eventIntakeDrafts")).length, 2);
});

it("reconcile leaves linked, finished, foreign, distant, and unreadable items alone", async () => {
  const t = convexTest({ schema, modules });
  const s = await seed(t, [{ link: LIVE, linkState: "external_deleted" }, { startAt: Date.now() + 3 * DAY }, { startAt: Date.now() + 4 * DAY }, { startAt: Date.now() + 91 * DAY }]);
  const summary = await applyReconcile(t, s.connectorId, [
    discordEvent(s.now + 2 * DAY, { description: "Changed." }),
    discordEvent(s.now + 3 * DAY, { id: OTHER, status: 3 }),
    discordEvent(s.now + 4 * DAY, { id: OTHER, status: 4 }),
    discordEvent(s.now + 2 * DAY, { id: OTHER, guild_id: "999999999999999999" }),
    discordEvent(s.now + 91 * DAY, { id: OTHER }),
    { id: "not-a-snowflake" },
  ]);
  assert.deepEqual(summary, { linked: 0, imports: 0 });
  assert.equal((await all(t, "eventSyncLinks")).length, 1);
  assert.deepEqual(await pendingOf(t, "import_item"), []);
  assert.equal((await linkOf(t, s.eventIds[0]))?.state, "external_deleted");
});

it("reconcile takes a one-off near the end of the 90 day window", async () => {
  const t = convexTest({ schema, modules });
  const s = await seed(t, []);
  assert.deepEqual(await applyReconcile(t, s.connectorId, [discordEvent(s.now + 89 * DAY, { id: OTHER })]), { linked: 0, imports: 1 });
});

it("an exporting connector links on reconcile but never imports, and a stopped one does nothing", async () => {
  const t = convexTest({ schema, modules });
  const items = (now: number) => [discordEvent(now + 2 * DAY), discordEvent(now + 3 * DAY, { id: OTHER, name: "Harbor Sunrise" })];
  const exporting = await seed(t, [{}], { direction: "export" });
  assert.deepEqual(await applyReconcile(t, exporting.connectorId, items(exporting.now)), { linked: 1, imports: 0 });
  for (const stopped of [{ direction: "off" }, { state: "paused" }] as const) {
    const s = await seed(t, [{}], stopped);
    assert.deepEqual(await applyReconcile(t, s.connectorId, items(s.now)), { linked: 0, imports: 0 });
  }
});

it("reconcile pauses on a 403, and fails with a short code on a bad list or a disabled flag", async (test) => {
  const responses = [new Response(null, { status: 403 }), Response.json({ message: "nope" }), new Response(null, { status: 500 })];
  const calls = fakeDiscord(test, () => responses.shift());
  const t = convexTest({ schema, modules });
  const run = async () => (await runJob(t, { connectorId: (await seed(t, [])).connectorId, kind: "reconcile" }))?.lastError;
  assert.equal(await run(), "discord_forbidden");
  const [connector] = (await t.run((ctx) => ctx.db.query("eventConnectors").collect()));
  assert.deepEqual([connector.state, connector.lastError], ["paused", "discord_forbidden"]);
  assert.equal(await run(), "discord_bad_response");
  assert.equal(await run(), "discord_500");
  assert.equal(calls.length, 3);
  delete process.env.VRDEX_CONNECTOR_DISCORD_SCHEDULED_EVENTS_ENABLED;
  assert.match(await run() ?? "", /CONNECTOR_KIND_DISABLED/);
  assert.equal(calls.length, 3);
});

it("enqueues one daily reconcile per active connector", async () => {
  const t = convexTest({ schema, modules });
  const s = await seed(t, []);
  await t.run(async (ctx) => {
    const { _id, _creationTime, ...copy } = (await ctx.db.get(s.connectorId))!;
    await ctx.db.insert("eventConnectors", { ...copy, direction: "export", target: { guildId: "999999999999999999" } });
    await ctx.db.insert("eventConnectors", { ...copy, state: "paused" });
    await ctx.db.insert("eventConnectors", { ...copy, direction: "off" });
    await ctx.db.insert("eventConnectors", { ...copy, kind: "discord_board", target: { guildId: GUILD, channelId: "123456789012345678" } });
  });
  assert.equal(await t.mutation(internal.eventSyncKinds.discordScheduledEvents.enqueueReconciles, {}), 2);
  assert.equal(await t.mutation(internal.eventSyncKinds.discordScheduledEvents.enqueueReconciles, {}), 0);
});

it("sees a pending reconcile behind a burst of import jobs, and enqueues nothing with the flag off", async () => {
  const t = convexTest({ schema, modules });
  const s = await seed(t, []);
  const enqueue = () => t.mutation(internal.eventSyncKinds.discordScheduledEvents.enqueueReconciles, {});
  await t.run(async (ctx) => {
    const job = { connectorId: s.connectorId, payload: null, dueAt: 0, attempts: 0, state: "pending", createdAt: 0, updatedAt: 0 } as const;
    for (let index = 0; index < 25; index++) await ctx.db.insert("eventSyncJobs", { ...job, kind: "import_item" });
    await ctx.db.insert("eventSyncJobs", { ...job, kind: "reconcile" });
  });
  assert.equal(await enqueue(), 0);
  await t.run(async (ctx) => { for (const job of await ctx.db.query("eventSyncJobs").collect()) await ctx.db.delete(job._id); });
  delete process.env.VRDEX_CONNECTOR_DISCORD_SCHEDULED_EVENTS_ENABLED;
  assert.equal(await enqueue(), 0);
  assert.deepEqual(await all(t, "eventSyncJobs"), []);
});
