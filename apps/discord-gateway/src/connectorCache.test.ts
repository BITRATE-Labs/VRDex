import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { createConnectorCache } from "./connectorCache";

describe("connector cache", () => {
  it("an in-flight miss cannot put the old connection back after a slash command", async () => {
    const query = { guildId: "g", channelId: "c" };
    const row = { ...query, connectorId: "c1", kind: "discord_announcements", direction: "import", mode: "hold", state: "active" };
    let finish!: (value: []) => void;
    const slowMiss = new Promise<[]>(resolve => { finish = resolve; });
    let reads = 0;
    const cache = createConnectorCache({ fetchConnectors: async () => ++reads === 1 ? slowMiss : [row] });
    const first = cache.get(query);
    const second = cache.get(query);
    cache.invalidate(query);
    assert.deepEqual(await cache.get(query), [row]);
    finish([]);
    assert.deepEqual(await Promise.all([first, second]), [[], []]);
    assert.deepEqual(await cache.get(query), [row]);
    assert.equal(reads, 2);
  });
  it("drops a cached miss immediately after the slash command", async () => {
    let reads = 0;
    const query = { guildId: "g", channelId: "c" };
    const cache = createConnectorCache({ fetchConnectors: async () => {
      reads += 1;
      return reads === 1 ? [] : [{ ...query, connectorId: "c1", kind: "discord_announcements", direction: "import", mode: "hold", state: "active" }];
    } });
    assert.deepEqual(await cache.get(query), []);
    cache.invalidate(query);
    assert.equal((await cache.get(query))[0].connectorId, "c1");
  });
  it("caches lookups for 60 seconds per channel", async () => {
    let now = 0, calls = 0;
    const cache = createConnectorCache({ now: () => now, fetchConnectors: async () => { calls += 1; return [{ connectorId: "c1", kind: "discord_announcements", direction: "import", mode: "hold", state: "active", guildId: "g", channelId: "c" }]; } });
    await cache.get({ guildId: "g", channelId: "c" }); now = 59_999; await cache.get({ guildId: "g", channelId: "c" }); assert.equal(calls, 1);
    now = 60_001; await cache.get({ guildId: "g", channelId: "c" }); assert.equal(calls, 2);
    await cache.get({ guildId: "g", channelId: "other" }); assert.equal(calls, 3);
    await cache.get({ guildId: "g" }); assert.equal(calls, 4);
  });

  it("does not cache a failed lookup", async () => {
    let calls = 0;
    const cache = createConnectorCache({ fetchConnectors: async () => { calls += 1; if (calls === 1) throw new Error("down"); return []; } });
    await assert.rejects(cache.get({ guildId: "g", channelId: "c" }));
    assert.deepEqual(await cache.get({ guildId: "g", channelId: "c" }), []);
    assert.equal(calls, 2);
  });
});
