import assert from "node:assert/strict";
import { it, type TestContext } from "node:test";
import { api, internal } from "../../convex/_generated/api";
import { setProfileSurfacing } from "../../convex/_profileSurfacing";
import { displayFixture } from "./_worldDisplayFixture";

const production = "https://superb-pig-954.convex.cloud";

function publisher(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_800_000_000_000 });
  const before = {
    CONVEX_CLOUD_URL: process.env.CONVEX_CLOUD_URL,
    VRDEX_ORBIT_PAGES_TOKEN: process.env.VRDEX_ORBIT_PAGES_TOKEN,
  };
  process.env.CONVEX_CLOUD_URL = production;
  process.env.VRDEX_ORBIT_PAGES_TOKEN = "test-only";
  t.after(() => {
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  return t.mock.method(globalThis, "fetch", async () => Response.json({ workflow_run_id: 123 }));
}

it("batches mirrored poster edits and publishes withdrawals without sending the layout to GitHub", async t => {
  const http = publisher(t);
  const f = await displayFixture();
  const grant = await f.addPoster(f.eventId, "a".repeat(64), 512, 300);
  await f.approve(0, [grant]);
  const [channel] = await f.edit();
  const flush = async () => {
    t.mock.timers.tick(30_000);
    await f.t.finishInProgressScheduledFunctions();
  };
  const save = async (expectedVersion: number, mirrored: boolean, index: number) => {
    const prints = [...channel.prints];
    prints[index] = grant.artworkId;
    const result = await f.as("integrator").mutation(api.worldDisplays.save, {
      channelId: channel.id, expectedVersion, prints, lineups: true,
      shareOnPages: true, sharePostersOnPages: mirrored,
    });
    assert.equal(result.saved, true);
  };

  await flush();
  assert.equal(http.mock.callCount(), 1, "initial lineup enrollment");
  await save(1, false, 2);
  await flush();
  assert.equal(http.mock.callCount(), 1, "direct-only poster leaves the mirror unchanged");
  await save(2, true, 2);
  await save(3, true, 12);
  assert.equal(http.mock.callCount(), 1, "saving does not wait for GitHub");
  await flush();
  assert.equal(http.mock.callCount(), 2);
  assert.equal((await f.read(true))?.prints[12]?.artworkId, grant.artworkId);
  await save(4, true, 12);
  await flush();
  assert.equal(http.mock.callCount(), 2, "unchanged layout");
  await save(5, true, 0);
  await flush();
  assert.equal(http.mock.callCount(), 3, "new poster position");
  await save(6, false, 0);
  await flush();
  assert.equal(http.mock.callCount(), 4, "withdrawal");
  assert.ok((await f.read())?.prints[0]);
  assert.equal((await f.read(true))?.prints[0], null);
  await f.t.mutation(internal.worldDisplays.configure, {
    ...f.binding, expectedVersion: 7, grants: [], enabled: false, mirrorApproved: false,
  });
  await flush();
  assert.equal(http.mock.callCount(), 5, "disconnect");
  for (const { arguments: [url, init] } of http.mock.calls) {
    assert.equal(url, "https://api.github.com/repos/BITRATE-Labs/vrdex-displays/actions/workflows/pages.yml/dispatches");
    assert.equal(init?.method, "POST");
    assert.equal(init?.redirect, "error");
    const headers = new Headers(init?.headers);
    assert.equal(headers.get("authorization"), "Bearer test-only");
    assert.equal(headers.get("x-github-api-version"), "2026-03-10");
    assert.equal(init?.body, JSON.stringify({ ref: "main" }));
  }
});

it("never asks GitHub to run for local, unconfigured, unrelated, stale or unauthorized writes", async t => {
  const http = publisher(t);
  const f = await displayFixture();
  const jobs = () => f.t.run(({ db }) => db.system.query("_scheduled_functions").collect());
  process.env.CONVEX_CLOUD_URL = "https://preview.invalid";
  await f.approve();
  assert.deepEqual(await jobs(), []);
  process.env.CONVEX_CLOUD_URL = production;
  const [channel] = await f.edit();
  const save = (actor: string, expectedVersion: number) => f.as(actor).mutation(api.worldDisplays.save, {
    channelId: channel.id, expectedVersion, prints: channel.prints, lineups: true, shareOnPages: false,
  });
  await f.t.mutation(internal.worldDisplays.configure, {
    ...f.binding, display: "another-world", expectedVersion: 0, grants: [],
  });
  await assert.rejects(save("outsider", 1));
  assert.deepEqual(await save("owner", 0), { saved: false });
  assert.deepEqual(await jobs(), []);
  delete process.env.VRDEX_ORBIT_PAGES_TOKEN;
  assert.equal((await save("owner", 1)).saved, true);
  assert.deepEqual(await jobs(), []);
  assert.equal(await f.t.action(internal.worldDisplayPages.refresh, {}), "disabled");
  assert.equal(http.mock.callCount(), 0);
});

it("coalesces lineup changes, checks the switch again at delivery and keeps the save if GitHub is down", async t => {
  const http = publisher(t);
  const f = await displayFixture();
  await f.approve();
  const [channel] = await f.edit();
  const save = (expectedVersion: number, shareOnPages: boolean) => f.as("owner").mutation(api.worldDisplays.save, {
    channelId: channel.id, expectedVersion, prints: channel.prints, lineups: true, shareOnPages,
  });
  assert.equal((await save(1, false)).saved, true);
  const jobs = () => f.t.run(({ db }) => db.system.query("_scheduled_functions").collect());
  assert.deepEqual((await jobs()).map(job => job.args), [[{}]]);
  delete process.env.VRDEX_ORBIT_PAGES_TOKEN;
  t.mock.timers.tick(30_000);
  await f.t.finishInProgressScheduledFunctions();
  assert.equal(http.mock.callCount(), 0);
  assert.equal(await f.read(true), null);
  process.env.VRDEX_ORBIT_PAGES_TOKEN = "test-only";
  http.mock.mockImplementation(async () => Response.json({ error: "private diagnostic" }, { status: 503 }));
  assert.equal((await save(2, true)).saved, true);
  assert.ok((await f.read(true))?.events.length);
  assert.equal(http.mock.callCount(), 0);
  t.mock.timers.tick(15_000);
  await f.t.finishInProgressScheduledFunctions();
  assert.equal(http.mock.callCount(), 1);
  assert.deepEqual((await jobs()).map(j => j.state.kind), ["success", "success", "pending"]);
  const [retry] = (await jobs()).filter(j => j.state.kind === "pending");
  assert.deepEqual(retry.args, [{ retry: true }]);
  assert.equal(retry.scheduledTime, Date.now() + 60_000);
  const errors = t.mock.method(console, "error", () => {});
  t.mock.timers.tick(60_000);
  await f.t.finishInProgressScheduledFunctions();
  errors.mock.restore();
  assert.equal(errors.mock.callCount(), 1);
  assert.match(String(errors.mock.calls[0].arguments[1]), /HTTP 503/);
  assert.equal(http.mock.callCount(), 2);
  assert.deepEqual((await jobs()).map(j => j.state.kind), ["success", "success", "failed"]);
  assert.ok((await f.read(true))?.events.length);
  assert.doesNotMatch(JSON.stringify(await jobs()), /test-only|private diagnostic/);
  http.mock.mockImplementation(async () => { throw new Error("sensitive transport details"); });
  await assert.rejects(f.t.action(internal.worldDisplayPages.refresh, { retry: true }), {
    message: "Orbit Pages refresh request failed",
  });
});

it("retries a transport error once, rechecking configuration, and skips retries for a bad grant", async t => {
  const http = publisher(t);
  const f = await displayFixture();
  const request = () => f.t.action(internal.worldDisplayPages.refresh, {});
  http.mock.mockImplementation(async () => Response.json({}, { status: 401 }));
  await assert.rejects(request(), { message: "Orbit Pages refresh returned HTTP 401" });
  http.mock.mockImplementation(async () => { throw new Error("offline"); });
  assert.equal(await request(), "retry_scheduled");
  delete process.env.VRDEX_ORBIT_PAGES_TOKEN;
  t.mock.timers.tick(60_000);
  await f.t.finishInProgressScheduledFunctions();
  assert.equal(http.mock.callCount(), 2);
  process.env.VRDEX_ORBIT_PAGES_TOKEN = "test-only";
  http.mock.mockImplementation(async () => new Response(null, { status: 204 }));
  assert.equal(await request(), "requested");
  assert.equal((await f.t.run(({ db }) => db.system.query("_scheduled_functions").collect())).length, 1);
});

it("respects GitHub rate limits for the one retry without retrying permission failures", async t => {
  const http = publisher(t);
  const f = await displayFixture();
  const request = () => f.t.action(internal.worldDisplayPages.refresh, {});
  http.mock.mockImplementation(async () => Response.json({ message: "Forbidden" }, { status: 403 }));
  await assert.rejects(request(), { message: "Orbit Pages refresh returned HTTP 403" });
  const retryAfter = async (status: number, headers: Record<string, string>, seconds: number, message = "") => {
    http.mock.mockImplementationOnce(async () => Response.json({ message }, { status, headers }));
    assert.equal(await request(), "retry_scheduled");
    const jobs = await f.t.run(({ db }) => db.system.query("_scheduled_functions").collect());
    const pending = jobs.filter(job => job.state.kind === "pending");
    assert.equal(pending.length, 1);
    assert.equal(pending[0].scheduledTime, Date.now() + seconds * 1000);
    http.mock.mockImplementationOnce(async () => new Response(null, { status: 204 }));
    t.mock.timers.tick(seconds * 1000);
    await f.t.finishInProgressScheduledFunctions();
  };
  await retryAfter(429, { "Retry-After": "132" }, 132);
  await retryAfter(403, { "Retry-After": "90", "X-RateLimit-Remaining": "0",
    "X-RateLimit-Reset": String(Date.now() / 1000 + 300) }, 300);
  await retryAfter(403, {}, 60, "You have exceeded a secondary rate limit.");
  await retryAfter(429, { "Retry-After": "invalid" }, 60);
  assert.equal(http.mock.callCount(), 9);
});

it("refreshes a shared club after a visible rename or slug change, but skips unrelated edits", async t => {
  const http = publisher(t);
  const f = await displayFixture();
  await f.approve();
  const flush = async () => {
    t.mock.timers.tick(15_000);
    await f.t.finishInProgressScheduledFunctions();
    return http.mock.callCount();
  };
  assert.equal(await flush(), 1);
  await f.t.run(ctx => ctx.db.patch(f.communityProfileId, { claimState: "claimed_verified" }));
  const owner = f.as("owner");
  const edit = async (fields: { displayName?: string; aliases?: string[] }) => {
    const club = await f.t.run(ctx => ctx.db.get(f.communityProfileId));
    await owner.mutation(api.profiles.updateProfileFromBrowser, {
      slug: "club", expectedUpdatedAt: club!.updatedAt, ...fields,
    });
  };
  await edit({ aliases: ["Alternate"] });
  assert.equal(await flush(), 1);
  await edit({ displayName: "New Club Name" });
  assert.equal(await flush(), 2);
  assert.equal((await f.read(true))?.name, "New Club Name");
  // Operator corrections require an unreferenced profile.
  await f.t.run(async ({ db }) => {
    for (const slot of await db.query("eventSlots").collect()) await db.delete(slot._id);
    for (const event of await db.query("events").collect()) await db.delete(event._id);
  });
  await f.t.mutation(internal.profileIdentity.setProfileIdentityAsOperator, {
    slug: "club", newSlug: "new-club", confirmClaimed: true, reason: "Correct the club URL",
    actor: { tokenIdentifier: "test|operator", issuer: "test", subject: "operator" },
  });
  assert.equal(await flush(), 3);
});

it("withdraws an archived or suppressed club and picks up restoration without changing consent", async t => {
  const http = publisher(t);
  const f = await displayFixture();
  await f.approve();
  const flush = async () => {
    t.mock.timers.tick(15_000);
    await f.t.finishInProgressScheduledFunctions();
    return http.mock.callCount();
  };
  assert.equal(await flush(), 1);
  for (const [i, state] of (["archived", "public", "opted_out"] as const).entries()) {
    await f.t.run(async ctx => {
      const club = (await ctx.db.get(f.communityProfileId))!;
      await setProfileSurfacing(ctx, club, { state, reason: "fixture change", now: Date.now() });
    });
    assert.equal(await flush(), i + 2);
    assert.equal(Boolean(await f.read(true)), state === "public");
  }
  const [channel] = await f.t.run(({ db }) => db.query("worldDisplayConnections").collect());
  assert.equal(channel.shareOnPages, true);
  assert.equal(channel.version, 1);
});

it("refreshes public lineup edits and removal with calendar connectors off, but ignores drafts and opt-outs", async t => {
  const http = publisher(t);
  const f = await displayFixture();
  const flush = async () => {
    t.mock.timers.tick(30_000);
    await f.t.finishInProgressScheduledFunctions();
    return http.mock.callCount();
  };
  await f.approve();
  assert.equal(await flush(), 1);
  const owner = f.as("owner");
  const { slug } = await f.createEvent({ published: false, startAt: Date.now() + 3_600_000 });
  const publish = (published: boolean) => owner.mutation(api.events.setCommunityEventPublished, { currentSlug: slug, published });
  const change = (title: string) => owner.mutation(api.events.updateCommunityEvent, { currentSlug: slug, communitySlug: "club", title });
  await change("Private edit");
  assert.equal(await flush(), 1);
  await publish(true);
  assert.equal(await flush(), 2);
  await change("Early show");
  await owner.mutation(api.events.updateCommunityEvent, {
    currentSlug: slug, communitySlug: "club",
    lineup: [{ clientKey: "one", position: 0, performerLabel: "Test DJ" }],
  });
  assert.equal(await flush(), 3);
  assert.equal((await f.read(true))?.events.find(e => e.slug === slug)?.lineup[0]?.displayLabel, "Test DJ");
  await publish(false);
  assert.equal(await flush(), 4);
  assert.equal((await f.read(true))?.events.some(e => e.slug === slug), false);
  await change("Private again");
  assert.equal(await flush(), 4);

  const [channel] = await f.edit();
  assert.equal(channel.version, 1, "refresh scheduling does not disrupt a pending wall edit");
  await owner.mutation(api.worldDisplays.save, {
    channelId: channel.id, expectedVersion: 1, prints: channel.prints, lineups: true, shareOnPages: false,
  });
  assert.equal(await flush(), 5);
  await publish(true);
  assert.equal(await flush(), 5);
});
