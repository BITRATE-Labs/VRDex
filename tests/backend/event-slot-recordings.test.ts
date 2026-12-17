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
  return { f, slots, list, detail, update, setId, recording };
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
