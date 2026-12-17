import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { convexTest } from "convex-test";

import { api, internal } from "../../convex/_generated/api";
import {
  getActiveProfileLinks,
  linkProfileToAsset,
  recordExternalControlProof,
  requireControlProof,
} from "../../convex/_externalControl";

import { newClerkUserId, webSessionIdentity } from "./_clerkTestIdentity";
import { activeProofsForUser, modules, recordGuilds, schema, seedCommunity } from "./_externalControlFixture";
import { activeOwner } from "./_communityRecords";

describe("claiming a community with a verified guild", () => {
  it("requires a proof, then grants verified ownership and records the link", async () => {
    const t = convexTest({ schema, modules });
    const now = Date.now();
    const seeded = await t.run(async (ctx) => {
      const clerkUserId20 = newClerkUserId();
      const userId = await ctx.db.insert("users", {
        analyticsId: "abde12ef-abcd-4123-8abc-abcdef123456",
        analyticsPreference: { choice: "on", changedAt: now, policyVersion: "2026-11-10", source: "account", revision: 1 },
        clerkUserId: clerkUserId20,
        email: "claimer@example.test",
        emailVerificationTime: now,
      });
      await seedCommunity(ctx, "guild-claim", now);

      return {
        userId,
        identity: await webSessionIdentity(ctx, userId),
      };
    });
    const asUser = t.withIdentity(seeded.identity);

    // No proof yet: claiming must be refused rather than granting on assertion.
    await assert.rejects(
      () =>
        asUser.mutation(api.profileConnections.claimCommunityWithVerifiedGuild, {
          profileSlug: "guild-claim",
          guildId: "777",
        }),
      /CONTROL_NOT_VERIFIED/,
    );

    await t.run(async (ctx) => {
      await recordExternalControlProof(ctx.db, {
        userId: seeded.userId,
        assetType: "discord_guild",
        assetExternalId: "777",
        assetDisplayName: "Verified Server",
        controlLevel: "administrator",
        evidenceSource: "discord_oauth",
        now,
      });
    });

    const result = await asUser.mutation(api.profileConnections.claimCommunityWithVerifiedGuild, {
      profileSlug: "guild-claim",
      guildId: "777",
    });

    // Control of guild 777 is proved, but nothing says 777 is this listing's
    // server. Granting verified on the claimant's own choice of guild would let
    // a throwaway server take an unrelated community's listing and its badge.
    assert.equal(result.claimState, "claimed_unverified");

    await t.run(async (ctx) => {
      const links = await getActiveProfileLinks(ctx.db, result.profileId, "discord_guild");
      assert.equal(links.length, 1);
      assert.equal(links[0]?.assetExternalId, "777");
      assert.equal(links[0]?.linkRole, "primary");
      assert.notEqual(links[0]?.verifiedByProofId, undefined);
    });

    // A retry after a lost response, or a second call from the account UI, must
    // not pile up duplicate approved claim requests.
    const retry = await asUser.mutation(api.profileConnections.claimCommunityWithVerifiedGuild, {
      profileSlug: "guild-claim",
      guildId: "777",
      analyticsJourneyId: "1c64ccbd-6240-47ec-8a9a-e6d265f13736",
      analyticsEntrySource: "account",
      analyticsBrowserRestriction: "on",
    });

    // The link this claim wrote is the claimant's own assertion repeated back,
    // so it must not corroborate the retry into a verified state.
    assert.equal(retry.claimRequestId, null);
    assert.equal(retry.claimState, "claimed_unverified");

    await t.run(async (ctx) => {
      const requests = await ctx.db
        .query("profileClaimRequests")
        .withIndex("by_profileId_userId_state_updatedAt", (q) =>
          q.eq("profileId", result.profileId).eq("userId", seeded.userId).eq("state", "approved"),
        )
        .collect();
      assert.equal(requests.length, 1);
      assert.equal(
        (await getActiveProfileLinks(ctx.db, result.profileId, "discord_guild")).length,
        1,
      );
      const analytics = (await ctx.db.query("claimAnalyticsOutbox").collect()).filter(
        (row) => row.journeyId === "1c64ccbd-6240-47ec-8a9a-e6d265f13736",
      );
      assert.equal(analytics.length, 1);
      assert.equal(analytics[0]?.event, "claim_resolved");
      assert.equal(analytics[0]?.outcome, "claimed_unverified");
      assert.equal(analytics[0]?.connectionOnly, true);
      assert.equal(analytics[0]?.entrySource, "account");
    });
  });

  // Proofs are per verifying identity. A link references one row, and revoking
  // that row while the same user still holds a live proof for the same asset
  // through another Discord login must not report the connection as lost — the
  // asset is already attached, so there is no way to rebind it from the UI.
  it("stays verified while another live proof for the asset survives", async () => {
    const t = convexTest({ schema, modules });
    const now = Date.now();
    const seeded = await t.run(async (ctx) => {
      const clerkUserId21 = newClerkUserId();
      const userId = await ctx.db.insert("users", {
        clerkUserId: clerkUserId21,
        email: "two-proof-link@example.test",
        emailVerificationTime: now,
      });
      await seedCommunity(ctx, "two-proof-link", now);

      return { userId, identity: await webSessionIdentity(ctx, userId) };
    });
    const asUser = t.withIdentity(seeded.identity);

    for (const subject of ["discord-subject-a", "discord-subject-b"]) {
      await recordGuilds(asUser, subject, [{ id: "777", controlLevel: "administrator" }]);
    }
    await asUser.mutation(api.profileConnections.claimCommunityWithVerifiedGuild, {
      profileSlug: "two-proof-link",
      guildId: "777",
    });

    // Revoke whichever row the link happens to reference.
    await t.run(async (ctx) => {
      const links = await getActiveProfileLinks(ctx.db, (await ctx.db
        .query("profiles")
        .withIndex("by_slug", (q) => q.eq("slug", "two-proof-link"))
        .first())!._id, "discord_guild");
      await ctx.db.patch(links[0]!.verifiedByProofId!, { state: "revoked" });
    });

    const connections = await asUser.query(api.profileConnections.listProfileConnections, {
      profileSlug: "two-proof-link",
    });
    assert.equal(connections?.connections[0]?.verified, true);

    // With every proof for the asset gone, it does report unverified.
    await t.run(async (ctx) => {
      const proofs = await activeProofsForUser(ctx.db, seeded.userId);
      await Promise.all(proofs.map((proof) => ctx.db.patch(proof._id, { state: "revoked" })));
    });

    const afterAll = await asUser.query(api.profileConnections.listProfileConnections, {
      profileSlug: "two-proof-link",
    });
    assert.equal(afterAll?.connections[0]?.verified, false);
  });

  // Historical display survives expiry; privileged actions still need fresh proof.
  it("keeps historical verification after expiry but removes it on revocation", async () => {
    const t = convexTest({ schema, modules });
    const now = Date.now();
    const seeded = await t.run(async (ctx) => {
      const clerkUserId22 = newClerkUserId();
      const userId = await ctx.db.insert("users", {
        clerkUserId: clerkUserId22,
        email: "lapsing@example.test",
        emailVerificationTime: now,
      });
      await seedCommunity(ctx, "lapsing-connection", now);

      return {
        userId,
        identity: await webSessionIdentity(ctx, userId),
      };
    });
    const asUser = t.withIdentity(seeded.identity);

    await t.run(async (ctx) => {
      await recordExternalControlProof(ctx.db, {
        userId: seeded.userId,
        assetType: "discord_guild",
        assetExternalId: "888",
        controlLevel: "administrator",
        evidenceSource: "discord_oauth",
        now,
      });
    });
    await asUser.mutation(api.profileConnections.claimCommunityWithVerifiedGuild, {
      profileSlug: "lapsing-connection",
      guildId: "888",
    });

    const verifiedBefore = await asUser.query(api.profileConnections.listProfileConnections, {
      profileSlug: "lapsing-connection",
    });
    assert.equal(verifiedBefore?.connections[0]?.verified, true);

    for (const lapse of [
      // Revoked by OAuth reconciliation...
      { state: "revoked" as const },
      // Overdue evidence still records when control was proved.
      { state: "active" as const, revalidateAfter: now - 1 },
      { state: "stale" as const, revalidateAfter: now - 1 },
    ]) {
      await t.run(async (ctx) => {
        const proofs = await ctx.db
          .query("externalControlProofs")
          .withIndex("by_userId_assetType_assetExternalId", (q) =>
            q
              .eq("userId", seeded.userId)
              .eq("assetType", "discord_guild")
              .eq("assetExternalId", "888"),
          )
          .collect();
        await ctx.db.patch(proofs[0]!._id, lapse);
      });

      const connections = await asUser.query(api.profileConnections.listProfileConnections, {
        profileSlug: "lapsing-connection",
      });
      assert.equal(connections?.connections.length, 1);
      assert.equal(connections?.connections[0]?.verified, lapse.state !== "revoked");
      assert.equal(connections?.connections[0]?.verifiedAt, lapse.state === "revoked" ? undefined : now);
      await t.run(async (ctx) => {
        await assert.rejects(requireControlProof(ctx.db, seeded.userId, "discord_guild", "888", "manager"), /CONTROL_NOT_VERIFIED/);
      });
    }

    // Re-verifying must refresh the row the link already points at. Inserting a
    // replacement instead left every link referencing the dead row, so a
    // successfully re-verified connection read as unverified forever.
    await recordGuilds(t.withIdentity(seeded.identity), "discord-subject-a", [{ id: "888", controlLevel: "administrator" }]);

    const afterReverify = await asUser.query(api.profileConnections.listProfileConnections, {
      profileSlug: "lapsing-connection",
    });
    assert.equal(afterReverify?.connections.length, 1);
    assert.equal(afterReverify?.connections[0]?.verified, true);
  });

  // The no-match creation path grants ownership without verification. Proving
  // control of a server the listing already names is what upgrades that profile,
  // and an owner-present guard used to skip the upgrade entirely.
  it("upgrades an unverified owner when the listing already names their guild", async () => {
    const t = convexTest({ schema, modules });
    const now = Date.now();
    const seeded = await t.run(async (ctx) => {
      const clerkUserId23 = newClerkUserId();
      const staffId = await ctx.db.insert("users", {
        clerkUserId: clerkUserId23,
        email: "staff@example.test",
        emailVerificationTime: now,
      });
      const clerkUserId24 = newClerkUserId();
      const userId = await ctx.db.insert("users", {
        clerkUserId: clerkUserId24,
        email: "upgrade@example.test",
        emailVerificationTime: now,
      });
      const profileId = await seedCommunity(ctx, "upgrade-me", now);
      await ctx.db.patch(profileId, { claimState: "claimed_unverified", claimedAt: now });
      await ctx.db.insert("profileOwners", activeOwner(profileId, userId, now));
      await recordExternalControlProof(ctx.db, {
        userId,
        assetType: "discord_guild",
        assetExternalId: "999",
        controlLevel: "owner",
        evidenceSource: "discord_oauth",
        now,
      });
      // Somebody other than the claimant put guild 999 on record for this
      // listing. That is the association the claim is checked against.
      await linkProfileToAsset(ctx, {
        profileId,
        assetType: "discord_guild",
        assetExternalId: "999",
        linkedByUserId: staffId,
        now,
      });

      return {
        profileId,
        identity: await webSessionIdentity(ctx, userId),
      };
    });

    const result = await t
      .withIdentity(seeded.identity)
      .mutation(api.profileConnections.claimCommunityWithVerifiedGuild, {
        profileSlug: "upgrade-me",
        guildId: "999",
      });

    assert.equal(result.claimState, "claimed_verified");
  });

  // The verified branch is only reachable if some writer records an association
  // the claimant did not. `recordOperatorAssociation` is that writer; without it
  // `claimed_verified` would be dead code in production and only a test that
  // hand-inserts a link could reach it.
  it("reaches verified through an operator-recorded association", async () => {
    const t = convexTest({ schema, modules });
    const now = Date.now();
    const seeded = await t.run(async (ctx) => {
      const clerkUserId25 = newClerkUserId();
      const userId = await ctx.db.insert("users", {
        clerkUserId: clerkUserId25,
        email: "operator-seeded@example.test",
        emailVerificationTime: now,
      });
      await seedCommunity(ctx, "operator-seeded", now);
      await recordExternalControlProof(ctx.db, {
        userId,
        assetType: "discord_guild",
        assetExternalId: "424242424242424242",
        controlLevel: "owner",
        evidenceSource: "discord_oauth",
        now,
      });

      return {
        identity: await webSessionIdentity(ctx, userId),
      };
    });
    const asUser = t.withIdentity(seeded.identity);

    // Without the association, control of the guild is not evidence about this
    // listing, so ownership is granted unverified.
    assert.equal(
      (
        await asUser.mutation(api.profileConnections.claimCommunityWithVerifiedGuild, {
          profileSlug: "operator-seeded",
          guildId: "424242424242424242",
        })
      ).claimState,
      "claimed_unverified",
    );

    await t.mutation(internal.profileConnections.recordOperatorAssociation, {
      profileSlug: "operator-seeded",
      assetType: "discord_guild",
      assetExternalId: "424242424242424242",
      assetDisplayName: "Operator Seeded HQ",
    });

    assert.equal(
      (
        await asUser.mutation(api.profileConnections.claimCommunityWithVerifiedGuild, {
          profileSlug: "operator-seeded",
          guildId: "424242424242424242",
        })
      ).claimState,
      "claimed_verified",
    );
  });

  it("refuses a second claimant even with their own verified guild", async () => {
    const t = convexTest({ schema, modules });
    const now = Date.now();
    const seeded = await t.run(async (ctx) => {
      const clerkUserId26 = newClerkUserId();
      const ownerId = await ctx.db.insert("users", {
        clerkUserId: clerkUserId26,
        email: "first@example.test",
        emailVerificationTime: now,
      });
      const clerkUserId27 = newClerkUserId();
      const intruderId = await ctx.db.insert("users", {
        clerkUserId: clerkUserId27,
        email: "second@example.test",
        emailVerificationTime: now,
      });
      const profileId = await seedCommunity(ctx, "contested", now);
      await ctx.db.insert("profileOwners", activeOwner(profileId, ownerId, now));
      await recordExternalControlProof(ctx.db, {
        userId: intruderId,
        assetType: "discord_guild",
        assetExternalId: "888",
        controlLevel: "owner",
        evidenceSource: "discord_oauth",
        now,
      });

      return {
        identity: await webSessionIdentity(ctx, intruderId),
      };
    });

    await assert.rejects(
      () =>
        t.withIdentity(seeded.identity).mutation(
          api.profileConnections.claimCommunityWithVerifiedGuild,
          { profileSlug: "contested", guildId: "888" },
        ),
      /PROFILE_ALREADY_OWNED/,
    );
  });
});
