import type { Doc } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import {
  normalizeOAuthAccessTokenId,
  normalizeOAuthAuthorizationCodeHash,
  normalizeOAuthClientId,
  normalizeOAuthCodeChallenge,
  normalizeOAuthRedirectUris,
  normalizeOAuthRefreshTokenHash,
  normalizeOAuthResourceUri,
  normalizeOAuthTokenExpiry,
  oauthTokenRedirectUriMatches,
} from "./_oauth";
import {
  grantClientIds,
  insertUserAccessToken,
  authenticateGrantClient,
  recordGrantUse,
  assertUnusedTokenIds,
  type GrantClient,
} from "./oauthApps.grants";
import { v, type ObjectType } from "convex/values";

export const consumeAuthorizationCodeArgs = {
  clientId: v.string(),
  codeHash: v.string(),
  redirectUri: v.string(),
  resource: v.optional(v.string()),
  derivedCodeChallenge: v.string(),
  tokenId: v.string(),
  expiresAt: v.number(),
  refreshTokenHash: v.string(),
  refreshTokenExpiresAt: v.number(),
  secretPrefix: v.optional(v.string()),
  verifierHash: v.optional(v.string()),
};

function authorizationCodeRejection(
  code: Doc<"oauthAuthorizationCodes">,
  {
    clientId,
    redirectUri,
    requestedResource,
    derivedCodeChallenge,
    now,
  }: {
    clientId: string;
    redirectUri: string;
    requestedResource?: string;
    derivedCodeChallenge: string;
    now: number;
  },
) {
  if (code.clientId !== clientId) return "client_mismatch" as const;
  if (!oauthTokenRedirectUriMatches(code.redirectUri, redirectUri)) return "redirect_mismatch" as const;
  if (requestedResource !== undefined && code.resource !== requestedResource) return "resource_mismatch" as const;
  if (code.status !== "active") return "code_not_active" as const;
  if (code.expiresAt <= now) return "code_expired" as const;
  if (code.codeChallengeMethod !== "S256") return "unsupported_challenge_method" as const;
  if (code.codeChallenge !== derivedCodeChallenge) return "pkce_mismatch" as const;
  return null;
}
function invalidGrant(
  rejectionReason: NonNullable<ReturnType<typeof authorizationCodeRejection>>,
  authorizationUri: string,
  redirectUri: string,
) {
  const sharedRedirectLength = Math.min(authorizationUri.length, redirectUri.length);
  let firstRedirectMismatchIndex = sharedRedirectLength;

  if (rejectionReason === "redirect_mismatch") {
    for (let index = 0; index < sharedRedirectLength; index += 1) {
      if (authorizationUri[index] !== redirectUri[index]) {
        firstRedirectMismatchIndex = index;
        break;
      }
    }
  }

  return {
    ok: false as const,
    reason: "invalid_grant" as const,
    rejectionReason,
    ...(rejectionReason === "redirect_mismatch"
      ? {
          redirectDiagnostics: {
            authorizationLength: authorizationUri.length,
            firstMismatchIndex: firstRedirectMismatchIndex,
            tokenRequestLength: redirectUri.length,
          },
        }
      : {}),
  };
}
type IssuedTokens = Pick<
  ObjectType<typeof consumeAuthorizationCodeArgs>,
  "tokenId" | "expiresAt" | "refreshTokenHash" | "refreshTokenExpiresAt"
>;
async function issueCodeTokens(
  ctx: MutationCtx,
  code: Doc<"oauthAuthorizationCodes">,
  client: GrantClient,
  tokens: IssuedTokens,
) {
  const { application, dynamicClient, now } = client;
  const { tokenId, expiresAt, refreshTokenHash, refreshTokenExpiresAt } = tokens;
  const resource = code.resource;
  const refreshTokenIssued =
    application?.allowedGrants.includes("refresh_token") === true ||
    dynamicClient?.grantTypes.includes("refresh_token") === true;
  await assertUnusedTokenIds(ctx, tokenId, refreshTokenIssued ? refreshTokenHash : undefined);
  await ctx.db.patch(code._id, {
    status: "consumed",
    consumedAt: now,
  });
  await insertUserAccessToken(ctx, client, { tokenId, userId: code.userId, resource, scopes: code.scopes, expiresAt });
  if (refreshTokenIssued) {
    await ctx.db.insert("oauthRefreshTokens", {
      tokenHash: refreshTokenHash,
      ...grantClientIds(client),
      userId: code.userId,
      resource,
      scopes: code.scopes,
      status: "active",
      issuedAt: now,
      expiresAt: refreshTokenExpiresAt,
    });
  }
  return refreshTokenIssued;
}
export async function consumeAuthorizationCodeRecord(
  ctx: MutationCtx,
  args: ObjectType<typeof consumeAuthorizationCodeArgs>,
) {
  const now = Date.now();
  const clientId = normalizeOAuthClientId(args.clientId);
  const codeHash = normalizeOAuthAuthorizationCodeHash(args.codeHash);
  const redirectUri = normalizeOAuthRedirectUris([args.redirectUri])[0];
  const requestedResource = args.resource === undefined ? undefined : normalizeOAuthResourceUri(args.resource);
  const derivedCodeChallenge = normalizeOAuthCodeChallenge(args.derivedCodeChallenge);
  const tokenId = normalizeOAuthAccessTokenId(args.tokenId);
  const expiresAt = normalizeOAuthTokenExpiry(args.expiresAt, now);
  const refreshTokenHash = normalizeOAuthRefreshTokenHash(args.refreshTokenHash);
  const refreshTokenExpiresAt = normalizeOAuthTokenExpiry(args.refreshTokenExpiresAt, now);
  const code = await ctx.db
    .query("oauthAuthorizationCodes")
    .withIndex("by_codeHash", (index) => index.eq("codeHash", codeHash))
    .unique();

  if (code === null) {
    return {
      ok: false as const,
      reason: "invalid_grant" as const,
      rejectionReason: "code_not_found" as const,
    };
  }

  const rejectionReason = authorizationCodeRejection(code, {
    clientId,
    redirectUri,
    requestedResource,
    derivedCodeChallenge,
    now,
  });
  if (rejectionReason !== null) return invalidGrant(rejectionReason, code.redirectUri, redirectUri);

  // Convex mutations are serializable transactions. A concurrent redemption
  // conflicts on this read/patch and retries against the consumed status.
  const resource = code.resource;
  const client = await authenticateGrantClient(ctx, code, {
    clientId,
    credentials: args,
    eventType: "authorization_code_redeemed",
    now,
  });
  if (!client) return { ok: false as const, reason: "invalid_client" as const };
  const refreshTokenIssued = await issueCodeTokens(ctx, code, client, {
    tokenId,
    expiresAt,
    refreshTokenHash,
    refreshTokenExpiresAt,
  });
  await recordGrantUse(ctx, client);

  return {
    ok: true as const,
    clientId,
    resource,
    scopes: code.scopes,
    tokenId,
    subjectType: "user" as const,
    userId: code.userId,
    expiresAt,
    refreshTokenIssued,
    refreshTokenExpiresAt,
  };
}
