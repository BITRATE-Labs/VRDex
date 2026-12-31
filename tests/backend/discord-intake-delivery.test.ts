import assert from "node:assert/strict";
import { it, type TestContext } from "node:test";
import { createHistorySweep } from "../../apps/discord-gateway/src/catchUp";
import { createConnectorCache } from "../../apps/discord-gateway/src/connectorCache";
import { fetchConnectors, postIntake, relay, relayConnected, toMessagePayload } from "../../apps/discord-gateway/src/relay";
import { flyer, message } from "../../apps/discord-gateway/src/testMessages";
import { api, internal } from "../../convex/_generated/api";
import { clerkTestIdentity, newClerkUserId } from "./_clerkTestIdentity";
import { grantCommunityRole } from "./_eventConnectorFixture";
import { routedFetch, type Requests } from "./_discordIntakeFetchFixture";
import { candidate, EVENT_DATE, getRun, pendingRun } from "./_discordIntakeRunFixture";
import { AUTHOR_A, CHANNEL, GUILD, SECRET, seedDiscordIntake } from "./helpers/discord-intake";

const target = { guildId: GUILD, channelId: CHANNEL };
const local = "https://gateway.invalid";

// Use the real gateway wire format, HTTP auth, command checks, connector, run and
// public event queries with simulated history, poster storage and extraction.
async function fixture(test: TestContext, mode: "hold" | "autopublish", deleteAfterReplay = false) {
  const { t, connectorId, authorityUserId, clerkUserId, communityProfileId } = await seedDiscordIntake();
  await t.run(async ctx => {
    await ctx.db.delete(connectorId);
    const now = Date.now();
    await ctx.db.insert("discordVerificationWatermarks", {
      userId: authorityUserId, discordUserId: AUTHOR_A, appliedGeneration: 1, issuedGeneration: 1,
      appliedAt: now, issuedAt: now, updatedAt: now,
    });
  });
  const overrides = {
    CONVEX_SITE_URL: local, DISCORD_INTAKE_SECRET: SECRET, SITE_URL: "https://vrdex.test",
    VRDEX_DISCORD_POSTER_TOKEN: "p".repeat(40),
    VRDEX_EVENT_INTAKE_AI_ENABLED: "true", OPENAI_API_KEY: "sk-fixture", LANGFUSE_PUBLIC_KEY: "",
  };
  const previous = Object.keys(overrides).map(key => [key, process.env[key]] as const);
  Object.assign(process.env, overrides);
  test.after(() => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const requests: Requests = { bridge: [], model: [] };
  const extraction = routedFetch(t, requests, { answer: candidate({ kind: "new" }) });
  test.mock.method(globalThis, "fetch", async (url: string | URL, init?: RequestInit) => {
    const destination = new URL(String(url));
    if (destination.origin === local) return t.fetch(destination.pathname + destination.search, init);
    return extraction(url, init);
  });
  const cache = createConnectorCache({ fetchConnectors });
  assert.deepEqual(await cache.get(target), []);
  const command = async (subcommand: "connect" | "status") => {
    const request = {
      ...target, command: subcommand, invokerHasManageGuild: true, invokerDiscordUserId: AUTHOR_A,
      options: { community: "night-club", mode, categoryName: "Events", guildName: "Night Server", channelName: "announcements" },
    };
    const response = await postIntake("/discord-intake/command", request);
    assert.equal(response.status, 200);
    return (await response.json() as { reply: string }).reply;
  };
  assert.match(await command("connect"), /Connected #announcements to Night Club/);
  const [connector] = await fetchConnectors();
  assert.ok(connector.readAfter);
  const post = message({
    id: (BigInt(connector.readAfter) + 1n).toString(), createdTimestamp: Date.now(), attachments: new Map([["1", flyer]]),
    content: `Night at Ari, ${EVENT_DATE}, now 22:00 Europe/London`,
  });
  // Site activation does not notify an already running gateway. Reproduce a stale negative cache entry.
  await relayConnected(cache.get, "create", { ...post, ...target }, () => toMessagePayload(post));
  assert.equal(await pendingRun(t), null);
  let historyReads = 0;
  const recover = createHistorySweep({
    fetchConnectors, relay, invalidate: cache.invalidate,
    cachedLastMessageId: () => post.id,
    fetchMessagesAfter: async (id, after) => {
      historyReads++;
      assert.equal(id, CHANNEL);
      return BigInt(after) < BigInt(post.id) ? [post] : [];
    },
  });
  assert.equal(await recover(), 1);
  assert.equal(await recover(), 0);
  assert.equal(historyReads, 1);
  const run = await pendingRun(t);
  const list = async (subject = clerkUserId) => {
    const owner = t.withIdentity(clerkTestIdentity(subject));
    const result = await owner.query(api.eventConnectors.listForCommunity, { communityProfileId });
    return result.connectors[0];
  };
  assert.equal((await list()).latestImport?.label, "Queued");
  assert.equal((await list()).target.categoryName, "Events");
  assert.match(await command("status"), /Queued · <t:\d+:R>/);
  if (deleteAfterReplay) {
    await relayConnected(cache.get, "delete", { ...post, ...target }, () => ({ messageId: post.id }));
  }
  await t.action(internal.discordIntakeRun.runPending, { runId: run._id });
  assert.equal(requests.model.length, deleteAfterReplay ? 0 : 1);
  assert.deepEqual(requests.bridge.map(request => request.op), deleteAfterReplay ? [] : ["store", "read"]);
  if (!deleteAfterReplay) {
    assert.match(JSON.stringify(requests.model[0]), /Night at Ari/);
    assert.ok(requests.model[0].input[0].content.some(part => part.type === "input_image"));
  }
  const result = await getRun(t, run._id);
  assert.equal(result.state, "done");
  await relayConnected(cache.get, "create", { ...post, ...target }, () => toMessagePayload(post));
  assert.equal(await pendingRun(t), null);
  return { t, list, result, command, communityProfileId };
}

it("sees a live delete after recovering the first post, even before the cached miss expires", async test => {
  const { t, result, list } = await fixture(test, "autopublish", true);
  assert.equal(result.reason, "trigger_deleted");
  assert.equal(await t.run(ctx => ctx.db.query("events").first()), null);
  assert.equal((await list()).latestImport?.href, undefined);
});

it("recovers a missed first announcement through HTTP, publishes it once and exposes its public URL", async test => {
  const { t, list, result, command } = await fixture(test, "autopublish");
  assert.equal(result.reason, "published");
  const [event] = await t.run(ctx => ctx.db.query("events").collect());
  assert.equal(event._id, result.eventId);
  assert.ok(event.slug);
  const publicEvent = await t.query(api.events.getPublicBySlug, { slug: event.slug });
  assert.equal(publicEvent?.title, "Night at Ari");
  const artwork = await t.run(ctx => ctx.db.query("eventPosterArtwork").unique());
  assert.equal(artwork?.state, "published");
  assert.equal(publicEvent?.posterImageUrl, `/api/v0/events/${event._id}/artwork/${artwork?._id}`);
  const latest = (await list()).latestImport;
  assert.deepEqual(latest, { label: "Published", at: result.finishedAt, href: `/night-club/events/${event.slug}` });
  assert.match(await command("status"), /Published · <t:\d+:R>/);
  await t.run(ctx => ctx.db.patch(event._id, { moderationRemovedAt: Date.now() }));
  assert.equal((await list()).latestImport?.href, undefined);
});

it("hold never publishes and only the current draft owner gets an editor link", async test => {
  const { t, list, result, command, communityProfileId } = await fixture(test, "hold");
  assert.equal(result.reason, "draft");
  assert.equal(await t.run(ctx => ctx.db.query("events").first()), null);
  assert.equal((await t.run(ctx => ctx.db.query("eventPosterArtwork").unique()))?.state, "ready");
  assert.deepEqual((await list()).latestImport, {
    label: "In review", at: result.finishedAt, href: `/events/new?draft=${result.draftId}`,
  });
  const reply = await command("status");
  assert.match(reply, /In review/);
  assert.doesNotMatch(reply, /draft=|Night at Ari/);
  const other = newClerkUserId();
  await t.run(async ctx => {
    await ctx.db.insert("users", { clerkUserId: other });
    await grantCommunityRole(ctx.db, communityProfileId, other, "staff", ["manage_integrations"]);
  });
  assert.deepEqual((await list(other)).latestImport, { label: "In review", at: result.finishedAt });
  await t.run(ctx => ctx.db.patch(result._id, { state: "failed", reason: "private body and author" }));
  assert.deepEqual((await list()).latestImport, { label: "Failed", at: result.finishedAt });
  assert.doesNotMatch(await command("status"), /private body|author|draft=/);
});
