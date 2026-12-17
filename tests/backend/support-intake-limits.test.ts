import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { convexTest } from "convex-test";

import { api, internal } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import {
  MAX_ANONYMOUS_REQUESTS_PER_HOUR,
  SUPPORT_DIGEST_BATCH_SIZE,
} from "../../convex/_supportIntake";
import {
  modules,
  schema,
  requesterWithBacklog,
  seedResolvedSuppressions,
  signedInRequester,
} from "./_supportRequestFixture";

async function exhaustRequesterQuota(signedIn: ReturnType<typeof signedInRequester>["signedIn"]) {
  for (let index = 0; index < 10; index += 1) {
    await signedIn.mutation(api.supportRequests.submitSupportRequest, {
      topic: "feedback",
      message: `Message number ${index} from one account.`,
    });
  }

  await assert.rejects(
    () =>
      signedIn.mutation(api.supportRequests.submitSupportRequest, {
        topic: "feedback",
        message: "One more than the ceiling allows.",
      }),
    /already have several requests waiting/,
  );
}

async function exhaustAnonymousAllowance(t: ReturnType<typeof convexTest>) {
  for (let index = 0; index < MAX_ANONYMOUS_REQUESTS_PER_HOUR; index += 1) {
    await t.mutation(api.suppressions.requestProfileSuppression, {
      requestType: "owner_opt_out",
      displayName: `Listing number ${index}`,
      profileType: "person",
      requesterNote: `Please delist listing number ${index}.`,
    });
  }

  await assert.rejects(
    () =>
      t.mutation(api.suppressions.requestProfileSuppression, {
        requestType: "owner_opt_out",
        displayName: "One past the allowance",
        profileType: "person",
        requesterNote: "One past the hour's allowance.",
      }),
    /more requests than we can answer/,
  );
}

describe("support request review findings, second round", () => {
  /**
   * Signed in used to mean exempt. Nothing requires a verified email, so one
   * throwaway account could out-run the digest and queue ahead of every real
   * dispute, which is what the ceiling exists to stop.
   */
  it("caps a signed-in requester's own share of the backlog", async () => {
    const { t, identity, signedIn } = signedInRequester();

    await t.run(async (ctx) => {
      await ctx.db.insert("users", {
        clerkUserId: identity.subject,
        email: "flooder@example.test",
        emailVerificationTime: Date.now(),
      });
    });

    await exhaustRequesterQuota(signedIn);

    // Someone else is unaffected: the ceiling is per subject, so one account
    // cannot spend a shared allowance and lock everybody out.
    await t.mutation(api.supportRequests.submitSupportRequest, {
      topic: "feedback",
      message: "An unrelated visitor with something to say.",
    });
  });
});

describe("support request review findings, third round", () => {
  /**
   * Every one of these was the same mistake: filtering a page after taking it.
   * Once the prefix is full of rows the filter removes, the query returns
   * nothing useful and the guard it feeds stops working.
   */
  it("counts a subject's own backlog even behind a full queue", async () => {
    // The per-subject query takes ten. Thirty rows hide the subject behind
    // a full page while leaving room under the shared ceiling.
    const { signedIn } = await requesterWithBacklog(
      "flooder@example.test",
      30,
      "Unrelated pending request",
    );

    await exhaustRequesterQuota(signedIn);
  });

  /**
   * The same resolved rows counted toward the anonymous ceiling, and since the
   * digest never stamps them, waiting could not clear it: intake would have
   * been refused permanently on any deployment with a suppression history.
   */
  it("does not let resolved suppressions wedge intake shut", async () => {
    const t = convexTest({ schema, modules });
    const now = Date.now();

    await t.run(async (ctx) => {
      await seedResolvedSuppressions(ctx.db, now, 220);
    });

    await t.mutation(api.supportRequests.submitSupportRequest, {
      topic: "feedback",
      message: "An ordinary request on a deployment with history.",
    });
  });
});

describe("support request review findings, fourth round", () => {
  /**
   * A subject's own resolved rows keep their unset watermark forever, so
   * counting them locked that account out of the form permanently.
   */
  it("does not count a subject's resolved suppressions against their quota", async () => {
    const { t, identity, signedIn } = signedInRequester();
    const now = Date.now();

    await t.run(async (ctx) => {
      await ctx.db.insert("users", {
        clerkUserId: identity.subject,
        email: "long-time-user@example.test",
        emailVerificationTime: now,
      });

      for (let index = 0; index < 12; index += 1) {
        await ctx.db.insert("profileSuppressionRequests", {
          displayName: `Handled ${index}`,
          requestType: "owner_opt_out",
          state: "accepted",
          requester: {
            tokenIdentifier: `${identity.issuer}|${identity.subject}`,
            issuer: identity.issuer,
            subject: identity.subject,
          },
          createdAt: now - 12 + index,
          updatedAt: now,
        });
      }
    });

    await signedIn.mutation(api.supportRequests.submitSupportRequest, {
      topic: "feedback",
      message: "Still able to reach support after a dozen resolved requests.",
    });
  });
});


describe("support request review findings, seventh round", () => {
  /**
   * The pending ceiling bounds the queue at an instant, not intake over time.
   * Stamping a batch hands its slots back, so a bot that simply retries refills
   * them every hour forever.
   */
  it("throttles anonymous intake by arrival, not by pending state", async () => {
    const t = convexTest({ schema, modules });

    // Derived, not a number typed beside the limit: the allowance moved from
    // sixty to thirty for a reason and a hardcoded loop would have gone on
    // asserting the old shape.
    await exhaustAnonymousAllowance(t);

    // Delivering the backlog frees every pending slot, and must not reopen the
    // rate window: that is exactly the refill this throttle exists to stop.
    const batch = await t.query(internal.supportRequests.pendingDigestRequests, {});

    await t.mutation(internal.supportRequests.markDigestSent, {
      supportRequestIds: [],
      suppressionRequestIds: batch.map((entry) => entry.id as Id<"profileSuppressionRequests">),
    });

    await assert.rejects(
      () =>
        t.mutation(api.suppressions.requestProfileSuppression, {
          requestType: "owner_opt_out",
          displayName: "After a delivery",
          profileType: "person",
          requesterNote: "Still inside the same hour after a delivery.",
        }),
      /more requests than we can answer/,
    );
  });
});


describe("support request review findings, eighth round", () => {
  /**
   * Arithmetic, not taste. Intake at sixty an hour against a digest that
   * delivers fifty is a slow leak: ten net rows an hour, the queue at its
   * ceiling within a day, a bot refilling every freed slot, and real ownership
   * and safety requests refused whenever they land after a refill.
   *
   * Pinned rather than commented, because the two numbers live for exactly this
   * relationship and nothing else would notice them drifting apart.
   */
  it("keeps anonymous intake below what one digest delivers", () => {
    assert.ok(
      MAX_ANONYMOUS_REQUESTS_PER_HOUR < SUPPORT_DIGEST_BATCH_SIZE,
      `anonymous intake (${MAX_ANONYMOUS_REQUESTS_PER_HOUR}/hour) must stay under digest delivery (${SUPPORT_DIGEST_BATCH_SIZE}/hour), or the queue never drains`,
    );

    // And with room to spare, since the same digest also drains signed-in rows.
    assert.ok(
      SUPPORT_DIGEST_BATCH_SIZE - MAX_ANONYMOUS_REQUESTS_PER_HOUR >= 10,
      "leave headroom for signed-in requests, which share the same delivery batch",
    );
  });
});


describe("support request review findings, fourteenth round", () => {
  /**
   * The hourly window reads at most thirty rows; the pending scans read up to
   * two hundred and one. Once the window is spent the answer is the same either
   * way, so the expensive one running first was a read amplifier.
   */
  it("refuses a spent hourly allowance without scanning the queue", async () => {
    const t = convexTest({ schema, modules });

    await exhaustAnonymousAllowance(t);
  });
});


describe("support request review findings, eighteenth round", () => {
  /**
   * The check runs before the insert, so a queue already at the ceiling is what
   * refuses the request about to join it. `>` passed at two hundred and stored
   * the two hundred and first.
   */
  it("refuses at the ceiling rather than one past it", async () => {
    // An attributed backlog reaches the ceiling without spending the anonymous allowance.
    const { t, signedIn } = await requesterWithBacklog("queue-watcher@example.test", 200);

    await assert.rejects(
      () =>
        signedIn.mutation(api.supportRequests.submitSupportRequest, {
          topic: "feedback",
          message: "The two hundred and first request.",
        }),
      /more requests than we can answer/,
    );

    const stored = await t.run(async (ctx) => ctx.db.query("supportRequests").collect());

    assert.equal(stored.length, 200, "nothing was inserted past the ceiling");
  });
});


describe("support request review findings, nineteenth round", () => {
  /**
   * One bucket for every anonymous sender meant a flood of anything starved
   * everything, and the sign-in escape is exactly what a recovery request
   * cannot use. The split is by what the request is for, which is the axis this
   * layer can see.
   */
  it("keeps room for listing requests when feedback floods", async () => {
    const t = convexTest({ schema, modules });

    for (let index = 0; index < 10; index += 1) {
      await t.mutation(api.supportRequests.submitSupportRequest, {
        topic: "feedback",
        message: `Automated chatter number ${index}.`,
      });
    }

    await assert.rejects(
      () =>
        t.mutation(api.supportRequests.submitSupportRequest, {
          topic: "feedback",
          message: "One past the feedback share.",
        }),
      /more requests than we can answer/,
      "feedback answers to its own smaller cap",
    );

    // The requests somebody is waiting on still get through.
    await t.mutation(api.supportRequests.submitSupportRequest, {
      topic: "recovery",
      displayName: "DJ Aurora",
      requesterContact: "someone@example.test",
      message: "I lost the account that holds this profile.",
    });

    await t.mutation(api.suppressions.requestProfileSuppression, {
      requestType: "pre_claim_safety",
      displayName: "Someone at risk",
      profileType: "person",
      requesterNote: "This listing needs review.",
    });

    const stored = await t.run(async (ctx) => ctx.db.query("supportRequests").collect());

    assert.equal(stored.filter((row) => row.topic === "recovery").length, 1);
  });
});
