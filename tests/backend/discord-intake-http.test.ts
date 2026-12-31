import assert from "node:assert/strict";
import { beforeEach, it } from "node:test";
import { AUTHOR_A, CHANNEL, GUILD, M1, M2, SECRET, message, record, seedDiscordIntake } from "./helpers/discord-intake";

type T = Awaited<ReturnType<typeof seedDiscordIntake>>["t"];
type Route = readonly [string, string, Record<string, unknown> | undefined];

beforeEach(test => test.mock.timers.enable({ apis: ["setTimeout"] }));

const auth = (secret = SECRET): Record<string, string> => ({ authorization: `Bearer ${secret}`, "content-type": "application/json" });
const routes = [
  ["GET", `/discord-intake/connectors?guildId=${GUILD}&channelId=${CHANNEL}`, undefined],
  ["POST", "/discord-intake/relay", { kind: "message", action: "create", guildId: GUILD, channelId: CHANNEL, payload: message(M1) }],
  ["POST", "/discord-intake/command", { command: "status", guildId: GUILD, channelId: CHANNEL, invokerDiscordUserId: AUTHOR_A, invokerHasManageGuild: true, options: { channelName: "announcements" } }],
  ["POST", "/discord-intake/heartbeat", { instanceId: "gw-1", at: 1 }],
  ["POST", "/discord-intake/checkpoint", { connectorId: "missing", after: M1, through: M2 }],
] as const satisfies readonly Route[];
const call = (t: T, [method, path, body]: Route, headers = auth()) => t.fetch(path, { method, headers, body: body && JSON.stringify(body) });
const enable = () => { process.env.DISCORD_INTAKE_SECRET = SECRET; process.env.VRDEX_DISCORD_INTAKE_ENABLED = "true"; };

it("answers 503 on every route while the flag is off", async () => {
  const { t } = await seedDiscordIntake();
  process.env.DISCORD_INTAKE_SECRET = SECRET; process.env.VRDEX_DISCORD_INTAKE_ENABLED = "false";
  for (const route of routes) assert.equal((await call(t, route)).status, 503);
});

it("answers 401 to a wrong or missing bearer", async () => {
  const { t } = await seedDiscordIntake();
  enable();
  for (const route of routes) {
    assert.equal((await call(t, route, auth("x".repeat(40)))).status, 401);
    assert.equal((await call(t, route, { "content-type": "application/json" })).status, 401);
  }
});

it("returns the channel's connectors", async () => {
  const { t, connectorId } = await seedDiscordIntake();
  enable();
  const response = await call(t, routes[0]);
  assert.deepEqual(await response.json(), { connectors: [{ connectorId, kind: "discord_announcements", direction: "import", mode: "hold", state: "active", guildId: GUILD, channelId: CHANNEL }] });
});

it("lists a guild's connectors when only guildId is given", async () => {
  const { t, connectorId } = await seedDiscordIntake();
  enable();
  const response = await call(t, ["GET", `/discord-intake/connectors?guildId=${GUILD}`, undefined]);
  const { connectors } = await response.json() as { connectors: Array<{ connectorId: string; guildId: string; channelId?: string }> };
  assert.deepEqual(connectors.map(row => [row.connectorId, row.guildId, row.channelId]), [[connectorId, GUILD, CHANNEL]]);
  assert.equal((await call(t, ["GET", `/discord-intake/connectors?channelId=${CHANNEL}`, undefined])).status, 400);
});

it("lists every active connector with its newest message ID when called without a query", async () => {
  const { t, connectorId } = await seedDiscordIntake();
  enable();
  await record(t, "create", message(M1));
  await record(t, "create", message(M2));
  const response = await call(t, ["GET", "/discord-intake/connectors", undefined]);
  const createdAt = await t.run(async ctx => (await ctx.db.get(connectorId))!.createdAt);
  const readAfter = (((BigInt(createdAt) - 1420070400000n) << 22n) - 1n).toString();
  assert.deepEqual(await response.json(), { connectors: [{ connectorId, kind: "discord_announcements", direction: "import", mode: "hold", state: "active", guildId: GUILD, channelId: CHANNEL, lastMessageId: M2, readAfter }] });
});

it("serves cursor-based recovery and live lookups without the previous gateway's newest message ID", async () => {
  const { t, communityProfileId, authorityUserId, connectorId } = await seedDiscordIntake();
  enable();
  await t.run(ctx => ctx.db.insert("eventConnectors", {
    communityProfileId, authorityUserId, kind: "discord_scheduled_events", direction: "import",
    state: "active", mode: "hold", target: { guildId: GUILD }, createdAt: Date.now(), updatedAt: Date.now(),
  }));
  await record(t, "create", message(M1));
  const response = await call(t, ["GET", "/discord-intake/connectors?history=cursor", undefined]);
  const { connectors } = await response.json() as { connectors: Array<{ connectorId: string; readAfter: string }> };
  assert.equal(connectors.length, 1);
  assert.equal(connectors[0].connectorId, connectorId);
  assert.ok(connectors[0].readAfter);
  assert.equal("lastMessageId" in connectors[0], false);
  const live = await call(t, routes[0]);
  assert.equal(live.status, 200);
  assert.doesNotMatch(await live.text(), /lastMessageId|readAfter/);
  const guild = await call(t, ["GET", `/discord-intake/connectors?guildId=${GUILD}`, undefined]);
  const bindings = await guild.json() as { connectors: Array<{ kind: string }> };
  assert.deepEqual(bindings.connectors.map(row => row.kind).sort(), ["discord_announcements", "discord_scheduled_events"]);
  assert.ok(bindings.connectors.every(row => !("lastMessageId" in row) && !("readAfter" in row)));
});

it("starts legacy recovery at the last known activation, never before a possible pause", async () => {
  const { t, connectorId } = await seedDiscordIntake();
  enable();
  const updatedAt = Date.now() - 10_000;
  await t.run(ctx => ctx.db.patch(connectorId, { updatedAt, discordImportFrom: undefined }));
  const response = await call(t, ["GET", "/discord-intake/connectors", undefined]);
  const { connectors } = await response.json() as { connectors: Array<{ readAfter: string }> };
  const after = connectors[0].readAfter;
  const through = (BigInt(after) + 1n).toString();
  assert.equal((BigInt(through) >> 22n) + 1420070400000n, BigInt(updatedAt));
  await record(t, "create", message(M1, { createdAt: updatedAt - 1 }));
  await record(t, "create", message(M2, { createdAt: updatedAt + 1 }));
  const messages = await t.run(ctx => ctx.db.query("discordIntakeMessages").collect());
  assert.deepEqual(messages.map(row => row.messageId), [M2]);
  await call(t, ["POST", "/discord-intake/checkpoint", { connectorId, after, through }]);
  assert.equal((await t.run(ctx => ctx.db.get(connectorId)))?.discordImportFrom, updatedAt);
});

it("pins a single day of legacy history before the first sweep and never moves it on retries", async test => {
  const { t, connectorId } = await seedDiscordIntake({ mode: "autopublish" });
  enable();
  const now = Date.now(), day = 86_400_000, connected = now - 120 * day;
  let clock = now;
  test.mock.method(Date, "now", () => clock);
  await t.run(ctx => ctx.db.patch(connectorId, {
    createdAt: connected, updatedAt: connected, discordImportFrom: undefined, discordAutopublishFrom: undefined,
  }));
  const after = async () => {
    const response = await call(t, ["GET", "/discord-intake/connectors", undefined]);
    return ((await response.json()) as { connectors: Array<{ readAfter: string }> }).connectors[0].readAfter;
  };
  await call(t, ["GET", `/discord-intake/connectors?guildId=${GUILD}`, undefined]);
  assert.equal((await t.run(ctx => ctx.db.get(connectorId)))?.discordImportFrom, undefined);
  const initial = await after();
  const through = (BigInt(initial) + 1n).toString();
  assert.equal((BigInt(through) >> 22n) + 1420070400000n, BigInt(now - day));
  const pinned = await t.run(ctx => ctx.db.get(connectorId));
  assert.equal(pinned?.discordImportFrom, now - day);
  assert.equal(pinned?.discordAutopublishFrom, now);
  assert.equal(pinned?.updatedAt, connected);
  clock += 2 * day;
  assert.equal(await after(), initial);
  assert.deepEqual(await record(t, "create", message(M1, { createdAt: now - day - 1 })), { recorded: 0 });
  assert.deepEqual(await record(t, "create", message(through, { createdAt: now - day })), { recorded: 1 });
  const saved = await call(t, ["POST", "/discord-intake/checkpoint", { connectorId, after: initial, through }]);
  assert.deepEqual(await saved.json(), { advanced: true });
  assert.equal(await after(), through);
  assert.equal((await t.run(ctx => ctx.db.get(connectorId)))?.discordAutopublishFrom, now);
});

it("prepares at most 50 old imports per sweep and withholds the rest until initialized", async () => {
  const { t, communityProfileId, authorityUserId, connectorId } = await seedDiscordIntake();
  enable();
  const createdAt = Date.now() - 90 * 86_400_000;
  await t.run(async ctx => {
    for (let i = 0; i < 51; i++) {
      await ctx.db.insert("eventConnectors", {
        communityProfileId, authorityUserId, kind: "discord_announcements", direction: "import",
        state: "active", mode: "autopublish", createdAt, updatedAt: createdAt,
        target: { guildId: GUILD, channelId: String(BigInt(CHANNEL) + BigInt(i + 1)) },
      });
    }
  });
  const sweep = async () => {
    const response = await call(t, ["GET", "/discord-intake/connectors?history=cursor", undefined]);
    const { connectors } = await response.json() as { connectors: Array<{ connectorId: string; readAfter: string }> };
    assert.ok(connectors.every(row => row.readAfter));
    assert.ok(connectors.some(row => row.connectorId === connectorId));
    return connectors.length;
  };
  assert.equal(await sweep(), 51);
  assert.equal(await sweep(), 52);
  assert.equal(await sweep(), 52);
});

it("only commits the acknowledged page of an active import, never a stale or future cursor", async () => {
  const { t, connectorId } = await seedDiscordIntake();
  enable();
  const readAfter = async () => {
    const response = await call(t, ["GET", "/discord-intake/connectors", undefined]);
    const { connectors } = await response.json() as { connectors: Array<{ readAfter: string }> };
    return connectors[0]?.readAfter;
  };
  const save = (after: string, through: string) => call(t, ["POST", "/discord-intake/checkpoint", { connectorId, after, through }]);
  const start = await readAfter();
  const first = (BigInt(start) + 1n).toString();
  const second = (BigInt(start) + 2n).toString();
  assert.equal((await save(start, "bad")).status, 400);
  assert.deepEqual(await (await save(start, "9999999999999999999")).json(), { advanced: false });
  assert.deepEqual(await (await save(start, first)).json(), { advanced: true });
  assert.deepEqual(await (await save(start, second)).json(), { advanced: false });
  assert.deepEqual(await (await save(first, start)).json(), { advanced: false });
  assert.equal(await readAfter(), first);
  await t.run(ctx => ctx.db.patch(connectorId, { state: "paused" }));
  assert.deepEqual(await (await save(first, second)).json(), { advanced: false });
  await t.run(ctx => ctx.db.patch(connectorId, { state: "active", direction: "off" }));
  assert.equal(await readAfter(), undefined);
  assert.deepEqual(await (await save(first, second)).json(), { advanced: false });
});

it("lists a guild's paused connectors but only active ones without a query, and never removed ones", async () => {
  const { t, connectorId, communityProfileId, authorityUserId } = await seedDiscordIntake();
  enable();
  const seed = (state: "paused" | "removed", channelId: string) => t.run(ctx => ctx.db.insert("eventConnectors", {
    communityProfileId, kind: "discord_announcements", direction: "import", mode: "hold", authorityUserId,
    target: { guildId: GUILD, channelId }, state, createdAt: Date.now(), updatedAt: Date.now(),
  }));
  const paused = await seed("paused", "100000000000000003");
  await seed("removed", "100000000000000004");
  const ids = async (path: string) => ((await (await call(t, ["GET", path, undefined])).json()) as { connectors: Array<{ connectorId: string }> }).connectors.map(row => row.connectorId).sort();
  assert.deepEqual(await ids(`/discord-intake/connectors?guildId=${GUILD}`), [connectorId, paused].sort());
  assert.deepEqual(await ids("/discord-intake/connectors"), [connectorId]);
});

it("relays a message into recordMessage and rejects malformed IDs", async () => {
  const { t } = await seedDiscordIntake();
  enable();
  assert.equal((await call(t, routes[1])).status, 200);
  assert.equal((await t.run(ctx => ctx.db.query("discordIntakeMessages").collect())).length, 1);
  const body = routes[1][2];
  assert.equal((await call(t, ["POST", "/discord-intake/relay", { ...body, channelId: "12" }])).status, 400);
  assert.equal((await call(t, ["POST", "/discord-intake/relay", { ...body, payload: message("12") }])).status, 400);
  assert.equal((await call(t, ["POST", "/discord-intake/relay", { ...body, payload: message(M2, { authorId: "12" }) }])).status, 400);
  assert.equal((await t.run(ctx => ctx.db.query("discordIntakeMessages").collect())).length, 1);
});

it("routes a command to handleCommand and rejects a malformed one", async () => {
  const { t } = await seedDiscordIntake();
  enable();
  process.env.SITE_URL = "https://vrdex.test";
  const response = await call(t, routes[2]);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { reply: "Link your Discord account on VRDex first: https://vrdex.test/account/connections" });
  const body = routes[2][2];
  for (const bad of [{ command: "nope" }, { guildId: "12" }, { invokerDiscordUserId: "12" }, { invokerHasManageGuild: "yes" }, { options: null }]) {
    assert.equal((await call(t, ["POST", "/discord-intake/command", { ...body, ...bad }])).status, 400);
  }
});

it("upserts one heartbeat row per instance", async () => {
  const { t } = await seedDiscordIntake();
  enable();
  await call(t, routes[3]);
  await call(t, ["POST", "/discord-intake/heartbeat", { instanceId: "gw-1", at: 2 }]);
  const rows = await t.run(ctx => ctx.db.query("discordGatewayHeartbeats").collect());
  assert.equal(rows.length, 1); assert.equal(rows[0].at, 2);
});
