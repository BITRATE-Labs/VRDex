import assert from "node:assert/strict";
import { it } from "node:test";
import { internal } from "../../convex/_generated/api";
import { saveIntakeDraft } from "../../convex/_eventIntake";
import { replaceEventLineup } from "../../convex/_eventLineup";
import { newClerkUserId } from "./_clerkTestIdentity";
import { M1, M2, message, record, seedDiscordIntake } from "./helpers/discord-intake";
import {
  DISCORD_LINK,
  M3,
  candidate,
  dateIn,
  getDraft,
  getRun,
  linkEvent,
  seedEvent,
  seedPost,
  startRun,
} from "./_discordIntakeRunFixture";

it("keeps the Discord link on the draft and off the published event, and keeps any other link", async () => {
  for (const [sourceUrl, published] of [[null, undefined], ["https://tickets.example/night", "https://tickets.example/night"]] as const) {
    const { t } = await seedDiscordIntake({ mode: "autopublish" });
    await record(t, "create", message(M1));
    const { runId, draftId } = await startRun(t);
    const base = candidate({ kind: "new" });
    const result = await t.mutation(internal.discordIntake.finishRun, { runId, draftId, candidate: { ...base, event: { ...base.event, sourceUrl } } });
    assert.equal(result.outcome, "published");
    assert.equal((await t.run(ctx => ctx.db.get(result.eventId!)))!.sourceUrl, published);
    assert.equal((await getDraft(t, draftId)).fields.sourceUrl, sourceUrl ?? DISCORD_LINK);
  }
});

it("holds unresolved time-tool results for review but keeps optional missing ends publishable", async () => {
  for (const [fieldPath, reason, expected] of [["event.start", "source_timezone_required", "draft"], ["event.eventDate", "invalid_date", "draft"], ["event.timezone", "timezone_choice_required", "draft"], ["event.end", "No event end is provided", "published"]] as const) {
    const { t } = await seedDiscordIntake({ mode: "autopublish" });
    await record(t, "create", message(M1));
    const { runId, draftId } = await startRun(t);
    const value = candidate({ kind: "new" });
    const result = await t.mutation(internal.discordIntake.finishRun, { runId, draftId, candidate: { ...value,
      questions: [{ fieldPath, reason, alternatives: [] }] } });
    assert.equal(result.outcome, expected);
    if (expected === "draft") assert.equal((await getDraft(t, draftId)).fields.tentative?.start?.time, "22:00");
  }
});

it("does not replace a published timed lineup when its revised timing is unresolved", async () => {
  const { t, connectorId, communityProfileId } = await seedDiscordIntake({ mode: "autopublish" });
  const eventId = await seedEvent(t, communityProfileId, { slug: "night-at-ari" });
  await t.run(async ({ db }) => {
    const event = (await db.get(eventId))!;
    await replaceEventLineup(db, event, [{ clientKey: "original", position: 0, performerLabel: "DJ A", startAt: event.startAt! }], Date.now());
  });
  const before = await t.run(async ({ db }) => ({ event: (await db.get(eventId))!, slots: await db.query("eventSlots").withIndex("by_eventId", q => q.eq("eventId", eventId)).collect() }));
  await linkEvent(t, connectorId, eventId, M1);
  await record(t, "update", message(M1, { createdAt: Date.now() - 10_000, content: "DJ A now 22:00", editedAt: Date.now() }));
  const { runId, draftId } = await startRun(t);
  const value = candidate({ kind: "update", slug: "night-at-ari" });
  const result = await t.mutation(internal.discordIntake.finishRun, { runId, draftId, expectedUpdatedAt: before.event.updatedAt, candidate: { ...value,
    lineup: [{ performerLabel: "DJ A", personSlug: null, roleLabel: null, start: null, end: null, startDate: null, endDate: null }],
    evidence: [{ fieldPath: "lineup.0.performerLabel", origin: "text", excerpt: "DJ A", assessment: "explicit" }],
    questions: [{ fieldPath: "lineup.0.start", reason: "time_resolution_required", alternatives: [] }],
  } });
  assert.equal(result.outcome, "draft");
  assert.equal(result.eventId, eventId);
  const after = await t.run(async ({ db }) => ({ event: (await db.get(eventId))!, slots: await db.query("eventSlots").withIndex("by_eventId", q => q.eq("eventId", eventId)).collect() }));
  assert.deepEqual(after, before);
});

it("holds a timing update without read context instead of rewriting its published day and zone", async () => {
  const { t, connectorId, communityProfileId } = await seedDiscordIntake({ mode: "autopublish" });
  const eventId = await seedEvent(t, communityProfileId, { slug: "night-at-ari" });
  await t.run(async ({ db }) => { await db.patch(eventId, { timezone: "America/New_York" }); });
  const before = await t.run(async ({ db }) => db.get(eventId));
  await linkEvent(t, connectorId, eventId, M1);
  const token = "<t:1795235400:t>";
  await record(t, "update", message(M1, { createdAt: Date.now() - 10_000, content: `Starts ${token}`, editedAt: Date.now() }));
  const { runId, draftId } = await startRun(t);
  const value = candidate({ kind: "update", slug: "night-at-ari" });
  Object.assign(value.event, { timezone: "UTC", eventDate: "2026-11-21", start: "04:30", startDate: "2026-11-21" });
  value.evidence = ["event.start", "event.eventDate", "event.timezone"].map(fieldPath => ({ fieldPath, origin: "text", excerpt: token, assessment: "explicit" }));
  value.questions = [{ fieldPath: "event.timezone", reason: "time_context_required", alternatives: [] }];
  const result = await t.mutation(internal.discordIntake.finishRun, { runId, draftId, candidate: value });
  assert.equal(result.outcome, "draft");
  assert.deepEqual(await t.run(async ({ db }) => db.get(eventId)), before);
});

it("never patches a Discord link onto the event, even from explicit evidence", async () => {
  const { t, connectorId, communityProfileId } = await seedDiscordIntake({ mode: "autopublish" });
  const eventId = await seedEvent(t, communityProfileId, { slug: "night-at-ari" });
  await linkEvent(t, connectorId, eventId, M1);
  await record(t, "update", message(M1, { createdAt: Date.now() - 10_000, content: `now 22:00 ${DISCORD_LINK}`, editedAt: Date.now() }));
  const { runId, draftId } = await startRun(t);
  const base = candidate({ kind: "update", slug: "night-at-ari" });
  await t.mutation(internal.discordIntake.finishRun, { runId, draftId, candidate: { ...base, event: { ...base.event, sourceUrl: DISCORD_LINK }, evidence: [...base.evidence, { fieldPath: "event.sourceUrl", origin: "text", excerpt: DISCORD_LINK, assessment: "explicit" }] } });
  assert.equal((await t.run(ctx => ctx.db.get(eventId)))!.sourceUrl, undefined);
});

it("takes explicit evidence only from new posts, so an older post cannot overwrite staff's venue", async () => {
  const { t, connectorId, communityProfileId } = await seedDiscordIntake({ mode: "autopublish" });
  const eventId = await seedEvent(t, communityProfileId, { slug: "night-at-ari", venueLabel: "Main Hall" });
  await seedPost(t, connectorId, M1, "Night at Ari, venue Room A, 21:00");
  await record(t, "create", message(M2, { content: "Start   moved\nto 22:00" }));
  const { runId, draftId, claim } = await startRun(t);
  assert.equal(claim.kind === "run" && claim.modelText.startsWith(`New or changed posts:\n[message ${M2}]`), true);
  const startBefore = (await t.run(ctx => ctx.db.get(eventId)))!.startAt!;
  const base = candidate({ kind: "update", slug: "night-at-ari" });
  const result = await t.mutation(internal.discordIntake.finishRun, { runId, draftId, candidate: { ...base, event: { ...base.event, title: "Renamed", venueLabel: "Room A" }, evidence: [
    { fieldPath: "event.start", origin: "text", excerpt: "start moved to 22:00", assessment: "explicit" },
    { fieldPath: "event.venueLabel", origin: "text", excerpt: "venue Room A", assessment: "explicit" },
    { fieldPath: "event.title", origin: "text", excerpt: null, assessment: "explicit" },
  ] } });
  assert.equal(result.outcome, "updated");
  const event = (await t.run(ctx => ctx.db.get(eventId)))!;
  assert.equal(event.venueLabel, "Main Hall");
  assert.equal(event.title, "Night at Ari");
  assert.equal(event.startAt, startBefore + 3_600_000);
});

it("gives a later flyer's run its own poster, then a context poster no run has used", async () => {
  const { t } = await seedDiscordIntake();
  const flyer = (name: string, byteLength: number) => ({ url: `https://cdn.discordapp.com/attachments/1/2/${name}.png`, contentType: "image/png", byteLength });
  await record(t, "create", message(M1, { attachments: [flyer("first", 900)] }));
  const first = await startRun(t);
  await t.mutation(internal.discordIntake.finishRun, { runId: first.runId, draftId: first.draftId, candidate: candidate({ kind: "new" }) });
  await record(t, "create", message(M2, { attachments: [flyer("second", 100)] }));
  const second = await startRun(t);
  assert.deepEqual(second.claim.kind === "run" && second.claim.posters, [flyer("second", 100)]);
  await t.mutation(internal.discordIntake.failRun, { runId: second.runId, reason: "extraction_failed" });
  await record(t, "create", message(M3));
  const third = await startRun(t);
  assert.deepEqual(third.claim.kind === "run" && third.claim.posters, [flyer("second", 100)]);
  await record(t, "delete", { messageId: M2 });
  const stale = await t.mutation(internal.discordIntake.finishRun, {
    runId: third.runId, draftId: third.draftId, candidate: candidate({ kind: "new" }),
  });
  assert.equal(stale.outcome, "superseded");
  const retry = await startRun(t);
  assert.deepEqual(retry.claim.kind === "run" && retry.claim.posters, []);
});

it("writes an edit of a held post into the pending draft, keeping staff's fields and moving new posters", async () => {
  const { t, authorityUserId } = await seedDiscordIntake();
  await record(t, "create", message(M1));
  const first = await startRun(t);
  const held = await t.mutation(internal.discordIntake.finishRun, { runId: first.runId, draftId: first.draftId, candidate: candidate({ kind: "new" }) });
  assert.equal(held.draftId, first.draftId);
  await t.run(async ctx => saveIntakeDraft(ctx.db, authorityUserId, { draftId: first.draftId, expectedVersion: (await ctx.db.get(first.draftId))!.version, patch: { title: "Staff Title" } }));

  await record(t, "update", message(M1, { content: "now 22:00", editedAt: Date.now() }));
  const second = await startRun(t);
  const now = Date.now();
  const { sourceId, artworkId } = await t.run(async ctx => {
    const sourceId = await ctx.db.insert("eventPosterSources", { purpose: "event_poster", actorUserId: authorityUserId, draftId: second.draftId, contentType: "image/png", byteLength: 10, sha256: "a".repeat(64), reservedBytes: 20, state: "ready", uploadedAt: now, lastActivityAt: now, expiresAt: now + 86_400_000, uploadExpiresAt: now });
    const artworkId = await ctx.db.insert("eventPosterArtwork", { actorUserId: authorityUserId, draftId: second.draftId, sourceId, state: "ready", createdAt: now, expiresAt: now + 86_400_000 });
    await ctx.db.patch(second.draftId, { artworkAssetId: artworkId });
    return { sourceId, artworkId };
  });
  const base = candidate({ kind: "new" });
  const result = await t.mutation(internal.discordIntake.finishRun, { runId: second.runId, draftId: second.draftId, candidate: { ...base, event: { ...base.event, venueLabel: "Moved Room" } } });
  assert.deepEqual({ outcome: result.outcome, draftId: result.draftId }, { outcome: "draft", draftId: first.draftId });
  const pending = await getDraft(t, first.draftId);
  assert.equal(pending.fields.title, "Staff Title");
  assert.equal(pending.fields.tentative.venueLabel, "Moved Room");
  assert.equal(pending.fields.tentative.communitySlug, "night-club");
  assert.equal(pending.fields.sourceUrl, DISCORD_LINK);
  assert.equal(pending.artworkAssetId, artworkId);
  assert.equal((await t.run(ctx => ctx.db.get(sourceId)))!.draftId, first.draftId);
  assert.equal((await t.run(ctx => ctx.db.get(artworkId)))!.draftId, first.draftId);
  assert.ok((await getDraft(t, second.draftId)).expiresAt <= Date.now());
  const run = await getRun(t, second.runId);
  assert.deepEqual({ reason: run.reason, draftId: run.draftId }, { reason: "draft", draftId: first.draftId });
  assert.ok((await t.run(ctx => ctx.db.query("discordIntakeSources").collect())).every(row => row.draftId === first.draftId));
});

it("moves a late post's poster onto a held draft from a previous authority", async () => {
  const { t, authorityUserId } = await seedDiscordIntake();
  await record(t, "create", message(M1));
  const first = await startRun(t);
  await t.mutation(internal.discordIntake.finishRun, { runId: first.runId, draftId: first.draftId, candidate: candidate({ kind: "new" }) });
  await t.run(async ctx => ctx.db.patch(first.draftId, { actorUserId: await ctx.db.insert("users", { clerkUserId: newClerkUserId() }) }));

  await record(t, "update", message(M1, { content: "now 22:00", editedAt: Date.now() }));
  const second = await startRun(t);
  const now = Date.now();
  const sourceId = await t.run(ctx => ctx.db.insert("eventPosterSources", { purpose: "event_poster", actorUserId: authorityUserId, draftId: second.draftId, contentType: "image/png", byteLength: 10, sha256: "a".repeat(64), reservedBytes: 20, state: "ready", uploadedAt: now, lastActivityAt: now, expiresAt: now + 86_400_000, uploadExpiresAt: now + 86_400_000 }));
  await t.mutation(internal.discordIntake.finishRun, { runId: second.runId, draftId: second.draftId, candidate: candidate({ kind: "new" }) });
  assert.equal((await t.run(ctx => ctx.db.get(sourceId)))!.draftId, first.draftId);
});

it("expires the working draft an update never used and keeps it on the run", async () => {
  const { t, connectorId, communityProfileId } = await seedDiscordIntake({ mode: "autopublish" });
  const eventId = await seedEvent(t, communityProfileId, { slug: "night-at-ari" });
  await linkEvent(t, connectorId, eventId, M1);
  await record(t, "update", message(M1, { createdAt: Date.now() - 10_000, content: "now 22:00", editedAt: Date.now() }));
  const { runId, draftId } = await startRun(t);
  const result = await t.mutation(internal.discordIntake.finishRun, { runId, draftId, candidate: candidate({ kind: "update", slug: "night-at-ari" }) });
  assert.equal(result.outcome, "updated");
  assert.ok((await getDraft(t, draftId)).expiresAt <= Date.now());
  assert.equal((await getRun(t, runId)).draftId, draftId);
});

it("keeps the run's own draft on it when a replayed publish answers with another draft", async () => {
  const { t, authorityUserId } = await seedDiscordIntake({ mode: "autopublish" });
  await record(t, "create", message(M1));
  const { runId, draftId } = await startRun(t);
  await t.mutation(internal.discordIntake.finishRun, { runId, draftId, candidate: candidate({ kind: "new" }) });
  const retry = await t.run(async ctx => {
    for (const link of await ctx.db.query("eventSyncLinks").collect()) await ctx.db.delete(link._id);
    await ctx.db.patch(runId, { state: "running" });
    return ctx.db.insert("eventIntakeDrafts", { actorUserId: authorityUserId, version: 1, fields: {}, provenance: [], createdAt: Date.now(), updatedAt: Date.now(), expiresAt: Date.now() + 86_400_000 });
  });
  const result = await t.mutation(internal.discordIntake.finishRun, { runId, draftId: retry, candidate: candidate({ kind: "new" }) });
  assert.deepEqual({ outcome: result.outcome, draftId: result.draftId }, { outcome: "published", draftId });
  assert.equal((await getRun(t, runId)).draftId, retry);
  assert.ok((await getDraft(t, retry)).expiresAt <= Date.now());
});

it("leaves a field alone when explicit evidence names a null value, except time TBA", async () => {
  const { t, connectorId, communityProfileId } = await seedDiscordIntake({ mode: "autopublish" });
  const eventId = await seedEvent(t, communityProfileId, { slug: "night-at-ari", venueLabel: "Main Hall" });
  await linkEvent(t, connectorId, eventId, M1);
  await record(t, "update", message(M1, { createdAt: Date.now() - 10_000, content: "venue gone, time TBA", editedAt: Date.now() }));
  const { runId, draftId } = await startRun(t);
  const base = candidate({ kind: "update", slug: "night-at-ari" });
  await t.mutation(internal.discordIntake.finishRun, { runId, draftId, candidate: { ...base, event: { ...base.event, start: null, venueLabel: null }, evidence: [
    { fieldPath: "event.venueLabel", origin: "text", excerpt: "venue gone", assessment: "explicit" },
    { fieldPath: "event.timeTba", origin: "text", excerpt: "time TBA", assessment: "explicit" },
  ] } });
  const event = (await t.run(ctx => ctx.db.get(eventId)))!;
  assert.equal(event.venueLabel, "Main Hall");
  assert.equal(event.scheduleKind, "date_only");
});

for (const [name, event, evidence, dateMoves] of [
  ["a date with no start", { start: null, startDate: dateIn(8), eventDate: dateIn(8) }, [
    { fieldPath: "event.eventDate", origin: "text", excerpt: "moved to saturday", assessment: "explicit" },
    { fieldPath: "event.startDate", origin: "text", excerpt: "moved to saturday", assessment: "explicit" },
  ], true],
  ["a start the candidate drops", { start: "9pm", startDate: null, timezone: null }, [
    { fieldPath: "event.start", origin: "text", excerpt: "moved to saturday", assessment: "explicit" },
  ], false],
] as const) {
  it(`keeps the event timed when explicit evidence names ${name}`, async () => {
    const { t, connectorId, communityProfileId } = await seedDiscordIntake({ mode: "autopublish" });
    const eventId = await seedEvent(t, communityProfileId, { slug: "night-at-ari" });
    await linkEvent(t, connectorId, eventId, M1);
    await record(t, "update", message(M1, { createdAt: Date.now() - 10_000, content: "moved to saturday", editedAt: Date.now() }));
    const { runId, draftId } = await startRun(t);
    const before = (await t.run(ctx => ctx.db.get(eventId)))!;
    const base = candidate({ kind: "update", slug: "night-at-ari" });
    const result = await t.mutation(internal.discordIntake.finishRun, { runId, draftId, candidate: { ...base, event: { ...base.event, ...event }, evidence } });
    assert.equal(result.outcome, "updated");
    const after = (await t.run(ctx => ctx.db.get(eventId)))!;
    assert.equal(after.scheduleKind, "timed");
    assert.equal(after.startAt, dateMoves ? before.startAt! + 86_400_000 : before.startAt);
  });
}

it("keeps the lineup out of an update that never read the event", async () => {
  const lineupAfter = async (decision: (slug: string) => unknown, expectedUpdatedAt: boolean) => {
    const { t, connectorId, communityProfileId } = await seedDiscordIntake({ mode: "autopublish" });
    const eventId = await seedEvent(t, communityProfileId, { slug: "night-at-ari" });
    await linkEvent(t, connectorId, eventId, M1);
    await record(t, "update", message(M1, { createdAt: Date.now() - 10_000, content: "DJ Bo replaces DJ Cy", editedAt: Date.now() }));
    const { runId, draftId } = await startRun(t);
    const base = candidate(decision("night-at-ari"));
    await t.mutation(internal.discordIntake.finishRun, { runId, draftId, ...(expectedUpdatedAt ? { expectedUpdatedAt: (await t.run(ctx => ctx.db.get(eventId)))!.updatedAt } : {}), candidate: {
      ...base, lineup: [{ performerLabel: "DJ Bo", personSlug: null, roleLabel: null, start: null, end: null, startDate: null, endDate: null }],
      evidence: [{ fieldPath: "lineup.0.performerLabel", origin: "text", excerpt: "DJ Bo", assessment: "explicit" }],
    } });
    return (await t.query(internal.discordIntake.getEventForAgent, { runId, slug: "night-at-ari" }))!.fields.lineup ?? [];
  };
  assert.deepEqual(await lineupAfter(slug => ({ kind: "update", slug }), false), []);
  assert.deepEqual(await lineupAfter(() => ({ kind: "new" }), false), []);
  assert.equal((await lineupAfter(slug => ({ kind: "update", slug }), true)).length, 1);
});

it("holds a mixed run that answers new instead of patching the linked event", async () => {
  const { t, connectorId, communityProfileId } = await seedDiscordIntake({ mode: "autopublish" });
  const eventId = await seedEvent(t, communityProfileId, { slug: "night-at-ari", venueLabel: "Main Hall" });
  await linkEvent(t, connectorId, eventId, M1);
  await record(t, "update", message(M1, { createdAt: Date.now() - 10_000, content: "now 22:00", editedAt: Date.now() }));
  await record(t, "create", message(M2, { content: "second night, now 22:00" }));
  const { runId, draftId } = await startRun(t);
  const startBefore = (await t.run(ctx => ctx.db.get(eventId)))!.startAt;
  const result = await t.mutation(internal.discordIntake.finishRun, { runId, draftId, candidate: candidate({ kind: "new" }) });
  assert.deepEqual({ outcome: result.outcome, draftId: result.draftId, eventId: result.eventId }, { outcome: "draft", draftId, eventId });
  assert.equal((await t.run(ctx => ctx.db.get(eventId)))!.startAt, startBefore);
  assert.equal((await t.run(ctx => ctx.db.query("events").collect())).length, 1);
});

it("holds a candidate whose update slug did not resolve", async () => {
  const { t } = await seedDiscordIntake({ mode: "autopublish" });
  await record(t, "create", message(M1));
  const { runId, draftId } = await startRun(t);
  const result = await t.mutation(internal.discordIntake.finishRun, { runId, draftId, candidate: { ...candidate({ kind: "new" }), questions: [{ fieldPath: "decision.slug", reason: "unresolved_event", alternatives: ["night-at-ari"] }] } });
  assert.deepEqual({ outcome: result.outcome, draftId: result.draftId }, { outcome: "draft", draftId });
  assert.equal((await t.run(ctx => ctx.db.query("events").collect())).length, 0);
});
