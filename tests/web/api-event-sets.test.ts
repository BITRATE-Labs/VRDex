import { execFileSync } from "node:child_process";
import { test } from "node:test";

test("the set API serves the public response, strips expired observations and never caches missing or withdrawn data", () => {
  execFileSync(process.execPath, ["--import", "tsx", "-e", `
    import assert from "node:assert/strict";
    import { readFileSync } from "node:fs";
    import { GET as list } from "./apps/web/src/app/api/v0/events/[slug]/sets/route.ts";
    import { GET as detail } from "./apps/web/src/app/api/v0/events/[slug]/sets/[setId]/route.ts";
    const { catalog, detail: selected } = JSON.parse(readFileSync("packages/api-contracts/tests/fixtures/event-sets.json", "utf8"));
    const slug = catalog.slug;
    const setId = selected.set.id;
    const url = "https://example.test/api/v0/events/" + slug + "/sets";
    const reads = [];
    let result;
    globalThis.fetch = async (url, init) => {
      const { path, args } = JSON.parse(init.body);
      reads.push({ path, args });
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
