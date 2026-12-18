import assert from "node:assert/strict";
import { it } from "node:test";
import { convexTest } from "convex-test";
import type { Id } from "../../convex/_generated/dataModel";
import type { ConnectorTest } from "./_discordConnectorFixture";
import {
  type Call,
  DAY,
  HOUR,
  LIVE,
  OTHER,
  PATH,
  PNG,
  all,
  applyReconcile,
  discordEvent,
  fakeDiscord,
  importJob,
  iso,
  linkOf,
  modules,
  patchLink,
  runJob,
  said,
  schema,
  seed,
  seedJob,
  upsert,
  weekly,
} from "./_discordScheduledEventFixture";

it("creates the Discord event from the carried fields with the artwork", async (test) => {
  const calls = fakeDiscord(test);
  const t = convexTest({ schema, modules });
  const s = await seed(t, [{}]);
  const start = s.now + 2 * DAY;
  assert.equal((await upsert(t, s))?.state, "done");
  assert.deepEqual(said(calls), [`GET ${PATH}`, `POST ${PATH}`]);
  assert.deepEqual(calls[1].body, {
    name: "Afterglow Harbor Sessions", privacy_level: 2, entity_type: 3, channel_id: null, entity_metadata: { location: "The Lighthouse" },
    scheduled_start_time: iso(start), scheduled_end_time: iso(start + 3 * HOUR),
    description: "Deep house by the water.\n\nhttps://vrdex.test/afterglow-social/events/night-0", image: "data:image/png;base64,iVBORw==",
  });
  const link = await linkOf(t, s.eventIds[0]);
  assert.equal(link?.externalId, "900000000000000001");
  assert.ok(link?.lastExportedHash);
});

it("exports without a cover when the artwork is too large", async (test) => {
  const calls = fakeDiscord(test, undefined, () => new Response(new Uint8Array(8 * 1024 * 1024 + 1), { headers: { "content-type": "image/png" } }));
  const t = convexTest({ schema, modules });
  await upsert(t, await seed(t, [{}]));
  assert.equal(Object.hasOwn(calls[1].body!, "image"), false);
});

it("exports without a cover for any other artwork failure", async (test) => {
  const artwork = [
    () => new Response("<html>", { headers: { "content-type": "text/html" } }),
    () => new Response(PNG, { headers: { "content-type": "image/png", "content-length": String(8 * 1024 * 1024 + 1) } }),
    () => new Response(PNG, { status: 500, headers: { "content-type": "image/png" } }),
    () => new Response(new Uint8Array(0), { headers: { "content-type": "image/png" } }),
    () => { throw new Error("offline"); },
  ];
  const calls = fakeDiscord(test, undefined, () => artwork.shift()!());
  const t = convexTest({ schema, modules });
  const s = await seed(t, [{}, {}, {}, {}, {}]);
  for (const index of s.eventIds.keys()) assert.equal((await upsert(t, s, index))?.state, "done");
  const posts = calls.filter((call) => call.method === "POST");
  assert.equal(posts.length, 5);
  assert.deepEqual(posts.filter((call) => Object.hasOwn(call.body!, "image")), []);
});

it("names the type a JPEG cover came with, without its parameters", async (test) => {
  const calls = fakeDiscord(test, undefined, () => new Response(PNG, { headers: { "content-type": "IMAGE/JPEG; charset=binary" } }));
  const t = convexTest({ schema, modules });
  await upsert(t, await seed(t, [{}]));
  assert.equal(calls[1].body!.image, "data:image/jpeg;base64,iVBORw==");
});

it("updates the linked Discord event in place", async (test) => {
  const calls = fakeDiscord(test);
  const t = convexTest({ schema, modules });
  const s = await seed(t, [{ link: LIVE }]);
  await upsert(t, s);
  assert.deepEqual(said(calls), [`GET ${PATH}/${LIVE}`, `PATCH ${PATH}/${LIVE}`]);
});

it("re-creates a Discord event that ended or was cancelled there", async (test) => {
  const calls = fakeDiscord(test, (call) => (call.method === "GET" && call.path.endsWith(LIVE) ? Response.json({ id: LIVE, status: 4 }) : undefined));
  const t = convexTest({ schema, modules });
  const s = await seed(t, [{ link: LIVE }]);
  await upsert(t, s);
  assert.deepEqual(said(calls), [`GET ${PATH}/${LIVE}`, `POST ${PATH}`]);
  assert.equal((await linkOf(t, s.eventIds[0]))?.externalId, "900000000000000001");
});

it("re-creates a Discord event that is gone", async (test) => {
  const calls = fakeDiscord(test, (call) => (call.method === "GET" && call.path.endsWith(LIVE) ? new Response(null, { status: 404 }) : undefined));
  const t = convexTest({ schema, modules });
  await upsert(t, await seed(t, [{ link: LIVE }]));
  assert.deepEqual(said(calls), [`GET ${PATH}/${LIVE}`, `POST ${PATH}`]);
});

it("links a same-night Discord event instead of creating a duplicate", async (test) => {
  let start = 0;
  const calls = fakeDiscord(test, (call) => (call.method === "GET" && call.path === PATH ? Response.json([discordEvent(start, { id: OTHER, name: " afterglow HARBOR sessions " })]) : undefined));
  const t = convexTest({ schema, modules });
  const s = await seed(t, [{}]);
  start = s.now + 2 * DAY;
  await upsert(t, s);
  assert.deepEqual(said(calls), [`GET ${PATH}`, `PATCH ${PATH}/${OTHER}`]);
  assert.equal((await linkOf(t, s.eventIds[0]))?.externalId, OTHER);
});

it("never adopts a series, a finished event, an invalid item, another night, or one already linked", async (test) => {
  let start = 0;
  const calls = fakeDiscord(test, (call) => (call.method === "GET" && call.path === PATH ? Response.json([
    discordEvent(start, { id: "333333333333333331", recurrence_rule: weekly(start + DAY) }), discordEvent(start, { id: "333333333333333332", status: 3 }), discordEvent(start, { id: "333333333333333333", status: 4 }),
    discordEvent(start, { id: "not-a-snowflake" }), discordEvent(start + 2 * DAY, { id: "333333333333333334" }), discordEvent(start, { id: OTHER }),
  ]) : undefined));
  const t = convexTest({ schema, modules });
  const s = await seed(t, [{}, { link: OTHER, title: "Already linked" }]);
  start = s.now + 2 * DAY;
  await upsert(t, s);
  assert.deepEqual(said(calls), [`GET ${PATH}`, `POST ${PATH}`]);
});

// The handler as the runner calls it, for a job that claimed before a reconcile wrote the link.
const exportWith = async (t: ConnectorTest, s: { connectorId: Id<"eventConnectors">; eventIds: Id<"events">[] }, index = 0) => {
  const { discordScheduledEventsHandler } = await import("../../convex/eventSyncKinds/discordScheduledEvents");
  const eventId = s.eventIds[index];
  const jobId = await seedJob(t, { connectorId: s.connectorId, eventId, kind: "export_upsert" }, "running");
  const [connector, event, job] = await t.run(async (ctx) => [
    await ctx.db.get(s.connectorId),
    await ctx.db.get(eventId),
    await ctx.db.get(jobId),
  ] as const);
  assert.ok(connector && event && job);
  // The claim predates the link. Use the action context so the handler can read the newer state.
  return t.action((ctx) =>
    discordScheduledEventsHandler.exportUpsert!(ctx, connector, event, null, job, "claimed-fields-hash")
  );
};

it("patches a link a reconcile wrote after the claim instead of creating a duplicate", async (test) => {
  const t = convexTest({ schema, modules });
  let s!: Awaited<ReturnType<typeof seed>>;
  const calls = fakeDiscord(test, async (call) => {
    if (call.method !== "GET" || call.path !== PATH) return undefined;
    await t.run((ctx) => ctx.db.insert("eventSyncLinks", { connectorId: s.connectorId, eventId: s.eventIds[0], externalId: LIVE, state: "linked", createdAt: s.now, updatedAt: s.now }));
    return Response.json([discordEvent(s.now + 2 * DAY)]);
  });
  s = await seed(t, [{}]);
  assert.equal((await upsert(t, s))?.state, "done");
  assert.deepEqual(said(calls), [`GET ${PATH}`, `GET ${PATH}/${LIVE}`, `PATCH ${PATH}/${LIVE}`]);
  assert.deepEqual((await all(t, "eventSyncLinks")).map((link) => link.externalId), [LIVE]);
});

it("keeps a night of a series or a Discord-deleted link a reconcile wrote after the claim", async (test) => {
  let start = 0;
  const calls = fakeDiscord(test, (call) => (call.method === "GET" && call.path === PATH ? Response.json([discordEvent(start)]) : undefined));
  const t = convexTest({ schema, modules });
  const night = `${OTHER}:2026-12-01`;
  const s = await seed(t, [{ link: night }, { link: LIVE, linkState: "external_deleted" }]);
  start = s.now + 2 * DAY;
  await patchLink(t, s.eventIds[0], { externalSeriesId: OTHER });
  assert.deepEqual(await exportWith(t, s, 0), { externalId: night });
  assert.deepEqual(await exportWith(t, s, 1), { externalId: LIVE });
  assert.deepEqual(said(calls), [`GET ${PATH}`, `GET ${PATH}`]);
});

it("an export with nothing to write never overwrites a link a reconcile wrote after the claim", async (test) => {
  const calls = fakeDiscord(test);
  const t = convexTest({ schema, modules });
  const s = await seed(t, [{ scheduleKind: "date_only", startAt: Date.now() + 2 * DAY, endAt: undefined, link: LIVE }, { startAt: Date.now() - HOUR, link: OTHER }]);
  assert.deepEqual(await exportWith(t, s, 0), { externalId: LIVE });
  assert.deepEqual(await exportWith(t, s, 1), { externalId: OTHER });
  assert.deepEqual(calls, []);
});

it("adopts a held draft's Discord event when the event has no link", async (test) => {
  let start = 0;
  const calls = fakeDiscord(test, (call) => (call.method === "GET" && call.path === PATH ? Response.json([discordEvent(start)]) : undefined));
  const t = convexTest({ schema, modules });
  const s = await seed(t, [{}]);
  start = s.now + 2 * DAY;
  await t.run((ctx) => ctx.db.insert("eventSyncLinks", { connectorId: s.connectorId, externalId: LIVE, state: "linked", createdAt: s.now, updatedAt: s.now }));
  assert.equal((await upsert(t, s))?.state, "done");
  assert.deepEqual(said(calls), [`GET ${PATH}`, `PATCH ${PATH}/${LIVE}`]);
  assert.deepEqual((await all(t, "eventSyncLinks")).map((link) => [link.externalId, link.eventId]), [[LIVE, s.eventIds[0]]]);
});

it("a none: link and a held draft's row never end up sharing one Discord ID", async (test) => {
  let start = 0;
  const calls = fakeDiscord(test, (call) => (call.method === "GET" && call.path === PATH ? Response.json([discordEvent(start)]) : undefined));
  const t = convexTest({ schema, modules });
  const s = await seed(t, [{ link: "none:held" }]);
  start = s.now + 2 * DAY;
  await t.run((ctx) => ctx.db.insert("eventSyncLinks", { connectorId: s.connectorId, externalId: LIVE, state: "linked", createdAt: s.now, updatedAt: s.now }));
  assert.equal((await upsert(t, s))?.state, "done");
  assert.deepEqual(said(calls), [`GET ${PATH}`, `POST ${PATH}`]);
  const ids = (await all(t, "eventSyncLinks")).map((link) => link.externalId);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal((await importJob(t, s.connectorId, "update", discordEvent(start, { description: "Later." })))?.state, "done");
});

it("leaves a night of a same-titled series to the reconcile, past the import window", async (test) => {
  let series: unknown;
  const calls = fakeDiscord(test, (call) => (call.method === "GET" && call.path === PATH ? Response.json([series]) : undefined));
  const t = convexTest({ schema, modules });
  const start = Date.now() + 75 * DAY;
  const s = await seed(t, [{ startAt: start }]);
  series = discordEvent(start, { id: OTHER, name: " afterglow HARBOR sessions ", recurrence_rule: weekly(start) });
  assert.equal((await upsert(t, s))?.state, "done");
  assert.deepEqual(said(calls), [`GET ${PATH}`]);
  assert.equal((await linkOf(t, s.eventIds[0]))?.externalId, `none:${s.eventIds[0]}`);
  const later = Date.now() + 20 * DAY;
  test.mock.method(Date, "now", () => later);
  assert.deepEqual(await applyReconcile(t, s.connectorId, [series]), { linked: 1, imports: 0 });
  const link = await linkOf(t, s.eventIds[0]);
  assert.deepEqual([link?.externalId, link?.externalSeriesId], [`${OTHER}:${iso(start).slice(0, 10)}`, OTHER]);
});

it("patches a link a reconcile wrote after the claim rather than answering none: for a series night", async (test) => {
  let start = 0;
  const calls = fakeDiscord(test, (call) => (call.method === "GET" && call.path === PATH ? Response.json([discordEvent(start, { id: OTHER, recurrence_rule: weekly(start) })]) : undefined));
  const t = convexTest({ schema, modules });
  const s = await seed(t, [{ link: LIVE }]);
  start = s.now + 2 * DAY;
  assert.deepEqual(await exportWith(t, s), { externalId: LIVE });
  assert.deepEqual(said(calls), [`GET ${PATH}`, `GET ${PATH}/${LIVE}`, `PATCH ${PATH}/${LIVE}`]);
});

it("matches a copy on the event's local night across UTC midnight", async (test) => {
  const day = Date.parse(iso(Date.now() + 5 * DAY).slice(0, 10) + "T00:00:00.000Z");
  const calls = fakeDiscord(test, (call) => (call.method === "GET" && call.path === PATH ? Response.json([discordEvent(day + 25.5 * HOUR)]) : undefined));
  const t = convexTest({ schema, modules });
  // 23:00 UTC is mid-afternoon in Los Angeles, so 01:30 UTC the next day is the same local night.
  const s = await seed(t, [{ startAt: day + 23 * HOUR, eventDate: iso(day).slice(0, 10), timezone: "America/Los_Angeles" }]);
  assert.equal((await upsert(t, s))?.state, "done");
  assert.deepEqual(said(calls), [`GET ${PATH}`, `PATCH ${PATH}/${LIVE}`]);
});

const URL_LINE = "https://vrdex.test/afterglow-social/events/night-0";
const LONG = "Bring your own lantern, the harbor is dark. ".repeat(23).trim();
const SHORTENED = LONG.slice(0, 240).trim();
const liveWith = (fields: Record<string, unknown>) => (call: Call) => (call.method === "GET" && call.path !== PATH ? Response.json({ id: call.path.split("/").at(-1), status: 1, ...fields }) : undefined);

it("a long Discord description survives a PATCH of an unchanged summary, and its echo files nothing", async (test) => {
  const description = `${LONG}\n\n${URL_LINE}`;
  const calls = fakeDiscord(test, liveWith({ description }));
  const t = convexTest({ schema, modules });
  const s = await seed(t, [{ link: LIVE, summary: SHORTENED }]);
  await upsert(t, s);
  const patch = calls.find((call) => call.method === "PATCH")!;
  assert.equal(Object.hasOwn(patch.body!, "description"), false);
  assert.equal(patch.body!.name, "Afterglow Harbor Sessions");
  await importJob(t, s.connectorId, "update", discordEvent(s.now + 2 * DAY, { description }));
  assert.deepEqual(await all(t, "eventIntakeDrafts"), []);
});

const PARAGRAPHS = Array(23).fill("Bring your own lantern, the harbor is dark.").join("\n\n");
const RAW_SUMMARY = PARAGRAPHS.slice(0, 240).trim();
for (const mode of ["hold", "autopublish"] as const) {
  for (const [form, summary] of [["collapsed", RAW_SUMMARY.replace(/\s+/g, " ")], ["raw", RAW_SUMMARY]] as const) {
    it(`a multi-line Discord description survives a PATCH, and its echo changes nothing (${form} summary, ${mode})`, async (test) => {
      const description = `${PARAGRAPHS}\n\n${URL_LINE}`;
      const calls = fakeDiscord(test, liveWith({ description }));
      const t = convexTest({ schema, modules });
      const s = await seed(t, [{ link: LIVE, summary }], { direction: "bidirectional", mode });
      await upsert(t, s);
      assert.equal(Object.hasOwn(calls.find((call) => call.method === "PATCH")!.body!, "description"), false);
      const before = await t.run((ctx) => ctx.db.get(s.eventIds[0]));
      await importJob(t, s.connectorId, "update", discordEvent(s.now + 2 * DAY, { description }));
      assert.deepEqual(await all(t, "eventIntakeDrafts"), []);
      assert.deepEqual(await t.run((ctx) => ctx.db.get(s.eventIds[0])), before);
    });
  }
}

it("a multi-line Discord description survives its own import through the staff patch", async (test) => {
  const description = `${PARAGRAPHS}\n\n${URL_LINE}`;
  const calls = fakeDiscord(test, liveWith({ description }));
  const t = convexTest({ schema, modules });
  const s = await seed(t, [{ link: LIVE, summary: "Old." }], { direction: "bidirectional", mode: "autopublish" });
  await importJob(t, s.connectorId, "update", discordEvent(s.now + 2 * DAY, { description }), Date.now() + 1000);
  assert.equal((await t.run((ctx) => ctx.db.get(s.eventIds[0])))?.summary, RAW_SUMMARY.replace(/\s+/g, " "));
  await upsert(t, s);
  assert.equal(Object.hasOwn(calls.find((call) => call.method === "PATCH")!.body!, "description"), false);
});

it("adds the URL line to a long Discord description that lacks one, within Discord's limit", async (test) => {
  const calls = fakeDiscord(test, liveWith({ description: LONG }));
  const t = convexTest({ schema, modules });
  await upsert(t, await seed(t, [{ link: LIVE, summary: SHORTENED }]));
  const description = calls.find((call) => call.method === "PATCH")!.body!.description as string;
  assert.equal(description.length, 1000);
  assert.ok(description.startsWith(LONG.slice(0, 900)));
  assert.ok(description.endsWith(`…\n\n${URL_LINE}`));
});

it("a changed summary replaces the long Discord description", async (test) => {
  const calls = fakeDiscord(test, liveWith({ description: `${LONG}\n\n${URL_LINE}` }));
  const t = convexTest({ schema, modules });
  await upsert(t, await seed(t, [{ link: LIVE, summary: "Rewritten in VRDex." }]));
  assert.equal(calls.find((call) => call.method === "PATCH")!.body!.description, `Rewritten in VRDex.\n\n${URL_LINE}`);
});

it("never writes to a linked one-off that became a series on Discord", async (test) => {
  const calls = fakeDiscord(test, liveWith({ recurrence_rule: weekly(Date.now()) }));
  const t = convexTest({ schema, modules });
  const s = await seed(t, [{ link: LIVE }, { link: OTHER, eventStatus: "cancelled" }]);
  assert.equal((await upsert(t, s, 0))?.state, "done");
  assert.equal((await upsert(t, s, 1))?.state, "done");
  assert.equal((await linkOf(t, s.eventIds[0]))?.externalId, LIVE);
  assert.equal((await linkOf(t, s.eventIds[1]))?.externalId, OTHER);
  assert.deepEqual(calls.filter((call) => call.method !== "GET"), []);
});

it("a cancelled VRDex event cancels the Discord event", async (test) => {
  const calls = fakeDiscord(test);
  const t = convexTest({ schema, modules });
  await upsert(t, await seed(t, [{ eventStatus: "cancelled", link: LIVE }]));
  assert.deepEqual(said(calls), [`GET ${PATH}/${LIVE}`, `PATCH ${PATH}/${LIVE}`]);
  assert.deepEqual(calls[1].body, { status: 4 });
});

it("a cancelled VRDex event leaves a running or missing Discord event alone", async (test) => {
  const calls = fakeDiscord(test, (call) => (call.path.endsWith(LIVE) ? Response.json({ id: LIVE, status: 2 }) : call.path.endsWith(OTHER) ? new Response(null, { status: 404 }) : undefined));
  const t = convexTest({ schema, modules });
  const s = await seed(t, [{ eventStatus: "cancelled", link: LIVE }, { eventStatus: "cancelled", link: OTHER }]);
  assert.equal((await upsert(t, s, 0))?.state, "done");
  assert.equal((await upsert(t, s, 1))?.state, "done");
  assert.deepEqual(said(calls), [`GET ${PATH}/${LIVE}`, `GET ${PATH}/${OTHER}`]);
  assert.equal((await linkOf(t, s.eventIds[0]))?.externalId, LIVE);
});

it("deletes the Discord event when the VRDex event stops being public", async (test) => {
  const calls = fakeDiscord(test);
  const t = convexTest({ schema, modules });
  const s = await seed(t, [{ link: LIVE }]);
  await t.run((ctx) => ctx.db.patch(s.communityProfileId, { publicationState: "draft_private" }));
  assert.equal((await upsert(t, s))?.state, "done");
  assert.deepEqual(said(calls), [`DELETE ${PATH}/${LIVE}`]);
  assert.equal((await linkOf(t, s.eventIds[0]))?.externalId, `none:${s.eventIds[0]}`);
});

it("export_delete deletes the Discord event and treats a missing one as deleted", async (test) => {
  const calls = fakeDiscord(test, (call) => (call.path.endsWith(OTHER) ? new Response(null, { status: 404 }) : undefined));
  const t = convexTest({ schema, modules });
  // The runner closes export_delete for a still-published event as event_public, so these are private.
  const s = await seed(t, [{ link: LIVE, publicationState: "draft_private" }, { link: OTHER, publicationState: "draft_private" }]);
  assert.equal((await runJob(t, { connectorId: s.connectorId, eventId: s.eventIds[0], kind: "export_delete" }))?.state, "done");
  assert.equal((await runJob(t, { connectorId: s.connectorId, eventId: s.eventIds[1], kind: "export_delete" }))?.state, "done");
  assert.deepEqual(said(calls), [`DELETE ${PATH}/${LIVE}`, `DELETE ${PATH}/${OTHER}`]);
});

it("export_delete of a link with no Discord event makes no request", async (test) => {
  const calls = fakeDiscord(test);
  const t = convexTest({ schema, modules });
  const s = await seed(t, [{ link: "none:held", publicationState: "draft_private" }]);
  assert.equal((await runJob(t, { connectorId: s.connectorId, eventId: s.eventIds[0], kind: "export_delete" }))?.state, "done");
  assert.deepEqual(calls, []);
  assert.equal((await linkOf(t, s.eventIds[0]))?.state, "vrdex_retracted");
});

it("pauses the connector when Discord refuses the write", async (test) => {
  fakeDiscord(test, (call) => (call.method === "POST" ? new Response(null, { status: 403 }) : undefined));
  const t = convexTest({ schema, modules });
  const s = await seed(t, [{}]);
  assert.notEqual((await upsert(t, s))?.state, "done");
  const connector = await t.run((ctx) => ctx.db.get(s.connectorId));
  assert.equal(connector?.state, "paused");
  assert.match(connector?.lastError ?? "", /discord_forbidden/);
});

it("fails with a short code on other Discord errors and bad responses", async (test) => {
  const responses = [new Response(null, { status: 500 }), new Response("<html>"), Response.json({ id: "../1" }), new Response(null, { status: 404 })];
  fakeDiscord(test, (call) => (call.method === "POST" ? responses.shift() : undefined));
  const t = convexTest({ schema, modules });
  const s = await seed(t, [{}, {}, {}, {}]);
  const errors = [];
  for (const index of s.eventIds.keys()) errors.push((await upsert(t, s, index))?.lastError);
  assert.deepEqual(errors, ["discord_500", "discord_bad_response", "discord_bad_response", "discord_404"]);
  assert.equal((await t.run((ctx) => ctx.db.get(s.connectorId)))?.state, "active");
});

it("makes no request for started events, a disabled flag, or a bad guild ID", async (test) => {
  const calls = fakeDiscord(test);
  const t = convexTest({ schema, modules });
  const now = Date.now();
  await upsert(t, await seed(t, [{ startAt: now - HOUR }]));
  const bad = await upsert(t, await seed(t, [{}], { target: { guildId: "../../users/@me" } }));
  assert.match(bad?.lastError ?? "", /SCHEDULED_EVENTS_TARGET_INVALID/);
  delete process.env.VRDEX_CONNECTOR_DISCORD_SCHEDULED_EVENTS_ENABLED;
  const off = await upsert(t, await seed(t, [{}]));
  assert.match(off?.lastError ?? "", /CONNECTOR_KIND_DISABLED/);
  assert.deepEqual(calls, []);
});

it("records a none: link when there is nothing to write on Discord", async (test) => {
  const calls = fakeDiscord(test);
  const t = convexTest({ schema, modules });
  const s = await seed(t, [{ eventStatus: "cancelled" }, { startAt: Date.now() - HOUR }, { scheduleKind: "date_only", startAt: undefined, endAt: undefined }]);
  for (const [index, eventId] of s.eventIds.entries()) {
    assert.equal((await upsert(t, s, index))?.state, "done");
    assert.equal((await linkOf(t, eventId))?.externalId, `none:${eventId}`);
  }
  assert.deepEqual(calls, []);
});

it("keeps a started event's Discord link without writing", async (test) => {
  const calls = fakeDiscord(test);
  const t = convexTest({ schema, modules });
  const s = await seed(t, [{ startAt: Date.now() - HOUR, link: LIVE }]);
  assert.equal((await upsert(t, s))?.state, "done");
  assert.deepEqual(calls, []);
  assert.equal((await linkOf(t, s.eventIds[0]))?.externalId, LIVE);
});

it("leaves imported occurrences and Discord-deleted links alone", async (test) => {
  const calls = fakeDiscord(test);
  const t = convexTest({ schema, modules });
  const occurrence = `${LIVE}:2026-12-01`;
  const s = await seed(t, [{ link: occurrence }, { link: OTHER, linkState: "external_deleted" }]);
  await t.run(async (ctx) => {
    const link = await ctx.db.query("eventSyncLinks").withIndex("by_eventId", (q) => q.eq("eventId", s.eventIds[0])).unique();
    await ctx.db.patch(link!._id, { externalSeriesId: LIVE });
  });
  assert.equal((await upsert(t, s, 0))?.state, "done");
  assert.equal((await upsert(t, s, 1))?.state, "done");
  assert.deepEqual(calls, []);
  assert.equal((await linkOf(t, s.eventIds[0]))?.externalId, occurrence);
  assert.equal((await linkOf(t, s.eventIds[1]))?.externalId, OTHER);
});
