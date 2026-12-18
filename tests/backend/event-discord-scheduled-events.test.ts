import assert from "node:assert/strict";
import { it } from "node:test";
import { convexTest } from "convex-test";
import { api, internal } from "../../convex/_generated/api";
import {
  DAY,
  GUILD,
  ISSUER,
  LIVE,
  all,
  discordEvent,
  fakeDiscord,
  modules,
  said,
  schema,
  seed,
  staff,
} from "./_discordScheduledEventFixture";

const relayPost = (t: ReturnType<typeof convexTest>, body: unknown) => t.fetch("/discord-intake/relay", {
  method: "POST", headers: { authorization: "Bearer relay-secret", "content-type": "application/json" }, body: JSON.stringify(body),
});

it("relays a scheduled event to an import job on each matching connector", async () => {
  const t = convexTest({ schema, modules });
  const s = await seed(t, []);
  await t.run(async (ctx) => {
    const base = (await ctx.db.get(s.connectorId))!;
    const { _id, _creationTime, ...copy } = base;
    await ctx.db.insert("eventConnectors", { ...copy, direction: "export" });
    await ctx.db.insert("eventConnectors", { ...copy, state: "paused" });
    await ctx.db.insert("eventConnectors", { ...copy, target: { guildId: "999999999999999999" } });
  });
  const response = await relayPost(t, { kind: "scheduled_event", action: "update", guildId: GUILD, payload: discordEvent(s.now + DAY) });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { enqueued: 1 });
  const jobs = await all(t, "eventSyncJobs");
  assert.deepEqual(jobs.map((job) => [job.connectorId, job.kind, job.payload.action, job.payload.event.id]), [[s.connectorId, "import_item", "update", LIVE]]);
  assert.equal(typeof jobs[0].payload.receivedAt, "number");
});

it("relays nothing when the flag is off or the payload belongs to another guild", async () => {
  const t = convexTest({ schema, modules });
  const s = await seed(t, []);
  await relayPost(t, { kind: "scheduled_event", action: "update", guildId: GUILD, payload: discordEvent(s.now + DAY, { guild_id: "999999999999999999" }) });
  delete process.env.VRDEX_CONNECTOR_DISCORD_SCHEDULED_EVENTS_ENABLED;
  await relayPost(t, { kind: "scheduled_event", action: "update", guildId: GUILD, payload: discordEvent(s.now + DAY) });
  assert.deepEqual(await all(t, "eventSyncJobs"), []);
});

it("relays nothing for a payload that fails the parse or a guild ID that is not a snowflake", async () => {
  const t = convexTest({ schema, modules });
  const s = await seed(t, []);
  const relay = (guildId: string, payload: unknown) => t.mutation(internal.eventSyncKinds.discordScheduledEvents.relayScheduledEvent, { action: "update", guildId, payload, receivedAt: s.now });
  assert.equal(await relay(GUILD, discordEvent(s.now + DAY, { status: 9 })), 0);
  assert.equal(await relay("guild", discordEvent(s.now + DAY, { guild_id: "guild" })), 0);
  assert.deepEqual(await all(t, "eventSyncJobs"), []);
});

it("rejects a malformed scheduled event relay", async () => {
  const t = convexTest({ schema, modules });
  const s = await seed(t, []);
  const valid = { kind: "scheduled_event", action: "update", guildId: GUILD, payload: discordEvent(s.now + DAY) };
  for (const bad of [{ action: "archive" }, { guildId: "guild" }, { payload: null }, { payload: "text" }]) {
    const response = await relayPost(t, { ...valid, ...bad });
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { error: "invalid_request" });
  }
  assert.deepEqual(await all(t, "eventSyncJobs"), []);
});

it("answers the gateway's guild-only connector lookup", async () => {
  const t = convexTest({ schema, modules });
  const s = await seed(t, []);
  const response = await t.fetch(`/discord-intake/connectors?guildId=${GUILD}`, { headers: { authorization: "Bearer relay-secret" } });
  assert.deepEqual(await response.json(), { connectors: [{ connectorId: s.connectorId, kind: "discord_scheduled_events", direction: "bidirectional", mode: "hold", state: "active", guildId: GUILD }] });
});

const proof = { assetType: "discord_guild", controlLevel: "manager", state: "active", evidenceSource: "discord_oauth" } as const;
async function staffer(t: ReturnType<typeof convexTest>, provedGuilds: string[]) {
  const s = await seed(t, []);
  await t.run(async (ctx) => {
    for (const assetExternalId of provedGuilds) await ctx.db.insert("externalControlProofs", { ...proof, userId: s.userId, assetExternalId, verifiedAt: s.now, revalidateAfter: s.now + DAY, createdAt: s.now, updatedAt: s.now });
  });
  return { s, as: t.withIdentity({ ...staff, email: "staff@example.test", emailVerified: true }) };
}

it("lists servers the bot is in that the staffer manages", async (test) => {
  const calls = fakeDiscord(test, (call) => (call.path === "/users/@me/guilds" ? Response.json([
    { id: "999999999999999999", name: "Elsewhere" }, { id: GUILD, name: "Afterglow" }, { id: "777777777777777777", name: "Bot Only" }, { id: "666666666666666666", name: "Lapsed" },
  ]) : undefined));
  const t = convexTest({ schema, modules });
  const { s, as } = await staffer(t, [GUILD, "999999999999999999", "888888888888888888"]);
  await t.run((ctx) => ctx.db.insert("externalControlProofs", { ...proof, userId: s.userId, assetExternalId: "666666666666666666", verifiedAt: s.now - 2 * DAY, revalidateAfter: s.now - DAY, createdAt: s.now, updatedAt: s.now }));
  assert.deepEqual(await as.action(api.eventSyncKinds.discordScheduledEvents.listConnectableGuilds, { communityProfileId: s.communityProfileId }), [
    { id: GUILD, name: "Afterglow" }, { id: "999999999999999999", name: "Elsewhere" },
  ]);
  assert.deepEqual(said(calls), ["GET /users/@me/guilds"]);
});

it("refuses the server list before calling Discord without the flag or the authority", async (test) => {
  const calls = fakeDiscord(test);
  const t = convexTest({ schema, modules });
  const { s, as } = await staffer(t, [GUILD]);
  const stranger = t.withIdentity({ subject: "stranger", issuer: ISSUER, tokenIdentifier: `${ISSUER}|stranger`, email: "stranger@example.test", emailVerified: true });
  await t.run((ctx) => ctx.db.insert("users", { clerkUserId: "stranger" }));
  await assert.rejects(stranger.action(api.eventSyncKinds.discordScheduledEvents.listConnectableGuilds, { communityProfileId: s.communityProfileId }), /CONNECTOR_FORBIDDEN/);
  delete process.env.VRDEX_CONNECTOR_DISCORD_SCHEDULED_EVENTS_ENABLED;
  await assert.rejects(as.action(api.eventSyncKinds.discordScheduledEvents.listConnectableGuilds, { communityProfileId: s.communityProfileId }), /CONNECTOR_KIND_DISABLED/);
  assert.deepEqual(calls, []);
});

it("turns a Discord failure on the server list into a short code", async (test) => {
  fakeDiscord(test, (call) => (call.path === "/users/@me/guilds" ? new Response("secret detail", { status: 500 }) : undefined));
  const t = convexTest({ schema, modules });
  const { s, as } = await staffer(t, [GUILD]);
  await assert.rejects(as.action(api.eventSyncKinds.discordScheduledEvents.listConnectableGuilds, { communityProfileId: s.communityProfileId }), /discord_500/);
});

it("refuses to connect a server the staffer has not proved", async () => {
  const t = convexTest({ schema, modules });
  const { s, as } = await staffer(t, ["999999999999999999"]);
  const args = { communityProfileId: s.communityProfileId, kind: "discord_scheduled_events" as const, direction: "export" as const, mode: "hold" as const };
  await assert.rejects(as.mutation(api.eventConnectors.create, { ...args, target: { guildId: GUILD } }), /CONTROL_NOT_VERIFIED/);
  assert.ok(await as.mutation(api.eventConnectors.create, { ...args, target: { guildId: "999999999999999999", guildName: "Elsewhere" } }));
  delete process.env.VRDEX_CONNECTOR_DISCORD_SCHEDULED_EVENTS_ENABLED;
  await assert.rejects(as.mutation(api.eventConnectors.create, { ...args, target: { guildId: "888888888888888888" } }), /CONNECTOR_KIND_DISABLED/);
});

it("reports whether Discord events are enabled", async () => {
  const t = convexTest({ schema, modules });
  assert.equal(await t.query(api.eventSyncKinds.discordScheduledEvents.isEnabled, {}), true);
  delete process.env.VRDEX_CONNECTOR_DISCORD_SCHEDULED_EVENTS_ENABLED;
  assert.equal(await t.query(api.eventSyncKinds.discordScheduledEvents.isEnabled, {}), false);
});
