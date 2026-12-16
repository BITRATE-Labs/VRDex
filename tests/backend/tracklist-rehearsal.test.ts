import assert from "node:assert/strict";
import { test } from "node:test";
import { convexTest } from "convex-test";
import { api, internal } from "../../convex/_generated/api";
import schemaModule from "../../convex/schema";
import { clerkTestIdentity, newClerkUserId } from "./_clerkTestIdentity";

const schema = (schemaModule as unknown as { default?: typeof schemaModule }).default ?? schemaModule;
const modules = {
  "../../convex/_generated/api.ts": () => import("../../convex/_generated/api"),
  "../../convex/hostedSmokeFixtures.ts": () => import("../../convex/hostedSmokeFixtures"),
  "../../convex/eventSets.ts": () => import("../../convex/eventSets"),
};

test("sandbox rehearsal creates only synthetic performers and requires withdrawal before cleanup", async t => {
  const run = "0123456789abcdef";
  const expectedDeploymentUrl = "https://test-preview-001.convex.cloud";
  const setup = { run, expectedDeploymentUrl, action: "create" as const };
  const cleanup = { ...setup, action: "clean" as const };
  const env = { VRDEX_DEPLOYMENT_ENV: "preview", VRDEX_ENABLE_HOSTED_SMOKE_FIXTURE: "true", CONVEX_CLOUD_URL: expectedDeploymentUrl };
  for (const [key, value] of Object.entries(env)) {
    const previous = process.env[key];
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
    process.env[key] = value;
  }
  const db = convexTest(schema, modules);
  const rehearsal = internal.hostedSmokeFixtures.tracklistRehearsal;
  const subject = newClerkUserId();
  const artist = db.withIdentity(clerkTestIdentity(subject));
  for (const environment of ["production", "staging"]) {
    process.env.VRDEX_DEPLOYMENT_ENV = environment;
    await assert.rejects(db.mutation(rehearsal, setup), /preview|unavailable/);
  }
  process.env.VRDEX_DEPLOYMENT_ENV = "preview";
  await assert.rejects(artist.mutation(rehearsal, setup), /operator/);
  await assert.rejects(db.mutation(rehearsal, { ...setup, run: "not-this-one" }), /matching/);
  await assert.rejects(db.mutation(rehearsal, { ...setup, expectedDeploymentUrl: "https://wrong.convex.cloud" }), /matching/);
  await assert.rejects(db.mutation(rehearsal, setup), /test users/);
  const slug = "tracklist-" + run;
  const untouched = await db.run(async ({ db }) => {
    const other = await db.insert("users", { clerkUserId: newClerkUserId(), email: "unrelated@example.test" });
    for (const name of ["noa", "ellis"]) {
      await db.insert("users", { clerkUserId: name === "noa" ? subject : newClerkUserId(),
        email: slug + "-" + name + "+clerk_test@e2e.vrdex.net", emailVerificationTime: Date.now() });
    }
    return other;
  });
  await db.mutation(rehearsal, setup);
  await assert.rejects(db.mutation(rehearsal, setup), /fresh/);
  const [row] = await artist.query(api.eventSets.forLineup, { slug });
  assert.deepEqual(row.editors.map(e => e.label), ["Noa"]);
  assert.equal((await db.query(api.eventSets.listPublic, { slug }))?.sets[0].artists.length, 2);
  const { artistId, expectedVersion, expectedSlotUpdatedAt } = row.editors[0];
  const link = await artist.mutation(api.eventSets.publish, {
    artistId, expectedVersion, expectedSlotUpdatedAt, eventId: row.eventId, setId: row.setId,
    recording: { url: "https://soundcloud.com/example-artist/example-set" },
  });
  await assert.rejects(db.mutation(rehearsal, cleanup), /Withdraw/);
  await artist.mutation(api.eventSets.remove, link);
  assert.deepEqual(await db.mutation(rehearsal, cleanup), { cleaned: true, withdrawn: 1 });
  assert.equal(await db.query(api.eventSets.listPublic, { slug }), null);
  await db.run(async ({ db }) => {
    assert.deepEqual((await db.query("users").collect()).map(u => u._id), [untouched]);
    for (const table of ["profiles", "profileOwners", "events", "eventSlots", "eventSetRecordings"] as const)
      assert.equal((await db.query(table).collect()).length, 0);
  });
});
