import assert from "node:assert/strict";
import { test } from "node:test";
import { VrchatClient, VrchatProviderError } from "./vrchat-client.mjs";
import { harness as collectionHarness } from "./assignment-collection.fixture.mjs";

function harness(options = {}) {
  return collectionHarness({ collectionMode: "automatic", ...options });
}

for (const state of ["active", "connecting", "degraded"])
  test(`automatic ${state} only collects aggregates`, async () => {
    const h = harness({ state });
    await h.pass();
    assert.deepEqual(
      h.calls.filter((x) => ["operation", "read", "authority", "history"].includes(x)),
      [],
    );
    assert.ok(h.calls.includes("aggregate"));
    assert.ok(h.calls.includes("ingest"));
    if (state === "degraded") assert.ok(!h.calls.includes("connect"));
  });
test("automatic membership loss reports stop without a reconnect", async () => {
  const h = harness({
    state: "degraded",
    error: new VrchatProviderError("lost", { category: "membership", status: 403 }),
  });
  await h.pass();
  assert.ok(!h.calls.includes("connect"));
  assert.equal(h.failures[0]?.detail, "membership");
});
for (const [joinPolicy, groupVisibility, membershipStatus] of [
  ["request", "public", "none"],
  ["invite", "public", "invited"],
  ["unknown", "public", "requested"],
  ["free", "private", "member"],
])
  test(`automatic rejects ${joinPolicy}/${groupVisibility}/${membershipStatus} without joining`, async () => {
    const client = new VrchatClient({ authCookie: "test-cookie", userAgent: "test/1" });
    let joins = 0;
    client.getGroup = async () => ({ joinPolicy, groupVisibility, membershipStatus });
    client.joinGroup = async () => {
      joins++;
    };
    const result = await client.connectGroup("grp_00000000", {
      admissionMode: "automatic",
      authorizeRequest: async () => true,
    });
    assert.equal(joins, 0);
    assert.ok(result.admissionRequired);
  });
test("automatic free join confirms provider membership", async () => {
  const client = new VrchatClient({ authCookie: "test-cookie", userAgent: "test/1" });
  let joins = 0,
    reads = 0;
  client.getGroup = async () => ({
    joinPolicy: "free",
    groupVisibility: "public",
    membershipStatus: reads++ ? "member" : "none",
  });
  client.joinGroup = async () => {
    joins++;
  };
  assert.equal(
    (
      await client.connectGroup("grp_00000000", {
        admissionMode: "automatic",
        authorizeRequest: async () => true,
      })
    ).state,
    "active",
  );
  assert.equal(joins, 1);
  assert.equal(reads, 2);
});

for (const status of [403, 404])
  test(`automatic aggregate HTTP ${status} stops ambiguous membership loss`, async () => {
    const h = harness({
      error: new VrchatProviderError("lost access", { category: "visibility", status }),
    });
    await h.pass();
    assert.equal(h.failures[0]?.detail, "membership");
  });

for (const status of [403, 404])
  test(`automatic initial HTTP ${status} cannot enter a join retry`, async () => {
    const client = new VrchatClient({ authCookie: "test-cookie", userAgent: "test/1" });
    client.getGroup = async () => {
      throw new VrchatProviderError("unavailable", { status, category: "visibility" });
    };
    client.joinGroup = async () => assert.fail("Unavailable group must not be joined");
    assert.equal(
      (
        await client.connectGroup("grp_00000000", {
          admissionMode: "automatic",
          authorizeRequest: async () => true,
        })
      ).admissionRequired,
      "invalid",
    );
  });

function denyBudgetAfterMetadata(h, membershipStatus) {
  let allowed = true;
  const requests = [];
  h.sandbox.control.send = async (op) => {
    h.calls.push(op);
    if (op === "budget") {
      return { granted: allowed };
    }
    return { granted: true };
  };
  const client = new VrchatClient({ authCookie: "test-cookie", userAgent: "test/1" });
  client.getGroup = async () => {
    requests.push("metadata");
    allowed = false;
    return { joinPolicy: "free", groupVisibility: "public", membershipStatus };
  };
  h.sandbox.provider = client;
  return { client, requests };
}

for (const change of ["stop", "admission rollback"])
  test(`automatic ${change} after metadata prevents the unsent join`, async () => {
    const h = harness({ state: "connecting" });
    const { client, requests } = denyBudgetAfterMetadata(h, "none");
    client.joinGroup = async () => {
      requests.push("join");
    };
    await h.pass();
    assert.deepEqual(requests, ["metadata"]);
    assert.ok(!h.calls.includes("ingest"));
  });

test("automatic stop after metadata prevents the unsent instance request", async () => {
  const h = harness();
  const { client, requests } = denyBudgetAfterMetadata(h, "member");
  client.request = async () => {
    requests.push("instances");
    return [];
  };
  await h.pass();
  assert.deepEqual(requests, ["metadata"]);
  assert.ok(!h.calls.includes("ingest"));
});
