import assert from "node:assert/strict";
import { it } from "node:test";
import { convexTest } from "convex-test";
import { api } from "../../convex/_generated/api";
import type { Doc } from "../../convex/_generated/dataModel";
import schemaModule from "../../convex/schema";
import { seedSeriesCommunity, seedUser, seriesModules, slotsFor } from "./_eventSeriesFixture";

const schema = (schemaModule as unknown as { default?: typeof schemaModule }).default ?? schemaModule;
const communitySlug = "faceless";
const startAt = Date.UTC(2026, 1, 1, 22);
const hour = 3_600_000;
const targetStart = startAt + 7 * 24 * hour;
const event = (title: string, startAt: number) => ({
  communitySlug, title, startAt, endAt: startAt + 3 * hour, timezone: "UTC", published: true,
});
const profile = (slug: string, displayName = slug) => ({
  slug, displayName, sortName: slug, aliases: [], tags: [], updatedAt: startAt,
  creationSource: "community" as const, claimState: "unclaimed" as const,
  publicationState: "published" as const, publicSurfacingState: "public" as const,
});
const aurora = { label: "Aurora", personSlug: "aurora" };
const lumen = { label: "Lumen", personSlug: "lumen" };

async function fixture() {
  const t = convexTest({ schema, modules: seriesModules });
  const owner = await seedSeriesCommunity(t);
  const actor = t.withIdentity(owner.identity);
  const [first, second] = await t.run(({ db }) => Promise.all(["aurora", "lumen"].map(slug =>
    db.insert("profiles", { ...profile(slug), profileType: "person", person: { roleTags: [] } }))));
  const source = await actor.mutation(api.events.createCommunityEvent, {
    ...event("Club night", startAt), notes: "Private booking notes", lineup: [
      { clientKey: "old-b2b", position: 0, performerLabel: "Aurora with Lumen", roleLabel: "DJ",
        performers: [aurora, lumen],
        feedPersonSlug: "lumen", startAt: startAt + 125, endAt: startAt + hour },
      { clientKey: "old-solo", position: 1, performerLabel: "Solo", personSlug: "aurora", startAt: startAt + hour },
      { clientKey: "old-guest", position: 2, performerLabel: "Guest", roleLabel: "VJ" },
    ],
  });
  const target = await actor.mutation(api.events.createCommunityEvent, event("Next night", targetStart));
  const args = { communitySlug, currentSlug: target.slug };
  const reads = (viewer = actor) => ({
    list: () => viewer.query(api.events.listLineupSources, args),
    read: (sourceSlug = source.slug) => viewer.query(api.events.previewLineupSource, { ...args, sourceSlug }),
  });
  const slots = (show: typeof source): Promise<Doc<"eventSlots">[]> => slotsFor(t, show.eventId);
  const update = { ...args, expectedUpdatedAt: target.updatedAt, sharedLineup: true as const };
  return { t, owner, actor, first, second, source, target, args, reads, slots, update, ...reads() };
}

it("projects public billing with exact offsets, without inferred ends, session choices or stored identities", async () => {
  const { t, source, target, second, list, read, slots } = await fixture();
  const [slot] = await slots(source);
  await t.run(async ({ db }) => {
    await db.patch(slot._id, { notes: "Keep private", selectedStreamId: "old-channel", broadcastInput: { kind: "vrcdn", streamId: "old-channel" } });
    await db.insert("eventSlots", { eventId: source.eventId, position: 3, startAt: startAt + 2 * hour,
      displayLabel: "Tentative", roleLabel: "DJ", sourceType: "community", sourceLabel: "Fixture",
      confidence: 0.5, reviewState: "disputed", updatedAt: startAt });
  });
  const before = await slots(source);
  assert.deepEqual((await list()).map(row => row.slug), [source.slug]);
  assert.deepEqual(await read(), [
    { displayLabel: "Aurora with Lumen", roleLabel: "DJ", performers: [aurora, lumen], offsetMs: 125, durationMs: hour - 125 },
    { displayLabel: "Solo", personSlug: "aurora", offsetMs: hour },
    { displayLabel: "Guest", roleLabel: "VJ" },
  ]);
  await t.run(({ db }) => db.patch(second!, { publicSurfacingState: "suppressed" }));
  assert.deepEqual((await read())?.[0]?.performers, [aurora, { label: "Lumen" }]);
  assert.deepEqual(await slots(source), before);
  assert.deepEqual(await slots(target), []);
});

it("keeps public billing text without promoting an unconfirmed performer match", async () => {
  const { t, source, first, read } = await fixture();
  await t.run(async ({ db }) => {
    const participants = await db.query("eventParticipants").withIndex("by_eventId", q => q.eq("eventId", source.eventId)).collect();
    const person = participants.find(row => row.personProfileId === first)!;
    await db.patch(person._id, { confirmationState: "unconfirmed", confirmedAt: undefined });
  });
  const preview = await read();
  assert.deepEqual(preview?.[0]?.performers, [{ label: "Aurora" }, lumen]);
  assert.deepEqual(preview?.[1], { displayLabel: "Solo", offsetMs: hour });
});

it("checks the same active manage_events grant on both reads and immediately after revocation", async () => {
  const { t, owner, args, reads } = await fixture();
  const staff = await seedUser(t, "Staff");
  const { list, read } = reads(t.withIdentity(staff.identity));
  const checkDenied = async () => {
    await assert.rejects(list(), /permission/);
    await assert.rejects(read(), /permission/);
  };
  await assert.rejects(t.query(api.events.listLineupSources, args));
  await checkDenied();
  const { subject, issuer, tokenIdentifier } = staff.identity;
  const authority = await t.run(({ db }) => db.insert("communityAuthorities", {
    communityProfileId: owner.profileId, subject: { subject, issuer, tokenIdentifier }, subjectTokenIdentifier: tokenIdentifier,
    roleLabel: "Staff", capabilities: ["manage_events"], state: "active", grantedAt: startAt, updatedAt: startAt,
  }));
  assert.equal((await list()).length, 1);
  assert.equal((await read())?.length, 3);
  await t.run(({ db }) => db.patch(authority, { capabilities: ["host_events"] }));
  await checkDenied();
});

it("refuses the current event, other clubs, drafts, cancelled and removed events on each read", async () => {
  const { t, list, source, args, read } = await fixture();
  assert.equal(await read(args.currentSlug), null);
  const other = await t.run(({ db }) => db.insert("profiles", {
    ...profile("relocated", "Relocated"), profileType: "community", community: { categoryTags: [] },
  }));
  for (const patch of [
    { publicationState: "draft_private" as const },
    { publicationState: "published" as const, eventStatus: "cancelled" as const },
    { eventStatus: "scheduled" as const, moderationRemovedAt: startAt },
    { moderationRemovedAt: undefined, communityProfileId: other },
  ]) {
    await t.run(({ db }) => db.patch(source.eventId, patch));
    assert.deepEqual(await list(), []);
    assert.equal(await read(), null);
  }
});

it("saves new identities through the versioned editor, leaving the old show and broadcast alone", async () => {
  const { t, actor, source, target, slots, update, read } = await fixture();
  const before = await slots(source);
  const sourceRows = (await read())!;
  const save = {
    ...update, preserveLineupConfirmation: true,
    lineup: sourceRows.map(({ offsetMs, durationMs, roleLabel, displayLabel, performers, personSlug }, position) => ({
      clientKey: "fresh-" + position, position, roleLabel, performerLabel: displayLabel, performers, personSlug,
      ...(performers ? { feedPersonSlug: null } : {}),
      ...(offsetMs === undefined ? {} : { startAt: targetStart + offsetMs, selectedStreamId: null,
        ...(durationMs === undefined ? {} : { endAt: targetStart + offsetMs + durationMs }) }),
    })),
  };
  await actor.mutation(api.events.updateCommunityEvent, save);
  await assert.rejects(actor.mutation(api.events.updateCommunityEvent, save), /VERSION_CONFLICT/);
  const after = await slots(target);
  const shared = after.find(slot => slot.position === 0)!;
  assert.equal(shared.startAt, targetStart + 125);
  assert.equal(shared.endAt, targetStart + hour);
  assert.equal(shared.personProfileId, undefined);
  assert.equal(shared.broadcastInput, undefined);
  assert.equal(shared.selectedStreamId, undefined);
  const oldKeys = before.flatMap(slot => slot.performers?.map(person => person.creditKey) ?? []);
  assert.ok(shared.performers?.every(person => person.creditKey && !oldKeys.includes(person.creditKey)));
  assert.deepEqual(await actor.query(api.events.previewLineupSource, { communitySlug, sourceSlug: target.slug }), sourceRows);
  assert.deepEqual(await slots(source), before);
  assert.equal(await t.run(({ db }) => db.query("eventMediaCommands").first()), null);
});

it("refuses a newly hidden artist on save and drops their link from a fresh preview", async () => {
  const { t, actor, first, slots, target, update, read } = await fixture();
  const shared = (await read())![0]!;
  await t.run(({ db }) => db.patch(first!, { publicSurfacingState: "opted_out" }));
  await assert.rejects(actor.mutation(api.events.updateCommunityEvent, {
    ...update,
    lineup: [{ clientKey: "new-shared", performerLabel: shared.displayLabel, position: 0, performers: shared.performers, startAt: targetStart }],
  }), /published public person/);
  assert.equal((await read())![0]?.performers?.[0]?.personSlug, undefined);
  assert.deepEqual(await slots(target), []);
});
