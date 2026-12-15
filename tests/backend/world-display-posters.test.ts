import assert from "node:assert/strict";
import { it } from "node:test";
import { api, internal } from "../../convex/_generated/api";
import { displayFixture } from "./_worldDisplayFixture";

async function setup() {
  const f = await displayFixture();
  await f.approve();
  const [channel] = await f.edit();
  const args = { channelId: channel.id, expectedVersion: 1 };
  const list = (user = "owner") => f.as(user).query(api.worldDisplayPosters.events, {
    channelId: channel.id, paginationOpts: { cursor: null, numItems: 12 },
  });
  const start = (subject: string, event?: { id: typeof f.eventId; url: string }) =>
    f.as(subject).mutation(api.worldDisplayPosters.reserve, { ...args, event });
  const ready = (posterId: Awaited<ReturnType<typeof start>>["posterId"]) =>
    f.t.mutation(internal.worldDisplayPosters.complete, { posterId, width: 470, height: 570, sha256: "b".repeat(64) });
  const save = (user: string, expectedVersion: number, prints: typeof channel.prints, posters = false, lineups = true) =>
    f.as(user).mutation(api.worldDisplays.save, { channelId: channel.id, expectedVersion, prints,
      lineups, shareOnPages: lineups, sharePostersOnPages: posters });
  return { ...f, args, channel, start, ready, save, list };
}

it("keeps staged uploads private and checks current authority, channel and edit version at save", async () => {
  const f = await setup();
  const { channel, start, ready, save } = f;
  for (const subject of ["outsider", "event-staff"]) {
    await assert.rejects(start(subject));
    await assert.rejects(f.list(subject));
  }
  const { posterId } = await start("integrator");
  const preview = (subject: string) => f.as(subject).query(api.worldDisplayPosters.preview, { posterId });
  const prints = [...channel.prints];
  prints[0] = posterId;
  await assert.rejects(save("integrator", 1, prints), /Unavailable poster/);
  await ready(posterId);
  await assert.rejects(ready(posterId));
  assert.ok(await preview("integrator"));
  assert.equal(await preview("owner"), null);
  assert.deepEqual((await f.edit())[0].assets, []);
  assert.ok(!(await f.read())?.prints.some(Boolean));
  await assert.rejects(save("owner", 1, prints), /Unavailable poster/);
  await f.t.mutation(internal.worldDisplays.configure, { ...f.binding, display: "second", grants: [], expectedVersion: 0 });
  const another = (await f.edit()).find(c => c.display === "second")!;
  await assert.rejects(f.as("integrator").mutation(api.worldDisplays.save,
    { ...f.args, channelId: another.id, prints, lineups: false, shareOnPages: false }), /Unavailable poster/);
  await f.t.run(ctx => ctx.db.delete(f.integratorGrant));
  await assert.rejects(save("integrator", 1, prints));
  await assert.rejects(preview("integrator"));
  assert.deepEqual(await save("owner", 1, channel.prints), { saved: true, version: 2 });
  assert.deepEqual(await save("owner", 1, prints), { saved: false });
  await assert.rejects(start("owner"), /Display changed/);
});

it("separates poster and lineup sharing, including a mirror with no lineups and direct-only uploads", async () => {
  const f = await setup();
  const { posterId } = await f.start("owner");
  await f.ready(posterId);
  const prints = [...f.channel.prints];
  prints[0] = prints[11] = posterId;
  await f.save("owner", 1, prints);
  assert.equal((await f.read())?.prints[0]?.artworkId, posterId);
  assert.equal((await f.read(true))?.prints[0], null);
  assert.ok((await f.read(true))?.events.length);
  await f.save("integrator", 2, prints, true, false);
  const published = await f.read(true);
  assert.ok(published?.prints[11]);
  assert.deepEqual(published.events, []);
  assert.doesNotMatch(JSON.stringify(published), /sourceUrl|subject|storageKey|cleanupAt|Upload/);
  assert.deepEqual((await f.edit())[0].assets.map(a => a.id), [posterId]);
  await f.t.mutation(internal.worldDisplays.configure, { ...f.binding, expectedVersion: 3, mirrorApproved: false, grants: [] });
  assert.ok((await f.read())?.prints[11]);
  assert.equal(await f.read(true), null);
  await assert.rejects(f.save("owner", 4, prints, true), /Pages/);
  await f.approve(4);
  assert.equal(await f.read(true), null);
  await f.save("owner", 5, prints, true);
  assert.ok((await f.read(true))?.prints[0]);
  await f.t.mutation(internal.worldDisplays.configure, { ...f.binding, expectedVersion: 6, enabled: false, mirrorApproved: false, grants: [] });
  assert.equal(await f.read(), null);
  assert.equal(await f.read(true), null);
  assert.equal((await f.t.run(ctx => ctx.db.get(posterId)))?.state, "retired");
});

it("keeps an unavailable club's saved layout and uploads intact until the club is public again", async () => {
  const f = await setup();
  const { posterId } = await f.start("owner");
  await f.ready(posterId);
  const prints = [...f.channel.prints];
  prints[0] = prints[3] = posterId;
  await f.save("owner", 1, prints, true);
  const [before] = await f.edit();
  for (const hidden of [{ publicSurfacingState: "suppressed" }, { publicationState: "draft_private" }] as const) {
    await f.t.run(ctx => ctx.db.patch(f.communityProfileId, hidden));
    assert.deepEqual(await f.edit(), []);
    for (const mirror of [true, false]) assert.equal(await f.read(mirror), null);
    // A client that had the editor open before the club disappeared can still send a save.
    await assert.rejects(f.save("owner", before.version, f.channel.prints, false, false), /Community unavailable/);
    const poster = await f.t.run(ctx => ctx.db.get(posterId));
    assert.equal(poster?.state, "selected");
    assert.equal(poster?.cleanupAt, undefined);
    await f.t.run(ctx => ctx.db.patch(f.communityProfileId, {
      publicSurfacingState: "public", publicationState: "published",
    }));
    assert.deepEqual(await f.edit(), [before]);
    for (const mirror of [true, false]) assert.equal((await f.read(mirror))?.prints[3]?.artworkId, posterId);
  }
});

it("continues to older eligible artwork across a full page without posters", async () => {
  const f = await setup();
  await f.addPoster(f.eventId, "c".repeat(64), 400, 500);
  await f.t.run(async ({ db }) => {
    const now = Date.now();
    for (let i = 0; i < 12; i++) {
      const startAt = now + (i + 2) * 86400000;
      await db.insert("events", {
        communityProfileId: f.communityProfileId, sourceType: "community", sourceLabel: "Local schedule",
        publicationState: "published", eventStatus: "scheduled", timezone: "UTC", createdAt: now, updatedAt: now,
        slug: "night" + i, title: "Night " + i, sortTitle: "night " + i, startAt, sortAt: startAt, endAt: startAt + 3600000,
      });
    }
  });
  const first = await f.list();
  assert.deepEqual(first.page, []);
  assert.equal(first.isDone, false);
  const next = await f.as("owner").query(api.worldDisplayPosters.events, {
    channelId: f.channel.id, paginationOpts: { cursor: first.continueCursor, numItems: 12 },
  });
  assert.deepEqual(next.page.map(p => p.id), [f.eventId]);
  assert.equal(next.isDone, true);
});

it("checks linked public club artwork before, during and after selection, including remote images", async () => {
  const f = await setup();
  const event = { id: f.eventId, url: "https://media.example.org/poster.png" };
  const link = async (posterImageUrl: string) => f.t.run(ctx => ctx.db.patch(f.eventId, { posterImageUrl }));
  await link(event.url);
  const grant = await f.addPoster(f.laterId, "c".repeat(64), 400, 500);
  const { page } = await f.list();
  assert.equal(page.length, 2);
  const choice = page.find(p => p.id === f.laterId)!;
  const native = await f.start("owner", { id: choice.id, url: choice.url });
  assert.equal(native.source?.artworkId, grant.artworkId);
  assert.equal(native.source?.hash, grant.sha256);
  await assert.rejects(f.start("owner", { ...event, url: "https://elsewhere.example.org" }));
  await assert.rejects(f.start("owner", { ...event, id: f.laterId }));
  await f.t.run(ctx => ctx.db.patch(f.eventId, { publicationState: "draft_private" }));
  await assert.rejects(f.start("owner", event));
  assert.deepEqual((await f.list()).page.map(p => p.id), [f.laterId]);
  await f.t.run(ctx => ctx.db.patch(f.eventId, { publicationState: "published" }));
  const pending = await f.start("owner", event);
  await link("https://media.example.org/replaced.png");
  assert.equal(await f.ready(pending.posterId), false);
  assert.equal(await f.as("owner").query(api.worldDisplayPosters.preview, { posterId: pending.posterId }), null);
  await link(event.url);
  const { posterId, source } = await f.start("owner", event);
  assert.equal(source?.url, event.url);
  await f.ready(posterId);
  await f.ready(native.posterId);
  const prints = [...f.channel.prints];
  prints[0] = posterId;
  prints[3] = native.posterId;
  await f.save("owner", 1, prints, true);
  for (const mirror of [true, false]) assert.ok((await f.read(mirror))?.prints[0]);
  await f.t.run(ctx => ctx.db.patch(grant.artworkId, { sha256: "d".repeat(64) }));
  assert.equal((await f.read())?.prints[3], null);
  await f.t.run(ctx => ctx.db.patch(f.eventId, { moderationRemovedAt: Date.now() }));
  for (const mirror of [true, false]) assert.equal((await f.read(mirror))?.prints[0], null);
  assert.equal(await f.as("owner").query(api.worldDisplayPosters.preview, { posterId }), null);
  assert.deepEqual((await f.edit())[0].unavailable, [0, 3]);
  await assert.rejects(f.save("owner", 2, prints, true), /Unavailable/);
  await f.t.run(ctx => ctx.db.patch(f.eventId, { moderationRemovedAt: undefined }));
  await link("https://media.example.org/replaced.png");
  assert.ok(!(await f.read())?.prints.some(Boolean));
  assert.deepEqual((await f.edit())[0].assets, []);
});

it("retains reused prints until the last position clears and safely retries expired object cleanup", async () => {
  const f = await setup();
  const { posterId: selected } = await f.start("owner");
  const { posterId: pending } = await f.start("owner");
  const { posterId: abandoned } = await f.start("owner");
  await f.ready(selected);
  await f.ready(abandoned);
  const prints = [...f.channel.prints];
  prints[1] = prints[12] = selected;
  await f.save("owner", 1, prints);
  prints[1] = null;
  await f.save("owner", 2, prints);
  await f.t.run(async ({ db }) => {
    for (const id of [pending, abandoned]) await db.patch(id, { cleanupAt: Date.now() - 1 });
  });
  const claim = () => f.t.mutation(internal.worldDisplayPosters.claimExpired, {});
  assert.deepEqual(new Set(await claim()), new Set([pending, abandoned]));
  assert.deepEqual(await claim(), []);
  await assert.rejects(f.ready(pending));
  await f.t.run(ctx => ctx.db.patch(pending, { cleanupAt: Date.now() - 1 }));
  assert.deepEqual(await claim(), [pending]);
  await f.t.mutation(internal.worldDisplayPosters.confirmDeletion, { posterIds: [pending, abandoned, selected] });
  assert.ok((await f.read())?.prints[12]);
  await f.save("owner", 3, f.channel.prints);
  assert.deepEqual(await claim(), []);
  assert.equal((await f.t.run(ctx => ctx.db.get(selected)))?.state, "retired");
  await f.t.run(ctx => ctx.db.patch(selected, { cleanupAt: Date.now() - 1 }));
  assert.deepEqual(await claim(), [selected]);
  await assert.rejects(f.save("owner", 4, prints), /Unavailable/);
});

it("rejects expired private event selections without consuming the current edit", async () => {
  const f = await setup();
  const event = { id: f.eventId, url: "https://media.example.org/test.png" };
  await f.t.run(ctx => ctx.db.patch(f.eventId, { posterImageUrl: event.url }));
  const { posterId } = await f.start("owner", event);
  await f.ready(posterId);
  await f.t.run(ctx => ctx.db.patch(f.eventId, { publicationState: "draft_private" }));
  const prints = [...f.channel.prints];
  prints[2] = posterId;
  assert.deepEqual(await f.save("owner", 1, prints), { saved: false, unavailable: posterId });
  assert.equal((await f.edit())[0].version, 1);
  await assert.rejects(f.save("integrator", 1, prints), /Unavailable/);
  assert.deepEqual(await f.save("owner", 1, f.channel.prints), { saved: true, version: 2 });
});

it("holds the rolling limit across removal for the entire hour", async () => {
  const f = await setup();
  const { posterId } = await f.start("owner");
  await f.ready(posterId);
  const prints = [...f.channel.prints];
  prints[0] = posterId;
  await f.save("owner", 1, prints);
  await f.save("owner", 2, f.channel.prints);
  const query = () => f.as("owner").mutation(api.worldDisplayPosters.reserve, { ...f.args, expectedVersion: 3 });
  for (let i = 1; i < 52; i++) await query();
  await assert.rejects(query(), /upload limit/);
  const row = await f.t.run(ctx => ctx.db.get(posterId));
  assert.ok(row?.cleanupAt && row.cleanupAt >= row._creationTime + 3_600_000);
  assert.deepEqual(await f.t.mutation(internal.worldDisplayPosters.claimExpired, {}), []);
});
