import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { DeveloperTokenCreateRequestSchema } from "../../packages/api-contracts/src/schemas.account";
import { normalizeOAuthScopes } from "../../packages/api-contracts/src/oauth";
import { runApiProbe } from "./_apiRouteProbe";

describe("desktop Wardrobe authority", () => {
  it("does not offer delegated personal-library access to OAuth clients", () => {
    assert.throws(() => normalizeOAuthScopes(["wardrobe:sync"]), /Unsupported OAuth scope/);
  });

  it("rejects Wardrobe in the public developer token creation schema", () => {
    const create = (scope: string) => DeveloperTokenCreateRequestSchema.safeParse({ label: "Desktop", scopes: [scope] });
    assert.equal(create("wardrobe:sync").success, false);
    assert.equal(create("profile:read").success, true);
  });

  it("allows only a dedicated, personal token to choose its own owner", () => {
    const output = runApiProbe(`
      import assert from "node:assert/strict";
      import { wardrobeOwner } from "./apps/web/src/lib/server/wardrobe-sync.ts";
      const token = { kind: "api_token", ownerKind: "user", ownerUserId: "a", scopes: ["wardrobe:sync"] };
      assert.equal(wardrobeOwner(token), "a");
      for (const replacement of [
        { kind: "anonymous" }, { kind: "oauth" }, { ownerKind: "community" },
        { scopes: ["developer:write"] }, { scopes: ["profile:read", "wardrobe:sync"] },
      ]) assert.equal(wardrobeOwner({ ...token, ...replacement }), null);
      console.log("done");
    `);
    assert.match(output, /done/);
  });

  it("rejects malformed outfit uploads before calling Convex and accepts existing piece references", () => {
    const output = runApiProbe(`
      import assert from "node:assert/strict";
      import { parseUpload } from "./apps/web/src/lib/server/wardrobe-sync.ts";
      const set = { key: "main", title: "Main", items: ["older"], groups: [] };
      const put = groups => parseUpload({ account: "owner", version: 3, items: [], groups });
      assert.deepEqual(put([set]), { version: 3, items: [], groups: [set] });
      for (const invalid of [
        null, [null], ["set"], [{ ...set, title: 3 }], [{ ...set, extra: "bad" }],
        [{ ...set, items: [null] }], [{ ...set, items: ["a/b"] }], [{ ...set, cover: 0 }],
        [{ ...set, groups: ["main"] }], [{ ...set, groups: ["unknown"] }],
      ]) {
        assert.equal(put(invalid).status, 400);
      }
      console.log("done");
    `);
    assert.match(output, /done/);
  });

  it("bounds streamed bodies without requiring a content length from the proxy", () => {
    const output = runApiProbe(`
      import assert from "node:assert/strict";
      import { parseBody } from "./apps/web/src/lib/server/wardrobe-sync.ts";
      const url = "https://app.example.test/api/wardrobe/sync";
      const request = (body, extra = {}) => new Request(url, {
        method: "POST", body, headers: { "content-type": "application/json", ...extra },
      });
      assert.deepEqual(await parseBody(request('{"since":-1}'), false), { since: -1 });
      for (const invalid of ["[]", "null", "42", "{", new Uint8Array([255])]) {
        assert.equal((await parseBody(request(invalid), false)).status, 400);
      }
      const large = JSON.stringify({ value: "a".repeat(12_000) });
      assert.equal((await parseBody(request(large), false)).status, 413);
      assert.equal((await parseBody(request(large), true)).value.length, 12000);
      const batch = JSON.stringify({ items: Array(48).fill("a".repeat(32766)) });
      assert.equal((await parseBody(request(batch), true)).items.length, 48);
      const oversized = await parseBody(request("a".repeat(1_600_001)), true);
      assert.equal(oversized.status, 413);
      assert.equal((await oversized.json()).error, "body_too_large");
      assert.equal((await parseBody(request("{}", { "content-length": "4" }), false)).status, 400);
      for (const write of [true, false]) {
        const compressed = await parseBody(request("{}", { "content-encoding": "gzip" }), write);
        assert.equal(compressed.status, 415);
        assert.equal((await compressed.json()).error, "content_encoding");
      }
      console.log("done");
    `);
    assert.match(output, /done/);
  });

  it("denies anonymous requests and query credentials on reads and writes", () => {
    const output = runApiProbe(`
      import assert from "node:assert/strict";
      import { POST, PUT } from "./apps/web/src/app/api/wardrobe/sync/route.ts";
      const url = "https://app.example.test/api/wardrobe/sync";
      for (const operation of [POST, PUT]) {
        const options = { method: operation === PUT ? "PUT" : "POST", body: "{}" };
        assert.equal((await operation(new Request(url, options))).status, 401);
        assert.equal((await operation(new Request(url + "?token=fake", options))).status, 400);
      }
      console.log("done");
    `);
    assert.match(output, /done/);
  });
});
