import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { convexTest, type TestConvex } from "convex-test";
import type { Doc, Id } from "../../convex/_generated/dataModel";
import { internal } from "../../convex/_generated/api";
import type { VrchatCalendarItem } from "../../convex/_clubOperations";
import { carriedFieldsHash } from "../../convex/_eventConnectors";
import { correctionFields } from "../../convex/eventCorrections";
import { exportPayloadFromEvent, truncateTitle } from "../../convex/eventSyncKinds/vrchatCalendar";
import {
  schema,
  CAL_1,
  EVENT_URL,
  GROUP_ID,
  NOW,
  calId,
  modules,
  operations,
  rerunJob,
  runSyncJob,
  seedEvent,
  seedVrchatConnector,
  setupEnv,
  vrchatItem,
  workerSettle,
} from "./_vrchatCalendarFixture";

describe("vrchat calendar import", () => {
  beforeEach(setupEnv);
  const long = "Bass Temple presents an extremely long night of low frequencies and friends";
  const importItem = (t: TestConvex<typeof schema>, connectorId: Id<"eventConnectors">, item: VrchatCalendarItem) =>
    runSyncJob(t, { connectorId, kind: "import_item", payload: { item } });
  const importIds = async (t: TestConvex<typeof schema>) =>
    (await t.run((ctx) => ctx.db.query("eventSyncJobs").collect())).filter((j) => j.kind === "import_item").map((j) => (j.payload as { item: VrchatCalendarItem }).item.id).sort();
  const at = (date: string) => ({ eventDate: date, startAt: Date.parse(`${date}T23:00:00.000Z`), endAt: Date.parse(`${date}T23:30:00.000Z`) });

  it("poll diff: new and changed items import, unchanged items do not, missing linked items flag", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedVrchatConnector(t, { direction: "import", mode: "hold" });
    const ins = (eventId: Id<"events">, externalId: string, externalUpdatedAt?: number) => t.run((ctx) => ctx.db.insert("eventSyncLinks",
      { connectorId: connectorId!, eventId, externalId, externalUpdatedAt, lastExportedAt: NOW - 3_600_000, state: "linked", createdAt: NOW - 3_600_000, updatedAt: NOW }));
    const changed = await ins(await seedEvent(t, communityProfileId, { slug: "changed", title: "Changed Night", ...at("2026-11-10") }), calId(2), Date.parse("2026-11-01T00:00:00.000Z"));
    await ins(await seedEvent(t, communityProfileId, { slug: "same", title: "Same Night", ...at("2026-11-11") }), calId(3), Date.parse("2026-11-02T11:00:00.000Z"));
    const gone = await ins(await seedEvent(t, communityProfileId, { slug: "gone", title: "Gone Night", ...at("2026-11-12") }), calId(4));
    // A none: link records that no VRChat entry exists, so it is never flagged deleted.
    const noneEvent = await seedEvent(t, communityProfileId, { slug: "none", title: "None Night", ...at("2026-11-13") });
    const none = await ins(noneEvent, "none:" + noneEvent);
    let job = await runSyncJob(t, { connectorId: connectorId!, kind: "import_poll" });
    assert.deepEqual((await operations(t))[0].payload, { kind: "list_calendar_events", from: "2026-11-02T00:00:00.000Z", to: "2027-01-31T00:00:00.000Z" });
    await workerSettle(t, { status: "succeeded", result: { calendarEventsTruncated: false, calendarEvents: [
      vrchatItem({ id: CAL_1, title: "Fresh Night" }), vrchatItem({ id: calId(2), title: "Changed Night Late" }), vrchatItem({ id: calId(3), title: "Same Night" }),
    ] } });
    job = await rerunJob(t, job._id);
    assert.equal(job.state, "done");
    assert.deepEqual(await importIds(t), [CAL_1, calId(2)]);
    assert.equal((await t.run((ctx) => ctx.db.get(gone)))!.state, "external_deleted");
    assert.equal((await t.run((ctx) => ctx.db.get(changed)))!.state, "linked");
    assert.equal((await t.run((ctx) => ctx.db.get(none)))!.state, "linked");
    assert.equal((await t.run((ctx) => ctx.db.get(connectorId!)))!.lastSyncedAt, NOW);
  });

  it("a link exported after the list was read is not flagged, and a truncated list flags nothing", async () => {
    for (const [lastExportedAt, truncated] of [[NOW + 1_000, false], [NOW - 3_600_000, true]] as const) {
      const t = convexTest({ schema, modules });
      const { connectorId, communityProfileId } = await seedVrchatConnector(t, { direction: "bidirectional" });
      const eventId = await seedEvent(t, communityProfileId, at("2026-11-12"));
      const linkId = await t.run((ctx) => ctx.db.insert("eventSyncLinks", { connectorId: connectorId!, eventId, externalId: calId(4), lastExportedAt, state: "linked", createdAt: NOW - 3_600_000, updatedAt: NOW }));
      const job = await runSyncJob(t, { connectorId: connectorId!, kind: "import_poll" });
      await workerSettle(t, { status: "succeeded", result: { calendarEvents: [], calendarEventsTruncated: truncated } });
      assert.equal((await rerunJob(t, job._id)).state, "done");
      assert.equal((await t.run((ctx) => ctx.db.get(linkId)))!.state, "linked");
    }
  });

  it("ignores its own export coming back", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedVrchatConnector(t, { direction: "bidirectional" });
    const eventId = await seedEvent(t, communityProfileId, { title: long, endAt: undefined });
    const event = (await t.run((ctx) => ctx.db.get(eventId)))!;
    const lastExportedHash = carriedFieldsHash("vrchat_calendar", await t.run((ctx) => correctionFields(ctx.db, event)));
    const linkId = await t.run((ctx) => ctx.db.insert("eventSyncLinks", { connectorId: connectorId!, eventId, externalId: CAL_1, state: "linked",
      lastExportedHash, createdAt: NOW, updatedAt: NOW }));
    // The strict item validator has no accessType, so only the fields VRChat hands back are carried over.
    const { title, description, startsAt, endsAt } = exportPayloadFromEvent(event, { eventUrl: EVENT_URL, worldNames: [] });
    const item = vrchatItem({ title, description, startsAt, endsAt, updatedAt: "2026-11-02T11:59:59.000Z" });
    assert.equal(await t.mutation(internal.vrchatCalendarConnector.applyImport, { connectorId: connectorId!, item }), "skipped_echo");
    assert.equal((await t.run((ctx) => ctx.db.get(eventId)))!.updatedAt, event.updatedAt);
    assert.equal((await t.run((ctx) => ctx.db.get(linkId)))!.externalUpdatedAt, Date.parse("2026-11-02T11:59:59.000Z"));
  });

  it("a VRChat time change keeps the full VRDex title", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedVrchatConnector(t, { direction: "bidirectional" });
    const eventId = await seedEvent(t, communityProfileId, { title: long });
    await t.run((ctx) => ctx.db.insert("eventSyncLinks", { connectorId: connectorId!, eventId, externalId: CAL_1, state: "linked", createdAt: NOW, updatedAt: NOW }));
    await importItem(t, connectorId!, vrchatItem({ title: truncateTitle(long), startsAt: "2026-11-08T02:00:00.000Z", endsAt: "2026-11-08T05:00:00.000Z", updatedAt: "2026-11-02T11:59:59.000Z" }));
    const event = (await t.run((ctx) => ctx.db.get(eventId)))!;
    assert.deepEqual([event.title, event.startAt], [long, Date.parse("2026-11-08T02:00:00.000Z")]);
  });

  it("bidirectional: the newer side wins by VRChat updatedAt", async () => {
    for (const [eventUpdatedAt, itemUpdatedAt, title] of [[NOW - 60_000, "2026-11-02T11:59:59.000Z", "Bass Temple Late"], [NOW, "2026-11-02T11:00:00.000Z", "Bass Temple"]] as const) {
      const t = convexTest({ schema, modules });
      const { connectorId, communityProfileId } = await seedVrchatConnector(t, { direction: "bidirectional" });
      const eventId = await seedEvent(t, communityProfileId, { updatedAt: eventUpdatedAt });
      await t.run((ctx) => ctx.db.insert("eventSyncLinks", { connectorId: connectorId!, eventId, externalId: CAL_1, state: "linked", createdAt: NOW, updatedAt: NOW }));
      await importItem(t, connectorId!, vrchatItem({ title: "Bass Temple Late", updatedAt: itemUpdatedAt }));
      assert.equal((await t.run((ctx) => ctx.db.get(eventId)))!.title, title);
    }
  });

  it("skips past items", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId } = await seedVrchatConnector(t, { direction: "import", mode: "hold" });
    const past = vrchatItem({ startsAt: "2026-10-30T23:00:00.000Z", endsAt: "2026-10-31T02:00:00.000Z" });
    assert.equal((await importItem(t, connectorId!, past)).state, "done");
    assert.equal(await t.mutation(internal.vrchatCalendarConnector.applyImport, { connectorId: connectorId!, item: past }), "skipped");
    assert.equal((await t.run((ctx) => ctx.db.query("eventSyncLinks").collect())).length, 0);
  });

  it("skips items whose times do not parse without failing the job", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedVrchatConnector(t, { direction: "import", mode: "hold" });
    for (const bad of [{ startsAt: "soon" }, { updatedAt: "lately" }]) {
      assert.equal(await t.mutation(internal.vrchatCalendarConnector.applyImport, { connectorId: connectorId!, item: vrchatItem(bad) }), "skipped");
    }
    // A malformed entry is still in the list, so its link is not flagged deleted.
    const linkTo = async (slug: string, date: string, externalId: string) => {
      const eventId = await seedEvent(t, communityProfileId, { slug, ...at(date) });
      return t.run((ctx) => ctx.db.insert("eventSyncLinks", { connectorId: connectorId!, eventId, externalId, lastExportedAt: NOW - 3_600_000, state: "linked", createdAt: NOW - 3_600_000, updatedAt: NOW }));
    };
    const links = [await linkTo("bad-start", "2026-11-10", CAL_1), await linkTo("bad-updated", "2026-11-11", calId(2))];
    const job = await runSyncJob(t, { connectorId: connectorId!, kind: "import_poll" });
    await workerSettle(t, { status: "succeeded", result: { calendarEvents: [vrchatItem({ startsAt: "soon" }), vrchatItem({ id: calId(2), updatedAt: "lately" })] } });
    assert.equal((await rerunJob(t, job._id)).state, "done");
    assert.deepEqual(await importIds(t), []);
    for (const linkId of links) assert.equal((await t.run((ctx) => ctx.db.get(linkId)))!.state, "linked");
  });

  it("a VRChat edit behind a pending draft lands in it, and a later poll leaves it alone", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, authorityUserId } = await seedVrchatConnector(t, { direction: "import", mode: "hold" });
    const draftId = await t.run((ctx) => ctx.db.insert("eventIntakeDrafts", { actorUserId: authorityUserId, version: 1, fields: { title: "Staff title" }, provenance: [], connectorId: connectorId!, createdAt: NOW, updatedAt: NOW, expiresAt: NOW + 86_400_000 }));
    const before = Date.parse("2026-11-01T00:00:00.000Z");
    const linkId = await t.run((ctx) => ctx.db.insert("eventSyncLinks", { connectorId: connectorId!, draftId, externalId: CAL_1, externalUpdatedAt: before, lastImportedAt: before, state: "linked", createdAt: NOW, updatedAt: NOW }));
    assert.equal(await t.mutation(internal.vrchatCalendarConnector.applyImport, { connectorId: connectorId!, item: vrchatItem() }), "skipped_pending_draft");
    const link = (await t.run((ctx) => ctx.db.get(linkId)))!;
    assert.deepEqual([link.externalUpdatedAt, link.lastImportedAt], [Date.parse(vrchatItem().updatedAt), NOW]);
    const { fields } = (await t.run((ctx) => ctx.db.get(draftId)))!;
    assert.deepEqual([fields.title, fields.tentative?.title], ["Staff title", vrchatItem().title]);
    const job = await runSyncJob(t, { connectorId: connectorId!, kind: "import_poll" });
    await workerSettle(t, { status: "succeeded", result: { calendarEvents: [vrchatItem()] } });
    await rerunJob(t, job._id);
    assert.deepEqual(await importIds(t), []);
  });

  it("never matches a draft, cancelled, or moderation-removed twin", async () => {
    for (const hidden of [{ publicationState: "draft_private" }, { eventStatus: "cancelled" }, { moderationRemovedAt: NOW }] as Partial<Doc<"events">>[]) {
      const t = convexTest({ schema, modules });
      const { connectorId, communityProfileId } = await seedVrchatConnector(t, { direction: "bidirectional", mode: "hold" });
      const twin = await seedEvent(t, communityProfileId, hidden);
      const job = await runSyncJob(t, { connectorId: connectorId!, kind: "reconcile" });
      await workerSettle(t, { status: "succeeded", result: { calendarEvents: [vrchatItem()] } });
      await rerunJob(t, job._id);
      assert.equal((await t.run((ctx) => ctx.db.query("eventSyncLinks").collect())).length, 0);
      assert.deepEqual(await importIds(t), [CAL_1]);
      assert.equal(await t.mutation(internal.vrchatCalendarConnector.applyImport, { connectorId: connectorId!, item: vrchatItem() }), "draft");
      const [link] = await t.run((ctx) => ctx.db.query("eventSyncLinks").collect());
      assert.notEqual(link.eventId, twin);
    }
  });

  it("reconcile links by date and title without creating", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedVrchatConnector(t, { direction: "bidirectional" });
    const eventId = await seedEvent(t, communityProfileId);
    const job = await runSyncJob(t, { connectorId: connectorId!, kind: "reconcile" });
    await workerSettle(t, { status: "succeeded", result: { calendarEvents: [
      vrchatItem({ title: "BASS TEMPLE" }), vrchatItem({ id: calId(2), title: "Other Night", startsAt: "2026-11-09T01:00:00.000Z", endsAt: "2026-11-09T04:00:00.000Z" }),
    ] } });
    await rerunJob(t, job._id);
    const links = await t.run((ctx) => ctx.db.query("eventSyncLinks").collect());
    assert.deepEqual(links.map((l) => [l.externalId, l.eventId]), [[CAL_1, eventId]]);
    assert.equal((await t.run((ctx) => ctx.db.query("events").collect())).length, 1);
    assert.deepEqual(await importIds(t), [calId(2)]);
  });

  it("reconcile does not match an event already linked to another entry", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedVrchatConnector(t, { direction: "bidirectional" });
    const eventId = await seedEvent(t, communityProfileId);
    await t.run((ctx) => ctx.db.insert("eventSyncLinks", { connectorId: connectorId!, eventId, externalId: calId(5), state: "linked", createdAt: NOW, updatedAt: NOW }));
    const job = await runSyncJob(t, { connectorId: connectorId!, kind: "reconcile" });
    await workerSettle(t, { status: "succeeded", result: { calendarEvents: [vrchatItem({ id: calId(5) }), vrchatItem()] } });
    await rerunJob(t, job._id);
    const links = await t.run((ctx) => ctx.db.query("eventSyncLinks").collect());
    assert.deepEqual(links.map((l) => l.externalId), [calId(5)]);
    assert.deepEqual(await importIds(t), [CAL_1]);
  });

  it("a poll restores a flagged link when its entry is listed again, and imports the change", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedVrchatConnector(t, { direction: "bidirectional" });
    const eventId = await seedEvent(t, communityProfileId);
    const linkId = await t.run((ctx) => ctx.db.insert("eventSyncLinks", { connectorId: connectorId!, eventId, externalId: CAL_1, state: "external_deleted", flagReviewedAt: NOW, externalUpdatedAt: NOW - 86_400_000, createdAt: NOW - 86_400_000, updatedAt: NOW }));
    const job = await runSyncJob(t, { connectorId: connectorId!, kind: "import_poll" });
    // Newer than the event: on a bidirectional connector an older entry correctly loses.
    await workerSettle(t, { status: "succeeded", result: { calendarEvents: [vrchatItem({ title: "Bass Temple Moved", updatedAt: "2026-11-02T11:59:59.000Z" })] } });
    await rerunJob(t, job._id);
    const restored = (await t.run((ctx) => ctx.db.get(linkId)))!;
    assert.deepEqual([restored.state, restored.flagReviewedAt], ["linked", undefined]);
    assert.deepEqual(await importIds(t), [CAL_1]);
    const queued = (await t.run((ctx) => ctx.db.query("eventSyncJobs").collect())).find((row) => row.kind === "import_item")!;
    assert.equal((await rerunJob(t, queued._id)).state, "done");
    assert.equal((await t.run((ctx) => ctx.db.get(eventId)))!.title, "Bass Temple Moved");
  });

  it("a reconcile restores a flagged link without importing", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedVrchatConnector(t, { direction: "bidirectional" });
    const eventId = await seedEvent(t, communityProfileId);
    const linkId = await t.run((ctx) => ctx.db.insert("eventSyncLinks", { connectorId: connectorId!, eventId, externalId: CAL_1, state: "external_deleted", createdAt: NOW, updatedAt: NOW }));
    const job = await runSyncJob(t, { connectorId: connectorId!, kind: "reconcile" });
    await workerSettle(t, { status: "succeeded", result: { calendarEvents: [vrchatItem()] } });
    await rerunJob(t, job._id);
    assert.equal((await t.run((ctx) => ctx.db.get(linkId)))!.state, "linked");
    assert.deepEqual(await importIds(t), []);
  });

  it("deletes a list once it has been read", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedVrchatConnector(t, { direction: "bidirectional" });
    await seedEvent(t, communityProfileId);
    const job = await runSyncJob(t, { connectorId: connectorId!, kind: "import_poll" });
    await workerSettle(t, { status: "succeeded", result: { calendarEvents: [vrchatItem()] } });
    assert.equal((await rerunJob(t, job._id)).state, "done");
    assert.deepEqual(await operations(t), []);
  });

  it("matches on the event's own local date, not the connector's", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedVrchatConnector(t, { direction: "bidirectional" });
    await t.run((ctx) => ctx.db.patch(connectorId!, { target: { groupId: GROUP_ID, timezone: "Pacific/Auckland" } }));
    // 20:00 on the 7th in New York is already the 8th in Auckland.
    const elsewhere = await seedEvent(t, communityProfileId, { slug: "bass-temple-nov-8", eventDate: "2026-11-08", startAt: Date.parse("2026-11-09T01:00:00.000Z"), endAt: Date.parse("2026-11-09T04:00:00.000Z") });
    const eventId = await seedEvent(t, communityProfileId);
    const job = await runSyncJob(t, { connectorId: connectorId!, kind: "reconcile" });
    await workerSettle(t, { status: "succeeded", result: { calendarEvents: [vrchatItem()] } });
    await rerunJob(t, job._id);
    const links = await t.run((ctx) => ctx.db.query("eventSyncLinks").collect());
    assert.deepEqual(links.map((l) => l.eventId), [eventId]);
    assert.notEqual(links[0]!.eventId, elsewhere);
  });

  const dateOnly = { scheduleKind: "date_only" as const, startAt: undefined, endAt: undefined };

  it("reconcile reuses a date-only event's none: link on a bidirectional connector", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedVrchatConnector(t, { direction: "bidirectional" });
    const eventId = await seedEvent(t, communityProfileId, dateOnly);
    await t.run((ctx) => ctx.db.insert("eventSyncLinks", { connectorId: connectorId!, eventId, externalId: "none:" + eventId, state: "linked", lastExportedHash: "stale", createdAt: NOW, updatedAt: NOW }));
    const job = await runSyncJob(t, { connectorId: connectorId!, kind: "reconcile" });
    await workerSettle(t, { status: "succeeded", result: { calendarEvents: [vrchatItem()] } });
    await rerunJob(t, job._id);
    const links = await t.run((ctx) => ctx.db.query("eventSyncLinks").collect());
    assert.deepEqual(links.map((l) => [l.eventId, l.externalId, l.state, l.lastExportedAt, l.lastExportedHash]), [[eventId, CAL_1, "linked", undefined, undefined]]);
    assert.deepEqual(await importIds(t), []);
  });

  it("never deletes an organiser's entry it only paired with a date-only event, on this export or the next", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedVrchatConnector(t, { direction: "bidirectional" });
    const eventId = await seedEvent(t, communityProfileId, dateOnly);
    await t.run((ctx) => ctx.db.insert("eventSyncLinks", { connectorId: connectorId!, eventId, externalId: "none:" + eventId, state: "linked", lastExportedAt: NOW - 60_000, lastExportedHash: "stale", createdAt: NOW, updatedAt: NOW }));
    const job = await runSyncJob(t, { connectorId: connectorId!, kind: "reconcile" });
    await workerSettle(t, { status: "succeeded", result: { calendarEvents: [vrchatItem()] } });
    await rerunJob(t, job._id);
    // The import has not applied, so the event is still date-only when these exports run.
    for (let run = 0; run < 2; run += 1) {
      assert.equal((await runSyncJob(t, { connectorId: connectorId!, kind: "export_upsert", eventId })).state, "done");
      assert.deepEqual((await operations(t)).map((op) => op.payload.kind), []);
      const [row] = await t.run((ctx) => ctx.db.query("eventSyncLinks").collect());
      assert.deepEqual([row.externalId, row.state, row.lastExportedAt, row.lastExportedHash], [CAL_1, "linked", undefined, undefined]);
    }
  });

  it("a cancelled event still deletes an entry it only paired", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedVrchatConnector(t, { direction: "bidirectional" });
    const eventId = await seedEvent(t, communityProfileId, { ...dateOnly, eventStatus: "cancelled" });
    await t.run((ctx) => ctx.db.insert("eventSyncLinks", { connectorId: connectorId!, eventId, externalId: CAL_1, state: "linked", createdAt: NOW, updatedAt: NOW }));
    await runSyncJob(t, { connectorId: connectorId!, kind: "export_upsert", eventId });
    assert.deepEqual((await operations(t)).map((op) => op.payload), [{ kind: "delete_calendar_event", calendarEventId: CAL_1 }]);
  });

  it("an import reuses a date-only event's none: link", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedVrchatConnector(t, { direction: "bidirectional" });
    const eventId = await seedEvent(t, communityProfileId, dateOnly);
    await t.run((ctx) => ctx.db.insert("eventSyncLinks", { connectorId: connectorId!, eventId, externalId: "none:" + eventId, state: "linked", createdAt: NOW, updatedAt: NOW }));
    assert.equal((await importItem(t, connectorId!, vrchatItem())).state, "done");
    const links = await t.run((ctx) => ctx.db.query("eventSyncLinks").collect());
    assert.deepEqual(links.map((l) => [l.eventId, l.externalId]), [[eventId, CAL_1]]);
  });

  it("an export-only reconcile leaves a none: link alone", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedVrchatConnector(t);
    const eventId = await seedEvent(t, communityProfileId, dateOnly);
    await t.run((ctx) => ctx.db.insert("eventSyncLinks", { connectorId: connectorId!, eventId, externalId: "none:" + eventId, state: "linked", createdAt: NOW, updatedAt: NOW }));
    const job = await runSyncJob(t, { connectorId: connectorId!, kind: "reconcile" });
    await workerSettle(t, { status: "succeeded", result: { calendarEvents: [vrchatItem()] } });
    await rerunJob(t, job._id);
    assert.deepEqual((await t.run((ctx) => ctx.db.query("eventSyncLinks").collect())).map((l) => l.externalId), ["none:" + eventId]);
  });

  it("enqueuePolls skips export-only connectors and connectors already polling", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId, authorityUserId } = await seedVrchatConnector(t, { direction: "import" });
    await t.run((ctx) => ctx.db.insert("eventConnectors", { communityProfileId, kind: "vrchat_calendar", direction: "export", mode: "autopublish",
      authorityUserId, target: { groupId: GROUP_ID }, state: "active", createdAt: NOW, updatedAt: NOW }));
    await t.mutation(internal.vrchatCalendarConnector.enqueuePolls, {});
    await t.mutation(internal.vrchatCalendarConnector.enqueuePolls, {});
    const polls = (await t.run((ctx) => ctx.db.query("eventSyncJobs").collect())).filter((j) => j.kind === "import_poll");
    assert.deepEqual(polls.map((j) => j.connectorId), [connectorId]);
    // With the flag off nothing is enqueued, even once the earlier poll finished.
    process.env.VRDEX_CONNECTOR_VRCHAT_CALENDAR_ENABLED = "false";
    await t.run((ctx) => ctx.db.patch(polls[0]._id, { state: "done" }));
    await t.mutation(internal.vrchatCalendarConnector.enqueuePolls, {});
    assert.equal((await t.run((ctx) => ctx.db.query("eventSyncJobs").collect())).filter((j) => j.kind === "import_poll").length, 1);
  });

  it("enqueuePolls still sees a queued poll behind a backlog of import jobs", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId } = await seedVrchatConnector(t, { direction: "import" });
    await t.run(async (ctx) => {
      const job = { connectorId: connectorId!, dueAt: NOW, attempts: 0, state: "pending" as const, createdAt: NOW, updatedAt: NOW };
      for (let index = 0; index < 150; index++) await ctx.db.insert("eventSyncJobs", { ...job, kind: "import_item", payload: { item: vrchatItem({ id: calId(index) }) } });
      await ctx.db.insert("eventSyncJobs", { ...job, kind: "import_poll", payload: null });
    });
    await t.mutation(internal.vrchatCalendarConnector.enqueuePolls, {});
    assert.equal((await t.run((ctx) => ctx.db.query("eventSyncJobs").collect())).filter((j) => j.kind === "import_poll").length, 1);
  });
});
