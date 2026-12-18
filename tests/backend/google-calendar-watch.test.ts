import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { convexTest, type TestConvex } from "convex-test";
import { internal } from "../../convex/_generated/api";
import type { Doc } from "../../convex/_generated/dataModel";
import { reportStaleWatches, watchChannelToken, type OpsAlert } from "../../convex/_googleCalendar";
import { fakeFetch, modules, NOW, schema, seedGoogleConnector, runSyncJob, setupEnv } from "./_googleCalendarFixture";

describe("google calendar watch channels", () => {
  beforeEach(setupEnv);
  const notify = async (t: TestConvex<typeof schema>, headers: Record<string, string>) =>
    t.fetch("/connectors/google/notify", { method: "POST", headers });
  const pendingPolls = (t: TestConvex<typeof schema>) =>
    t.run(async (ctx) => (await ctx.db.query("eventSyncJobs").collect()).filter((j) => j.kind === "import_poll" && j.state === "pending").length);

  it("enqueues one poll for an authenticated notification and dedupes repeats", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId } = await seedGoogleConnector(t, { direction: "import", target: { calendarId: "cal-1", watchChannelId: "chan-1", watchResourceId: "res-1", watchExpiresAt: NOW + 86_400_000 } });
    const headers = { "x-goog-channel-id": "chan-1", "x-goog-channel-token": await watchChannelToken(connectorId, "chan-1"), "x-goog-resource-state": "exists" };
    assert.equal((await notify(t, headers)).status, 200);
    assert.equal((await notify(t, headers)).status, 200);
    assert.equal(await pendingPolls(t), 1);
  });

  it("delays a notification's poll so a burst of them shares it", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId } = await seedGoogleConnector(t, { direction: "import" });
    await t.mutation(internal.googleCalendarConnector.enqueuePoll, { connectorId });
    const [job] = await t.run((ctx) => ctx.db.query("eventSyncJobs").collect());
    assert.equal(job.dueAt, NOW + 30_000);
  });

  it("reconcile reopens an expired channel and leaves a live one", async () => {
    const t = convexTest({ schema, modules });
    const channel = { watchChannelId: "chan-1", watchResourceId: "res-1" };
    const dead = await seedGoogleConnector(t, { direction: "import", target: { calendarId: "cal-1", ...channel, watchExpiresAt: NOW - 1 } });
    const live = await seedGoogleConnector(t, { direction: "import", target: { calendarId: "cal-2", ...channel, watchExpiresAt: NOW + 86_400_000 } });
    const fake = fakeFetch(({ url }) => {
      if (url.pathname.endsWith("/stop")) return new Response(null, { status: 204 });
      if (url.pathname.endsWith("/watch")) return Response.json({ resourceId: "res-2", expiration: String(NOW + 604_800_000) });
      return Response.json({ items: [], timeZone: "UTC" });
    });
    await runSyncJob(t, { connectorId: dead.connectorId, kind: "reconcile" });
    await runSyncJob(t, { connectorId: live.connectorId, kind: "reconcile" });
    fake.restore();
    assert.deepEqual(fake.calls.filter((c) => c.url.pathname.endsWith("/watch")).map((c) => c.url.pathname), ["/calendar/v3/calendars/cal-1/events/watch"]);
    assert.equal((await t.run((ctx) => ctx.db.get(dead.connectorId)))!.target.watchResourceId, "res-2");
  });

  it("rejects a bad token", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId } = await seedGoogleConnector(t, { direction: "import", target: { calendarId: "cal-1", watchChannelId: "chan-1" } });
    const response = await notify(t, { "x-goog-channel-id": "chan-1", "x-goog-channel-token": connectorId + ".forged", "x-goog-resource-state": "exists" });
    assert.equal(response.status, 401);
    assert.equal(await pendingPolls(t), 0);
  });

  it("ignores a stale channel and the initial sync message", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId } = await seedGoogleConnector(t, { direction: "import", target: { calendarId: "cal-1", watchChannelId: "chan-2" } });
    const stale = { "x-goog-channel-id": "chan-1", "x-goog-channel-token": await watchChannelToken(connectorId, "chan-1"), "x-goog-resource-state": "exists" };
    const sync = { "x-goog-channel-id": "chan-2", "x-goog-channel-token": await watchChannelToken(connectorId, "chan-2"), "x-goog-resource-state": "sync" };
    assert.equal((await notify(t, stale)).status, 200);
    assert.equal((await notify(t, sync)).status, 200);
    assert.equal(await pendingPolls(t), 0);
  });

  // Ruling C18.
  it("ignores an export-only connector, and everything while connectors are off", async () => {
    const t = convexTest({ schema, modules });
    const exporting = await seedGoogleConnector(t, { direction: "export", target: { calendarId: "cal-1", watchChannelId: "chan-1" } });
    const importing = await seedGoogleConnector(t, { direction: "import", target: { calendarId: "cal-2", watchChannelId: "chan-2" } });
    const headers = async (connectorId: string, channelId: string) => ({ "x-goog-channel-id": channelId, "x-goog-channel-token": await watchChannelToken(connectorId, channelId), "x-goog-resource-state": "exists" });
    assert.equal((await notify(t, await headers(exporting.connectorId, "chan-1"))).status, 200);
    process.env.VRDEX_EVENT_CONNECTORS_ENABLED = "false";
    assert.equal((await notify(t, await headers(importing.connectorId, "chan-2"))).status, 200);
    assert.equal(await pendingPolls(t), 0);
  });

  it("ignores a valid token on the current channel of a removed or paused connector", async () => {
    const t = convexTest({ schema, modules });
    for (const [state, channelId] of [["removed", "chan-1"], ["paused", "chan-2"]] as const) {
      const { connectorId } = await seedGoogleConnector(t, { direction: "import", state, target: { calendarId: "cal-1", watchChannelId: channelId } });
      const response = await notify(t, { "x-goog-channel-id": channelId, "x-goog-channel-token": await watchChannelToken(connectorId, channelId), "x-goog-resource-state": "exists" });
      assert.equal(response.status, 200);
    }
    assert.equal((await t.run((ctx) => ctx.db.query("eventSyncJobs").collect())).length, 0);
  });

  it("rejects a token whose connector id is not one", async () => {
    const t = convexTest({ schema, modules });
    const response = await notify(t, { "x-goog-channel-id": "chan-1", "x-goog-channel-token": await watchChannelToken("not-an-id", "chan-1"), "x-goog-resource-state": "exists" });
    assert.equal(response.status, 401);
  });

  it("renews a watch with a day or less left and leaves fresher ones", async () => {
    const t = convexTest({ schema, modules });
    const due = await seedGoogleConnector(t, { direction: "bidirectional", target: { calendarId: "cal-1", watchChannelId: "old-chan", watchResourceId: "old-res", watchExpiresAt: NOW + 43_200_000 } });
    await seedGoogleConnector(t, { direction: "bidirectional", target: { calendarId: "cal-2", watchChannelId: "fresh-chan", watchResourceId: "fresh-res", watchExpiresAt: NOW + 3 * 86_400_000 } });
    const fake = fakeFetch(({ url }) => url.pathname.endsWith("/stop") ? new Response(null, { status: 204 }) : Response.json({ resourceId: "new-res", expiration: String(NOW + 604_800_000) }));
    await t.action(internal.googleCalendarConnector.renewWatches, {});
    fake.restore();
    assert.deepEqual(fake.calls.map((c) => c.url.pathname), ["/calendar/v3/channels/stop", "/calendar/v3/calendars/cal-1/events/watch"]);
    assert.deepEqual(fake.calls[0].body, { id: "old-chan", resourceId: "old-res" });
    const watch = fake.calls[1].body as { id: string; token: string; address: string; type: string };
    assert.equal(watch.address, "https://convex.test/connectors/google/notify");
    assert.equal(watch.type, "web_hook");
    assert.equal(watch.token, await watchChannelToken(due.connectorId, watch.id));
    const target = (await t.run((ctx) => ctx.db.get(due.connectorId)))!.target;
    assert.equal(target.watchChannelId, watch.id);
    assert.equal(target.watchResourceId, "new-res");
    assert.equal(target.watchExpiresAt, NOW + 604_800_000);
    assert.equal(target.watchRenewedAt, NOW);
  });

  it("renewal opens a missing watch with a week's ttl and skips connectors that do not import", async () => {
    const t = convexTest({ schema, modules });
    await seedGoogleConnector(t, { direction: "import", target: { calendarId: "cal-1" } });
    await seedGoogleConnector(t, { direction: "export", target: { calendarId: "cal-2" } });
    await seedGoogleConnector(t, { direction: "import", state: "paused", target: { calendarId: "cal-3" } });
    const fake = fakeFetch(() => Response.json({ resourceId: "new-res", expiration: String(NOW + 604_800_000) }));
    await t.action(internal.googleCalendarConnector.renewWatches, {});
    fake.restore();
    assert.deepEqual(fake.calls.map((c) => c.url.pathname), ["/calendar/v3/calendars/cal-1/events/watch"]);
    assert.deepEqual((fake.calls[0].body as { params: unknown }).params, { ttl: "604800" });
  });

  it("the poll cron covers only active import and bidirectional connectors", async () => {
    const t = convexTest({ schema, modules });
    await seedGoogleConnector(t, { direction: "import" });
    await seedGoogleConnector(t, { direction: "bidirectional" });
    await seedGoogleConnector(t, { direction: "export" });
    await seedGoogleConnector(t, { direction: "import", state: "needs_reauth" });
    await t.mutation(internal.googleCalendarConnector.enqueuePolls, {});
    assert.equal(await pendingPolls(t), 2);
  });
});

describe("google calendar watch staleness alert", () => {
  beforeEach(setupEnv);
  const DAY = 86_400_000;
  const connector = (id: string, fields: { direction?: string; state?: string; target?: Record<string, unknown>; createdAt?: number }) => ({
    _id: id, kind: "google_calendar", direction: fields.direction ?? "import", state: fields.state ?? "active",
    communityProfileId: "community-1", target: { calendarId: "cal-1", ...fields.target }, createdAt: fields.createdAt ?? NOW - 30 * DAY, updatedAt: NOW,
  }) as unknown as Doc<"eventConnectors">;
  const alertKey = (connectorId: string) => `google_watch_renewal_stale:${connectorId}`;
  const opsAlert = (t: TestConvex<typeof schema>, connectorId: string) =>
    t.run((ctx) => ctx.db.query("opsAlerts").withIndex("by_key", (q) => q.eq("key", alertKey(connectorId))).unique());
  const sends = (t: TestConvex<typeof schema>) => t.run(async (ctx) =>
    (await ctx.db.system.query("_scheduled_functions").collect()).filter((fn) => fn.name.includes("opsAlertEmail")).map((fn) => (fn.args[0] as { subject: string; body: string })));

  it("alerts on an expired or unrenewed watch, resolves every other connector, and counts the alerts", async () => {
    const sent: OpsAlert[] = [];
    const resolved: string[] = [];
    const count = await reportStaleWatches([
      connector("expired", { target: { watchExpiresAt: NOW - 1, watchRenewedAt: NOW - DAY } }),
      connector("unrenewed", { direction: "bidirectional", target: { watchExpiresAt: NOW + DAY, watchRenewedAt: NOW - 7 * DAY } }),
      connector("never-watched", { target: {} }),
      connector("healthy", { target: { watchExpiresAt: NOW + 6 * DAY, watchRenewedAt: NOW - DAY } }),
      connector("export-only", { direction: "export", target: { watchExpiresAt: NOW - 1 } }),
      connector("needs-reauth", { state: "needs_reauth", target: { watchExpiresAt: NOW - 1 } }),
      connector("new-no-watch-yet", { target: {}, createdAt: NOW - DAY }),
    ], NOW, async (alert) => { sent.push(alert); }, async (key) => { resolved.push(key); });
    assert.equal(count, 3);
    assert.deepEqual(sent.map((alert) => alert.key), [
      "google_watch_renewal_stale:expired",
      "google_watch_renewal_stale:unrenewed",
      "google_watch_renewal_stale:never-watched",
    ]);
    assert.ok(sent.every((alert) => alert.subject === "Google Calendar watch renewal stale"));
    assert.match(sent[0].body, /expired/);
    assert.deepEqual(resolved, [
      "google_watch_renewal_stale:healthy",
      "google_watch_renewal_stale:export-only",
      "google_watch_renewal_stale:needs-reauth",
      "google_watch_renewal_stale:new-no-watch-yet",
    ]);
  });

  it("names the connector, community, watch times, and last error in the body", async () => {
    const sent: OpsAlert[] = [];
    await reportStaleWatches([{ ...connector("expired", { target: { watchExpiresAt: NOW - 1, watchRenewedAt: NOW - DAY } }), lastError: "GOOGLE_API_500" }], NOW, async (alert) => { sent.push(alert); }, async () => {});
    for (const part of ["expired", "community-1", new Date(NOW - 1).toISOString(), new Date(NOW - DAY).toISOString(), "GOOGLE_API_500"]) assert.ok(sent[0].body.includes(part), part);
  });

  it("one failed renewal is recorded and alerted, the others renew, and every other alert closes", async () => {
    const t = convexTest({ schema, modules });
    const expired = { watchChannelId: "old-chan", watchResourceId: "old-res", watchExpiresAt: NOW - 1, watchRenewedAt: NOW - 8 * DAY };
    const failing = await seedGoogleConnector(t, { direction: "import", target: { calendarId: "cal-1", ...expired } });
    const renewed = await seedGoogleConnector(t, { direction: "import", target: { calendarId: "cal-2", ...expired } });
    const removed = await seedGoogleConnector(t, { direction: "import", state: "removed", target: { calendarId: "cal-3", ...expired } });
    await t.run(async (ctx) => {
      for (const { connectorId } of [renewed, removed]) await ctx.db.insert("opsAlerts", { key: alertKey(connectorId), lastSentAt: NOW - DAY });
    });
    const fake = fakeFetch(({ url }) => {
      if (url.pathname.endsWith("/stop")) return new Response(null, { status: 204 });
      return url.pathname.includes("/cal-1/") ? new Response('{"error":"secret body"}', { status: 500 }) : Response.json({ resourceId: "new-res", expiration: String(NOW + 7 * DAY) });
    });
    await t.action(internal.googleCalendarConnector.renewWatches, {});
    fake.restore();
    assert.equal((await t.run((ctx) => ctx.db.get(failing.connectorId)))!.lastError, "GOOGLE_API_500");
    assert.equal((await t.run((ctx) => ctx.db.get(renewed.connectorId)))!.target.watchRenewedAt, NOW);
    assert.equal((await t.run((ctx) => ctx.db.get(removed.connectorId)))!.target.watchRenewedAt, NOW - 8 * DAY);
    assert.equal((await opsAlert(t, failing.connectorId))?.resolvedAt, undefined);
    assert.equal((await opsAlert(t, renewed.connectorId))?.resolvedAt, NOW);
    assert.equal((await opsAlert(t, removed.connectorId))?.resolvedAt, NOW);
    const emails = await sends(t);
    assert.deepEqual(emails.map((email) => email.subject).sort(), [
      "[VRDex ops] Google Calendar watch renewal stale",
      `[VRDex ops] Resolved: ${alertKey(removed.connectorId)}`,
      `[VRDex ops] Resolved: ${alertKey(renewed.connectorId)}`,
    ].sort());
    const alert = emails.find((email) => email.subject.endsWith("stale"))!;
    assert.ok(alert.body.includes(failing.connectorId) && alert.body.includes("GOOGLE_API_500"));
    assert.ok(!alert.body.includes("secret body"));
  });

  it("keeps a rejected Google call to a code, with no URL or calendar ID in lastError or the alert", async () => {
    const t = convexTest({ schema, modules });
    const calendarId = "organiser@example.com";
    const { connectorId } = await seedGoogleConnector(t, { direction: "import", target: { calendarId, watchExpiresAt: NOW - 1 } });
    const fake = fakeFetch(({ url }) => { throw new TypeError(`fetch failed: ${url.href} ${calendarId}`); });
    await t.action(internal.googleCalendarConnector.renewWatches, {});
    fake.restore();
    // A transport failure is not a 401: no refresh follows it.
    assert.deepEqual(fake.calls.map((c) => c.url.hostname + c.url.pathname), [`www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events/watch`]);
    const connector = (await t.run((ctx) => ctx.db.get(connectorId)))!;
    assert.deepEqual([connector.state, connector.lastError], ["active", "GOOGLE_API_UNREACHABLE"]);
    const [alert] = await sends(t);
    assert.ok(alert.body.includes("GOOGLE_API_UNREACHABLE"));
    assert.ok(!alert.body.includes(calendarId));
  });

  it("keeps a fetch that throws synchronously to a code", async () => {
    const t = convexTest({ schema, modules });
    const calendarId = "organiser@example.com";
    const { connectorId } = await seedGoogleConnector(t, { direction: "import", target: { calendarId, watchExpiresAt: NOW - 1 } });
    const original = globalThis.fetch;
    globalThis.fetch = () => { throw new TypeError(`invalid ${calendarId}`); };
    try {
      await t.action(internal.googleCalendarConnector.renewWatches, {});
    } finally {
      globalThis.fetch = original;
    }
    assert.equal((await t.run((ctx) => ctx.db.get(connectorId)))!.lastError, "GOOGLE_API_UNREACHABLE");
  });

  it("keeps a rejected token refresh to a code and leaves the connector active", async () => {
    const t = convexTest({ schema, modules });
    const calendarId = "organiser@example.com";
    const { connectorId, credentialId } = await seedGoogleConnector(t, { direction: "import", target: { calendarId, watchExpiresAt: NOW - 1 } });
    await t.run((ctx) => ctx.db.patch(credentialId, { accessTokenExpiresAt: NOW - 1 }));
    const fake = fakeFetch(({ url }) => { throw new TypeError(`fetch failed: ${url.href} ${calendarId}`); });
    await t.action(internal.googleCalendarConnector.renewWatches, {});
    fake.restore();
    assert.deepEqual(fake.calls.map((c) => c.url.pathname), ["/token"]);
    const connector = (await t.run((ctx) => ctx.db.get(connectorId)))!;
    assert.deepEqual([connector.state, connector.lastError], ["active", "GOOGLE_API_UNREACHABLE"]);
    assert.equal((await t.run((ctx) => ctx.db.get(credentialId)))!.state, "active");
  });

  it("keeps a connection lost mid-body to a code", async () => {
    const t = convexTest({ schema, modules });
    const calendarId = "organiser@example.com";
    const { connectorId } = await seedGoogleConnector(t, { direction: "import", target: { calendarId, watchExpiresAt: NOW - 1 } });
    const fake = fakeFetch(() => new Response(new ReadableStream({ start: (stream) => stream.error(new Error(`terminated ${calendarId}`)) })));
    await t.action(internal.googleCalendarConnector.renewWatches, {});
    fake.restore();
    assert.equal((await t.run((ctx) => ctx.db.get(connectorId)))!.lastError, "GOOGLE_API_RESPONSE");
  });

  it("an unreadable refresh token keeps its own code", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, credentialId } = await seedGoogleConnector(t, { direction: "import", target: { calendarId: "cal-1", watchExpiresAt: NOW - 1 } });
    await t.run((ctx) => ctx.db.patch(credentialId, { accessTokenExpiresAt: NOW - 1, encryptedRefreshToken: "not-a-cipher" }));
    const fake = fakeFetch(() => Response.json({}));
    await t.action(internal.googleCalendarConnector.renewWatches, {});
    fake.restore();
    assert.equal(fake.calls.length, 0);
    assert.equal((await t.run((ctx) => ctx.db.get(connectorId)))!.lastError, "CONNECTOR_CREDENTIAL_UNREADABLE");
  });

  it("does nothing while the kind flag is off", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId } = await seedGoogleConnector(t, { direction: "import", target: { calendarId: "cal-1", watchExpiresAt: NOW - 1 } });
    process.env.VRDEX_CONNECTOR_GOOGLE_CALENDAR_ENABLED = "false";
    const fake = fakeFetch(() => Response.json({ resourceId: "new-res", expiration: String(NOW + 7 * DAY) }));
    await t.action(internal.googleCalendarConnector.renewWatches, {});
    fake.restore();
    assert.equal(fake.calls.length, 0);
    assert.equal(await opsAlert(t, connectorId), null);
    assert.equal((await sends(t)).length, 0);
  });
});
