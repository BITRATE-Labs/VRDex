import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { convexTest } from "convex-test";

import { api } from "../../convex/_generated/api";
import { delegateCredential, modules, schema, seedDiscordControl, seedOwnedCommunity } from "./_externalControlFixture";

describe("VRCLinking credential delegation", () => {
  // Every reservation creates a Secrets Manager object, so the bound has to hold
  // against a burst — and a burst is entirely `pending`, because no request in
  // it has reached activation. Counting only settled rows let every concurrent
  // reservation through, each creating its own secret.
  // A request still in flight past the TTL could otherwise activate the very row
  // a later request has just scheduled for deletion — and with the file backend
  // that deletion is immediate, so the winning activation would come up backed
  // by nothing. The sweep takes the row out of `pending` first, which is the
  // only state `activateCredential` accepts.
  // A replacement that has reserved a row and is still writing its key would
  // otherwise activate afterwards, find no active predecessor, and promote
  // itself — resurrecting the delegation the owner had just revoked from another
  // tab, another session, or a co-owner.
  // A guild-scoped name is shared by every pre-naming row for that guild, across
  // profiles — so retiring one profile's legacy delegation must not hand back a
  // name another profile is still resolving through. Three separate rounds each
  // retired that name from a different path, which is why the check now lives in
  // one helper every path goes through.
  it("withholds a legacy name another profile still resolves through", async () => {
    const t = convexTest({ schema, modules });
    const now = Date.now();
    const guildId = "92345678901234567";
    const first = await seedOwnedCommunity(t, "legacy-shared-a", now);
    const second = await seedOwnedCommunity(t, "legacy-shared-b", now);

    for (const seeded of [first, second]) {
      await seedDiscordControl(t, seeded.userId, guildId, now, "owner");
    }

    await delegateCredential(t, first.identity, "legacy-shared-a", guildId);
    await delegateCredential(t, second.identity, "legacy-shared-b", guildId);

    // Both predate per-credential naming, so both resolve to the shared name.
    await t.run(async (ctx) => {
      const rows = await ctx.db.query("communityVrclinkingCredentials").collect();

      await Promise.all(
        rows.map((row) =>
          ctx.db.patch(row._id, { secretRef: `secret://vrdex/vrclinking/${guildId}` }),
        ),
      );
    });

    const revoked = await t
      .withIdentity(first.identity)
      .mutation(api.vrclinkingCredentials.revokeCredential, {
        profileSlug: "legacy-shared-a",
        guildId,
      });

    assert.equal(revoked.revoked, true);
    // Revoked, but nothing to retire: the key is not this profile's alone to
    // delete while the other profile still resolves through the same name.
    assert.deepEqual(revoked.retired, []);
  });

  // Deleting a key that does not exist yet succeeds, so a revoke racing a
  // reservation can retire a name moments before the POST creates it. Stamping
  // there would suppress the only durable handle to a key that then comes into
  // existence, so a cancelled reservation stays unretired until its writer is
  // presumed gone.
  it("holds retirement of a cancelled reservation while its writer may run", async () => {
    const t = convexTest({ schema, modules });
    const now = Date.now();
    const seeded = await seedOwnedCommunity(t, "delegation-late-write", now);
    const guildId = "13345678901234567";
    await seedDiscordControl(t, seeded.userId, guildId, now, "owner");

    const asOwner = t.withIdentity(seeded.identity);
    const reserved = await asOwner.mutation(api.vrclinkingCredentials.reserveCredential, {
      profileSlug: "delegation-late-write",
      guildId,
    });

    // The revoke path cancels it, and the route confirms the deletion of a key
    // that has not been written yet.
    await asOwner.mutation(api.vrclinkingCredentials.abandonCredential, {
      profileSlug: "delegation-late-write",
      credentialId: reserved.credentialId,
    });
    await asOwner.mutation(api.vrclinkingCredentials.confirmSecretsRetired, {
      profileSlug: "delegation-late-write",
      credentialIds: [reserved.credentialId],
    });

    const fresh = await t.run(async (ctx) => ctx.db.get(reserved.credentialId));

    // Not retired: a late write would otherwise leave a live key with nothing
    // able to find it.
    assert.equal(fresh?.secretRetiredAt, undefined);

    // Once the writer is presumed gone, the same confirmation settles it.
    await t.run(async (ctx) => {
      await ctx.db.patch(reserved.credentialId, { createdAt: now - 60 * 60 * 1000 });
    });
    await asOwner.mutation(api.vrclinkingCredentials.confirmSecretsRetired, {
      profileSlug: "delegation-late-write",
      credentialIds: [reserved.credentialId],
    });

    // Gone, not stamped: an aborted write is not audit history — nobody
    // delegated anything — and keeping every one of them would eventually put
    // the profile's revoked-row query past Convex's read limits.
    const settled = await t.run(async (ctx) => ctx.db.get(reserved.credentialId));

    assert.equal(settled, null);
  });

  it("cancels reservations for a guild the owner revokes", async () => {
    const t = convexTest({ schema, modules });
    const now = Date.now();
    const seeded = await seedOwnedCommunity(t, "delegation-revoke-race", now);
    const guildId = "82345678901234567";
    await seedDiscordControl(t, seeded.userId, guildId, now, "owner");

    const asOwner = t.withIdentity(seeded.identity);
    await delegateCredential(t, seeded.identity, "delegation-revoke-race", guildId);

    // A replacement in flight: reserved, key not yet written.
    const inFlight = await asOwner.mutation(api.vrclinkingCredentials.reserveCredential, {
      profileSlug: "delegation-revoke-race",
      guildId,
    });

    await asOwner.mutation(api.vrclinkingCredentials.revokeCredential, {
      profileSlug: "delegation-revoke-race",
      guildId,
    });

    await assert.rejects(
      () =>
        asOwner.mutation(api.vrclinkingCredentials.activateCredential, {
          profileSlug: "delegation-revoke-race",
          credentialId: inFlight.credentialId,
        }),
      /LINK_NOT_FOUND/,
    );

    const stillActive = await asOwner.query(api.vrclinkingCredentials.listCredentials, {
      profileSlug: "delegation-revoke-race",
    });

    assert.deepEqual(stillActive, []);
  });

  it("claims a stale reservation before its key can be deleted", async () => {
    const t = convexTest({ schema, modules });
    const now = Date.now();
    const seeded = await seedOwnedCommunity(t, "delegation-stale", now);
    const guildId = "72345678901234567";
    await seedDiscordControl(t, seeded.userId, guildId, now, "owner");

    const asOwner = t.withIdentity(seeded.identity);
    const stranded = await asOwner.mutation(api.vrclinkingCredentials.reserveCredential, {
      profileSlug: "delegation-stale",
      guildId,
    });

    // Age it past the reservation TTL without activating.
    await t.run(async (ctx) => {
      await ctx.db.patch(stranded.credentialId, { createdAt: now - 60 * 60 * 1000 });
    });

    const next = await asOwner.mutation(api.vrclinkingCredentials.reserveCredential, {
      profileSlug: "delegation-stale",
      guildId,
    });

    assert.deepEqual(
      next.abandoned.map((row: { credentialId: string }) => row.credentialId),
      [stranded.credentialId],
    );

    // The original request losing the race must not be able to bring it back.
    await assert.rejects(
      () =>
        asOwner.mutation(api.vrclinkingCredentials.activateCredential, {
          profileSlug: "delegation-stale",
          credentialId: stranded.credentialId,
        }),
      /LINK_NOT_FOUND/,
    );
  });

  it("counts reservations still in flight toward the write bound", async () => {
    const t = convexTest({ schema, modules });
    const now = Date.now();
    const seeded = await seedOwnedCommunity(t, "delegation-burst", now);
    const guildId = "62345678901234567";
    await seedDiscordControl(t, seeded.userId, guildId, now, "owner");

    const reserve = () =>
      t.withIdentity(seeded.identity).mutation(api.vrclinkingCredentials.reserveCredential, {
        profileSlug: "delegation-burst",
        guildId,
      });

    // None of these activate, so every row stays `pending`.
    for (let attempt = 0; attempt < 10; attempt += 1) {
      await reserve();
    }

    await assert.rejects(reserve, /TOO_MANY_OPEN_PROOFS/);
  });

  it("refuses a delegation for a guild the owner has not proved they manage", async () => {
    const t = convexTest({ schema, modules });
    const now = Date.now();
    const seeded = await seedOwnedCommunity(t, "delegation-unproved", now);

    await assert.rejects(
      () =>
        t.withIdentity(seeded.identity).mutation(api.vrclinkingCredentials.reserveCredential, {
          profileSlug: "delegation-unproved",
          guildId: "12345678901234567",
        }),
      /CONTROL_NOT_VERIFIED/,
    );
  });

  // The reference is derived from the guild now, so the whole class of
  // unresolvable references these used to enumerate is unreachable: there is no
  // argument to carry one. What is worth pinning is that the derived value is
  // the one the adapter resolves, and that a caller cannot smuggle its own.
  it("derives the guild-scoped reference and accepts no other", async () => {
    const t = convexTest({ schema, modules });
    const now = Date.now();
    const seeded = await seedOwnedCommunity(t, "delegation-derived", now);
    const guildId = "12345678901234567";
    await seedDiscordControl(t, seeded.userId, guildId, now, "owner");

    const reserved = await t
      .withIdentity(seeded.identity)
      .mutation(api.vrclinkingCredentials.reserveCredential, {
        profileSlug: "delegation-derived",
        guildId,
      });

    // Reserved, not delegated: the name exists so the key has somewhere to go,
    // and nothing selects the row until the write has landed.
    const pending = await t.run(async (ctx) => ctx.db.get(reserved.credentialId));

    assert.equal(pending?.state, "pending");
    assert.equal(reserved.secretName, `vrdex/vrclinking/${guildId}/${reserved.credentialId}`);

    await t
      .withIdentity(seeded.identity)
      .mutation(api.vrclinkingCredentials.activateCredential, {
        profileSlug: "delegation-derived",
        credentialId: reserved.credentialId,
      });

    const stored = await t.run(async (ctx) => ctx.db.get(reserved.credentialId));

    assert.equal(stored?.state, "active");
    assert.equal(
      stored?.secretRef,
      `secret://vrdex/vrclinking/${guildId}/${reserved.credentialId}`,
    );

    // A pasted VRCLinking token must never reach the database, and now it
    // cannot: there is no argument that would carry one, so Convex's validator
    // refuses the call before the handler runs.
    await assert.rejects(
      () =>
        t.withIdentity(seeded.identity).mutation(
          api.vrclinkingCredentials.reserveCredential,
          {
            profileSlug: "delegation-derived",
            guildId,
            secretRef: "eyJhbGciOiJIUzI1NiJ9.fake.token",
          } as never,
        ),
      /secretRef/,
    );
  });

  it("stores a reference the owner can see without exposing it, and revokes", async () => {
    const t = convexTest({ schema, modules });
    const now = Date.now();
    const seeded = await seedOwnedCommunity(t, "delegation-ok", now);
    const guildId = "12345678901234567";
    await seedDiscordControl(t, seeded.userId, guildId, now, "administrator");
    const asOwner = t.withIdentity(seeded.identity);

    await delegateCredential(t, seeded.identity, "delegation-ok", guildId);

    const listed = await asOwner.query(api.vrclinkingCredentials.listCredentials, {
      profileSlug: "delegation-ok",
    });
    assert.equal(listed.length, 1);
    assert.equal(listed[0]?.guildId, guildId);
    // The reference must not travel to a client-facing surface.
    assert.equal("secretRef" in (listed[0] ?? {}), false);

    const revoked = await asOwner.mutation(api.vrclinkingCredentials.revokeCredential, {
      profileSlug: "delegation-ok",
      guildId,
    });
    assert.equal(revoked.revoked, true);
    assert.deepEqual(
      await asOwner.query(api.vrclinkingCredentials.listCredentials, {
        profileSlug: "delegation-ok",
      }),
      [],
    );
  });
});
