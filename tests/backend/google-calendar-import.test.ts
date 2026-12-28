import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { convexTest, type TestConvex } from "convex-test";
import { carriedFieldsHash } from "../../convex/_eventConnectors";
import { api, internal } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { type GoogleCalendarEvent, type GoogleEventBody } from "../../convex/_googleCalendar";
import { correctionFields } from "../../convex/eventCorrections";
import { fieldsFromGoogleEvent } from "../../convex/eventSyncKinds/googleCalendar";
import {
  fakeFetch,
  googleItem,
  modules,
  NOW,
  schema,
  seedEvent,
  seedGoogleConnector,
  runSyncJob,
  setupEnv,
  SITE,
} from "./_googleCalendarFixture";

describe("google calendar import", () => {
  beforeEach(setupEnv);
  const importItem = (t: TestConvex<typeof schema>, connectorId: Id<"eventConnectors">, item: GoogleCalendarEvent) =>
    runSyncJob(t, { connectorId, kind: "import_item", payload: { item, calendarTimeZone: "America/New_York" } });

  const applyImport = (t: TestConvex<typeof schema>, connectorId: Id<"eventConnectors">, item: GoogleCalendarEvent) =>
    t.mutation(internal.googleCalendarConnector.applyImport, { connectorId, item, calendarTimeZone: "America/New_York" });

  it("ignores its own export coming back", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedGoogleConnector(t, { direction: "bidirectional" });
    const eventId = await seedEvent(t, communityProfileId);
    const event = (await t.run((ctx) => ctx.db.get(eventId)))!;
    await t.run((ctx) => ctx.db.insert("eventSyncLinks", { connectorId, eventId, externalId: "g1", state: "linked", lastExportedHash: carriedFieldsHash("google_calendar", fieldsFromGoogleEvent(googleItem(), "America/New_York", SITE)), createdAt: NOW, updatedAt: NOW }));
    assert.equal(await applyImport(t, connectorId, googleItem({ updated: "2026-11-02T11:59:59.000Z" })), "skipped_echo");
    assert.equal((await t.run((ctx) => ctx.db.get(eventId)))!.updatedAt, event.updatedAt);
  });

  it("bidirectional: a newer external edit wins", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedGoogleConnector(t, { direction: "bidirectional" });
    const eventId = await seedEvent(t, communityProfileId, { updatedAt: NOW - 60_000 });
    await t.run((ctx) => ctx.db.insert("eventSyncLinks", { connectorId, eventId, externalId: "g1", state: "linked", createdAt: NOW, updatedAt: NOW }));
    assert.equal(await applyImport(t, connectorId, googleItem({ summary: "Bass Temple Late", updated: "2026-11-02T11:59:59.000Z" })), "updated");
    assert.equal((await t.run((ctx) => ctx.db.get(eventId)))!.title, "Bass Temple Late");
  });

  it("bidirectional: a newer VRDex edit wins and the link records the external time", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedGoogleConnector(t, { direction: "bidirectional" });
    const eventId = await seedEvent(t, communityProfileId, { updatedAt: NOW });
    const linkId = await t.run((ctx) => ctx.db.insert("eventSyncLinks", { connectorId, eventId, externalId: "g1", state: "linked", createdAt: NOW, updatedAt: NOW }));
    assert.equal(await applyImport(t, connectorId, googleItem({ summary: "Bass Temple Late", updated: "2026-11-02T11:00:00.000Z" })), "skipped_stale");
    assert.equal((await t.run((ctx) => ctx.db.get(eventId)))!.title, "Bass Temple");
    assert.equal((await t.run((ctx) => ctx.db.query("eventIntakeDrafts").collect())).length, 0);
    assert.equal((await t.run((ctx) => ctx.db.get(linkId)))!.externalUpdatedAt, Date.parse("2026-11-02T11:00:00.000Z"));
  });

  it("flags, never cancels, on an inbound cancellation", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedGoogleConnector(t, { direction: "import" });
    const eventId = await seedEvent(t, communityProfileId);
    const linkId = await t.run((ctx) => ctx.db.insert("eventSyncLinks", { connectorId, eventId, externalId: "g1", state: "linked", createdAt: NOW, updatedAt: NOW }));
    await importItem(t, connectorId, googleItem({ status: "cancelled", updated: "2026-11-02T11:59:59.000Z" }));
    assert.equal((await t.run((ctx) => ctx.db.get(linkId)))!.state, "external_deleted");
    assert.equal((await t.run((ctx) => ctx.db.get(eventId)))!.eventStatus, "scheduled");
  });

  it("ignores the inbound echo of a VRDex cancellation", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedGoogleConnector(t, { direction: "bidirectional" });
    const eventId = await seedEvent(t, communityProfileId, { eventStatus: "cancelled" });
    const linkId = await t.run((ctx) => ctx.db.insert("eventSyncLinks", { connectorId, eventId, externalId: "g1", state: "linked", createdAt: NOW, updatedAt: NOW }));
    assert.equal((await importItem(t, connectorId, googleItem({ status: "cancelled", updated: "2026-11-02T11:59:59.000Z" }))).state, "done");
    assert.equal((await t.run((ctx) => ctx.db.get(linkId)))!.state, "linked");
  });

  it("skips past items and recurring instances beyond 60 days", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId } = await seedGoogleConnector(t, { direction: "import", mode: "hold" });
    const past = await importItem(t, connectorId, googleItem({ id: "past", start: { dateTime: "2026-10-30T20:00:00-04:00" }, end: { dateTime: "2026-10-30T23:00:00-04:00" } }));
    const far = await importItem(t, connectorId, googleItem({ id: "far", recurringEventId: "series-1", start: { dateTime: "2027-01-08T20:00:00-05:00" }, end: { dateTime: "2027-01-08T23:00:00-05:00" } }));
    assert.deepEqual([past.state, far.state], ["done", "done"]);
    assert.equal((await t.run((ctx) => ctx.db.query("eventSyncLinks").collect())).length, 0);
  });

  it("reconcile links by date and title without creating", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedGoogleConnector(t, { direction: "bidirectional" });
    const eventId = await seedEvent(t, communityProfileId);
    const other = googleItem({ id: "g2", summary: "Other Night", start: { dateTime: "2026-11-08T20:00:00-05:00" }, end: { dateTime: "2026-11-08T23:00:00-05:00" } });
    const fake = fakeFetch(({ url }) => url.pathname.endsWith("/watch")
      ? Response.json({ resourceId: "res-1", expiration: String(NOW + 604_800_000) })
      : Response.json({ items: [googleItem({ summary: "BASS TEMPLE" }), other], timeZone: "America/New_York" }));
    await runSyncJob(t, { connectorId, kind: "reconcile" });
    fake.restore();
    const links = await t.run((ctx) => ctx.db.query("eventSyncLinks").collect());
    assert.deepEqual(links.map((l) => [l.externalId, l.eventId]), [["g1", eventId]]);
    assert.equal((await t.run((ctx) => ctx.db.query("events").collect())).length, 1);
    const jobs = await t.run((ctx) => ctx.db.query("eventSyncJobs").collect());
    assert.deepEqual(jobs.filter((j) => j.kind === "import_item").map((j) => (j.payload as { item: GoogleCalendarEvent }).item.id), ["g2"]);
    const target = (await t.run((ctx) => ctx.db.get(connectorId)))!.target;
    assert.deepEqual([target.watchResourceId, target.watchExpiresAt, target.watchRenewedAt], ["res-1", NOW + 604_800_000, NOW]);
    assert.ok(target.watchChannelId);
  });

  // Ruling C1: the runner's generic step queues both before the kind links `matched`.
  it("a rejected watch does not fail a reconcile whose imports committed", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId } = await seedGoogleConnector(t, { direction: "import" });
    const fake = fakeFetch(({ url }) => url.pathname.endsWith("/watch")
      ? new Response("", { status: 500 })
      : Response.json({ items: [googleItem()], timeZone: "America/New_York" }));
    const job = await runSyncJob(t, { connectorId, kind: "reconcile" });
    fake.restore();
    assert.equal(job.state, "done");
    assert.equal((await t.run((ctx) => ctx.db.get(connectorId)))!.target.watchChannelId, undefined);
    assert.ok((await t.run((ctx) => ctx.db.query("eventSyncJobs").collect())).some((j) => j.kind === "import_item"));
  });

  it("a bad item goes to its own job and the sync token still moves", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedGoogleConnector(t, { direction: "import", target: { calendarId: "cal-1", syncToken: "tok-0" } });
    const eventId = await seedEvent(t, communityProfileId);
    await t.run((ctx) => ctx.db.insert("eventSyncLinks", { connectorId, eventId, externalId: "g1", state: "linked", createdAt: NOW, updatedAt: NOW }));
    const zone = "Customized Time Zone";
    const badZone = googleItem({ id: "g-tz", start: { dateTime: "2026-11-09T20:00:00-05:00", timeZone: zone }, end: { dateTime: "2026-11-09T23:00:00-05:00", timeZone: zone } });
    const badTitle = googleItem({ summary: "X", updated: "2026-11-02T11:59:59.000Z" });
    const good = googleItem({ id: "g2", summary: "Fresh Night", start: { dateTime: "2026-11-10T20:00:00-05:00" }, end: { dateTime: "2026-11-10T23:00:00-05:00" } });
    const fake = fakeFetch(() => Response.json({ items: [badZone, badTitle, good], nextSyncToken: "tok-1", timeZone: "America/New_York" }));
    const poll = await runSyncJob(t, { connectorId, kind: "import_poll" });
    fake.restore();
    assert.equal(poll.state, "done");
    assert.equal((await t.run((ctx) => ctx.db.get(connectorId)))!.target.syncToken, "tok-1");
    assert.ok((await t.run((ctx) => ctx.db.query("eventSyncLinks").collect())).some((link) => link.externalId === "g2"));
    const queued = (await t.run((ctx) => ctx.db.query("eventSyncJobs").collect())).filter((job) => job.kind === "import_item");
    assert.deepEqual(queued.map((job) => [job.state, job.payload]), [["pending", { item: badZone, calendarTimeZone: "America/New_York" }], ["pending", { item: badTitle, calendarTimeZone: "America/New_York" }]]);
    await t.action(internal.eventSync.runJob, { jobId: queued[0]._id });
    const retried = (await t.run((ctx) => ctx.db.get(queued[0]._id)))!;
    assert.deepEqual([retried.state, retried.attempts], ["pending", 1]);
  });

  it("an item the mapper cannot read does not fail a reconcile, and gets no job", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId } = await seedGoogleConnector(t, { direction: "import" });
    const zone = "Customized Time Zone";
    const bad = googleItem({ id: "g-tz", start: { dateTime: "2026-11-09T20:00:00-05:00", timeZone: zone }, end: { dateTime: "2026-11-09T23:00:00-05:00", timeZone: zone } });
    const good = googleItem({ id: "g2", summary: "Fresh Night", start: { dateTime: "2026-11-10T20:00:00-05:00" }, end: { dateTime: "2026-11-10T23:00:00-05:00" } });
    const fake = fakeFetch(({ url }) => url.pathname.endsWith("/watch")
      ? Response.json({ resourceId: "res-1", expiration: String(NOW + 604_800_000) })
      : Response.json({ items: [bad, good], timeZone: "America/New_York" }));
    const job = await runSyncJob(t, { connectorId, kind: "reconcile" });
    fake.restore();
    assert.equal(job.state, "done");
    const jobs = (await t.run((ctx) => ctx.db.query("eventSyncJobs").collect())).filter((j) => j.kind === "import_item");
    assert.deepEqual(jobs.map((j) => (j.payload as { item: GoogleCalendarEvent }).item.id), ["g2"]);
  });

  it("reconcile fails on a missing SITE_URL instead of reading it as an unreadable item", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId } = await seedGoogleConnector(t, { direction: "import" });
    delete process.env.SITE_URL;
    const fake = fakeFetch(() => Response.json({ items: [googleItem()], timeZone: "America/New_York" }));
    const job = await runSyncJob(t, { connectorId, kind: "reconcile" });
    fake.restore();
    assert.notEqual(job.state, "done");
    assert.match(job.lastError ?? "", /SITE_URL_MISSING/);
  });

  it("reconcile never links a private or confidential item to a public event", async () => {
    for (const visibility of ["private", "confidential"] as const) {
      const t = convexTest({ schema, modules });
      const { connectorId, communityProfileId } = await seedGoogleConnector(t, { direction: "bidirectional" });
      await seedEvent(t, communityProfileId);
      const fake = fakeFetch(({ url }) => url.pathname.endsWith("/watch")
        ? Response.json({ resourceId: "res-1", expiration: String(NOW + 604_800_000) })
        : Response.json({ items: [googleItem({ visibility })], timeZone: "America/New_York" }));
      await runSyncJob(t, { connectorId, kind: "reconcile" });
      fake.restore();
      assert.equal((await t.run((ctx) => ctx.db.query("eventSyncLinks").collect())).length, 0);
      assert.equal((await t.run((ctx) => ctx.db.query("eventSyncJobs").collect())).filter((j) => j.kind === "import_item").length, 0);
    }
  });

  it("reconcile queues only what the import window allows", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId } = await seedGoogleConnector(t, { direction: "import" });
    const instance = (id: string, date: string) => googleItem({ id, summary: "Club Night", recurringEventId: "series-1", start: { dateTime: `${date}T20:00:00-05:00` }, end: { dateTime: `${date}T23:00:00-05:00` } });
    const fake = fakeFetch(({ url }) => url.pathname.endsWith("/watch")
      ? Response.json({ resourceId: "res-1", expiration: String(NOW + 604_800_000) })
      : Response.json({ items: [instance("near", "2026-12-30"), instance("far", "2027-01-20")], timeZone: "America/New_York" }));
    await runSyncJob(t, { connectorId, kind: "reconcile" });
    fake.restore();
    const jobs = (await t.run((ctx) => ctx.db.query("eventSyncJobs").collect())).filter((j) => j.kind === "import_item");
    assert.deepEqual(jobs.map((j) => (j.payload as { item: GoogleCalendarEvent }).item.id), ["near"]);
  });

  it("never imports private or confidential items, and still flags their cancellation", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedGoogleConnector(t, { direction: "import", mode: "hold", target: { calendarId: "cal-1", syncToken: "tok-0" } });
    const day = (date: string) => ({ start: { dateTime: `${date}T20:00:00-05:00` }, end: { dateTime: `${date}T23:00:00-05:00` } });
    const items = [
      googleItem({ id: "g-private", visibility: "private", summary: "Dentist", ...day("2026-11-09") }),
      googleItem({ id: "g-confidential", visibility: "confidential", summary: "Therapy", ...day("2026-11-10") }),
      googleItem({ id: "g-public", visibility: "public", summary: "Club Night", ...day("2026-11-11") }),
    ];
    const fake = fakeFetch(() => Response.json({ items, nextSyncToken: "tok-1", timeZone: "America/New_York" }));
    await runSyncJob(t, { connectorId, kind: "import_poll" });
    fake.restore();
    assert.deepEqual((await t.run((ctx) => ctx.db.query("eventSyncLinks").collect())).map((link) => link.externalId), ["g-public"]);
    const eventId = await seedEvent(t, communityProfileId);
    const linkId = await t.run((ctx) => ctx.db.insert("eventSyncLinks", { connectorId, eventId, externalId: "g1", state: "linked", createdAt: NOW, updatedAt: NOW }));
    assert.equal(await applyImport(t, connectorId, googleItem({ status: "cancelled", visibility: "private", updated: "2026-11-02T11:59:59.000Z" })), "flagged");
    assert.equal((await t.run((ctx) => ctx.db.get(linkId)))!.state, "external_deleted");
  });

  it("does not link a Google item to an event that is not public", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedGoogleConnector(t, { direction: "import" });
    await seedEvent(t, communityProfileId, { publicationState: "draft_private" });
    const fake = fakeFetch(({ url }) => url.pathname.endsWith("/watch")
      ? Response.json({ resourceId: "res-1", expiration: String(NOW + 604_800_000) })
      : Response.json({ items: [googleItem()], timeZone: "America/New_York" }));
    await runSyncJob(t, { connectorId, kind: "reconcile" });
    fake.restore();
    assert.equal((await t.run((ctx) => ctx.db.query("eventSyncLinks").collect())).length, 0);
    assert.ok((await t.run((ctx) => ctx.db.query("eventSyncJobs").collect())).some((j) => j.kind === "import_item"));
  });

  it("flags a cancelled held item, and a restored one goes back behind its draft", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, staffUserId } = await seedGoogleConnector(t, { direction: "import" });
    const linkId = await t.run(async (ctx) => {
      const draftId = await ctx.db.insert("eventIntakeDrafts", { actorUserId: staffUserId, connectorId, version: 1, fields: { title: "Held" }, provenance: [], createdAt: NOW, updatedAt: NOW, expiresAt: NOW + 86_400_000 });
      return await ctx.db.insert("eventSyncLinks", { connectorId, draftId, externalId: "g1", state: "linked", createdAt: NOW, updatedAt: NOW });
    });
    assert.equal(await applyImport(t, connectorId, googleItem({ status: "cancelled" })), "flagged");
    assert.equal((await t.run((ctx) => ctx.db.get(linkId)))!.state, "external_deleted");
    assert.equal(await applyImport(t, connectorId, googleItem({ updated: "2026-11-02T11:30:00.000Z" })), "skipped_pending_draft");
    assert.equal((await t.run((ctx) => ctx.db.get(linkId)))!.state, "linked");
  });

  const staff = (t: TestConvex<typeof schema>) => t.withIdentity({ subject: "staff", issuer: "test", tokenIdentifier: "test|staff" });

  it("a dismissed item stays out until Google changes it", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId } = await seedGoogleConnector(t, { direction: "import", mode: "hold" });
    assert.equal(await applyImport(t, connectorId, googleItem()), "draft");
    const [link] = await t.run((ctx) => ctx.db.query("eventSyncLinks").collect());
    await staff(t).mutation(api.eventIntakeHeld.dismiss, { draftId: link.draftId! });
    assert.equal(await applyImport(t, connectorId, googleItem()), "unchanged");
    assert.equal((await t.run((ctx) => ctx.db.get(link._id)))!.draftId, undefined);
    assert.equal(await applyImport(t, connectorId, googleItem({ summary: "Bass Temple Late", updated: "2026-11-02T11:30:00.000Z" })), "draft");
    const refiled = (await t.run((ctx) => ctx.db.get(link._id)))!;
    assert.ok(refiled.draftId && refiled.draftId !== link.draftId);
    assert.equal((await staff(t).query(api.eventInventory.listHeldImports, {})).length, 1);
  });

  it("publishing a cancelled held item makes no second Google copy", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId } = await seedGoogleConnector(t, { direction: "bidirectional", mode: "hold" });
    assert.equal(await applyImport(t, connectorId, googleItem()), "draft");
    assert.equal(await applyImport(t, connectorId, googleItem({ status: "cancelled", updated: "2026-11-02T11:30:00.000Z" })), "flagged");
    const [held] = await t.run((ctx) => ctx.db.query("eventSyncLinks").collect());
    const { eventId } = await staff(t).mutation(api.eventIntakeHeld.publish, { draftId: held.draftId! });
    const job = await t.run(async (ctx) => (await ctx.db.query("eventSyncJobs").collect()).find((row) => row.eventId === eventId && row.state === "pending")!);
    const fake = fakeFetch(() => new Response("", { status: 500 }));
    await t.action(internal.eventSync.runJob, { jobId: job._id });
    fake.restore();
    assert.deepEqual(fake.calls, []);
    const links = await t.run((ctx) => ctx.db.query("eventSyncLinks").collect());
    assert.deepEqual(links.map((link) => [link.externalId, link.state, link.eventId, link.draftId]), [["g1", "external_deleted", eventId, undefined]]);
    assert.deepEqual((await staff(t).query(api.eventInventory.listHeldImports, {})).map((row) => row.kind), ["flag"]);
  });

  it("a restored item relinks, and exports resume", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedGoogleConnector(t, { direction: "bidirectional" });
    const eventId = await seedEvent(t, communityProfileId);
    const linkId = await t.run((ctx) => ctx.db.insert("eventSyncLinks", {
      connectorId, eventId, externalId: "g1", state: "external_deleted", flagReviewedAt: NOW, externalUpdatedAt: Date.parse("2026-11-02T10:00:00.000Z"),
      lastExportedHash: carriedFieldsHash("google_calendar", fieldsFromGoogleEvent(googleItem(), "America/New_York", SITE)), createdAt: NOW, updatedAt: NOW,
    }));
    assert.equal(await applyImport(t, connectorId, googleItem({ updated: "2026-11-02T11:59:59.000Z" })), "skipped_echo");
    const restored = (await t.run((ctx) => ctx.db.get(linkId)))!;
    assert.deepEqual([restored.state, restored.flagReviewedAt], ["linked", undefined]);
    const fake = fakeFetch(() => Response.json(googleItem()));
    await runSyncJob(t, { connectorId, kind: "export_upsert", eventId });
    fake.restore();
    assert.ok(fake.calls.some((c) => c.method === "PATCH"));
  });

  it("a venue past the import cap still echoes", async () => {
    for (const mode of ["hold", "autopublish"] as const) {
      const t = convexTest({ schema, modules });
      // A space at the cap: the read-back trims it, so the hash must too.
      const venue = "V".repeat(119) + " " + "V".repeat(30);
      const { connectorId, communityProfileId } = await seedGoogleConnector(t, { direction: "bidirectional", mode });
      const eventId = await seedEvent(t, communityProfileId, { venueLabel: venue });
      const lastExportedHash = await t.run(async (ctx) => carriedFieldsHash("google_calendar", await correctionFields(ctx.db, (await ctx.db.get(eventId))!)));
      await t.run((ctx) => ctx.db.insert("eventSyncLinks", { connectorId, eventId, externalId: "g1", state: "linked", lastExportedHash, createdAt: NOW, updatedAt: NOW }));
      assert.equal(await applyImport(t, connectorId, googleItem({ location: venue, updated: "2026-11-02T11:59:59.000Z" })), "skipped_echo");
      assert.equal((await t.run((ctx) => ctx.db.get(eventId)))!.venueLabel, venue);
    }
  });

  it("reconcile queues exports for unlinked upcoming events", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedGoogleConnector(t, { direction: "export" });
    const matched = await seedEvent(t, communityProfileId);
    const fresh = await seedEvent(t, communityProfileId, { title: "Fresh Night", slug: "fresh-night", eventDate: "2026-11-09", startAt: Date.parse("2026-11-10T01:00:00.000Z"), endAt: undefined, sortAt: Date.parse("2026-11-10T01:00:00.000Z") });
    await seedEvent(t, communityProfileId, { title: "Old Night", slug: "old-night", eventDate: "2026-10-20", startAt: Date.parse("2026-10-21T00:00:00.000Z"), sortAt: Date.parse("2026-10-21T00:00:00.000Z") });
    await seedEvent(t, communityProfileId, { title: "Private Night", slug: "private-night", eventDate: "2026-11-10", publicationState: "draft_private", startAt: Date.parse("2026-11-11T01:00:00.000Z"), sortAt: Date.parse("2026-11-11T01:00:00.000Z") });
    await t.run((ctx) => ctx.db.patch(matched, { sortAt: Date.parse("2026-11-08T01:00:00.000Z") }));
    const fake = fakeFetch(() => Response.json({ items: [googleItem()], timeZone: "America/New_York" }));
    await runSyncJob(t, { connectorId, kind: "reconcile" });
    fake.restore();
    const jobs = (await t.run((ctx) => ctx.db.query("eventSyncJobs").collect())).filter((j) => j.state === "pending").sort((a, b) => a.dueAt - b.dueAt);
    assert.deepEqual(jobs.map((j) => [j.kind, j.eventId]), [["export_upsert", matched], ["export_upsert", fresh]]);
  });

  it("full resync on 410 stores the fresh sync token and imports the items", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId } = await seedGoogleConnector(t, { direction: "import", mode: "hold", target: { calendarId: "cal-1", syncToken: "stale-token" } });
    const fresh = googleItem({ id: "g-new", summary: "Fresh Night", start: { dateTime: "2026-11-09T20:00:00-05:00" }, end: { dateTime: "2026-11-09T23:00:00-05:00" }, description: undefined });
    const fake = fakeFetch(({ url }) => url.searchParams.get("syncToken") === "stale-token"
      ? new Response("", { status: 410 })
      : Response.json({ items: [fresh], nextSyncToken: "fresh-token", timeZone: "America/New_York" }));
    await runSyncJob(t, { connectorId, kind: "import_poll" });
    fake.restore();
    assert.equal(fake.calls[1].url.searchParams.has("syncToken"), false);
    assert.equal(fake.calls[1].url.searchParams.has("timeMin"), false);
    assert.equal((await t.run((ctx) => ctx.db.get(connectorId)))!.target.syncToken, "fresh-token");
    const [link] = await t.run((ctx) => ctx.db.query("eventSyncLinks").collect());
    assert.equal(link.externalId, "g-new");
    assert.ok(link.draftId);
  });

  it("a resync after a 410 still sees deletions, and only polls ask for them", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedGoogleConnector(t, { direction: "import", target: { calendarId: "cal-1", syncToken: "stale-token" } });
    const eventId = await seedEvent(t, communityProfileId);
    const linkId = await t.run((ctx) => ctx.db.insert("eventSyncLinks", { connectorId, eventId, externalId: "g1", state: "linked", externalUpdatedAt: Date.parse("2026-11-02T10:00:00.000Z"), createdAt: NOW, updatedAt: NOW }));
    const gone = { id: "g1", status: "cancelled", updated: "2026-11-02T11:59:59.000Z" };
    const fake = fakeFetch(({ url }) => {
      if (url.pathname.endsWith("/watch")) return Response.json({ resourceId: "res-1", expiration: String(NOW + 604_800_000) });
      if (url.searchParams.get("syncToken") === "stale-token") return new Response("", { status: 410 });
      // Google's default: a list with no sync token hides deleted items.
      return Response.json({ items: url.searchParams.get("showDeleted") === "true" ? [gone] : [], nextSyncToken: "fresh-token", timeZone: "America/New_York" });
    });
    await runSyncJob(t, { connectorId, kind: "import_poll" });
    assert.deepEqual(fake.calls.map((c) => c.url.searchParams.get("showDeleted")), ["true", "true"]);
    assert.equal((await t.run((ctx) => ctx.db.get(linkId)))!.state, "external_deleted");
    await runSyncJob(t, { connectorId, kind: "reconcile" });
    fake.restore();
    const reconcileList = fake.calls.find((c) => c.url.searchParams.has("timeMin"))!;
    assert.equal(reconcileList.url.searchParams.has("showDeleted"), false);
  });

  it("records an edit it put in the pending draft on the link", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, staffUserId } = await seedGoogleConnector(t, { direction: "import" });
    const { draftId, linkId } = await t.run(async (ctx) => {
      const draftId = await ctx.db.insert("eventIntakeDrafts", { actorUserId: staffUserId, connectorId, version: 1, fields: { title: "Held" }, provenance: [], createdAt: NOW, updatedAt: NOW, expiresAt: NOW + 86_400_000 });
      return { draftId, linkId: await ctx.db.insert("eventSyncLinks", { connectorId, draftId, externalId: "g1", state: "linked", createdAt: NOW, updatedAt: NOW }) };
    });
    const item = googleItem({ recurringEventId: "series-1" });
    assert.equal(await applyImport(t, connectorId, item), "skipped_pending_draft");
    const link = (await t.run((ctx) => ctx.db.get(linkId)))!;
    assert.deepEqual([link.externalUpdatedAt, link.lastImportedAt, link.externalSeriesId, link.draftId], [Date.parse(item.updated), NOW, "series-1", draftId]);
    assert.equal((await t.run((ctx) => ctx.db.get(draftId)))!.fields.tentative?.title, "Bass Temple");
  });

  const moved = (updated: string) => googleItem({
    summary: "Bass Temple Late", start: { dateTime: "2026-11-07T21:00:00-05:00", timeZone: "America/New_York" }, end: { dateTime: "2026-11-07T23:30:00-05:00", timeZone: "America/New_York" }, updated,
  });
  const movedStart = Date.parse("2026-11-08T02:00:00.000Z");

  it("a new held item picks up a later Google edit, and Publish carries it under staff's saves", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId } = await seedGoogleConnector(t, { direction: "bidirectional", mode: "hold" });
    assert.equal(await applyImport(t, connectorId, googleItem()), "draft");
    const [{ draftId }] = await t.run((ctx) => ctx.db.query("eventSyncLinks").collect());
    await staff(t).mutation(api.eventIntake.saveEventIntakeDraft, { draftId: draftId!, expectedVersion: 1, patch: { venueLabel: "Staff Hall" } });
    const edit = moved("2026-11-02T11:30:00.000Z");
    assert.equal(await applyImport(t, connectorId, edit), "skipped_pending_draft");
    const [row] = await staff(t).query(api.eventInventory.listHeldImports, {});
    assert.equal(row.kind, "new");
    assert.deepEqual(row.kind === "new" && [row.title, row.schedule.kind === "timed" && row.schedule.startAt], ["Bass Temple Late", movedStart]);
    const { eventId } = await staff(t).mutation(api.eventIntakeHeld.publish, { draftId: draftId! });
    const event = (await t.run((ctx) => ctx.db.get(eventId)))!;
    assert.deepEqual([event.title, event.startAt, event.venueLabel], ["Bass Temple Late", movedStart, "Staff Hall"]);
    assert.equal(await applyImport(t, connectorId, edit), "unchanged");
  });

  it("a proposed update picks up a later Google edit, so the queued export cannot undo it", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedGoogleConnector(t, { direction: "bidirectional", mode: "hold" });
    const eventId = await seedEvent(t, communityProfileId);
    const linkId = await t.run((ctx) => ctx.db.insert("eventSyncLinks", { connectorId, eventId, externalId: "g1", state: "linked", createdAt: NOW, updatedAt: NOW }));
    assert.equal(await applyImport(t, connectorId, googleItem({ summary: "Bass Temple Early", updated: "2026-11-02T11:59:30.000Z" })), "draft");
    const edit = moved("2026-11-02T11:59:40.000Z");
    assert.equal(await applyImport(t, connectorId, edit), "skipped_pending_draft");
    const [row] = await staff(t).query(api.eventInventory.listHeldImports, {});
    assert.deepEqual(row.kind === "update" && row.changes.filter(({ field }) => field === "title" || field === "start").map(({ field, after }) => [field, after]), [["title", "Bass Temple Late"], ["start", movedStart]]);
    const { draftId } = (await t.run((ctx) => ctx.db.get(linkId)))!;
    await staff(t).mutation(api.eventIntakeHeld.publish, { draftId: draftId! });
    const event = (await t.run((ctx) => ctx.db.get(eventId)))!;
    assert.deepEqual([event.title, event.startAt], ["Bass Temple Late", movedStart]);
    assert.ok((await t.run((ctx) => ctx.db.query("eventSyncJobs").collect())).some((job) => job.kind === "export_upsert" && job.eventId === eventId && job.state === "pending"));
    assert.equal(await applyImport(t, connectorId, edit), "unchanged");
  });

  it("a dismissed draft that held the edit stays out", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId } = await seedGoogleConnector(t, { direction: "import", mode: "hold" });
    assert.equal(await applyImport(t, connectorId, googleItem()), "draft");
    const edit = moved("2026-11-02T11:30:00.000Z");
    assert.equal(await applyImport(t, connectorId, edit), "skipped_pending_draft");
    const [{ draftId }] = await t.run((ctx) => ctx.db.query("eventSyncLinks").collect());
    await staff(t).mutation(api.eventIntakeHeld.dismiss, { draftId: draftId! });
    assert.equal(await applyImport(t, connectorId, edit), "unchanged");
  });

  it("skips an item longer than the intake's day range", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId } = await seedGoogleConnector(t, { direction: "import", mode: "hold" });
    assert.equal(await applyImport(t, connectorId, googleItem({ end: { dateTime: "2026-11-16T23:00:00-05:00" } })), "skipped");
  });

  it("treats the inbound deletion of a VRDex retraction as an echo", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedGoogleConnector(t, { direction: "bidirectional" });
    const eventId = await seedEvent(t, communityProfileId, { publicationState: "draft_private" });
    const linkId = await t.run((ctx) => ctx.db.insert("eventSyncLinks", { connectorId, eventId, externalId: "g1", state: "vrdex_retracted", createdAt: NOW, updatedAt: NOW }));
    assert.equal(await applyImport(t, connectorId, { id: "g1", status: "cancelled" } as GoogleCalendarEvent), "cancel_echo");
    assert.equal((await t.run((ctx) => ctx.db.get(linkId)))!.state, "vrdex_retracted");
  });

  // ponytail ceiling (one local hour a year): the candidate cannot carry occurrence, so the echo files a held draft, never a loop.
  it("an echo of a fall-back-hour event writes nothing to the event and queues no export", async (context) => {
    context.mock.timers.setTime(Date.parse("2026-10-25T12:00:00.000Z"));
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedGoogleConnector(t, { direction: "bidirectional" });
    const eventId = await seedEvent(t, communityProfileId, { eventDate: "2026-11-01", startAt: Date.parse("2026-11-01T06:30:00.000Z"), endAt: Date.parse("2026-11-01T09:00:00.000Z"), updatedAt: Date.now() - 60_000 });
    const before = (await t.run((ctx) => ctx.db.get(eventId)))!;
    let sent: GoogleEventBody | undefined;
    const fake = fakeFetch(({ method, body }) => {
      if (method === "GET") return Response.json({ items: [], timeZone: "America/New_York" });
      sent = body as GoogleEventBody;
      return Response.json({ ...googleItem({ id: "created-1" }), ...sent });
    });
    await runSyncJob(t, { connectorId, kind: "export_upsert", eventId });
    fake.restore();
    const echo = { ...googleItem({ id: "created-1" }), ...sent!, updated: new Date(Date.now() + 1_000).toISOString() };
    assert.equal(await applyImport(t, connectorId, echo), "draft");
    const after = (await t.run((ctx) => ctx.db.get(eventId)))!;
    assert.deepEqual([after.updatedAt, after.startAt], [before.updatedAt, before.startAt]);
    const pending = (await t.run((ctx) => ctx.db.query("eventSyncJobs").collect())).filter((j) => j.state === "pending");
    assert.equal(pending.length, 0);
  });
});

describe("google calendar listing", () => {
  beforeEach(setupEnv);

  it("stores only the fields the mapper reads, so foreign keys cannot stall an import", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId } = await seedGoogleConnector(t, { direction: "import", mode: "hold" });
    const item = { ...googleItem(), attendees: [{ email: "guest@example.com" }], organizer: { email: "host@example.com" }, extendedProperties: { private: { $weird: "x" } } };
    const fake = fakeFetch(({ url }) => url.pathname.endsWith("/watch")
      ? Response.json({ resourceId: "res-1", expiration: String(NOW + 604_800_000) })
      : Response.json({ items: [item], timeZone: "America/New_York" }));
    await runSyncJob(t, { connectorId, kind: "reconcile" });
    fake.restore();
    const job = (await t.run((ctx) => ctx.db.query("eventSyncJobs").collect())).find((j) => j.kind === "import_item")!;
    assert.deepEqual(Object.keys((job.payload as { item: object }).item).sort(), ["description", "end", "id", "location", "start", "status", "summary", "updated"]);
    await t.action(internal.eventSync.runJob, { jobId: job._id });
    assert.equal((await t.run((ctx) => ctx.db.get(job._id)))!.state, "done");
    assert.equal((await t.run((ctx) => ctx.db.query("eventSyncLinks").collect())).length, 1);
  });

  it("asks Google for default events on every list, sync token or not", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId } = await seedGoogleConnector(t, { direction: "import", target: { calendarId: "cal-1", syncToken: "stale-token" } });
    const fake = fakeFetch(({ url }) => url.searchParams.has("syncToken")
      ? new Response("", { status: 410 })
      : Response.json({ items: [], nextSyncToken: "fresh-token", timeZone: "America/New_York" }));
    await runSyncJob(t, { connectorId, kind: "import_poll" });
    fake.restore();
    assert.deepEqual(fake.calls.map((c) => [c.url.searchParams.has("syncToken"), c.url.searchParams.get("eventTypes")]), [[true, "default"], [false, "default"]]);
  });

  it("gives up with a code on a list that never ends", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId } = await seedGoogleConnector(t, { direction: "import" });
    let page = 0;
    const fake = fakeFetch(() => Response.json({ items: [], nextPageToken: `p${++page}`, timeZone: "America/New_York" }));
    const job = await runSyncJob(t, { connectorId, kind: "import_poll" });
    fake.restore();
    assert.equal(fake.calls.length, 200);
    assert.equal(job.lastError, "GOOGLE_PAGE_LIMIT");
  });
});
