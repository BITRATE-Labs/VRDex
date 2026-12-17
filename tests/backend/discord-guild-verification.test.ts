import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { convexTest } from "convex-test";

import { api, internal } from "../../convex/_generated/api";
import { getActiveControlProof, recordExternalControlProof } from "../../convex/_externalControl";

import { newClerkUserId, webSessionIdentity } from "./_clerkTestIdentity";
import { modules, recordGuilds, schema } from "./_externalControlFixture";

describe("Discord guild proof reconciliation", () => {
  // A fresh OAuth result is the complete manageable list, so a guild missing
  // from it is evidence control was lost. Leaving the old proof active would
  // let someone claim with a server they just demonstrated they no longer run.
  it("revokes proofs for guilds absent from a later verification", async () => {
    const t = convexTest({ schema, modules });
    const now = Date.now();
    const seeded = await t.run(async (ctx) => {
      const clerkUserId13 = newClerkUserId();
      const userId = await ctx.db.insert("users", {
        clerkUserId: clerkUserId13,
        email: "reconcile@example.test",
        emailVerificationTime: now,
      });

      return {
        userId,
        identity: await webSessionIdentity(ctx, userId),
      };
    });

    await t.run(async (ctx) => {
      for (const guildId of ["111", "222"]) {
        await recordExternalControlProof(ctx.db, {
          userId: seeded.userId,
          assetType: "discord_guild",
          assetExternalId: guildId,
          controlLevel: "administrator",
          evidenceSource: "discord_oauth",
          now,
        });
        if (guildId === "222") {
          const proof = await getActiveControlProof(ctx.db, seeded.userId, "discord_guild", guildId);
          assert.ok(proof);
          await ctx.db.patch(proof._id, { state: "stale" });
        }
      }
      // An unrelated asset type must survive reconciliation untouched.
      await recordExternalControlProof(ctx.db, {
        userId: seeded.userId,
        assetType: "vrchat_user",
        assetExternalId: "usr_keep",
        controlLevel: "self",
        evidenceSource: "vrclinking",
        now,
      });
    });

    await recordGuilds(t.withIdentity(seeded.identity), "discord-subject-a", [{ id: "111", name: "Still Managed", controlLevel: "owner" }]);

    await t.run(async (ctx) => {
      assert.notEqual(
        await getActiveControlProof(ctx.db, seeded.userId, "discord_guild", "111"),
        null,
      );
      assert.equal(
        await getActiveControlProof(ctx.db, seeded.userId, "discord_guild", "222"),
        null,
      );
      const removed = await ctx.db.query("externalControlProofs")
        .withIndex("by_userId_assetType_assetExternalId", q => q.eq("userId", seeded.userId).eq("assetType", "discord_guild").eq("assetExternalId", "222"))
        .first();
      assert.equal(removed?.state, "revoked");
      assert.notEqual(
        await getActiveControlProof(ctx.db, seeded.userId, "vrchat_user", "usr_keep"),
        null,
      );
    });
  });

  // Proofs are keyed by evidence subject, not just by user and asset. Sharing a
  // row across two Discord logins meant the second overwrote the first, and then
  // the second's reconciliation revoked the only row even though the first login
  // still controlled the guild.
  it("keeps a separate proof per Discord identity for the same guild", async () => {
    const t = convexTest({ schema, modules });
    const now = Date.now();
    const seeded = await t.run(async (ctx) => {
      const clerkUserId14 = newClerkUserId();
      const userId = await ctx.db.insert("users", {
        clerkUserId: clerkUserId14,
        email: "shared-guild@example.test",
        emailVerificationTime: now,
      });

      return {
        userId,
        identity: await webSessionIdentity(ctx, userId),
      };
    });
    const asUser = t.withIdentity(seeded.identity);

    for (const discordUserId of ["discord-subject-a", "discord-subject-b"]) {
      await recordGuilds(asUser, discordUserId, [
        { id: "999", name: "Shared Server", controlLevel: "administrator" },
      ]);
    }

    await t.run(async (ctx) => {
      const rows = await ctx.db.query("externalControlProofs")
        .withIndex("by_userId_assetType_assetExternalId", q => q.eq("userId", seeded.userId).eq("assetType", "discord_guild").eq("assetExternalId", "999"))
        .collect();
      for (const proof of rows) {
        if (proof.evidenceSubjectId === "discord-subject-b") await ctx.db.patch(proof._id, { state: "stale" });
      }
    });

    // B loses access. A still runs the server, so the guild must stay proved.
    await recordGuilds(asUser, "discord-subject-b", []);

    await t.run(async (ctx) => {
      const rows = await ctx.db
        .query("externalControlProofs")
        .withIndex("by_userId_assetType_assetExternalId", (q) =>
          q.eq("userId", seeded.userId).eq("assetType", "discord_guild").eq("assetExternalId", "999"),
        )
        .collect();
      assert.equal(rows.length, 2);
      assert.equal(rows.find(row => row.evidenceSubjectId === "discord-subject-b")?.state, "revoked");
      assert.deepEqual(
        rows.filter((row) => row.state === "active").map((row) => row.evidenceSubjectId),
        ["discord-subject-a"],
      );
      assert.notEqual(
        await getActiveControlProof(ctx.db, seeded.userId, "discord_guild", "999"),
        null,
      );
    });

    // The picker shows servers, not evidence, so one guild is one entry.
    const guilds = await asUser.query(api.discordVerification.getManageableGuilds, {});
    assert.deepEqual(
      guilds.map((guild) => guild.guildId),
      ["999"],
    );
  });

  // Two callbacks for the same identity can overlap, and Discord's answer can
  // change between their reads. Without an ordering check the last one to
  // arrive wins, so an older response could reactivate a guild a newer one just
  // revoked — with a fresh 30-day window on access Discord no longer reports.
  it("ignores a verification result the newer one already superseded", async () => {
    const t = convexTest({ schema, modules });
    const now = Date.now();
    const seeded = await t.run(async (ctx) => {
      const clerkUserId15 = newClerkUserId();
      const userId = await ctx.db.insert("users", {
        clerkUserId: clerkUserId15,
        email: "overlapping-callbacks@example.test",
        emailVerificationTime: now,
      });

      return { userId, identity: await webSessionIdentity(ctx, userId) };
    });
    const asUser = t.withIdentity(seeded.identity);
    const guild = [
      { id: "555", name: "Losing Access", controlLevel: "administrator" as const },
    ];
    // Both callbacks reserve before reading, so the order they were issued in is
    // fixed here rather than by whichever finishes first. Driven directly
    // instead of through the helper so the older one can arrive last.
    const first = (await asUser.mutation(
      internal.discordVerification.reserveGuildVerificationGeneration,
      { discordUserId: "discord-subject-a" },
    )) as { generation: number };
    const second = (await asUser.mutation(
      internal.discordVerification.reserveGuildVerificationGeneration,
      { discordUserId: "discord-subject-a" },
    )) as { generation: number };

    // The newer read saw the access gone and lands first.
    await asUser.mutation(internal.discordVerification.recordGuildControlProofs, {
      discordUserId: "discord-subject-a",
      generation: second.generation,
      guilds: [],
    });

    // The slow callback finally arrives carrying the older read.
    const superseded = (await asUser.mutation(
      internal.discordVerification.recordGuildControlProofs,
      { discordUserId: "discord-subject-a", generation: first.generation, guilds: guild },
    )) as { superseded: boolean };

    assert.equal(superseded.superseded, true);
    await t.run(async (ctx) => {
      assert.equal(
        await getActiveControlProof(ctx.db, seeded.userId, "discord_guild", "555"),
        null,
      );
    });

    // Nothing to order against in the rows themselves: a first verification
    // finding no manageable guilds writes nothing and revokes nothing. The
    // older read arriving afterwards must still lose, or it creates the access
    // the newer one said was gone.
    const emptyFirst = (await asUser.mutation(
      internal.discordVerification.reserveGuildVerificationGeneration,
      { discordUserId: "discord-subject-empty" },
    )) as { generation: number };
    const emptySecond = (await asUser.mutation(
      internal.discordVerification.reserveGuildVerificationGeneration,
      { discordUserId: "discord-subject-empty" },
    )) as { generation: number };

    await asUser.mutation(internal.discordVerification.recordGuildControlProofs, {
      discordUserId: "discord-subject-empty",
      generation: emptySecond.generation,
      guilds: [],
    });

    const afterEmpty = (await asUser.mutation(
      internal.discordVerification.recordGuildControlProofs,
      {
        discordUserId: "discord-subject-empty",
        generation: emptyFirst.generation,
        guilds: [{ id: "777", name: "Already Gone", controlLevel: "owner" }],
      },
    )) as { superseded: boolean };

    assert.equal(afterEmpty.superseded, true);
    await t.run(async (ctx) => {
      assert.equal(
        await getActiveControlProof(ctx.db, seeded.userId, "discord_guild", "777"),
        null,
      );
    });

    // A superseded result still revokes. Dropping it whole lost the revocation
    // it had observed when the newer callback then died, leaving the proof
    // usable until its own revalidation deadline; revoking on an older read can
    // only take away access that read saw as gone, and a newer result restores
    // anything still held.
    const revokeSubject = "discord-subject-revoke";
    await recordGuilds(asUser, revokeSubject, [
      { id: "888", name: "Losing It", controlLevel: "owner" },
    ]);

    const stale = (await asUser.mutation(
      internal.discordVerification.reserveGuildVerificationGeneration,
      { discordUserId: revokeSubject },
    )) as { generation: number };
    await asUser.mutation(internal.discordVerification.reserveGuildVerificationGeneration, {
      discordUserId: revokeSubject,
    });

    // The older callback lands while the newer reservation is still
    // outstanding, carrying a read that no longer lists the guild.
    const suppressed = (await asUser.mutation(
      internal.discordVerification.recordGuildControlProofs,
      { discordUserId: revokeSubject, generation: stale.generation, guilds: [] },
    )) as { superseded: boolean; revoked: number };

    assert.equal(suppressed.superseded, true);
    assert.equal(suppressed.revoked, 1);
    await t.run(async (ctx) => {
      assert.equal(
        await getActiveControlProof(ctx.db, seeded.userId, "discord_guild", "888"),
        null,
      );
    });
  });

  // One VRDex account may manage servers through more than one Discord login.
  // A result from the second login is only complete about the second login's
  // guilds, so it must not revoke what the first one proved.
  it("leaves proofs from a different Discord identity alone", async () => {
    const t = convexTest({ schema, modules });
    const now = Date.now();
    const seeded = await t.run(async (ctx) => {
      const clerkUserId16 = newClerkUserId();
      const userId = await ctx.db.insert("users", {
        clerkUserId: clerkUserId16,
        email: "two-logins@example.test",
        emailVerificationTime: now,
      });

      return {
        userId,
        identity: await webSessionIdentity(ctx, userId),
      };
    });

    await recordGuilds(t.withIdentity(seeded.identity), "discord-subject-a", [{ id: "111", name: "From Login A", controlLevel: "owner" }]);

    await recordGuilds(t.withIdentity(seeded.identity), "discord-subject-b", [{ id: "222", name: "From Login B", controlLevel: "owner" }]);

    await t.run(async (ctx) => {
      assert.notEqual(
        await getActiveControlProof(ctx.db, seeded.userId, "discord_guild", "111"),
        null,
      );
      assert.notEqual(
        await getActiveControlProof(ctx.db, seeded.userId, "discord_guild", "222"),
        null,
      );
    });

    // Stale evidence still supports display, so a complete read must revoke it.
    await t.run(async (ctx) => {
      const proofs = await ctx.db.query("externalControlProofs")
        .withIndex("by_userId_assetType_assetExternalId", q => q.eq("userId", seeded.userId).eq("assetType", "discord_guild"))
        .collect();
      for (const proof of proofs) await ctx.db.patch(proof._id, { state: "stale" });
    });

    // The same identity re-verifying without guild 111 is still authoritative
    // about its own guilds, so that one does get revoked.
    const reconciled = await recordGuilds(t.withIdentity(seeded.identity), "discord-subject-a", []);
    assert.equal(reconciled.revoked, 1);

    await t.run(async (ctx) => {
      assert.equal(
        await getActiveControlProof(ctx.db, seeded.userId, "discord_guild", "111"),
        null,
      );
      const proofs = await ctx.db.query("externalControlProofs")
        .withIndex("by_userId_assetType_assetExternalId", q => q.eq("userId", seeded.userId).eq("assetType", "discord_guild"))
        .collect();
      assert.equal(proofs.find(proof => proof.assetExternalId === "111")?.state, "revoked");
      assert.equal(proofs.find(proof => proof.assetExternalId === "222")?.state, "stale");
    });
  });
});

describe("Discord verification state backlog", () => {
  it("preserves evidence when provider guild reads fail or remain incomplete", async (test) => {
    const previous = { ...process.env };
    process.env.AUTH_DISCORD_ID = "discord-client-test";
    process.env.AUTH_DISCORD_SECRET = "test-only-secret";
    process.env.SITE_URL = "https://vrdex.example.test";
    process.env.DISCORD_API_BASE_URL = "https://discord.example.test/api/v10";
    try {
      for (const failure of ["http error", "malformed", "incomplete", "unreadable permissions"]) {
        const t = convexTest({ schema, modules });
        const now = Date.now();
        const seeded = await t.run(async (ctx) => {
          const userId = await ctx.db.insert("users", { clerkUserId: newClerkUserId(), email: "provider-failure@example.test", emailVerificationTime: now });
          const proofId = await recordExternalControlProof(ctx.db, {
            userId, assetType: "discord_guild", assetExternalId: "12345678901234567", controlLevel: "owner",
            evidenceSource: "discord_oauth", evidenceSubjectId: "22345678901234567", now,
          });
          await ctx.db.patch(proofId, { state: "stale" });
          return { proofId, identity: await webSessionIdentity(ctx, userId) };
        });
        let guildReads = 0;
        const fetchMock = test.mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
          const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
          if (url.endsWith("/oauth2/token")) return Response.json({ access_token: "test-only-token" });
          if (url.endsWith("/oauth2/token/revoke")) return Response.json({});
          if (url.endsWith("/users/@me")) return Response.json({ id: "22345678901234567" });
          assert.ok(url.includes("/users/@me/guilds?"), url);
          guildReads += 1;
          if (failure === "http error") return Response.json({}, { status: 503 });
          if (failure === "malformed") return Response.json({ error: "missing list" });
          if (failure === "unreadable permissions") return Response.json([{ id: "32345678901234567" }]);
          if (guildReads === 1) return Response.json(Array.from({ length: 200 }, (_, index) => ({ id: String(32345678901234567n + BigInt(index)), owner: true })));
          return Response.json({}, { status: 503 });
        });
        try {
          const asUser = t.withIdentity(seeded.identity);
          const { state } = await asUser.mutation(internal.discordVerification.createVerificationState, { returnTo: "/claim/provider-failure" });
          const result = await asUser.action(api.discordVerification.completeGuildVerification, { code: "test-only-code", state });
          assert.equal(result.status, "failed", failure);
          await t.run(async (ctx) => {
            assert.equal((await ctx.db.get(seeded.proofId))?.state, "stale", failure);
            assert.equal((await ctx.db.query("externalControlProofs").collect()).length, 1, failure);
            const watermark = await ctx.db.query("discordVerificationWatermarks").first();
            assert.equal(watermark?.appliedGeneration, 0, failure);
          });
          assert.equal(guildReads, failure === "incomplete" ? 2 : 1);
        } finally {
          fetchMock.mock.restore();
        }
      }
    } finally {
      for (const key of ["AUTH_DISCORD_ID", "AUTH_DISCORD_SECRET", "SITE_URL", "DISCORD_API_BASE_URL"]) {
        if (previous[key] === undefined) delete process.env[key];
        else process.env[key] = previous[key];
      }
    }
  });

  it("does not record a verification start when OAuth configuration is invalid", async () => {
    const previousClientId = process.env.AUTH_DISCORD_ID;
    const previousSiteUrl = process.env.SITE_URL;
    const previousAuthorizeUrl = process.env.DISCORD_OAUTH_AUTHORIZE_URL;
    process.env.AUTH_DISCORD_ID = "discord-client-test";
    process.env.SITE_URL = "https://vrdex.example.test";
    process.env.DISCORD_OAUTH_AUTHORIZE_URL = "http://discord.invalid/authorize";

    try {
      const t = convexTest({ schema, modules });
      const now = Date.now();
      const identity = await t.run(async (ctx) => {
        const userId = await ctx.db.insert("users", {
          clerkUserId: newClerkUserId(),
          email: "invalid-oauth-config@example.test",
          emailVerificationTime: now,
        });
        return await webSessionIdentity(ctx, userId);
      });

      await assert.rejects(
        t.withIdentity(identity).action(api.discordVerification.startGuildVerification, {
          returnTo: "/claim/oauth-config",
          analyticsJourneyId: "4d36e96e-34d9-4f7e-9fe1-72a98aa13077",
          analyticsEntrySource: "profile",
          analyticsProfileType: "community",
        analyticsBrowserRestriction: "on",
        }),
      );

      await t.run(async (ctx) => {
        assert.equal((await ctx.db.query("discordVerificationStates").collect()).length, 0);
        assert.equal((await ctx.db.query("claimAnalyticsOutbox").collect()).length, 0);
      });
    } finally {
      if (previousClientId === undefined) delete process.env.AUTH_DISCORD_ID;
      else process.env.AUTH_DISCORD_ID = previousClientId;
      if (previousSiteUrl === undefined) delete process.env.SITE_URL;
      else process.env.SITE_URL = previousSiteUrl;
      if (previousAuthorizeUrl === undefined) delete process.env.DISCORD_OAUTH_AUTHORIZE_URL;
      else process.env.DISCORD_OAUTH_AUTHORIZE_URL = previousAuthorizeUrl;
    }
  });

  it("records the backend verification-started milestone when claim OAuth opens", async () => {
    const t = convexTest({ schema, modules });
    const now = Date.now();
    const identity = await t.run(async (ctx) => {
      const userId = await ctx.db.insert("users", {
        clerkUserId: newClerkUserId(),
        analyticsId: "abde12ef-abcd-4123-8abc-abcdef123456",
        analyticsPreference: { choice: "on", changedAt: now, policyVersion: "2026-11-10", source: "account", revision: 1 },
        email: "oauth-claim-analytics@example.test",
        emailVerificationTime: now,
      });
      return await webSessionIdentity(ctx, userId);
    });

    const startVerification = (analyticsJourneyId: string) =>
      t.withIdentity(identity).mutation(internal.discordVerification.createVerificationState, {
        returnTo: "/claim/oauth-analytics",
        analyticsJourneyId,
        analyticsEntrySource: "search",
        analyticsProfileType: "community",
        analyticsBrowserRestriction: "on",
      });

    const { state } = await startVerification("4d36e96e-34d9-4f7e-9fe1-72a98aa13077");

    await t.run(async (ctx) => {
      const verificationState = await ctx.db
        .query("discordVerificationStates")
        .withIndex("by_state", (q) => q.eq("state", state))
        .unique();
      assert.equal(
        verificationState?.analyticsJourneyId,
        "4d36e96e-34d9-4f7e-9fe1-72a98aa13077",
      );
      const event = await ctx.db
        .query("claimAnalyticsOutbox")
        .withIndex("by_eventKey", (q) =>
          q.eq(
            "eventKey",
            "4d36e96e-34d9-4f7e-9fe1-72a98aa13077:claim_verification_started",
          ),
        )
        .unique();
      assert.equal(event?.event, "claim_verification_started");
      assert.equal(event?.method, "discord");
      assert.equal(event?.profileType, "community");
      assert.equal(event?.entrySource, "search");
    });

    assert.deepEqual(
      await t.withIdentity(identity).mutation(
        internal.discordVerification.consumeVerificationState,
        { state },
      ),
      {
        returnTo: "/claim/oauth-analytics",
        analyticsJourneyId: "4d36e96e-34d9-4f7e-9fe1-72a98aa13077",
      },
    );

    const staleSession = await startVerification("4d36e96e-34d9-4f7e-9fe1-72a98aa13077");
    await assert.rejects(
      t.mutation(internal.discordVerification.consumeVerificationState, {
        state: staleSession.state,
      }),
      (error: unknown) => {
        const data = (error as { data?: Record<string, unknown> }).data;
        assert.equal(data?.returnTo, "/claim/oauth-analytics");
        assert.equal(
          data?.analyticsJourneyId,
          "4d36e96e-34d9-4f7e-9fe1-72a98aa13077",
        );
        return true;
      },
    );

    const replacement = await startVerification("profile-basicbit");
    await t.run(async (ctx) => {
      const verificationState = await ctx.db
        .query("discordVerificationStates")
        .withIndex("by_state", (q) => q.eq("state", replacement.state))
        .unique();
      assert.match(
        verificationState?.analyticsJourneyId ?? "",
        /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
      );
      assert.notEqual(verificationState?.analyticsJourneyId, "profile-basicbit");
    });
  });

  // Expiry sweeping alone bounds nothing: a caller who starts the flow and never
  // finishes it accumulates unexpired rows faster than the sweep reclaims them.
  it("keeps only the caller's most recent outstanding states", async () => {
    const t = convexTest({ schema, modules });
    const now = Date.now();
    const seeded = await t.run(async (ctx) => {
      const clerkUserId17 = newClerkUserId();
      const userId = await ctx.db.insert("users", {
        clerkUserId: clerkUserId17,
        email: "state-spam@example.test",
        emailVerificationTime: now,
      });

      return {
        userId,
        identity: await webSessionIdentity(ctx, userId),
      };
    });
    const asCaller = t.withIdentity(seeded.identity);
    const states: string[] = [];

    for (let index = 0; index < 20; index += 1) {
      const { state } = await asCaller.mutation(
        internal.discordVerification.createVerificationState,
        { returnTo: `/claim/target-${index}` },
      );
      states.push(state);
    }

    const remaining = await t.run(async (ctx) =>
      await ctx.db
        .query("discordVerificationStates")
        .withIndex("by_userId_createdAt", (q) => q.eq("userId", seeded.userId))
        .collect(),
    );

    assert.equal(remaining.length, 5);
    // The newest survive, so the round-trip a caller is actually in the middle
    // of still completes.
    assert.deepEqual(
      remaining.map((row) => row.state).sort(),
      states.slice(-5).sort(),
    );
  });
});
