import assert from "node:assert/strict";
import { it } from "node:test";
import { api } from "../../convex/_generated/api";
import { WorldDisplayObservationSchema } from "../../packages/api-contracts/src/world-displays";
import { serveDisplay } from "../../apps/web/src/lib/server/world-displays/serve";
import { fixture } from "../backend/helpers/event-sets-fixture";

const display = "orbit-spawn";
const origin = "https://example.org/api/v0/world-displays/" + display + "/";
const path = "observed-01.json";
const header = { version: 1, display, slot: 1, code: "CLUB1", communitySlug: "concert" };
type Source = Parameters<typeof serveDisplay>[3];
async function setup() {
  const f = await fixture();
  const channel = await f.t.run(({ db }) => db.insert("worldDisplayConnections", {
    display, slot: 1, code: "CLUB1", communityProfileId: f.club.id, name: "Concert",
    enabled: true, lineups: true, prints: Array(13).fill(null), grants: [], mirrorApproved: true, shareOnPages: true,
    version: 1, updatedAt: f.now,
  }));
  const never = async (): Promise<never> => { throw Error("A current set must not load the directory, history or media"); };
  const source: Source = {
    slots: never, channel: never, read: never,
    observed: args => f.t.query(api.worldDisplays.publicObservation, args),
  };
  const read = (name = path, init?: RequestInit) =>
    serveDisplay(new Request(origin + name, init), display, name.split("/"), source);
  const data = async () => WorldDisplayObservationSchema.parse(await (await read()).json());
  return { ...f, source, channel, read, data };
}

it("serves one B2B while the next DJ is scheduled and never exports a stream, mirror copy or draft", async () => {
  const f = await setup();
  const res = await f.read(path, { headers: { "If-None-Match": "*" } });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "private, no-store");
  assert.equal(res.headers.has("etag"), false);
  assert.equal(res.headers.has("x-vrdex-public-mirror"), false);
  const body = await res.text();
  assert.ok(Buffer.byteLength(body) <= 8192);
  assert.deepEqual(WorldDisplayObservationSchema.parse(JSON.parse(body)), {
    ...header, current: { eventId: f.eventId, setId: f.duoId, labels: ["Noa", "Ellis"],
      observedAt: f.now - 1_000, expiresAt: f.now + 14_000 },
  });
  const head = await f.read(path, { method: "HEAD" });
  assert.equal(head.headers.get("content-length"), String(Buffer.byteLength(body)));
  assert.equal(await head.text(), "");
  for (const name of ["pages/" + path, "observed-00.json", "observed-09.json", "observed-02.json", "observed-1.json"]) {
    assert.equal((await f.read(name)).status, 404);
  }
  await f.t.run(({ db }) => db.patch(f.channel, { lineups: false, shareOnPages: false }));
  assert.equal((await f.read()).status, 404);
});

it("clears the live label on slate, stale output, a second program or a withdrawn event", async () => {
  const f = await setup();
  const empty = async () => assert.deepEqual(await f.data(), { ...header, current: null });
  await f.t.run(({ db }) => db.patch(f.sessionId, { observedSlotKey: undefined }));
  await empty();
  await f.t.run(({ db }) => db.patch(f.sessionId, { observedSlotKey: f.duoId, outputHealthObservedAt: f.now - 15_001 }));
  await empty();
  await f.t.run(({ db }) => db.patch(f.sessionId, { outputHealthObservedAt: f.now }));
  assert.equal((await f.data()).current?.setId, f.duoId);
  const other = await f.t.run(({ db }) => db.insert("eventMediaPrograms", {
    communityProfileId: f.club.id, eventId: f.eventId, state: "live", publicLinks: [], directFallbackLinks: [],
    createdAt: f.now, updatedAt: f.now,
  }));
  await empty();
  await f.t.run(({ db }) => db.delete(other));
  await f.t.run(({ db }) => db.patch(f.eventId, { publicationState: "draft_private" }));
  await empty();
  await f.t.run(({ db }) => db.patch(f.club.id, { publicSurfacingState: "opted_out" }));
  assert.equal((await f.read()).status, 404);
});

it("preserves plain-text artist names in the observed B2B, including angle brackets", async () => {
  const f = await setup();
  const labels = ["<3", "<>"] as const;
  await f.t.run(({ db }) => db.patch(f.duoId, {
    displayLabel: labels.join(" b2b "),
    performers: [{ label: labels[0], personProfileId: f.noa.id }, { label: labels[1], personProfileId: f.ellis.id }],
  }));
  const response = await f.read();
  assert.equal(response.status, 200);
  assert.deepEqual(WorldDisplayObservationSchema.parse(await response.json()).current?.labels, labels);
});

it("drops an observation expired in transit, bounds Unicode, and distinguishes a read outage", async () => {
  const f = await setup();
  const saved = await f.source.observed!({ display, slot: 1 });
  assert.ok(saved?.current);
  const current = saved.current;
  f.source.observed = async () => ({ ...saved, current: { ...current, observedAt: 1, expiresAt: 2 } });
  assert.equal((await f.data()).current, null);
  f.source.observed = async () => ({ ...saved, current: { ...current, labels: ["<a> " + "🎧".repeat(120)] } });
  const [label] = (await f.data()).current!.labels;
  assert.ok(label.length <= 128 && label.endsWith("🎧"));
  assert.ok(label.startsWith("<a> "));
  f.source.observed = async () => { throw Error("temporary failure"); };
  const outage = await f.read();
  assert.equal(outage.status, 503);
  assert.equal(await outage.text(), "");
});
