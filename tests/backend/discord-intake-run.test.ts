import assert from "node:assert/strict";
import { it } from "node:test";
import { internal } from "../../convex/_generated/api";
import type { Doc } from "../../convex/_generated/dataModel";
import { buildSourceText, pickPosterAttachments } from "../../convex/_discordIntake";
import { dismissHeldDraft } from "../../convex/_eventIntakeHeld";
import { EVENT_POSTER_MAX_BYTES } from "../../packages/api-contracts/src/event-intake";
import {
  AUTHOR_B,
  CHANNEL,
  GUILD,
  M1,
  M2,
  message,
  record,
  seedCommunity,
  seedDiscordIntake,
} from "./helpers/discord-intake";
import {
  M3,
  candidate,
  dateIn,
  flagLink,
  getRun,
  linkEvent,
  pendingRun,
  seedEvent,
  startRun,
} from "./_discordIntakeRunFixture";

it("labels new posts with their IDs apart from earlier context, and drops context first at the cap", () => {
  const rows = [
    { messageId: M2, authorDisplayName: "Ari", content: "flyer", createdAt: Date.UTC(2026, 10, 1, 20, 1) },
    { messageId: M1, authorDisplayName: "Ari", content: "Friday 9pm", createdAt: Date.UTC(2026, 10, 1, 20, 0) },
    { messageId: M3, authorDisplayName: "Ari", content: "oops", createdAt: 0, deletedAt: 1 },
  ] as Doc<"discordIntakeMessages">[];
  assert.equal(buildSourceText(rows, [M2, M3]).modelText, `New or changed posts:\n[message ${M2}] Ari (created 2026-11-01T20:01:00.000Z): flyer\n\nEarlier posts, for context only:\nAri (created 2026-11-01T20:00:00.000Z): Friday 9pm`);
  assert.equal(buildSourceText(rows, [M1, M2]).modelText, `New or changed posts:\n[message ${M1}] Ari (created 2026-11-01T20:00:00.000Z): Friday 9pm\n[message ${M2}] Ari (created 2026-11-01T20:01:00.000Z): flyer`);
  const longContext = buildSourceText([rows[0], { ...rows[1], content: "x".repeat(12_000) }], [M2]).modelText;
  assert.ok(longContext.includes("flyer") && !longContext.includes("xxx") && !longContext.includes("Earlier posts"));
  const longTrigger = buildSourceText([{ ...rows[0], content: "x".repeat(12_000) }, rows[1]], [M2]).modelText;
  assert.ok(longTrigger.length <= 12_000 && longTrigger.startsWith("New or changed posts:\n[message"));
});

it("picks at most three poster images, trigger posts first, each group largest first", () => {
  const image = (byteLength: number, contentType = "image/png") => ({ url: `https://cdn.discordapp.com/${byteLength}`, contentType, byteLength });
  const rows = [
    { attachments: [image(10), image(50, "image/gif"), image(EVENT_POSTER_MAX_BYTES + 1)] },
    { attachments: [image(30, "image/webp"), image(20, "image/jpeg"), image(40)] },
    { attachments: [image(99)], deletedAt: 1 },
  ] as Doc<"discordIntakeMessages">[];
  assert.deepEqual(pickPosterAttachments(rows).map(item => item.byteLength), [40, 30, 20]);
  assert.deepEqual(pickPosterAttachments(rows.slice(0, 1), rows.slice(1)).map(item => item.byteLength), [10, 40, 30]);
});

it("passes prior events from discordIntakeSources to the agent", async () => {
  const { t, connectorId, communityProfileId } = await seedDiscordIntake();
  const eventId = await seedEvent(t, communityProfileId, { slug: "night-at-ari" });
  await linkEvent(t, connectorId, eventId, M1);
  await record(t, "create", message(M1, { createdAt: Date.now() - 10_000 }));
  await record(t, "update", message(M1, { content: "now 22:00", editedAt: Date.now() }));
  const runId = (await pendingRun(t))._id;
  const claim = await t.mutation(internal.discordIntake.claimRun, { runId });
  assert.equal(claim.kind, "run");
  if (claim.kind !== "run") return;
  assert.deepEqual(claim.context, { trigger: "discord", communitySlug: "night-club", connectorId, mode: "hold", priorEvents: [{ sourceMessageId: M1, eventSlug: "night-at-ari" }] });
  assert.equal(claim.sourceUrl, `https://discord.com/channels/${GUILD}/${CHANNEL}/${M1}`);
  const original = await t.run(async ctx => (await ctx.db.query("discordIntakeMessages").collect()).find(row => row.messageId === M1)!);
  assert.deepEqual(claim.timeSources, [{ id: M1, text: "now 22:00", referenceInstant: new Date(original.createdAt).toISOString() }]);
  assert.ok(claim.modelText.includes(`created ${new Date(original.createdAt).toISOString()}`));
  assert.ok(claim.modelText.includes(`edited ${new Date(original.editedAt!).toISOString()} (change metadata only)`));
});

it("claims legacy connector messages with invalid edit dates using their creation anchor", async () => {
  for (const editedAt of [NaN, 1e20]) {
    const { t } = await seedDiscordIntake();
    const createdAt = Date.now() - 10_000;
    await record(t, "create", message(M1, { createdAt }));
    await t.run(async ({ db }) => { const [row] = await db.query("discordIntakeMessages").collect(); await db.patch(row._id, { editedAt }); });
    const runId = (await pendingRun(t))._id;
    const claim = await t.mutation(internal.discordIntake.claimRun, { runId });
    assert.equal(claim.kind, "run");
    if (claim.kind !== "run") throw new Error("Expected runnable legacy post");
    assert.equal(claim.timeSources[0].referenceInstant, new Date(createdAt).toISOString());
    assert.ok(claim.modelText.includes(new Date(createdAt).toISOString()));
  }
});

it("list_events puts this run's prior events first and drops unpublished and removed events", async () => {
  const { t, connectorId, communityProfileId } = await seedDiscordIntake();
  await seedEvent(t, communityProfileId, { slug: "soon-night", title: "Soon Night", daysOut: 2 });
  // Prior events are listed even outside the date window.
  const priorId = await seedEvent(t, communityProfileId, { slug: "night-at-ari", daysOut: 120 });
  const hiddenId = await seedEvent(t, communityProfileId, { slug: "hidden-night", title: "Hidden Night", daysOut: 3 });
  const removedId = await seedEvent(t, communityProfileId, { slug: "removed-night", title: "Removed Night", daysOut: 4 });
  await t.run(async ctx => {
    await ctx.db.patch(hiddenId, { publicationState: "draft_private" });
    await ctx.db.patch(removedId, { moderationRemovedAt: Date.now() });
  });
  await linkEvent(t, connectorId, priorId, M1);
  await record(t, "create", message(M1));
  const runId = (await pendingRun(t))._id;
  const rows = await t.query(internal.discordIntake.listEventsForAgent, { runId, limit: 100 });
  assert.deepEqual(rows.map(row => row.slug), ["night-at-ari", "soon-night"]);
  assert.deepEqual(rows[1], { slug: "soon-night", title: "Soon Night", eventDate: dateIn(2), start: "21:00", lineupSummary: "" });
  assert.deepEqual((await t.query(internal.discordIntake.listEventsForAgent, { runId, limit: 1 })).map(row => row.slug), ["night-at-ari"]);
});

it("get_event returns public fields of the connector community's published events only", async () => {
  const { t, communityProfileId } = await seedDiscordIntake();
  const eventId = await seedEvent(t, communityProfileId, { slug: "night-at-ari", venueLabel: "Main Hall" });
  const hiddenId = await seedEvent(t, communityProfileId, { slug: "hidden-night", title: "Hidden Night", daysOut: 3 });
  await t.run(ctx => ctx.db.patch(hiddenId, { publicationState: "draft_private" }));
  const otherCommunityId = await seedCommunity(t, { slug: "other-club", displayName: "Other Club" });
  await seedEvent(t, otherCommunityId, { slug: "other-night", title: "Other Night", communitySlug: "other-club" });
  await record(t, "create", message(M1));
  const runId = (await pendingRun(t))._id;
  const read = await t.query(internal.discordIntake.getEventForAgent, { runId, slug: "night-at-ari" });
  assert.equal(read!.updatedAt, (await t.run(ctx => ctx.db.get(eventId)))!.updatedAt);
  assert.equal(read!.fields.venueLabel, "Main Hall");
  for (const key of ["sourceText", "posterSourceId", "posterDeclaration", "tentative", "evidence", "questions"]) assert.ok(!(key in read!.fields), key);
  for (const slug of ["hidden-night", "other-night", "no-such-night"]) assert.equal(await t.query(internal.discordIntake.getEventForAgent, { runId, slug }), null, slug);
});

it("patches only explicit fields when an edited post updates the published event", async () => {
  const { t, connectorId, communityProfileId } = await seedDiscordIntake({ mode: "autopublish" });
  const eventId = await seedEvent(t, communityProfileId, { slug: "night-at-ari", venueLabel: "Main Hall" });
  await linkEvent(t, connectorId, eventId, M1);
  await record(t, "update", message(M1, { createdAt: Date.now() - 10_000, content: "now 22:00", editedAt: Date.now() }));
  const runId = (await pendingRun(t))._id;
  const before = (await t.run(ctx => ctx.db.get(eventId)))!.startAt;
  await t.mutation(internal.discordIntake.claimRun, { runId });
  const draftId = await t.mutation(internal.discordIntake.saveRunDraft, { runId, sourceText: "Ari: now 22:00", sourceUrl: "https://discord.com/channels/x" });
  const result = await t.mutation(internal.discordIntake.finishRun, { runId, draftId, candidate: candidate({ kind: "update", slug: "night-at-ari" }) });
  assert.equal(result.outcome, "updated");
  const events = await t.run(ctx => ctx.db.query("events").collect());
  assert.equal(events.length, 1);
  assert.equal(events[0].venueLabel, "Main Hall");
  assert.equal(events[0].startAt, before! + 3_600_000);
  assert.equal((await t.run(ctx => ctx.db.query("discordIntakeSources").collect())).length, 1);
  assert.equal((await getRun(t, runId)).state, "done");
});

it("keeps one link and one event when later runs regroup the same posts", async () => {
  const { t } = await seedDiscordIntake({ mode: "autopublish" });
  const runThrough = async (decision: unknown) => {
    const runId = (await pendingRun(t))._id;
    await t.mutation(internal.discordIntake.claimRun, { runId });
    const draftId = await t.mutation(internal.discordIntake.saveRunDraft, { runId, sourceText: "Ari: Friday", sourceUrl: "https://discord.com/channels/x" });
    return (await t.mutation(internal.discordIntake.finishRun, { runId, draftId, candidate: candidate(decision) })).outcome;
  };
  await record(t, "create", message(M1));
  assert.equal(await runThrough({ kind: "new" }), "published");
  const { slug } = (await t.run(ctx => ctx.db.query("events").first()))!;
  // Run B's first trigger is M2, so its own triggerMessageIds[0] is not the link's external ID.
  await record(t, "create", message(M2));
  await record(t, "update", message(M1, { content: "now 22:00", editedAt: Date.now() }));
  assert.equal(await runThrough({ kind: "update", slug }), "updated");
  await record(t, "update", message(M2, { content: "flyer v2, now 22:00", editedAt: Date.now() }));
  assert.equal(await runThrough({ kind: "new" }), "updated");
  assert.equal((await t.run(ctx => ctx.db.query("events").collect())).length, 1);
  assert.deepEqual((await t.run(ctx => ctx.db.query("eventSyncLinks").collect())).map(link => link.externalId), [M1]);
  assert.ok((await t.run(ctx => ctx.db.query("discordIntakeSources").collect())).every(row => row.externalId === M1));
});

it("files a conflict as a hold draft when staff edit the event between get_event and apply", async () => {
  const { t, connectorId, communityProfileId } = await seedDiscordIntake({ mode: "autopublish" });
  const eventId = await seedEvent(t, communityProfileId, { slug: "night-at-ari", venueLabel: "Main Hall" });
  await linkEvent(t, connectorId, eventId, M1);
  await record(t, "update", message(M1, { createdAt: Date.now() - 10_000, content: "now 22:00", editedAt: Date.now() }));
  const runId = (await pendingRun(t))._id;
  await t.mutation(internal.discordIntake.claimRun, { runId });
  const read = await t.query(internal.discordIntake.getEventForAgent, { runId, slug: "night-at-ari" });
  assert.equal(read!.fields.venueLabel, "Main Hall");
  const startBefore = (await t.run(ctx => ctx.db.get(eventId)))!.startAt;
  await t.run(ctx => ctx.db.patch(eventId, { venueLabel: "Staff Room", updatedAt: read!.updatedAt + 1 }));
  const draftId = await t.mutation(internal.discordIntake.saveRunDraft, { runId, sourceText: "Ari: now 22:00", sourceUrl: "https://discord.com/channels/x" });
  const result = await t.mutation(internal.discordIntake.finishRun, { runId, draftId, candidate: candidate({ kind: "update", slug: "night-at-ari" }), expectedUpdatedAt: read!.updatedAt });
  assert.equal(result.outcome, "conflict");
  assert.ok(result.draftId);
  const event = await t.run(ctx => ctx.db.get(eventId));
  assert.equal(event!.venueLabel, "Staff Room");
  assert.equal(event!.startAt, startBefore);
});

it("holds the run's own draft with its posters and records sources for every trigger message", async () => {
  const { t, authorityUserId } = await seedDiscordIntake();
  await record(t, "create", message(M1));
  await record(t, "create", message(M2));
  const runId = (await pendingRun(t))._id;
  await t.mutation(internal.discordIntake.claimRun, { runId });
  const draftId = await t.mutation(internal.discordIntake.saveRunDraft, { runId, sourceText: "Ari: Friday", sourceUrl: "https://discord.com/channels/x" });
  await t.run(ctx => ctx.db.insert("eventPosterSources", { purpose: "event_poster", actorUserId: authorityUserId, draftId, contentType: "image/png", byteLength: 10, sha256: "a".repeat(64), reservedBytes: 20, state: "ready", uploadedAt: Date.now(), lastActivityAt: Date.now(), expiresAt: Date.now() + 86_400_000, uploadExpiresAt: Date.now() }));
  const result = await t.mutation(internal.discordIntake.finishRun, { runId, draftId, candidate: candidate({ kind: "new" }) });
  assert.equal(result.outcome, "draft");
  const sources = await t.run(ctx => ctx.db.query("discordIntakeSources").collect());
  assert.deepEqual(sources.map(row => row.messageId).sort(), [M1, M2]);
  assert.ok(sources.every(row => row.draftId === result.draftId && row.runId === runId));
  assert.equal(result.draftId, draftId);
  assert.ok((await t.run(ctx => ctx.db.get(draftId)))!.expiresAt > Date.now());
});

it("files a fresh draft when a dismissed post is edited, after the sweep took the old one", async () => {
  const { t, connectorId } = await seedDiscordIntake();
  const run = async () => {
    const runId = (await pendingRun(t))._id;
    await t.mutation(internal.discordIntake.claimRun, { runId });
    const draftId = await t.mutation(internal.discordIntake.saveRunDraft, { runId, sourceText: "Ari: Friday", sourceUrl: "https://discord.com/channels/x" });
    return t.mutation(internal.discordIntake.finishRun, { runId, draftId, candidate: candidate({ kind: "new" }) });
  };
  await record(t, "create", message(M1));
  const first = await run();
  await t.run(async ctx => {
    await dismissHeldDraft(ctx, (await ctx.db.get(first.draftId!))!, Date.now());
    await ctx.db.delete(first.draftId!);
  });
  await record(t, "update", message(M1, { content: "now 22:00", editedAt: Date.now() }));
  const second = await run();
  assert.equal(second.outcome, "draft");
  assert.notEqual(second.draftId, first.draftId);
  await t.run(async ctx => {
    const link = await ctx.db.query("eventSyncLinks").withIndex("by_connectorId_externalId", q => q.eq("connectorId", connectorId).eq("externalId", M1)).unique();
    assert.equal(link?.draftId, second.draftId);
    assert.deepEqual((await ctx.db.query("discordIntakeSources").collect()).map(row => row.draftId), [second.draftId]);
  });
});

it("records source_deleted and flags the link when every source message is deleted", async () => {
  const { t, connectorId, communityProfileId } = await seedDiscordIntake();
  const eventId = await seedEvent(t, communityProfileId, { slug: "night-at-ari" });
  await linkEvent(t, connectorId, eventId, M1);
  await record(t, "create", message(M1, { createdAt: Date.now() - 10_000 }));
  await record(t, "delete", { messageId: M1 });
  const runId = (await pendingRun(t))._id;
  assert.deepEqual(await t.mutation(internal.discordIntake.claimRun, { runId }), { kind: "skip", reason: "source_deleted" });
  const run = await getRun(t, runId);
  assert.equal(run.reason, "source_deleted"); assert.equal(run.state, "done");
  const [link] = await t.run(ctx => ctx.db.query("eventSyncLinks").collect());
  assert.equal(link.state, "external_deleted");
  assert.equal((await t.run(ctx => ctx.db.get(eventId)))!.publicationState, "published");
});

it("flags the link when one trigger is deleted and the run continues on the live one, then clears it once that post feeds the event", async () => {
  const { t, connectorId, communityProfileId } = await seedDiscordIntake();
  const eventId = await seedEvent(t, communityProfileId, { slug: "night-at-ari" });
  await linkEvent(t, connectorId, eventId, M1);
  await record(t, "create", message(M1, { createdAt: Date.now() - 10_000 }));
  await record(t, "create", message(M2));
  await record(t, "delete", { messageId: M1 });
  const runId = (await pendingRun(t))._id;
  assert.equal((await t.mutation(internal.discordIntake.claimRun, { runId })).kind, "run");
  assert.equal((await t.run(ctx => ctx.db.query("eventSyncLinks").collect()))[0].state, "external_deleted");
  const draftId = await t.mutation(internal.discordIntake.saveRunDraft, { runId, sourceText: "Ari: flyer", sourceUrl: "https://discord.com/channels/x" });
  const result = await t.mutation(internal.discordIntake.finishRun, { runId, draftId, candidate: candidate({ kind: "update", slug: "night-at-ari" }) });
  assert.equal(result.eventId, eventId);
  assert.equal((await t.run(ctx => ctx.db.query("eventSyncLinks").collect()))[0].state, "linked");
});

it("keeps the flag when the live post of a mixed run is held as something other than the linked event", async () => {
  const { t, connectorId, communityProfileId } = await seedDiscordIntake();
  const eventId = await seedEvent(t, communityProfileId, { slug: "night-at-ari" });
  await linkEvent(t, connectorId, eventId, M1);
  await record(t, "create", message(M1, { createdAt: Date.now() - 10_000 }));
  await record(t, "create", message(M2));
  await record(t, "delete", { messageId: M1 });
  const { runId, draftId } = await startRun(t);
  const result = await t.mutation(internal.discordIntake.finishRun, { runId, draftId, candidate: candidate({ kind: "new" }) });
  assert.equal(result.outcome, "draft");
  assert.equal((await t.run(ctx => ctx.db.query("eventSyncLinks").collect()))[0].state, "external_deleted");
});

it("clears a reviewed flag when a later post feeds the same event, on every link of the connector", async () => {
  const { t, connectorId, communityProfileId } = await seedDiscordIntake({ mode: "autopublish" });
  const eventId = await seedEvent(t, communityProfileId, { slug: "night-at-ari" });
  await linkEvent(t, connectorId, eventId, M1);
  await flagLink(t, connectorId, M1);
  await record(t, "create", message(M2, { content: "now 22:00" }));
  const { runId, draftId } = await startRun(t);
  const result = await t.mutation(internal.discordIntake.finishRun, { runId, draftId, candidate: candidate({ kind: "update", slug: "night-at-ari" }) });
  assert.equal(result.outcome, "updated");
  const links = await t.run(ctx => ctx.db.query("eventSyncLinks").collect());
  assert.deepEqual(links.map(link => [link.externalId, link.state, link.flagReviewedAt]), [[M1, "linked", undefined], [M2, "linked", undefined]]);
});

it("leaves another event's flag alone when a later post feeds a different event, and another connector's link", async () => {
  const { t, connectorId, communityProfileId } = await seedDiscordIntake({ mode: "autopublish" });
  const flaggedId = await seedEvent(t, communityProfileId, { slug: "night-at-ari" });
  const otherId = await seedEvent(t, communityProfileId, { slug: "other-night", title: "Other Night", daysOut: 9 });
  await linkEvent(t, connectorId, flaggedId, M1);
  await flagLink(t, connectorId, M1);
  const foreign = await t.run(async ctx => {
    const google = await ctx.db.insert("eventConnectors", { communityProfileId, kind: "google_calendar", direction: "import", mode: "hold", authorityUserId: (await ctx.db.get(connectorId))!.authorityUserId, target: { calendarId: "c" }, state: "active", createdAt: Date.now(), updatedAt: Date.now() });
    return ctx.db.insert("eventSyncLinks", { connectorId: google, eventId: otherId, externalId: "g-1", state: "external_deleted", createdAt: Date.now(), updatedAt: Date.now() });
  });
  await record(t, "create", message(M2, { content: "now 22:00" }));
  const { runId, draftId } = await startRun(t);
  const result = await t.mutation(internal.discordIntake.finishRun, { runId, draftId, candidate: candidate({ kind: "update", slug: "other-night" }) });
  assert.equal(result.eventId, otherId);
  const [flagged] = await t.run(ctx => ctx.db.query("eventSyncLinks").withIndex("by_eventId", q => q.eq("eventId", flaggedId)).collect());
  assert.equal(flagged.state, "external_deleted");
  assert.ok(flagged.flagReviewedAt);
  assert.equal((await t.run(ctx => ctx.db.get(foreign)))!.state, "external_deleted");
});

it("keeps the link while another post that fed the event is still live", async () => {
  const { t, connectorId, communityProfileId } = await seedDiscordIntake();
  const eventId = await seedEvent(t, communityProfileId, { slug: "night-at-ari" });
  const earlierRunId = await linkEvent(t, connectorId, eventId, M1);
  await t.run(async ctx => {
    await ctx.db.insert("discordIntakeMessages", { connectorId, messageId: M2, guildId: GUILD, channelId: CHANNEL, authorId: AUTHOR_B, authorDisplayName: "Bo", content: "details", attachments: [], createdAt: Date.now() - 20_000, updatedAt: Date.now() });
    await ctx.db.insert("discordIntakeSources", { connectorId, messageId: M2, externalId: M1, eventId, runId: earlierRunId, createdAt: Date.now() });
  });
  await record(t, "create", message(M1, { createdAt: Date.now() - 10_000 }));
  await record(t, "delete", { messageId: M1 });
  const runId = (await pendingRun(t))._id;
  assert.deepEqual(await t.mutation(internal.discordIntake.claimRun, { runId }), { kind: "skip", reason: "trigger_deleted" });
  assert.equal((await getRun(t, runId)).reason, "trigger_deleted");
  const [link] = await t.run(ctx => ctx.db.query("eventSyncLinks").collect());
  assert.equal(link.state, "linked");
});
