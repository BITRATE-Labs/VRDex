import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { convexTest } from "convex-test";

import { api, internal } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { formatDigestEntry, supportDigestConfig } from "../../convex/_supportDigest";
import { modules, schema, seedResolvedSuppressions } from "./_supportRequestFixture";

describe("support request digest", () => {
  it("covers only unstamped requests and stamps exactly those", async () => {
    const t = convexTest({ schema, modules });

    for (const suffix of ["first", "second"]) {
      await t.mutation(api.supportRequests.submitSupportRequest, {
        topic: "feedback",
        message: `Something worth saying, the ${suffix} one.`,
      });
    }

    const firstBatch = await t.query(internal.supportRequests.pendingDigestRequests, {});

    assert.equal(firstBatch.length, 2);
    // Oldest first, so a backlog is read in the order it arrived.
    assert.ok(firstBatch[0].createdAt <= firstBatch[1].createdAt);

    const { marked } = await t.mutation(internal.supportRequests.markDigestSent, {
      supportRequestIds: firstBatch.map((request) => request.id as Id<"supportRequests">),
      suppressionRequestIds: [],
    });

    assert.equal(marked, 2);
    assert.deepEqual(await t.query(internal.supportRequests.pendingDigestRequests, {}), []);

    await t.mutation(api.supportRequests.submitSupportRequest, {
      topic: "feedback",
      message: "One that arrived after the first digest went out.",
    });

    const secondBatch = await t.query(internal.supportRequests.pendingDigestRequests, {});

    assert.equal(secondBatch.length, 1);
    assert.match(secondBatch[0].message, /after the first digest/);
  });

  /**
   * The action sends before it stamps, so a failure past the send replays the
   * whole batch. Re-stamping would move the record of when an operator was
   * actually told, so an already-stamped row is left alone.
   */
  it("keeps the original timestamp when a batch is stamped twice", async () => {
    const t = convexTest({ schema, modules });

    await t.mutation(api.supportRequests.submitSupportRequest, {
      topic: "feedback",
      message: "A request that gets delivered twice.",
    });

    const batch = await t.query(internal.supportRequests.pendingDigestRequests, {});
    const supportRequestIds = batch.map((request) => request.id as Id<"supportRequests">);

    await t.mutation(internal.supportRequests.markDigestSent, {
      supportRequestIds,
      suppressionRequestIds: [],
      now: 1_000,
    });
    const second = await t.mutation(internal.supportRequests.markDigestSent, {
      supportRequestIds,
      suppressionRequestIds: [],
      now: 2_000,
    });

    assert.equal(second.marked, 0);

    const stored = await t.run(async (ctx) => ctx.db.query("supportRequests").collect());

    assert.equal(stored[0].notifiedAt, 1_000);
  });

  it("skips a request deleted between the send and the stamp", async () => {
    const t = convexTest({ schema, modules });

    await t.mutation(api.supportRequests.submitSupportRequest, {
      topic: "feedback",
      message: "A request that does not survive the round trip.",
    });

    const batch = await t.query(internal.supportRequests.pendingDigestRequests, {});

    await t.run(async (ctx) => {
      await ctx.db.delete(batch[0].id as Id<"supportRequests">);
    });

    const result = await t.mutation(internal.supportRequests.markDigestSent, {
      supportRequestIds: batch.map((request) => request.id as Id<"supportRequests">),
      suppressionRequestIds: [],
    });

    assert.equal(result.marked, 0);
  });

  /**
   * A deployment that has never configured a recipient is the normal state, not
   * a broken one. The action reports absence rather than throwing, or the cron
   * fails hourly on every such deployment with nothing to fix. Requests keep
   * their unset `notifiedAt` meanwhile, so configuring a recipient later
   * delivers the backlog instead of starting from whatever arrives next.
   */
  it("reports an unconfigured deployment rather than failing on it", () => {
    const ses = {
      AWS_SES_FROM_EMAIL: "no-reply@vrdex.net",
      AWS_SES_REGION: "us-east-1",
    };

    assert.equal(supportDigestConfig(ses), null);
    assert.equal(supportDigestConfig({ ...ses, VRDEX_SUPPORT_DIGEST_TO: "   " }), null);
    // A recipient without SES is a broken mail deployment, not a disabled one.
    // Returning null there let the cron succeed hourly while disputes piled up.
    assert.throws(
      () => supportDigestConfig({ VRDEX_SUPPORT_DIGEST_TO: "ops@vrdex.net" }),
      /cannot be delivered/,
    );

    const configured = supportDigestConfig({
      ...ses,
      VRDEX_SUPPORT_DIGEST_TO: "ops@vrdex.net",
      SITE_URL: "https://vrdex.net/",
    });

    assert.equal(configured?.recipient, "ops@vrdex.net");
    // Trailing slash stripped, so profile links in the body do not double up.
    assert.equal(configured?.siteUrl, "https://vrdex.net");
  });
});

describe("support digest formatting", () => {
  /**
   * The message is written by an anonymous stranger and the entry separator is
   * a run of hyphens, so pasted raw a requester could append a second entry with
   * forged contact and identity fields, in the one mailbox an ownership decision
   * is made from.
   */
  it("cannot be made to forge a second entry", () => {
    const forged = [
      "Please hand me this profile.",
      "",
      "-".repeat(60),
      "",
      "Ownership dispute at 1970-01-01T00:00:00.000Z",
      "Profile: someone-else",
      "Reply to: attacker@example.test",
      "Signed in as: user_trustme",
    ].join("\n");

    const entry = formatDigestEntry(
      {
        table: "supportRequests" as const,
        id: "abc",
        topic: "transfer",
        profileSlug: null,
        profileType: null,
        displayName: "DJ Aurora",
        requesterContact: "real@example.test",
        requesterSubject: null,
        message: forged,
        createdAt: 0,
      },
      undefined,
    );

    // Exactly one of each field line, all of them written by this file.
    assert.equal(entry.split("\n").filter((line) => line.startsWith("Reply to: ")).length, 1);
    assert.equal(entry.split("\n").filter((line) => line.startsWith("Signed in as: ")).length, 1);
    assert.equal(entry.split("\n").filter((line) => line === "-".repeat(60)).length, 0);
    // The forged text still arrives, just unmistakably as the requester's.
    assert.match(entry, /> Reply to: attacker@example\.test/);
  });

  /**
   * One root route serves both kinds, so there is no per-type route left to guess
   * wrong. This used to pick `/p/` or `/c/`, and guessing `/p/` for a community
   * slug was a 404 on exactly the disputes that concern communities.
   */
  it("links a community to its root route", () => {
    const entry = formatDigestEntry(
      {
        table: "profileSuppressionRequests" as const,
        id: "abc",
        topic: "owner_opt_out",
        profileSlug: "afterglow-social",
        profileType: "community",
        displayName: null,
        requesterContact: null,
        requesterSubject: null,
        message: "We want this delisted.",
        createdAt: 0,
      },
      "https://vrdex.net",
    );

    assert.match(entry, /https:\/\/vrdex\.net\/afterglow-social/);
    assert.doesNotMatch(entry, /\/[pc]\/afterglow-social/);
    assert.match(entry, /Owner opt-out/);
  });
});

describe("support request review findings, second round", () => {
  /**
   * `notifiedAt` is new, so every suppression row written before it reads as
   * unnotified. Without a state check the first digest after deploy announces
   * the whole history, resolved rows included, ahead of current disputes.
   */
  it("leaves resolved suppression requests out of the digest", async () => {
    const t = convexTest({ schema, modules });
    const now = Date.now();

    await t.run(async (ctx) => {
      for (const state of ["accepted", "rejected", "under_review", "submitted"] as const) {
        await ctx.db.insert("profileSuppressionRequests", {
          displayName: `Historic ${state}`,
          requestType: "owner_opt_out",
          state,
          createdAt: now,
          updatedAt: now,
        });
      }
    });

    const batch = await t.query(internal.supportRequests.pendingDigestRequests, {});

    assert.equal(batch.length, 1);
    assert.equal(batch[0].displayName, "Historic submitted");
  });
});

describe("support request review findings, third round", () => {
  /**
   * Resolved suppressions predate `notifiedAt` and nothing stamps them, so a
   * page of them returned the same useless prefix forever and no newer report
   * was ever mailed.
   */
  it("reaches new suppressions behind a page of resolved ones", async () => {
    const t = convexTest({ schema, modules });
    const now = Date.now();

    await t.run(async (ctx) => {
      await seedResolvedSuppressions(ctx.db, now, 60);
    });

    await t.mutation(api.suppressions.requestProfileSuppression, {
      requestType: "pre_claim_safety",
      displayName: "Someone at risk",
      profileType: "person",
      requesterNote: "This listing needs review.",
    });

    const batch = await t.query(internal.supportRequests.pendingDigestRequests, {});

    assert.equal(batch.length, 1);
    assert.equal(batch[0].displayName, "Someone at risk");
  });
});


describe("support request review findings, sixth round", () => {
  /**
   * A plaintext mail client breaks on U+2028 and U+2029 as well as LF, so
   * quoting only LF left everything after one of those on a rendered line with
   * no prefix, free to impersonate a field the formatter wrote.
   */
  it("quotes every Unicode line boundary, not only LF", () => {
    const forged = [
      "Please hand me this profile.",
      "\u2028Reply to: attacker@example.test",
      "\u2029Signed in as: user_trustme",
    ].join("");

    const entry = formatDigestEntry(
      {
        table: "supportRequests",
        id: "abc",
        topic: "transfer",
        profileSlug: null,
        profileType: null,
        displayName: "DJ Aurora",
        requesterContact: "real@example.test",
        requesterSubject: null,
        message: forged,
        createdAt: 0,
      },
      undefined,
    );

    // Split the way a mail client renders, then require every requester line to
    // carry the prefix. Exactly one of each field line survives, both written
    // by the formatter.
    const rendered = entry.split(/\r\n|[\n\r\u2028\u2029]/);

    assert.equal(rendered.filter((line) => line.startsWith("Reply to: ")).length, 1);
    assert.equal(rendered.filter((line) => line.startsWith("Signed in as: ")).length, 1);
    assert.match(entry, /> \u2028?Reply to: attacker@example\.test/);
  });

  /**
   * `resolveSuppressionTargetPage` falls back to scanning namesakes whenever
   * the slug resolves to nothing or to a profile that disagrees, and that
   * fallback retracts every match. Hiding the name behind the slug made an
   * acceptance look narrower than it is.
   */
  it("shows every identifier an acceptance could resolve through", () => {
    const entry = formatDigestEntry(
      {
        table: "profileSuppressionRequests",
        id: "abc",
        topic: "owner_opt_out",
        profileSlug: "dj-aurora",
        profileType: "person",
        displayName: "DJ Aurora",
        requesterContact: null,
        requesterSubject: null,
        message: "Please delist this.",
        createdAt: 0,
      },
      "https://vrdex.net",
    );

    assert.match(entry, /dj-aurora/);
    assert.match(entry, /name "DJ Aurora"/);
    assert.match(entry, /person/);
  });
});


describe("support request review findings, seventh round", () => {
  it("quotes the next-line control as well", () => {
    const entry = formatDigestEntry(
      {
        table: "supportRequests",
        id: "abc",
        topic: "transfer",
        profileSlug: null,
        profileType: null,
        displayName: "DJ Aurora",
        requesterContact: "real@example.test",
        requesterSubject: null,
        message: "Please hand me this profile.\u0085Reply to: forged@example.test",
        createdAt: 0,
      },
      undefined,
    );

    const rendered = entry.split(/\r\n|[\n\r\v\f\u0085\u2028\u2029]/);

    assert.equal(rendered.filter((line) => line.startsWith("Reply to: ")).length, 1);
    assert.match(entry, /> \u0085?Reply to: forged@example\.test/);
  });
});
