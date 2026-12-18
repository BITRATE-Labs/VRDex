import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { convexTest } from "convex-test";

import { internal } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import type { MutationCtx } from "../../convex/_generated/server";
import { discordControlLevel } from "../../convex/discordVerification";
import {
  getActiveControlProof,
  getActiveProfileLinks,
  getProfilesLinkedToAsset,
  linkProfileToAsset,
  meetsControlLevel,
  recordExternalControlProof,
  removeProfileLink,
  requireControlProof,
} from "../../convex/_externalControl";

import { newClerkUserId } from "./_clerkTestIdentity";
import { activeProofsForUser, modules, schema, seedCommunity } from "./_externalControlFixture";

async function linkTwoGuilds(ctx: MutationCtx, profileId: Id<"profiles">, userId: Id<"users">, now: number) {
  for (const guildId of ["111", "222"]) {
    await linkProfileToAsset(ctx, {
      profileId,
      assetType: "discord_guild",
      assetExternalId: guildId,
      linkedByUserId: userId,
      now,
    });
  }
}

const ADMINISTRATOR = String(1 << 3);
const MANAGE_GUILD = String(1 << 5);
const SEND_MESSAGES = String(1 << 11);

describe("Discord control level mapping", () => {
  it("ranks ownership above Administrator above Manage Server", () => {
    assert.equal(discordControlLevel({ id: "1", owner: true, permissions: "0" }), "owner");
    assert.equal(discordControlLevel({ id: "2", permissions: ADMINISTRATOR }), "administrator");
    assert.equal(discordControlLevel({ id: "3", permissions: MANAGE_GUILD }), "manager");
  });

  it("rejects members without a management permission", () => {
    assert.equal(discordControlLevel({ id: "4", permissions: SEND_MESSAGES }), null);
  });

  // "We could not read this" is not "you do not manage this". Reconciliation
  // reads absence from the manageable list as evidence that control was lost,
  // so a malformed entry would revoke a working proof.
  it("refuses to guess at a guild whose permissions are unreadable", () => {
    assert.throws(() => discordControlLevel({ id: "5" }), /ADAPTER_UNAVAILABLE|permissions/);
    assert.throws(
      () => discordControlLevel({ id: "6", permissions: "not-a-number" }),
      /ADAPTER_UNAVAILABLE|permissions/,
    );
  });

  it("treats all three Discord management tiers as clearing the community bar", () => {
    for (const level of ["owner", "administrator", "manager"] as const) {
      assert.equal(meetsControlLevel(level, "manager"), true);
    }
    assert.equal(meetsControlLevel("manager", "owner"), false);
  });
});

describe("profile external links", () => {
  it("makes the first link primary and demotes the incumbent on promotion", async () => {
    const t = convexTest({ schema, modules });
    const now = Date.now();

    await t.run(async (ctx) => {
      const clerkUserId = newClerkUserId();
      const userId = await ctx.db.insert("users", {
        clerkUserId: clerkUserId,
        email: "links@example.test",
        emailVerificationTime: now,
      });
      const profileId = await seedCommunity(ctx, "link-order", now);

      await linkProfileToAsset(ctx, {
        profileId,
        assetType: "discord_guild",
        assetExternalId: "111",
        linkedByUserId: userId,
        now,
      });
      await linkProfileToAsset(ctx, {
        profileId,
        assetType: "discord_guild",
        assetExternalId: "222",
        linkedByUserId: userId,
        now,
      });

      const afterAdd = await getActiveProfileLinks(ctx.db, profileId, "discord_guild");
      assert.equal(afterAdd.find((l) => l.assetExternalId === "111")?.linkRole, "primary");
      assert.equal(afterAdd.find((l) => l.assetExternalId === "222")?.linkRole, "secondary");

      await linkProfileToAsset(ctx, {
        profileId,
        assetType: "discord_guild",
        assetExternalId: "222",
        linkRole: "primary",
        linkedByUserId: userId,
        now: now + 1,
      });

      const afterPromote = await getActiveProfileLinks(ctx.db, profileId, "discord_guild");
      assert.equal(afterPromote.filter((l) => l.linkRole === "primary").length, 1);
      assert.equal(afterPromote.find((l) => l.assetExternalId === "222")?.linkRole, "primary");
    });
  });

  // Re-verifying or re-claiming calls linkProfileToAsset again without a
  // linkRole. Defaulting on sibling count alone demoted the incumbent primary
  // and left the profile with none, silently changing public ordering.
  it("keeps an incumbent primary primary when the same asset is re-linked", async () => {
    const t = convexTest({ schema, modules });
    const now = Date.now();

    await t.run(async (ctx) => {
      const clerkUserId2 = newClerkUserId();
      const userId = await ctx.db.insert("users", {
        clerkUserId: clerkUserId2,
        email: "relink@example.test",
        emailVerificationTime: now,
      });
      const profileId = await seedCommunity(ctx, "link-relink", now);

      await linkTwoGuilds(ctx, profileId, userId, now);

      // Same asset, no explicit role — as every claim and proof path calls it.
      await linkProfileToAsset(ctx, {
        profileId,
        assetType: "discord_guild",
        assetExternalId: "111",
        linkedByUserId: userId,
        now: now + 1,
      });

      const links = await getActiveProfileLinks(ctx.db, profileId, "discord_guild");
      assert.equal(links.find((l) => l.assetExternalId === "111")?.linkRole, "primary");
      assert.equal(links.find((l) => l.assetExternalId === "222")?.linkRole, "secondary");
      assert.equal(links.filter((l) => l.linkRole === "primary").length, 1);
    });
  });

  it("keeps a re-linked secondary secondary", async () => {
    const t = convexTest({ schema, modules });
    const now = Date.now();

    await t.run(async (ctx) => {
      const clerkUserId3 = newClerkUserId();
      const userId = await ctx.db.insert("users", {
        clerkUserId: clerkUserId3,
        email: "relink-secondary@example.test",
        emailVerificationTime: now,
      });
      const profileId = await seedCommunity(ctx, "link-relink-secondary", now);

      await linkTwoGuilds(ctx, profileId, userId, now);

      await linkProfileToAsset(ctx, {
        profileId,
        assetType: "discord_guild",
        assetExternalId: "222",
        linkedByUserId: userId,
        now: now + 1,
      });

      const links = await getActiveProfileLinks(ctx.db, profileId, "discord_guild");
      assert.equal(links.find((l) => l.assetExternalId === "111")?.linkRole, "primary");
      assert.equal(links.find((l) => l.assetExternalId === "222")?.linkRole, "secondary");
    });
  });

  // Re-attaching reuses the removed row so an operator-recorded association
  // survives a remove/re-add, but the row must not bring its stale role or its
  // stale attribution back with it.
  it("reuses a removed link without restoring its role or its linker", async () => {
    const t = convexTest({ schema, modules });
    const now = Date.now();

    await t.run(async (ctx) => {
      const clerkUserId4 = newClerkUserId();
      const owner = await ctx.db.insert("users", {
        clerkUserId: clerkUserId4,
        email: "resurrect-owner@example.test",
        emailVerificationTime: now,
      });
      const clerkUserId5 = newClerkUserId();
      const other = await ctx.db.insert("users", {
        clerkUserId: clerkUserId5,
        email: "resurrect-other@example.test",
        emailVerificationTime: now,
      });
      const profileId = await seedCommunity(ctx, "link-resurrect", now);

      await linkProfileToAsset(ctx, {
        profileId,
        assetType: "discord_guild",
        assetExternalId: "111",
        linkedByUserId: owner,
        now,
      });
      await removeProfileLink(ctx, profileId, "discord_guild", "111", now + 1);
      await linkProfileToAsset(ctx, {
        profileId,
        assetType: "discord_guild",
        assetExternalId: "222",
        linkedByUserId: owner,
        now: now + 2,
      });

      // 111 comes back. It was primary before removal, but 222 holds that now.
      await linkProfileToAsset(ctx, {
        profileId,
        assetType: "discord_guild",
        assetExternalId: "111",
        linkedByUserId: other,
        now: now + 3,
      });

      const links = await getActiveProfileLinks(ctx.db, profileId, "discord_guild");
      assert.equal(links.length, 2);
      assert.equal(links.find((l) => l.assetExternalId === "222")?.linkRole, "primary");
      assert.equal(links.find((l) => l.assetExternalId === "111")?.linkRole, "secondary");
      // Re-attributed to whoever attached it, so resurrecting a row cannot hand
      // the new linker corroboration they did not earn.
      assert.equal(links.find((l) => l.assetExternalId === "111")?.linkedByUserId, other);
    });
  });

  // An operator record has no linker, and must survive a remove/re-add — that
  // is the whole reason re-attaching reuses the row.
  it("keeps an operator-recorded association through a remove and re-add", async () => {
    const t = convexTest({ schema, modules });
    const now = Date.now();

    await t.run(async (ctx) => {
      const clerkUserId6 = newClerkUserId();
      const owner = await ctx.db.insert("users", {
        clerkUserId: clerkUserId6,
        email: "operator-survives@example.test",
        emailVerificationTime: now,
      });
      const profileId = await seedCommunity(ctx, "link-operator-survives", now);

      await linkProfileToAsset(ctx, {
        profileId,
        assetType: "discord_guild",
        assetExternalId: "333",
        now,
      });
      await removeProfileLink(ctx, profileId, "discord_guild", "333", now + 1);
      await linkProfileToAsset(ctx, {
        profileId,
        assetType: "discord_guild",
        assetExternalId: "333",
        linkedByUserId: owner,
        now: now + 2,
      });

      const links = await getActiveProfileLinks(ctx.db, profileId, "discord_guild");
      assert.equal(links.length, 1);
      assert.equal(links[0]?.linkedByUserId, undefined);
    });
  });

  it("promotes a remaining link when the primary is removed", async () => {
    const t = convexTest({ schema, modules });
    const now = Date.now();

    await t.run(async (ctx) => {
      const clerkUserId7 = newClerkUserId();
      const userId = await ctx.db.insert("users", {
        clerkUserId: clerkUserId7,
        email: "remove@example.test",
        emailVerificationTime: now,
      });
      const profileId = await seedCommunity(ctx, "link-removal", now);

      await linkTwoGuilds(ctx, profileId, userId, now);

      await removeProfileLink(ctx, profileId, "discord_guild", "111", now + 1);

      const remaining = await getActiveProfileLinks(ctx.db, profileId, "discord_guild");
      assert.equal(remaining.length, 1);
      assert.equal(remaining[0]?.assetExternalId, "222");
      assert.equal(remaining[0]?.linkRole, "primary");
    });
  });

  it("lets one Discord guild back several community profiles", async () => {
    const t = convexTest({ schema, modules });
    const now = Date.now();

    await t.run(async (ctx) => {
      const clerkUserId8 = newClerkUserId();
      const userId = await ctx.db.insert("users", {
        clerkUserId: clerkUserId8,
        email: "shared@example.test",
        emailVerificationTime: now,
      });
      const first = await seedCommunity(ctx, "shared-one", now);
      const second = await seedCommunity(ctx, "shared-two", now);

      for (const profileId of [first, second]) {
        await linkProfileToAsset(ctx, {
          profileId,
          assetType: "discord_guild",
          assetExternalId: "999",
          linkedByUserId: userId,
          now,
        });
      }

      const sharing = await getProfilesLinkedToAsset(ctx.db, "discord_guild", "999");
      assert.equal(sharing.length, 2);
      // Each profile keeps its own primary; sharing an asset is not a conflict.
      assert.deepEqual(
        sharing.map((link) => link.linkRole),
        ["primary", "primary"],
      );
    });
  });
});

describe("external control proofs", () => {
  it("refreshes an existing proof instead of accumulating duplicates", async () => {
    const t = convexTest({ schema, modules });
    const now = Date.now();

    await t.run(async (ctx) => {
      const clerkUserId9 = newClerkUserId();
      const userId = await ctx.db.insert("users", {
        clerkUserId: clerkUserId9,
        email: "proof@example.test",
        emailVerificationTime: now,
      });

      const first = await recordExternalControlProof(ctx.db, {
        userId,
        assetType: "discord_guild",
        assetExternalId: "555",
        controlLevel: "manager",
        evidenceSource: "discord_oauth",
        now,
      });
      const second = await recordExternalControlProof(ctx.db, {
        userId,
        assetType: "discord_guild",
        assetExternalId: "555",
        controlLevel: "owner",
        evidenceSource: "discord_oauth",
        now: now + 5,
      });

      assert.equal(first, second);

      const proofs = await activeProofsForUser(ctx.db, userId);
      assert.equal(proofs.length, 1);
      assert.equal(proofs[0]?.controlLevel, "owner");
    });
  });

  // The sweeper marks overdue proofs stale in batches, so a proof can sit
  // `active` past its window until its batch runs. Consumption must not trust
  // the state field alone.
  it("refuses a proof whose revalidation window has passed even while active", async () => {
    const t = convexTest({ schema, modules });
    const now = Date.now();

    await t.run(async (ctx) => {
      const clerkUserId10 = newClerkUserId();
      const userId = await ctx.db.insert("users", {
        clerkUserId: clerkUserId10,
        email: "overdue@example.test",
        emailVerificationTime: now,
      });

      await recordExternalControlProof(ctx.db, {
        userId,
        assetType: "discord_guild",
        assetExternalId: "overdue-guild",
        controlLevel: "owner",
        evidenceSource: "discord_oauth",
        now,
        revalidateAfterMs: 1_000,
      });

      // Still active — the sweeper has not reached it yet.
      const proof = await getActiveControlProof(ctx.db, userId, "discord_guild", "overdue-guild");
      assert.equal(proof?.state, "active");

      await assert.rejects(
        () =>
          requireControlProof(
            ctx.db,
            userId,
            "discord_guild",
            "overdue-guild",
            "manager",
            now + 2_000,
          ),
        /CONTROL_NOT_VERIFIED/,
      );

      // Inside the window it still grants.
      const fresh = await requireControlProof(
        ctx.db,
        userId,
        "discord_guild",
        "overdue-guild",
        "manager",
        now + 500,
      );
      assert.equal(fresh.controlLevel, "owner");
    });
  });

  it("refuses to grant when control was never proved or is too weak", async () => {
    const t = convexTest({ schema, modules });
    const now = Date.now();

    await t.run(async (ctx) => {
      const clerkUserId11 = newClerkUserId();
      const userId = await ctx.db.insert("users", {
        clerkUserId: clerkUserId11,
        email: "weak@example.test",
        emailVerificationTime: now,
      });

      await assert.rejects(
        () => requireControlProof(ctx.db, userId, "discord_guild", "404", "manager"),
        /CONTROL_NOT_VERIFIED/,
      );

      await recordExternalControlProof(ctx.db, {
        userId,
        assetType: "vrchat_group",
        assetExternalId: "grp_weak",
        controlLevel: "manager",
        evidenceSource: "vrchat_api",
        now,
      });

      await assert.rejects(
        () => requireControlProof(ctx.db, userId, "vrchat_group", "grp_weak", "owner"),
        /CONTROL_LEVEL_TOO_LOW/,
      );
    });
  });
});

describe("control proof revalidation", () => {
  it("marks overdue proofs stale so they can no longer grant anything", async () => {
    const t = convexTest({ schema, modules });
    const now = Date.now();
    const userId = await t.run(async (ctx) => {
      const clerkUserId12 = newClerkUserId();
      const id = await ctx.db.insert("users", {
        clerkUserId: clerkUserId12,
        email: "overdue@example.test",
        emailVerificationTime: now,
      });
      await recordExternalControlProof(ctx.db, {
        userId: id,
        assetType: "discord_guild",
        assetExternalId: "expiring",
        controlLevel: "owner",
        evidenceSource: "discord_oauth",
        now,
        revalidateAfterMs: -1_000,
      });
      await recordExternalControlProof(ctx.db, {
        userId: id,
        assetType: "discord_guild",
        assetExternalId: "current",
        controlLevel: "owner",
        evidenceSource: "discord_oauth",
        now,
      });

      return id;
    });

    const result = await t.mutation(
      internal.profileConnections.markOverdueControlProofsStale,
      {},
    );
    assert.equal(result.stale, 1);

    await t.run(async (ctx) => {
      // The overdue proof no longer satisfies a control requirement...
      await assert.rejects(
        () => requireControlProof(ctx.db, userId, "discord_guild", "expiring", "manager"),
        /CONTROL_NOT_VERIFIED/,
      );
      // ...while one still inside its window is untouched.
      const live = await requireControlProof(
        ctx.db,
        userId,
        "discord_guild",
        "current",
        "manager",
      );
      assert.equal(live.state, "active");
    });
  });
});
