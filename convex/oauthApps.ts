import { apiRouteClassValidator, apiScopeValidator } from "./_apiTokens";
import { internalMutation, internalQuery, mutation, type MutationCtx } from "./_generated/server";
import {
  normalizeOAuthAuthorizationCodeHash,
  normalizeOAuthCodeChallenge,
  normalizeOAuthCodeChallengeMethod,
  normalizeOAuthTokenExpiry,
  oauthGrantTypeValidator,
  oauthResponseTypeValidator,
  oauthTokenEndpointAuthMethodValidator,
} from "./_oauth";
import { normalizeOAuthConsentTransactionHash, oauthConsentTransactionDisposition } from "./_oauthConsentTransactions";
import { requirePreviewClientCredentialsBridge, requirePreviewPersistenceBridge } from "./_previewPersistence";
import {
  createDynamicMcpClientRecord,
  resolvePublicAuthorizationClient,
  upsertClientMetadataDocumentMcpClientRecord,
} from "./oauthApps.clients";
import { issueClientCredentialsAccessTokenRecord, validateAccessTokenRecord } from "./oauthApps.credentials";
import { recordOAuthClientEvent } from "./oauthApps.secrets";
import { consumeAuthorizationCodeArgs, consumeAuthorizationCodeRecord } from "./oauthApps.authorization";
import {
  rotateRefreshTokenArgs,
  rotateRefreshTokenRecord,
  revokeClientAccessTokenArgs,
  revokeClientAccessTokenRecord,
  revokeClientRefreshTokenArgs,
  revokeClientRefreshTokenRecord,
} from "./oauthApps.refresh";
import { v } from "convex/values";

export {
  listPersonalApplications,
  listPersonalApplicationOwnershipOptions,
  listDeveloperApplicationsForApiOwner,
  revokePersonalApplication,
} from "./oauthApps.ownership";
export {
  createPersonalApplication,
  createDeveloperApplicationForApiOwner,
  createDeveloperApplicationSecretForApiOwner,
  updateDeveloperApplicationForApiOwner,
  revokeDeveloperApplicationForApiOwner,
} from "./oauthApps.applications";

const dynamicMcpClientPersistenceArgs = {
  clientId: v.string(),
  clientName: v.string(),
  clientUri: v.optional(v.string()),
  logoUri: v.optional(v.string()),
  redirectUris: v.array(v.string()),
  grantTypes: v.optional(v.array(oauthGrantTypeValidator)),
  responseTypes: v.optional(v.array(oauthResponseTypeValidator)),
  tokenEndpointAuthMethod: v.optional(oauthTokenEndpointAuthMethodValidator),
  contacts: v.optional(v.array(v.string())),
  softwareId: v.optional(v.string()),
  softwareVersion: v.optional(v.string()),
  allowedScopes: v.optional(v.array(apiScopeValidator)),
  resource: v.string(),
};

export const createDynamicMcpClient = internalMutation({
  args: dynamicMcpClientPersistenceArgs,
  handler: createDynamicMcpClientRecord,
});

export const upsertClientMetadataDocumentMcpClient = internalMutation({
  args: dynamicMcpClientPersistenceArgs,
  handler: upsertClientMetadataDocumentMcpClientRecord,
});

const previewClientArgs = { bridgeSecret: v.string(), ...dynamicMcpClientPersistenceArgs };
export const createPreviewDynamicMcpClient = mutation({
  args: previewClientArgs,
  handler: async (ctx, args) => {
    requirePreviewPersistenceBridge(args.bridgeSecret);
    const { bridgeSecret: _bridgeSecret, ...input } = args;

    return await createDynamicMcpClientRecord(ctx, input);
  },
});

export const upsertPreviewClientMetadataDocumentMcpClient = mutation({
  args: previewClientArgs,
  handler: async (ctx, args) => {
    requirePreviewPersistenceBridge(args.bridgeSecret);
    const { bridgeSecret: _bridgeSecret, ...input } = args;

    return await upsertClientMetadataDocumentMcpClientRecord(ctx, input);
  },
});

export const resolveAuthorizationClient = internalQuery({
  args: {
    clientId: v.string(),
    redirectUri: v.string(),
    requestedScopes: v.optional(v.array(apiScopeValidator)),
    resource: v.string(),
  },
  handler: async (ctx, args) => {
    return await resolvePublicAuthorizationClient(ctx, args);
  },
});

async function recordAuthorizationCodeIssued(
  ctx: MutationCtx,
  client: Extract<Awaited<ReturnType<typeof resolvePublicAuthorizationClient>>, { ok: true }>,
  now: number,
) {
  await recordOAuthClientEvent(ctx, {
    ...(client.clientKind === "application"
      ? { application: (await ctx.db.get(client.applicationId)) ?? undefined }
      : { dynamicClient: (await ctx.db.get(client.dynamicClientId)) ?? undefined }),
    clientId: client.clientId,
    eventType: "authorization_code_issued",
    result: "accepted",
    routeClass: "oauth_authorize",
    now,
  });
}
export const completeAuthorizationConsent = internalMutation({
  args: {
    transactionHash: v.string(),
    userId: v.id("users"),
    decision: v.union(v.literal("approve"), v.literal("deny")),
    codeHash: v.optional(v.string()),
    expiresAt: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const now = Date.now();
    const transactionHash = normalizeOAuthConsentTransactionHash(args.transactionHash);
    const transaction = await ctx.db
      .query("oauthConsentTransactions")
      .withIndex("by_transactionHash", (index) => index.eq("transactionHash", transactionHash))
      .unique();
    const disposition = oauthConsentTransactionDisposition(transaction, args.userId, now);

    if (transaction !== null && disposition === "expired") {
      await ctx.db.delete(transaction._id);
    }

    if (disposition !== "accepted" || transaction === null) {
      return { ok: false as const, reason: "invalid_transaction" as const };
    }

    const client = await resolvePublicAuthorizationClient(ctx, {
      clientId: transaction.clientId,
      redirectUri: transaction.redirectUri,
      requestedScopes: transaction.scopes,
      resource: transaction.resource,
    });

    if (!client.ok) {
      return client;
    }

    await ctx.db.delete(transaction._id);

    if (args.decision === "deny") {
      return {
        ok: true as const,
        approved: false as const,
        redirectUri: client.redirectUri,
        ...(transaction.state === undefined ? {} : { state: transaction.state }),
      };
    }

    if (args.codeHash === undefined || args.expiresAt === undefined) {
      throw new Error("Approved OAuth consent requires an authorization code and expiry.");
    }

    const codeHash = normalizeOAuthAuthorizationCodeHash(args.codeHash);
    const codeChallenge = normalizeOAuthCodeChallenge(transaction.codeChallenge);
    const codeChallengeMethod = normalizeOAuthCodeChallengeMethod(transaction.codeChallengeMethod);
    const expiresAt = normalizeOAuthTokenExpiry(args.expiresAt, now);
    const existingCode = await ctx.db
      .query("oauthAuthorizationCodes")
      .withIndex("by_codeHash", (index) => index.eq("codeHash", codeHash))
      .unique();

    if (existingCode !== null) {
      throw new Error("OAuth authorization code collision. Generate a new code and retry.");
    }

    await ctx.db.insert("oauthAuthorizationCodes", {
      codeHash,
      ...(client.clientKind === "application" ? { applicationId: client.applicationId } : {}),
      ...(client.clientKind === "dynamic_client" ? { dynamicClientId: client.dynamicClientId } : {}),
      clientId: client.clientId,
      userId: args.userId,
      redirectUri: client.redirectUri,
      resource: client.resource,
      scopes: client.requestedScopes,
      codeChallenge,
      codeChallengeMethod,
      status: "active",
      createdAt: now,
      expiresAt,
    });

    await recordAuthorizationCodeIssued(ctx, client, now);

    return {
      ok: true as const,
      approved: true as const,
      clientId: client.clientId,
      redirectUri: client.redirectUri,
      resource: client.resource,
      scopes: client.requestedScopes,
      expiresAt,
      ...(transaction.state === undefined ? {} : { state: transaction.state }),
    };
  },
});

const clientCredentialsAccessTokenArgs = {
  clientId: v.string(),
  secretPrefix: v.string(),
  verifierHash: v.string(),
  requestedScopes: v.optional(v.array(apiScopeValidator)),
  resource: v.string(),
  tokenId: v.string(),
  expiresAt: v.number(),
};

export const issueClientCredentialsAccessToken = internalMutation({
  args: clientCredentialsAccessTokenArgs,
  handler: issueClientCredentialsAccessTokenRecord,
});

export const issuePreviewClientCredentialsAccessToken = mutation({
  args: {
    bridgeSecret: v.string(),
    ...clientCredentialsAccessTokenArgs,
  },
  handler: async (ctx, args) => {
    requirePreviewClientCredentialsBridge(args.bridgeSecret);
    const { bridgeSecret: _bridgeSecret, ...input } = args;

    return await issueClientCredentialsAccessTokenRecord(ctx, input);
  },
});

const validateAccessTokenArgs = {
  clientId: v.string(),
  tokenId: v.string(),
  resource: v.string(),
  requiredScopes: v.optional(v.array(apiScopeValidator)),
  routeClass: v.optional(apiRouteClassValidator),
};

export const validateAccessToken = internalMutation({
  args: validateAccessTokenArgs,
  handler: validateAccessTokenRecord,
});

export const validatePreviewAccessToken = mutation({
  args: {
    bridgeSecret: v.string(),
    ...validateAccessTokenArgs,
  },
  handler: async (ctx, args) => {
    requirePreviewClientCredentialsBridge(args.bridgeSecret);
    const { bridgeSecret: _bridgeSecret, ...input } = args;

    return await validateAccessTokenRecord(ctx, input);
  },
});

export const consumeAuthorizationCode = internalMutation({
  args: consumeAuthorizationCodeArgs,
  handler: consumeAuthorizationCodeRecord,
});

export const rotateRefreshToken = internalMutation({ args: rotateRefreshTokenArgs, handler: rotateRefreshTokenRecord });

export const revokeClientAccessToken = internalMutation({
  args: revokeClientAccessTokenArgs,
  handler: revokeClientAccessTokenRecord,
});

export const revokeClientRefreshToken = internalMutation({
  args: revokeClientRefreshTokenArgs,
  handler: revokeClientRefreshTokenRecord,
});
