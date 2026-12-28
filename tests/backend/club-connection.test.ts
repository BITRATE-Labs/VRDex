import assert from "node:assert/strict";
import { it } from "node:test";
import { convexTest } from "convex-test";
import { insertStaffAuthority, seedConnectedClub, staffSubject } from "./_connectedClubFixture";
import { schema } from "./_convexTestSchema";
import { makeFunctionReference } from "convex/server";
const modules = {
  "../../convex/clubConnection.ts": () => import("../../convex/clubConnection"),
  "../../convex/_generated/api.ts": () => import("../../convex/_generated/api"),
};
const ref = (name: string) =>
  makeFunctionReference<any>(`clubConnection:${name}`);
it("returns server timing for nonce-backed connection reads without renewing authority", async () => {
  const s = await setup();
  await s.t.mutation(ref("recordAuthority"), s.snapshot);
  const before = Date.now();
  const result = await s.owner.query(ref("get"), {
    communityProfileId: s.communityProfileId,
    freshnessNonce: "display-attempt",
  });
  assert.ok(result.now >= before && result.now <= Date.now());
  assert.equal(result.authority.observedAt, s.snapshot.authority.observedAt);
});
it("denies role configuration across clubs and expired worker leases", async () => {
  const s = await setup();
  const foreignRole = await s.t.run(async (ctx) => {
    const profile = await ctx.db.get(s.communityProfileId);
    const { _id, _creationTime, ...fields } = profile!;
    const other = await ctx.db.insert("profiles", {
      ...fields,
      slug: "other-club",
    });
    const role = await ctx.db.get(s.roleId);
    const { _id: roleId, _creationTime: created, ...roleFields } = role!;
    return await ctx.db.insert("communityRoles", {
      ...roleFields,
      communityProfileId: other,
    });
  });
  await assert.rejects(
    s.owner.mutation(ref("setProviderRoleAllowlist"), {
      communityProfileId: s.communityProfileId,
      roleId: foreignRole,
      providerRoleIds: [],
      expectedUpdatedAt: 0,
    }),
  );
  await s.t.run((ctx) =>
    ctx.db.patch(s.leaseId, { expiresAt: Date.now() - 1 }),
  );
  assert.deepEqual(await s.t.mutation(ref("recordAuthority"), s.snapshot), {
    recorded: false,
  });
});
function setup() {
  const t = convexTest({ schema, modules });
  return seedConnectedClub(t);
}
it("integration staff configure features but cannot expand provider role grants", async () => {
  const s = await setup();
  const subject = staffSubject();
  await s.t.run(({ db }) => insertStaffAuthority(db, s, subject));
  const staff = s.t.withIdentity(subject);
  await staff.mutation(ref("setFeature"), {
    communityProfileId: s.communityProfileId,
    feature: "posts",
    enabled: true,
  });
  await assert.rejects(
    staff.mutation(ref("setProviderRoleAllowlist"), {
      communityProfileId: s.communityProfileId,
      roleId: s.roleId,
      providerRoleIds: [],
      expectedUpdatedAt: 0,
    }),
  );
  await s.t.run((ctx) => ctx.db.patch(s.roleId, { state: "deleted" }));
  await assert.rejects(
    staff.query(ref("get"), { communityProfileId: s.communityProfileId }),
  );
});
it("preserves analytics default and other tab's feature changes", async () => {
  const s = await setup();
  assert.deepEqual(
    (
      await s.owner.query(ref("get"), {
        communityProfileId: s.communityProfileId,
      })
    ).enabledFeatures,
    ["analytics"],
  );
  await assert.rejects(
    s.t.query(ref("get"), { communityProfileId: s.communityProfileId }),
  );
  await s.owner.mutation(ref("setFeature"), {
    communityProfileId: s.communityProfileId,
    feature: "posts",
    enabled: true,
  });
  await s.owner.mutation(ref("setFeature"), {
    communityProfileId: s.communityProfileId,
    feature: "instances",
    enabled: true,
  });
  await s.owner.mutation(ref("setFeature"), {
    communityProfileId: s.communityProfileId,
    feature: "analytics",
    enabled: false,
  });
  await s.owner.mutation(ref("setFeature"), {
    communityProfileId: s.communityProfileId,
    feature: "posts",
    enabled: true,
  });
  assert.deepEqual(
    (
      await s.owner.query(ref("get"), {
        communityProfileId: s.communityProfileId,
      })
    ).enabledFeatures,
    ["posts", "instances"],
  );
});
it("records only bound fresh fenced own-member snapshots and invalidates credential rotation", async () => {
  const s = await setup();
  for (const patch of [
    { workerKeyHash: "wrong" },
    { fencingToken: 2 },
    { workerId: "old" },
    { epochStartedAt: 0 },
    { authority: { ...s.snapshot.authority, userId: "usr_other" } },
    { authority: { ...s.snapshot.authority, observedAt: Date.now() - 120000 } },
  ])
    assert.deepEqual(
      await s.t.mutation(ref("recordAuthority"), { ...s.snapshot, ...patch }),
      { recorded: false },
    );
  assert.deepEqual(await s.t.mutation(ref("recordAuthority"), s.snapshot), {
    recorded: true,
  });
  assert.ok(
    (
      await s.owner.query(ref("get"), {
        communityProfileId: s.communityProfileId,
      })
    ).authority,
  );
  await s.t.run((ctx) =>
    ctx.db.patch(s.collectorAccountId, { credentialGeneration: 2 }),
  );
  assert.equal(
    (
      await s.owner.query(ref("get"), {
        communityProfileId: s.communityProfileId,
      })
    ).authority,
    null,
  );
});
it("owner sets bounded provider role IDs on an existing local role", async () => {
  const s = await setup();
  const providerRoleIds = ["grol_11111111-1111-1111-1111-111111111111"];
  const original = (await s.t.run(ctx => ctx.db.get(s.roleId)))!;
  await s.owner.mutation(ref("setProviderRoleAllowlist"), {
    communityProfileId: s.communityProfileId,
    roleId: s.roleId,
    providerRoleIds,
    expectedUpdatedAt: original.updatedAt,
  });
  assert.deepEqual(
    (
      await s.owner.query(ref("get"), {
        communityProfileId: s.communityProfileId,
      })
    ).roles[0].providerRoleIds,
    providerRoleIds,
  );
  await assert.rejects(
    s.owner.mutation(ref("setProviderRoleAllowlist"), {
      communityProfileId: s.communityProfileId,
      roleId: s.roleId,
      providerRoleIds: ["arbitrary"],
      expectedUpdatedAt: (await s.t.run(ctx => ctx.db.get(s.roleId)))!.updatedAt,
    }),
  );
});
it("normalizes provider roles and rejects a stale allowlist from another tab", async () => {
  const s = await setup();
  const upper = "grol_AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA";
  const lower = upper.toLowerCase();
  const original = (await s.owner.query(ref("get"), {
    communityProfileId: s.communityProfileId,
  })).roles[0];
  const firstUpdatedAt = await s.owner.mutation(ref("setProviderRoleAllowlist"), {
    communityProfileId: s.communityProfileId, roleId: s.roleId,
    expectedUpdatedAt: original.updatedAt, providerRoleIds: [upper, lower],
  });
  let stored = (await s.t.run(ctx => ctx.db.get(s.roleId)))!;
  assert.deepEqual(stored.permittedProviderRoleIds, [lower]);
  assert.equal(stored.updatedAt, firstUpdatedAt);
  assert.ok(stored.updatedAt > original.updatedAt);

  const firstTab = (await s.owner.query(ref("get"), {
    communityProfileId: s.communityProfileId,
  })).roles[0];
  const secondTab = { ...firstTab };
  await s.owner.mutation(ref("setProviderRoleAllowlist"), {
    communityProfileId: s.communityProfileId, roleId: s.roleId,
    expectedUpdatedAt: firstTab.updatedAt, providerRoleIds: [],
  });
  stored = (await s.t.run(ctx => ctx.db.get(s.roleId)))!;
  await assert.rejects(s.owner.mutation(ref("setProviderRoleAllowlist"), {
    communityProfileId: s.communityProfileId, roleId: s.roleId,
    expectedUpdatedAt: secondTab.updatedAt,
    providerRoleIds: secondTab.providerRoleIds,
  }), /Refresh to continue/);
  assert.deepEqual((await s.t.run(ctx => ctx.db.get(s.roleId)))!, stored);
  assert.deepEqual(stored.permittedProviderRoleIds, []);
});
