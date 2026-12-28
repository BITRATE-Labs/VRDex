import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { convexTest } from "convex-test";
import { candidatePatch } from "../../apps/web/src/lib/event-intake-source";
import { candidateFromConnectorFields } from "../../convex/_eventCandidateApply";
import { carriedFieldsHash } from "../../convex/_eventConnectors";
import type { Doc } from "../../convex/_generated/dataModel";
import { type GoogleCalendarEvent, type GoogleEventBody } from "../../convex/_googleCalendar";
import { fieldsFromGoogleEvent } from "../../convex/eventSyncKinds/googleCalendar";
import { EVENT_URL, fakeFetch, googleItem, modules, NOW, schema, seedEvent, seedGoogleConnector, runSyncJob, setupEnv, SITE } from "./_googleCalendarFixture";

describe("google calendar mapping and export", () => {
  beforeEach(setupEnv);

  // Export through the runner; the fake echoes the sent body the way Google returns it.
  async function exportAndEcho(overrides: Partial<Doc<"events">> = {}) {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedGoogleConnector(t, { direction: "export" });
    const eventId = await seedEvent(t, communityProfileId, overrides);
    const fake = fakeFetch(({ method, body }) => method === "GET"
      ? Response.json({ items: [], timeZone: "America/New_York" })
      : Response.json({ ...googleItem({ id: "created-1" }), ...(body as object), updated: "2026-11-02T12:00:01.000Z" }));
    await runSyncJob(t, { connectorId, kind: "export_upsert", eventId });
    fake.restore();
    const [link] = await t.run((ctx) => ctx.db.query("eventSyncLinks").collect());
    const body = fake.calls.find((c) => c.method === "POST")!.body as GoogleEventBody;
    const echoed = fieldsFromGoogleEvent({ ...googleItem({ id: "created-1" }), ...body }, "America/New_York", SITE);
    return { t, link, body, echoed };
  }

  // A linked export: the event already has a Google copy g1.
  async function linkedExport(overrides: Partial<Doc<"events">>, respond: Parameters<typeof fakeFetch>[0], linkState: Doc<"eventSyncLinks">["state"] = "linked") {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedGoogleConnector(t, { direction: "export" });
    const eventId = await seedEvent(t, communityProfileId, overrides);
    await t.run((ctx) => ctx.db.insert("eventSyncLinks", { connectorId, eventId, externalId: "g1", state: linkState, createdAt: NOW, updatedAt: NOW }));
    const fake = fakeFetch(respond);
    const job = await runSyncJob(t, { connectorId, kind: "export_upsert", eventId });
    fake.restore();
    const link = (await t.run((ctx) => ctx.db.query("eventSyncLinks").withIndex("by_eventId", (q) => q.eq("eventId", eventId)).unique()))!;
    return { job, link, calls: fake.calls };
  }

  it("round-trips a timed event to the runner's stored hash", async () => {
    const { link, echoed } = await exportAndEcho();
    assert.ok(link.lastExportedHash);
    assert.equal(carriedFieldsHash("google_calendar", echoed), link.lastExportedHash);
  });

  it("round-trips an event with no end", async () => {
    const { link, body, echoed } = await exportAndEcho({ endAt: undefined });
    assert.deepEqual(body.end, body.start);
    assert.equal(echoed.end, null);
    assert.equal(carriedFieldsHash("google_calendar", echoed), link.lastExportedHash);
  });

  it("round-trips a date-only event", async () => {
    const { link, body, echoed } = await exportAndEcho({ scheduleKind: "date_only", startAt: undefined, endAt: undefined });
    assert.deepEqual(body.start, { date: "2026-11-07" });
    assert.deepEqual(body.end, { date: "2026-11-08" });
    assert.equal(echoed.timeTba, true);
    assert.equal(carriedFieldsHash("google_calendar", echoed), link.lastExportedHash);
  });

  it("exports only carried fields and ends the description with the event URL", async () => {
    const { link, body } = await exportAndEcho({ posterImageUrl: "/poster.png" });
    assert.deepEqual(Object.keys(body).sort(), ["description", "end", "location", "start", "status", "summary"]);
    assert.equal(body.summary, "Bass Temple");
    assert.equal(body.location, "The Temple");
    assert.equal(body.status, "confirmed");
    assert.deepEqual(body.start, { dateTime: "2026-11-08T01:00:00.000Z", timeZone: "America/New_York" });
    assert.equal(body.description.split("\n").at(-1), EVENT_URL);
    assert.equal(link.externalId, "created-1");
  });

  it("links a matching external item instead of creating a duplicate", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedGoogleConnector(t, { direction: "export" });
    const eventId = await seedEvent(t, communityProfileId);
    const fake = fakeFetch(({ method }) => method === "GET"
      ? Response.json({ items: [googleItem({ id: "existing-1", summary: "bass temple" })], timeZone: "UTC" })
      : Response.json(googleItem({ id: "existing-1" })));
    await runSyncJob(t, { connectorId, kind: "export_upsert", eventId });
    fake.restore();
    assert.equal(fake.calls.filter((c) => c.method === "POST").length, 0);
    assert.equal(fake.calls.find((c) => c.method === "PATCH")!.url.pathname, "/calendar/v3/calendars/cal-1/events/existing-1");
  });

  it("does not link a matching external item another link already holds", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedGoogleConnector(t, { direction: "export" });
    const other = await seedEvent(t, communityProfileId, { title: "Other", slug: "other" });
    await t.run((ctx) => ctx.db.insert("eventSyncLinks", { connectorId, eventId: other, externalId: "existing-1", state: "linked", createdAt: NOW, updatedAt: NOW }));
    const eventId = await seedEvent(t, communityProfileId);
    const fake = fakeFetch(({ method }) => method === "GET"
      ? Response.json({ items: [googleItem({ id: "existing-1" })], timeZone: "UTC" })
      : Response.json(googleItem({ id: "created-1" })));
    await runSyncJob(t, { connectorId, kind: "export_upsert", eventId });
    fake.restore();
    assert.deepEqual(fake.calls.map((c) => c.method), ["GET", "POST"]);
  });

  it("exports a cancelled VRDex event as status cancelled", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedGoogleConnector(t, { direction: "export" });
    const eventId = await seedEvent(t, communityProfileId, { eventStatus: "cancelled" });
    await t.run((ctx) => ctx.db.insert("eventSyncLinks", { connectorId, eventId, externalId: "g1", state: "linked", createdAt: NOW, updatedAt: NOW }));
    const fake = fakeFetch(() => Response.json(googleItem({ status: "cancelled" })));
    await runSyncJob(t, { connectorId, kind: "export_upsert", eventId });
    fake.restore();
    const patch = fake.calls.find((c) => c.method === "PATCH")!;
    assert.equal((patch.body as GoogleEventBody).status, "cancelled");
  });

  it("switches a timed export to date-only", async () => {
    const { calls } = await linkedExport({ scheduleKind: "date_only", startAt: undefined, endAt: undefined }, () => Response.json(googleItem()));
    const patch = calls.find((c) => c.method === "PATCH")!.body as { start: Record<string, unknown>; end: Record<string, unknown> };
    assert.deepEqual(patch.start, { date: "2026-11-07", dateTime: null, timeZone: null });
    assert.deepEqual(patch.end, { date: "2026-11-08", dateTime: null, timeZone: null });
  });

  it("never recreates a copy the organiser deleted in Google", async () => {
    const { job, link, calls } = await linkedExport({}, () => Response.json(googleItem()), "external_deleted");
    assert.equal(calls.length, 0);
    assert.equal(job.state, "done");
    assert.deepEqual([link.externalId, link.state], ["g1", "external_deleted"]);
  });

  it("recreates a linked copy Google no longer has", async () => {
    const { job, link, calls } = await linkedExport({}, ({ method }) => method === "PATCH" ? new Response("", { status: 404 }) : Response.json(googleItem({ id: "created-2" })));
    assert.deepEqual(calls.map((c) => c.method), ["GET", "PATCH", "POST"]);
    assert.equal(job.state, "done");
    assert.equal(link.externalId, "created-2");
  });

  it("recreates a linked copy the read-back cannot find", async () => {
    for (const status of [404, 410]) {
      const { link, calls } = await linkedExport({}, ({ method }) => method === "GET" ? new Response("", { status }) : Response.json(googleItem({ id: "created-2" })));
      assert.deepEqual(calls.map((c) => c.method), ["GET", "POST"]);
      assert.equal(link.externalId, "created-2");
    }
  });

  const patchOf = (calls: Array<{ method: string; body: unknown }>) => calls.find((c) => c.method === "PATCH")!.body as Record<string, unknown>;
  const rich = "x".repeat(500);

  it("keeps Google's longer description and location on a re-export of an unchanged event", async () => {
    const item = googleItem({ description: rich, location: "V".repeat(150) });
    const { link, calls } = await linkedExport({ summary: "x".repeat(240), venueLabel: "V".repeat(120) }, () => Response.json(item));
    const patch = patchOf(calls);
    assert.equal(patch.description, `${rich}\n\n${EVENT_URL}`);
    assert.equal("location" in patch, false);
    const echoed = fieldsFromGoogleEvent({ ...item, ...patch } as GoogleCalendarEvent, "America/New_York", SITE);
    assert.equal(carriedFieldsHash("google_calendar", echoed), link.lastExportedHash);
  });

  it("keeps Google's longer title until VRDex changes it", async () => {
    const item = googleItem({ summary: "T".repeat(150) });
    const unchanged = patchOf((await linkedExport({ title: "T".repeat(120) }, () => Response.json(item))).calls);
    assert.equal("summary" in unchanged, false);
    const renamed = patchOf((await linkedExport({ title: "A New Title" }, () => Response.json(item))).calls);
    assert.equal(renamed.summary, "A New Title");
  });

  it("adopting an existing item keeps Google's richer values too", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedGoogleConnector(t, { direction: "export" });
    const eventId = await seedEvent(t, communityProfileId, { summary: "x".repeat(240), venueLabel: "V".repeat(120) });
    const item = googleItem({ id: "existing-1", description: rich, location: "V".repeat(150) });
    const fake = fakeFetch(({ method }) => method === "GET" ? Response.json({ items: [item], timeZone: "UTC" }) : Response.json(item));
    await runSyncJob(t, { connectorId, kind: "export_upsert", eventId });
    fake.restore();
    assert.deepEqual(fake.calls.map((c) => c.method), ["GET", "PATCH"]);
    const patch = patchOf(fake.calls);
    assert.equal(patch.description, `${rich}\n\n${EVENT_URL}`);
    assert.equal((patch.description as string).split(EVENT_URL).length, 2);
    assert.equal("location" in patch, false);
    assert.equal(fake.calls[0].url.searchParams.has("showDeleted"), false);
  });

  it("leaves a description that already ends with the event URL as it is", async () => {
    const description = `<p>${rich}</p><br><a href="${EVENT_URL}">${EVENT_URL}</a>`;
    const { calls } = await linkedExport({ summary: "x".repeat(240) }, () => Response.json(googleItem({ description })));
    assert.equal(patchOf(calls).description, description);
  });

  it("a VRDex summary edit overwrites the description, and a venue edit the location", async () => {
    const { calls } = await linkedExport({ summary: "A new summary.", venueLabel: "New Hall" }, () => Response.json(googleItem({ description: rich })));
    assert.equal(patchOf(calls).description, `A new summary.\n\n${EVENT_URL}`);
    assert.equal(patchOf(calls).location, "New Hall");
  });

  it("keeps a three-day all-day item's end, until VRDex moves the date", async () => {
    const days = googleItem({ start: { date: "2026-11-07" }, end: { date: "2026-11-10" } });
    const dateOnly = { scheduleKind: "date_only" as const, startAt: undefined, endAt: undefined };
    const unchanged = patchOf((await linkedExport(dateOnly, () => Response.json(days))).calls);
    assert.deepEqual(["start" in unchanged, "end" in unchanged], [false, false]);
    const moved = patchOf((await linkedExport({ ...dateOnly, eventDate: "2026-11-08" }, () => Response.json(days))).calls);
    assert.deepEqual(moved.end, { date: "2026-11-09", dateTime: null, timeZone: null });
  });

  it("round-trips an event in the fall-back hour", async () => {
    const { link, echoed } = await exportAndEcho({ eventDate: "2026-11-01", startAt: Date.parse("2026-11-01T06:30:00.000Z"), endAt: Date.parse("2026-11-01T09:00:00.000Z") });
    assert.deepEqual(echoed.start, { time: "01:30", occurrence: "later" });
    assert.equal(carriedFieldsHash("google_calendar", echoed), link.lastExportedHash);
  });

  it("round-trips an overnight event", async () => {
    const { link, echoed } = await exportAndEcho({ startAt: Date.parse("2026-11-08T03:00:00.000Z"), endAt: Date.parse("2026-11-08T06:00:00.000Z") });
    assert.deepEqual(echoed.end, { time: "01:00", dayOffset: 1 });
    assert.equal(carriedFieldsHash("google_calendar", echoed), link.lastExportedHash);
  });

  it("round-trips a plain-text summary with angle brackets and entities unchanged", async () => {
    const { link, echoed } = await exportAndEcho({ summary: "a < b > c &amp; d" });
    assert.equal(echoed.summary, "a < b > c &amp; d");
    assert.equal(carriedFieldsHash("google_calendar", echoed), link.lastExportedHash);
  });

  // Dedupe export: the calendar holds one candidate item; returns the methods called.
  async function dedupeExport(overrides: Partial<Doc<"events">>, item: GoogleCalendarEvent) {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedGoogleConnector(t, { direction: "export" });
    const eventId = await seedEvent(t, communityProfileId, overrides);
    const fake = fakeFetch(({ method }) => method === "GET" ? Response.json({ items: [item], timeZone: "UTC" }) : Response.json(googleItem({ id: item.id })));
    await runSyncJob(t, { connectorId, kind: "export_upsert", eventId });
    fake.restore();
    return fake.calls.map((c) => `${c.method} ${c.url.pathname.split("/").at(-1)}`);
  }

  it("matches an external item by its date in the event's timezone", async () => {
    const calls = await dedupeExport({}, googleItem({ id: "existing-1", start: { dateTime: "2026-11-08T01:00:00Z", timeZone: "UTC" }, end: { dateTime: "2026-11-08T04:00:00Z", timeZone: "UTC" } }));
    assert.deepEqual(calls, ["GET events", "PATCH existing-1"]);
  });

  it("matches an external item whose title runs past the cap", async () => {
    const calls = await dedupeExport({ title: "A".repeat(125) }, googleItem({ id: "existing-1", summary: "a".repeat(125) }));
    assert.deepEqual(calls, ["GET events", "PATCH existing-1"]);
  });

  it("does not adopt a private or confidential item of the same date and title", async () => {
    for (const visibility of ["private", "confidential"] as const) {
      assert.deepEqual(await dedupeExport({}, googleItem({ id: "existing-1", visibility })), ["GET events", "POST events"]);
    }
  });

  it("adopts an external item held only by an import draft", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId, staffUserId } = await seedGoogleConnector(t, { direction: "export" });
    await t.run(async (ctx) => {
      const draftId = await ctx.db.insert("eventIntakeDrafts", { actorUserId: staffUserId, connectorId, version: 1, fields: { title: "Held" }, provenance: [], createdAt: NOW, updatedAt: NOW, expiresAt: NOW + 86_400_000 });
      await ctx.db.insert("eventSyncLinks", { connectorId, draftId, externalId: "existing-1", state: "linked", createdAt: NOW, updatedAt: NOW });
    });
    const eventId = await seedEvent(t, communityProfileId);
    const fake = fakeFetch(({ method }) => method === "GET"
      ? Response.json({ items: [googleItem({ id: "existing-1" })], timeZone: "UTC" })
      : Response.json(googleItem({ id: "existing-1" })));
    await runSyncJob(t, { connectorId, kind: "export_upsert", eventId });
    fake.restore();
    assert.deepEqual(fake.calls.map((c) => c.method), ["GET", "PATCH"]);
    const links = await t.run((ctx) => ctx.db.query("eventSyncLinks").withIndex("by_connectorId_externalId", (q) => q.eq("connectorId", connectorId).eq("externalId", "existing-1")).collect());
    assert.deepEqual(links.map((link) => link.eventId), [eventId]);
  });

  it("deletes on export_delete and treats 410 as done", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedGoogleConnector(t, { direction: "export" });
    const eventId = await seedEvent(t, communityProfileId, { publicationState: "draft_private" });
    await t.run((ctx) => ctx.db.insert("eventSyncLinks", { connectorId, eventId, externalId: "g1", state: "linked", createdAt: NOW, updatedAt: NOW }));
    const fake = fakeFetch(() => new Response("", { status: 410 }));
    const job = await runSyncJob(t, { connectorId, kind: "export_delete", eventId });
    fake.restore();
    assert.equal(fake.calls[0].method, "DELETE");
    assert.equal(job.state, "done");
  });

  it("leaves no tag behind from nested markup", () => {
    const fields = fieldsFromGoogleEvent(googleItem({ description: "Doors<br><<b>script>alert(1)<</b>/script>" }), "UTC", SITE);
    assert.doesNotMatch(fields.summary!, /<[^>]*>/);
    assert.equal(fields.summary, "Doors\nscript>alert(1)/script>");
  });

  it("reads descriptions edited in Google's UI as plain text, and tolerates an item with no times", () => {
    const url = SITE + "/basic-nights/events/bass-temple-nov-7";
    const fields = fieldsFromGoogleEvent(googleItem({
      summary: "T".repeat(130),
      description: `Line one<br>Line &amp; two</p><p><b>bold</b>&nbsp;x &lt;3<br><br><a href="${url}">${url}</a>`,
    }), "UTC", SITE);
    assert.equal(fields.summary, "Line one\nLine & two\nbold x <3");
    assert.equal(fields.title, "T".repeat(120));
    const bare = fieldsFromGoogleEvent({ id: "g1", status: "cancelled", updated: "2026-11-02T11:00:00.000Z" }, "UTC", SITE);
    assert.deepEqual(bare, { title: null, eventDate: null, timeTba: null, timezone: null, start: null, end: null, venueLabel: null, summary: null });
  });
});

describe("candidateFromConnectorFields", () => {
  it("builds a connector candidate whose dates round-trip through candidatePatch", () => {
    const candidate = candidateFromConnectorFields("google_calendar", {
      communitySlug: "basic-nights", title: "Bass Temple", eventDate: "2026-11-07", timeTba: false, timezone: "America/New_York",
      start: { time: "22:00" }, end: { time: "01:00", dayOffset: 1 }, venueLabel: null, summary: "Weekly bass night.",
    }, { kind: "new" });
    assert.deepEqual(candidate.event, {
      title: "Bass Temple", communitySlug: "basic-nights", eventDate: "2026-11-07", start: "22:00", end: "01:00", startDate: "2026-11-07", endDate: "2026-11-08",
      timezone: "America/New_York", venueLabel: null, summary: "Weekly bass night.", sourceUrl: null,
    });
    assert.deepEqual([candidate.lineup, candidate.questions, candidate.decision], [[], [], { kind: "new" }]);
    assert.deepEqual(candidate.evidence.map((row) => row.fieldPath).sort(), ["event.communitySlug", "event.end", "event.eventDate", "event.start", "event.summary", "event.timeTba", "event.timezone", "event.title", "event.venueLabel"]);
    assert.ok(candidate.evidence.every((row) => row.origin === "connector" && row.assessment === "explicit" && row.excerpt === null));
    assert.deepEqual(candidatePatch(candidate).tentative?.end, { time: "01:00", dayOffset: 1 });
  });
});
