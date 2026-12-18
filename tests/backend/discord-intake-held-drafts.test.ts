import assert from "node:assert/strict";
import { it } from "node:test";
import { api, internal } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { dismissHeldDraft, heldUpdatePatch } from "../../convex/_eventIntakeHeld";
import { newClerkUserId } from "./_clerkTestIdentity";
import { GUILD, M1, M2, message, record, seedDiscordIntake } from "./helpers/discord-intake";
import {
  EVENT_DATE,
  M3,
  M4,
  type T,
  candidate,
  flagLink,
  getDraft,
  getRun,
  linkEvent,
  pendingRun,
  seedEvent,
  seedPost,
  startRun,
} from "./_discordIntakeRunFixture";

/** A community owner's view of the held imports section. */
const heldRows = async (t: T, communityProfileId: Id<"profiles">) => {
  const subject = newClerkUserId();
  await t.run(async ctx => {
    const userId = await ctx.db.insert("users", { clerkUserId: subject });
    await ctx.db.insert("profileOwners", { profileId: communityProfileId, userId, roleKey: "owner", state: "active", grantedAt: Date.now(), updatedAt: Date.now() });
  });
  return t.withIdentity({ subject, issuer: "test", tokenIdentifier: `test|${subject}`, emailVerified: true }).query(api.eventInventory.listHeldImports, { communityProfileId });
};
const finish = async (t: T, decision: unknown, overrides: Record<string, unknown> = {}, rest: Record<string, unknown> = {}, expectedUpdatedAt?: number) => {
  const { runId, draftId } = await startRun(t);
  const base = candidate(decision);
  const result = await t.mutation(internal.discordIntake.finishRun, { runId, draftId, expectedUpdatedAt, candidate: { ...base, ...rest, event: { ...base.event, ...overrides } } });
  return { ...result, runId, workingDraftId: draftId };
};

it("dismisses a held draft when its post is edited into chatter, and a later edit refiles", async () => {
  const { t, communityProfileId } = await seedDiscordIntake();
  await record(t, "create", message(M1));
  const held = await finish(t, { kind: "new" });
  await record(t, "update", message(M1, { content: "never mind", editedAt: Date.now() }));
  const chatter = await finish(t, { kind: "not_event", reason: "" });
  assert.equal(chatter.outcome, "not_event");
  const draft = await getDraft(t, held.draftId!);
  assert.ok(draft.dismissedAt && draft.resolvedAt);
  assert.ok(draft.expiresAt > Date.now());
  assert.ok((await getDraft(t, chatter.workingDraftId)).expiresAt <= Date.now());
  assert.equal((await t.run(ctx => ctx.db.query("eventSyncLinks").collect()))[0].draftId, undefined);
  assert.deepEqual(await heldRows(t, communityProfileId), []);
  await record(t, "update", message(M1, { content: "back on", editedAt: Date.now() }));
  const refiled = await finish(t, { kind: "new" });
  assert.equal(refiled.outcome, "draft");
  assert.notEqual(refiled.draftId, held.draftId);
  assert.deepEqual((await heldRows(t, communityProfileId)).map(row => row.kind === "new" && row.draftId), [refiled.draftId]);
});

it("dismisses an autopublish connector's held draft too, and never a published one", async () => {
  const { t } = await seedDiscordIntake({ mode: "autopublish" });
  await record(t, "create", message(M1));
  const held = await finish(t, { kind: "new" }, { title: null });
  assert.equal(held.outcome, "draft");
  await record(t, "update", message(M1, { content: "never mind", editedAt: Date.now() }));
  await finish(t, { kind: "not_event", reason: "" });
  assert.ok((await getDraft(t, held.draftId!)).dismissedAt);

  await record(t, "create", message(M2));
  const published = await finish(t, { kind: "new" });
  assert.equal(published.outcome, "published");
  await record(t, "update", message(M2, { content: "never mind", editedAt: Date.now() }));
  await finish(t, { kind: "not_event", reason: "" });
  assert.equal((await getDraft(t, published.draftId!)).dismissedAt, undefined);
  assert.equal((await t.run(ctx => ctx.db.get(published.eventId!)))!.publicationState, "published");
});

it("refreshes an autopublish failure in full when its post is edited", async () => {
  const { t, communityProfileId } = await seedDiscordIntake({ mode: "autopublish" });
  await record(t, "create", message(M1));
  delete process.env.EVENT_DATE_ONLY_ENABLED;
  try {
    const held = await finish(t, { kind: "new" }, { start: null, timezone: null, communitySlug: "other-club" });
    assert.equal(held.outcome, "draft");
    const { fields } = await getDraft(t, held.draftId!);
    assert.equal(fields.title, undefined);
    assert.equal(fields.communitySlug, undefined);
    assert.equal(fields.timeTba, undefined);
    assert.equal(fields.sourceText, "Ari: Friday");
    assert.equal(fields.tentative?.title, "Night at Ari");
    assert.equal(fields.tentative?.communitySlug, "night-club");
    await record(t, "update", message(M1, { content: "renamed", editedAt: Date.now() }));
    const edited = await finish(t, { kind: "new" }, { title: "Renamed Night", venueLabel: "Attic", start: null, timezone: null });
    assert.equal(edited.outcome, "draft");
    assert.equal(edited.draftId, held.draftId);
    const [row] = await heldRows(t, communityProfileId);
    assert.equal(row.kind, "new");
    assert.equal(row.kind === "new" && row.title, "Renamed Night");
  } finally {
    process.env.EVENT_DATE_ONLY_ENABLED = "true";
  }
});

/** A second connector on the community with one held draft of its own. */
const foreignDraft = (t: T, connectorId: Id<"eventConnectors">, communityProfileId: Id<"profiles">) => t.run(async ctx => {
  const now = Date.now();
  const { authorityUserId } = (await ctx.db.get(connectorId))!;
  const other = await ctx.db.insert("eventConnectors", { communityProfileId, kind: "discord_announcements", direction: "import", mode: "hold", authorityUserId, target: { guildId: GUILD, channelId: "100000000000000009", channelName: "other" }, state: "active", createdAt: now, updatedAt: now });
  const draftId = await ctx.db.insert("eventIntakeDrafts", { actorUserId: authorityUserId, connectorId: other, version: 1, fields: { tentative: { title: "Elsewhere" } }, provenance: [], createdAt: now, updatedAt: now, expiresAt: now + 86_400_000 });
  await ctx.db.insert("eventSyncLinks", { connectorId: other, draftId, externalId: "300000000000000099", state: "linked", createdAt: now, updatedAt: now });
  return draftId;
});

it("list_events appends this connector's pending held drafts, never a working or foreign one", async () => {
  const { t, connectorId, communityProfileId } = await seedDiscordIntake();
  await seedEvent(t, communityProfileId, { slug: "night-at-ari", daysOut: 2 });
  await foreignDraft(t, connectorId, communityProfileId);
  await record(t, "create", message(M1));
  const first = await finish(t, { kind: "new" }, { start: "22:00" });
  await record(t, "create", message(M2));
  const untitled = await finish(t, { kind: "new" }, { title: null, eventDate: null, start: null, timezone: null });
  await record(t, "create", message(M3));
  const dismissed = await finish(t, { kind: "new" });
  await t.run(async ctx => dismissHeldDraft(ctx, (await ctx.db.get(dismissed.draftId!))!, Date.now()));
  await record(t, "create", message(M4));
  const { runId } = await startRun(t);
  const rows = await t.query(internal.discordIntake.listEventsForAgent, { runId, limit: 40 });
  assert.deepEqual(rows.slice(1), [
    { slug: `draft:${untitled.draftId}`, title: "", eventDate: null, start: null, lineupSummary: "" },
    { slug: `draft:${first.draftId}`, title: "Night at Ari", eventDate: EVENT_DATE, start: "22:00", lineupSummary: "" },
  ]);
  assert.equal(rows[0].slug, "night-at-ari");
  // A busy calendar gives way, so a late flyer can still find its draft.
  assert.deepEqual((await t.query(internal.discordIntake.listEventsForAgent, { runId, limit: 2 })).map(row => row.slug), [`draft:${untitled.draftId}`, `draft:${first.draftId}`]);
});

it("list_events leaves out the run's own draft and keeps its prior events when the limit is tight", async () => {
  const { t, connectorId, communityProfileId } = await seedDiscordIntake();
  const priorId = await seedEvent(t, communityProfileId, { slug: "night-at-ari" });
  await linkEvent(t, connectorId, priorId, M1);
  await record(t, "create", message(M2));
  const held = await finish(t, { kind: "new" });
  await record(t, "update", message(M1, { createdAt: Date.now() - 10_000, content: "now 22:00", editedAt: Date.now() }));
  const runId = (await pendingRun(t))._id;
  await t.mutation(internal.discordIntake.claimRun, { runId });
  assert.deepEqual((await t.query(internal.discordIntake.listEventsForAgent, { runId, limit: 1 })).map(row => row.slug), ["night-at-ari"]);
  await t.run(ctx => ctx.db.patch(runId, { draftId: held.draftId }));
  assert.deepEqual((await t.query(internal.discordIntake.listEventsForAgent, { runId, limit: 40 })).map(row => row.slug), ["night-at-ari"]);
});

it("get_event reads a held draft of this connector as it would publish, without the post's own URL", async () => {
  const { t, connectorId, communityProfileId } = await seedDiscordIntake();
  await record(t, "create", message(M1));
  const { draftId } = await finish(t, { kind: "new" }, { start: "22:00" });
  await t.run(async ctx => {
    const draft = (await ctx.db.get(draftId!))!;
    await ctx.db.patch(draftId!, { fields: { ...draft.fields, title: "Staff Title" } });
  });
  const foreign = await foreignDraft(t, connectorId, communityProfileId);
  await record(t, "create", message(M2));
  const { runId } = await startRun(t);
  const read = await t.query(internal.discordIntake.getEventForAgent, { runId, slug: `draft:${draftId}` });
  assert.equal(read!.updatedAt, (await getDraft(t, draftId!)).updatedAt);
  assert.deepEqual(read!.fields, { communitySlug: "night-club", title: "Staff Title", eventDate: EVENT_DATE, timeTba: false, timezone: "Europe/London", start: { time: "22:00" }, venueLabel: "Other Room" });
  for (const slug of [`draft:${foreign}`, "draft:nonsense", "draft:"]) assert.equal(await t.query(internal.discordIntake.getEventForAgent, { runId, slug }), null, slug);
  await t.run(async ctx => dismissHeldDraft(ctx, (await ctx.db.get(draftId!))!, Date.now()));
  assert.equal(await t.query(internal.discordIntake.getEventForAgent, { runId, slug: `draft:${draftId}` }), null);
});

it("a late flyer that names a held draft refreshes it and files no second one", async () => {
  const { t, authorityUserId, communityProfileId } = await seedDiscordIntake();
  await record(t, "create", message(M1));
  const first = await finish(t, { kind: "new" });
  await record(t, "create", message(M2, { content: "flyer" }));
  const { runId, draftId } = await startRun(t);
  const posterId = await t.run(ctx => ctx.db.insert("eventPosterSources", { purpose: "event_poster", actorUserId: authorityUserId, draftId, contentType: "image/png", byteLength: 10, sha256: "a".repeat(64), reservedBytes: 20, state: "ready", uploadedAt: Date.now(), lastActivityAt: Date.now(), expiresAt: Date.now() + 86_400_000, uploadExpiresAt: Date.now() }));
  const base = candidate({ kind: "update", slug: `draft:${first.draftId}` });
  const result = await t.mutation(internal.discordIntake.finishRun, { runId, draftId, candidate: { ...base, event: { ...base.event, venueLabel: "Flyer Room" } } });
  assert.equal(result.outcome, "draft");
  assert.equal(result.draftId, first.draftId);
  assert.equal((await getDraft(t, first.draftId!)).fields.tentative?.venueLabel, "Flyer Room");
  assert.ok((await getDraft(t, draftId)).expiresAt <= Date.now());
  await t.run(async ctx => {
    assert.equal((await ctx.db.get(posterId))!.draftId, first.draftId);
    assert.deepEqual((await ctx.db.query("eventSyncLinks").collect()).map(link => [link.externalId, link.draftId]), [[M1, first.draftId]]);
    assert.deepEqual((await ctx.db.query("discordIntakeSources").collect()).map(row => [row.messageId, row.externalId, row.draftId]), [[M1, M1, first.draftId], [M2, M1, first.draftId]]);
  });
  const run = await getRun(t, runId);
  assert.deepEqual(run.decision, { kind: "new" });
  assert.equal(run.draftId, first.draftId);
  assert.deepEqual((await heldRows(t, communityProfileId)).map(row => row.kind), ["new"]);
  // The flyer's own edit now reaches the same draft through its source row.
  await record(t, "update", message(M2, { content: "flyer v2", editedAt: Date.now() }));
  const edited = await finish(t, { kind: "new" });
  assert.equal(edited.outcome, "draft");
  assert.equal(edited.draftId, first.draftId);
});

it("merges a flyer into a proposed update without touching the event, and clears that event's flag", async () => {
  const { t, connectorId, communityProfileId } = await seedDiscordIntake();
  const eventId = await seedEvent(t, communityProfileId, { slug: "night-at-ari", venueLabel: "Main Hall" });
  await linkEvent(t, connectorId, eventId, M1);
  await seedPost(t, connectorId, M1, "Night at Ari");
  await record(t, "update", message(M1, { createdAt: Date.now() - 10_000, content: "now 22:00", editedAt: Date.now() }));
  const proposed = await finish(t, { kind: "update", slug: "night-at-ari" });
  await flagLink(t, connectorId, M1);
  const before = await t.run(ctx => ctx.db.get(eventId));
  await record(t, "create", message(M2, { content: "flyer" }));
  const result = await finish(t, { kind: "update", slug: `draft:${proposed.draftId}` });
  assert.equal(result.outcome, "draft");
  assert.equal(result.eventId, eventId);
  assert.deepEqual(await t.run(ctx => ctx.db.get(eventId)), before);
  assert.deepEqual((await t.run(ctx => ctx.db.query("eventSyncLinks").collect())).map(link => [link.state, link.draftId]), [["linked", proposed.draftId]]);
});

it("ignores a draft slug from another connector and files the post on its own", async () => {
  const { t, connectorId, communityProfileId } = await seedDiscordIntake();
  const foreign = await foreignDraft(t, connectorId, communityProfileId);
  await record(t, "create", message(M1));
  const result = await finish(t, { kind: "update", slug: `draft:${foreign}` });
  assert.equal(result.outcome, "draft");
  assert.notEqual(result.draftId, foreign);
  assert.equal((await getDraft(t, foreign)).fields.tentative?.title, "Elsewhere");
  assert.deepEqual((await getRun(t, result.runId)).decision, { kind: "new" });
});

it("falls through as new when the named draft is gone, and holds rather than publishes", async () => {
  const { t } = await seedDiscordIntake({ mode: "autopublish" });
  await record(t, "create", message(M1));
  const first = await finish(t, { kind: "new" }, { title: null });
  await t.run(async ctx => {
    await dismissHeldDraft(ctx, (await ctx.db.get(first.draftId!))!, Date.now());
    await ctx.db.delete(first.draftId!);
  });
  await record(t, "create", message(M2));
  const result = await finish(t, { kind: "update", slug: `draft:${first.draftId}` });
  assert.equal(result.outcome, "draft");
  assert.notEqual(result.draftId, first.draftId);
  assert.equal((await t.run(ctx => ctx.db.query("events").collect())).length, 0);
  assert.deepEqual((await getRun(t, result.runId)).decision, { kind: "new" });
  assert.ok((await t.run(ctx => ctx.db.query("discordIntakeSources").collect())).some(row => row.messageId === M2 && row.externalId === M2));
});

it("never patches the linked event from a draft slug whose draft expired", async () => {
  const { t, authorityUserId, connectorId, communityProfileId } = await seedDiscordIntake({ mode: "autopublish" });
  const eventId = await seedEvent(t, communityProfileId, { slug: "night-at-ari", venueLabel: "Main Hall" });
  await linkEvent(t, connectorId, eventId, M1);
  const expired = await t.run(async ctx => {
    const now = Date.now();
    const draftId = await ctx.db.insert("eventIntakeDrafts", { actorUserId: authorityUserId, connectorId, version: 1, fields: {}, provenance: [], createdAt: now, updatedAt: now, expiresAt: now - 1 });
    const link = await ctx.db.query("eventSyncLinks").withIndex("by_connectorId_externalId", q => q.eq("connectorId", connectorId).eq("externalId", M1)).unique();
    await ctx.db.patch(link!._id, { draftId });
    return draftId;
  });
  await seedPost(t, connectorId, M1, "Night at Ari");
  await record(t, "update", message(M1, { createdAt: Date.now() - 10_000, content: "now 22:00", editedAt: Date.now() }));
  const before = await t.run(ctx => ctx.db.get(eventId));
  const result = await finish(t, { kind: "update", slug: `draft:${expired}` });
  assert.equal(result.outcome, "draft");
  assert.deepEqual(await t.run(ctx => ctx.db.get(eventId)), before);
});

const performer = (performerLabel: string) => ({ performerLabel, personSlug: null, roleLabel: null, start: null, end: null, startDate: null, endDate: null });
const THIN = { start: null, end: null, timezone: null, venueLabel: null, summary: null };
const explicit = (fieldPath: string, excerpt: string) => ({ fieldPath, origin: "text", excerpt, assessment: "explicit" });
const changedFields = async (t: T, communityProfileId: Id<"profiles">) => {
  const [row] = await heldRows(t, communityProfileId);
  return row.kind === "update" ? row.changes.map(change => change.field) : [];
};

it("a thin flyer adds to a held draft and loses nothing the first post stated", async () => {
  const { t, communityProfileId } = await seedDiscordIntake();
  await record(t, "create", message(M1, { content: "Night at Ari, 22:00, Other Room, with DJ One" }));
  const first = await finish(t, { kind: "new" }, { summary: "First post summary" }, {
    lineup: [performer("DJ One")], evidence: [explicit("event.venueLabel", "Other Room"), explicit("event.start", "22:00")], questions: [{ fieldPath: "event.end", reason: "held_question", alternatives: [] }],
  });
  await record(t, "create", message(M2, { content: "flyer, starts 23:00" }));
  await finish(t, { kind: "update", slug: `draft:${first.draftId}` }, { ...THIN, title: "Flyer Title", start: "23:00" }, {
    evidence: [explicit("event.title", "flyer"), explicit("event.start", "starts 23:00")], questions: [{ fieldPath: "event.doors", reason: "flyer_question", alternatives: [] }],
  });
  const { fields } = await getDraft(t, first.draftId!);
  assert.equal(fields.tentative?.title, "Flyer Title");
  assert.deepEqual(fields.tentative?.start, { time: "23:00" });
  assert.equal(fields.tentative?.venueLabel, "Other Room");
  assert.equal(fields.tentative?.summary, "First post summary");
  assert.equal(fields.tentative?.eventDate, EVENT_DATE);
  // The candidate's explicit null timezone must not erase the zone the draft already has.
  assert.equal(fields.tentative?.timezone, "Europe/London");
  assert.deepEqual(fields.tentative?.lineup?.map(row => row.performerLabel), ["DJ One"]);
  assert.equal(fields.tentative?.communitySlug, "night-club");
  assert.deepEqual(fields.evidence?.map(row => [row.fieldPath, row.excerpt]), [["event.title", "flyer"], ["event.start", "starts 23:00"], ["event.venueLabel", "Other Room"]]);
  assert.ok(fields.questions?.some(question => question.startsWith("event.doors: flyer_question")));
  assert.ok(!fields.questions?.some(question => question.startsWith("event.end: held_question")));
  const [row] = await heldRows(t, communityProfileId);
  assert.equal(row.kind === "new" && row.title, "Flyer Title");
});

it("a flyer and then its edit keep a proposed update's explicit start", async () => {
  const { t, connectorId, communityProfileId } = await seedDiscordIntake();
  const eventId = await seedEvent(t, communityProfileId, { slug: "night-at-ari" });
  await linkEvent(t, connectorId, eventId, M1);
  await seedPost(t, connectorId, M1, "Night at Ari");
  await record(t, "update", message(M1, { createdAt: Date.now() - 10_000, content: "now 22:00", editedAt: Date.now() }));
  const proposed = await finish(t, { kind: "update", slug: "night-at-ari" });
  assert.ok((await changedFields(t, communityProfileId)).includes("start"));
  // The model copies the time from get_event; the excerpt is not in the flyer, so its evidence comes back inferred.
  await record(t, "create", message(M2, { content: "flyer" }));
  await finish(t, { kind: "update", slug: `draft:${proposed.draftId}` });
  assert.ok((await changedFields(t, communityProfileId)).includes("start"));
  await record(t, "update", message(M2, { content: "flyer v2", editedAt: Date.now() }));
  const edit = await finish(t, { kind: "new" }, THIN, { evidence: [] });
  assert.equal(edit.draftId, proposed.draftId);
  assert.ok((await changedFields(t, communityProfileId)).includes("start"));
  assert.deepEqual((await getDraft(t, proposed.draftId!)).fields.tentative?.start, { time: "22:00" });
});

it("a flyer's lineup replaces the held one with its evidence, so an unread partial lineup cannot reach the event", async () => {
  const { t, connectorId, communityProfileId } = await seedDiscordIntake();
  const eventId = await seedEvent(t, communityProfileId, { slug: "night-at-ari" });
  await linkEvent(t, connectorId, eventId, M1);
  await seedPost(t, connectorId, M1, "Night at Ari");
  await record(t, "update", message(M1, { createdAt: Date.now() - 10_000, content: "now 22:00 with DJ One", editedAt: Date.now() }));
  const proposed = await finish(t, { kind: "update", slug: "night-at-ari" }, {}, {
    lineup: [performer("DJ One")], evidence: [explicit("event.start", "now 22:00"), explicit("lineup.0.performerLabel", "DJ One")],
  }, (await t.run(ctx => ctx.db.get(eventId)))!.updatedAt);
  assert.ok((await changedFields(t, communityProfileId)).includes("lineup"));
  // A flyer with no lineup leaves it alone.
  await record(t, "create", message(M2, { content: "flyer" }));
  await finish(t, { kind: "update", slug: `draft:${proposed.draftId}` }, THIN, { evidence: [] });
  assert.ok((await changedFields(t, communityProfileId)).includes("lineup"));
  // One that skipped get_event has its lineup evidence downgraded, and the held evidence must not vouch for it.
  await record(t, "create", message(M3, { content: "flyer with DJ Two" }));
  await finish(t, { kind: "update", slug: `draft:${proposed.draftId}` }, THIN, { lineup: [performer("DJ Two")], evidence: [explicit("lineup.0.performerLabel", "DJ Two")] });
  const fields = await changedFields(t, communityProfileId);
  assert.ok(fields.includes("start"));
  assert.ok(!fields.includes("lineup"));
});

it("keeps explicit evidence when a merge reaches the evidence cap", async () => {
  const { t } = await seedDiscordIntake();
  await record(t, "create", message(M1, { content: "Other Room" }));
  const first = await finish(t, { kind: "new" }, {}, { evidence: [explicit("event.venueLabel", "Other Room")] });
  await record(t, "create", message(M2, { content: "flyer" }));
  const inferred = Array.from({ length: 40 }, (_, index) => ({ fieldPath: `event.note${index}`, origin: "text", excerpt: null, assessment: "inferred" }));
  await finish(t, { kind: "update", slug: `draft:${first.draftId}` }, THIN, { evidence: inferred });
  const { evidence } = (await getDraft(t, first.draftId!)).fields;
  assert.equal(evidence?.length, 40);
  assert.equal(evidence?.[0].fieldPath, "event.venueLabel");
});

it("still lets an edit of the only post behind a draft shrink it", async () => {
  const { t } = await seedDiscordIntake();
  await record(t, "create", message(M1, { content: "Other Room" }));
  const first = await finish(t, { kind: "new" }, { summary: "First post summary" }, { lineup: [performer("DJ One")], evidence: [explicit("event.venueLabel", "Other Room")] });
  await record(t, "update", message(M1, { content: "cut down", editedAt: Date.now() }));
  await finish(t, { kind: "new" }, { venueLabel: null, summary: null }, { evidence: [] });
  const { fields } = await getDraft(t, first.draftId!);
  assert.equal(fields.tentative?.venueLabel, undefined);
  assert.equal(fields.tentative?.summary, undefined);
  assert.equal(fields.tentative?.lineup, undefined);
  assert.deepEqual(fields.evidence, []);
});

it("replaces a draft when a run re-reads every post behind it", async () => {
  const { t } = await seedDiscordIntake();
  await record(t, "create", message(M1));
  await record(t, "create", message(M2));
  const first = await finish(t, { kind: "new" }, { summary: "First post summary" });
  await record(t, "update", message(M1, { content: "one", editedAt: Date.now() }));
  await record(t, "update", message(M2, { content: "two", editedAt: Date.now() }));
  await finish(t, { kind: "new" }, { summary: null });
  assert.equal((await getDraft(t, first.draftId!)).fields.tentative?.summary, undefined);
});

it("keeps a held explicit value when a flyer's differing value is only inferred or conflicting", async () => {
  const { t, connectorId, communityProfileId } = await seedDiscordIntake();
  const eventId = await seedEvent(t, communityProfileId, { slug: "night-at-ari" });
  await linkEvent(t, connectorId, eventId, M1);
  await seedPost(t, connectorId, M1, "Night at Ari");
  await record(t, "update", message(M1, { createdAt: Date.now() - 10_000, content: "now 22:00", editedAt: Date.now() }));
  const proposed = await finish(t, { kind: "update", slug: "night-at-ari" });
  // The excerpt is not in the post, so the first comes back inferred; the second says so itself.
  for (const [messageId, assessment] of [[M2, "explicit"], [M3, "conflicting"]]) {
    await record(t, "create", message(messageId, { content: "doors 11pm" }));
    await finish(t, { kind: "update", slug: `draft:${proposed.draftId}` }, { start: "23:00", venueLabel: "Flyer Room" }, { evidence: [{ fieldPath: "event.start", origin: "text", excerpt: "23:00", assessment }] });
    const { fields } = await getDraft(t, proposed.draftId!);
    assert.deepEqual(fields.tentative?.start, { time: "22:00" }, assessment);
    assert.deepEqual(heldUpdatePatch(fields, "discord_announcements").start, { time: "22:00" }, assessment);
    // A value no explicit entry vouches for still comes across.
    assert.equal(fields.tentative?.venueLabel, "Flyer Room", assessment);
  }
});
