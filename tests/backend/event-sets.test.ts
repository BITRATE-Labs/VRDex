import assert from "node:assert/strict";
import { test } from "node:test";
import { api } from "../../convex/_generated/api";
import { PublicEventSetsSchema, PublicEventSetSchema } from "../../packages/api-contracts/src/event-sets";
import { clerkTestIdentity } from "./_clerkTestIdentity";
import { fixture, slug, nowPlaying, hiddenInput, ref } from "./helpers/event-sets-fixture";

test("B2B stays a single confirmed set while the next DJ is scheduled", async () => {
  const f = await fixture();
  const value = PublicEventSetsSchema.parse(await f.list());
  const detail = PublicEventSetSchema.parse(await f.detail());
  assert.equal(value.sets.length, 2);
  assert.equal(value.sets[0].id, f.duoId);
  assert.deepEqual(value.sets[0], detail.set);
  assert.deepEqual(detail.set.artists.map(p => p.profile?.id), [f.noa.id, f.ellis.id]);
  assert.equal(detail.set.endAt, f.now - 15_000);
  assert.equal(value.sets[1].endAt, undefined);
  assert.deepEqual(value.onAir, {
    observedAt: f.now - 1000, expiresAt: f.now + 14_000, setId: f.duoId,
    playbackLinks: [{ type: "watch", presentation: "open", label: "Program", url: nowPlaying }],
  });
  assert.equal(await f.detail("invalid"), null);
  for (const secret of [hiddenInput, "Internal feed", "Private", "Unscheduled", ref, f.sessionId, f.sourceId, f.outputId])
    assert.equal(JSON.stringify(value).includes(secret), false);
  await f.t.run(({ db }) => db.patch(f.duoId, { position: 1, startAt: f.now + 90_000 }));
  assert.equal((await f.detail())?.set.id, f.duoId);
  assert.equal((await f.detail())?.set.startAt, f.now + 90_000);
});

test("program and event keep each selected VRCDN platform without guessing a second destination", async () => {
  const f = await fixture();
  const pc = { platform: "pc" as const, label: "PC", url: "rtspt://stream.vrcdn.live/live/fixture_show" };
  const quest = { platform: "standalone" as const, label: "Quest", url: "https://stream.vrcdn.live/live/fixture_show.live.ts" };
  const browser = { platform: "browser" as const, label: "Playback", url: quest.url };
  for (const targets of [[pc], [quest], [pc, quest], [quest, pc], [browser, pc, quest]]) {
    await f.t.run(async ({ db }) => {
      await db.patch(f.outputId, { playbackLinks: targets });
      await db.patch(f.programId, { publicLinks: targets });
    });
    const expected = targets.map(link => link.platform === "browser"
      ? { label: "Program", presentation: "open", type: "watch", url: quest.url }
      : { label: link.label, presentation: "copy", type: "vrcdn", url: link.url });
    const event = await f.t.query(api.events.getPublicBySlug, { slug });
    assert.deepEqual(event?.mediaLinks, expected);
    assert.deepEqual(PublicEventSetsSchema.parse(await f.list()).onAir?.playbackLinks, expected);
  }
});

test("a set identifies the artist without copying a picture past a visibility change", async () => {
  const f = await fixture();
  const getArtist = () => f.t.query(api.profiles.getPublicBySlug, { slug: "noa", profileType: "person" });
  const avatarImageUrl = "https://example.test/noa.png";
  await f.t.run(({ db }) => db.patch(f.noa.id, { avatarImageUrl }));
  const person = await getArtist();
  const initial = PublicEventSetSchema.parse(await f.detail());
  assert.ok(person);
  assert.equal(person.id, initial.set.artists[0].profile?.id);
  assert.equal(person.avatarImageUrl, avatarImageUrl);
  assert.ok(!JSON.stringify(initial).includes(avatarImageUrl));
  await f.t.run(({ db }) => db.patch(f.noa.id, { fieldVisibility: { avatarImageUrl: "private" } }));
  const hidden = await getArtist();
  assert.equal(hidden?.id, person.id);
  assert.ok(!JSON.stringify(hidden).includes(avatarImageUrl));
  assert.deepEqual(PublicEventSetSchema.parse(await f.detail()), initial);
});

test("only current public artists and confirmed rows can be resolved, including a B2B", async () => {
  const f = await fixture();
  await f.t.run(({ db }) => db.patch(f.ellis.id, { publicSurfacingState: "opted_out" }));
  const duo = (await f.detail())!.set;
  assert.deepEqual(duo.artists[1], { label: "Ellis" });
  assert.equal(JSON.stringify(duo).includes(f.ellis.id), false);
  await f.t.run(({ db }) => db.patch(f.duoId, { reviewState: "disputed" }));
  assert.equal(await f.detail(), null);
  assert.equal((await f.list())?.onAir, undefined);
  await f.t.run(({ db }) => db.patch(f.club.id, { publicSurfacingState: "opted_out" }));
  assert.equal(await f.list(), null);
  assert.equal(await f.detail(f.soloId), null);
});

test("date-only events and unscheduled credits cannot expose a set or inherit a stale program", async () => {
  const f = await fixture();
  await f.t.run(({ db }) => db.patch(f.eventId, {
    scheduleKind: "date_only", eventDate: "2026-12-16", startAt: undefined, endAt: undefined,
  }));
  assert.deepEqual((await f.list())?.sets, []);
  assert.equal((await f.list())?.onAir, undefined);
  assert.equal(await f.detail(), null);
  assert.equal(await f.t.query(api.eventSets.listPublic, { slug: "wrong" }), null);
  assert.equal(await f.t.query(api.eventSets.getPublic, { slug: "wrong", setId: f.duoId }), null);
});

test("a newer slot edit cannot inherit a previous observation", async () => {
  const f = await fixture();
  assert.equal((await f.list())?.onAir?.setId, f.duoId);
  await f.t.run(({ db }) => db.patch(f.duoId, { updatedAt: f.now + 1 }));
  assert.equal((await f.list())?.onAir, undefined);
  assert.equal((await f.list())?.sets.length, 2);
});

test("unpublished, cancelled, discarded and moderated events disclose no sets", async () => {
  const f = await fixture();
  assert.ok(await f.list());
  for (const patch of [{ publicationState: "draft_private" as const }, { eventStatus: "cancelled" as const },
    { moderationRemovedAt: f.now }, { draftDiscardedAt: f.now }]) {
    await f.t.run(({ db }) => db.patch(f.eventId, { publicationState: "published", eventStatus: "scheduled", moderationRemovedAt: undefined, ...patch }));
    assert.equal(await f.list(), null);
    assert.equal(await f.detail(), null);
  }
});

test("the event page only labels the program if its Watch target matches", async () => {
  const f = await fixture();
  const current = () => f.t.query(api.eventSets.publicOnAir, { slug });
  const select = (url: string) => f.t.run(({ db }) => db.patch(f.eventId, {
    mediaLinks: [{ type: "watch", label: "Watch", url, presentation: "open" }],
  }));
  await select("https://www.twitch.tv/other-event");
  assert.equal(await current(), null);
  assert.equal((await f.list())?.onAir?.setId, f.duoId);
  await select(nowPlaying);
  assert.equal((await current())?.setId, f.duoId);
});

test("the lineup subscription returns only public identity and the server's evidence window", async () => {
  const f = await fixture();
  const current = () => f.t.query(api.eventSets.publicOnAir, { slug });
  assert.equal(await f.t.query(api.eventSets.publicOnAir, { slug: "wrong" }), null);
  assert.deepEqual(await current(), {
    eventId: f.eventId, setId: f.duoId, observedAt: f.now - 1_000, expiresAt: f.now + 14_000,
  });
  await f.t.run(({ db }) => db.patch(f.sessionId, { outputHealthObservedAt: f.now - 15_000 }));
  assert.equal(await current(), null);
  await f.t.run(({ db }) => db.patch(f.sessionId, { outputHealthObservedAt: f.now }));
  await f.t.run(({ db }) => db.patch(f.eventId, { watchMode: "performer_sequence" }));
  assert.equal(await current(), null);
  await f.t.run(({ db }) => db.patch(f.eventId, { watchMode: "event_stream" }));
  assert.equal((await current())?.setId, f.duoId);
  await f.t.run(({ db }) => db.patch(f.club.id, { publicSurfacingState: "opted_out" }));
  assert.equal(await current(), null);
});

test("a replacement on the same public channel waits for its own observed revision", async () => {
  const { broadcastInputPublicUrl } = await import("../../convex/_eventBroadcastSources");
  const f = await fixture();
  const current = () => f.t.query(api.eventSets.publicOnAir, { slug });
  const input = { kind: "vrcdn" as const, streamId: "showdemo" };
  await f.t.run(async ({ db }) => {
    for (const profileId of [f.noa.id, f.solo.id]) {
      await db.patch(profileId, { outboundLinks: [
        { source: "owner_authored", type: "vrcdn", label: "VRCDN", url: "vrcdn:showdemo" },
      ] });
    }
    await db.patch(f.sourceId, { key: "slot-" + f.duoId, profileProjection: true, projectionAvailable: true,
      sourceProfileId: f.noa.id, input, publicUrl: broadcastInputPublicUrl(input) });
  });
  assert.equal((await current())?.setId, f.duoId);
  // Playback can continue on an old projection, but it cannot prove an artist.
  await f.t.run(({ db }) => db.patch(f.sourceId, { sourceProfileId: undefined }));
  assert.equal(await current(), null);
  await f.t.run(({ db }) => db.patch(f.sourceId, { sourceProfileId: f.noa.id }));
  // A new observation can arrive for the old source just after the roster changes.
  await f.t.run(({ db }) => db.patch(f.duoId, {
    personProfileId: f.solo.id, displayLabel: "Solo b2b Ellis", updatedAt: f.now - 500,
    performers: [{ label: "Solo", personProfileId: f.solo.id }, { label: "Ellis", personProfileId: f.ellis.id }],
  }));
  assert.equal(await current(), null);
  assert.equal((await f.list())?.onAir, undefined);
  await f.t.run(({ db }) => db.patch(f.sourceId, { sourceProfileId: f.solo.id, revision: 2 }));
  assert.equal(await current(), null);
  await f.t.run(({ db }) => db.patch(f.sessionId, { observedSourceRevision: 2 }));
  assert.equal((await current())?.setId, f.duoId);
});

test("a prepared next feed needs a new rendered frame before its set can replace the B2B", async () => {
  const { coherentEvidence, writeControlObservation } = await import("../../convex/_eventBroadcastControl");
  const f = await fixture();
  const current = () => f.t.query(api.eventSets.publicOnAir, { slug });
  const next = await f.t.run(async ({ db }) => {
    await db.patch(f.sessionId, { committedIntent: { kind: "automatic" }, intentSequence: 1 });
    const sourceId = await db.insert("eventMediaSources", {
      eventId: f.eventId, programId: f.programId, eventSlotId: f.soloId, key: "override-" + f.soloId,
      position: 1, type: "vrcdn_link", purpose: "program", state: "ready", revision: 1, label: "Next",
      input: { kind: "vrcdn", streamId: "next_fixture" }, createdAt: f.now, updatedAt: f.now,
    });
    const ready = { intentSequence: 1, outputId: f.outputId, sourceId, slotKey: f.soloId, sourceRevision: 1, state: "live" };
    const session = (await db.get(f.sessionId))!;
    assert.equal(await coherentEvidence(db, session, { ...ready, outputMs: session.observedOutputMs }), false);
    return ready;
  });
  assert.equal((await current())?.setId, f.duoId);
  assert.equal((await f.list())?.onAir?.setId, f.duoId);
  await f.t.run(async ({ db }) => {
    const session = (await db.get(f.sessionId))!;
    const live = { ...next, outputMs: 45_000 };
    assert.ok(await coherentEvidence(db, session, live));
    await writeControlObservation(db, session, live);
  });
  const after = PublicEventSetsSchema.parse(await f.list());
  const billed = after.sets.find(set => set.id === after.onAir?.setId);
  assert.equal(billed?.id, f.soloId);
  assert.equal((await current())?.setId, f.soloId);
  assert.deepEqual(billed.artists.map(artist => artist.profile?.id), [f.solo.id]);
  assert.ok(!JSON.stringify(after).includes("next_fixture"));
  await f.t.run(async ({ db }) => {
    const session = (await db.get(f.sessionId))!;
    const slate = { intentSequence: 1, outputId: f.outputId, outputMs: 48_000, state: "fallback" };
    assert.ok(await coherentEvidence(db, session, slate));
    await writeControlObservation(db, session, slate);
  });
  assert.equal(await current(), null);
  assert.equal((await f.list())?.onAir, undefined);
});

test("on-air expires independently of the schedule, source and worker lease", async () => {
  const f = await fixture();
  const patch = async (delta: Record<string, unknown>) => {
    await f.t.run(({ db }) => db.patch(f.sessionId, delta));
    return (await f.list())?.onAir;
  };
  assert.equal((await patch({ leaseExpiresAt: f.now + 7_000 }))?.expiresAt, f.now + 7_000);
  const before = await f.t.run(({ db }) => db.get(f.sessionId));
  for (const delta of [
    { programObservedAt: f.now - 15_000 }, { outputHealthObservedAt: f.now - 15_000 },
    { programObservedAt: f.now + 60_000 }, { leaseExpiresAt: f.now - 1 },
    { status: "hold" }, { status: "ended" }, { stopRequestedAt: f.now }, { observedSlotKey: f.soloId },
    { observedSourceRevision: 2 }, { observedOutputMs: 0 }, { outputHealth: [] },
    { outputHealth: [{ ...f.health, publishing: false }] },
    { outputHealth: [{ ...f.health, status: "reconnecting" }] }, { outputHealth: [f.health, f.health] },
  ]) {
    assert.equal(await patch(delta), undefined, JSON.stringify(delta));
    await patch(Object.fromEntries(Object.keys(delta).map(key => [key, before![key as keyof typeof before]])));
  }
  assert.equal((await f.list())?.onAir?.setId, f.duoId);
  await f.t.run(({ db }) => db.patch(f.sourceId, { state: "disabled" }));
  assert.equal((await f.list())?.onAir, undefined);
});

test("a watch opt-out, closed window or withdrawn output beats even fresh successful evidence", async () => {
  const f = await fixture();
  assert.ok((await f.list())?.onAir);
  await f.t.run(({ db }) => db.patch(f.eventId, { watchSurfaceEnabled: false }));
  assert.equal((await f.list())?.onAir, undefined);
  await f.t.run(({ db }) => db.patch(f.eventId, { watchSurfaceEnabled: true, endAt: f.now - 1 }));
  assert.equal((await f.list())?.onAir, undefined);
  await f.t.run(({ db }) => db.patch(f.eventId, { endAt: f.now + 60_000 }));
  assert.ok((await f.list())?.onAir);
  process.env.VRDEX_VRCDN_OUTPUT_ACCOUNTS_JSON = "[]";
  assert.equal((await f.list())?.onAir, undefined);
});

type Fixture = Awaited<ReturnType<typeof fixture>>;
const recording = {
  url: "https://soundcloud.com/example-artist/example-set",
  timeline: {
    version: 1 as const, sampleRate: 48000 as const, frames: 3177931,
    entries: [{ label: "Night Tide", start: 0, end: 3177931 },
      { label: "Signal Blue", start: 2118621, end: 2648276 },
      { label: "Signal Blue", start: 2913103, end: 3177931 }],
  },
};
function publication(f: Fixture, performer = f.noa) {
  return { eventId: f.eventId, setId: f.duoId, artistId: performer.id, expectedSlotUpdatedAt: f.now, expectedVersion: 0, recording };
}

test("separate B2B recording clocks, read-on-open timelines, retry and withdrawal", async () => {
  const f = await fixture();
  const artist = f.as(f.noa);
  const partner = f.as(f.ellis);
  const edits = await artist.query(api.eventSets.forLineup, { slug });
  assert.deepEqual(edits.map(row => row.setId), [f.duoId]);
  assert.deepEqual(edits[0].editors.map(credit => credit.artistId), [f.noa.id]);
  const one = await artist.mutation(api.eventSets.publish, publication(f));
  assert.equal(one.version, 1);
  assert.deepEqual(await artist.mutation(api.eventSets.publish, publication(f)), one);
  const two = await partner.mutation(api.eventSets.publish, { ...publication(f, f.ellis),
    recording: { url: "https://www.mixcloud.com/ellis/set/", timeline: { ...recording.timeline, frames: 48000,
      entries: [{ label: "Other clock", start: 32000, end: 48000 }] } } });
  const guest = await f.t.query(api.eventSets.forLineup, { slug });
  assert.equal(guest.length, 1);
  assert.deepEqual(guest[0].editors, []);
  assert.ok(guest[0].recordings.every(item => !item.remove));
  const summary = PublicEventSetsSchema.parse(await f.list());
  assert.equal(summary.sets[0].recordings.length, 2);
  assert.equal(summary.sets[1].recordings.length, 0);
  assert.equal(JSON.stringify(summary).includes("Night Tide"), false);
  const set = PublicEventSetSchema.parse(await f.detail()).set;
  assert.deepEqual(set.recordings.find(item => item.artistId === f.noa.id)?.timeline, recording.timeline);
  assert.equal(set.recordings.find(item => item.id === two.id)?.timeline?.frames, 48000);
  for (const secret of [f.noa.userId, f.noa.subject, f.noa.ownershipId, "versionToken", "billing", "timelineId"])
    assert.equal(JSON.stringify(set).includes(secret), false);
  await assert.rejects(partner.mutation(api.eventSets.remove, one), /Recording unavailable/);
  await artist.mutation(api.eventSets.remove, one);
  await artist.mutation(api.eventSets.remove, one);
  await assert.rejects(artist.mutation(api.eventSets.publish, publication(f)), /Recording changed/);
  assert.deepEqual((await f.detail())?.set.recordings.map(r => r.id), [two.id]);
  assert.equal((await f.t.run(({ db }) => db.query("eventSetTimelines").collect())).length, 1);
  const admin = f.as(f.club);
  const adminRows = await admin.query(api.eventSets.forLineup, { slug });
  assert.deepEqual(adminRows[0].recordings[0].remove, two);
  await admin.mutation(api.eventSets.remove, two);
  assert.deepEqual((await f.detail())?.set.recordings, []);
  assert.equal((await f.t.run(({ db }) => db.query("eventSetTimelines").collect())).length, 0);
  assert.equal((await f.t.run(({ db }) => db.query("communityActionLog").unique()))?.action, "set_recording_removed");
});

test("an owner without a currently verified email can withdraw only their own recording and cannot edit", async () => {
  const f = await fixture();
  const first = await f.as(f.noa).mutation(api.eventSets.publish, publication(f));
  const second = await f.as(f.ellis).mutation(api.eventSets.publish, publication(f, f.ellis));
  const owner = f.t.withIdentity({ ...clerkTestIdentity(f.noa.subject), emailVerified: false });
  const rows = await owner.query(api.eventSets.forLineup, { slug });
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].editors, []);
  assert.deepEqual(rows[0].recordings.find(item => item.id === first.id)?.remove, first);
  assert.equal(rows[0].recordings.find(item => item.id === second.id)?.remove, undefined);
  await assert.rejects(owner.mutation(api.eventSets.publish, {
    ...publication(f), expectedVersion: first.version, recording: { url: "https://archive.org/details/another" },
  }), /verified email/);
  await assert.rejects(owner.mutation(api.eventSets.remove, second), /Recording unavailable/);
  await owner.mutation(api.eventSets.remove, first);
  assert.deepEqual((await f.detail())?.set.recordings.map(item => item.id), [second.id]);
  assert.equal((await f.t.run(({ db }) => db.query("eventSetTimelines").collect())).length, 1);
});

test("identity, ownership, lineup and recording version each gate edits", async () => {
  const f = await fixture();
  const actor = f.as(f.noa);
  const args = publication(f);
  await assert.rejects(f.t.mutation(api.eventSets.publish, args));
  await assert.rejects(f.t.withIdentity({ ...clerkTestIdentity(f.noa.subject), emailVerified: false })
    .mutation(api.eventSets.publish, args), /verified email/);
  for (const other of [f.club, f.ellis, f.solo])
    await assert.rejects(f.as(other).mutation(api.eventSets.publish, args), /ownership/);
  await assert.rejects(actor.mutation(api.eventSets.publish, { ...args, setId: f.soloId }), /Set unavailable/);
  await assert.rejects(actor.mutation(api.eventSets.publish, { ...args, expectedSlotUpdatedAt: f.now - 1 }), /Set unavailable/);
  for (const bad of [{ url: "https://soundcloud.com/dj/mix/s-private" },
    { ...recording, timeline: { ...recording.timeline, frames: 1 } },
    { ...recording, timeline: { ...recording.timeline, replay: "private" } }]) {
    await assert.rejects(actor.mutation(api.eventSets.publish, { ...args, recording: bad }));
  }
  const first = await actor.mutation(api.eventSets.publish, args);
  const update = { ...args, recording: { url: "https://archive.org/details/example-set" } };
  await assert.rejects(actor.mutation(api.eventSets.publish, update), /Recording changed/);
  const newest = await actor.mutation(api.eventSets.publish, { ...update, expectedVersion: 1 });
  assert.equal(newest.id, first.id);
  assert.equal(newest.version, 2);
  await assert.rejects(actor.mutation(api.eventSets.remove, first), /Recording changed/);
  assert.equal((await f.detail())?.set.recordings[0]?.timeline, undefined);
  assert.equal((await f.t.run(({ db }) => db.query("eventSetTimelines").collect())).length, 0);
  await f.t.run(({ db }) => db.patch(f.noa.id, { publicSurfacingState: "opted_out" }));
  assert.deepEqual((await f.detail())?.set.recordings, []);
  await assert.rejects(actor.mutation(api.eventSets.publish, args), /ownership/);
  await f.t.run(async ({ db }) => {
    await db.patch(f.noa.id, { publicSurfacingState: "public" });
    await db.patch(f.noa.ownershipId, { state: "revoked", revokedAt: Date.now() });
    await db.insert("profileOwners", { profileId: f.noa.id, userId: f.solo.userId, roleKey: "owner",
      state: "active", updatedAt: Date.now(), grantedAt: Date.now() });
  });
  assert.deepEqual((await f.detail())?.set.recordings, []);
  await assert.rejects(actor.mutation(api.eventSets.publish, args), /ownership/);
  await actor.mutation(api.eventSets.remove, newest);
});

test("a real schedule move preserves the link, recasting and then restoring the artists cannot restore it", async () => {
  const f = await fixture();
  const { replaceEventLineup } = await import("../../convex/_eventLineup");
  const write = async (partner: string) => f.t.run(async ({ db }) => {
    const event = (await db.get(f.eventId))!;
    await replaceEventLineup(db, event, [{
      clientKey: "duo", position: 0, startAt: f.now - 900_000, endAt: f.now + 300_000,
      performerLabel: "Noa b2b " + partner, roleLabel: "DJ", feedPersonSlug: "noa",
      performers: [{ label: partner, personSlug: partner.toLowerCase() }, { label: "Noa", personSlug: "noa" }],
    }], Date.now(), { sharedLineup: true });
  });
  const original = await f.as(f.noa).mutation(api.eventSets.publish, publication(f));
  await write("Ellis");
  assert.equal((await f.detail())!.set.startAt, f.now - 900_000);
  assert.equal((await f.detail())!.set.recordings[0].id, original.id);
  await write("Solo");
  assert.deepEqual((await f.detail())!.set.recordings, []);
  await write("Ellis");
  assert.deepEqual((await f.detail())!.set.recordings, []);
  assert.equal((await f.t.run(({ db }) => db.query("eventSetTimelines").collect())).length, 0);
});
