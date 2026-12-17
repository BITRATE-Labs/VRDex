import assert from "node:assert/strict";
import { convexTest } from "convex-test";
import type { DatabaseWriter } from "../../convex/_generated/server";
import { clerkTestIdentity, newClerkUserId } from "./_clerkTestIdentity";
import { schema } from "./_convexTestSchema";
// `supportRequestDigest.ts` is deliberately absent. It is a `"use node"` module,
// so importing it loads the AWS SES client, whose CJS bundle does not survive
// this runner's ESM interop. Everything in it except the send itself lives in
// `_supportDigest.ts` for exactly that reason, and that is what is exercised
// here.
export const modules = {
  "../../convex/_generated/api.ts": () => import("../../convex/_generated/api"),
  "../../convex/supportRequests.ts": () => import("../../convex/supportRequests"),
  "../../convex/suppressions.ts": () => import("../../convex/suppressions"),
};

// The intake resolves a pasted absolute URL only when its host is this
// deployment's, so these tests have to say which deployment they are.
process.env.SITE_URL = "https://vrdex.net";
export { schema };

export function signedInRequester() {
  const t = convexTest({ schema, modules });
  const identity = clerkTestIdentity(newClerkUserId());
  return { t, identity, signedIn: t.withIdentity(identity) };
}

export function personSafetyRequest() {
  return {
    requestType: "pre_claim_safety" as const,
    displayName: "Someone at risk",
    profileType: "person" as const,
    requesterNote: "This listing needs review.",
  };
}

async function seedOtherRequests(
  db: DatabaseWriter,
  now: number,
  count: number,
  message = "Queued request",
) {
  // Attribute these rows to a different requester so they do not spend the anonymous allowance.
  for (let index = 0; index < count; index += 1) {
    await db.insert("supportRequests", {
      topic: "feedback",
      message: `${message} ${index}.`,
      requester: {
        tokenIdentifier: "test|somebody-else",
        issuer: "test",
        subject: "somebody-else",
      },
      createdAt: now - count + index,
      updatedAt: now,
    });
  }
}

export async function seedResolvedSuppressions(db: DatabaseWriter, now: number, count: number) {
  for (let index = 0; index < count; index += 1) {
    await db.insert("profileSuppressionRequests", {
      displayName: `Historic ${index}`,
      requestType: "owner_opt_out",
      state: "accepted",
      requester: {
        tokenIdentifier: "test|historic",
        issuer: "test",
        subject: "historic-operator",
      },
      createdAt: now - count + index,
      updatedAt: now,
    });
  }
}

export async function assertCommunitySuppression(t: ReturnType<typeof convexTest>) {
  const stored = await t.run(async (ctx) => ctx.db.query("profileSuppressionRequests").collect());
  assert.equal(stored[0].profileType, "community");
  return stored;
}

export async function requesterWithBacklog(email: string, count: number, message?: string) {
  const { t, identity, signedIn } = signedInRequester();
  const now = Date.now();
  await t.run(async ({ db }) => {
    await db.insert("users", {
      clerkUserId: identity.subject,
      email,
      emailVerificationTime: now,
    });
    await seedOtherRequests(db, now, count, message);
  });
  return { t, signedIn };
}
