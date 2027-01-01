import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { api } from "../../convex/_generated/api";
import { EVENT_PARTICIPANT_MAX_COUNT } from "../../convex/_eventInputs";
import { setBilling } from "../../convex/_eventSetBilling";
import { PublicEventsResponseSchema } from "../../packages/api-contracts/src/schemas.events";
import { publishedWorld } from "./_eventOwnershipFixture";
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
    assert.equal(page.recentSets?.[0].appearanceConfirmed, false);
    assert.equal("discoveryProfileIds" in page.upcomingEvents[0], false);
    assert.equal(page.upcomingEvents[0].appearanceConfirmed, false);
    assert.equal(page.upcomingEvents[0].participantCount, 0);
    assert.equal(page.upcomingEvents[0].performerCount, 2);
    const link = await f.credit(f[name].id);
    assert.equal(link?.confirmationState, "unconfirmed");
    assert.equal(link?.confirmedAt, undefined);
  }
  const event = await f.t.query(api.events.getPublicBySlug, { slug });
  assert.deepEqual(event?.participants, []);
  assert.deepEqual(event?.lineup[0].performers, f.shared.performers);
  assert.deepEqual(await f.appearances("solo"), []);
});

function restoreAppearanceSetting(context: TestContext) {
  const previous = process.env.EVENT_LINKED_APPEARANCES_ENABLED;
  context.after(() => {
    if (previous === undefined) delete process.env.EVENT_LINKED_APPEARANCES_ENABLED;
    else process.env.EVENT_LINKED_APPEARANCES_ENABLED = previous;
  });
}

test("pausing linked appearances preserves confirmed events, set history and the source lineup", async context => {
  restoreAppearanceSetting(context);
  const f = await contributedLineup();
  await f.patch((await f.credit(f.noa.id))!._id, { confirmationState: "confirmed", confirmedAt: f.now });
  async function checkProfile(name: string, visible: boolean) {
    const future = await f.profile(name, f.shared.startAt - 1);
    const active = await f.profile(name);
    assert.ok(active && "recentSets" in active);
    const expected = visible ? [slug] : [];
    assert.deepEqual(future?.upcomingEvents.map(event => event.slug), expected);
    assert.deepEqual(active.upcomingEvents.map(event => event.slug), expected);
    assert.deepEqual(active.recentSets?.map(set => set.setId), visible ? [f.duoId] : []);
  }

  delete process.env.EVENT_LINKED_APPEARANCES_ENABLED;
  await checkProfile("ellis", true);
  for (const value of ["false", " FALSE ", "0", "Off", "typo"]) {
    process.env.EVENT_LINKED_APPEARANCES_ENABLED = value;
    await checkProfile("ellis", false);
    assert.deepEqual((await f.profile("noa"))?.upcomingEvents.map(row => row.slug), [slug]);
  }
  await checkProfile("noa", true);
  const detail = await f.t.query(api.events.getPublicBySlug, { slug });
  assert.deepEqual(detail?.lineup[0].performers, f.shared.performers);
  for (const value of ["true", "1", " On "]) {
    process.env.EVENT_LINKED_APPEARANCES_ENABLED = value;
    await checkProfile("ellis", true);
  }
  assert.equal((await f.credit(f.ellis.id))?.confirmationState, "unconfirmed");
});

test("legacy slot-only performers get upcoming, live and recent sets without bypassing a dispute", async context => {
  const f = await fixture({ bindOutput: false });
  const profile = (now: number) =>
    f.t.query(api.profiles.getPublicBySlug, { slug: "solo", now, includeRecentSets: true });
  const future = await profile(f.now - 3_600_000);
  assert.deepEqual(future?.upcomingEvents.map(event => [event.slug, event.appearanceConfirmed]), [[slug, false]]);
  const active = await profile(f.now - 60_000); // The event has started, the solo set has not.
  assert.deepEqual(active?.upcomingEvents.map(event => event.slug), [slug]);
  const history = await profile(f.now + 3_600_000);
  assert.ok(history && "recentSets" in history);
  assert.deepEqual(history.recentSets?.map(row => row.setId), [f.soloId]);
  assert.equal(history.recentSets?.[0].appearanceConfirmed, false);
  assert.deepEqual(history.upcomingEvents, []);
  assert.equal(await f.t.run(({ db }) => db.query("eventParticipants").first()), null);

  restoreAppearanceSetting(context);
  async function hidden() {
    assert.deepEqual((await profile(f.now))?.upcomingEvents, []);
    const past = await profile(f.now + 3_600_000);
    assert.ok(past && "recentSets" in past);
    assert.deepEqual(past.recentSets, []);
  }
  process.env.EVENT_LINKED_APPEARANCES_ENABLED = "false";
  await hidden();
  delete process.env.EVENT_LINKED_APPEARANCES_ENABLED;
  await f.patch(f.soloId, { reviewState: "draft" });
  await hidden();
  await f.patch(f.soloId, { reviewState: "confirmed" });
  await f.patch(f.eventId, { moderationRemovedAt: f.now });
  await hidden();
  await f.patch(f.eventId, { moderationRemovedAt: undefined });
  await f.t.run(({ db }) => db.insert("eventParticipants", {
    eventId: f.eventId, personProfileId: f.solo.id, confirmationState: "disputed",
    eventPublicationState: "published", eventStatus: "scheduled", eventStartAt: f.now - 2_700_000,
    roleLabel: "DJ", sourceType: "community", sourceLabel: "Host", updatedAt: f.now,
  }));
  await hidden();
});

async function timeTbaFixture(context: TestContext) {
  const previous = process.env.EVENT_DATE_ONLY_ENABLED;
  context.after(() => {
    if (previous === undefined) delete process.env.EVENT_DATE_ONLY_ENABLED;
    else process.env.EVENT_DATE_ONLY_ENABLED = previous;
  });
  process.env.EVENT_DATE_ONLY_ENABLED = "true";
  const f = await fixture({ bindOutput: false });
  const owner = f.as(f.club);
  const eventDate = new Date(f.now + 86_400_000).toISOString().slice(0, 10);
  const convert = (participantLinks?: { personSlug: string; roleLabel: string }[]) =>
    owner.mutation(api.events.updateCommunityEvent, {
      currentSlug: slug, communitySlug: "concert", scheduleKind: "date_only", eventDate, participantLinks,
    });
  const profile = (name: string) => f.t.query(api.profiles.getPublicBySlug, {
    slug: name, now: f.now, includeRecentSets: true,
  });
  const credits = () => f.t.run(({ db }) => db.query("eventParticipants")
    .withIndex("by_eventId", q => q.eq("eventId", f.eventId)).collect());
  return { ...f, convert, profile, eventDate, credits };
}

test("Time TBA keeps a legacy booking on the profile without confirming it or retaining a timed set", async context => {
  const f = await timeTbaFixture(context);
  assert.deepEqual((await f.profile("solo"))?.upcomingEvents.map(row => row.slug), [slug]);
  await f.convert();
  const detail = await f.t.query(api.events.getPublicBySlug, { slug });
  assert.ok(detail && detail.lineup.some(row => row.performer?.slug === "solo" && row.startAt === undefined));
  const page = await f.profile("solo");
  assert.ok(page && "recentSets" in page);
  assert.deepEqual(page.upcomingEvents.map(row => [row.slug, row.appearanceConfirmed, row.eventDate, row.startAt]),
    [[slug, false, f.eventDate, undefined]]);
  assert.deepEqual(page.recentSets, []);
  assert.deepEqual(detail.participants, []);
  restoreAppearanceSetting(context);
  process.env.EVENT_LINKED_APPEARANCES_ENABLED = "false";
  assert.deepEqual((await f.profile("solo"))?.upcomingEvents, []);
});

test("Time TBA preserves both shared artists and deduplicates repeat bookings across saves", async context => {
  const f = await timeTbaFixture(context);
  await f.patch(f.soloId, { displayLabel: "Ellis", personProfileId: f.ellis.id });
  await f.convert();
  const links = await f.credits();
  assert.deepEqual(new Set(links.map(row => row.personProfileId)), new Set([f.noa.id, f.ellis.id]));
  assert.equal(links.length, 2);
  for (const row of links) {
    assert.equal(row.sharedLineupCredit, true);
    assert.equal(row.confirmationState, "unconfirmed");
    assert.equal(row.confirmedAt, undefined);
    assert.equal(row.eventSortAt, Date.parse(f.eventDate));
    assert.equal(row.eventStartAt, undefined);
  }
  await f.convert();
  assert.deepEqual((await f.credits()).map(row => row._id), links.map(row => row._id));
  for (const name of ["noa", "ellis"]) {
    assert.deepEqual((await f.profile(name))?.upcomingEvents.map(row => row.slug), [slug]);
  }
});

test("Time TBA does not create appearances from draft or disputed slots", async context => {
  const f = await timeTbaFixture(context);
  const schedule = { eventStartAt: f.now, eventSortAt: f.now };
  await f.patch(f.duoId, { ...schedule, reviewState: "draft" });
  await f.patch(f.soloId, { ...schedule, reviewState: "disputed" });
  await f.convert();
  assert.deepEqual(await f.credits(), []);
  const detail = await f.t.query(api.events.getPublicBySlug, { slug });
  assert.deepEqual(detail?.lineup.map(row => row.displayLabel), ["Unscheduled"]);
  const stored = await f.t.run(({ db }) => Promise.all([db.get(f.duoId), db.get(f.soloId)]));
  assert.deepEqual(stored.map(row => row?.reviewState), ["draft", "disputed"]);
  for (const slot of stored) {
    assert.equal(slot?.eventStartAt, undefined);
    assert.equal(slot?.eventSortAt, Date.parse(f.eventDate));
  }
  for (const name of ["noa", "ellis", "solo"]) {
    assert.deepEqual((await f.profile(name))?.upcomingEvents, []);
  }
});

for (const reviewState of ["draft", "disputed"] as const) {
  test(`a ${reviewState} slot cannot retain a participant omitted by the club`, async () => {
    const f = await fixture({ bindOutput: false });
    const owner = f.as(f.club);
    const startAt = f.now + 86_400_000;
    const event = await owner.mutation(api.events.createCommunityEvent, {
      communitySlug: "concert", startAt, timezone: "UTC", title: "Afterparty", published: true,
      slotLinks: [{ displayLabel: "Opening", personSlug: "ellis", startAt }],
    });
    const slot = await f.t.run(({ db }) => db.query("eventSlots")
      .withIndex("by_eventId", q => q.eq("eventId", event.eventId)).unique());
    assert.ok(slot);
    await f.patch(slot._id, { reviewState });
    await owner.mutation(api.events.updateCommunityEvent, {
      currentSlug: event.slug, communitySlug: "concert", participantLinks: [],
    });
    const detail = await f.t.query(api.events.getPublicBySlug, { slug: event.slug });
    assert.deepEqual(detail?.participants, []);
    assert.deepEqual(detail?.lineup, []);
    const page = await f.t.query(api.profiles.getPublicBySlug, { slug: "ellis", now: f.now });
    assert.equal(page?.upcomingEvents.some(row => row.slug === event.slug), false);
    assert.equal((await f.t.run(({ db }) => db.get(slot._id)))?.reviewState, reviewState);
    await f.patch(slot._id, { personProfileId: undefined });
    await assert.rejects(owner.mutation(api.events.linkExistingSlotPerformer, {
      currentSlug: event.slug, slotKey: slot._id, expectedLabel: "Opening", personSlug: "ellis",
    }), /Set changed/);
  });
}

test("a hidden slot loses its derived credit when the club switches to Time TBA", async context => {
  const f = await timeTbaFixture(context);
  await f.patch(f.soloId, { reviewState: "disputed" });
  const derived = await f.t.run(({ db }) => db.insert("eventParticipants", {
    eventId: f.eventId, personProfileId: f.solo.id, confirmationState: "confirmed", slotOnlyCredit: true,
    eventPublicationState: "published", eventStatus: "scheduled", confirmedAt: f.now,
    roleLabel: "DJ", sourceType: "community", sourceLabel: "Host", updatedAt: f.now,
  }));
  await f.convert();
  assert.equal(await f.t.run(({ db }) => db.get(derived)), null);
  assert.deepEqual((await f.profile("solo"))?.upcomingEvents, []);
  assert.deepEqual((await f.profile("noa"))?.upcomingEvents.map(row => row.slug), [slug]);
});

test("Time TBA respects existing confirmations and disputes while filling a missing booking", async context => {
  const f = await timeTbaFixture(context);
  const confirmedAt = f.now - 5_000;
  const [confirmed, disputed] = await f.t.run(async ({ db }) => {
    const common = {
      eventId: f.eventId, eventPublicationState: "published" as const, eventStatus: "scheduled" as const,
      roleLabel: "DJ", sourceType: "community" as const, sourceLabel: "Host", updatedAt: confirmedAt,
    };
    return [
      await db.insert("eventParticipants", { ...common, personProfileId: f.noa.id, confirmationState: "confirmed", confirmedAt }),
      await db.insert("eventParticipants", { ...common, personProfileId: f.ellis.id, confirmationState: "disputed" }),
    ];
  });
  await f.convert();
  const rows = await f.credits();
  assert.equal(rows.length, 3);
  assert.equal(rows.find(row => row._id === confirmed)?.confirmedAt, confirmedAt);
  assert.equal(rows.find(row => row._id === disputed)?.confirmationState, "disputed");
  assert.deepEqual((await f.profile("noa"))?.upcomingEvents.map(row => row.appearanceConfirmed), [true]);
  assert.deepEqual((await f.profile("solo"))?.upcomingEvents.map(row => row.appearanceConfirmed), [false]);
  assert.deepEqual((await f.profile("ellis"))?.upcomingEvents, []);
});

test("replacing other participants during a Time TBA edit cannot reopen a disputed booking", async context => {
  const f = await timeTbaFixture(context);
  await f.patch(f.duoId, { performers: undefined });
  const dispute = await f.t.run(({ db }) => db.insert("eventParticipants", {
    eventId: f.eventId, personProfileId: f.solo.id, confirmationState: "disputed",
    eventPublicationState: "published", eventStatus: "scheduled",
    roleLabel: "DJ", sourceType: "community", sourceLabel: "Host", updatedAt: f.now,
  }));
  await f.convert([{ personSlug: "ellis", roleLabel: "Host" }]);
  assert.deepEqual((await f.profile("solo"))?.upcomingEvents, []);
  assert.equal((await f.t.run(({ db }) => db.get(dispute)))?.confirmationState, "disputed");
  assert.deepEqual((await f.profile("ellis"))?.upcomingEvents.map(row => row.appearanceConfirmed), [true]);
  assert.deepEqual((await f.profile("noa"))?.upcomingEvents.map(row => row.appearanceConfirmed), [false]);
  await f.convert([]);
  assert.deepEqual((await f.profile("ellis"))?.upcomingEvents, []);
  assert.deepEqual((await f.profile("noa"))?.upcomingEvents.map(row => row.slug), [slug]);
  assert.equal((await f.t.run(({ db }) => db.get(dispute)))?.confirmationState, "disputed");
});

test("slot-only saves synchronize one link per artist without replacing other credits or reviving disputes", async () => {
  const f = await fixture({ bindOutput: false });
  const owner = f.as(f.club);
  const startAt = f.now + 86_400_000;
  const communitySlug = "concert";
  const created = await owner.mutation(api.events.createCommunityEvent, {
    title: "Afterhours", communitySlug, published: true, timezone: "UTC", startAt,
    participantLinks: [{ personSlug: "ellis", roleLabel: "Host" }],
  });
  const slots = ["Opening", "Closing"].map((displayLabel, i) => ({
    displayLabel, personSlug: "solo", startAt: startAt + i * 3_600_000, roleLabel: "DJ",
  }));
  const save = (slotLinks: typeof slots) => owner.mutation(api.events.updateCommunityEvent, {
    communitySlug, currentSlug: created.slug, timezone: "UTC", startAt, slotLinks,
  });
  const links = () => f.t.run(({ db }) => db.query("eventParticipants")
    .withIndex("by_eventId", q => q.eq("eventId", created.eventId)).collect());
  const original = (await links())[0];
  await save(slots);
  const rows = await links();
  assert.equal(rows.length, 2);
  const solo = rows.find(row => row.personProfileId === f.solo.id)!;
  assert.equal(solo.eventSortAt, startAt);
  assert.equal(solo.confirmationState, "confirmed");
  assert.equal(solo.confirmedAt, solo.updatedAt);
  assert.equal(solo.slotOnlyCredit, true);
  const appearances = async () => (await f.t.query(api.profiles.getPublicBySlug, { slug: "solo", now: f.now }))
    ?.upcomingEvents.map(event => [event.slug, event.appearanceConfirmed]);
  assert.deepEqual(await appearances(), [[slug, false], [created.slug, true]]);
  await save(slots.slice(1));
  assert.deepEqual((await links()).map(row => row._id), rows.map(row => row._id));
  assert.equal((await f.t.run(({ db }) => db.get(solo._id)))?.confirmedAt, solo.confirmedAt);
  await save([]);
  assert.deepEqual((await links()).map(row => [row._id, row.roleLabel]), [[original._id, "Host"]]);
  assert.deepEqual(await appearances(), [[slug, false]]);
  await save(slots);
  const current = (await links()).find(row => row.personProfileId === f.solo.id)!;
  await f.patch(current._id, { confirmationState: "disputed", confirmedAt: undefined });
  await save([]);
  await save(slots);
  assert.equal((await f.t.run(({ db }) => db.get(current._id)))?.confirmationState, "disputed");
  assert.equal((await links()).length, 2);
  assert.deepEqual(await appearances(), [[slug, false]]);
});

test("person, club and detail previews agree on confirmed counts and public slot labels", async () => {
  const f = await contributedLineup();
  await f.save([
    { ...f.shared, performerLabel: "Session 1", startAt: f.now, endAt: f.now + 60_000 },
    { clientKey: "more", position: 1, performerLabel: "Encore", personSlug: "ellis" },
  ]);
  await f.patch(f.eventId, { sourceType: "community", sourceLabel: "Concert" });
  await f.patch((await f.credit(f.noa.id))!._id, { confirmationState: "confirmed", confirmedAt: f.now });
  const card = async (name: string) => {
    const page = await f.profile(name);
    const { events } = PublicEventsResponseSchema.parse({ events: page?.upcomingEvents });
    return events[0];
  };
  async function checkPreviews(confirmed: string[], label: string, performers: number) {
    const ellis = await card("ellis");
    assert.equal(ellis.source.sourceType, "community");
    assert.equal(ellis.appearanceConfirmed, false);
    assert.equal(ellis.performerCount, performers);
    const detail = await f.t.query(api.events.getPublicBySlug, { slug });
    const hosted = (await f.profile("concert"))!.hostedEvents[0];
    assert.ok(detail && hosted);
    assert.deepEqual(detail.participants.map(p => p.slug), confirmed);
    for (const preview of [ellis, hosted, detail]) {
      assert.equal(preview.participantCount, confirmed.length);
      assert.equal(preview.nextSlots?.[0].displayLabel, label);
    }
    for (const preview of [hosted, detail]) {
      assert.equal("appearanceConfirmed" in preview, false);
      assert.equal("performerCount" in preview, false);
    }
  }
  assert.equal((await card("noa")).appearanceConfirmed, true);
  await checkPreviews(["noa"], "Noa", 2);
  await f.patch(f.noa.id, { publicSurfacingState: "opted_out" });
  await checkPreviews([], "Slot 1", 1);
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
  for (const [count, limit] of [[1, 1], [2, 1], [3, 2], [5, 2]]) {
    const f = await withStaleCredits(count);
    const events = await f.t.run(({ db }) => getPublicPersonUpcomingEvents(db, f.ellis.id, f.now, limit));
    assert.deepEqual(events.map(row => row.slug), [slug], `${count} stale links before a shared set, limit ${limit}`);
  }
});

test("stale current links cannot hide a later shared appearance or its completed set on the profile", async () => {
  for (const count of [12, 17, 18]) {
    const f = await withStaleCredits(count);
    const page = await f.profile("ellis");
    assert.ok(page && "recentSets" in page);
    assert.deepEqual(page.upcomingEvents.map(event => [event.slug, event.appearanceConfirmed]), [[slug, false]]);
    assert.deepEqual(page.recentSets?.map(set => set.setId), [f.duoId]);
  }
});

test("stale current events leave room to check even the last upcoming link for an untimed credit", async () => {
  const f = await withStaleCredits(18, 18);
  await f.t.run(({ db }) => db.insert("eventLineupEntries", {
    eventId: f.staleIds[35], clientKey: "last", position: 0,
    performerLabel: "Ellis", personProfileId: f.ellis.id, updatedAt: f.now,
  }));
  assert.deepEqual(await f.appearances("ellis"), [slug, "stale-35"]);
});

test("a full page of stale links cannot hide the next untimed credit at the same start time", async () => {
  const f = await withStaleCredits(0, 19);
  const last = f.staleIds[18];
  await f.t.run(async ({ db }) => {
    const time = f.now + 60_000;
    for (const id of f.staleIds) {
      const link = (await db.query("eventParticipants").withIndex("by_eventId", q => q.eq("eventId", id)).unique())!;
      await db.patch(link._id, { eventStartAt: time, eventSortAt: time });
    }
  });
  await f.t.run(({ db }) => db.insert("eventLineupEntries", {
    eventId: last, clientKey: "last", position: 0,
    performerLabel: "Ellis", personProfileId: f.ellis.id, updatedAt: f.now,
  }));
  assert.deepEqual(await f.appearances("ellis"), [slug, "stale-18"]);
});

test("cancelled and removed events cannot block a later linked appearance", async () => {
  const f = await withStaleCredits(0, 19);
  await f.patch(f.staleIds[0], { eventStatus: "cancelled" });
  await f.patch(f.staleIds[1], { moderationRemovedAt: f.now });
  await f.t.run(({ db }) => db.insert("eventLineupEntries", {
    eventId: f.staleIds[18], clientKey: "guest", position: 0,
    performerLabel: "Ellis", personProfileId: f.ellis.id, updatedAt: f.now,
  }));
  assert.deepEqual(await f.appearances("ellis"), [slug, "stale-18"]);
});

test("ended events stay in Recent sets without blocking an older event that is still live", async () => {
  const f = await withStaleCredits(18);
  const ended = f.staleIds[0];
  const set = await f.t.run(async ({ db }) => {
    await db.patch(ended, { endAt: f.now - 1_000 });
    return db.insert("eventSlots", {
      eventId: ended, personProfileId: f.ellis.id, position: 0, displayLabel: "Ellis", roleLabel: "DJ",
      startAt: f.now - 5_000, endAt: f.now - 1_000, sourceType: "contributor", sourceLabel: "Fixture",
      reviewState: "confirmed", confidence: 1, updatedAt: f.now,
    });
  });
  const page = await f.profile("ellis");
  assert.ok(page && "recentSets" in page);
  assert.deepEqual(page.upcomingEvents.map(row => row.slug), [slug]);
  assert.deepEqual(page.recentSets?.map(row => row.setId), [set, f.duoId]);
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
  const perScan = 2 * 3 * limit;
  assert.deepEqual(started, [], "Recent sets must not reread known stale links");
  assert.equal(reads.filter(id => current.has(id)).length, perScan);
  assert.deepEqual(reads.filter(id => future.has(id)), f.staleIds.slice(32, 32 + perScan));
  // Empty stale lineups leave room for a second page. Check each lineup once,
  // plus the two direct-slot indexes, but expand only the confirmed roster.
  const lineups = 2 * perScan + 1;
  assert.equal(tables.filter(name => name === "eventLineupEntries").length, lineups);
  assert.equal(tables.filter(name => name === "eventSlots").length, lineups + 2);
  const participantScans = 4; // Confirmed and linked, each split into started and upcoming.
  assert.equal(tables.filter(name => name === "eventParticipants").length, participantScans + 1);
  for (const table of ["eventWorlds", "eventMediaPrograms"]) {
    assert.equal(tables.filter(name => name === table).length, 1, table);
  }
});

async function festivalRoster(f: Awaited<ReturnType<typeof fixture>>, prefix: string) {
  const { people, worlds } = await f.t.run(async ({ db }) => {
    const { _id, _creationTime, ...person } = (await db.get(f.ellis.id))!;
    const people = [f.ellis.id];
    const worlds = [];
    for (let i = 0; i < EVENT_PARTICIPANT_MAX_COUNT; i++) {
      if (i > 0) people.push(await db.insert("profiles", { ...person, slug: prefix + "dj-" + i, displayName: "DJ " + i }));
      worlds.push(await db.insert("worlds", publishedWorld(prefix + "stage-" + i, "Stage " + i)));
    }
    return { people, worlds };
  });
  return { ...f, people, worlds };
}

async function festivalFixture() {
  return festivalRoster(await fixture({ bindOutput: false, documentsRead: 6_000 }), "");
}

type FestivalFixture = Awaited<ReturnType<typeof festivalFixture>>;

test("a slot-only update cannot add an 81st performer alongside retained event credits", async () => {
  const f = await festivalFixture();
  const owner = f.as(f.club);
  const startAt = f.now + 86_400_000;
  const details = { communitySlug: "concert", timezone: "UTC", startAt };
  const event = await owner.mutation(api.events.createCommunityEvent, {
    ...details, title: "Festival", published: true,
    participantLinks: f.people.map((_, i) => ({ personSlug: i === 0 ? "ellis" : "dj-" + i, roleLabel: "DJ" })),
  });
  const addSlot = (personSlug: string) => owner.mutation(api.events.updateCommunityEvent, {
    ...details, currentSlug: event.slug, slotLinks: [{ personSlug, startAt, displayLabel: "Closing" }],
  });
  await addSlot("ellis");
  await assert.rejects(addSlot("solo"), /participant limit/);
  const detail = await f.t.query(api.events.getPublicBySlug, { slug: event.slug });
  assert.equal(detail?.slots[0].performer?.slug, "ellis");
  assert.equal(detail?.participants.length, EVENT_PARTICIPANT_MAX_COUNT);
});

function festivalSlotBilling(f: FestivalFixture, position: number, stale: boolean) {
  const personProfileId = f.people[position];
  if (stale && position === 0) return { personProfileId: f.people[1] };
  if (stale || position !== 1) return { personProfileId };
  return {
    personProfileId,
    performers: [
      { label: "DJ 1", personProfileId },
      { label: "Ellis", personProfileId: f.ellis.id },
    ],
  };
}

async function addFestival(
  f: FestivalFixture, index: number, period: "past" | "current" | "upcoming", credit: "confirmed" | "linked" | "stale",
) {
  const interval = { past: -86_400_000, current: -60_000, upcoming: 86_400_000 }[period];
  const startAt = f.now + index * interval;
  const endAt = startAt + f.people.length * 60_000;
  const slug = period + "-" + index;
  const source = { sourceType: "community", sourceLabel: "Concert", updatedAt: f.now } as const;
  await f.t.run(async ({ db }) => {
    const eventId = await db.insert("events", {
      ...source, slug, title: "Festival", sortTitle: "festival",
      communityProfileId: f.club.id, startAt, endAt, eventStatus: "scheduled", publicationState: "published",
    });
    const association = {
      eventId, eventStartAt: startAt, eventEndAt: endAt, eventSortAt: startAt, eventSortEndAt: endAt,
      eventPublicationState: "published", eventStatus: "scheduled",
    } as const;
    for (const [position, personProfileId] of f.people.entries()) {
      await db.insert("eventParticipants", {
        ...association, ...source, roleLabel: "DJ", personProfileId,
        confirmationState: position === 0 && credit !== "confirmed" ? "unconfirmed" : "confirmed",
      });
      if (period !== "past") await db.insert("eventWorlds", {
        ...association, worldId: f.worlds[position], sourceType: "community", updatedAt: f.now,
        confidence: 1, confirmationState: "confirmed",
      });
      if (position === f.people.length - 1) {
        await db.insert("eventLineupEntries", {
          eventId, position, clientKey: "guest", performerLabel: "Guest", personProfileId, updatedAt: f.now,
        });
        continue;
      }
      const slot = {
        eventId, position, displayLabel: "Session " + (position + 1), roleLabel: "DJ",
        startAt: startAt + position * 60_000, endAt: startAt + (position + 1) * 60_000,
        ...festivalSlotBilling(f, position, credit === "stale"),
      };
      const slotId = await db.insert("eventSlots", { ...slot, ...source, reviewState: "confirmed", confidence: 1 });
      if (period === "past" && position < 2) await db.insert("eventSetRecordings", {
        eventId, slotId, artistId: f.ellis.id, ownershipId: f.ellis.ownershipId, billing: setBilling(slot),
        url: "https://soundcloud.com/ellis/night-shift", version: 1, entryCount: 0,
      });
    }
  });
}

// Fill both confirmed indexes beyond the festivals without adding nearer cards or sets.
async function fillConfirmedScans(f: FestivalFixture) {
  const source = { sourceType: "community", sourceLabel: "Concert", updatedAt: f.now } as const;
  for (const direction of [-1, 1]) {
    await f.t.run(async ({ db }) => {
      for (let i = 0; i < 500; i++) {
        const startAt = f.now + direction * (i + 30) * 86_400_000;
        const endAt = startAt + 3_600_000;
        const eventId = await db.insert("events", {
          ...source, slug: "show-" + direction + "-" + i, title: "Show", sortTitle: "show",
          communityProfileId: f.club.id, startAt, endAt, eventStatus: "scheduled", publicationState: "published",
        });
        await db.insert("eventParticipants", {
          ...source, eventId, eventStartAt: startAt, eventEndAt: endAt, eventSortAt: startAt, eventSortEndAt: endAt,
          eventPublicationState: "published", eventStatus: "scheduled", roleLabel: "DJ",
          personProfileId: f.ellis.id, confirmationState: "confirmed",
        });
      }
    });
  }
}

test("unused confirmed reads leave room for a linked festival after 18 full stale lineups", async () => {
  const f = await festivalFixture();
  for (let i = 1; i <= 18; i++) await addFestival(f, i, "upcoming", "stale");
  await addFestival(f, 19, "upcoming", "linked");
  const page = await f.t.query(api.profiles.getPublicBySlug, { slug: "ellis", now: f.now });
  assert.deepEqual(page?.upcomingEvents.map(row => [row.slug, row.appearanceConfirmed]), [["upcoming-19", false]]);
});

test("requesting 80 person cards still fits the six-card festival preview budget", async () => {
  const f = await festivalFixture();
  for (let i = 1; i <= 26; i++) await addFestival(f, i, "upcoming", "confirmed");
  const cards = await f.t.run(({ db }) => getPublicPersonUpcomingEvents(db, f.ellis.id, f.now, 80));
  assert.deepEqual(cards.map(row => row.slug), [1, 2, 3, 4, 5, 6].map(i => "upcoming-" + i));
});

test("a profile with full festival lineups fits a single 6,000-document read budget", async () => {
  const f = await festivalFixture();
  for (let i = 1; i <= 16; i++) await addFestival(f, i, "past", i <= 8 ? "linked" : "confirmed");
  for (let i = 1; i <= 18; i++) await addFestival(f, i, "upcoming", "stale");
  for (let i = 19; i <= 24; i++) {
    // Every preview needs its own artists and venues, even with the request cache.
    await addFestival(await festivalRoster(f, "fest-" + i + "-"), i, "upcoming", "confirmed");
  }
  async function checkProfile(expectedHistory: string[], confirmed: boolean) {
    const page = await f.t.query(api.profiles.getPublicBySlug, { slug: "ellis", now: f.now, includeRecentSets: true });
    assert.ok(page && "recentSets" in page);
    assert.deepEqual(page.upcomingEvents.map(event => event.slug), [19, 20, 21, 22, 23, 24].map(i => "upcoming-" + i));
    for (const event of page.upcomingEvents) {
      assert.equal(event.appearanceConfirmed, true);
      assert.equal(event.participantCount, f.people.length);
      assert.equal(event.performerCount, f.people.length);
      assert.equal(event.worlds.length, f.worlds.length);
    }
    assert.deepEqual(page.recentSets?.map(set => set.slug), expectedHistory);
    assert.ok(page.recentSets?.every(set => set.appearanceConfirmed === confirmed));
    assert.ok(page.recentSets?.every(set => set.recordingUrl));
  }
  await checkProfile(["past-1", "past-1", "past-2", "past-2"], false);
  await fillConfirmedScans(f);
  await checkProfile(["past-1", "past-1", "past-2", "past-2"], false);
  // Now stale links fill both scans. The independent confirmed history must survive.
  for (let i = 1; i <= 18; i++) await addFestival(f, i, "current", "stale");
  await checkProfile(["past-9", "past-9", "past-10", "past-10"], true);
});
