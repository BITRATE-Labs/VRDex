import assert from "node:assert/strict";
import { test } from "node:test";
import { api } from "../../convex/_generated/api";
import { getPublicPersonEventContext } from "../../convex/_eventPublic";
import { recentPerformerSets } from "../../convex/_eventSets";
import { fixture, slug } from "./helpers/event-sets-fixture";

async function historyFixture() {
  const f = await fixture();
  const links = await f.t.run(async ({ db }) => Promise.all([f.noa, f.ellis, f.solo].map(artist =>
    db.insert("eventParticipants", {
      eventId: f.eventId, personProfileId: artist.id,
      eventStartAt: f.now - 2_700_000, eventSortAt: f.now - 2_700_000, eventEndAt: f.now + 2_700_000,
      eventPublicationState: "published", eventStatus: "scheduled", confirmationState: "confirmed",
      sourceType: "manual", sourceLabel: "Host", roleLabel: "DJ", updatedAt: f.now,
    }),
  )));
  const profile = (slug: string, now = f.now) => f.t.query(api.profiles.getPublicBySlug, { slug, now, includeRecentSets: true });
  const recent = async (slug: string, now?: number) => (await profile(slug, now))?.recentSets;
  const publish = (artist: typeof f.noa, name: string) => f.as(artist).mutation(api.eventSets.publish, {
    eventId: f.eventId, setId: f.duoId, artistId: artist.id, expectedSlotUpdatedAt: f.now, expectedVersion: 0,
    recording: { url: `https://soundcloud.com/${name}/night-shift` },
  });
  return { ...f, links, profile, recent, publish };
}

test("each B2B artist links to the same public set but only their own recording", async () => {
  const f = await historyFixture();
  const row = {
    slug, title: "Night Shift", communityName: "Concert", communitySlug: "concert", setId: f.duoId,
    displayLabel: "Noa b2b Ellis", startAt: f.now - 2_700_000,
  };
  assert.deepEqual(await f.recent("ellis"), [row]);
  await f.publish(f.noa, "noa");
  assert.deepEqual(await f.recent("ellis"), [row]);
  const ellis = await f.publish(f.ellis, "ellis");
  assert.deepEqual(await f.recent("ellis"), [{ ...row, recordingUrl: "https://soundcloud.com/ellis/night-shift" }]);
  await f.as(f.ellis).mutation(api.eventSets.remove, ellis);
  assert.deepEqual(await f.recent("ellis"), [row]);
  assert.deepEqual(await f.recent("noa"), [{ ...row, recordingUrl: "https://soundcloud.com/noa/night-shift" }]);
  assert.equal("recentSets" in (await f.t.query(api.profiles.getPublicBySlug, { slug: "noa" }))!, false);
  assert.equal("recentSets" in (await f.profile("concert"))!, false);
});

test("shared Session labels match the public event for the other artist without loading unrelated feeds", async context => {
  const f = await historyFixture();
  const { replaceEventLineup } = await import("../../convex/_eventLineup");
  await f.t.run(async ({ db }) => {
    await replaceEventLineup(db, (await db.get(f.eventId))!, [
      {
        clientKey: "duo", position: 0, startAt: f.now - 2_700_000, performerLabel: "Session 1",
        performers: [{ label: "N", personSlug: "noa" }, { label: "Ellis", personSlug: "ellis" }],
        feedPersonSlug: "noa",
      },
      { clientKey: "solo", position: 1, startAt: f.now - 15_000, performerLabel: "Session 2", personSlug: "solo" },
    ], f.now, { sharedLineup: true });
  });
  const eventLabel = async () => (await f.t.query(api.events.getPublicBySlug, { slug }))!.lineup[0].displayLabel;
  assert.equal(await eventLabel(), "Noa");
  assert.equal((await f.recent("ellis"))![0].displayLabel, await eventLabel());

  await f.t.run(async ({ db }) => {
    const { startedCandidates } = await getPublicPersonEventContext(db, f.ellis.id, f.now);
    const get = context.mock.method(db, "get");
    await recentPerformerSets(db, f.ellis.id, startedCandidates, f.now);
    const reads = get.mock.calls.map(call => call.arguments[0]);
    assert.equal(reads.filter(id => id === f.noa.id).length, 1);
    assert.ok(!reads.includes(f.solo.id));
  });

  await f.t.run(({ db }) => db.patch(f.noa.id, { publicSurfacingState: "opted_out" }));
  assert.equal(await eventLabel(), "Slot 1");
  assert.equal((await f.recent("ellis"))![0].displayLabel, await eventLabel());
});

test("recent club previews link the public artists in one shared slot without changing upcoming previews", async () => {
  const f = await historyFixture();
  const club = (now: number) => f.t.query(api.profiles.getPublicBySlug, { slug: "concert", now, includeClubPage: true });
  const recent = async () => (await club(f.now + 2_700_001))!.recentEvents![0]!;
  const upcoming = (await club(f.now - 3_600_000))!.hostedEvents[0]!;
  assert.equal("performers" in upcoming.nextSlots[0]!, false);
  assert.equal("recentEvents" in (await f.profile("concert"))!, false);

  const event = await recent();
  assert.equal(event.slotCount, 2);
  assert.equal(event.nextSlots.length, 2);
  const [duo, solo] = event.nextSlots;
  assert.equal(duo!.displayLabel, "Noa b2b Ellis");
  assert.equal(duo!.performer, undefined);
  assert.deepEqual(duo!.performers, [{ label: "Noa", personSlug: "noa" }, { label: "Ellis", personSlug: "ellis" }]);
  assert.deepEqual(solo!.performer, { displayName: "Solo", slug: "solo" });
  assert.equal("performers" in solo!, false);

  await f.t.run(({ db }) => db.patch(f.ellis.id, { publicSurfacingState: "opted_out" }));
  assert.deepEqual((await recent()).nextSlots[0]!.performers, [{ label: "Noa", personSlug: "noa" }, { label: "Ellis" }]);
  await f.t.run(({ db }) => db.patch(f.duoId, { reviewState: "disputed" }));
  assert.deepEqual((await recent()).nextSlots.map(slot => slot.displayLabel), ["Solo"]);
});

test("history and the full lineup infer the same end even with an untimed barrier", async () => {
  const f = await historyFixture();
  assert.equal((await f.list())!.sets[0].endAt, f.now - 15_000);
  assert.equal((await f.recent("ellis"))![0].setId, f.duoId);
  await f.t.run(async ({ db }) => {
    const entry = await db.query("eventLineupEntries").withIndex("by_eventId_position", q => q.eq("eventId", f.eventId)).unique();
    await db.patch(entry!._id, { position: 1 });
    await db.patch(f.soloId, { position: 2 });
  });
  assert.equal((await f.list())!.sets[0].endAt, undefined);
  assert.deepEqual(await f.recent("ellis"), []);
  assert.equal((await f.recent("ellis", f.now + 2_700_001))![0].setId, f.duoId);
});

test("recording visibility rechecks the original owner and full billing", async () => {
  const f = await historyFixture();
  await f.publish(f.ellis, "ellis");
  await f.t.run(({ db }) => db.patch(f.duoId, {
    performers: [{ label: "Solo", personProfileId: f.solo.id }, { label: "Ellis", personProfileId: f.ellis.id }],
  }));
  assert.deepEqual(await f.recent("noa"), []);
  assert.equal((await f.recent("ellis"))![0].recordingUrl, undefined);
  await f.t.run(async ({ db }) => {
    await db.patch(f.duoId, {
      performers: [{ label: "Noa", personProfileId: f.noa.id }, { label: "Ellis", personProfileId: f.ellis.id }],
    });
    await db.delete(f.ellis.ownershipId);
    await db.insert("profileOwners", {
      profileId: f.ellis.id, userId: f.solo.userId, roleKey: "owner", state: "active", grantedAt: f.now, updatedAt: f.now,
    });
  });
  assert.equal((await f.recent("ellis"))![0].recordingUrl, undefined);
});

test("only confirmed completed rows with a live public artist, event and community survive", async () => {
  const f = await historyFixture();
  assert.deepEqual(await f.recent("noa", f.now - 15_000), []);
  assert.deepEqual(await f.recent("solo"), []);
  assert.equal((await f.recent("solo", f.now + 2_700_001))![0].setId, f.soloId);
  await f.t.run(({ db }) => db.delete(f.soloId));
  assert.deepEqual(await f.recent("solo", f.now + 2_700_001), []);
  await f.t.run(({ db }) => db.patch(f.links[0], { confirmationState: "unconfirmed" }));
  assert.deepEqual(await f.recent("noa", f.now + 2_700_001), []);
  const later = () => f.recent("ellis", f.now + 2_700_001);
  assert.equal((await later())!.length, 1);
  await f.t.run(({ db }) => db.patch(f.duoId, { reviewState: "disputed" }));
  assert.deepEqual(await later(), []);
  await f.t.run(({ db }) => db.patch(f.duoId, { reviewState: "confirmed" }));
  for (const patch of [
    { eventStatus: "cancelled" as const }, { publicationState: "draft_private" as const }, { moderationRemovedAt: f.now },
    { scheduleKind: "date_only" as const, eventDate: "2026-12-16", startAt: undefined },
  ]) {
    await f.t.run(({ db }) => db.patch(f.eventId, {
      eventStatus: "scheduled", publicationState: "published", moderationRemovedAt: undefined, ...patch,
    }));
    assert.deepEqual(await later(), []);
  }
  await f.t.run(({ db }) => db.patch(f.eventId, { scheduleKind: "timed", startAt: f.now - 2_700_000 }));
  assert.equal((await later())!.length, 1);
  await f.t.run(({ db }) => db.patch(f.club.id, { publicSurfacingState: "opted_out" }));
  assert.deepEqual(await later(), []);
  await f.t.run(({ db }) => db.patch(f.ellis.id, { publicSurfacingState: "opted_out" }));
  assert.equal(await f.profile("ellis"), null);
});

test("a public recording leads newer completed rows without collapsing repeat appearances", async () => {
  const f = await historyFixture();
  await f.publish(f.noa, "noa");
  const ids = await f.t.run(async ({ db }) => Promise.all(Array.from({ length: 5 }, (_, i) =>
    db.insert("eventSlots", {
      eventId: f.eventId, position: i + 3, startAt: f.now + i * 60_000, endAt: f.now + (i + 1) * 60_000,
      displayLabel: "Noa", personProfileId: f.noa.id, roleLabel: "DJ", sourceType: "manual",
      sourceLabel: "Host", confidence: 1, reviewState: "confirmed", updatedAt: f.now,
    }),
  )));
  const history = await f.recent("noa", f.now + 360_000);
  assert.deepEqual(history?.map(set => set.setId), [f.duoId, ids[4], ids[3], ids[2]]);
});

test("history reuses the profile scan without loading every old event or the other DJs", async context => {
  const f = await historyFixture();
  await f.t.run(async ({ db }) => {
    const older = [];
    for (let i = 0; i < 12; i++) {
      const startAt = f.now - (i + 1) * 86_400_000;
      const eventId = await db.insert("events", {
        slug: "older-" + i, title: "Older", sortTitle: "older", communityProfileId: f.club.id,
        startAt, sourceType: "manual", sourceLabel: "Host", publicationState: "published",
        eventStatus: "scheduled", updatedAt: f.now,
      });
      older.push(eventId);
      await db.insert("eventParticipants", {
        eventId, personProfileId: f.ellis.id, eventStartAt: startAt, eventSortAt: startAt,
        eventPublicationState: "published", eventStatus: "scheduled", confirmationState: "confirmed",
        roleLabel: "DJ", sourceType: "manual", sourceLabel: "Host", updatedAt: f.now,
      });
    }
    const { startedCandidates } = await getPublicPersonEventContext(db, f.ellis.id, f.now);
    const get = context.mock.method(db, "get");
    const query = context.mock.method(db, "query");
    const sets = await recentPerformerSets(db, f.ellis.id, startedCandidates, f.now);
    assert.equal(sets[0].setId, f.duoId);
    const reads = get.mock.calls.map(call => call.arguments[0]);
    assert.deepEqual(older.filter(id => reads.includes(id)), older.slice(0, 7));
    for (const person of [f.noa, f.solo]) assert.ok(!reads.includes(person.id));
    for (const table of ["eventParticipants", "eventMediaPrograms", "eventSetTimelines"]) {
      assert.ok(!query.mock.calls.some(call => call.arguments[0] === table), table);
    }
  });
});
