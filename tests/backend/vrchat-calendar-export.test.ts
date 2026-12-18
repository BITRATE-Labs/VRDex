import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { convexTest, type TestConvex } from "convex-test";
import type { Doc, Id } from "../../convex/_generated/dataModel";
import { internal } from "../../convex/_generated/api";
import { carriedFieldsHash } from "../../convex/_eventConnectors";
import { correctionFields } from "../../convex/eventCorrections";
import { enqueueEventSync, failureAlertKey } from "../../convex/_eventSync";
import type { VrchatJobPayload } from "../../convex/vrchatCalendarConnector";
import {
  schema,
  BOT_ID,
  CAL_1,
  EVENT_URL,
  GROUP_ID,
  NOW,
  SITE,
  calId,
  modules,
  operations,
  rerunJob,
  runSyncJob,
  seedEvent,
  seedVrchatConnector,
  setupEnv,
  vrchatItem,
  workerArgs,
  workerSettle,
} from "./_vrchatCalendarFixture";

describe("vrchat calendar export", () => {
  beforeEach(setupEnv);
  const long = "Bass Temple presents an extremely long night of low frequencies and friends";
  const link = (t: TestConvex<typeof schema>, connectorId: Id<"eventConnectors">, eventId: Id<"events">, extra: Partial<Doc<"eventSyncLinks">> = {}) =>
    t.run((ctx) => ctx.db.insert("eventSyncLinks", { connectorId, eventId, externalId: CAL_1, state: "linked", createdAt: NOW, updatedAt: NOW, ...extra }));
  const linkOf = async (t: TestConvex<typeof schema>, eventId: Id<"events">) =>
    (await t.run((ctx) => ctx.db.query("eventSyncLinks").withIndex("by_eventId", (q) => q.eq("eventId", eventId)).collect()))[0];
  const creates = async (t: TestConvex<typeof schema>) => (await operations(t)).filter((op) => op.payload.kind === "create_calendar_event").length;
  const expireLease = (t: TestConvex<typeof schema>, jobId: Id<"eventSyncJobs">, extra: Partial<Doc<"eventSyncJobs">> = {}) =>
    t.run((ctx) => ctx.db.patch(jobId, { leaseExpiresAt: NOW, ...extra }));
  const pendingJob = async (t: TestConvex<typeof schema>, kind: Doc<"eventSyncJobs">["kind"]) =>
    (await t.run((ctx) => ctx.db.query("eventSyncJobs").collect())).find((row) => row.state === "pending" && row.kind === kind)!;
  const kinds = async (t: TestConvex<typeof schema>) => (await operations(t)).map((op) => op.payload.kind);

  it("no link: reads the dates first, then creates with a truncated title and no notification field", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedVrchatConnector(t);
    const eventId = await seedEvent(t, communityProfileId, { title: long, endAt: undefined });
    let job = await runSyncJob(t, { connectorId: connectorId!, kind: "export_upsert", eventId });
    assert.deepEqual([job.state, job.attempts, job.leaseExpiresAt], ["running", 0, NOW + 30 * 60_000]);
    assert.deepEqual((await operations(t))[0].payload, { kind: "list_calendar_events", from: "2026-11-06T00:00:00.000Z", to: "2026-11-09T00:00:00.000Z" });
    await workerSettle(t, { status: "succeeded", result: { calendarEvents: [], calendarEventsTruncated: false } });
    job = await rerunJob(t, job._id);
    const [create] = await operations(t);
    assert.equal(create.connectorSync?.jobId, job._id);
    assert.equal(create.eventId, undefined);
    assert.deepEqual(create.payload, { kind: "create_calendar_event", title: long.slice(0, 63) + "…", description: "Weekly bass night.\n\n" + EVENT_URL,
      startsAt: "2026-11-08T01:00:00.000Z", endsAt: "2026-11-08T05:00:00.000Z", accessType: "group" });
    await workerSettle(t, { status: "succeeded", result: { calendarEventId: CAL_1 } });
    assert.equal((await rerunJob(t, job._id)).state, "done");
    const event = (await t.run((ctx) => ctx.db.get(eventId)))!;
    const row = await linkOf(t, eventId);
    assert.deepEqual([row.externalId, row.state, row.lastExportedAt], [CAL_1, "linked", NOW]);
    assert.equal(row.lastExportedHash, carriedFieldsHash("vrchat_calendar", await t.run((ctx) => correctionFields(ctx.db, event))));
  });

  it("matches an existing VRChat entry instead of creating, and sends relative artwork as a site URL", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedVrchatConnector(t);
    const eventId = await seedEvent(t, communityProfileId, { posterImageUrl: "/posters/bass.png" });
    const job = await runSyncJob(t, { connectorId: connectorId!, kind: "export_upsert", eventId });
    // Same local date in New York with the title differing only in case and padding; the other item is the night before.
    await workerSettle(t, { status: "succeeded", result: { calendarEvents: [
      vrchatItem({ id: "cal_00000000-0000-0000-0000-000000000009", startsAt: "2026-11-07T01:00:00.000Z" }), vrchatItem({ title: " BASS TEMPLE " }),
    ] } });
    await rerunJob(t, job._id);
    const ops = await operations(t);
    const update = ops[0].payload as { kind: string; calendarEventId: string; imageUrl?: string };
    assert.deepEqual([ops.length, update.kind, update.calendarEventId, update.imageUrl], [1, "update_calendar_event", CAL_1, SITE + "/posters/bass.png"]);
    await workerSettle(t, { status: "succeeded", result: { calendarEventId: CAL_1, calendarArtworkUploaded: true } });
    assert.equal((await rerunJob(t, job._id)).state, "done");
    const row = await linkOf(t, eventId);
    assert.deepEqual([row.externalId, row.externalArtworkUrl], [CAL_1, SITE + "/posters/bass.png"]);
  });

  it("an indeterminate create retries through a read and links the entry", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedVrchatConnector(t);
    const eventId = await seedEvent(t, communityProfileId);
    let job = await runSyncJob(t, { connectorId: connectorId!, kind: "export_upsert", eventId });
    await workerSettle(t, { status: "succeeded", result: { calendarEvents: [] } });
    await rerunJob(t, job._id);
    await workerSettle(t, { status: "indeterminate", code: "submission_outcome_unknown" });
    job = await rerunJob(t, job._id);
    assert.notEqual(job.state, "done");
    assert.equal((job.payload as VrchatJobPayload).operationId, undefined);
    await t.run((ctx) => ctx.db.patch(job._id, { state: "pending", dueAt: NOW }));
    job = await rerunJob(t, job._id);
    assert.equal((await operations(t))[1].payload.kind, "list_calendar_events");
    await workerSettle(t, { status: "succeeded", result: { calendarEvents: [vrchatItem()] } });
    await rerunJob(t, job._id);
    assert.equal((await operations(t)).at(-1)!.payload.kind, "update_calendar_event");
    await workerSettle(t, { status: "succeeded", result: { calendarEventId: CAL_1 } });
    await rerunJob(t, job._id);
    assert.equal(await creates(t), 1);
    assert.equal((await linkOf(t, eventId)).externalId, CAL_1);
  });

  it("a linked update sends artwork only when it changed and resumes from the callback", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedVrchatConnector(t);
    const eventId = await seedEvent(t, communityProfileId, { posterImageUrl: "https://media.vrdex.test/poster.png" });
    await link(t, connectorId!, eventId, { externalArtworkUrl: "https://media.vrdex.test/poster.png" });
    const job = await runSyncJob(t, { connectorId: connectorId!, kind: "export_upsert", eventId });
    const [op] = await operations(t);
    assert.deepEqual([op.payload.kind, "imageUrl" in op.payload], ["update_calendar_event", false]);
    await workerSettle(t, { status: "succeeded", result: { calendarEventId: CAL_1 } });
    assert.ok((await t.run((ctx) => ctx.db.get(job._id)))!.leaseExpiresAt! <= NOW);
    assert.equal((await rerunJob(t, job._id)).state, "done");
  });

  // A cancelled event stays published, so the runner keeps export_upsert and the kind deletes; completeJob keeps the link linked.
  it("a cancelled event deletes the linked entry and leaves a none: link", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedVrchatConnector(t);
    const eventId = await seedEvent(t, communityProfileId, { eventStatus: "cancelled" });
    await link(t, connectorId!, eventId);
    const job = await runSyncJob(t, { connectorId: connectorId!, kind: "export_upsert", eventId });
    assert.deepEqual([job.kind, (await operations(t))[0].payload], ["export_upsert", { kind: "delete_calendar_event", calendarEventId: CAL_1 }]);
    await workerSettle(t, { status: "succeeded" });
    assert.equal((await rerunJob(t, job._id)).state, "done");
    const row = await linkOf(t, eventId);
    assert.deepEqual([row.externalId, row.state], ["none:" + eventId, "linked"]);
    // Nothing left to delete: a second run writes nothing.
    assert.equal((await runSyncJob(t, { connectorId: connectorId!, kind: "export_upsert", eventId })).state, "done");
    assert.equal((await operations(t)).length, 1);
  });

  it("an exported event made date-only deletes its entry", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedVrchatConnector(t);
    const eventId = await seedEvent(t, communityProfileId, { scheduleKind: "date_only", startAt: undefined, endAt: undefined });
    await link(t, connectorId!, eventId, { lastExportedAt: NOW - 60_000 });
    const job = await runSyncJob(t, { connectorId: connectorId!, kind: "export_upsert", eventId });
    assert.deepEqual((await operations(t))[0].payload, { kind: "delete_calendar_event", calendarEventId: CAL_1 });
    await workerSettle(t, { status: "rejected", code: "visibility" });
    assert.equal((await rerunJob(t, job._id)).state, "done");
    assert.equal((await linkOf(t, eventId)).externalId, "none:" + eventId);
  });

  it("export_delete treats an entry already gone as done", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedVrchatConnector(t);
    const eventId = await seedEvent(t, communityProfileId, { publicationState: "draft_private" });
    await link(t, connectorId!, eventId);
    const job = await runSyncJob(t, { connectorId: connectorId!, kind: "export_delete", eventId });
    assert.equal((await operations(t))[0].payload.kind, "delete_calendar_event");
    await workerSettle(t, { status: "rejected", code: "visibility" });
    assert.equal((await rerunJob(t, job._id)).state, "done");
    assert.equal((await linkOf(t, eventId)).state, "vrdex_retracted");
  });

  it("export_delete of a none: link writes nothing", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedVrchatConnector(t);
    const eventId = await seedEvent(t, communityProfileId, { publicationState: "draft_private" });
    await link(t, connectorId!, eventId, { externalId: "none:" + eventId });
    assert.equal((await runSyncJob(t, { connectorId: connectorId!, kind: "export_delete", eventId })).state, "done");
    assert.equal((await operations(t)).length, 0);
  });

  it("an update to an entry deleted in VRChat flags the link", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedVrchatConnector(t);
    const eventId = await seedEvent(t, communityProfileId);
    await link(t, connectorId!, eventId);
    const job = await runSyncJob(t, { connectorId: connectorId!, kind: "export_upsert", eventId });
    await workerSettle(t, { status: "rejected", code: "visibility" });
    assert.equal((await rerunJob(t, job._id)).state, "done");
    assert.equal((await linkOf(t, eventId)).state, "external_deleted");
    // Never recreate a copy the organiser removed.
    assert.equal((await runSyncJob(t, { connectorId: connectorId!, kind: "export_upsert", eventId })).state, "done");
    assert.equal((await operations(t)).length, 1);
  });

  it("a second export waits while the first create is in flight and then updates", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedVrchatConnector(t);
    const eventId = await seedEvent(t, communityProfileId);
    let first = await runSyncJob(t, { connectorId: connectorId!, kind: "export_upsert", eventId });
    await workerSettle(t, { status: "succeeded", result: { calendarEvents: [] } });
    first = await rerunJob(t, first._id);
    const second = await runSyncJob(t, { connectorId: connectorId!, kind: "export_upsert", eventId });
    assert.deepEqual([second.state, second.dueAt], ["pending", first.leaseExpiresAt]);
    assert.deepEqual([(await operations(t)).length, await creates(t)], [1, 1]);
    await workerSettle(t, { status: "succeeded", result: { calendarEventId: CAL_1 } });
    assert.equal((await rerunJob(t, first._id)).state, "done");
    await rerunJob(t, second._id);
    assert.equal((await operations(t)).at(-1)!.payload.kind, "update_calendar_event");
    assert.equal(await creates(t), 1);
  });

  it("re-enqueues a missed operation without spending an attempt", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedVrchatConnector(t);
    const eventId = await seedEvent(t, communityProfileId);
    const job = await runSyncJob(t, { connectorId: connectorId!, kind: "export_upsert", eventId });
    const [missed] = await operations(t);
    await t.run((ctx) => ctx.db.patch(missed._id, { state: "missed", code: "late_window_elapsed", completedAt: NOW }));
    await expireLease(t, job._id);
    const again = await rerunJob(t, job._id);
    const ops = await operations(t);
    assert.deepEqual([again.state, again.attempts, ops.length, ops[1].payload], ["running", 0, 2, missed.payload]);
    assert.equal((again.payload as VrchatJobPayload).operationId, ops[1]._id);
  });

  it("fails a wait past six hours but keeps the in-flight create, and never creates twice", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedVrchatConnector(t);
    const eventId = await seedEvent(t, communityProfileId);
    let job = await runSyncJob(t, { connectorId: connectorId!, kind: "export_upsert", eventId });
    await workerSettle(t, { status: "succeeded", result: { calendarEvents: [] } });
    job = await rerunJob(t, job._id);
    const createId = (job.payload as VrchatJobPayload).operationId;
    await expireLease(t, job._id, { payload: { ...(job.payload as object), waitingSince: NOW - 6 * 3_600_000 - 1 } });
    job = await rerunJob(t, job._id);
    assert.deepEqual([job.state, job.lastError, (job.payload as VrchatJobPayload).operationId], ["pending", "vrchat_operation_stalled", createId]);
    await workerSettle(t, { status: "succeeded", result: { calendarEventId: CAL_1 } });
    assert.equal((await rerunJob(t, job._id)).state, "done");
    assert.equal(await creates(t), 1);
    assert.equal((await linkOf(t, eventId)).externalId, CAL_1);
  });

  it("pauses the connector when its authority lost manage_events", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedVrchatConnector(t, { authority: "integrations_only" });
    const eventId = await seedEvent(t, communityProfileId);
    const job = await runSyncJob(t, { connectorId: connectorId!, kind: "export_upsert", eventId });
    const connector = (await t.run((ctx) => ctx.db.get(connectorId!)))!;
    assert.deepEqual([job.state, job.lastError, connector.state, connector.lastError], ["pending", "authority_lost", "paused", "authority_lost"]);
    assert.equal((await operations(t)).length, 0);
  });

  it("does not export date-only events, and does nothing with the flag off", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedVrchatConnector(t);
    const dateOnly = await seedEvent(t, communityProfileId, { scheduleKind: "date_only", startAt: undefined, endAt: undefined });
    assert.equal((await runSyncJob(t, { connectorId: connectorId!, kind: "export_upsert", eventId: dateOnly })).state, "done");
    assert.equal((await linkOf(t, dateOnly)).externalId, "none:" + dateOnly);
    process.env.VRDEX_CONNECTOR_VRCHAT_CALENDAR_ENABLED = "false";
    const timed = await seedEvent(t, communityProfileId, { slug: "other-night" });
    const job = await runSyncJob(t, { connectorId: connectorId!, kind: "export_upsert", eventId: timed });
    assert.deepEqual([job.state, job.lastError], ["pending", "CONNECTOR_KIND_DISABLED"]);
    assert.equal((await operations(t)).length, 0);
  });

  // A re-claim settles the finished operation; it never re-decides the job from the event's state now.
  it("a create in flight when the event goes private links the entry, then deletes it", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedVrchatConnector(t);
    const eventId = await seedEvent(t, communityProfileId);
    let job = await runSyncJob(t, { connectorId: connectorId!, kind: "export_upsert", eventId });
    await workerSettle(t, { status: "succeeded", result: { calendarEvents: [] } });
    job = await rerunJob(t, job._id);
    await t.run((ctx) => ctx.db.patch(eventId, { publicationState: "draft_private" }));
    await workerSettle(t, { status: "succeeded", result: { calendarEventId: CAL_1 } });
    job = await rerunJob(t, job._id);
    assert.deepEqual([job.state, job.kind, job.lastError], ["done", "export_upsert", undefined]);
    assert.equal((await linkOf(t, eventId)).externalId, CAL_1);
    const retract = await rerunJob(t, (await pendingJob(t, "export_delete"))._id);
    assert.deepEqual((await operations(t)).at(-1)!.payload, { kind: "delete_calendar_event", calendarEventId: CAL_1 });
    await workerSettle(t, { status: "succeeded" });
    assert.equal((await rerunJob(t, retract._id)).state, "done");
    assert.equal((await linkOf(t, eventId)).state, "vrdex_retracted");
  });

  it("an update in flight when the event goes private still queues the delete", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedVrchatConnector(t);
    const eventId = await seedEvent(t, communityProfileId);
    await link(t, connectorId!, eventId);
    let job = await runSyncJob(t, { connectorId: connectorId!, kind: "export_upsert", eventId });
    await t.run((ctx) => ctx.db.patch(eventId, { publicationState: "draft_private" }));
    await workerSettle(t, { status: "succeeded", result: { calendarEventId: CAL_1 } });
    job = await rerunJob(t, job._id);
    assert.deepEqual([job.state, job.kind], ["done", "export_upsert"]);
    assert.equal((await linkOf(t, eventId)).state, "linked");
    await rerunJob(t, (await pendingJob(t, "export_delete"))._id);
    assert.deepEqual(await kinds(t), ["update_calendar_event", "delete_calendar_event"]);
  });

  it("a delete in flight when the event is re-published settles, and the re-publish recreates the entry", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedVrchatConnector(t);
    const eventId = await seedEvent(t, communityProfileId, { publicationState: "draft_private" });
    await link(t, connectorId!, eventId);
    let job = await runSyncJob(t, { connectorId: connectorId!, kind: "export_delete", eventId });
    await t.run(async (ctx) => {
      await ctx.db.patch(eventId, { publicationState: "published" });
      await enqueueEventSync(ctx.db, ctx.scheduler, eventId, "upsert");
    });
    await workerSettle(t, { status: "succeeded" });
    job = await rerunJob(t, job._id);
    assert.deepEqual([job.state, job.lastError], ["done", undefined]);
    assert.equal((await linkOf(t, eventId)).state, "vrdex_retracted");
    const again = await rerunJob(t, (await pendingJob(t, "export_upsert"))._id);
    await workerSettle(t, { status: "succeeded", result: { calendarEvents: [] } });
    await rerunJob(t, again._id);
    await workerSettle(t, { status: "succeeded", result: { calendarEventId: calId(2) } });
    assert.equal((await rerunJob(t, again._id)).state, "done");
    const row = await linkOf(t, eventId);
    assert.deepEqual([row.externalId, row.state], [calId(2), "linked"]);
  });

  it("a read in flight when the event goes private creates nothing", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedVrchatConnector(t);
    const eventId = await seedEvent(t, communityProfileId);
    const job = await runSyncJob(t, { connectorId: connectorId!, kind: "export_upsert", eventId });
    await t.run((ctx) => ctx.db.patch(eventId, { publicationState: "draft_private" }));
    await workerSettle(t, { status: "succeeded", result: { calendarEvents: [] } });
    assert.equal((await rerunJob(t, job._id)).state, "done");
    assert.equal(await creates(t), 0);
    assert.equal(await linkOf(t, eventId), undefined);
  });

  it("a missed create is not sent again once the event has gone private", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedVrchatConnector(t);
    const eventId = await seedEvent(t, communityProfileId);
    const job = await runSyncJob(t, { connectorId: connectorId!, kind: "export_upsert", eventId });
    await workerSettle(t, { status: "succeeded", result: { calendarEvents: [] } });
    await rerunJob(t, job._id);
    await t.run(async (ctx) => {
      const create = (await ctx.db.query("clubOperations").collect()).find((op) => op.payload.kind === "create_calendar_event")!;
      await ctx.db.patch(create._id, { state: "missed", code: "late_window_elapsed" });
      await ctx.db.patch(eventId, { publicationState: "draft_private" });
    });
    await expireLease(t, job._id);
    assert.equal((await rerunJob(t, job._id)).state, "done");
    assert.equal(await creates(t), 1);
  });

  // R1: the runner reads the event at the final re-claim, but the write carried what the event held when it was enqueued.
  it("records the hash of what an in-flight update sent, so its echo is ignored and the edit still goes out", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedVrchatConnector(t, { direction: "bidirectional" });
    const eventId = await seedEvent(t, communityProfileId);
    const sent = await t.run(async (ctx) => carriedFieldsHash("vrchat_calendar", await correctionFields(ctx.db, (await ctx.db.get(eventId))!)));
    await link(t, connectorId!, eventId);
    const job = await runSyncJob(t, { connectorId: connectorId!, kind: "export_upsert", eventId });
    await t.run(async (ctx) => {
      await ctx.db.patch(eventId, { title: "Bass Temple Finale" });
      await enqueueEventSync(ctx.db, ctx.scheduler, eventId, "upsert");
    });
    await workerSettle(t, { status: "succeeded", result: { calendarEventId: CAL_1 } });
    assert.equal((await rerunJob(t, job._id)).state, "done");
    assert.equal((await linkOf(t, eventId)).lastExportedHash, sent);
    assert.equal(await t.mutation(internal.vrchatCalendarConnector.applyImport, { connectorId: connectorId!, item: vrchatItem() }), "skipped_echo");
    assert.equal((await t.run((ctx) => ctx.db.get(eventId)))!.title, "Bass Temple Finale");
    await rerunJob(t, (await pendingJob(t, "export_upsert"))._id);
    const edit = (await operations(t)).at(-1)!.payload as { kind: string; title?: string };
    assert.deepEqual([edit.kind, edit.title], ["update_calendar_event", "Bass Temple Finale"]);
  });

  it("a re-sent missed update still records the hash of what it sends", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedVrchatConnector(t);
    const eventId = await seedEvent(t, communityProfileId);
    const sent = await t.run(async (ctx) => carriedFieldsHash("vrchat_calendar", await correctionFields(ctx.db, (await ctx.db.get(eventId))!)));
    await link(t, connectorId!, eventId);
    const job = await runSyncJob(t, { connectorId: connectorId!, kind: "export_upsert", eventId });
    const [missed] = await operations(t);
    await t.run(async (ctx) => {
      await ctx.db.patch(missed._id, { state: "missed", code: "late_window_elapsed", completedAt: NOW });
      await ctx.db.patch(eventId, { title: "Bass Temple Finale" });
    });
    await expireLease(t, job._id);
    await rerunJob(t, job._id);
    await workerSettle(t, { status: "succeeded", result: { calendarEventId: CAL_1 } });
    assert.equal((await rerunJob(t, job._id)).state, "done");
    assert.equal((await linkOf(t, eventId)).lastExportedHash, sent);
  });

  it("a failed write forgets the hash of what it tried to send", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedVrchatConnector(t);
    const eventId = await seedEvent(t, communityProfileId);
    await link(t, connectorId!, eventId);
    const job = await runSyncJob(t, { connectorId: connectorId!, kind: "export_upsert", eventId });
    assert.equal(typeof (job.payload as VrchatJobPayload).exportedHash, "string");
    await workerSettle(t, { status: "rejected", code: "provider_error" });
    assert.equal(((await rerunJob(t, job._id)).payload as VrchatJobPayload).exportedHash, undefined);
  });

  // R3: a soft-dropped image was never sent, so the link must not say it was.
  it("keeps the recorded artwork unless the worker reports the upload, and offers it again", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedVrchatConnector(t);
    const eventId = await seedEvent(t, communityProfileId, { posterImageUrl: "https://media.vrdex.test/new.png" });
    await link(t, connectorId!, eventId, { externalArtworkUrl: "https://media.vrdex.test/old.png" });
    const dropped = await runSyncJob(t, { connectorId: connectorId!, kind: "export_upsert", eventId });
    await workerSettle(t, { status: "succeeded", result: { calendarEventId: CAL_1 } });
    assert.equal((await rerunJob(t, dropped._id)).state, "done");
    assert.equal((await linkOf(t, eventId)).externalArtworkUrl, "https://media.vrdex.test/old.png");
    const retried = await runSyncJob(t, { connectorId: connectorId!, kind: "export_upsert", eventId });
    assert.equal(((await operations(t)).at(-1)!.payload as { imageUrl?: string }).imageUrl, "https://media.vrdex.test/new.png");
    await workerSettle(t, { status: "succeeded", result: { calendarEventId: CAL_1, calendarArtworkUploaded: true } });
    assert.equal((await rerunJob(t, retried._id)).state, "done");
    assert.equal((await linkOf(t, eventId)).externalArtworkUrl, "https://media.vrdex.test/new.png");
  });

  it("a create whose artwork was dropped records no artwork", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedVrchatConnector(t);
    const eventId = await seedEvent(t, communityProfileId, { posterImageUrl: "https://media.vrdex.test/new.png" });
    const job = await runSyncJob(t, { connectorId: connectorId!, kind: "export_upsert", eventId });
    await workerSettle(t, { status: "succeeded", result: { calendarEvents: [] } });
    await rerunJob(t, job._id);
    await workerSettle(t, { status: "succeeded", result: { calendarEventId: CAL_1 } });
    assert.equal((await rerunJob(t, job._id)).state, "done");
    assert.equal((await linkOf(t, eventId)).externalArtworkUrl, undefined);
  });

  it("never submits a queued write after Disconnect, pause, or Off", async () => {
    for (const patch of [{ state: "removed" }, { state: "paused" }, { direction: "off" }] as const) {
      const t = convexTest({ schema, modules });
      const { connectorId, communityProfileId } = await seedVrchatConnector(t);
      const eventId = await seedEvent(t, communityProfileId);
      await link(t, connectorId!, eventId);
      const job = await runSyncJob(t, { connectorId: connectorId!, kind: "export_upsert", eventId });
      await t.run((ctx) => ctx.db.patch(connectorId!, patch));
      assert.equal(await t.mutation(internal.clubOperations.claim, await workerArgs(t)), null);
      const [op] = await operations(t);
      assert.deepEqual([op.state, op.code, op.submittedAt], ["rejected", "connector_inactive", undefined]);
      assert.equal((await rerunJob(t, job._id)).state, "done");
    }
  });

  it("never submits a claimed write once the kind flag is off", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedVrchatConnector(t);
    const eventId = await seedEvent(t, communityProfileId);
    await link(t, connectorId!, eventId);
    await runSyncJob(t, { connectorId: connectorId!, kind: "export_upsert", eventId });
    const worker = await workerArgs(t);
    const claimed = (await t.mutation(internal.clubOperations.claim, worker))!;
    process.env.VRDEX_CONNECTOR_VRCHAT_CALENDAR_ENABLED = "false";
    const authorization = await t.mutation(internal.clubOperations.authorizeSubmission, {
      ...worker, operationId: claimed.operationId, nonce: claimed.nonce,
      authority: { groupId: GROUP_ID, userId: BOT_ID, ownerUserId: "usr_99999999-9999-9999-9999-999999999999", membershipStatus: "member", permissions: ["group-calendar-manage"], observedAt: Date.now() },
    });
    assert.deepEqual(authorization, { authorized: false, code: "connector_inactive" });
    const [op] = await operations(t);
    assert.deepEqual([op.state, op.submittedAt], ["rejected", undefined]);
  });

  it("an export left queued by a switch to import writes nothing and leaves the link alone", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedVrchatConnector(t);
    const linked = await seedEvent(t, communityProfileId);
    await link(t, connectorId!, linked, { lastExportedHash: "before" });
    await t.run((ctx) => ctx.db.patch(connectorId!, { direction: "import" }));
    assert.equal((await runSyncJob(t, { connectorId: connectorId!, kind: "export_upsert", eventId: linked })).state, "done");
    assert.equal((await linkOf(t, linked)).lastExportedHash, "before");
    assert.deepEqual(await kinds(t), []);
    // The switch can also land while the export's read is in flight.
    await t.run((ctx) => ctx.db.patch(connectorId!, { direction: "export" }));
    const unlinked = await seedEvent(t, communityProfileId, { slug: "bass-temple-late", title: "Late Night" });
    const job = await runSyncJob(t, { connectorId: connectorId!, kind: "export_upsert", eventId: unlinked });
    await t.run((ctx) => ctx.db.patch(connectorId!, { direction: "import" }));
    await workerSettle(t, { status: "succeeded", result: { calendarEvents: [] } });
    assert.equal((await rerunJob(t, job._id)).state, "done");
    assert.equal(await linkOf(t, unlinked), undefined);
    assert.equal(await creates(t), 0);
  });

  it("never matches an entry linked to another event", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedVrchatConnector(t);
    const first = await seedEvent(t, communityProfileId);
    const second = await seedEvent(t, communityProfileId, { slug: "bass-temple-late", startAt: Date.parse("2026-11-08T04:30:00.000Z"), endAt: Date.parse("2026-11-08T07:00:00.000Z") });
    await link(t, connectorId!, first);
    const job = await runSyncJob(t, { connectorId: connectorId!, kind: "export_upsert", eventId: second });
    await workerSettle(t, { status: "succeeded", result: { calendarEvents: [vrchatItem()] } });
    await rerunJob(t, job._id);
    assert.deepEqual((await operations(t)).at(-1)!.payload.kind, "create_calendar_event");
    await workerSettle(t, { status: "succeeded", result: { calendarEventId: calId(2) } });
    assert.equal((await rerunJob(t, job._id)).state, "done");
    assert.equal((await linkOf(t, first)).externalId, CAL_1);
    assert.equal((await linkOf(t, second)).externalId, calId(2));
  });

  it("a replaced group refuses the operation and pauses the connector", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId, integrationId } = await seedVrchatConnector(t);
    const eventId = await seedEvent(t, communityProfileId);
    await t.run((ctx) => ctx.db.patch(integrationId, { vrchatGroupId: "grp_99999999-9999-9999-9999-999999999999" }));
    const job = await runSyncJob(t, { connectorId: connectorId!, kind: "export_upsert", eventId });
    const connector = (await t.run((ctx) => ctx.db.get(connectorId!)))!;
    assert.deepEqual([job.lastError, connector.state, connector.lastError], ["integration_unavailable", "paused", "integration_unavailable"]);
    assert.deepEqual(await kinds(t), []);
  });

  it("pauses the connector when the calendar feature is off", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedVrchatConnector(t, { features: ["posts"] });
    const eventId = await seedEvent(t, communityProfileId);
    const job = await runSyncJob(t, { connectorId: connectorId!, kind: "export_upsert", eventId });
    const connector = (await t.run((ctx) => ctx.db.get(connectorId!)))!;
    assert.deepEqual([job.lastError, connector.state, connector.lastError], ["feature_disabled", "paused", "feature_disabled"]);
  });

  const rejectAtPreflight = async (t: TestConvex<typeof schema>) => {
    const worker = await workerArgs(t);
    const claimed = (await t.mutation(internal.clubOperations.claim, worker))!;
    await t.mutation(internal.clubOperations.rejectClaim, { ...worker, operationId: claimed.operationId, nonce: claimed.nonce, code: "visibility" });
  };

  it("a 404 before submission never flags the link", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedVrchatConnector(t);
    const eventId = await seedEvent(t, communityProfileId);
    await link(t, connectorId!, eventId);
    const job = await runSyncJob(t, { connectorId: connectorId!, kind: "export_upsert", eventId });
    await rejectAtPreflight(t);
    const after = await rerunJob(t, job._id);
    assert.deepEqual([after.state, after.lastError], ["pending", "visibility"]);
    assert.equal((await linkOf(t, eventId)).state, "linked");
  });

  it("a 404 before submission never counts a delete as done", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedVrchatConnector(t);
    const eventId = await seedEvent(t, communityProfileId, { publicationState: "draft_private" });
    await link(t, connectorId!, eventId);
    const job = await runSyncJob(t, { connectorId: connectorId!, kind: "export_delete", eventId });
    await rejectAtPreflight(t);
    const after = await rerunJob(t, job._id);
    assert.deepEqual([after.state, after.lastError], ["pending", "visibility"]);
    assert.equal((await linkOf(t, eventId)).state, "linked");
  });

  it("a cancelled export's 404 before submission never counts as gone", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedVrchatConnector(t);
    const eventId = await seedEvent(t, communityProfileId, { eventStatus: "cancelled" });
    await link(t, connectorId!, eventId);
    const job = await runSyncJob(t, { connectorId: connectorId!, kind: "export_upsert", eventId });
    await rejectAtPreflight(t);
    assert.deepEqual((await rerunJob(t, job._id)).lastError, "visibility");
    assert.equal((await linkOf(t, eventId)).externalId, CAL_1);
  });

  it("a stall emails ops at once under the runner's key, and the next success resolves it", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedVrchatConnector(t);
    const eventId = await seedEvent(t, communityProfileId);
    await link(t, connectorId!, eventId);
    const started = await runSyncJob(t, { connectorId: connectorId!, kind: "export_upsert", eventId });
    await expireLease(t, started._id, { payload: { ...(started.payload as object), waitingSince: NOW - 6 * 3_600_000 - 1 } });
    const job = await rerunJob(t, started._id);
    assert.equal(job.lastError, "vrchat_operation_stalled");
    const alert = async () => (await t.run((ctx) => ctx.db.query("opsAlerts").withIndex("by_key", (q) => q.eq("key", failureAlertKey(connectorId!))).unique()))!;
    assert.equal((await alert()).resolvedAt, undefined);
    const mail = (await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect())).filter((f) => f.name === "opsAlertEmail:send");
    assert.equal(mail.length, 1);
    const { subject, body } = mail[0]!.args[0] as { subject: string; body: string };
    assert.equal(subject, "[VRDex ops] Event connector failing");
    assert.ok(body.includes(connectorId!) && body.includes("vrchat_operation_stalled"));
    assert.ok(!body.includes("Bass Temple") && !body.includes("vrdex.test"));
    await workerSettle(t, { status: "succeeded", result: { calendarEventId: CAL_1 } });
    assert.equal((await rerunJob(t, job._id)).state, "done");
    assert.equal(typeof (await alert()).resolvedAt, "number");
  });

  it("never creates an entry for an event that has started", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedVrchatConnector(t);
    const eventId = await seedEvent(t, communityProfileId, { eventDate: "2026-11-02", startAt: NOW - 3_600_000, endAt: NOW + 3_600_000, sortAt: NOW - 3_600_000 });
    assert.equal((await runSyncJob(t, { connectorId: connectorId!, kind: "export_upsert", eventId })).state, "done");
    assert.deepEqual(await kinds(t), []);
    assert.equal((await linkOf(t, eventId)).externalId, "none:" + eventId);
  });

  it("drops the create when the start passes during the read", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedVrchatConnector(t);
    const lapsed = await seedEvent(t, communityProfileId);
    const job = await runSyncJob(t, { connectorId: connectorId!, kind: "export_upsert", eventId: lapsed });
    await t.run((ctx) => ctx.db.patch(lapsed, { eventDate: "2026-11-02", startAt: NOW - 1, endAt: NOW + 3_600_000 }));
    await workerSettle(t, { status: "succeeded", result: { calendarEvents: [] } });
    assert.equal((await rerunJob(t, job._id)).state, "done");
    assert.equal(await creates(t), 0);
    assert.equal((await linkOf(t, lapsed)).externalId, "none:" + lapsed);
  });

  it("deletes the read once the export has used it", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId } = await seedVrchatConnector(t);
    const eventId = await seedEvent(t, communityProfileId);
    const job = await runSyncJob(t, { connectorId: connectorId!, kind: "export_upsert", eventId });
    await workerSettle(t, { status: "succeeded", result: { calendarEvents: [] } });
    await rerunJob(t, job._id);
    assert.deepEqual(await kinds(t), ["create_calendar_event"]);
  });

  it("a used read leaves nothing for a retry to chase when the write is refused", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId, integrationId } = await seedVrchatConnector(t);
    const eventId = await seedEvent(t, communityProfileId);
    const job = await runSyncJob(t, { connectorId: connectorId!, kind: "export_upsert", eventId });
    await workerSettle(t, { status: "succeeded", result: { calendarEvents: [] } });
    await t.run((ctx) => ctx.db.patch(integrationId, { enabledFeatures: ["posts"] }));
    const after = await rerunJob(t, job._id);
    assert.equal(after.lastError, "feature_disabled");
    assert.equal((after.payload as VrchatJobPayload).operationId, undefined);
  });
});
