import type { Doc, Id } from "../../convex/_generated/dataModel";
import type { DatabaseWriter } from "../../convex/_generated/server";

type ClientOptions = {
  userId: Id<"users">;
  clientId: string;
  tokenId: string;
  scopes: Doc<"oauthAccessTokens">["scopes"];
  lifetimeMs: number;
};

export function contributionClient({ userId, clientId, tokenId, scopes, lifetimeMs }: ClientOptions) {
  const clientIds = { oauthClientId: clientId, oauthTokenId: tokenId } as const;

  return {
    // A replay can switch clients without refreshing the original email verification.
    clientIds,
    verifiedAuthority() {
      return {
        actorUserId: userId,
        ...clientIds,
        emailVerified: true,
        emailVerificationAttestedAt: Date.now(),
      };
    },
    insertToken(db: DatabaseWriter) {
      return db.insert("oauthAccessTokens", {
        tokenId,
        clientId,
        subjectType: "user",
        userId,
        resource: "https://example.test/mcp",
        scopes,
        status: "active",
        issuedAt: Date.now(),
        expiresAt: Date.now() + lifetimeMs,
      });
    },
  };
}

export function grantContributionFeature(
  db: DatabaseWriter,
  userId: Id<"users">,
  feature: Doc<"accountFeatureGrants">["feature"],
) {
  return db.insert("accountFeatureGrants", {
    userId,
    feature,
    state: "active",
    grantedBy: { issuer: "test", subject: "operator", tokenIdentifier: "test:operator" },
    grantedAt: Date.now(),
    updatedAt: Date.now(),
  });
}

export function mediaApproval(
  intent: { submissionId: Id<"profileMediaSubmissions"> },
  detail: { reviewVersion: string },
  options: { privateReason: string; idempotencyKey: string },
) {
  return {
    submissionId: intent.submissionId,
    expectedReviewVersion: detail.reviewVersion,
    decision: "approve" as const,
    privateReason: options.privateReason,
    idempotencyKey: options.idempotencyKey,
  };
}
