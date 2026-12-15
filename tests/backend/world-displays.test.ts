import assert from "node:assert/strict";
import { it } from "node:test";
import { api, internal } from "../../convex/_generated/api";
import { displayFixture } from "./_worldDisplayFixture";

it("exposes display management only to connected managers without enabling calendar connectors", async () => {
  const f = await displayFixture();
  const workspace = (user: string) => f.as(user).query(api.clubStaff.getWorkspace, { communitySlug: "club" });
  assert.equal((await workspace("owner"))?.worldDisplaysEnabled, undefined);
  await f.approve();
  for (const user of ["owner", "integrator"]) {
    const data = await workspace(user);
    assert.equal(data?.worldDisplaysEnabled, true);
    assert.equal(data?.eventConnectorsEnabled, false);
  }
  assert.equal((await workspace("event-staff"))?.worldDisplaysEnabled, undefined);
  await f.t.run(ctx => ctx.db.delete(f.integratorGrant));
  assert.equal((await workspace("integrator"))?.worldDisplaysEnabled, undefined);
});

it("keeps date-only schedules honest, skips oversized sets and honours the date-only flag", async () => {
  const f = await displayFixture();
  await f.approve();
  const start = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  await f.t.run(async ({ db }) => {
    await db.patch(f.laterId, { startAt: undefined, endAt: undefined, scheduleKind: "date_only",
      eventDate: start, sortAt: Date.parse(start) });
    const slot = (await db.get(f.slotId))!;
    for (let i = 2; i <= 64; i++) {
      await db.insert("eventSlots", {
        eventId: f.eventId, roleLabel: "DJ", sourceType: "community", sourceLabel: "Local",
        confidence: 1, startAt: slot.startAt + i * 1000, updatedAt: Date.now(),
        reviewState: "confirmed", position: i + 1, displayLabel: "Set " + (i + 1),
      });
    }
  });
  const events = (await f.read())!.events;
  assert.deepEqual(events.map(e => e.slug), ["dawn"]);
  assert.deepEqual(events[0], {
    id: f.laterId, slug: "dawn", communitySlug: "club", communityName: "Club", title: "Dawn",
    scheduleKind: "date_only", eventDate: start, status: "scheduled", lineup: [],
  });
  process.env.EVENT_DATE_ONLY_ENABLED = "false";
  try {
    assert.equal(await f.read(), null);
  } finally {
    process.env.EVENT_DATE_ONLY_ENABLED = "true";
  }
});

it("requires venue approval independently of club authority and reserves disconnected slots and codes", async () => {
  const f = await displayFixture();
  assert.deepEqual(await f.edit(), []);
  assert.equal(await f.read(), null);
  await f.approve();
  const data = { ...f.binding, grants: [], expectedVersion: 1 };
  const configure = (input: typeof data) => f.t.mutation(internal.worldDisplays.configure, input);
  await assert.rejects(configure({ ...data, code: "RENAMED" }), /reserved/);
  await assert.rejects(configure({ ...data, slot: 9 }), /Invalid/);
  await assert.rejects(configure({ ...data, expectedCommunitySlug: "other" }), /Public community/);
  const [channel] = await f.edit();
  await configure({ ...data, enabled: false, mirrorApproved: false });
  assert.deepEqual(await f.edit(), []);
  assert.equal(await f.read(), null);
  assert.deepEqual(await f.t.query(api.worldDisplays.publicSlots, {display: data.display, mirror: false}), []);
  await assert.rejects(f.as("owner").mutation(api.worldDisplays.save, {
    channelId: channel.id, expectedVersion: 2, prints: channel.prints, lineups: true, shareOnPages: false,
  }), /unavailable/);
  await assert.rejects(configure({ ...data, slot: 2, expectedVersion: 0 }), /reserved/);
});

it("keeps an existing direct schedule off Pages until a club opts in to an approved mirror", async () => {
  const f = await displayFixture();
  const config = { ...f.binding, grants: [], expectedVersion: 0, mirrorApproved: false };
  const configure = (input: typeof config) => f.t.mutation(internal.worldDisplays.configure, input);
  await assert.rejects(configure(config), /Pages requires/);
  await configure({ ...config, initialPages: false });
  const [c] = await f.edit();
  const save = (expectedVersion: number, lineups: boolean, shareOnPages: boolean) =>
    f.as("integrator").mutation(api.worldDisplays.save, {
      channelId: c.id, prints: c.prints, expectedVersion, lineups, shareOnPages,
    });
  await assert.rejects(save(1, true, true), /Pages requires/);
  await configure({ ...config, expectedVersion: 1, mirrorApproved: true });
  assert.ok(await f.read());
  assert.equal(await f.read(true), null);
  assert.equal((await f.edit())[0].shareOnPages, false);
  assert.deepEqual(await f.t.query(api.worldDisplays.publicSlots, { display: config.display, mirror: true }), []);
  await assert.rejects(save(2, false, true), /Pages requires/);
  assert.equal((await save(2, true, true)).saved, true);
  assert.ok(await f.read(true));
  await configure({ ...config, expectedVersion: 3 });
  assert.equal(await f.read(true), null);
  await configure({ ...config, expectedVersion: 4, mirrorApproved: true });
  assert.equal(await f.read(true), null);
  assert.ok(await f.read());
  assert.equal((await save(5, true, true)).saved, true);
  assert.equal((await save(6, true, false)).saved, true);
  assert.ok(await f.read());
  assert.equal(await f.read(true), null);
});

it("saves through current integration authority with optimistic concurrency, audit and no event writes", async () => {
  const f = await displayFixture();
  await f.approve();
  const [c] = await f.edit("integrator");
  const args = { channelId: c.id, prints: c.prints, lineups: false, shareOnPages: false, expectedVersion: c.version };
  for (const subject of ["outsider", "event-staff", "admin"]) {
    await assert.rejects(f.edit(subject), /access/);
    await assert.rejects(f.as(subject).mutation(api.worldDisplays.save, args), /access/);
  }
  await assert.rejects(f.t.mutation(api.worldDisplays.save, args), /access/);
  const original = await f.t.run(ctx => ctx.db.get(f.eventId));
  assert.deepEqual(await f.as("integrator").mutation(api.worldDisplays.save, args), { saved: true, version: 2 });
  assert.deepEqual(await f.as("owner").mutation(api.worldDisplays.save, args), { saved: false });
  assert.equal(await f.read(), null);
  assert.equal(await f.read(true), null);
  await f.t.run(ctx => ctx.db.delete(f.integratorGrant));
  await assert.rejects(f.as("integrator").mutation(api.worldDisplays.save, { ...args, expectedVersion: 2 }), /access/);
  const actions = await f.t.run(ctx => ctx.db.query("communityActionLog").collect());
  assert.deepEqual(actions.map(a => a.action), ["world_display_updated"]);
  assert.deepEqual(await f.t.run(ctx => ctx.db.get(f.eventId)), original);
});

it("uses published confirmed billing, refreshes edits in place and excludes drafts, removals and suppressed clubs", async () => {
  const f = await displayFixture();
  await f.approve();
  const start = (await f.read())!;
  assert.deepEqual(start.events.map(e => e.id), [f.eventId, f.laterId]);
  assert.deepEqual(start.events[0].lineup.map(s => s.displayLabel), ["Violet b2b Cyan", "Amber"]);
  assert.doesNotMatch(JSON.stringify(start), /Internal cue|Private source|Hidden|performers|broadcast/i);
  await f.t.run(async ({ db }) => {
    await db.patch(f.slotId, { displayLabel: "New pairing" });
    await db.patch(f.laterId, { publicationState: "draft_private" });
  });
  assert.equal((await f.read(true))?.events[0]?.lineup[0]?.displayLabel, "New pairing");
  assert.equal((await f.read())?.events.length, 1);
  await f.t.run(({ db }) => db.patch(f.eventId, { moderationRemovedAt: Date.now() }));
  assert.equal(await f.read(), null);
  await f.t.run(async ({ db }) => {
    await db.patch(f.eventId, { moderationRemovedAt: undefined, eventStatus: "cancelled" });
  });
  assert.equal(await f.read(), null);
  await f.t.run(async ({ db }) => {
    await db.patch(f.eventId, { eventStatus: "scheduled" });
    await db.patch(f.communityProfileId, { publicSurfacingState: "suppressed" });
  });
  assert.equal(await f.read(true), null);
});

it("requires a separately granted current poster and strips all originals from mirrored and withdrawn records", async () => {
  const f = await displayFixture();
  const p = await f.addPoster(f.eventId, "a".repeat(64), 400, 600);
  const other = await f.addPoster(f.laterId, "b".repeat(64), 600, 400);
  await assert.rejects(f.approve(0, [{ ...p, sha256: other.sha256 }]), /Unavailable/);
  await f.approve(0, [p]);
  const [channel] = await f.edit();
  const save = (prints: typeof channel.prints) => f.as("owner").mutation(api.worldDisplays.save, {
    channelId: channel.id, expectedVersion: channel.version, prints, lineups: true, shareOnPages: true,
  });
  await assert.rejects(save([p.artworkId]), /count/);
  await assert.rejects(save([other.artworkId, ...channel.prints.slice(1)]), /Unavailable/);
  assert.equal((await save([p.artworkId, ...channel.prints.slice(1)])).saved, true);
  assert.equal((await f.read())?.prints[0]?.artworkId, p.artworkId);
  assert.ok((await f.read(true))?.prints.every(x => x === null));
  await f.t.run(({ db }) => db.patch(f.eventId, { posterImageUrl: "https://example.org/different.webp" }));
  assert.equal((await f.read())?.prints[0], null);
  assert.equal((await f.edit())[0].assets.length, 0);
  await f.approve(2, []);
  assert.equal((await f.edit())[0].prints[0], null);
});
