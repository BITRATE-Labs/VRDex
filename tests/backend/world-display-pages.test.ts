import assert from "node:assert/strict";
import { it, type TestContext } from "node:test";
import { api, internal } from "../../convex/_generated/api";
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
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer test-only");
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
  assert.equal(await f.t.action(internal.worldDisplayPages.refresh, {}), false);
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
  const errors = t.mock.method(console, "error", () => {});
  t.mock.timers.tick(30_000);
  await f.t.finishInProgressScheduledFunctions();
  errors.mock.restore();
  assert.equal(errors.mock.callCount(), 1);
  assert.match(String(errors.mock.calls[0].arguments[1]), /HTTP 503/);
  assert.equal(http.mock.callCount(), 1);
  assert.deepEqual((await jobs()).map(j => j.state.kind), ["success", "failed"]);
  assert.ok((await f.read(true))?.events.length);
  assert.doesNotMatch(JSON.stringify(await jobs()), /test-only|private diagnostic/);
  http.mock.mockImplementation(async () => { throw new Error("sensitive transport details"); });
  await assert.rejects(f.t.action(internal.worldDisplayPages.refresh, {}), {
    message: "Orbit Pages refresh request failed",
  });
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
