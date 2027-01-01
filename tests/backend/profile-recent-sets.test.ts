import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { replaceEventLineup } from "../../convex/_eventLineup";
import { api } from "../../convex/_generated/api";
import { getPublicPersonEventContext } from "../../convex/_eventPublic";
import { recentPerformerSets } from "../../convex/_eventSets";
import { fixture, slug } from "./helpers/event-sets-fixture";

async function historyFixture() {
  const f = await fixture();
  const { now, t } = f;
  const start = now - 2_700_000;
  const end = now + 2_700_000;
  const source = { sourceType: "manual", sourceLabel: "Host", updatedAt: now } as const;
  const credit = (artist: typeof f.noa, eventId: typeof f.eventId, startAt: number, endAt?: number) => ({
    ...source, eventId, personProfileId: artist.id, roleLabel: "DJ",
    eventStartAt: startAt, eventSortAt: startAt, eventEndAt: endAt,
    eventPublicationState: "published", eventStatus: "scheduled", confirmationState: "confirmed",
  } as const);
  const [noaCredit] = await t.run(({ db }) => Promise.all([f.noa, f.ellis, f.solo].map(artist =>
    db.insert("eventParticipants", credit(artist, f.eventId, start, end)),
  )));
  const profile = (slug: string, at = now) => t.query(api.profiles.getPublicBySlug, { slug, now: at, includeRecentSets: true });
  const recent = async (slug: string, at?: number) => {
    const page = await profile(slug, at);
    return page && "recentSets" in page ? page.recentSets : undefined;
  };
  const publish = (name: "noa" | "ellis") => f.as(f[name]).mutation(api.eventSets.publish, {
    ...f.duoCredit(f[name]),
    recording: { url: `https://soundcloud.com/${name}/night-shift` },
  });
  const traceHistory = (context: TestContext) => t.run(async ({ db }) => {
    const { startedCandidates } = await getPublicPersonEventContext(db, f.ellis.id, now);
    const get = context.mock.method(db, "get");
    const query = context.mock.method(db, "query");
    const sets = await recentPerformerSets(db, f.ellis.id, startedCandidates, now);
    return { sets, reads: get.mock.calls.map(c => c.arguments[0]), tables: query.mock.calls.map(c => c.arguments[0]) };
  });
  return { ...f, start, end, source, credit, noaCredit, profile, recent, publish, traceHistory };
}

test("each B2B artist links to the same public set but only their own recording", async () => {
  const f = await historyFixture();
  const row = {
    slug, title: "Night Shift", communityName: "Concert", communitySlug: "concert", setId: f.duoId,
    displayLabel: "Noa b2b Ellis", startAt: f.start, appearanceConfirmed: true,
  };
  async function checkSet(artist: "noa" | "ellis", recordingUrl?: string) {
    assert.deepEqual(await f.recent(artist), [recordingUrl === undefined ? row : { ...row, recordingUrl }]);
  }
  await checkSet("ellis");
  await f.publish("noa");
  await checkSet("ellis");
  const ellis = await f.publish("ellis");
  await checkSet("ellis", "https://soundcloud.com/ellis/night-shift");
  await f.as(f.ellis).mutation(api.eventSets.remove, ellis);
  await checkSet("ellis");
  await checkSet("noa", "https://soundcloud.com/noa/night-shift");
  assert.equal("recentSets" in (await f.t.query(api.profiles.getPublicBySlug, { slug: "noa" }))!, false);
  assert.equal("recentSets" in (await f.profile("concert"))!, false);
});

test("shared Session labels match the public event for the other artist without loading unrelated feeds", async context => {
  const f = await historyFixture();
  await f.t.run(async ({ db }) => {
    await replaceEventLineup(db, (await db.get(f.eventId))!, [
      {
        clientKey: "duo", position: 0, startAt: f.start, performerLabel: "Session 1",
        performers: [{ label: "N", personSlug: "noa" }, { label: "Ellis", personSlug: "ellis" }],
        feedPersonSlug: "noa",
      },
      { clientKey: "solo", position: 1, startAt: f.now - 15_000, performerLabel: "Session 2", personSlug: "solo" },
    ], f.now, { sharedLineup: true });
  });
  async function checkLabel(label: string) {
    const event = await f.t.query(api.events.getPublicBySlug, { slug });
    assert.equal(event!.lineup[0].displayLabel, label);
    assert.equal((await f.recent("ellis"))![0].displayLabel, label);
  }
  await checkLabel("Noa");
  const { reads } = await f.traceHistory(context);
  assert.equal(reads.filter(id => id === f.noa.id).length, 1);
  assert.ok(!reads.includes(f.solo.id));
  await f.patch(f.noa.id, { publicSurfacingState: "opted_out" });
  await checkLabel("Slot 1");
});

test("recent club previews link the public artists in one shared slot without changing upcoming previews", async () => {
  const f = await historyFixture();
  const club = (now: number) => f.t.query(api.profiles.getPublicBySlug, { slug: "concert", now, includeClubPage: true });
  const recent = async () => {
    const page = await club(f.end + 1);
    assert.ok(page && "recentEvents" in page);
    return page.recentEvents![0]!;
  };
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

  await f.patch(f.ellis.id, { publicSurfacingState: "opted_out" });
  assert.deepEqual((await recent()).nextSlots[0]!.performers, [{ label: "Noa", personSlug: "noa" }, { label: "Ellis" }]);
  await f.patch(f.duoId, { reviewState: "disputed" });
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
  assert.equal((await f.recent("ellis", f.end + 1))![0].setId, f.duoId);
});

test("recording visibility rechecks the original owner and full billing", async () => {
  const f = await historyFixture();
  const ellis = { label: "Ellis", personProfileId: f.ellis.id };
  await f.publish("ellis");
  await f.patch(f.duoId, { performers: [{ label: "Solo", personProfileId: f.solo.id }, ellis] });
  assert.deepEqual(await f.recent("noa"), []);
  assert.equal((await f.recent("ellis"))![0].recordingUrl, undefined);
  await f.t.run(async ({ db }) => {
    await db.patch(f.duoId, { performers: [{ label: "Noa", personProfileId: f.noa.id }, ellis] });
    await db.delete(f.ellis.ownershipId);
    await db.insert("profileOwners", {
      profileId: f.ellis.id, userId: f.solo.userId, roleKey: "owner", state: "active", grantedAt: f.now, updatedAt: f.now,
    });
  });
  assert.equal((await f.recent("ellis"))![0].recordingUrl, undefined);
});

test("only completed public slots with an undisputed credit, artist, event and community survive", async () => {
  const f = await historyFixture();
  const afterEvent = (artist = "ellis") => f.recent(artist, f.end + 1);
  assert.deepEqual(await f.recent("noa", f.now - 15_000), []);
  assert.deepEqual(await f.recent("solo"), []);
  assert.equal((await afterEvent("solo"))![0].setId, f.soloId);
  await f.t.run(({ db }) => db.delete(f.soloId));
  assert.deepEqual(await afterEvent("solo"), []);
  await f.patch(f.noaCredit, { confirmationState: "unconfirmed" });
  assert.deepEqual((await afterEvent("noa"))?.map(set => set.setId), [f.duoId]);
  await f.patch(f.noaCredit, { confirmationState: "disputed" });
  assert.deepEqual(await afterEvent("noa"), []);
  assert.equal((await afterEvent())!.length, 1);
  await f.patch(f.duoId, { reviewState: "disputed" });
  assert.deepEqual(await afterEvent(), []);
  await f.patch(f.duoId, { reviewState: "confirmed" });
  for (const patch of [
    { eventStatus: "cancelled" }, { publicationState: "draft_private" }, { moderationRemovedAt: f.now },
    { scheduleKind: "date_only", eventDate: "2026-12-16", startAt: undefined },
  ] as const) {
    await f.patch(f.eventId, {
      eventStatus: "scheduled", publicationState: "published", moderationRemovedAt: undefined, ...patch,
    });
    assert.deepEqual(await afterEvent(), []);
  }
  await f.patch(f.eventId, { scheduleKind: "timed", startAt: f.start });
  assert.equal((await afterEvent())!.length, 1);
  await f.patch(f.club.id, { publicSurfacingState: "opted_out" });
  assert.deepEqual(await afterEvent(), []);
  await f.patch(f.ellis.id, { publicSurfacingState: "opted_out" });
  assert.equal(await f.profile("ellis"), null);
});

test("a public recording leads newer completed rows without collapsing repeat appearances", async () => {
  const f = await historyFixture();
  await f.publish("noa");
  const ids = await f.t.run(async ({ db }) => Promise.all(Array.from({ length: 5 }, (_, i) =>
    db.insert("eventSlots", {
      eventId: f.eventId, position: i + 3, startAt: f.now + i * 60_000, endAt: f.now + (i + 1) * 60_000,
      ...f.source, displayLabel: "Noa", personProfileId: f.noa.id, roleLabel: "DJ", confidence: 1, reviewState: "confirmed",
    }),
  )));
  const history = await f.recent("noa", f.now + 360_000);
  assert.deepEqual(history?.map(set => set.setId), [f.duoId, ids[4], ids[3], ids[2]]);
});

async function newerLinks(
  f: Awaited<ReturnType<typeof historyFixture>>, count: number, stale: number, setsPerEvent = 1,
) {
  return f.t.run(async ({ db }) => {
    const ids = [];
    for (let i = 0; i < count; i++) {
      const startAt = f.now - (i + 1) * 60_000;
      const endAt = startAt + 30_000;
      const eventId = await db.insert("events", {
        slug: "newer-" + i, title: "Newer", sortTitle: "newer", communityProfileId: f.club.id,
        ...f.source, startAt, endAt, publicationState: "published", eventStatus: "scheduled",
      });
      ids.push(eventId);
      await db.insert("eventParticipants", {
        ...f.credit(f.ellis, eventId, startAt, endAt), confirmationState: "unconfirmed",
      });
      const duration = (endAt - startAt) / setsPerEvent;
      for (let position = 0; position < setsPerEvent; position++) {
        await db.insert("eventSlots", {
          ...f.source, eventId, position, personProfileId: f.ellis.id,
          startAt: startAt + position * duration, endAt: startAt + (position + 1) * duration,
          displayLabel: "Ellis", roleLabel: "DJ", confidence: 1, reviewState: i < stale ? "draft" : "confirmed",
        });
      }
    }
    return ids;
  });
}

test("eight stale links cannot hide a completed linked set or an older confirmed B2B recording", async () => {
  const f = await historyFixture();
  await f.publish("ellis");
  await newerLinks(f, 9, 8);
  const sets = await f.recent("ellis");
  assert.deepEqual(sets?.map(set => set.slug), [slug, "newer-8"]);
  assert.equal(sets?.[0].setId, f.duoId);
  assert.equal(sets?.[0].recordingUrl, "https://soundcloud.com/ellis/night-shift");
});

test("a long stale history preserves confirmed sets with a bounded number of event reads", async context => {
  const f = await historyFixture();
  const ids = await newerLinks(f, 32, 32);
  const { sets, reads } = await f.traceHistory(context);
  assert.deepEqual(sets.map(set => set.setId), [f.duoId]);
  assert.equal(reads.filter(id => id === f.eventId).length, 1);
  const staleEvents = new Set<string>(ids);
  assert.ok(reads.filter(id => staleEvents.has(id)).length <= 15);
});

test("a confirmed recording stays first ahead of eight newer linked sets until withdrawal", async () => {
  const f = await historyFixture();
  const recording = await f.publish("ellis");
  await newerLinks(f, 8, 0);
  const sets = await f.recent("ellis");
  assert.deepEqual(sets?.map(set => set.slug), [slug, "newer-0", "newer-1", "newer-2"]);
  assert.deepEqual(sets?.map(set => set.appearanceConfirmed), [true, false, false, false]);
  assert.equal(sets?.[0].setId, f.duoId);
  assert.equal(sets?.[0].recordingUrl, "https://soundcloud.com/ellis/night-shift");

  await f.as(f.ellis).mutation(api.eventSets.remove, recording);
  const after = await f.recent("ellis");
  assert.deepEqual(after?.map(set => set.slug), ["newer-0", "newer-1", "newer-2", "newer-3"]);
  assert.ok(after?.every(set => set.appearanceConfirmed === false));
});

test("repeat slots at seven linked events cannot hide a confirmed recording", async context => {
  const f = await historyFixture();
  await f.publish("ellis");
  await newerLinks(f, 7, 0, 3);
  const { sets, tables } = await f.traceHistory(context);
  assert.equal(sets[0].setId, f.duoId);
  assert.equal(sets[0].recordingUrl, "https://soundcloud.com/ellis/night-shift");
  assert.deepEqual(sets.slice(1).map(set => set.startAt), [f.now - 40_000, f.now - 50_000, f.now - 60_000]);
  assert.ok(tables.filter(table => table === "eventSetRecordings").length <= 17);
});

test("eight matching linked events skip older links but still check confirmed credits", async context => {
  const f = await historyFixture();
  const ids = await newerLinks(f, 12, 0);
  const { sets, reads } = await f.traceHistory(context);
  assert.deepEqual(sets.map(set => set.slug), ["newer-0", "newer-1", "newer-2", "newer-3"]);
  assert.deepEqual(ids.filter(id => reads.includes(id)), ids.slice(0, 8));
  assert.equal(reads.filter(id => id === f.eventId).length, 1);
});

test("history reuses the profile scan without loading every old event or the other DJs", async context => {
  const f = await historyFixture();
  const older = await f.t.run(async ({ db }) => {
    const older = [];
    for (let i = 0; i < 12; i++) {
      const startAt = f.now - (i + 1) * 86_400_000;
      const eventId = await db.insert("events", {
        slug: "older-" + i, title: "Older", sortTitle: "older", communityProfileId: f.club.id,
        ...f.source, startAt, publicationState: "published", eventStatus: "scheduled",
      });
      older.push(eventId);
      await db.insert("eventParticipants", f.credit(f.ellis, eventId, startAt));
    }
    return older;
  });
  const { sets, reads, tables } = await f.traceHistory(context);
  assert.equal(sets[0].setId, f.duoId);
  assert.deepEqual(older.filter(id => reads.includes(id)), older.slice(0, 7));
  for (const person of [f.noa, f.solo]) assert.ok(!reads.includes(person.id));
  for (const table of ["eventParticipants", "eventMediaPrograms", "eventSetTimelines"] as const) {
    assert.ok(!tables.includes(table), table);
  }
});
