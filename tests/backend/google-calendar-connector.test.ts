import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { convexTest, type TestConvex } from "convex-test";
import { decryptSecret } from "../../convex/_connectorCrypto";
import { api, internal } from "../../convex/_generated/api";
import type { Doc } from "../../convex/_generated/dataModel";
import { fakeFetch, modules, NOW, schema, seedGoogleConnector, runSyncJob, setupEnv } from "./_googleCalendarFixture";

describe("staging import removal", () => {
  it("drops the callerless calendar staging tables", () => {
    for (const table of ["eventImportBatches", "eventImportCandidates", "eventImportCandidateFields"]) {
      assert.equal(table in schema.tables, false, table);
    }
  });
});

describe("withGoogleToken", () => {
  beforeEach(setupEnv);
  const page = () => Response.json({ items: [], nextSyncToken: "sync-1", timeZone: "America/New_York" });

  it("refreshes once on 401, stores the new token, and retries", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, credentialId } = await seedGoogleConnector(t, { direction: "import" });
    const fake = fakeFetch(({ url, authorization }) => {
      if (url.href === "https://oauth2.googleapis.com/token") return Response.json({ access_token: "new-access", expires_in: 1800 });
      return authorization === "Bearer old-access" ? new Response("", { status: 401 }) : page();
    });
    await runSyncJob(t, { connectorId, kind: "import_poll" });
    fake.restore();
    assert.deepEqual(fake.calls.map((c) => c.authorization ?? c.url.pathname), ["Bearer old-access", "/token", "Bearer new-access"]);
    const credential = await t.run((ctx) => ctx.db.get(credentialId));
    assert.equal(await decryptSecret(credential!.encryptedAccessToken), "new-access");
    assert.equal(credential!.accessTokenExpiresAt, NOW + 1_800_000);
  });

  it("refresh refused sets needs_reauth and does not retry again", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId } = await seedGoogleConnector(t, { direction: "import" });
    const fake = fakeFetch(({ url }) => url.pathname === "/token"
      ? Response.json({ error: "invalid_grant" }, { status: 400 })
      : new Response("", { status: 401 }));
    await runSyncJob(t, { connectorId, kind: "import_poll" });
    fake.restore();
    assert.equal(fake.calls.filter((c) => c.url.pathname === "/token").length, 1);
    assert.equal(fake.calls.length, 2);
    const connector = (await t.run((ctx) => ctx.db.get(connectorId)))!;
    assert.equal(connector.state, "needs_reauth");
    assert.equal(connector.lastError, "GOOGLE_REAUTH_REQUIRED");
  });

  it("a second 401 after a successful refresh fails the job without another refresh", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId } = await seedGoogleConnector(t, { direction: "import" });
    const fake = fakeFetch(({ url }) => url.pathname === "/token"
      ? Response.json({ access_token: "new-access", expires_in: 3600 })
      : new Response("", { status: 401 }));
    const job = await runSyncJob(t, { connectorId, kind: "import_poll" });
    fake.restore();
    assert.equal(fake.calls.length, 3);
    assert.notEqual(job.state, "done");
    assert.equal(job.lastError, "GOOGLE_API_401");
  });

  it("transient refresh failure keeps the connector active", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId } = await seedGoogleConnector(t, { direction: "import" });
    const fake = fakeFetch(({ url }) => url.pathname === "/token" ? new Response("", { status: 503 }) : new Response("", { status: 401 }));
    const job = await runSyncJob(t, { connectorId, kind: "import_poll" });
    fake.restore();
    assert.deepEqual(fake.calls.map((c) => c.authorization ?? c.url.pathname), ["Bearer old-access", "/token"]);
    assert.equal(job.lastError, "GOOGLE_TOKEN_503");
    assert.equal((await t.run((ctx) => ctx.db.get(connectorId)))!.state, "active");
  });

  it("a refused client is an operator fault: the connector stays active", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId } = await seedGoogleConnector(t, { direction: "import" });
    const fake = fakeFetch(({ url }) => url.pathname === "/token" ? Response.json({ error: "invalid_client" }, { status: 401 }) : new Response("", { status: 401 }));
    const job = await runSyncJob(t, { connectorId, kind: "import_poll" });
    fake.restore();
    assert.equal(job.lastError, "GOOGLE_TOKEN_401");
    const connector = (await t.run((ctx) => ctx.db.get(connectorId)))!;
    assert.deepEqual([connector.state, connector.lastError], ["active", undefined]);
  });

  it("a revoked credential parks the connector without calling Google", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, credentialId } = await seedGoogleConnector(t, { direction: "import" });
    await t.run((ctx) => ctx.db.patch(credentialId, { state: "revoked" }));
    const fake = fakeFetch(() => page());
    const job = await runSyncJob(t, { connectorId, kind: "import_poll" });
    fake.restore();
    assert.equal(fake.calls.length, 0);
    assert.equal(job.lastError, "GOOGLE_REAUTH_REQUIRED");
    assert.equal((await t.run((ctx) => ctx.db.get(connectorId)))!.state, "needs_reauth");
  });

  it("refreshes before the call when the stored token has expired", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, credentialId } = await seedGoogleConnector(t, { direction: "import" });
    await t.run((ctx) => ctx.db.patch(credentialId, { accessTokenExpiresAt: NOW - 1 }));
    const fake = fakeFetch(({ url }) => url.pathname === "/token" ? Response.json({ access_token: "new-access", expires_in: 3600 }) : page());
    await runSyncJob(t, { connectorId, kind: "import_poll" });
    fake.restore();
    assert.deepEqual(fake.calls.map((c) => c.authorization ?? c.url.pathname), ["/token", "Bearer new-access"]);
  });

  it("does nothing when the kind flag is off", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId } = await seedGoogleConnector(t, { direction: "import" });
    process.env.VRDEX_CONNECTOR_GOOGLE_CALENDAR_ENABLED = "false";
    const fake = fakeFetch(() => page());
    const job = await runSyncJob(t, { connectorId, kind: "import_poll" });
    fake.restore();
    assert.equal(fake.calls.length, 0);
    assert.notEqual(job.state, "done");
    assert.equal(job.lastError, "CONNECTOR_KIND_DISABLED");
  });

  it("an unreadable stored token fails with a code and leaves the connector alone", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId } = await seedGoogleConnector(t, { direction: "import" });
    process.env.VRDEX_CONNECTOR_TOKEN_KEY = "B".repeat(43) + "=";
    const fake = fakeFetch(() => page());
    const job = await runSyncJob(t, { connectorId, kind: "import_poll" });
    fake.restore();
    assert.equal(fake.calls.length, 0);
    assert.equal(job.lastError, "CONNECTOR_CREDENTIAL_UNREADABLE");
    const connector = (await t.run((ctx) => ctx.db.get(connectorId)))!;
    assert.deepEqual([connector.state, connector.lastError], ["active", undefined]);
  });

  it("marks every live connector on the refused credential, and only those", async () => {
    const t = convexTest({ schema, modules });
    const first = await seedGoogleConnector(t, { direction: "import" });
    const other = await seedGoogleConnector(t, { direction: "import", target: { calendarId: "cal-2" } });
    const sibling = await t.run((ctx) => ctx.db.insert("eventConnectors", {
      communityProfileId: first.communityProfileId, kind: "google_calendar", direction: "export", mode: "hold", authorityUserId: first.staffUserId,
      credentialId: first.credentialId, target: { calendarId: "cal-3" }, state: "active", createdAt: NOW, updatedAt: NOW,
    }));
    const fake = fakeFetch(({ url }) => url.pathname === "/token" ? Response.json({ error: "invalid_grant" }, { status: 400 }) : new Response("", { status: 401 }));
    await runSyncJob(t, { connectorId: first.connectorId, kind: "import_poll" });
    fake.restore();
    const states = await t.run(async (ctx) => Promise.all([first.connectorId, sibling, other.connectorId].map(async (id) => (await ctx.db.get(id))!.state)));
    assert.deepEqual(states, ["needs_reauth", "needs_reauth", "active"]);
  });
});

describe("google calendar connect", () => {
  beforeEach(setupEnv);
  const grant = { accessToken: "a", refreshToken: "rt", expiresAt: NOW + 3_600_000, scopes: ["https://www.googleapis.com/auth/calendar.calendarlist.readonly", "https://www.googleapis.com/auth/calendar.events"], externalAccountId: "google-sub-2" };

  it("stores an encrypted credential for an authorised staffer", async () => {
    const t = convexTest({ schema, modules });
    const { staffUserId } = await seedGoogleConnector(t, { direction: "import" });
    const { credentialId } = await t.action(internal.googleCalendarConnector.storeCredential, { actorUserId: staffUserId, communitySlug: "basic-nights", ...grant });
    const credential = (await t.run((ctx) => ctx.db.get(credentialId)))!;
    assert.notEqual(credential.encryptedRefreshToken, "rt");
    assert.equal(await decryptSecret(credential.encryptedRefreshToken), "rt");
    assert.equal(credential.ownerUserId, staffUserId);
  });

  it("refuses a user without manage_integrations", async () => {
    const t = convexTest({ schema, modules });
    const { outsiderUserId } = await seedGoogleConnector(t, { direction: "import" });
    await assert.rejects(t.query(internal.googleCalendarConnector.authorizeConnect, { actorUserId: outsiderUserId, communitySlug: "basic-nights" }), /CONNECTOR_FORBIDDEN/);
  });

  it("refuses while the kind flag is off", async () => {
    const t = convexTest({ schema, modules });
    const { staffUserId } = await seedGoogleConnector(t, { direction: "import" });
    process.env.VRDEX_CONNECTOR_GOOGLE_CALENDAR_ENABLED = "false";
    await assert.rejects(t.query(internal.googleCalendarConnector.authorizeConnect, { actorUserId: staffUserId, communitySlug: "basic-nights" }), /CONNECTOR_KIND_DISABLED/);
  });

  it("reconnect swaps the credential, reactivates, and enqueues reconcile", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, credentialId: old } = await seedGoogleConnector(t, {
      direction: "import", state: "needs_reauth", target: { calendarId: "cal-1", calendarName: "Events", syncToken: "sync-1", watchChannelId: "ch-1", watchResourceId: "res-1", watchExpiresAt: NOW + 1000, watchRenewedAt: NOW - 1000 },
    });
    // A second staffer reconnects; the runner checks the authority's role, so it moves to them.
    const otherStaff = await t.run(async (ctx) => {
      const userId = await ctx.db.insert("users", { clerkUserId: "staff-2" });
      const role = (await ctx.db.query("communityRoles").collect())[0];
      await ctx.db.insert("communityAuthorities", { communityProfileId: role.communityProfileId, subjectTokenIdentifier: "test|staff-2", subject: { tokenIdentifier: "test|staff-2", issuer: "test", subject: "staff-2" }, roleId: role._id, state: "active", grantedAt: NOW, updatedAt: NOW });
      await ctx.db.patch(connectorId, { lastError: "GOOGLE_REAUTH_REQUIRED" });
      return userId;
    });
    const { credentialId } = await t.action(internal.googleCalendarConnector.storeCredential, { actorUserId: otherStaff, communitySlug: "basic-nights", connectorId, ...grant });
    const connector = (await t.run((ctx) => ctx.db.get(connectorId)))!;
    assert.notEqual(credentialId, old);
    assert.equal(connector.credentialId, credentialId);
    assert.equal(connector.state, "active");
    assert.equal(connector.authorityUserId, otherStaff);
    assert.equal(connector.lastError, undefined);
    // A different Google account: the old sync token is not valid for it.
    assert.deepEqual(connector.target, { calendarId: "cal-1", calendarName: "Events" });
    assert.equal((await t.run((ctx) => ctx.db.get(old)))!.state, "revoked");
    assert.ok((await t.run((ctx) => ctx.db.query("eventSyncJobs").collect())).some((j) => j.kind === "reconcile" && j.state === "pending"));
  });

  it("reconnect keeps a credential another live connector still uses, and the same account keeps its sync token", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, staffUserId, credentialId: old } = await seedGoogleConnector(t, { direction: "import", state: "needs_reauth", target: { calendarId: "cal-1", syncToken: "sync-1" } });
    // The other connector sits in a second community the same staffer runs.
    const otherCommunity = await t.run((ctx) => ctx.db.insert("profiles", { slug: "other-nights", displayName: "Other Nights", sortName: "other nights", profileType: "community", community: { categoryTags: [] }, aliases: [], tags: [], claimState: "unclaimed", publicationState: "published", publicSurfacingState: "public", creationSource: "community", updatedAt: NOW }));
    await t.run((ctx) => ctx.db.insert("eventConnectors", {
      communityProfileId: otherCommunity, kind: "google_calendar", direction: "export", mode: "autopublish", authorityUserId: staffUserId,
      credentialId: old, target: { calendarId: "cal-2" }, state: "needs_reauth", createdAt: NOW, updatedAt: NOW,
    }));
    await t.action(internal.googleCalendarConnector.storeCredential, { actorUserId: staffUserId, communitySlug: "basic-nights", connectorId, ...grant, externalAccountId: "google-sub-1" });
    assert.equal((await t.run((ctx) => ctx.db.get(old)))!.state, "active");
    assert.deepEqual((await t.run((ctx) => ctx.db.get(connectorId)))!.target, { calendarId: "cal-1", syncToken: "sync-1" });
  });

  it("reconnect refuses a removed connector", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, staffUserId, credentialId: old } = await seedGoogleConnector(t, { direction: "import", state: "removed" });
    await assert.rejects(t.action(internal.googleCalendarConnector.storeCredential, { actorUserId: staffUserId, communitySlug: "basic-nights", connectorId, ...grant }), /CONNECTOR_NOT_FOUND/);
    assert.equal((await t.run((ctx) => ctx.db.get(connectorId)))!.credentialId, old);
    assert.equal((await t.run((ctx) => ctx.db.query("connectorCredentials").collect())).length, 1);
  });

  it("lists calendars only for the credential's owner", async () => {
    const t = convexTest({ schema, modules });
    const { credentialId } = await seedGoogleConnector(t, { direction: "import" });
    const as = (subject: string) => t.withIdentity({ subject, issuer: "test", tokenIdentifier: `test|${subject}`, emailVerified: true });
    const fake = fakeFetch(() => Response.json({ items: [{ id: "cal-1", summary: "Events", primary: true, accessRole: "owner" }] }));
    await assert.rejects(as("outsider").action(api.googleCalendarConnector.listCalendars, { credentialId }), /CONNECTOR_FORBIDDEN/);
    assert.equal(fake.calls.length, 0);
    assert.deepEqual(await as("staff").action(api.googleCalendarConnector.listCalendars, { credentialId }), [{ id: "cal-1", summary: "Events", primary: true }]);
    fake.restore();
    assert.equal(await t.query(api.googleCalendarConnector.enabled, {}), true);
  });
});

describe("google calendar credential lifecycle", () => {
  beforeEach(setupEnv);
  const DAY = 86_400_000;
  const reauthKey = (credentialId: string) => `google_reauth:${credentialId}`;
  const reauthAlert = (t: TestConvex<typeof schema>, credentialId: string) =>
    t.run((ctx) => ctx.db.query("opsAlerts").withIndex("by_key", (q) => q.eq("key", reauthKey(credentialId))).unique());
  const as = (t: TestConvex<typeof schema>, subject: string) => t.withIdentity({ subject, issuer: "test", tokenIdentifier: `test|${subject}`, emailVerified: true });
  const grant = { accessToken: "a", refreshToken: "rt", expiresAt: NOW + 3_600_000, scopes: [], externalAccountId: "organiser@example.com" };
  const refused = () => fakeFetch(({ url }) => url.pathname === "/token" ? Response.json({ error: "invalid_grant" }, { status: 400 }) : new Response("", { status: 401 }));
  const sibling = (t: TestConvex<typeof schema>, first: Awaited<ReturnType<typeof seedGoogleConnector>>, state: Doc<"eventConnectors">["state"]) => t.run((ctx) => ctx.db.insert("eventConnectors", {
    communityProfileId: first.communityProfileId, kind: "google_calendar", direction: "export", mode: "hold", authorityUserId: first.staffUserId,
    credentialId: first.credentialId, target: { calendarId: "cal-2" }, state, createdAt: NOW, updatedAt: NOW,
  }));

  it("Disconnect revokes a credential nothing else uses", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, credentialId } = await seedGoogleConnector(t, { direction: "import" });
    await as(t, "staff").mutation(api.eventConnectors.remove, { connectorId });
    assert.equal((await t.run((ctx) => ctx.db.get(credentialId)))!.state, "revoked");
  });

  it("Disconnect keeps a shared credential until its last connector goes", async () => {
    const t = convexTest({ schema, modules });
    const first = await seedGoogleConnector(t, { direction: "import" });
    const other = await sibling(t, first, "active");
    await as(t, "staff").mutation(api.eventConnectors.remove, { connectorId: first.connectorId });
    assert.equal((await t.run((ctx) => ctx.db.get(first.credentialId)))!.state, "active");
    await as(t, "staff").mutation(api.eventConnectors.remove, { connectorId: other });
    assert.equal((await t.run((ctx) => ctx.db.get(first.credentialId)))!.state, "revoked");
  });

  it("a refused grant emails ops with IDs only, and reconnecting closes the alert", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, communityProfileId, credentialId, staffUserId } = await seedGoogleConnector(t, { direction: "import" });
    const fake = refused();
    await runSyncJob(t, { connectorId, kind: "import_poll" });
    fake.restore();
    assert.equal((await reauthAlert(t, credentialId))?.resolvedAt, undefined);
    assert.ok(await reauthAlert(t, credentialId));
    const emails = await t.run(async (ctx) => (await ctx.db.system.query("_scheduled_functions").collect()).filter((fn) => fn.name.includes("opsAlertEmail")).map((fn) => fn.args[0] as { subject: string; body: string }));
    assert.deepEqual(emails.map((email) => email.subject), ["[VRDex ops] Google Calendar connector needs reconnecting"]);
    assert.ok(emails[0].body.includes(connectorId) && emails[0].body.includes(communityProfileId));
    assert.ok(!emails[0].body.includes("cal-1") && !emails[0].body.includes("GOOGLE"));
    await t.action(internal.googleCalendarConnector.storeCredential, { actorUserId: staffUserId, communitySlug: "basic-nights", connectorId, ...grant });
    assert.equal((await reauthAlert(t, credentialId))?.resolvedAt, NOW);
  });

  it("a refused grant no connector is using sends no alert", async () => {
    const t = convexTest({ schema, modules });
    const { credentialId } = await seedGoogleConnector(t, { direction: "import", state: "removed" });
    await t.mutation(internal.googleCalendarConnector.markNeedsReauth, { credentialId, error: "GOOGLE_REAUTH_REQUIRED" });
    assert.equal(await reauthAlert(t, credentialId), null);
  });

  it("the reauth alert stays open while another connector on the credential is still parked", async () => {
    const t = convexTest({ schema, modules });
    const first = await seedGoogleConnector(t, { direction: "import" });
    await sibling(t, first, "active");
    const fake = refused();
    await runSyncJob(t, { connectorId: first.connectorId, kind: "import_poll" });
    fake.restore();
    await t.action(internal.googleCalendarConnector.storeCredential, { actorUserId: first.staffUserId, communitySlug: "basic-nights", connectorId: first.connectorId, ...grant });
    const alert = await reauthAlert(t, first.credentialId);
    assert.ok(alert);
    assert.equal(alert.resolvedAt, undefined);
    assert.equal((await t.run((ctx) => ctx.db.get(first.credentialId)))!.state, "active");
  });

  it("removing the last connector closes the reauth alert with the revoke", async () => {
    const t = convexTest({ schema, modules });
    const { connectorId, credentialId } = await seedGoogleConnector(t, { direction: "import" });
    const fake = refused();
    await runSyncJob(t, { connectorId, kind: "import_poll" });
    fake.restore();
    await as(t, "staff").mutation(api.eventConnectors.remove, { connectorId });
    assert.equal((await reauthAlert(t, credentialId))?.resolvedAt, NOW);
  });

  const pendingReconciles = (t: TestConvex<typeof schema>) =>
    t.run(async (ctx) => (await ctx.db.query("eventSyncJobs").collect()).filter((j) => j.kind === "reconcile" && j.state === "pending").length);

  it("the daily sweep queues one reconcile per importing connector", async () => {
    const t = convexTest({ schema, modules });
    await seedGoogleConnector(t, { direction: "import" });
    await seedGoogleConnector(t, { direction: "bidirectional" });
    await seedGoogleConnector(t, { direction: "export" });
    await seedGoogleConnector(t, { direction: "import", state: "paused" });
    await t.mutation(internal.googleCalendarConnector.dailySweep, {});
    await t.mutation(internal.googleCalendarConnector.dailySweep, {});
    assert.equal(await pendingReconciles(t), 2);
  });

  it("the daily sweep does nothing with either flag off", async () => {
    for (const flag of ["VRDEX_EVENT_CONNECTORS_ENABLED", "VRDEX_CONNECTOR_GOOGLE_CALENDAR_ENABLED"]) {
      process.env.VRDEX_EVENT_CONNECTORS_ENABLED = "true";
      process.env.VRDEX_CONNECTOR_GOOGLE_CALENDAR_ENABLED = "true";
      const t = convexTest({ schema, modules });
      const { credentialId } = await seedGoogleConnector(t, { direction: "import", state: "removed" });
      await seedGoogleConnector(t, { direction: "import" });
      await t.run((ctx) => ctx.db.patch(credentialId, { createdAt: NOW - 2 * DAY }));
      process.env[flag] = "false";
      await t.mutation(internal.googleCalendarConnector.dailySweep, {});
      assert.equal(await pendingReconciles(t), 0);
      assert.equal((await t.run((ctx) => ctx.db.get(credentialId)))!.state, "active");
    }
  });

  it("the daily sweep retires only a day-old Google credential no live connector uses", async () => {
    const t = convexTest({ schema, modules });
    const live = await seedGoogleConnector(t, { direction: "import" });
    const removed = await seedGoogleConnector(t, { direction: "import", state: "removed" });
    const ids = await t.run(async (ctx) => {
      const { _id, _creationTime, ...row } = (await ctx.db.get(live.credentialId))!;
      await ctx.db.patch(live.credentialId, { createdAt: NOW - 2 * DAY });
      await ctx.db.patch(removed.credentialId, { createdAt: NOW - 2 * DAY });
      return {
        abandoned: await ctx.db.insert("connectorCredentials", { ...row, createdAt: NOW - 2 * DAY }),
        recent: await ctx.db.insert("connectorCredentials", { ...row, createdAt: NOW - DAY + 1 }),
        notion: await ctx.db.insert("connectorCredentials", { ...row, provider: "notion", createdAt: NOW - 2 * DAY }),
      };
    });
    await t.mutation(internal.googleCalendarConnector.dailySweep, {});
    const states = await t.run(async (ctx) => Promise.all([live.credentialId, removed.credentialId, ids.abandoned, ids.recent, ids.notion].map(async (id) => (await ctx.db.get(id))!.state)));
    assert.deepEqual(states, ["active", "revoked", "revoked", "active", "active"]);
  });
});
