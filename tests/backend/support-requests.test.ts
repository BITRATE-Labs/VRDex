import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { convexTest } from "convex-test";

import { api, internal } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import {
  assertCommunitySuppression,
  modules,
  schema,
  requesterWithBacklog,
} from "./_supportRequestFixture";
import { unclaimedPerson } from "./_profileRecords";

describe("support request intake", () => {
  it("accepts an anonymous request and keeps the message readable", async () => {
    const t = convexTest({ schema, modules });

    await t.mutation(api.supportRequests.submitSupportRequest, {
      topic: "recovery",
      displayName: "DJ Aurora",
      requesterContact: "  someone@example.test  ",
      message: "I lost my Discord.\r\n\r\n\r\n\r\nThe profile is still mine.   ",
    });

    const stored = await t.run(async (ctx) => ctx.db.query("supportRequests").collect());

    assert.equal(stored.length, 1);
    assert.equal(stored[0].topic, "recovery");
    assert.equal(stored[0].requesterContact, "someone@example.test");
    assert.equal(stored[0].requester, undefined);
    assert.equal(stored[0].notifiedAt, undefined);
    // Paragraphs survive, runs of blank lines and trailing space do not. A
    // dispute arrives structured, and flattening it costs the person who has to
    // act on it the only structure they gave.
    assert.equal(stored[0].message, "I lost my Discord.\n\nThe profile is still mine.");
  });

  /**
   * The three actionable topics all end in a reply to a human. Feedback is the
   * opposite case, where demanding an address only suppresses the feedback.
   */
  it("requires a contact for actionable topics but not for feedback", async () => {
    const t = convexTest({ schema, modules });

    for (const topic of ["ownership_dispute", "transfer", "recovery"] as const) {
      await assert.rejects(
        () =>
          t.mutation(api.supportRequests.submitSupportRequest, {
            topic,
            message: "This profile is about me and someone else claimed it.",
          }),
        /Add a contact so we can reply/,
        `${topic} should require a contact`,
      );
    }

    await t.mutation(api.supportRequests.submitSupportRequest, {
      topic: "feedback",
      message: "The claim page could say what happens next.",
    });

    const stored = await t.run(async (ctx) => ctx.db.query("supportRequests").collect());

    assert.equal(stored.length, 1);
    assert.equal(stored[0].topic, "feedback");
    assert.equal(stored[0].requesterContact, undefined);
  });

  it("refuses a message with nothing in it", async () => {
    const t = convexTest({ schema, modules });

    await assert.rejects(
      () =>
        t.mutation(api.supportRequests.submitSupportRequest, {
          topic: "feedback",
          message: "   \n\n  ",
        }),
      /Tell us a little more/,
    );
  });

  it("reads a slug out of a pasted profile link and borrows the stored display name", async () => {
    const t = convexTest({ schema, modules });
    const now = Date.now();

    await t.run(async (ctx) => {
      await ctx.db.insert("profiles", unclaimedPerson("dj-aurora", "DJ Aurora", now));
    });

    await t.mutation(api.supportRequests.submitSupportRequest, {
      topic: "ownership_dispute",
      profileSlug: "https://vrdex.net/p/dj-aurora",
      requesterContact: "someone@example.test",
      message: "That listing is about me and I did not claim it.",
    });

    const stored = await t.run(async (ctx) => ctx.db.query("supportRequests").collect());

    assert.equal(stored[0].profileSlug, "dj-aurora");
    assert.equal(stored[0].displayName, "DJ Aurora");
  });

  /**
   * One form feeds two mutations, and its profile field says "paste the profile
   * link" on every topic. Parsing that on only one path meant the same link
   * resolved for a dispute and was rejected for an opt-out.
   */
  it("takes the same pasted link on the suppression topics", async () => {
    const t = convexTest({ schema, modules });

    await t.mutation(api.suppressions.requestProfileSuppression, {
      requestType: "owner_opt_out",
      profileSlug: "https://vrdex.net/p/dj-aurora",
      requesterNote: "This listing is mine and I would like it hidden.",
    });

    const stored = await t.run(async (ctx) =>
      ctx.db.query("profileSuppressionRequests").collect(),
    );

    assert.equal(stored.length, 1);
    assert.equal(stored[0].profileSlug, "dj-aurora");
  });

  /**
   * Rejected rather than silently dropped. Losing the only identifier someone
   * gave, without telling them, is worse than making them paste it again.
   */
  it("says what to paste when the profile field holds something else", async () => {
    const t = convexTest({ schema, modules });

    await assert.rejects(
      () =>
        t.mutation(api.supportRequests.submitSupportRequest, {
          topic: "transfer",
          profileSlug: "!!!",
          requesterContact: "someone@example.test",
          message: "I want to hand this profile to someone else.",
        }),
      /Paste the profile link/,
    );
  });
});

describe("support request review findings", () => {
  /**
   * The whole point of this change was that requests stop landing where nobody
   * looks, and half of it still did: nothing read `profileSuppressionRequests`,
   * so an opt-out or a safety report was told "Request sent" and then sat.
   */
  it("puts suppression requests in the same digest as the rest", async () => {
    const t = convexTest({ schema, modules });

    await t.mutation(api.suppressions.requestProfileSuppression, {
      requestType: "pre_claim_safety",
      displayName: "DJ Aurora",
      profileType: "person",
      requesterNote: "This listing puts a real person at risk.",
    });
    await t.mutation(api.supportRequests.submitSupportRequest, {
      topic: "feedback",
      message: "Unrelated feedback that arrived after it.",
    });

    const batch = await t.query(internal.supportRequests.pendingDigestRequests, {});

    assert.equal(batch.length, 2);
    // Both tables reach one digest. Which of two rows written in the same
    // millisecond sorts first is a tie this does not depend on.
    assert.deepEqual(
      [...new Set(batch.map((entry) => entry.table))].sort(),
      ["profileSuppressionRequests", "supportRequests"],
    );

    const { marked } = await t.mutation(internal.supportRequests.markDigestSent, {
      supportRequestIds: batch
        .filter((entry) => entry.table === "supportRequests")
        .map((entry) => entry.id as Id<"supportRequests">),
      suppressionRequestIds: batch
        .filter((entry) => entry.table === "profileSuppressionRequests")
        .map((entry) => entry.id as Id<"profileSuppressionRequests">),
    });

    assert.equal(marked, 2);
    assert.deepEqual(await t.query(internal.supportRequests.pendingDigestRequests, {}), []);
  });

  /**
   * A name-only suppression with no type makes the acceptance resolver scan
   * people *and* communities, so accepting one opt-out for a common name could
   * retract every namesake of both kinds.
   */
  it("keeps the profile type on a name-only suppression", async () => {
    const t = convexTest({ schema, modules });

    await t.mutation(api.suppressions.requestProfileSuppression, {
      requestType: "owner_opt_out",
      displayName: "Aurora",
      profileType: "community",
      requesterNote: "We run this community and want it delisted.",
    });

    await assertCommunitySuppression(t);
  });

  it("requires a profile on the topics that resolve against one", async () => {
    const t = convexTest({ schema, modules });

    await assert.rejects(
      () =>
        t.mutation(api.supportRequests.submitSupportRequest, {
          topic: "ownership_dispute",
          requesterContact: "someone@example.test",
          message: "Someone took the listing that is about me.",
        }),
      /Tell us which profile this is about/,
    );

    // Feedback is about VRDex rather than about a record, so it asks for none.
    await t.mutation(api.supportRequests.submitSupportRequest, {
      topic: "feedback",
      message: "The claim page could say what happens next.",
    });

    assert.equal((await t.run(async (ctx) => ctx.db.query("supportRequests").collect())).length, 1);
  });

  /**
   * Truncating reported success and then dropped whatever came last, which on a
   * dispute is the evidence links people put at the end.
   */
  it("refuses oversized messages and contacts instead of trimming them", async () => {
    const t = convexTest({ schema, modules });

    await assert.rejects(
      () =>
        t.mutation(api.supportRequests.submitSupportRequest, {
          topic: "feedback",
          message: "x".repeat(4_001),
        }),
      /longer than we can store/,
    );

    await assert.rejects(
      () =>
        t.mutation(api.supportRequests.submitSupportRequest, {
          topic: "recovery",
          displayName: "DJ Aurora",
          requesterContact: `${"a".repeat(160)}@example.test`,
          message: "I lost the account that holds this profile.",
        }),
      /contact is too long/,
    );

    await assert.rejects(
      () =>
        t.mutation(api.suppressions.requestProfileSuppression, {
          requestType: "owner_opt_out",
          displayName: "DJ Aurora",
          requesterNote: "x".repeat(1_001),
        }),
      /longer than we can store/,
    );
  });
});

describe("support request review findings, second round", () => {
  /**
   * Convex redacts plain `Error` messages on production deployments, so every
   * fixable refusal here would have reached a real visitor as the generic
   * backend sentence while looking correct in development.
   */
  it("carries correctable refusals in structured data", async () => {
    const t = convexTest({ schema, modules });

    await assert.rejects(
      () =>
        t.mutation(api.supportRequests.submitSupportRequest, {
          topic: "feedback",
          profileSlug: "https://vrchat.com/home/user/usr_123",
          message: "Pasting my evidence into the wrong field.",
        }),
      (error: unknown) => {
        const data = (error as { data?: { code?: string; message?: string } }).data;

        assert.equal(data?.code, "SUPPORT_INPUT_INVALID");
        assert.match(data?.message ?? "", /Paste the profile link/);
        return true;
      },
    );
  });

  /**
   * The form's own `maxLength` invites exactly 160 characters, so rejecting at
   * the boundary refused input the page said was fine.
   */
  it("accepts a contact of exactly the advertised maximum", async () => {
    const t = convexTest({ schema, modules });
    const exactly160 = `${"a".repeat(147)}@example.test`;

    assert.equal(exactly160.length, 160);

    await t.mutation(api.supportRequests.submitSupportRequest, {
      topic: "recovery",
      displayName: "DJ Aurora",
      requesterContact: exactly160,
      message: "I lost the account that holds this profile.",
    });

    const stored = await t.run(async (ctx) => ctx.db.query("supportRequests").collect());

    assert.equal(stored[0].requesterContact, exactly160);
  });

  it("refuses an oversized contact on the suppression path too", async () => {
    const t = convexTest({ schema, modules });

    await assert.rejects(
      () =>
        t.mutation(api.suppressions.requestProfileSuppression, {
          requestType: "owner_opt_out",
          displayName: "DJ Aurora",
          requesterContact: `${"a".repeat(160)}@example.test`,
          requesterNote: "Please delist this.",
        }),
      /contact is too long/,
    );
  });
});

describe("support request review findings, third round", () => {
  /**
   * A pre-normalization slice let whitespace-heavy input shrink back under the
   * limit, so the request succeeded with everything past the cut discarded.
   */
  it("refuses a message whose ending would be dropped", async () => {
    const t = convexTest({ schema, modules });
    const padded = `${"a".repeat(3_900)}${"\n".repeat(5_000)}https://example.invalid/the-evidence`;

    await assert.rejects(
      () =>
        t.mutation(api.supportRequests.submitSupportRequest, {
          topic: "feedback",
          message: padded,
        }),
      /longer than we can store/,
    );
  });
});

describe("support request review findings, fifth round", () => {
  /**
   * The textarea is marked required, but `required` only rejects an empty
   * field: spaces satisfy it, normalize to nothing, and the note was omitted
   * entirely. An opt-out or safety report arrived reported as sent, explaining
   * nothing.
   */
  it("refuses a suppression with nothing written in it", async () => {
    const t = convexTest({ schema, modules });

    await assert.rejects(
      () =>
        t.mutation(api.suppressions.requestProfileSuppression, {
          requestType: "owner_opt_out",
          displayName: "DJ Aurora",
          requesterNote: "    \n\n   ",
        }),
      /Tell us a little more/,
    );
  });

  /**
   * A name is an identifier on these requests, so slicing it produced a
   * successful submission naming something other than the listing meant.
   */
  it("refuses an overlong display name rather than slicing it", async () => {
    const t = convexTest({ schema, modules });

    await assert.rejects(
      () =>
        t.mutation(api.supportRequests.submitSupportRequest, {
          topic: "transfer",
          displayName: "A".repeat(121),
          requesterContact: "someone@example.test",
          message: "I want to hand this profile to someone else.",
        }),
      /name is longer than we can store/,
    );

    // The boundary the form's own `maxLength` invites still goes through.
    await t.mutation(api.supportRequests.submitSupportRequest, {
      topic: "transfer",
      displayName: "A".repeat(120),
      requesterContact: "someone@example.test",
      message: "I want to hand this profile to someone else.",
    });
  });
});


describe("support request review findings, tenth round", () => {
  /**
   * The message field got the raw guard first and the others did not, so a
   * contact near the payload limit was scanned in full after the session lookup
   * and the backlog reads, then rejected without inserting a row.
   */
  it("refuses absurd raw input on every field, not just the message", async () => {
    const t = convexTest({ schema, modules });
    const huge = "a".repeat(8_001);

    for (const args of [
      { topic: "feedback" as const, message: "Fine message.", displayName: huge },
      { topic: "feedback" as const, message: "Fine message.", requesterContact: huge },
      { topic: "feedback" as const, message: "Fine message.", profileSlug: huge },
    ]) {
      await assert.rejects(
        () => t.mutation(api.supportRequests.submitSupportRequest, args),
        /longer than we can store/,
      );
    }

    await assert.rejects(
      () =>
        t.mutation(api.suppressions.requestProfileSuppression, {
          requestType: "owner_opt_out",
          displayName: huge,
          requesterNote: "Please delist this.",
        }),
      /longer than we can store/,
    );
  });
});


describe("support request review findings, twelfth round", () => {
  /**
   * The ceiling applies to signed-in senders now, so telling them to sign in
   * offered a recovery that cannot work.
   */
  it("does not tell a signed-in requester to sign in", async () => {
    const { signedIn } = await requesterWithBacklog("queue-watcher@example.test", 201);

    await assert.rejects(
      () =>
        signedIn.mutation(api.supportRequests.submitSupportRequest, {
          topic: "feedback",
          message: "One more while the queue is full.",
        }),
      (error: unknown) => {
        const message = (error as { data?: { message?: string } }).data?.message ?? "";

        assert.match(message, /more requests than we can answer/);
        assert.doesNotMatch(message, /sign in/);
        return true;
      },
    );
  });
});
