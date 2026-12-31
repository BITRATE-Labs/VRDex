import assert from "node:assert/strict";
import { test } from "node:test";
import { api } from "../../convex/_generated/api";
import { replaceEventLineup } from "../../convex/_eventLineup";
import { getPublicPersonEventContext, getPublicPersonUpcomingEvents } from "../../convex/_eventPublic";
import { fixture, slug } from "./helpers/event-sets-fixture";

async function contributedLineup() {
  const f = await fixture({ bindOutput: false });
  const shared = {
    clientKey: "duo", position: 0, startAt: f.now - 2_700_000, endAt: f.now - 15_000,
    performerLabel: "Noa b2b Ellis", feedPersonSlug: "noa",
    performers: [{ label: "Noa", personSlug: "noa" }, { label: "Ellis", personSlug: "ellis" }],
  };
  const save = (rows: Parameters<typeof replaceEventLineup>[2]) => f.t.run(async ({ db }) => {
    const event = (await db.get(f.eventId))!;
    await replaceEventLineup(db, event, rows, f.now, { sharedLineup: true, confirmPersonLinks: false });
  });
  await f.patch(f.eventId, { sourceType: "contributor" });
  await save([shared]);
  const profile = (name: string, now = f.now) =>
    f.t.query(api.profiles.getPublicBySlug, { slug: name, now, includeRecentSets: true });
  const appearances = async (name: string) => (await profile(name))?.upcomingEvents.map(event => event.slug);
  const credit = (id: typeof f.ellis.id) => f.t.run(({ db }) => db.query("eventParticipants")
    .withIndex("by_eventId_personProfileId_confirmationState", q => q.eq("eventId", f.eventId).eq("personProfileId", id))
    .unique());
  return { ...f, save, shared, profile, appearances, credit };
}

test("both shared artists get the public event and their completed set without approving a club credit", async () => {
  const f = await contributedLineup();
  for (const name of ["noa", "ellis"] as const) {
    const page = await f.profile(name);
    assert.deepEqual(page?.upcomingEvents.map(event => event.slug), [slug]);
    assert.ok(page && "recentSets" in page);
    assert.deepEqual(page.recentSets?.map(row => row.setId), [f.duoId]);
    assert.equal("discoveryProfileIds" in page.upcomingEvents[0], false);
    const link = await f.credit(f[name].id);
    assert.equal(link?.confirmationState, "unconfirmed");
    assert.equal(link?.confirmedAt, undefined);
  }
  const event = await f.t.query(api.events.getPublicBySlug, { slug });
  assert.deepEqual(event?.participants, []);
  assert.deepEqual(event?.lineup[0].performers, f.shared.performers);
  assert.deepEqual(await f.appearances("solo"), []);
});

test("corrections move an appearance by profile ID and remove it when only the name remains", async () => {
  const f = await contributedLineup();
  const revised = { ...f.shared, performers: [f.shared.performers[0], { label: "Ellis", personSlug: "solo" }] };
  await f.save([revised, { clientKey: "repeat", position: 1, performerLabel: "Encore", personSlug: "solo" }]);
  assert.deepEqual(await f.appearances("ellis"), []);
  assert.deepEqual(await f.appearances("solo"), [slug]);
  await f.save([{ ...revised, performers: [f.shared.performers[0], { label: "Solo" }] }]);
  assert.deepEqual(await f.appearances("solo"), []);
  assert.deepEqual(await f.appearances("noa"), [slug]);
});

test("changing the key of a shared set keeps each artist's dispute state", async () => {
  const f = await contributedLineup();
  const credit = (await f.credit(f.ellis.id))!;
  await f.patch(credit._id, { confirmationState: "disputed" });
  await f.save([{ ...f.shared, clientKey: "revised" }]);
  assert.equal((await f.credit(f.ellis.id))?.confirmationState, "disputed");
  assert.deepEqual(await f.appearances("ellis"), []);
  assert.deepEqual(await f.appearances("noa"), [slug]);
});

test("a later shared credit counts even when none of the three preview slots mentions the artist", async () => {
  const f = await contributedLineup();
  const openers = [0, 1, 2].map(position => ({
    clientKey: "guest-" + position, position, performerLabel: "Guest", startAt: f.now + position * 300_000,
  }));
  await f.save([...openers, { ...f.shared, position: 3, startAt: f.now + 900_000, endAt: f.now + 1_800_000 }]);
  const page = await f.profile("ellis");
  assert.deepEqual(page?.upcomingEvents.map(row => row.slug), [slug]);
  assert.deepEqual(page?.upcomingEvents[0].nextSlots.map(slot => slot.displayLabel), ["Guest", "Guest", "Guest"]);
});

test("a new shared credit precedes older confirmed credits in the bounded recent set history", async () => {
  const f = await contributedLineup();
  await f.t.run(async ({ db }) => {
    for (let i = 1; i <= 8; i++) {
      const startAt = f.now - i * 86_400_000;
      const eventId = await db.insert("events", {
        title: "Past", sortTitle: "past", slug: "past-" + i, communityProfileId: f.club.id,
        startAt, endAt: startAt + 3_600_000, eventStatus: "scheduled", publicationState: "published",
        sourceType: "community", sourceLabel: "Club", updatedAt: f.now,
      });
      await replaceEventLineup(db, (await db.get(eventId))!, [
        { clientKey: "solo", performerLabel: "Ellis", personSlug: "ellis", position: 0, startAt },
      ], f.now);
    }
  });
  const page = await f.profile("ellis");
  assert.ok(page && "recentSets" in page);
  assert.deepEqual(page.recentSets?.map(row => row.slug), [slug, "past-1", "past-2", "past-3"]);
});

test("an undisputed, visible lineup match is required for an unconfirmed appearance", async () => {
  const f = await contributedLineup();
  const credit = (await f.credit(f.ellis.id))!;
  await f.patch(credit._id, { confirmationState: "disputed" });
  assert.deepEqual(await f.appearances("ellis"), []);
  assert.deepEqual(await f.appearances("noa"), [slug]);
  await f.patch(credit._id, { confirmationState: "unconfirmed" });
  for (const reviewState of ["draft", "disputed"] as const) {
    await f.patch(f.duoId, { reviewState });
    assert.deepEqual(await f.appearances("ellis"), []);
  }
  await f.patch(f.duoId, { reviewState: "confirmed" });
  for (const state of [
    { eventStatus: "cancelled" }, { publicationState: "draft_private" }, { moderationRemovedAt: f.now },
    { draftDiscardedAt: f.now }, { scheduleKind: "date_only", eventDate: "2027-10-15", startAt: undefined },
  ] as const) {
    await f.patch(f.eventId, {
      publicationState: "published", eventStatus: "scheduled", moderationRemovedAt: undefined,
      draftDiscardedAt: undefined, ...state,
    });
    assert.deepEqual(await f.appearances("ellis"), []);
  }
  await f.patch(f.eventId, { scheduleKind: "timed", startAt: f.shared.startAt });
  assert.deepEqual(await f.appearances("ellis"), [slug]);
  await f.patch(f.club.id, { publicSurfacingState: "opted_out" });
  assert.deepEqual(await f.appearances("ellis"), []);
  await f.patch(f.ellis.id, { publicSurfacingState: "opted_out" });
  assert.equal(await f.profile("ellis"), null);
});

async function withStaleCredits(count: number, upcoming = 0) {
  const f = await contributedLineup();
  const link = (await f.credit(f.ellis.id))!;
  const staleIds = await f.t.run(async ({ db }) => {
    const { _id, _creationTime, ...credit } = link;
    const ids = [];
    for (let i = 0; i < count + upcoming; i++) {
      const startAt = i < count ? f.now - 5_000 : f.now + (i + 1) * 60_000;
      const endAt = startAt + 10_000;
      const eventId = await db.insert("events", {
        slug: "stale-" + i, title: "Stale", sortTitle: "stale", communityProfileId: f.club.id,
        startAt, endAt, eventStatus: "scheduled", publicationState: "published",
        sourceType: "contributor", sourceLabel: "Fixture", updatedAt: f.now,
      });
      await db.insert("eventParticipants", {
        ...credit, eventId, eventStartAt: startAt, eventEndAt: endAt, eventSortAt: startAt, eventSortEndAt: endAt,
      });
      ids.push(eventId);
    }
    return ids;
  });
  return { ...f, link, staleIds };
}

test("stale credits can be skipped across batches to find the next public appearance", async () => {
  for (const [count, limit] of [[1, 1], [3, 2]]) {
    const f = await withStaleCredits(count);
    const events = await f.t.run(({ db }) => getPublicPersonUpcomingEvents(db, f.ellis.id, f.now, limit));
    assert.deepEqual(events.map(row => row.slug), [slug]);
  }
});

test("many stale links cannot trigger unlimited event or roster reads or bury a confirmed appearance", async context => {
  const f = await withStaleCredits(32, 32);
  await f.patch(f.link._id, { confirmationState: "confirmed", confirmedAt: f.now });
  const limit = 2;
  const { events, started, tables, reads } = await f.t.run(async ({ db }) => {
    const get = context.mock.method(db, "get");
    const query = context.mock.method(db, "query");
    const { upcomingEvents, startedCandidates } = await getPublicPersonEventContext(db, f.ellis.id, f.now, limit);
    return {
      events: upcomingEvents, started: startedCandidates.filter(row => row.confirmationState === "unconfirmed"),
      tables: query.mock.calls.map(c => c.arguments[0]), reads: get.mock.calls.map(c => c.arguments[0]),
    };
  });
  assert.deepEqual(events.map(row => row.slug), [slug]);
  const current = new Set<string>(f.staleIds.slice(0, 32));
  const future = new Set<string>(f.staleIds.slice(32));
  assert.ok(started.length <= 3 * limit);
  assert.ok(reads.filter(id => current.has(id)).length <= 3 * limit);
  assert.ok(reads.filter(id => future.has(id)).length <= 3 * limit);
  assert.ok(reads.includes(f.staleIds[32]));
  assert.ok(!reads.includes(f.staleIds.at(-1)!));
  for (const table of ["eventSlots", "eventLineupEntries", "eventMediaPrograms"]) {
    assert.ok(tables.filter(name => name === table).length <= 3 * limit, table);
  }
});
