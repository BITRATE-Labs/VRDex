import { execFileSync } from "node:child_process";
import { test } from "node:test";

test("the set API serves the public response, strips expired observations and never caches missing or withdrawn data", () => {
  execFileSync(process.execPath, ["--import", "tsx", "-e", `
    import assert from "node:assert/strict";
    import { catalog, detail as selected } from "./packages/api-contracts/tests/fixtures/event-sets.ts";
    import { GET as list } from "./apps/web/src/app/api/v0/events/[slug]/sets/route.ts";
    import { GET as detail } from "./apps/web/src/app/api/v0/events/[slug]/sets/[setId]/route.ts";
    const slug = catalog.slug;
    const setId = selected.set.id;
    const url = "https://example.test/api/v0/events/" + slug + "/sets";
    const reads = [];
    let result, listings;
    globalThis.fetch = async (url, init) => {
      const { path, args } = JSON.parse(init.body);
      reads.push({ path, args });
      if (path === "eventSetRooms:live") {
        if (!listings) throw Error("directory unavailable");
        return Response.json({ status: "success", value: listings, logLines: [] });
      }
      return Response.json({ status: "success", value: result, logLines: [] });
    };
    async function read(id, expectedStatus = 200, query = "") {
      const request = new Request(url + (id ? "/" + id : "") + query);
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
    const room = { id: "fe12ab".padEnd(64, "0"), code: "FE12AB" };
    const match = { ...room, setId, ref: "attachment", listeners: 3, key: "no", expiresAt: now + 14_000 };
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
        [{ ...match, id: "private" }], [{ ...match, expiresAt: now - 1 }]]) {
        listings = unavailable;
        assert.deepEqual(await read(id), expected);
      }
    }
    await read("other", 404);
    result = null;
    await read(null, 404);
    await read(setId, 404);
    result = { ...catalog, unexpected: "private" };
    assert.doesNotMatch(JSON.stringify(await read(null, 503)), /private/);
  `], {
    env: { ...process.env, CONVEX_URL: "http://127.0.0.1:3210", VRDEX_RATE_LIMIT_STORE: "memory",
      TSX_TSCONFIG_PATH: "apps/web/tsconfig.json" },
    encoding: "utf8",
  });
});
