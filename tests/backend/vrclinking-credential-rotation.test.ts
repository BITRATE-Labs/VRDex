import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { convexTest } from "convex-test";

import { api, internal } from "../../convex/_generated/api";
import { getActiveControlProof } from "../../convex/_externalControl";
import { vrclinkingSecretRef } from "../../convex/_vrclinkingSecretRef";

import { newClerkUserId } from "./_clerkTestIdentity";
import { delegateCredential, modules, schema, seedDiscordControl, seedOwnedCommunity } from "./_externalControlFixture";

function seedLinkedClaimant(t: ReturnType<typeof convexTest>, now: number, name: string) {
  return t.run(async (ctx) => {
    const userId = await ctx.db.insert("users", {
      clerkUserId: `user_test_${globalThis.crypto.randomUUID()}`,
      email: `${name}@example.test`,
      emailVerificationTime: now,
    });
    await ctx.db.insert("discordVerificationWatermarks", {
      userId,
      discordUserId: `discord-${name}`,
      issuedGeneration: 1,
      appliedGeneration: 1,
      appliedAt: now,
      issuedAt: now,
      updatedAt: now,
    });

    return userId;
  });
}

describe("VRCLinking credential delegation", () => {
  // Every surface that compares a reference against a credential derives it
  // from the row rather than reading the stored string, so a row written before
  // the ARN form was retired still works end to end — now including the choice
  // between the per-credential name and the guild-only one an upgraded
  // installation's existing rows still use. Four sites had to
  // learn this one at a time; the audit path was the last and the quietest —
  // it reported "Not used yet" for a key being queried on every claim, which is
  // the opposite of what an operator needs to tell a dead delegation from a
  // live one.
  it("selects, stamps, and accepts a delegation stored in the retired ARN form", async () => {
    const t = convexTest({ schema, modules });
    const now = Date.now();
    const seeded = await seedOwnedCommunity(t, "delegation-legacy", now);
    const guildId = "32345678901234567";
    const legacyRef = `arn:aws:secretsmanager:us-east-1:123456789012:secret:vrdex/vrclinking/${guildId}-AbC123`;

    await seedDiscordControl(t, seeded.userId, guildId, now, "owner");

    await delegateCredential(t, seeded.identity, "delegation-legacy", guildId);

    // Registered through the mutation, then rewritten to the retired form:
    // registration rejects that form now, and the row an upgraded deployment
    // already holds is exactly what this is about.
    const credentialId = await t.run(async (ctx) => {
      const row = await ctx.db
        .query("communityVrclinkingCredentials")
        .filter((q) => q.eq(q.field("guildId"), guildId))
        .first();

      await ctx.db.patch(row!._id, { secretRef: legacyRef });

      return row!._id;
    });

    // Selection resolves the claimant's Discord identity, so the reservation
    // needs a user with one — not the community owner who delegated the key.
    const claimantId = await seedLinkedClaimant(t, now, "legacy-claimant");

    const reserved = await t.mutation(internal.vrclinkingCredentials.reserveAdapterDelegations, {
      userId: claimantId,
    });
    const delegation = reserved?.delegations.find(
      (row: { guildId: string }) => row.guildId === guildId,
    );

    assert.notEqual(delegation, undefined);
    // The guild-only name, because that is where this row's key actually is.
    // Its secret was written before per-credential naming and nothing copies it,
    // so emitting the per-credential reference would point every adapter at an
    // object that does not exist and take a working delegation offline.
    assert.equal(delegation?.secretRef, `secret://vrdex/vrclinking/${guildId}`);

    await t.run(async (ctx) =>
      ctx.runMutation(internal.vrclinkingCredentials.recordCredentialConsultations, {
        consulted: [{ credentialId, secretRef: delegation!.secretRef }],
      }),
    );
    assert.notEqual(
      (await t.run(async (ctx) => await ctx.db.get(credentialId)))?.lastConsultedAt,
      undefined,
    );

    const use = await t.run(async (ctx) =>
      ctx.runMutation(internal.vrclinkingCredentials.recordCredentialUse, {
        credentialId,
        secretRef: delegation!.secretRef,
        resultSummary: "Confirmed a VRC Linking identity attestation.",
      }),
    );
    assert.equal(use.accepted, true);
  });

  // Replacement takes a new row rather than patching in place. Every version of
  // a delegation derives the same guild-scoped reference, so with a stable id
  // the grant's recheck could not tell a response obtained with the superseded
  // key from one obtained with its replacement — and the resolver caches a
  // token for five minutes, which is long enough for a claim in flight across a
  // replacement to be granted on the old key and stamped against the new row.
  it("issues a new credential id when a community replaces its key", async () => {
    const t = convexTest({ schema, modules });
    const now = Date.now();
    const seeded = await seedOwnedCommunity(t, "delegation-replace", now);
    const guildId = "52345678901234567";

    await seedDiscordControl(t, seeded.userId, guildId, now, "owner");

    const asOwner = t.withIdentity(seeded.identity);
    const register = async () => {
      const reserved = await asOwner.mutation(api.vrclinkingCredentials.reserveCredential, {
        profileSlug: "delegation-replace",
        guildId,
      });

      return await asOwner.mutation(api.vrclinkingCredentials.activateCredential, {
        profileSlug: "delegation-replace",
        credentialId: reserved.credentialId,
      });
    };

    const first = await register();
    const second = await register();

    assert.equal(second.replaced, true);

    // The replaced key is unreachable the moment its row is revoked — names are
    // per credential and never reused — so activation has to hand the caller
    // the names to retire, or a community's live provider credential stays in
    // the store forever.
    assert.deepEqual(second.supersededSecretNames, [
      `vrdex/vrclinking/${guildId}/${first.credentialId}`,
    ]);

    // Idempotent: a retry after a lost response must report success rather than
    // looking like a failure. The route decides whether to delete the stored key
    // from this answer, so an activation reported as failed after it committed
    // would destroy the key it had just installed.
    const replay = await asOwner.mutation(api.vrclinkingCredentials.activateCredential, {
      profileSlug: "delegation-replace",
      credentialId: second.credentialId,
    });

    assert.equal(replay.credentialId, second.credentialId);
    // The same cleanup obligation, not an empty one: a lost response must not
    // also lose the names of the keys the first call retired.
    assert.deepEqual(replay.supersededSecretNames, second.supersededSecretNames);
    assert.notEqual(second.credentialId, first.credentialId);

    // The superseded row is revoked rather than deleted, so a response carrying
    // its id fails the grant recheck instead of matching the live delegation.
    assert.equal(
      (await t.run(async (ctx) => await ctx.db.get(first.credentialId)))?.state,
      "revoked",
    );
    assert.deepEqual(
      (
        await asOwner.query(api.vrclinkingCredentials.listCredentials, {
          profileSlug: "delegation-replace",
        })
      ).length,
      1,
    );
  });

  // Every row for a guild derives the same guild-scoped reference, so sending
  // one per row made the adapter repeat an identical lookup — spending that
  // community's quota once per row and, at five rows, filling the entire
  // fan-out with a single server while a guild that could actually attest the
  // claimant waited for a cooldown-limited retry.
  it("tries a second distinct key for a guild several profiles delegate", async () => {
    const t = convexTest({ schema, modules });
    const now = Date.now();
    const guildId = "42345678901234567";
    const first = await seedOwnedCommunity(t, "delegation-dup-a", now);
    const second = await seedOwnedCommunity(t, "delegation-dup-b", now);

    for (const [seeded, slug] of [
      [first, "delegation-dup-a"],
      [second, "delegation-dup-b"],
    ] as const) {
      await seedDiscordControl(t, seeded.userId, guildId, now, "owner");

      await delegateCredential(t, seeded.identity, slug, guildId);
    }

    const claimantId = await seedLinkedClaimant(t, now, "dup-claimant");

    const reserved = await t.mutation(internal.vrclinkingCredentials.reserveAdapterDelegations, {
      userId: claimantId,
    });

    // Two, not one. These rows used to derive a single shared reference, so
    // sending both was a duplicate lookup; per-credential names made them
    // different keys, and dropping all but the first let a stale key
    // deterministically suppress a working one. Capped so one guild still
    // cannot crowd out every other community in the fan-out.
    const delegations = reserved?.delegations ?? [];

    assert.deepEqual(
      delegations.map((delegation: { guildId: string }) => delegation.guildId),
      [guildId, guildId],
    );
    assert.equal(
      new Set(delegations.map((delegation: { secretRef: string }) => delegation.secretRef)).size,
      2,
    );
  });

  // Selection sorts by `lastConsultedAt`, so a delegation that is skipped but
  // never stamped stays at the head of the index forever. Once there are more
  // of those than the scan window, no usable delegation is reachable again.
  it("reports skipped delegations so their rotation position advances", async () => {
    const t = convexTest({ schema, modules });
    const now = Date.now();
    const lapsed = await seedOwnedCommunity(t, "delegation-lapsed", now);
    const live = await seedOwnedCommunity(t, "delegation-live", now);
    const lapsedGuild = "12345678901234567";
    const liveGuild = "22345678901234567";

    for (const [seeded, guildId] of [
      [lapsed, lapsedGuild],
      [live, liveGuild],
    ] as const) {
      await seedDiscordControl(t, seeded.userId, guildId, now, "owner");
    }

    await delegateCredential(t, lapsed.identity, "delegation-lapsed", lapsedGuild);
    await delegateCredential(t, live.identity, "delegation-live", liveGuild);

    const claimantId = await t.run(async (ctx) => {
      // The lapsed delegator's proof is past its revalidation window, which is
      // what makes their still-active credential ineligible.
      const proof = await getActiveControlProof(
        ctx.db,
        lapsed.userId,
        "discord_guild",
        lapsedGuild,
      );
      await ctx.db.patch(proof!._id, { revalidateAfter: now - 1 });

      const clerkUserId19 = newClerkUserId();
      const userId = await ctx.db.insert("users", {
        clerkUserId: clerkUserId19,
        email: "rotation-claimant@example.test",
        emailVerificationTime: now,
      });
      // A linked Discord identity is now VRDex's own verification watermark
      // rather than a sign-in provider account.
      await ctx.db.insert("discordVerificationWatermarks", {
        userId,
        discordUserId: "discord-claimant",
        issuedGeneration: 1,
        appliedGeneration: 1,
        appliedAt: now,
        issuedAt: now,
        updatedAt: now,
      });

      return userId;
    });

    const context = await t.mutation(internal.vrclinkingCredentials.reserveAdapterDelegations, {
      userId: claimantId,
    });

    assert.deepEqual(
      context?.delegations.map((delegation) => delegation.guildId),
      [liveGuild],
    );

    // Selecting stamps the rotation cursor in the same transaction, for the
    // ineligible row too — left unstamped it pins the head of the index and no
    // usable delegation is ever reached again.
    const rotated = await t.run(async (ctx) =>
      (await ctx.db.query("communityVrclinkingCredentials").collect()).filter(
        (row) => row.lastRotatedAt !== undefined,
      ),
    );
    assert.equal(rotated.length, 2);
  });

  /**
   * A backlog whose rows all carry the same `createdAt` — a bulk import, or a
   * migration that stamped one timestamp across a batch — has to drain, not
   * stall.
   *
   * The sweep used to page with `.gt("createdAt", cursor)`, and that cursor is
   * not unique: advancing past the last row of a batch stepped over every row
   * sharing its millisecond. Nothing due was actually lost, because both filters
   * are functions of `createdAt` and so rows sharing one share their verdict —
   * but the safety of the skip rested on that coincidence rather than on
   * anything the loop said. This pins the outcome instead.
   */
  it("drains a backlog whose rows all share one timestamp", async () => {
    const t = convexTest({ schema, modules });
    const now = Date.now();
    const seeded = await seedOwnedCommunity(t, "delegation-backlog", now);
    const guildId = "82345678901234567";
    // One millisecond for all sixty, and old enough that every row is due.
    const createdAt = now - 60 * 60 * 1000;

    await t.run(async (ctx) => {
      const profile = await ctx.db
        .query("profiles")
        .withIndex("by_slug", (q) => q.eq("slug", "delegation-backlog"))
        .unique();

      for (let index = 0; index < 60; index += 1) {
        const credentialId = await ctx.db.insert("communityVrclinkingCredentials", {
          communityProfileId: profile!._id,
          guildId,
          secretRef: "",
          state: "revoked",
          delegatedByUserId: seeded.userId,
          revokedAt: createdAt,
          createdAt,
          updatedAt: createdAt,
        });

        // Per-credential, so the legacy-name liveness guard has no shared name
        // to withhold and every row is a genuine obligation.
        await ctx.db.patch(credentialId, {
          secretRef: vrclinkingSecretRef(guildId, credentialId),
        });
      }
    });

    const first = await t.mutation(internal.vrclinkingCredentials.claimOverdueSecretCleanups, {});

    assert.equal(first.length, 50);

    // Retired, as the sweep route confirms them, which is what takes them out of
    // the index and lets the next run reach what is behind them.
    await t.run(async (ctx) => {
      for (const obligation of first) {
        await ctx.db.patch(obligation.credentialId, { secretRetiredAt: Date.now() });
      }
    });

    const second = await t.mutation(internal.vrclinkingCredentials.claimOverdueSecretCleanups, {});

    // The remaining ten, not zero: sharing a timestamp with a full batch must not
    // put a row permanently out of the sweep's reach.
    assert.equal(second.length, 10);
    assert.equal(new Set(second.map((row) => row.credentialId)).size, 10);
  });

  /**
   * Withheld legacy rows must not pin the head of every sweep.
   *
   * A revoked row whose guild-scoped name another profile is still active on is
   * due forever: the liveness guard refuses to retire it, so nothing stamps it
   * and it leads the index again tomorrow. Counting those against the batch let
   * a batch's worth of them fill every sweep with rows that produce no work,
   * while a per-credential obligation behind them kept its key indefinitely.
   */
  it("reaches obligations behind a batch of permanently withheld rows", async () => {
    const t = convexTest({ schema, modules });
    const now = Date.now();
    const sharedGuild = "92345678901234500";
    const ownGuild = "92345678901234501";
    const seeded = await seedOwnedCommunity(t, "delegation-withheld", now);
    const createdAt = now - 60 * 60 * 1000;

    await t.run(async (ctx) => {
      const profile = await ctx.db
        .query("profiles")
        .withIndex("by_slug", (q) => q.eq("slug", "delegation-withheld"))
        .unique();

      // The live delegation whose shared name keeps every legacy row below
      // unretirable, for as long as it stays active.
      await ctx.db.insert("communityVrclinkingCredentials", {
        communityProfileId: profile!._id,
        guildId: sharedGuild,
        secretRef: `secret://vrdex/vrclinking/${sharedGuild}`,
        state: "active",
        delegatedByUserId: seeded.userId,
        createdAt,
        updatedAt: createdAt,
      });

      // A full batch of them, all older than the obligation behind them so they
      // lead the index.
      for (let index = 0; index < 50; index += 1) {
        await ctx.db.insert("communityVrclinkingCredentials", {
          communityProfileId: profile!._id,
          guildId: sharedGuild,
          secretRef: `secret://vrdex/vrclinking/${sharedGuild}`,
          state: "revoked",
          delegatedByUserId: seeded.userId,
          revokedAt: createdAt,
          createdAt,
          updatedAt: createdAt,
        });
      }

      // Behind them, and genuinely retirable: its own guild, its own name.
      const reachable = await ctx.db.insert("communityVrclinkingCredentials", {
        communityProfileId: profile!._id,
        guildId: ownGuild,
        secretRef: "",
        state: "revoked",
        delegatedByUserId: seeded.userId,
        revokedAt: createdAt + 1,
        createdAt: createdAt + 1,
        updatedAt: createdAt + 1,
      });

      await ctx.db.patch(reachable, {
        secretRef: vrclinkingSecretRef(ownGuild, reachable),
      });
    });

    const obligations = await t.mutation(
      internal.vrclinkingCredentials.claimOverdueSecretCleanups,
      {},
    );

    // Exactly the reachable one. The fifty ahead of it are due and selected, and
    // the guard drops all fifty — so they must cost the scan, not the batch.
    assert.equal(obligations.length, 1);
    assert.match(obligations[0]!.secretName, new RegExp(`^vrdex/vrclinking/${ownGuild}/`));

    // And they move. Withholding is permanent — no path stamps `secretRetiredAt`
    // on a name another profile still resolves through — so if the scan kept
    // returning to them by age, a wide enough head of them would outrun any read
    // cap and every later obligation would sit behind it forever. Stamped, they
    // sort behind everything the scan has not reached yet.
    const scanned = await t.run(async (ctx) =>
      (await ctx.db.query("communityVrclinkingCredentials").collect()).filter(
        (row) => row.state === "revoked" && row.guildId === sharedGuild,
      ),
    );

    assert.equal(scanned.length, 50);
    assert.ok(scanned.every((row) => row.lastCleanupScanAt !== undefined));

    // The one handed out is deliberately not stamped: it leaves the index when
    // its retirement is confirmed, and if that never lands it has to lead the
    // next scan, because that retry is the only one it gets.
    const handedOut = await t.run(async (ctx) => ctx.db.get(obligations[0]!.credentialId));

    assert.equal(handedOut?.lastCleanupScanAt, undefined);
  });
});
