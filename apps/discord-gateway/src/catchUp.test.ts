import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { catchUpMissedMessages, createHistorySweep } from "./catchUp";
import type { MessagePayload } from "./relay";
import { message } from "./testMessages";

const base = { kind: "discord_announcements", direction: "import", mode: "hold", state: "active", guildId: "100000000000000001" };
const fresh = { ...base, connectorId: "c1", channelId: "100000000000000002", readAfter: "300000000000000000" };
const snowflake = (offset: number) => (BigInt(fresh.readAfter) + BigInt(offset)).toString();

it("keeps quiet channels out of Discord REST and leaves the live cache alone between safety reads", async t => {
  let now = Date.now(), lookups = 0, reads = 0, invalidated = 0;
  t.mock.method(Date, "now", () => now);
  const sweep = createHistorySweep({
    fetchConnectors: async () => { lookups++; return [fresh]; },
    cachedLastMessageId: () => fresh.readAfter,
    invalidate: () => { invalidated++; },
    fetchMessagesAfter: async () => { reads++; return []; },
    relay: async () => {},
  });
  for (let i = 0; i < 720; i++) {
    await sweep();
    now += 120_000;
  }
  assert.equal(lookups, 720);
  assert.equal(reads, 72);
  assert.equal(invalidated, reads);
});

it("recovers a post on the safety read even if Discord never updates the cached ID", async t => {
  let now = Date.now(), reads = 0;
  t.mock.method(Date, "now", () => now);
  const checkpoints: string[][] = [], posts: string[] = [];
  const sweep = createHistorySweep({
    fetchConnectors: async () => [fresh],
    cachedLastMessageId: () => fresh.readAfter,
    fetchMessagesAfter: async () => ++reads === 1 ? [] : [message({ id: snowflake(1) })],
    relay: async (...args) => { posts.push((args[4] as MessagePayload).messageId); },
    checkpoint: async (...args) => { checkpoints.push(args); return true; },
  });
  assert.equal(await sweep(), 0);
  now += 20 * 60_000 - 1;
  assert.equal(await sweep(), 0);
  assert.equal(reads, 1);
  now++;
  assert.equal(await sweep(), 1);
  assert.deepEqual(posts, [snowflake(1)]);
  assert.deepEqual(checkpoints, [[fresh.connectorId, fresh.readAfter, snowflake(1)]]);
});

it("drains the backlog on the next tick after five full pages even with a stale cached ID", async () => {
  let after = fresh.readAfter;
  const reads: string[] = [], posts: string[] = [];
  const sweep = createHistorySweep({
    fetchConnectors: async () => [{ ...fresh, readAfter: after }],
    cachedLastMessageId: () => fresh.readAfter,
    fetchMessagesAfter: async (_, cursor) => {
      reads.push(cursor);
      if (cursor === snowflake(500)) return [message({ id: snowflake(501) })];
      return Array.from({ length: 100 }, (_, i) => message({ id: String(BigInt(cursor) + BigInt(i + 1)), system: true }));
    },
    relay: async (...args) => { posts.push((args[4] as MessagePayload).messageId); },
    checkpoint: async (_, __, through) => { after = through; return true; },
  });
  assert.equal(await sweep(), 0);
  assert.equal(after, snowflake(500));
  assert.equal(await sweep(), 1);
  assert.equal(await sweep(), 0);
  assert.deepEqual(reads, [0, 100, 200, 300, 400, 500].map(snowflake));
  assert.deepEqual(posts, [snowflake(501)]);
  assert.equal(after, snowflake(501));
});

it("checks new connections, changed cursors and uncached channels, even if the last known ID is stale", async () => {
  let connected = true, after = fresh.readAfter, reads = 0;
  let latest: string | null | undefined = null;
  const sweep = createHistorySweep({
    fetchConnectors: async () => connected ? [{ ...fresh, readAfter: after }] : [],
    cachedLastMessageId: () => latest,
    fetchMessagesAfter: async () => { reads++; return []; },
    relay: async () => {},
  });
  await sweep();
  await sweep();
  assert.equal(reads, 1);
  latest = undefined;
  await sweep();
  assert.equal(reads, 2);
  latest = fresh.readAfter;
  after = snowflake(2);
  await sweep();
  assert.equal(reads, 3);
  connected = false;
  await sweep();
  connected = true;
  await sweep();
  assert.equal(reads, 4);
  await sweep("reconnect");
  assert.equal(reads, 5);
  latest = "invalid";
  await sweep();
  assert.equal(reads, 6);
});

it("reads a newer Discord ID immediately and retries a rejected checkpoint even if the cache falls behind", async () => {
  let latest = fresh.readAfter, after = fresh.readAfter, commits = 0;
  const reads: string[] = [], posts: string[] = [];
  const sweep = createHistorySweep({
    fetchConnectors: async () => [{ ...fresh, readAfter: after }],
    cachedLastMessageId: () => latest,
    fetchMessagesAfter: async (_, cursor) => {
      reads.push(cursor);
      return reads.length === 1 ? [] : [message({ id: snowflake(1) })];
    },
    relay: async (...args) => { posts.push((args[4] as MessagePayload).messageId); },
    checkpoint: async (_, __, through) => {
      if (++commits === 1) return false;
      after = through;
      return true;
    },
  });
  await sweep();
  latest = snowflake(1);
  await sweep();
  latest = fresh.readAfter;
  await sweep();
  await sweep();
  assert.deepEqual(reads, [fresh.readAfter, fresh.readAfter, fresh.readAfter]);
  assert.deepEqual(posts, [snowflake(1), snowflake(1)]);
  assert.equal(after, snowflake(1));
});

it("rechecks after a resume during a slow sweep and reports the overrun once", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const warnings: string[] = [];
  t.mock.method(console, "warn", (line: string) => { warnings.push(JSON.parse(line).event); });
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  let reads = 0;
  const sweep = createHistorySweep({
    fetchConnectors: async () => [fresh],
    cachedLastMessageId: () => fresh.readAfter,
    fetchMessagesAfter: async () => { if (++reads === 1) await blocked; return []; },
    relay: async () => {},
  });
  const first = sweep();
  const resume = sweep("reconnect");
  t.mock.timers.tick(240_000);
  release();
  await Promise.all([first, resume, sweep()]);
  assert.equal(reads, 2);
  assert.deepEqual(warnings, ["discord_gateway_catch_up_slow"]);
});

it("keeps live lookups fresh but waits for a durable cursor before reading history", async () => {
  let ready = false;
  const invalidated: string[] = [], reads: string[] = [], checkpoints: string[][] = [];
  const sweep = createHistorySweep({
    fetchConnectors: async () => [ready ? fresh : { ...fresh, readAfter: undefined, lastMessageId: snowflake(1) }],
    invalidate: ({ channelId }) => { invalidated.push(channelId); },
    fetchMessagesAfter: async (_, after) => {
      reads.push(after);
      return [message({ id: snowflake(2), system: true })];
    },
    relay: async () => { throw Error("Unexpected relay"); },
    checkpoint: async (...args) => { checkpoints.push(args); return true; },
  });
  await sweep();
  await sweep();
  assert.deepEqual(invalidated, [fresh.channelId, fresh.channelId]);
  assert.deepEqual(reads, []);
  assert.deepEqual(checkpoints, []);
  ready = true;
  await sweep();
  assert.deepEqual(reads, [fresh.readAfter]);
  assert.deepEqual(checkpoints, [["c1", fresh.readAfter, snowflake(2)]]);
});

it("recovers a new channel's first post even with a newer live delivery and paginates through ignored posts", async () => {
  const offsets: string[] = [], checkpoints: string[][] = [], posts: string[] = [];
  const count = await catchUpMissedMessages({
    fetchConnectors: async () => [
      { ...fresh, lastMessageId: snowflake(101) }, { ...fresh, state: "paused" }, { ...fresh, direction: "off" },
    ],
    fetchMessagesAfter: async (_, after) => {
      offsets.push(after);
      if (after === fresh.readAfter)
        return Array.from({ length: 100 }, (_, index) => message({ id: snowflake(100 - index), system: index === 0 }));
      return [message({ id: snowflake(101) })];
    },
    relay: async (...args) => { posts.push((args[4] as MessagePayload).messageId); },
    checkpoint: async (...args) => { checkpoints.push(args); return true; },
  });
  assert.equal(count, 100);
  assert.deepEqual(offsets, [fresh.readAfter, snowflake(100)]);
  assert.deepEqual(posts, [...Array.from({ length: 99 }, (_, i) => snowflake(i + 1)), snowflake(101)]);
  assert.deepEqual(checkpoints, [["c1", fresh.readAfter, snowflake(100)], ["c1", snowflake(100), snowflake(101)]]);
});

it("shares concurrent recoveries and retries a failed page before advancing", async t => {
  t.mock.method(console, "error", () => {});
  let calls = 0, commits = 0;
  const sweep = createHistorySweep({
    fetchConnectors: async () => [fresh],
    fetchMessagesAfter: async () => [message()],
    relay: async () => { if (++calls === 1) throw new Error("network"); },
    checkpoint: async () => { commits++; return true; },
  });
  assert.deepEqual(await Promise.all([sweep(), sweep()]), [0, 0]);
  assert.equal(commits, 0);
  assert.equal(await sweep(), 1);
  assert.equal(commits, 1);
});

it("refetches a suspended page before it can replay a deleted post or advance the cursor", async t => {
  let now = Date.now(), reads = 0;
  t.mock.method(Date, "now", () => now);
  const posts: string[] = [], checkpoints: string[] = [];
  const sweep = createHistorySweep({
    fetchConnectors: async () => [fresh],
    fetchMessagesAfter: async (_, after) => {
      assert.equal(after, fresh.readAfter);
      const offsets = ++reads === 1 ? [1, 2] : [1, 3];
      return offsets.map(id => message({ id: snowflake(id) }));
    },
    relay: async (...args) => {
      posts.push((args[4] as MessagePayload).messageId);
      if (reads === 1) now += 6 * 3_600_000;
    },
    checkpoint: async (_, __, through) => { checkpoints.push(through); return true; },
  });
  assert.equal(await sweep(), 1);
  assert.deepEqual(checkpoints, []);
  assert.equal(await sweep(), 2);
  assert.deepEqual(posts, [snowflake(1), snowflake(1), snowflake(3)]);
  assert.deepEqual(checkpoints, [snowflake(3)]);
});

it("withholds the checkpoint when the last delivery completes on an expired page", async t => {
  let now = Date.now(), checkpoints = 0;
  t.mock.method(Date, "now", () => now);
  const count = await catchUpMissedMessages({
    fetchConnectors: async () => [fresh],
    fetchMessagesAfter: async () => [message({ id: snowflake(1) })],
    relay: async () => { now += 3_600_000; },
    checkpoint: async () => { checkpoints++; return true; },
  });
  assert.equal(count, 1);
  assert.equal(checkpoints, 0);
});

describe("startup catch-up", () => {
  it("relays posts made while the gateway was down, oldest first, through the normal path", async () => {
    const connectors = [
      { ...fresh, readAfter: snowflake(1) },
      { ...base, connectorId: "c2", channelId: "100000000000000003" },
      { ...base, connectorId: "c3", kind: "discord_board", channelId: "100000000000000004", readAfter: snowflake(9) },
    ];
    const reads: string[] = [];
    const relayed: unknown[][] = [];
    const checkpoints: string[][] = [];
    const count = await catchUpMissedMessages({
      fetchConnectors: async () => connectors,
      fetchMessagesAfter: async (channelId, afterId) => {
        reads.push(`${channelId}:${afterId}`);
        return [message({ id: "300000000000000003" }), message({ id: "300000000000000002" }), message({ id: "300000000000000004", author: { id: "200000000000000009", bot: true, username: "b" } })];
      },
      relay: async (...args) => { relayed.push(args); },
      checkpoint: async (...args) => { checkpoints.push(args); return true; },
    });
    assert.deepEqual(reads, ["100000000000000002:300000000000000001"]);
    assert.deepEqual(checkpoints, [["c1", snowflake(1), snowflake(4)]]);
    assert.equal(count, 2);
    assert.deepEqual(relayed.map(([kind, action, guildId, channelId, payload]) => [kind, action, guildId, channelId, (payload as MessagePayload).messageId]), [
      ["message", "create", "100000000000000001", "100000000000000002", "300000000000000002"],
      ["message", "create", "100000000000000001", "100000000000000002", "300000000000000003"],
    ]);
  });

  it("logs one JSON line for a failed connector and moves on", async (t) => {
    const lines: string[] = [];
    t.mock.method(console, "error", (line: string) => { lines.push(line); });
    const connectors = [
      { ...fresh, readAfter: snowflake(1) },
      { ...base, connectorId: "c2", channelId: "100000000000000003", readAfter: snowflake(1) },
    ];
    const count = await catchUpMissedMessages({
      fetchConnectors: async () => connectors,
      fetchMessagesAfter: async (channelId) => {
        if (channelId === "100000000000000002") throw Object.assign(new Error("Missing Access"), { status: 403, code: 50001 });
        return [message({ id: "300000000000000002" })];
      },
      relay: async () => {},
      checkpoint: async () => true,
    });
    assert.equal(count, 1);
    assert.deepEqual(lines.map(line => JSON.parse(line) as unknown), [{ event: "discord_gateway_catch_up_failed", connectorId: "c1", status: 403, code: 50001 }]);
  });
});
