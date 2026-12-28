import { apiScopeValidator, hasRequiredApiScopes } from "./_apiTokens";
import type { Doc } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import {
  normalizeOAuthAccessTokenId,
  normalizeOAuthClientId,
  normalizeOAuthRefreshTokenHash,
  normalizeOAuthResourceUri,
  normalizeOAuthScopes,
  normalizeOAuthTokenExpiry,
} from "./_oauth";
import { recordOAuthClientEvent } from "./oauthApps.secrets";
import {
  grantClientIds,
  insertUserAccessToken,
  authenticateGrantClient,
  recordGrantUse,
  assertUnusedTokenIds,
  type GrantClient,
} from "./oauthApps.grants";
import { v, type ObjectType } from "convex/values";

export const rotateRefreshTokenArgs = {
  clientId: v.string(),
  refreshTokenHash: v.string(),
  replacementRefreshTokenHash: v.string(),
  requestedScopes: v.optional(v.array(apiScopeValidator)),
  resource: v.optional(v.string()),
  tokenId: v.string(),
  expiresAt: v.number(),
  refreshTokenExpiresAt: v.number(),
  secretPrefix: v.optional(v.string()),
  verifierHash: v.optional(v.string()),
};

type RefreshScopes = Doc<"oauthRefreshTokens">["scopes"];
function grantAllowsScopes({ application, dynamicClient }: GrantClient, scopes: RefreshScopes) {
  return (
    (application === null || hasRequiredApiScopes(application.allowedScopes, scopes)) &&
    (dynamicClient === null || hasRequiredApiScopes(dynamicClient.allowedScopes, scopes))
  );
}
type Replacement = Pick<
  ObjectType<typeof rotateRefreshTokenArgs>,
  "tokenId" | "replacementRefreshTokenHash" | "expiresAt" | "refreshTokenExpiresAt"
> & { scopes: RefreshScopes };
async function replaceTokenPair(
  ctx: MutationCtx,
  refreshToken: Doc<"oauthRefreshTokens">,
  client: GrantClient,
  replacement: Replacement,
) {
  const { now } = client;
  const { tokenId, replacementRefreshTokenHash, expiresAt, refreshTokenExpiresAt, scopes } = replacement;
  const resource = refreshToken.resource;
  await ctx.db.patch(refreshToken._id, {
    status: "rotated",
    rotatedAt: now,
    replacedByTokenHash: replacementRefreshTokenHash,
  });
  await insertUserAccessToken(ctx, client, { tokenId, userId: refreshToken.userId, resource, scopes, expiresAt });
  await ctx.db.insert("oauthRefreshTokens", {
    tokenHash: replacementRefreshTokenHash,
    ...grantClientIds(client),
    userId: refreshToken.userId,
    resource,
    scopes,
    status: "active",
    issuedAt: now,
    expiresAt: refreshTokenExpiresAt,
  });
}
export async function rotateRefreshTokenRecord(ctx: MutationCtx, args: ObjectType<typeof rotateRefreshTokenArgs>) {
  const now = Date.now();
  const clientId = normalizeOAuthClientId(args.clientId);
  const refreshTokenHash = normalizeOAuthRefreshTokenHash(args.refreshTokenHash);
  const replacementRefreshTokenHash = normalizeOAuthRefreshTokenHash(args.replacementRefreshTokenHash);
  const requestedResource = args.resource === undefined ? undefined : normalizeOAuthResourceUri(args.resource);
  const tokenId = normalizeOAuthAccessTokenId(args.tokenId);
  const expiresAt = normalizeOAuthTokenExpiry(args.expiresAt, now);
  const refreshTokenExpiresAt = normalizeOAuthTokenExpiry(args.refreshTokenExpiresAt, now);
  const refreshToken = await ctx.db
    .query("oauthRefreshTokens")
    .withIndex("by_tokenHash", (index) => index.eq("tokenHash", refreshTokenHash))
    .unique();

  if (
    refreshToken === null ||
    refreshToken.clientId !== clientId ||
    (requestedResource !== undefined && refreshToken.resource !== requestedResource) ||
    refreshToken.status !== "active" ||
    refreshToken.expiresAt <= now
  ) {
    return { ok: false as const, reason: "invalid_grant" as const };
  }

  // Convex mutations are serializable transactions. A concurrent rotation
  // conflicts on this read/patch and retries against the rotated status.
  const resource = refreshToken.resource;
  const scopes = args.requestedScopes === undefined ? refreshToken.scopes : normalizeOAuthScopes(args.requestedScopes);

  if (!hasRequiredApiScopes(refreshToken.scopes, scopes)) {
    return { ok: false as const, reason: "invalid_scope" as const };
  }

  const client = await authenticateGrantClient(ctx, refreshToken, {
    clientId,
    credentials: args,
    eventType: "refresh_token_rotated",
    now,
  });
  if (!client) return { ok: false as const, reason: "invalid_client" as const };
  if (!grantAllowsScopes(client, scopes)) return { ok: false as const, reason: "invalid_scope" as const };
  await assertUnusedTokenIds(ctx, tokenId, replacementRefreshTokenHash);
  await replaceTokenPair(ctx, refreshToken, client, {
    tokenId,
    replacementRefreshTokenHash,
    expiresAt,
    refreshTokenExpiresAt,
    scopes,
  });
  await recordGrantUse(ctx, client);

  return {
    ok: true as const,
    clientId,
    resource,
    scopes,
    tokenId,
    subjectType: "user" as const,
    userId: refreshToken.userId,
    expiresAt,
    refreshTokenExpiresAt,
  };
}

export const revokeClientAccessTokenArgs = {
  clientId: v.string(),
  tokenId: v.string(),
};
export async function revokeClientAccessTokenRecord(
  ctx: MutationCtx,
  args: ObjectType<typeof revokeClientAccessTokenArgs>,
) {
  const now = Date.now();
  const clientId = normalizeOAuthClientId(args.clientId);
  const tokenId = normalizeOAuthAccessTokenId(args.tokenId);
  const token = await ctx.db
    .query("oauthAccessTokens")
    .withIndex("by_tokenId", (index) => index.eq("tokenId", tokenId))
    .unique();

  if (token === null || token.clientId !== clientId || token.status === "revoked") {
    return { ok: true as const };
  }

  await ctx.db.patch(token._id, {
    status: "revoked",
    revokedAt: now,
    revokedByClientId: clientId,
  });

  const application = token.applicationId === undefined ? null : await ctx.db.get(token.applicationId);
  const dynamicClient = token.dynamicClientId === undefined ? null : await ctx.db.get(token.dynamicClientId);

  await recordOAuthClientEvent(ctx, {
    ...(application === null ? {} : { application }),
    ...(dynamicClient === null ? {} : { dynamicClient }),
    clientId,
    eventType: "token_revoked",
    result: "accepted",
    routeClass: "oauth_token",
    now,
  });

  return { ok: true as const };
}

export const revokeClientRefreshTokenArgs = {
  clientId: v.string(),
  refreshTokenHash: v.string(),
  secretPrefix: v.optional(v.string()),
  verifierHash: v.optional(v.string()),
};
export async function revokeClientRefreshTokenRecord(
  ctx: MutationCtx,
  args: ObjectType<typeof revokeClientRefreshTokenArgs>,
) {
  const now = Date.now();
  const clientId = normalizeOAuthClientId(args.clientId);
  const refreshTokenHash = normalizeOAuthRefreshTokenHash(args.refreshTokenHash);
  const refreshToken = await ctx.db
    .query("oauthRefreshTokens")
    .withIndex("by_tokenHash", (index) => index.eq("tokenHash", refreshTokenHash))
    .unique();

  if (refreshToken === null || refreshToken.clientId !== clientId || refreshToken.status === "revoked") {
    return { ok: true as const };
  }

  const client = await authenticateGrantClient(ctx, refreshToken, {
    clientId,
    credentials: args,
    eventType: "token_revoked",
    now,
  });
  if (!client) return { ok: true as const };

  await ctx.db.patch(refreshToken._id, {
    status: "revoked",
    revokedAt: now,
  });

  const relatedAccessTokens = await ctx.db
    .query("oauthAccessTokens")
    .withIndex("by_clientId_expiresAt", (index) => index.eq("clientId", clientId).gt("expiresAt", now))
    .collect();
  const accessTokensToRevoke = relatedAccessTokens.filter(
    (token) =>
      token.status === "active" &&
      token.subjectType === "user" &&
      token.userId === refreshToken.userId &&
      token.resource === refreshToken.resource &&
      token.applicationId === refreshToken.applicationId &&
      token.dynamicClientId === refreshToken.dynamicClientId,
  );

  await Promise.all(
    accessTokensToRevoke.map((token) =>
      ctx.db.patch(token._id, {
        status: "revoked",
        revokedAt: now,
        revokedByClientId: clientId,
      }),
    ),
  );

  await recordGrantUse(ctx, client);

  return { ok: true as const };
}
