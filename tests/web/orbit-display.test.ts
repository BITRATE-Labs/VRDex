import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { describe, it } from "node:test";
import { digest, height, pilot, publicSchedule, width } from "../../apps/web/src/lib/server/orbit/schedule";
import { displayResponse } from "../../apps/web/src/lib/server/orbit/display";

const fixture = {
  id: pilot.id, communitySlug: pilot.community, slug: pilot.slug,
  title: "Garden Session", communityName: "Orbit Lab",
  startAt: Date.UTC(2030, 0, 26, 4), endAt: Date.UTC(2030, 0, 26, 8),
  source: { label: "Test", sourceType: "manual" }, status: "scheduled", watchSurfaceEnabled: false,
  summary: "Never show this", posterImageUrl: "https://media.example.test/skip.png",
  lineup: [
    { key: "b", position: 1, displayLabel: "Turquoise b2b Sienna", startAt: Date.UTC(2030, 0, 26, 5) },
    { key: "a", position: 0, displayLabel: "Indigo", startAt: Date.UTC(2030, 0, 26, 4) },
    { key: "c", position: 2, displayLabel: "Meadow" },
  ],
};
const base = "https://sandbox.vrdex.net/api/v0/world-displays/orbit-spawn/";
const now = fixture.startAt - 1;
function get(value: unknown, file = "display.json", etag = "", method = "GET") {
  const request = new Request(base + file, { method, headers: { "If-None-Match": etag } });
  return displayResponse(request, file, value, now);
}

describe("Orbit sandbox schedule", () => {
  it("uses the stable event page, billed order and one row per shared set", () => {
    const result = publicSchedule(fixture, now)!;
    assert.equal(result.link, "https://sandbox.vrdex.net/" + pilot.community + "/events/" + pilot.slug);
    assert.deepEqual(result.rows.map(row => row.name), ["Indigo", "Turquoise b2b Sienna", "Meadow"]);
    assert.equal(result.rows[2].start, null);
    assert.doesNotMatch(JSON.stringify(result), /media\.example|Never show/);
    assert.equal(publicSchedule(fixture, fixture.endAt), null);
    const untimed = publicSchedule({ ...fixture, startAt: undefined, endAt: undefined,
      scheduleKind: "date_only", eventDate: "2030-01-26" }, now)!;
    assert.equal(untimed.start, null);
    assert.ok(untimed.rows.every(row => row.start === null));
  });

  it("rechecks both URLs and updates the art even when the same address repeats", async () => {
    const seen = new Map<string, string>();
    let previous = "";
    for (let i = 0; i < 4; i++) {
      const event = { ...fixture, title: i === 0 ? fixture.title : "Garden Session II",
        lineup: fixture.lineup.map((row, index) => index ? row : { ...row, displayLabel: "Duo " + Math.max(i, 1) }) };
      const index = get(event, "display.json", previous);
      assert.equal(index.status, 200);
      previous = index.headers.get("ETag")!;
      assert.ok(previous);
      assert.equal(get(event, "display.json", "W/" + previous).status, 304);
      assert.match(index.headers.get("Cache-Control")!, /must-revalidate/);
      const doc = await index.json();
      assert.equal(doc.version, 1);
      assert.equal(doc.display, "orbit-spawn");
      assert.equal(doc.groups.length, 1);
      const group = doc.groups[0];
      assert.equal(group.code, "BITR8");
      assert.deepEqual(group.prints, Array(48).fill(0));
      assert.deepEqual(group.gallery, [0, 0, 0]);
      const bank = group.featured[0];
      assert.ok(bank === 1 || bank === 2);
      assert.deepEqual(group.featured, [bank, width, height]);
      const file = "featured-0" + bank + ".png";
      assert.equal(get(event, "featured-0" + (3 - bank) + ".png").status, 404);
      const image = get(event, file, seen.get(file));
      assert.equal(image.status, 200);
      const bytes = Buffer.from(await image.arrayBuffer());
      assert.equal(bytes.subarray(1, 4).toString(), "PNG");
      assert.equal(bytes.readUInt32BE(16), width);
      assert.equal(bytes.readUInt32BE(20), height);
      assert.equal(group.revision, digest(bytes).slice(0, 24));
      const tag = image.headers.get("ETag")!;
      assert.equal(get(event, file, tag).status, 304);
      assert.equal(get(event, file, "", "HEAD").body, null);
      assert.equal(get(event, file, "", "HEAD").headers.get("Content-Length"), String(bytes.length));
      assert.match(image.headers.get("Cache-Control")!, /must-revalidate/);
      seen.set(file, tag);
    }
    assert.ok(seen.size <= 2);
  });

  it("drops revoked, expired or mismatched records before serving cached pixels", async () => {
    for (const event of [null, { ...fixture, id: "other" }, { ...fixture, communitySlug: "other" },
      { ...fixture, slug: "other" }, { ...fixture, status: "cancelled" },
      { ...fixture, startAt: now - 100, endAt: now - 1 }]) {
      const old = get(fixture);
      const response = get(event, "display.json", old.headers.get("etag")!);
      assert.deepEqual((await response.json()).groups, []);
      for (const file of ["featured-01.png", "featured-02.png"]) assert.equal(get(event, file, "*").status, 404);
    }
    assert.throws(() => get({ ...fixture, title: null }));
  });

  it("guards the actual endpoint and only reads the pinned anonymous projection", () => {
    const output = execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
      import assert from "node:assert/strict";
      import { GET, HEAD } from "./apps/web/src/app/api/v0/world-displays/orbit-spawn/[file]/route.ts";
      import { pilot } from "./apps/web/src/lib/server/orbit/schedule.ts";
      const fixture = ${JSON.stringify(fixture)};
      const base = ${JSON.stringify(base)};
      const calls = [];
      let data = fixture;
      globalThis.fetch = async (_url, init) => {
        const body = JSON.parse(init.body);
        calls.push([body.path, body.args]);
        return Response.json({ status: "success", value: data });
      };
      function call(file, opts = {}) {
        const req = new Request(base + file + (opts.query ?? ""), {
          method: opts.head ? "HEAD" : "GET", headers: { host: "sandbox.vrdex.net", ...opts.headers },
        });
        return (opts.head ? HEAD : GET)(req, { params: Promise.resolve({ file }) });
      }
      assert.equal((await call("display.json", { headers: { host: "vrdex.net" } })).status, 404);
      process.env.VERCEL_ENV = "production";
      assert.equal((await call("display.json")).status, 404);
      process.env.VERCEL_ENV = "preview";
      for (const file of ["featured-03.png", "gallery-01.png", "wrong.json"]) assert.equal((await call(file)).status, 404);
      assert.equal((await call("display.json", { query: "?token=test" })).status, 400);
      assert.equal((await call("display.json", { query: "?event=other" })).status, 404);
      assert.equal((await call("display.json", { headers: { authorization: "Bearer test" } })).status, 404);
      assert.equal(calls.length, 0);
      const res = await call("display.json");
      assert.equal(res.status, 200);
      const bank = (await res.json()).groups[0].featured[0];
      assert.deepEqual(calls, [["events:getPublicBySlug", [{ slug: pilot.slug }]]]);
      assert.equal((await call("featured-0" + bank + ".png", { head: true })).status, 200);
      data = null;
      assert.equal((await call("featured-0" + bank + ".png")).status, 404);
      data = { invalid: true };
      assert.equal((await call("display.json")).status, 503);
      console.log("OK");
    `], {
      encoding: "utf8",
      env: { ...process.env, TSX_TSCONFIG_PATH: "apps/web/tsconfig.json", VRDEX_RATE_LIMIT_STORE: "memory",
        VERCEL_ENV: "preview", CONVEX_URL: "https://fixture.convex.cloud" },
    });
    assert.match(output, /OK/);
  });
});
