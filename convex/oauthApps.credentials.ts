import { hasRequiredApiScopes, timingSafeEqualString, type ApiRouteClass, type ApiScope } from "./_apiTokens";
import type { MutationCtx } from "./_generated/server";
import {
  normalizeOAuthAccessTokenId,
  normalizeOAuthClientId,
  normalizeOAuthClientSecretHash,
  normalizeOAuthClientSecretPrefix,
  normalizeOAuthRequiredScopes,
  normalizeOAuthResourceUri,
  normalizeOAuthScopes,
  normalizeOAuthTokenExpiry,
  oauthAccessTokenValidationEventMetadata,
  type OAuthAccessTokenValidationResult,
  validateOAuthAccessTokenRecord,
} from "./_oauth";
import { recordOAuthClientEvent } from "./oauthApps.secrets";

type ClientCredentialsAccessTokenInput = {
  clientId: string;
  secretPrefix: string;
  verifierHash: string;
  requestedScopes?: ApiScope[];
  resource: string;
  tokenId: string;
  expiresAt: number;
};

export async function issueClientCredentialsAccessTokenRecord(
  ctx: MutationCtx,
  args: ClientCredentialsAccessTokenInput,
) {
  const now = Date.now();
  const clientId = normalizeOAuthClientId(args.clientId);
  const secretPrefix = normalizeOAuthClientSecretPrefix(args.secretPrefix);
  const verifierHash = normalizeOAuthClientSecretHash(args.verifierHash);
  const requestedScopes = normalizeOAuthScopes(args.requestedScopes);
  const resource = normalizeOAuthResourceUri(args.resource);
  const tokenId = normalizeOAuthAccessTokenId(args.tokenId);
  const expiresAt = normalizeOAuthTokenExpiry(args.expiresAt, now);
  const application = await ctx.db
    .query("oauthApplications")
    .withIndex("by_clientId", (index) => index.eq("clientId", clientId))
    .unique();

  if (
    application === null ||
    application.status !== "active" ||
    application.clientType !== "confidential" ||
    !application.allowedGrants.includes("client_credentials")
  ) {
    await recordOAuthClientEvent(ctx, {
      clientId,
      secretPrefix,
      eventType: "client_credentials_rejected",
      result: "rejected",
      routeClass: "oauth_token",
      now,
    });

    return { ok: false as const, reason: "invalid_client" as const };
  }

  if (!hasRequiredApiScopes(application.allowedScopes, requestedScopes)) {
    await recordOAuthClientEvent(ctx, {
      application,
      secretPrefix,
      eventType: "client_credentials_rejected",
      result: "rejected",
      routeClass: "oauth_token",
      now,
    });

    return { ok: false as const, reason: "invalid_scope" as const };
  }

  const secret = await ctx.db
    .query("oauthApplicationSecrets")
    .withIndex("by_secretPrefix", (index) => index.eq("secretPrefix", secretPrefix))
    .unique();

  if (
    secret === null ||
    secret.applicationId !== application._id ||
    secret.clientId !== clientId ||
    secret.status !== "active" ||
    !timingSafeEqualString(secret.verifierHash, verifierHash)
  ) {
    await recordOAuthClientEvent(ctx, {
      application,
      secretPrefix,
      eventType: "client_credentials_rejected",
      result: "rejected",
      routeClass: "oauth_token",
      now,
    });

    return { ok: false as const, reason: "invalid_client" as const };
  }

  const existingAccessToken = await ctx.db
    .query("oauthAccessTokens")
    .withIndex("by_tokenId", (index) => index.eq("tokenId", tokenId))
    .unique();

  if (existingAccessToken !== null) {
    throw new Error("OAuth access token id collision. Generate a new token id and retry.");
  }

  await ctx.db.insert("oauthAccessTokens", {
    tokenId,
    applicationId: application._id,
    clientId,
    subjectType: "client",
    resource,
    scopes: requestedScopes,
    status: "active",
    issuedAt: now,
    expiresAt,
  });
  await ctx.db.patch(application._id, { lastUsedAt: now, updatedAt: now });
  await ctx.db.patch(secret._id, { lastUsedAt: now, updatedAt: now });
  await recordOAuthClientEvent(ctx, {
    application,
    secretPrefix,
    eventType: "token_issued",
    result: "accepted",
    routeClass: "oauth_token",
    now,
  });

  return {
    ok: true as const,
    applicationId: application._id,
    clientId,
    ownerUserId: application.ownerUserId,
    resource,
    scopes: requestedScopes,
    tokenId,
    expiresAt,
  };
}

type ValidateAccessTokenInput = {
  clientId: string;
  tokenId: string;
  resource: string;
  requiredScopes?: ApiScope[];
  routeClass?: ApiRouteClass;
};

export async function validateAccessTokenRecord(ctx: MutationCtx, args: ValidateAccessTokenInput) {
  const now = Date.now();
  const clientId = normalizeOAuthClientId(args.clientId);
  const tokenId = normalizeOAuthAccessTokenId(args.tokenId);
  const resource = normalizeOAuthResourceUri(args.resource);
  const requiredScopes = normalizeOAuthRequiredScopes(args.requiredScopes);
  const routeClass = args.routeClass ?? "authenticated_public_read";
  const token = await ctx.db
    .query("oauthAccessTokens")
    .withIndex("by_tokenId", (index) => index.eq("tokenId", tokenId))
    .unique();
  const eventApplication =
    token !== null && token.clientId === clientId && token.applicationId !== undefined
      ? await ctx.db.get(token.applicationId)
      : null;
  const eventDynamicClient =
    token !== null && token.clientId === clientId && token.dynamicClientId !== undefined
      ? await ctx.db.get(token.dynamicClientId)
      : null;
  const recordValidationEvent = async (validation: OAuthAccessTokenValidationResult) => {
    const metadata = oauthAccessTokenValidationEventMetadata(validation);

    await recordOAuthClientEvent(ctx, {
      ...(eventApplication === null ? {} : { application: eventApplication }),
      ...(eventDynamicClient === null ? {} : { dynamicClient: eventDynamicClient }),
      clientId,
      accessTokenId: tokenId,
      eventType: metadata.eventType,
      result: metadata.statusCodeClass === "2xx" ? "accepted" : "rejected",
      validationResult: metadata.result,
      routeClass,
      now,
    });
  };
  const result = validateOAuthAccessTokenRecord(token, {
    clientId,
    tokenId,
    resource,
    requiredScopes,
    now,
  });

  if (!result.ok) {
    await recordValidationEvent(result);

    return result;
  }

  const validation = await readValidatedClient(ctx, clientId, result);
  await recordValidationEvent(validation);
  return validation;
}

async function readValidatedClient(
  ctx: MutationCtx,
  clientId: string,
  result: Extract<OAuthAccessTokenValidationResult, { ok: true }>,
) {
  const application = result.applicationId === undefined ? null : await ctx.db.get(result.applicationId);
  const dynamicClient = result.dynamicClientId === undefined ? null : await ctx.db.get(result.dynamicClientId);
  if (
    (application === null && dynamicClient === null) ||
    (application !== null && application.clientId !== clientId) ||
    (dynamicClient !== null && dynamicClient.clientId !== clientId)
  )
    return { ok: false as const, reason: "not_found" as const };
  if (
    (application !== null && application.status !== "active") ||
    (dynamicClient !== null && dynamicClient.status !== "active")
  )
    return { ok: false as const, reason: "revoked" as const };
  if (dynamicClient !== null) return { ...result, dynamicClientId: dynamicClient._id, trustTier: "standard" as const };
  if (application === null) return { ok: false as const, reason: "not_found" as const };
  return {
    ...result,
    ownerKind: application.ownerKind,
    ownerUserId: application.ownerUserId,
    ownerCommunityProfileId: application.ownerCommunityProfileId,
    trustTier: application.trustTier,
  };
}
