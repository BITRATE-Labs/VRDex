import assert from "node:assert/strict";
import { it } from "node:test";
import { convexTest } from "convex-test";
import { api } from "../../convex/_generated/api";
import schemaModule from "../../convex/schema";
import { seedSeriesCommunity, seedUser, seriesModules, slotsFor } from "./_eventSeriesFixture";

const schema = (schemaModule as unknown as { default?: typeof schemaModule }).default ?? schemaModule;
const communitySlug = "faceless";
const startAt = Date.UTC(2026, 1, 1, 22);
const hour = 3_600_000;
const show = { communitySlug, title: "Club night", startAt, endAt: startAt + 3 * hour, timezone: "UTC" };

async function fixture() {
  const t = convexTest({ schema, modules: seriesModules });
  const owner = await seedSeriesCommunity(t);
  const actor = t.withIdentity(owner.identity);
  const [first, second] = await t.run(({ db }) => Promise.all(["aurora", "lumen"].map(slug =>
    db.insert("profiles", {
      slug, displayName: slug, sortName: slug, profileType: "person", person: { roleTags: [] },
      aliases: [], tags: [], creationSource: "community", claimState: "unclaimed",
      publicSurfacingState: "public", publicationState: "published", updatedAt: startAt,
    }))));
  const source = await actor.mutation(api.events.createCommunityEvent, {
    ...show, published: true, notes: "Private booking notes", lineup: [
      { clientKey: "old-b2b", position: 0, performerLabel: "Aurora with Lumen", roleLabel: "DJ",
        performers: [{ label: "Aurora", personSlug: "aurora" }, { label: "Lumen", personSlug: "lumen" }],
        feedPersonSlug: "lumen", startAt: startAt + 125, endAt: startAt + hour },
      { clientKey: "old-solo", position: 1, performerLabel: "Solo", personSlug: "aurora", startAt: startAt + hour },
      { clientKey: "old-guest", position: 2, performerLabel: "Guest", roleLabel: "VJ" },
    ],
  });
  const target = await actor.mutation(api.events.createCommunityEvent, { ...show, title: "Next night", startAt: startAt + 7 * 24 * hour, endAt: startAt + 171 * hour, published: true });
  const args = { communitySlug, currentSlug: target.slug };
  const read = () => actor.query(api.events.previewLineupSource, { ...args, sourceSlug: source.slug });
  return { t, owner, actor, first, second, source, target, args, read };
}

it("projects public billing with exact offsets, without inferred ends, session choices or stored identities", async () => {
  const { t, actor, source, target, second, args, read } = await fixture();
  await t.run(async ({ db }) => {
    const slot = await db.query("eventSlots").withIndex("by_eventId", q => q.eq("eventId", source.eventId)).first();
    await db.patch(slot!._id, { notes: "Keep private", selectedStreamId: "old-channel", broadcastInput: { kind: "vrcdn", streamId: "old-channel" } });
    await db.insert("eventSlots", { eventId: source.eventId, position: 3, startAt: startAt + 2 * hour,
      displayLabel: "Tentative", roleLabel: "DJ", sourceType: "community", sourceLabel: "Fixture",
      confidence: 0.5, reviewState: "disputed", updatedAt: startAt });
  });
  const before = await slotsFor(t, source.eventId);
  assert.deepEqual((await actor.query(api.events.listLineupSources, args)).map(row => row.slug), [source.slug]);
  assert.deepEqual(await read(), [
    { displayLabel: "Aurora with Lumen", roleLabel: "DJ", performers: [{ label: "Aurora", personSlug: "aurora" }, { label: "Lumen", personSlug: "lumen" }], offsetMs: 125, durationMs: hour - 125 },
    { displayLabel: "Solo", personSlug: "aurora", offsetMs: hour },
    { displayLabel: "Guest", roleLabel: "VJ" },
  ]);
  await t.run(({ db }) => db.patch(second!, { publicSurfacingState: "suppressed" }));
  assert.deepEqual((await read())?.[0]?.performers, [{ label: "Aurora", personSlug: "aurora" }, { label: "Lumen" }]);
  assert.deepEqual(await slotsFor(t, source.eventId), before);
  assert.deepEqual(await slotsFor(t, target.eventId), []);
});

it("keeps public billing text without promoting an unconfirmed performer match", async () => {
  const { t, source, first, read } = await fixture();
  await t.run(async ({ db }) => {
    const participants = await db.query("eventParticipants").withIndex("by_eventId", q => q.eq("eventId", source.eventId)).collect();
    const person = participants.find(row => row.personProfileId === first)!;
    await db.patch(person._id, { confirmationState: "unconfirmed", confirmedAt: undefined });
  });
  const preview = await read();
  assert.deepEqual(preview?.[0]?.performers, [{ label: "Aurora" }, { label: "Lumen", personSlug: "lumen" }]);
  assert.deepEqual(preview?.[1], { displayLabel: "Solo", offsetMs: hour });
});

it("checks the same active manage_events grant on both reads and immediately after revocation", async () => {
  const { t, owner, source, args } = await fixture();
  const staff = await seedUser(t, "Staff");
  const actor = t.withIdentity(staff.identity);
  const list = () => actor.query(api.events.listLineupSources, args);
  const preview = () => actor.query(api.events.previewLineupSource, { ...args, sourceSlug: source.slug });
  await assert.rejects(t.query(api.events.listLineupSources, args));
  await assert.rejects(list(), /permission/);
  await assert.rejects(preview(), /permission/);
  const authority = await t.run(({ db }) => db.insert("communityAuthorities", {
    communityProfileId: owner.profileId, subject: { subject: staff.identity.subject, issuer: "test", tokenIdentifier: staff.identity.tokenIdentifier }, subjectTokenIdentifier: staff.identity.tokenIdentifier,
    roleLabel: "Staff", capabilities: ["manage_events"], state: "active", grantedAt: startAt, updatedAt: startAt,
  }));
  assert.equal((await list()).length, 1);
  assert.equal((await preview())?.length, 3);
  await t.run(({ db }) => db.patch(authority, { capabilities: ["host_events"] }));
  await assert.rejects(list(), /permission/);
  await assert.rejects(preview(), /permission/);
});

it("refuses the current event, other clubs, drafts, cancelled and removed events on each read", async () => {
  const { t, actor, source, args, read } = await fixture();
  assert.equal(await actor.query(api.events.previewLineupSource, { ...args, sourceSlug: args.currentSlug }), null);
  const other = await t.run(({ db }) => db.insert("profiles", {
    slug: "relocated", displayName: "Relocated", sortName: "relocated", aliases: [], tags: [], creationSource: "community",
    claimState: "unclaimed", publicationState: "published", publicSurfacingState: "public",
    profileType: "community", community: { categoryTags: [] }, updatedAt: startAt,
  }));
  for (const patch of [
    { publicationState: "draft_private" as const },
    { publicationState: "published" as const, eventStatus: "cancelled" as const },
    { eventStatus: "scheduled" as const, moderationRemovedAt: startAt },
    { moderationRemovedAt: undefined, communityProfileId: other },
  ]) {
    await t.run(({ db }) => db.patch(source.eventId, patch));
    assert.deepEqual(await actor.query(api.events.listLineupSources, args), []);
    assert.equal(await read(), null);
  }
});

it("saves new identities through the versioned editor, leaving the old show and broadcast alone", async () => {
  const { t, actor, source, target, args, read } = await fixture();
  const before = await slotsFor(t, source.eventId);
  const sourceRows = (await read())!;
  const targetStart = startAt + 7 * 24 * hour;
  const save = {
    ...args, expectedUpdatedAt: target.updatedAt, sharedLineup: true, preserveLineupConfirmation: true,
    lineup: sourceRows.map(({ offsetMs, durationMs, roleLabel, displayLabel, performers, personSlug }, position) => ({
      clientKey: "fresh-" + position, position, roleLabel, performerLabel: displayLabel, performers, personSlug,
      ...(performers ? { feedPersonSlug: null } : {}),
      ...(offsetMs === undefined ? {} : { startAt: targetStart + offsetMs, selectedStreamId: null,
        ...(durationMs === undefined ? {} : { endAt: targetStart + offsetMs + durationMs }) }),
    })),
  };
  await actor.mutation(api.events.updateCommunityEvent, save);
  await assert.rejects(actor.mutation(api.events.updateCommunityEvent, save), /VERSION_CONFLICT/);
  const after = await slotsFor(t, target.eventId);
  const shared = after.find(slot => slot.position === 0)!;
  assert.equal(shared.startAt, targetStart + 125);
  assert.equal(shared.endAt, targetStart + hour);
  assert.equal(shared.personProfileId, undefined);
  assert.equal(shared.broadcastInput, undefined);
  assert.equal(shared.selectedStreamId, undefined);
  const oldKeys = before.flatMap(slot => slot.performers?.map(person => person.creditKey) ?? []);
  assert.ok(shared.performers?.every(person => person.creditKey && !oldKeys.includes(person.creditKey)));
  assert.deepEqual(await actor.query(api.events.previewLineupSource, { communitySlug, sourceSlug: target.slug }), sourceRows);
  assert.deepEqual(await slotsFor(t, source.eventId), before);
  assert.equal(await t.run(({ db }) => db.query("eventMediaCommands").first()), null);
});

it("refuses a newly hidden artist on save and drops their link from a fresh preview", async () => {
  const { t, actor, first, args, target, read } = await fixture();
  const shared = (await read())![0]!;
  await t.run(({ db }) => db.patch(first!, { publicSurfacingState: "opted_out" }));
  await assert.rejects(actor.mutation(api.events.updateCommunityEvent, {
    ...args, expectedUpdatedAt: target.updatedAt, sharedLineup: true,
    lineup: [{ clientKey: "new-shared", performerLabel: shared.displayLabel, position: 0, performers: shared.performers, startAt: startAt + 7 * 24 * hour }],
  }), /published public person/);
  assert.equal((await read())![0]?.performers?.[0]?.personSlug, undefined);
  assert.deepEqual(await slotsFor(t, target.eventId), []);
});
