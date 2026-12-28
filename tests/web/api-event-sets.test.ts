import { execFileSync } from "node:child_process";
import { test } from "node:test";

test("the set API serves the public response, strips expired observations and never caches missing or withdrawn data", () => {
  execFileSync(process.execPath, ["--import", "tsx", "-e", `
    import assert from "node:assert/strict";
    import { catalog, detail as selected } from "./packages/api-contracts/tests/fixtures/event-sets.ts";
    import { GET as list } from "./apps/web/src/app/api/v0/events/[slug]/sets/route.ts";
    import { GET as detail } from "./apps/web/src/app/api/v0/events/[slug]/sets/[setId]/route.ts";
    import { GET as status } from "./apps/web/src/app/api/event-live/[slug]/selecta/route.ts";
    import { checkApiRateLimit, clientIpForRequest } from "./apps/web/src/lib/server/api-rate-limit.ts";
    const slug = catalog.slug;
    const setId = selected.set.id;
    const url = "https://example.test/api/v0/events/" + slug + "/sets";
    const trusted = { "x-vercel-forwarded-for": "192.0.2.20" };
    const reads = [];
    let result, listings, requests = 0;
    const room = { id: "fe12ab".padEnd(64, "0"), code: "B12TQ8" };
    globalThis.fetch = async (url, init) => {
      if (url === "https://selecta-rooms.basicbit.net/v1/rooms") {
        requests++;
        return Response.json({ rooms: [{ room: room.id, name: "Open decks", listeners: 3, dj: "Noa", key: "f".repeat(64) }] });
      }
      const { path, args } = JSON.parse(init.body);
      reads.push({ path, args });
      if (path === "eventSetRooms:linked") {
        assert.ok([[], [room.id]].some(ids => JSON.stringify(ids) === JSON.stringify(args[0].publicIds)));
        if (!listings) throw Error("lookup unavailable");
        return Response.json({ status: "success", value: listings, logLines: [] });
      }
      return Response.json({ status: "success", value: result, logLines: [] });
    };
    async function read(id, expectedStatus = 200, query = "") {
      const request = new Request(url + (id ? "/" + id : "") + query, { headers: trusted });
      const response = id ? await detail(request, { params: Promise.resolve({ slug, setId: id }) })
        : await list(request, { params: Promise.resolve({ slug }) });
      assert.equal(response.status, expectedStatus);
      assert.equal(response.headers.get("Cache-Control"), "no-store");
      return response.json();
    }
    await read(null, 400, "?access_token=synthetic");
    await read(setId, 400, "?access_token=synthetic");
    assert.equal(reads.length, 0);
    const now = Date.now();
    result = { ...catalog, onAir: { ...catalog.onAir, observedAt: now - 1_000, expiresAt: now + 14_000 } };
    assert.deepEqual(await read(null), result);
    assert.deepEqual(reads[0], { path: "eventSets:listPublic", args: [{ slug }] });
    for (const observedAt of [now - 15_000, now + 60_000]) {
      result.onAir = { ...catalog.onAir, observedAt, expiresAt: observedAt + 15_000 };
      const body = await read(null);
      assert.equal(Object.hasOwn(body, "onAir"), false);
      assert.deepEqual(body.sets, catalog.sets);
    }
    result = selected;
    assert.deepEqual(await read(setId), selected);
    assert.deepEqual(reads.at(-1), { path: "eventSets:getPublic", args: [{ slug, setId }] });
    const match = { setId, ref: "attachment", index: 0, endAt: now + 14_000 };
    const statusRequest = (query = "", headers = trusted, event = slug) => status(
      new Request("https://example.test/api/event-live/" + event + "/selecta" + query, { headers }),
      { params: Promise.resolve({ slug: event }) });
    assert.equal((await statusRequest("?access_token=bad")).status, 400);
    assert.equal((await statusRequest("", { authorization: "Bearer synthetic" })).status, 400);
    listings = [match];
    const before = reads.length;
    for (const headers of [{}, { "x-forwarded-for": "192.0.2.20" }, { "x-vercel-forwarded-for": "invalid" },
      { "x-vercel-forwarded-for": "192.0.2.20,192.0.2.21" }]) {
      const response = await statusRequest("", headers);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("Cache-Control"), "no-store");
      assert.deepEqual(await response.json(), []);
    }
    process.env.VERCEL = "";
    assert.deepEqual(await (await statusRequest()).json(), []);
    assert.equal(reads.length, before);
    assert.equal(requests, 0);
    process.env.VRDEX_TRUSTED_PROXY_CLIENT_IP_HEADER = "x-verified-client";
    listings = [];
    assert.deepEqual(await (await statusRequest("", { "x-verified-client": "192.0.2.20" }, "unlinked")).json(), []);
    assert.equal(reads.length, before + 1);
    assert.equal(requests, 0);
    listings = [match];
    assert.equal((await (await statusRequest("", { "x-verified-client": "192.0.2.21" })).json())[0].id, room.id);
    process.env.VERCEL = "1";
    const response = await statusRequest();
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.deepEqual(await response.json(), [{ setId, ref: match.ref, id: room.id, listeners: 3, expiresAt: match.endAt }]);
    for (const detail of [false, true]) {
      const id = detail ? setId : null;
      const { onAir, ...lineup } = catalog;
      const expected = detail ? selected : lineup;
      result = { ...expected, roomRefs: [match.ref] };
      listings = [match];
      const data = await read(id);
      assert.deepEqual((data.set ?? data.sets[0]).room, room);
      assert.equal(data.roomRefs, undefined);
      if (!detail) assert.equal(data.sets[1].room, undefined);
      for (const unavailable of [[], undefined, [{ ...match, ref: "replaced" }],
        [{ ...match, index: -1 }], [{ ...match, endAt: now - 1 }]]) {
        listings = unavailable;
        assert.deepEqual(await read(id), expected);
      }
    }
    assert.equal(requests, 1);
    delete process.env.CONVEX_ADMIN_TOKEN;
    listings = [match];
    assert.deepEqual(await (await statusRequest()).json(), []);
    assert.deepEqual(await read(setId), selected);
    await read("other", 404);
    result = null;
    await read(null, 404);
    await read(setId, 404);
    result = { ...catalog, unexpected: "private" };
    assert.doesNotMatch(JSON.stringify(await read(null, 503)), /private/);
    const identity = { kind: "ip", value: clientIpForRequest(new Request(url, { headers: trusted })) };
    const untrusted = await checkApiRateLimit({ routeClass: "event_live_display", identity: { kind: "ip", value: "unknown" }, increment: false });
    assert.equal(untrusted.remaining, 119);
    const budget = routeClass => checkApiRateLimit({ routeClass, identity, increment: false });
    const api = await budget("anonymous_public_read");
    const remaining = await budget("event_live_display");
    assert.equal(remaining.limit, 120);
    assert.equal(remaining.remaining, 116);
    for (let i = 0; i <= remaining.remaining; i++) await checkApiRateLimit({ routeClass: "event_live_display", identity });
    const limited = await statusRequest();
    assert.equal(limited.status, 429);
    assert.equal(limited.headers.get("Cache-Control"), "no-store");
    assert.ok(Number(limited.headers.get("Retry-After")) > 0);
    assert.equal((await statusRequest("", { "x-vercel-forwarded-for": "192.0.2.21" })).status, 200);
    assert.equal((await budget("anonymous_public_read")).remaining, api.remaining);
    result = selected;
    assert.deepEqual(await read(setId), selected);
  `], {
    env: { ...process.env, CONVEX_URL: "http://127.0.0.1:3210", VRDEX_RATE_LIMIT_STORE: "memory",
      CONVEX_ADMIN_TOKEN: "test-only", CONVEX_DEPLOY_KEY: "", CONVEX_SELF_HOSTED_ADMIN_KEY: "",
      VERCEL: "1", VRDEX_TRUSTED_PROXY_CLIENT_IP_HEADER: "", TSX_TSCONFIG_PATH: "apps/web/tsconfig.json" },
    encoding: "utf8",
  });
});
