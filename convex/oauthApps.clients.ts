import { hasRequiredApiScopes, type ApiScope } from "./_apiTokens";
import type { Doc } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import {
  normalizeDynamicMcpScopes,
  normalizeOAuthApplicationName,
  normalizeOAuthClientId,
  normalizeOAuthClientMetadataDocumentUrl,
  normalizeOAuthContactValues,
  normalizeOAuthGrantTypes,
  normalizeOAuthOptionalUrl,
  normalizeOAuthRedirectHost,
  normalizeOAuthRedirectUris,
  normalizeOAuthResourceUri,
  normalizeOAuthResponseTypes,
  normalizeOAuthScopes,
  normalizeOAuthSoftwareValue,
  normalizeOAuthTokenEndpointAuthMethod,
  oauthRedirectUriMatches,
  type OAuthGrantType,
  type OAuthResponseType,
  type OAuthTokenEndpointAuthMethod,
} from "./_oauth";
import { recordOAuthClientEvent } from "./oauthApps.secrets";

function toDynamicMcpClientSummary(dynamicClient: Doc<"oauthDynamicClients">) {
  return {
    id: dynamicClient._id,
    clientId: dynamicClient.clientId,
    clientName: dynamicClient.clientName,
    clientUri: dynamicClient.clientUri,
    logoUri: dynamicClient.logoUri,
    redirectUris: dynamicClient.redirectUris,
    grantTypes: dynamicClient.grantTypes,
    responseTypes: dynamicClient.responseTypes,
    tokenEndpointAuthMethod: dynamicClient.tokenEndpointAuthMethod,
    contacts: dynamicClient.contacts,
    softwareId: dynamicClient.softwareId,
    softwareVersion: dynamicClient.softwareVersion,
    allowedScopes: dynamicClient.allowedScopes,
    resource: dynamicClient.resource,
    status: dynamicClient.status,
    createdAt: dynamicClient.createdAt,
    updatedAt: dynamicClient.updatedAt,
    lastUsedAt: dynamicClient.lastUsedAt,
    promotedApplicationId: dynamicClient.promotedApplicationId,
  };
}

function toAuthorizationClientSummary(
  client:
    | { kind: "application"; record: Doc<"oauthApplications"> }
    | { kind: "dynamic_client"; record: Doc<"oauthDynamicClients"> },
  args: {
    redirectUri: string;
    requestedScopes: ReturnType<typeof normalizeOAuthScopes>;
    resource: string;
  },
) {
  if (client.kind === "application") {
    return {
      ok: true as const,
      clientKind: client.kind,
      applicationId: client.record._id,
      clientId: client.record.clientId,
      displayName: client.record.displayName,
      description: client.record.description,
      docsUrl: client.record.docsUrl,
      privacyUrl: client.record.privacyUrl,
      redirectUri: args.redirectUri,
      resource: args.resource,
      requestedScopes: args.requestedScopes,
    };
  }

  return {
    ok: true as const,
    clientKind: client.kind,
    dynamicClientId: client.record._id,
    clientId: client.record.clientId,
    displayName: client.record.clientName,
    clientUri: client.record.clientUri,
    logoUri: client.record.logoUri,
    redirectUri: args.redirectUri,
    resource: args.resource,
    requestedScopes: args.requestedScopes,
  };
}

export async function resolvePublicAuthorizationClient(
  ctx: QueryCtx | MutationCtx,
  args: {
    clientId: string;
    redirectUri: string;
    requestedScopes?: string[];
    resource: string;
  },
) {
  const clientId = normalizeOAuthClientId(args.clientId);
  const redirectUri = normalizeOAuthRedirectUris([args.redirectUri])[0];
  const requestedScopes = normalizeOAuthScopes(args.requestedScopes);
  const resource = normalizeOAuthResourceUri(args.resource);
  const redirectDiagnostics = (registeredRedirectUris: readonly string[]) =>
    registeredRedirectUris.map((registeredRedirectUri) => {
      const sharedLength = Math.min(registeredRedirectUri.length, redirectUri.length);
      let firstMismatchIndex = sharedLength;

      for (let index = 0; index < sharedLength; index += 1) {
        if (registeredRedirectUri[index] !== redirectUri[index]) {
          firstMismatchIndex = index;
          break;
        }
      }

      return {
        firstMismatchIndex,
        registeredLength: registeredRedirectUri.length,
        requestedLength: redirectUri.length,
      };
    });
  const application = await ctx.db
    .query("oauthApplications")
    .withIndex("by_clientId", (index) => index.eq("clientId", clientId))
    .unique();

  if (application !== null) {
    if (application.status !== "active" || !application.allowedGrants.includes("authorization_code")) {
      return { ok: false as const, reason: "invalid_client" as const };
    }

    if (
      !application.redirectUris.some((registeredRedirectUri) =>
        oauthRedirectUriMatches(registeredRedirectUri, redirectUri),
      )
    ) {
      return {
        ok: false as const,
        reason: "invalid_redirect_uri" as const,
        redirectDiagnostics: redirectDiagnostics(application.redirectUris),
      };
    }

    if (!hasRequiredApiScopes(application.allowedScopes, requestedScopes)) {
      return { ok: false as const, reason: "invalid_scope" as const, redirectUri };
    }

    return toAuthorizationClientSummary(
      { kind: "application", record: application },
      { redirectUri, requestedScopes, resource },
    );
  }

  const dynamicClient = await ctx.db
    .query("oauthDynamicClients")
    .withIndex("by_clientId", (index) => index.eq("clientId", clientId))
    .unique();

  if (dynamicClient === null) {
    return { ok: false as const, reason: "not_found" as const };
  }

  if (dynamicClient.status !== "active" || !dynamicClient.grantTypes.includes("authorization_code")) {
    return { ok: false as const, reason: "invalid_client" as const };
  }

  if (
    !dynamicClient.redirectUris.some((registeredRedirectUri) =>
      oauthRedirectUriMatches(registeredRedirectUri, redirectUri),
    )
  ) {
    return {
      ok: false as const,
      reason: "invalid_redirect_uri" as const,
      redirectDiagnostics: redirectDiagnostics(dynamicClient.redirectUris),
    };
  }

  if (dynamicClient.resource !== resource) {
    return { ok: false as const, reason: "wrong_resource" as const, redirectUri };
  }

  if (!hasRequiredApiScopes(dynamicClient.allowedScopes, requestedScopes)) {
    return { ok: false as const, reason: "invalid_scope" as const, redirectUri };
  }

  return toAuthorizationClientSummary(
    { kind: "dynamic_client", record: dynamicClient },
    { redirectUri, requestedScopes, resource },
  );
}

type DynamicMcpClientPersistenceInput = {
  clientId: string;
  clientName: string;
  clientUri?: string;
  logoUri?: string;
  redirectUris: string[];
  grantTypes?: OAuthGrantType[];
  responseTypes?: OAuthResponseType[];
  tokenEndpointAuthMethod?: OAuthTokenEndpointAuthMethod;
  contacts?: string[];
  softwareId?: string;
  softwareVersion?: string;
  allowedScopes?: ApiScope[];
  resource: string;
};

export async function createDynamicMcpClientRecord(ctx: MutationCtx, args: DynamicMcpClientPersistenceInput) {
  const now = Date.now();
  const clientId = normalizeOAuthClientId(args.clientId);
  const metadata = dynamicClientMetadata(args);
  const { existingApplication, existingDynamicClient } = await registeredClients(ctx, clientId);

  if (existingApplication !== null || existingDynamicClient !== null) {
    throw new Error("OAuth client id collision. Generate a new client id and retry.");
  }

  if (!metadata.grantTypes.includes("authorization_code")) {
    throw new Error("Dynamic MCP clients must support authorization_code.");
  }

  return registerDynamicClient(ctx, clientId, metadata, now, "Dynamic MCP client creation failed.");
}

export async function upsertClientMetadataDocumentMcpClientRecord(
  ctx: MutationCtx,
  args: DynamicMcpClientPersistenceInput,
) {
  const now = Date.now();
  const clientId = normalizeOAuthClientMetadataDocumentUrl(args.clientId);
  const metadata = dynamicClientMetadata(args);
  const { existingApplication, existingDynamicClient } = await registeredClients(ctx, clientId);

  if (existingApplication !== null) {
    throw new Error("OAuth client metadata document URL collides with a registered application.");
  }

  if (!metadata.grantTypes.includes("authorization_code")) {
    throw new Error("Client metadata document MCP clients must support authorization_code.");
  }

  if (existingDynamicClient !== null) {
    if (existingDynamicClient.status !== "active") {
      return toDynamicMcpClientSummary(existingDynamicClient);
    }

    await ctx.db.patch(existingDynamicClient._id, {
      ...metadata,
      primaryRedirectHost: normalizeOAuthRedirectHost(metadata.redirectUris[0]),
      updatedAt: now,
    });

    const refreshedDynamicClient = await ctx.db.get(existingDynamicClient._id);

    if (refreshedDynamicClient === null) {
      throw new Error("Client metadata document MCP client refresh failed.");
    }

    await recordOAuthClientEvent(ctx, {
      dynamicClient: refreshedDynamicClient,
      eventType: "dynamic_client_metadata_refreshed",
      result: "accepted",
      routeClass: "oauth_dynamic_client_registration",
      now,
    });

    return toDynamicMcpClientSummary(refreshedDynamicClient);
  }

  return registerDynamicClient(ctx, clientId, metadata, now, "Client metadata document MCP client creation failed.");
}

function dynamicClientMetadata(args: DynamicMcpClientPersistenceInput) {
  const clientName = normalizeOAuthApplicationName(args.clientName);
  const clientUri = normalizeOAuthOptionalUrl(args.clientUri, "client_uri");
  const logoUri = normalizeOAuthOptionalUrl(args.logoUri, "logo_uri");
  const redirectUris = normalizeOAuthRedirectUris(args.redirectUris);
  const grantTypes = normalizeOAuthGrantTypes(args.grantTypes, "public");
  const responseTypes = normalizeOAuthResponseTypes(args.responseTypes);
  const tokenEndpointAuthMethod = normalizeOAuthTokenEndpointAuthMethod(args.tokenEndpointAuthMethod);
  const contacts = normalizeOAuthContactValues(args.contacts);
  const softwareId = normalizeOAuthSoftwareValue(args.softwareId, "software_id");
  const softwareVersion = normalizeOAuthSoftwareValue(args.softwareVersion, "software_version");
  const allowedScopes = normalizeDynamicMcpScopes(args.allowedScopes);
  const resource = normalizeOAuthResourceUri(args.resource);
  return {
    clientName,
    clientUri,
    logoUri,
    redirectUris,
    grantTypes,
    responseTypes,
    tokenEndpointAuthMethod,
    contacts,
    softwareId,
    softwareVersion,
    allowedScopes,
    resource,
  };
}
export async function registeredClients(ctx: MutationCtx, clientId: string) {
  const existingApplication = await ctx.db
    .query("oauthApplications")
    .withIndex("by_clientId", (index) => index.eq("clientId", clientId))
    .unique();
  const existingDynamicClient = await ctx.db
    .query("oauthDynamicClients")
    .withIndex("by_clientId", (index) => index.eq("clientId", clientId))
    .unique();
  return { existingApplication, existingDynamicClient };
}
async function registerDynamicClient(
  ctx: MutationCtx,
  clientId: string,
  metadata: ReturnType<typeof dynamicClientMetadata>,
  now: number,
  errorMessage: string,
) {
  const {
    clientName,
    clientUri,
    logoUri,
    redirectUris,
    grantTypes,
    responseTypes,
    tokenEndpointAuthMethod,
    contacts,
    softwareId,
    softwareVersion,
    allowedScopes,
    resource,
  } = metadata;
  const dynamicClientId = await ctx.db.insert("oauthDynamicClients", {
    clientId,
    clientName,
    ...(clientUri === undefined ? {} : { clientUri }),
    ...(logoUri === undefined ? {} : { logoUri }),
    redirectUris,
    primaryRedirectHost: normalizeOAuthRedirectHost(redirectUris[0]),
    grantTypes,
    responseTypes,
    tokenEndpointAuthMethod,
    contacts,
    ...(softwareId === undefined ? {} : { softwareId }),
    ...(softwareVersion === undefined ? {} : { softwareVersion }),
    allowedScopes,
    resource,
    status: "active",
    createdAt: now,
    updatedAt: now,
  });
  const dynamicClient = await ctx.db.get(dynamicClientId);

  if (dynamicClient === null) {
    throw new Error(errorMessage);
  }

  await recordOAuthClientEvent(ctx, {
    dynamicClient,
    eventType: "dynamic_client_registered",
    result: "accepted",
    routeClass: "oauth_dynamic_client_registration",
    now,
  });

  return toDynamicMcpClientSummary(dynamicClient);
}
