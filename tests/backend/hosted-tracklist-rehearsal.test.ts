import { strict as assert } from "node:assert";
import { it } from "node:test";
import { convexTest } from "convex-test";
import { api, internal } from "../../convex/_generated/api";
import schemaModule from "../../convex/schema";
import { newClerkUserId } from "./_clerkTestIdentity";
import { getPublicPersonUpcomingEvents } from "../../convex/_eventPublic";

const schema = (schemaModule as unknown as { default?: typeof schemaModule }).default ?? schemaModule;
const modules = {
  "../../convex/_generated/api.ts": () => import("../../convex/_generated/api"),
  "../../convex/eventSets.ts": () => import("../../convex/eventSets"),
  "../../convex/hostedSmokeFixtures.ts": () => import("../../convex/hostedSmokeFixtures"),
};
const run = "0123456789abcdef";
const slug = "tracklist-" + run;
const expectedDeploymentUrl = "https://test-preview.convex.cloud";

it("keeps both artists on the same disposable gig and refuses changes to altered records", async t => {
  const db = convexTest({ schema, modules });
  for (const [key, value] of Object.entries({
    CONVEX_CLOUD_URL: expectedDeploymentUrl, VRDEX_DEPLOYMENT_ENV: "preview", VRDEX_ENABLE_HOSTED_SMOKE_FIXTURE: "true",
  })) {
    const before = process.env[key];
    t.after(() => {
      if (before === undefined) delete process.env[key]; else process.env[key] = before;
    });
    process.env[key] = value;
  }
  const operation = (action: "upcoming" | "finish" | "clean", url = expectedDeploymentUrl) =>
    db.mutation(internal.hostedSmokeFixtures.tracklistRehearsal, { action, run, expectedDeploymentUrl: url });
  await assert.rejects(operation("upcoming", "https://other.convex.cloud"), /matching tracklist preview/);
  await assert.rejects(operation("upcoming"), /Verified test users/);
  await db.run(async ({ db }) => {
    for (const name of ["noa", "ellis"]) {
      await db.insert("users", { name, email: slug + "-" + name + "+clerk_test@e2e.vrdex.net",
        emailVerificationTime: Date.now(), clerkUserId: newClerkUserId() });
    }
  });
  process.env.VRDEX_DEPLOYMENT_ENV = "staging";
  await assert.rejects(operation("upcoming"), /matching tracklist preview/);
  process.env.VRDEX_DEPLOYMENT_ENV = "preview";
  await operation("upcoming");
  await assert.rejects(operation("upcoming"), /fresh tracklist fixture/);
  const sets = () => db.query(api.eventSets.listPublic, { slug });
  const before = await sets();
  assert.ok(before && before.sets.length === 1 && before.sets[0].startAt > Date.now());
  assert.deepEqual(before.sets[0].artists.map(artist => artist.label), ["Noa", "Ellis"]);
  const credits = await db.run(({ db }) => db.query("eventParticipants").collect());
  assert.equal(credits.length, 2);
  const gigs = () => db.run(({ db }) => Promise.all(credits.map(c => getPublicPersonUpcomingEvents(db, c.personProfileId, Date.now()))));
  assert.deepEqual((await gigs()).map(list => list.map(event => event.slug)), [[slug], [slug]]);
  await operation("finish");
  const after = await sets();
  assert.ok(after && after.sets[0].endAt! < Date.now());
  assert.equal(after.eventId, before.eventId);
  assert.equal(after.sets[0].id, before.sets[0].id);
  assert.deepEqual(after.sets[0].artists, before.sets[0].artists);
  assert.deepEqual(await gigs(), [[], []]);
  await assert.rejects(operation("finish"), /untouched upcoming/);
  await db.run(({ db }) => db.patch(credits[1]._id, { sourceLabel: "changed" }));
  await assert.rejects(operation("clean"), /Changed fixture/);
  assert.deepEqual(await sets(), after);
  await db.run(({ db }) => db.patch(credits[1]._id, { sourceLabel: slug }));
  await operation("clean");
  assert.equal(await sets(), null);
  await db.run(async ({ db }) => {
    for (const name of ["users", "profiles", "events", "eventSlots", "eventParticipants", "profileOwners"] as const) {
      assert.deepEqual(await db.query(name).collect(), []);
    }
  });
});
