import type { Doc } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { recordOAuthClientEvent, validatedActiveApplicationSecret } from "./oauthApps.secrets";

type Grant = Doc<"oauthAuthorizationCodes"> | Doc<"oauthRefreshTokens">;
type GrantEvent = "authorization_code_redeemed" | "refresh_token_rotated" | "token_revoked";
type Credentials = { secretPrefix?: string; verifierHash?: string };
type GrantRequest = {
  clientId: string;
  eventType: GrantEvent;
  now: number;
  credentials: Credentials;
};
export type GrantClient = {
  application: Doc<"oauthApplications"> | null;
  dynamicClient: Doc<"oauthDynamicClients"> | null;
  authenticatedSecret: Doc<"oauthApplicationSecrets"> | null;
  clientId: string;
  eventType: GrantEvent;
  now: number;
};

function suppliedSecret({ secretPrefix, verifierHash }: Credentials) {
  return secretPrefix !== undefined || verifierHash !== undefined;
}

async function authenticateGrantApplication(
  ctx: MutationCtx,
  application: Doc<"oauthApplications">,
  request: GrantRequest,
) {
  const { clientId, eventType, credentials: args, now } = request;
  let authenticatedSecret: Doc<"oauthApplicationSecrets"> | null = null;
  if (application.clientType === "confidential") {
    authenticatedSecret = await validatedActiveApplicationSecret(ctx, {
      application,
      clientId,
      secretPrefix: args.secretPrefix,
      verifierHash: args.verifierHash,
    });
    if (authenticatedSecret !== null) return { authenticatedSecret };
  } else if (application.clientType !== "public" || !suppliedSecret(args)) {
    return { authenticatedSecret };
  }
  await recordOAuthClientEvent(ctx, {
    application,
    ...(args.secretPrefix === undefined ? {} : { secretPrefix: args.secretPrefix }),
    eventType,
    result: "rejected",
    routeClass: "oauth_token",
    now,
  });
  return null;
}

async function authorizeDynamicGrant(
  ctx: MutationCtx,
  dynamicClient: Doc<"oauthDynamicClients">,
  grant: Grant,
  request: GrantRequest,
) {
  const { clientId, eventType, credentials: args, now } = request;
  const grantType = eventType === "authorization_code_redeemed" ? "authorization_code" : "refresh_token";
  // Revocation authenticates the client without imposing issuance-time resource checks.
  if (
    dynamicClient.clientId !== clientId ||
    dynamicClient.status !== "active" ||
    !dynamicClient.grantTypes.includes(grantType) ||
    (eventType !== "token_revoked" && dynamicClient.resource !== grant.resource)
  )
    return false;
  if (!suppliedSecret(args)) return true;
  await recordOAuthClientEvent(ctx, {
    dynamicClient,
    clientId,
    ...(args.secretPrefix === undefined ? {} : { secretPrefix: args.secretPrefix }),
    eventType,
    result: "rejected",
    routeClass: "oauth_token",
    now,
  });
  return false;
}

export async function authenticateGrantClient(
  ctx: MutationCtx,
  grant: Grant,
  request: GrantRequest,
): Promise<GrantClient | null> {
  const { clientId, eventType, now } = request;
  const grantType = eventType === "authorization_code_redeemed" ? "authorization_code" : "refresh_token";
  const application = grant.applicationId === undefined ? null : await ctx.db.get(grant.applicationId);
  const dynamicClient = grant.dynamicClientId === undefined ? null : await ctx.db.get(grant.dynamicClientId);
  let authenticatedSecret: Doc<"oauthApplicationSecrets"> | null = null;
  if (application === null && dynamicClient === null) return null;
  if (application !== null) {
    if (
      application.clientId !== clientId ||
      application.status !== "active" ||
      !application.allowedGrants.includes(grantType)
    )
      return null;
    const auth = await authenticateGrantApplication(ctx, application, request);
    if (!auth) return null;
    authenticatedSecret = auth.authenticatedSecret;
  }
  if (dynamicClient !== null && !(await authorizeDynamicGrant(ctx, dynamicClient, grant, request))) return null;
  return { application, dynamicClient, authenticatedSecret, clientId, eventType, now };
}

export async function recordGrantUse(ctx: MutationCtx, client: GrantClient) {
  const { application, dynamicClient, authenticatedSecret, clientId, eventType, now } = client;
  if (eventType !== "token_revoked" && application !== null) {
    await ctx.db.patch(application._id, { lastUsedAt: now, updatedAt: now });
  }

  if (authenticatedSecret !== null) {
    await ctx.db.patch(authenticatedSecret._id, { lastUsedAt: now, updatedAt: now });
  }

  if (dynamicClient !== null) {
    await ctx.db.patch(dynamicClient._id, { lastUsedAt: now, updatedAt: now });
  }

  await recordOAuthClientEvent(ctx, {
    ...(application === null ? {} : { application }),
    ...(dynamicClient === null ? {} : { dynamicClient }),
    clientId,
    ...(authenticatedSecret === null ? {} : { secretPrefix: authenticatedSecret.secretPrefix }),
    eventType,
    result: "accepted",
    routeClass: "oauth_token",
    now,
  });
}

export async function assertUnusedTokenIds(ctx: MutationCtx, tokenId: string, refreshTokenHash?: string) {
  const existingAccessToken = await ctx.db
    .query("oauthAccessTokens")
    .withIndex("by_tokenId", (index) => index.eq("tokenId", tokenId))
    .unique();

  if (existingAccessToken !== null) {
    throw new Error("OAuth access token id collision. Generate a new token id and retry.");
  }

  if (refreshTokenHash !== undefined) {
    const existingRefreshToken = await ctx.db
      .query("oauthRefreshTokens")
      .withIndex("by_tokenHash", (index) => index.eq("tokenHash", refreshTokenHash))
      .unique();

    if (existingRefreshToken !== null) {
      throw new Error("OAuth refresh token collision. Generate a new refresh token and retry.");
    }
  }
}

export function grantClientIds({ application, dynamicClient, clientId }: GrantClient) {
  return {
    ...(application === null ? {} : { applicationId: application._id }),
    ...(dynamicClient === null ? {} : { dynamicClientId: dynamicClient._id }),
    clientId,
  };
}

export async function insertUserAccessToken(
  ctx: MutationCtx,
  client: GrantClient,
  token: Pick<Doc<"oauthAccessTokens">, "tokenId" | "resource" | "scopes" | "expiresAt"> & {
    userId: Doc<"users">["_id"];
  },
) {
  await ctx.db.insert("oauthAccessTokens", {
    tokenId: token.tokenId,
    ...grantClientIds(client),
    subjectType: "user",
    userId: token.userId,
    resource: token.resource,
    scopes: token.scopes,
    status: "active",
    issuedAt: client.now,
    expiresAt: token.expiresAt,
  });
}
