import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { createListingReader } from "../../apps/web/src/lib/server/selecta-rooms";
import { api, internal } from "../../convex/_generated/api";
import { clerkTestIdentity } from "./_clerkTestIdentity";
import { fixture, slug } from "./helpers/event-sets-fixture";

const id = "ab12cd".padEnd(64, "0");
const code = "JI2134";
const listed = { room: id, key: "f".repeat(64), name: "Open decks", dj: "Noa", listeners: 0 };
// A different first 40 bits can still produce the same Selecta code.
const rotated = { ...listed, room: "ab948c1000".padEnd(64, "1") };

async function setup(ctx: TestContext, documentsRead?: number) {
  ctx.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
  const previous = process.env.VRDEX_SELECTA_ROOMS_ENABLED;
  process.env.VRDEX_SELECTA_ROOMS_ENABLED = "true";
  ctx.after(() => {
    if (previous === undefined) delete process.env.VRDEX_SELECTA_ROOMS_ENABLED;
    else process.env.VRDEX_SELECTA_ROOMS_ENABLED = previous;
  });
  const f = await fixture({ documentsRead });
  await f.patch(f.duoId, { endAt: f.now + 60_000 });
  const artist = f.as(f.noa);
  const target = { eventId: f.eventId, setId: f.duoId, artistId: f.noa.id, expectedSlotUpdatedAt: f.now };
  const args = { ...target, code, expectedId: id };
  const relay = ctx.mock.method(globalThis, "fetch", async () => Response.json({ rooms: [listed] }));
  return {
    ...f, artist, args, target, relay,
    attach: () => artist.action(api.eventSetRooms.attach, args),
    live: (read = createListingReader()) => read(slug, publicIds => f.t.query(internal.eventSetRooms.linked, { slug, publicIds })),
    saved: () => f.t.run(({ db }) => db.query("eventSetRooms").collect()),
    actions: () => f.t.run(({ db }) => db.query("communityActionLog").collect()),
    limits: () => f.t.run(({ db }) => db.query("eventRoomReadLimits").collect()),
    lineup: () => f.t.query(api.eventSetRooms.forLineup, { slug }),
  };
}

test("a credited owner can link a public room without publishing listener secrets or persisting directory data", async ctx => {
  const f = await setup(ctx);
  const controls = await f.artist.query(api.eventSetRooms.forLineup, { slug });
  assert.deepEqual(controls?.rows[0].editors, [{ artistId: f.noa.id, label: "Noa" }]);
  const [choice] = await f.artist.action(api.eventSetRooms.choices, f.target);
  assert.deepEqual(choice, { id, code, name: listed.name, dj: listed.dj });
  await f.attach();
  const [link] = await f.saved();
  const { _id: ref, _creationTime, ...fields } = link;
  assert.deepEqual(fields, { eventId: f.eventId, slotId: f.duoId, artistId: f.noa.id, ownershipId: f.noa.ownershipId, roomId: id });
  const [room] = await f.live();
  assert.deepEqual(room, { id, code, listeners: 0, ref, setId: f.duoId, expiresAt: f.now + 15_000 });
  assert.equal(f.relay.mock.calls[0].arguments[0], "https://selecta-rooms.basicbit.net/v1/rooms");
  assert.deepEqual((await f.list())?.roomRefs, [ref]);
  assert.deepEqual((await f.detail())?.roomRefs, [ref]);
  assert.equal((await f.detail(f.soloId))?.roomRefs, undefined);
  assert.equal((await f.lineup())?.rows[0].removalRef, undefined);
  assert.equal((await f.artist.query(api.eventSetRooms.forLineup, { slug }))?.rows[0].removalRef, ref);
  await f.as(f.noa, false).mutation(api.eventSetRooms.remove, { ref });
  assert.deepEqual(await f.saved(), []);
  assert.deepEqual(await f.actions(), []);
});

test("a B2B partner cannot use a different credit, overwrite or remove the first artist's room", async ctx => {
  const f = await setup(ctx);
  const partner = f.as(f.ellis);
  for (const visitor of [f.t, partner, f.as(f.solo), f.as(f.noa, false)]) {
    await assert.rejects(visitor.action(api.eventSetRooms.choices, f.target));
    await assert.rejects(visitor.action(api.eventSetRooms.attach, f.args));
  }
  assert.equal(f.relay.mock.callCount(), 0);
  const counters = await f.limits();
  assert.equal(counters.length, 2);
  for (const actor of [f.ellis, f.solo]) assert.equal(counters.find(c => c.userId === actor.userId)?.attempts, 2);
  await f.attach();
  const [link] = await f.saved();
  await assert.rejects(partner.action(api.eventSetRooms.attach, { ...f.args, artistId: f.ellis.id }));
  await assert.rejects(partner.mutation(api.eventSetRooms.remove, { ref: link._id }));
  await f.as(f.club).mutation(api.eventSetRooms.remove, { ref: link._id });
  assert.deepEqual(await f.live(), []);
});

test("revocation hides a room but a co-artist still needs the manager to remove it before relinking", async ctx => {
  const f = await setup(ctx);
  await f.attach();
  const [link] = await f.saved();
  await f.patch(f.noa.ownershipId, { state: "revoked", revokedAt: f.now });
  const partner = f.as(f.ellis), manager = f.as(f.club);
  const replacement = { ...f.args, artistId: f.ellis.id };
  assert.deepEqual(await f.live(), []);
  assert.equal((await f.list())?.roomRefs, undefined);
  assert.equal((await f.detail())?.roomRefs, undefined);
  assert.deepEqual((await partner.query(api.eventSetRooms.forLineup, { slug }))?.rows, []);
  await assert.rejects(partner.action(api.eventSetRooms.attach, replacement), /Room unavailable/);
  await assert.rejects(f.artist.mutation(api.eventSetRooms.remove, { ref: link._id }));
  await assert.rejects(partner.mutation(api.eventSetRooms.remove, { ref: link._id }));
  assert.deepEqual(await f.saved(), [link]);
  const row = (await manager.query(api.eventSetRooms.forLineup, { slug }))?.rows[0];
  assert.equal(row?.ref, undefined);
  assert.equal(row?.removalRef, link._id);
  await manager.mutation(api.eventSetRooms.remove, { ref: link._id });
  await partner.action(api.eventSetRooms.attach, replacement);
  assert.equal((await f.saved())[0].ownershipId, f.ellis.ownershipId);
});

test("manage_events staff can attach on behalf of a claimed credit, host-only staff cannot", async ctx => {
  const f = await setup(ctx);
  const subject = clerkTestIdentity(f.solo.subject);
  const authority = await f.t.run(({ db }) => db.insert("communityAuthorities", {
    communityProfileId: f.club.id, subjectTokenIdentifier: subject.tokenIdentifier, state: "active",
    subject: { subject: subject.subject, issuer: subject.issuer, tokenIdentifier: subject.tokenIdentifier },
    capabilities: ["host_events"], grantedAt: f.now, updatedAt: f.now,
  }));
  const staff = f.as(f.solo);
  await assert.rejects(staff.action(api.eventSetRooms.attach, f.args));
  await f.patch(authority, { capabilities: ["manage_events"] });
  await staff.action(api.eventSetRooms.attach, f.args);
  const [link] = await f.saved();
  assert.equal(link.ownershipId, f.noa.ownershipId);
  await f.patch(authority, { state: "revoked" });
  await assert.rejects(staff.mutation(api.eventSetRooms.remove, { ref: link._id }));
  await f.artist.mutation(api.eventSetRooms.remove, { ref: link._id });
  const actions = await f.actions();
  assert.equal(actions.length, 1);
  assert.equal(actions[0].action, "set_room_attached");
  assert.equal(actions[0].actorSubject.subject, f.solo.subject);
  assert.equal(actions[0].communityProfileId, f.club.id);
  assert.deepEqual(actions[0].details, { targetId: link._id, slotId: f.duoId, eventId: f.eventId, adminModeActivationId: null });
});

test("staff room changes log the acting admin session but no Selecta data", async ctx => {
  const f = await setup(ctx);
  const userId = f.solo.userId, sessionId = "sess_room";
  const activationId = await f.t.run(async ({ db }) => {
    const grantId = await db.insert("accountFeatureGrants", {
      userId, feature: "super_admin", state: "active", grantedAt: f.now, updatedAt: f.now,
      grantedBy: { issuer: "test", subject: "operator", tokenIdentifier: "test|operator" },
    });
    return db.insert("adminModeActivations", { userId, sessionId, grantId, startedAt: f.now, expiresAt: f.now + 60_000 });
  });
  const admin = f.t.withIdentity({ ...clerkTestIdentity(f.solo.subject), sid: sessionId });
  await admin.action(api.eventSetRooms.attach, f.args);
  const [link] = await f.saved();
  await admin.mutation(api.eventSetRooms.remove, { ref: link._id });
  const actions = await f.actions();
  assert.deepEqual(actions.map(entry => entry.action), ["set_room_attached", "set_room_removed"]);
  for (const entry of actions) {
    assert.equal(entry.actorSubject.subject, f.solo.subject);
    assert.deepEqual(entry.details, { targetId: link._id, slotId: f.duoId, eventId: f.eventId, adminModeActivationId: activationId });
  }
});

test("only active grants or event management let verified viewers open the picker", async ctx => {
  const f = await setup(ctx);
  const controls = () => f.artist.query(api.eventSetRooms.forLineup, { slug });
  assert.deepEqual((await controls())?.rows.map(row => row.setId), [f.duoId]);
  await f.patch(f.noa.ownershipId, { state: "revoked", revokedAt: f.now });
  assert.equal(await controls(), null);
  const staff = await f.as(f.club).query(api.eventSetRooms.forLineup, { slug });
  assert.deepEqual(staff?.rows.flatMap(row => row.editors.map(editor => editor.label)), ["Ellis", "Solo"]);
});

test("large accounts keep only their own lineup controls even when the credited grant comes last", async ctx => {
  // The whole query has less budget than the viewer's inventory of grants.
  const f = await setup(ctx, 140);
  await f.patch(f.noa.ownershipId, { state: "revoked", revokedAt: f.now });
  const grant = await f.t.run(async ({ db }) => {
    const { _id, _creationTime, ...profile } = (await db.get(f.noa.id))!;
    const owner = { userId: f.noa.userId, roleKey: "owner", state: "active", grantedAt: f.now, updatedAt: f.now } as const;
    for (let i = 0; i < 160; i++) {
      const profileId = await db.insert("profiles", { ...profile, slug: `other-${i}` });
      await db.insert("profileOwners", { ...owner, profileId });
    }
    return db.insert("profileOwners", { ...owner, profileId: f.noa.id });
  });
  const controls = () => f.artist.query(api.eventSetRooms.forLineup, { slug });
  assert.deepEqual((await controls())?.rows.flatMap(row => row.editors), [{ artistId: f.noa.id, label: "Noa" }]);
  await f.attach();
  const [link] = await f.saved();
  assert.equal((await controls())?.rows[0].removalRef, link._id);
  await f.patch(grant, { state: "revoked", revokedAt: f.now });
  assert.deepEqual((await controls())?.rows, []);
});

test("denied picker and attach attempts exhaust only the verified caller's window", async ctx => {
  const f = await setup(ctx);
  const solo = f.as(f.solo);
  const own = { ...f.target, artistId: f.solo.id, setId: f.soloId };
  const refresh = () => solo.action(api.eventSetRooms.choices, own);
  process.env.VRDEX_SELECTA_ROOMS_ENABLED = "false";
  await assert.rejects(refresh(), /Room unavailable/);
  assert.deepEqual(await f.limits(), []);
  process.env.VRDEX_SELECTA_ROOMS_ENABLED = "true";
  for (let i = 0; i < 5; i++) {
    await assert.rejects(solo.action(api.eventSetRooms.choices, f.target), /Room unavailable/);
    await assert.rejects(solo.action(api.eventSetRooms.attach, { ...f.args, ...own, expectedSlotUpdatedAt: f.now - 1 }), /Room unavailable/);
  }
  await assert.rejects(refresh(), /Room unavailable/);
  assert.deepEqual((await f.limits()).map(({ userId, attempts }) => [userId, attempts]), [[f.solo.userId, 10]]);
  assert.equal(f.relay.mock.callCount(), 0);
  assert.deepEqual(await f.saved(), []);
  await f.attach();
  assert.equal(f.relay.mock.callCount(), 1);
  ctx.mock.timers.tick(60_000);
  await f.t.finishInProgressScheduledFunctions();
  assert.deepEqual(await f.limits(), []);
  await refresh();
  assert.equal(f.relay.mock.callCount(), 2);
});

test("refresh and attach spend the same actor and deployment quotas, including failed reads", async ctx => {
  const f = await setup(ctx);
  await f.patch(f.duoId, { endAt: f.now + 120_000 });
  const refresh = () => f.artist.action(api.eventSetRooms.choices, f.target);
  f.relay.mock.mockImplementationOnce(async () => new Response("", { status: 429 }));
  await assert.rejects(refresh(), /Room unavailable/);
  for (let i = 1; i < 10; i++) await refresh();
  await assert.rejects(refresh(), /Room unavailable/);
  await assert.rejects(f.attach(), /Room unavailable/);
  assert.equal(f.relay.mock.callCount(), 10);
  const manager = () => f.as(f.club).action(api.eventSetRooms.choices, f.target);
  await manager();
  const counters = await f.limits();
  assert.equal(counters.length, 3);
  const shared = counters.find(row => !row.userId)!;
  assert.equal(shared.attempts, 11);
  await f.patch(shared._id, { attempts: 45 });
  for (let i = 1; i < 10; i++) await assert.rejects(manager(), /Room unavailable/);
  const saturated = await f.limits();
  assert.equal(saturated.find(row => row.userId === f.club.userId)?.attempts, 10);
  assert.equal(saturated.find(row => !row.userId)?.attempts, 45);
  await f.patch(shared._id, { attempts: 44 });
  await assert.rejects(f.as(f.club).action(api.eventSetRooms.attach, f.args), /Room unavailable/);
  assert.equal(f.relay.mock.callCount(), 11);
  assert.equal((await f.limits()).find(row => !row.userId)?.attempts, 44);
  ctx.mock.timers.tick(60_000);
  await f.t.finishInProgressScheduledFunctions();
  assert.deepEqual(await f.limits(), []);
  await manager();
  assert.equal(f.relay.mock.callCount(), 12);
});

test("late cleanup of expired counters cannot charge or erase a replacement window", async ctx => {
  const f = await setup(ctx);
  const prior = await f.t.run(async ({ db }) => [
    await db.insert("eventRoomReadLimits", { userId: f.noa.userId, attempts: 10, expiresAt: f.now }),
    await db.insert("eventRoomReadLimits", { attempts: 45, expiresAt: f.now - 1 }),
  ]);
  await f.artist.action(api.eventSetRooms.choices, f.target);
  for (const id of prior) await f.t.mutation(internal.eventSetRooms.expireReadLimit, { id });
  const counters = await f.limits();
  assert.equal(counters.length, 2);
  assert.ok(counters.every(c => !prior.includes(c._id) && c.attempts === 1 && c.expiresAt === f.now + 60_000));
  assert.equal(f.relay.mock.callCount(), 1);
});

test("accept the full 100-room directory but never truncate a possible collision beyond it", async ctx => {
  const f = await setup(ctx);
  const refresh = () => f.artist.action(api.eventSetRooms.choices, f.target);
  const rooms = Array.from({ length: 99 }, (_, n) => ({ ...listed, room: n.toString(16).padStart(6, "0").padEnd(64, "f") }));
  f.relay.mock.mockImplementation(async () => Response.json({ rooms }));
  rooms.push(listed);
  assert.equal((await refresh()).length, 100);
  rooms.push(rotated);
  await assert.rejects(refresh(), /Room unavailable/);
  await assert.rejects(f.attach(), /Room unavailable/);
  rooms.pop();
  await f.attach();
  assert.equal((await f.live())[0].id, id);
  rooms.push(rotated);
  assert.deepEqual(await f.live(), []);
});

test("reject unsupported codes, private, malformed, ambiguous, or rotated directory entries", async ctx => {
  const f = await setup(ctx);
  for (const bad of ["ABCDE", "AB12CD0", "ABC/12", "z".repeat(20)]) {
    await assert.rejects(f.artist.action(api.eventSetRooms.attach, { ...f.args, code: bad }));
  }
  assert.equal(f.relay.mock.callCount(), 0);
  for (const rooms of [[], [rotated], [listed, rotated], [{ ...listed, listeners: -1 }], [{ ...listed, room: code }],
    [listed, { ...rotated, listeners: 0.5 }], [{ ...listed, name: listed.key }], [{ ...listed, dj: "\n" }]]) {
    f.relay.mock.mockImplementation(async () => Response.json({ rooms }));
    await assert.rejects(f.attach());
  }
  assert.deepEqual(await f.saved(), []);
});

test("the picker uses Selecta codes and never resolves a private code or substitutes a colliding ID", async ctx => {
  const f = await setup(ctx);
  const other = { ...listed, room: "ab12cd1111".padEnd(64, "0") };
  let rooms = [other, listed];
  f.relay.mock.mockImplementation(async () => Response.json({ rooms }));
  const choices = () => f.artist.action(api.eventSetRooms.choices, f.target);
  assert.deepEqual((await choices()).map(r => r.code), ["JI24GH", code]);
  await assert.rejects(f.artist.action(api.eventSetRooms.attach, { ...f.args, code: "AB12CD" }));
  rooms = [listed, rotated, other];
  assert.deepEqual((await choices()).map(r => r.id), [other.room]);
  await assert.rejects(f.attach());
  rooms = [rotated];
  await assert.rejects(f.attach());
  assert.deepEqual(await f.saved(), []);
  rooms = [listed];
  await f.artist.action(api.eventSetRooms.attach, { ...f.args, code: code.toLowerCase() });
  assert.equal((await f.saved())[0].roomId, id);
  assert.ok(f.relay.mock.calls.every(call => call.arguments[0] === "https://selecta-rooms.basicbit.net/v1/rooms"));
});

test("an unrelated malformed room does not hide valid listings or bypass a code collision", async ctx => {
  const f = await setup(ctx);
  const unrelated = { ...listed, room: "c".repeat(64), listeners: -1 };
  f.relay.mock.mockImplementation(async () => Response.json({ rooms: [unrelated, listed] }));
  await f.attach();
  assert.equal((await f.live())[0].id, id);
  f.relay.mock.mockImplementation(async () => Response.json({ rooms: [{ ...unrelated, room: rotated.room }, listed] }));
  assert.deepEqual(await f.live(), []);
});

test("unlinked status polls share a bounded per-event check without delaying the public set API", async ctx => {
  const f = await setup(ctx);
  const read = createListingReader();
  const lookup = ctx.mock.fn((publicIds: string[]) => f.t.query(internal.eventSetRooms.linked, { slug, publicIds }));
  const empty = await Promise.all(Array.from({ length: 10 }, () => read(slug, lookup)));
  assert.ok(empty.every(rows => rows.length === 0));
  assert.equal(lookup.mock.callCount(), 1);
  assert.equal(f.relay.mock.callCount(), 0);
  await f.attach();
  const refs = (await f.list())?.roomRefs;
  assert.equal((await read(slug, lookup, refs))[0].id, id);
  assert.deepEqual(await read(slug, lookup), []);
  ctx.mock.timers.tick(4_000);
  assert.equal((await read(slug, lookup))[0].id, id);
});

test("status hints never cross events or retain more than 128 slugs", async ctx => {
  await setup(ctx);
  const read = createListingReader();
  const lookup = ctx.mock.fn(async () => []);
  for (let i = 0; i < 128; i++) await read(`event-${i}`, lookup);
  await read("event-0", lookup);
  assert.equal(lookup.mock.callCount(), 128);
  await read("overflow", lookup);
  await read("overflow", lookup);
  assert.equal(lookup.mock.callCount(), 130);
  ctx.mock.timers.tick(4_000);
  await read("overflow", lookup);
  await read("overflow", lookup);
  assert.equal(lookup.mock.callCount(), 131);
});

test("concurrent viewers share the directory but never the grant or a stale fallback", async ctx => {
  const f = await setup(ctx);
  await f.attach();
  const read = createListingReader();
  const lookup = ctx.mock.fn((publicIds: string[]) => f.t.query(internal.eventSetRooms.linked, { slug, publicIds }));
  f.relay.mock.resetCalls();
  const visitors = await Promise.all(Array.from({ length: 10 }, () => read(slug, lookup)));
  assert.ok(visitors.every(rooms => rooms[0]?.id === id));
  assert.equal(lookup.mock.calls.filter(call => !call.arguments[0].length).length, 1);
  assert.equal(lookup.mock.calls.filter(call => call.arguments[0][0] === id).length, 10);
  assert.equal(f.relay.mock.callCount(), 1);
  ctx.mock.timers.tick(4_001);
  f.relay.mock.mockImplementationOnce(async () => new Response("", { status: 429 }));
  assert.deepEqual(await f.live(read), []);
  assert.deepEqual(await f.live(read), []);
  assert.equal(f.relay.mock.callCount(), 2);
  ctx.mock.timers.tick(4_001);
  assert.equal((await f.live(read))[0].id, id);
  await f.patch(f.noa.ownershipId, { state: "revoked", revokedAt: f.now });
  assert.deepEqual(await f.live(read), []);
});

test("a stalled directory body drops the optional listing after 800 ms", async ctx => {
  const f = await setup(ctx);
  await f.attach();
  let reading!: () => void;
  const started = new Promise<void>(resolve => { reading = resolve; });
  f.relay.mock.mockImplementationOnce(async (_url: unknown, init: RequestInit) => {
    const response = Response.json({});
    response.json = () => new Promise((_, reject) => {
      init.signal!.addEventListener("abort", () => reject(Error("timeout")));
      reading();
    });
    return response;
  });
  const live = f.live();
  await started;
  ctx.mock.timers.tick(800);
  assert.deepEqual(await live, []);
});

test("one fresh directory read serves both sets and no ID survives an outage, unlisting or ID rotation", async ctx => {
  const f = await setup(ctx);
  await f.attach();
  await f.as(f.solo).action(api.eventSetRooms.attach, { ...f.args, setId: f.soloId, artistId: f.solo.id });
  f.relay.mock.resetCalls();
  assert.equal((await f.live()).length, 2);
  assert.equal(f.relay.mock.callCount(), 1);
  for (const outage of [async () => Response.json({ rooms: [] }), async () => Response.json({ rooms: [rotated] }),
    async () => new Response("", { status: 429 }), async () => { throw Error("offline"); }]) {
    f.relay.mock.mockImplementation(outage);
    assert.deepEqual(await f.live(), []);
    const publicData = JSON.stringify([await f.list(), await f.detail(), await f.lineup()]);
    for (const secret of [id, listed.key, f.noa.ownershipId]) assert.ok(!publicData.includes(secret));
  }
  assert.equal((await f.saved()).length, 2);
  const [link] = await f.saved();
  await f.artist.mutation(api.eventSetRooms.remove, { ref: link._id });
  await assert.rejects(f.attach(), /Room unavailable/);
});

test("credit and artist ownership are rechecked after the directory read and on every display", async ctx => {
  const f = await setup(ctx);
  const uncredit = () => f.patch(f.duoId, { performers: [{ label: "Ellis", personProfileId: f.ellis.id }] });
  f.relay.mock.mockImplementationOnce(async () => {
    await uncredit();
    return Response.json({ rooms: [listed] });
  });
  await assert.rejects(f.attach());
  assert.deepEqual(await f.saved(), []);
  await f.patch(f.duoId, { performers: undefined });
  await f.attach();
  await uncredit();
  assert.deepEqual(await f.live(), []);
  await f.patch(f.duoId, { performers: undefined });
  await f.patch(f.noa.ownershipId, { state: "revoked", revokedAt: f.now });
  assert.deepEqual(await f.live(), []);
  await assert.rejects(f.attach());
});

test("replacing and restoring a billed artist never brings the attachment back", async ctx => {
  const f = await setup(ctx);
  await f.attach();
  for (const personSlug of ["solo", "noa"]) {
    await f.t.mutation(internal.events.updateCommunityEventForApiOwner, {
      ...f.owner, currentSlug: slug, sharedLineup: true,
      lineup: [{ clientKey: f.duoId, position: 0, startAt: f.now, performerLabel: "Set", personSlug }],
    });
    assert.deepEqual(await f.saved(), []);
  }
});

test("duplicate attachments cannot block a lineup edit or leave a link on a replacement", async ctx => {
  const f = await setup(ctx);
  await f.attach();
  const [{ _id, _creationTime, ...fields }] = await f.saved();
  await f.t.run(({ db }) => db.insert("eventSetRooms", { ...fields, roomId: rotated.room }));
  await assert.rejects(f.attach(), /Room unavailable/);
  assert.deepEqual(await f.live(), []);
  await f.t.mutation(internal.events.updateCommunityEventForApiOwner, {
    ...f.owner, currentSlug: slug, sharedLineup: true,
    lineup: [{ clientKey: f.duoId, position: 0, startAt: f.now, performerLabel: "Set", personSlug: "solo" }],
  });
  assert.deepEqual(await f.saved(), []);
});

test("a transfer during attachment cannot silently bind an earlier choice to the new owner", async ctx => {
  const f = await setup(ctx);
  const staff = f.as(f.club);
  f.relay.mock.mockImplementationOnce(async () => {
    await f.patch(f.noa.ownershipId, { state: "revoked", revokedAt: f.now });
    await f.t.run(({ db }) => db.insert("profileOwners", {
      profileId: f.noa.id, userId: f.solo.userId, roleKey: "owner", state: "active", grantedAt: f.now, updatedAt: f.now,
    }));
    return Response.json({ rooms: [listed] });
  });
  await assert.rejects(staff.action(api.eventSetRooms.attach, f.args), /ownership changed/);
  assert.deepEqual(await f.saved(), []);
  await f.as(f.solo).action(api.eventSetRooms.attach, f.args);
  const [link] = await f.saved();
  await assert.rejects(f.artist.mutation(api.eventSetRooms.remove, { ref: link._id }));
});

test("a withdrawn attachment cannot reappear through an in-flight listing read", async ctx => {
  const f = await setup(ctx);
  await f.attach();
  const [link] = await f.saved();
  f.relay.mock.mockImplementationOnce(async () => {
    await f.artist.mutation(api.eventSetRooms.remove, { ref: link._id });
    return Response.json({ rooms: [listed] });
  });
  assert.deepEqual(await f.live(), []);
  assert.equal((await f.list())?.roomRefs, undefined);
});

test("a future attachment only appears within the set and event windows, even at the exact boundaries", async ctx => {
  const f = await setup(ctx);
  await f.patch(f.eventId, { startAt: f.now + 10_000 });
  await f.patch(f.duoId, { startAt: f.now + 15_000, endAt: f.now + 20_000 });
  await f.attach();
  const [link] = await f.saved();
  f.relay.mock.resetCalls();
  assert.equal((await f.list())?.roomRefs, undefined);
  assert.deepEqual(await f.live(), []);
  ctx.mock.timers.tick(10_000);
  assert.deepEqual(await f.live(), []);
  assert.equal(f.relay.mock.callCount(), 0);
  ctx.mock.timers.tick(5_000);
  assert.deepEqual((await f.detail())?.roomRefs, [link._id]);
  assert.equal((await f.live())[0].expiresAt, f.now + 20_000);
  ctx.mock.timers.tick(5_000);
  assert.equal((await f.detail())?.roomRefs, undefined);
  assert.deepEqual(await f.live(), []);
  assert.equal((await f.saved()).length, 1);
  await f.artist.mutation(api.eventSetRooms.remove, { ref: link._id });
  await assert.rejects(f.attach(), /Room unavailable/);
});

test("cancelling and restoring an event never restores the old listing", async ctx => {
  const f = await setup(ctx);
  await f.attach();
  for (const cancelled of [true, false]) {
    await f.as(f.club).mutation(api.events.setCommunityEventCancelled, { currentSlug: slug, cancelled, reason: "Storm" });
    assert.deepEqual(await f.saved(), []);
  }
});

test("a shortened event deletes the link at the earlier end and rejects later attempts", async ctx => {
  const f = await setup(ctx);
  await f.attach();
  await f.t.mutation(internal.events.updateCommunityEventForApiOwner, {
    ...f.owner, currentSlug: slug, endAt: f.now + 60_000,
  });
  ctx.mock.timers.tick(59_000);
  assert.equal((await f.live())[0].expiresAt, f.now + 60_000);
  ctx.mock.timers.tick(1_000);
  await f.t.finishInProgressScheduledFunctions();
  assert.deepEqual(await f.saved(), []);
  await assert.rejects(f.attach());
});

test("an extended event defers deletion until the new end, including while the switch is off", async ctx => {
  const f = await setup(ctx);
  await f.attach();
  await f.patch(f.eventId, { endAt: f.now + 3_600_000 });
  ctx.mock.timers.tick(2_700_000);
  await f.t.finishInProgressScheduledFunctions();
  assert.equal((await f.saved()).length, 1);
  process.env.VRDEX_SELECTA_ROOMS_ENABLED = "false";
  assert.deepEqual(await f.live(), []);
  assert.equal(await f.lineup(), null);
  ctx.mock.timers.tick(900_000);
  await f.t.finishInProgressScheduledFunctions();
  assert.deepEqual(await f.saved(), []);
});
