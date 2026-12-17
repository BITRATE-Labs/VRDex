import assert from "node:assert/strict";
import { test } from "node:test";
import { api, internal } from "../../convex/_generated/api";
import { fixture, slug } from "./helpers/event-sets-fixture";
import { recording } from "../../packages/api-contracts/tests/fixtures/event-sets";

async function soloShow(repeated = false) {
  const f = await fixture();
  const startAt = f.now - 3_600_000;
  const slot = { personSlug: "noa", displayLabel: "Noa", startAt, roleLabel: "DJ" };
  const slots = repeated ? [slot, { ...slot, startAt: startAt + 1_800_000 }] : [slot];
  const participantLinks = [{ personSlug: slot.personSlug, roleLabel: "DJ" }];
  const { eventId, slug } = await f.t.mutation(internal.events.createCommunityEventForApiOwner, {
    ...f.owner, communitySlug: "concert", title: "Club night", startAt, endAt: f.now + 3_600_000,
    timezone: "UTC", slotLinks: slots, participantLinks,
  });
  const sets = async () => (await f.list(slug))!.sets;
  const artist = f.as(f.noa);
  const [editor] = await artist.query(api.eventSets.forLineup, { slug });
  const { setId } = editor;
  assert.equal((await sets())[0].id, setId);
  const { timeline } = recording;
  const link = await artist.mutation(api.eventSets.publish, {
    eventId, setId, artistId: f.noa.id, expectedSlotUpdatedAt: editor.editors[0].expectedSlotUpdatedAt,
    expectedVersion: 0, recording,
  });
  const detail = () => f.detail(setId, slug);
  const checkTimeline = async () => assert.deepEqual((await detail())!.set.recordings[0].timeline, timeline);
  const update = (slotLinks: Array<typeof slot & { selectedStreamId?: string }>, participants = participantLinks) =>
    f.t.mutation(internal.events.updateCommunityEventForApiOwner, {
      ...f.owner, currentSlug: slug, participantLinks: participants, slotLinks,
    });
  return { f, slots, sets, detail, update, setId, timeline, checkTimeline, slug, link };
}

test("legacy owner replacements keep a credited set and its timeline on retry and rescheduling", async () => {
  const { f, slots, sets, detail, update, setId, timeline, checkTimeline } = await soloShow();
  await update(slots);
  assert.equal((await sets())[0].id, setId);
  await f.patch(f.noa.id, {
    outboundLinks: [{ type: "other", label: "Stream", source: "owner_authored", url: "vrcdn:nightshift" }],
  });
  await update([{ ...slots[0], selectedStreamId: "nightshift" }]);
  await checkTimeline();
  await update([{ ...slots[0], startAt: slots[0].startAt + 600_000, displayLabel: "Noa live" }]);
  const set = (await detail())!.set;
  assert.equal(set.id, setId);
  assert.equal(set.startAt, slots[0].startAt + 600_000);
  assert.deepEqual(set.recordings[0].timeline, timeline);
});

test("legacy replacements use the time for repeated artists and refuse ambiguous recording moves", async () => {
  const { f, slots, update, checkTimeline, link, slug } = await soloShow(true);
  await update([...slots].reverse());
  await checkTimeline();
  const shifted = slots.map(slot => ({ ...slot, startAt: slot.startAt + 300_000 }));
  await assert.rejects(update(shifted), /lineup/i);
  await checkTimeline();
  const manager = f.as(f.club);
  await manager.mutation(api.eventSets.remove, link);
  await assert.rejects(update(shifted), /lineup/i);
  assert.equal((await manager.query(api.eventSets.forLineup, { slug }))[0].paused[0].id, link.id);
});

for (const newOpener of [false, true]) {
  test(`explicit keys keep the recorded set when ${newOpener ? "a new set takes its time" : "the artist swaps slots"}`, async () => {
    const { f, slots, sets, setId, checkTimeline, slug } = await soloShow(true);
    const before = await sets();
    const openerKey = newOpener ? "new-opener" : before[1].id;
    await f.t.mutation(internal.events.updateCommunityEventForApiOwner, {
      ...f.owner, currentSlug: slug,
      lineup: [
        { clientKey: openerKey, position: 0, performerLabel: "Opening", personSlug: "noa", startAt: slots[0].startAt },
        { clientKey: setId, position: 1, performerLabel: "Recorded", personSlug: "noa", startAt: slots[1].startAt },
      ],
    });
    const [opener, closer] = await sets();
    if (!newOpener) assert.equal(opener.id, openerKey);
    assert.deepEqual(opener.recordings, []);
    assert.equal(closer.id, setId);
    assert.equal(closer.startAt, slots[1].startAt);
    await checkTimeline();
  });
}

test("owner edits accept public set IDs while preserving editor keys, credits and both recordings", async () => {
  const f = await fixture();
  for (const artist of [f.ellis, f.noa]) {
    await f.as(artist).mutation(api.eventSets.publish, {
      ...f.duoCredit(artist),
      recording: { url: `https://soundcloud.com/${artist === f.noa ? "noa" : "ellis"}/after-hours` },
    });
  }
  const [duo, solo] = (await f.list())!.sets;
  const lineup = [
    { clientKey: duo.id, position: 0, performerLabel: duo.displayLabel, startAt: duo.startAt + 1000,
      performers: [{ label: "Noa", personSlug: "noa" }, { label: "Ellis", personSlug: "ellis" }] },
    { clientKey: solo.id, position: 1, performerLabel: solo.displayLabel, startAt: solo.startAt + 1000, personSlug: "solo" },
  ];
  const update = (rows: typeof lineup) => f.t.mutation(internal.events.updateCommunityEventForApiOwner, {
    ...f.owner, currentSlug: slug, sharedLineup: true, lineup: rows,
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
  const { f, slots, sets, detail, update, setId } = await soloShow();
  await update([], []);
  assert.equal(await detail(), null);
  await update(slots);
  const replacement = (await sets())[0];
  assert.notEqual(replacement.id, setId);
  assert.deepEqual(replacement.recordings, []);
  assert.deepEqual(await f.timelines(), []);
});
