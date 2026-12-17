import assert from "node:assert/strict";
import { test } from "node:test";
import { api, internal } from "../../convex/_generated/api";
import { fixture } from "./helpers/event-sets-fixture";

async function soloShow(repeated = false) {
  const f = await fixture();
  const actor = { actorKind: "personal_api_token" as const, ownerUserId: f.club.userId };
  const startAt = f.now - 3_600_000;
  const slot = { personSlug: "noa", displayLabel: "Noa", startAt, roleLabel: "DJ" };
  const slots = repeated ? [slot, { ...slot, startAt: startAt + 1_800_000 }] : [slot];
  const participantLinks = [{ personSlug: slot.personSlug, roleLabel: "DJ" }];
  const event = await f.t.mutation(internal.events.createCommunityEventForApiOwner, {
    ...actor, communitySlug: "concert", title: "Club night", startAt, endAt: f.now + 3_600_000,
    timezone: "UTC", slotLinks: slots, participantLinks,
  });
  const slug = event.slug;
  const list = () => f.t.query(api.eventSets.listPublic, { slug });
  const setId = (await list())!.sets[0].id;
  const [editor] = await f.as(f.noa).query(api.eventSets.forLineup, { slug });
  const recording = {
    url: "https://soundcloud.com/example-artist/example-set",
    timeline: { version: 1 as const, sampleRate: 48000 as const, frames: 48000,
      entries: [{ label: "Night Tide", start: 0, end: 48000 }] },
  };
  const stored = await f.t.run(({ db }) => db.get(db.normalizeId("eventSlots", setId)!));
  await f.as(f.noa).mutation(api.eventSets.publish, {
    eventId: event.eventId, setId: stored!._id, artistId: f.noa.id,
    expectedSlotUpdatedAt: stored!.updatedAt, expectedVersion: 0, recording,
  });
  assert.equal(editor.setId, setId);
  const detail = () => f.t.query(api.eventSets.getPublic, { slug, setId });
  const update = (slotLinks: Array<typeof slot & { selectedStreamId?: string }>, participants = participantLinks) =>
    f.t.mutation(internal.events.updateCommunityEventForApiOwner, {
      ...actor, currentSlug: slug, participantLinks: participants, slotLinks,
    });
  return { f, slots, list, detail, update, setId, recording, slug };
}

test("legacy owner replacements keep a credited set and its timeline on retry and rescheduling", async () => {
  const { f, slots, list, detail, update, setId, recording } = await soloShow();
  await update(slots);
  assert.equal((await list())!.sets[0].id, setId);
  await f.t.run(({ db }) => db.patch(f.noa.id, {
    outboundLinks: [{ type: "other", label: "Stream", source: "owner_authored", url: "vrcdn:nightshift" }],
  }));
  await update([{ ...slots[0], selectedStreamId: "nightshift" }]);
  assert.deepEqual((await detail())!.set.recordings[0].timeline, recording.timeline);
  await update([{ ...slots[0], startAt: slots[0].startAt + 600_000, displayLabel: "Noa live" }]);
  const set = (await detail())!.set;
  assert.equal(set.id, setId);
  assert.equal(set.startAt, slots[0].startAt + 600_000);
  assert.deepEqual(set.recordings[0].timeline, recording.timeline);
});

test("legacy replacements use the time for repeated artists and refuse ambiguous recording moves", async () => {
  const { slots, detail, update, recording } = await soloShow(true);
  await update([...slots].reverse());
  assert.deepEqual((await detail())!.set.recordings[0].timeline, recording.timeline);
  await assert.rejects(update(slots.map(slot => ({ ...slot, startAt: slot.startAt + 300_000 }))), /lineup/i);
  assert.deepEqual((await detail())!.set.recordings[0].timeline, recording.timeline);
});

for (const newOpener of [false, true]) {
  test(`explicit keys keep the recorded set when ${newOpener ? "a new set takes its time" : "the artist swaps slots"}`, async () => {
    const { f, slots, list, detail, setId, recording, slug } = await soloShow(true);
    const before = (await list())!;
    const openerKey = newOpener ? "new-opener" : before.sets[1].id;
    await f.t.mutation(internal.events.updateCommunityEventForApiOwner, {
      actorKind: "personal_api_token", ownerUserId: f.club.userId, currentSlug: slug,
      lineup: [
        { clientKey: openerKey, position: 0, performerLabel: "Opening", personSlug: "noa", startAt: slots[0].startAt },
        { clientKey: setId, position: 1, performerLabel: "Recorded", personSlug: "noa", startAt: slots[1].startAt },
      ],
    });
    const [opener, closer] = (await list())!.sets;
    if (!newOpener) assert.equal(opener.id, openerKey);
    assert.deepEqual(opener.recordings, []);
    assert.equal(closer.id, setId);
    assert.equal(closer.startAt, slots[1].startAt);
    assert.deepEqual((await detail())!.set.recordings[0].timeline, recording.timeline);
  });
}

test("owner edits accept public set IDs while preserving editor keys, credits and both recordings", async () => {
  const f = await fixture();
  const artists = [f.ellis, f.noa];
  for (const artist of artists) {
    await f.as(artist).mutation(api.eventSets.publish, {
      eventId: f.eventId, setId: f.duoId, artistId: artist.id, expectedSlotUpdatedAt: f.now, expectedVersion: 0,
      recording: { url: `https://soundcloud.com/${artist === f.noa ? "noa" : "ellis"}/after-hours` },
    });
  }
  const [duo, solo] = (await f.list())!.sets;
  const actor = { actorKind: "personal_api_token" as const, ownerUserId: f.club.userId, currentSlug: "night-shift" };
  const lineup = [
    { clientKey: duo.id, position: 0, performerLabel: duo.displayLabel, startAt: duo.startAt + 1000,
      performers: [{ label: "Noa", personSlug: "noa" }, { label: "Ellis", personSlug: "ellis" }] },
    { clientKey: solo.id, position: 1, performerLabel: solo.displayLabel, startAt: solo.startAt + 1000, personSlug: "solo" },
  ];
  const update = (rows: typeof lineup) => f.t.mutation(internal.events.updateCommunityEventForApiOwner, {
    ...actor, sharedLineup: true, lineup: rows,
  });
  await assert.rejects(update([lineup[0], { ...lineup[1], clientKey: "duo" }]), /unique/i);
  await update(lineup);
  const after = (await f.list())!.sets;
  assert.deepEqual(after.map(set => set.id), [duo.id, solo.id]);
  assert.deepEqual(after[0].recordings, duo.recordings);
  assert.equal(after[0].recordings.length, 2);
  assert.equal(after[0].startAt, duo.startAt + 1000);
  assert.equal(await f.t.run(async ({ db }) => (await db.get(f.duoId))?.clientKey), "duo");
});

test("deliberately removing a legacy set clears its tracklist and a later booking cannot inherit it", async () => {
  const { f, slots, list, detail, update, setId } = await soloShow();
  await update([], []);
  assert.equal(await detail(), null);
  await update(slots);
  const replacement = (await list())!.sets[0];
  assert.notEqual(replacement.id, setId);
  assert.deepEqual(replacement.recordings, []);
  assert.deepEqual(await f.t.run(({ db }) => db.query("eventSetTimelines").collect()), []);
});
