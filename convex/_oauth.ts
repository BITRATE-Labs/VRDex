import { v } from "convex/values";
import { normalizeOAuthRedirectUris } from "../packages/api-contracts/src/oauth";
import { isLoopbackHostname, normalizeUrlString } from "../packages/api-contracts/src/oauth-url";

import type { Id } from "./_generated/dataModel";
import { apiScopeValidator, hasRequiredApiScopes, type ApiScope } from "./_apiTokens";

// The wire contract and Convex accept the same client metadata. Ownership,
// redirect matching and granted scopes are checked separately below.
export {
  normalizeOAuthApplicationDescription,
  normalizeOAuthApplicationName,
  normalizeOAuthClientId,
  normalizeOAuthClientMetadataDocumentUrl,
  normalizeOAuthClientType,
  normalizeOAuthContactValues,
  normalizeOAuthGrantTypes,
  normalizeOAuthOptionalUrl,
  normalizeOAuthRedirectUris,
  normalizeOAuthResponseTypes,
  normalizeOAuthSoftwareValue,
  normalizeOAuthTokenEndpointAuthMethod,
} from "../packages/api-contracts/src/oauth";

export const oauthClientSecretHashVersion = "sha256-pepper-v1";

export const oauthClientTypeValidator = v.union(v.literal("public"), v.literal("confidential"));
export const oauthApplicationOwnerKindValidator = v.union(v.literal("user"), v.literal("community"));
export const oauthApplicationStatusValidator = v.union(v.literal("active"), v.literal("revoked"));
export const oauthApplicationTrustTierValidator = v.union(v.literal("standard"), v.literal("trusted_partner"));
export const oauthDynamicClientStatusValidator = v.union(
  v.literal("active"),
  v.literal("revoked"),
  v.literal("promoted"),
);
export const oauthAuthorizationCodeStatusValidator = v.union(
  v.literal("active"),
  v.literal("consumed"),
  v.literal("revoked"),
);
export const oauthRefreshTokenStatusValidator = v.union(
  v.literal("active"),
  v.literal("rotated"),
  v.literal("revoked"),
);
export const oauthCodeChallengeMethodValidator = v.literal("S256");
export const oauthGrantTypeValidator = v.union(
  v.literal("authorization_code"),
  v.literal("refresh_token"),
  v.literal("client_credentials"),
);
export const oauthResponseTypeValidator = v.literal("code");
export const oauthTokenEndpointAuthMethodValidator = v.literal("none");
export const oauthClientSecretStatusValidator = v.union(v.literal("active"), v.literal("revoked"));
export const oauthClientEventTypeValidator = v.union(
  v.literal("application_created"),
  v.literal("application_updated"),
  v.literal("application_revoked"),
  v.literal("authorization_code_issued"),
  v.literal("authorization_code_redeemed"),
  v.literal("dynamic_client_registered"),
  v.literal("refresh_token_rotated"),
  v.literal("secret_created"),
  v.literal("secret_revoked"),
  v.literal("client_credentials_rejected"),
  v.literal("dynamic_client_metadata_refreshed"),
  v.literal("token_issued"),
  v.literal("token_revoked"),
  v.literal("validation_accepted"),
  v.literal("validation_rejected"),
);
export const oauthClientEventResultValidator = v.union(v.literal("accepted"), v.literal("rejected"));
export const oauthAccessTokenSubjectTypeValidator = v.union(v.literal("client"), v.literal("user"));
export const oauthAccessTokenStatusValidator = v.union(v.literal("active"), v.literal("revoked"));
export const oauthAccessTokenValidationResultValidator = v.union(
  v.literal("accepted"),
  v.literal("not_found"),
  v.literal("wrong_resource"),
  v.literal("revoked"),
  v.literal("expired"),
  v.literal("missing_scope"),
);

export type OAuthClientType = "public" | "confidential";
export type OAuthGrantType = "authorization_code" | "refresh_token" | "client_credentials";
export type OAuthResponseType = "code";
export type OAuthTokenEndpointAuthMethod = "none";
export type OAuthCodeChallengeMethod = "S256";
export type OAuthAccessTokenValidationResult =
  | {
      ok: true;
      tokenId: string;
      accessTokenRecordId: Id<"oauthAccessTokens">;
      applicationId?: Id<"oauthApplications">;
      dynamicClientId?: Id<"oauthDynamicClients">;
      clientId: string;
      subjectType: "client" | "user";
      userId?: Id<"users">;
      resource: string;
      scopes: ApiScope[];
    }
  | {
      ok: false;
      reason: "not_found" | "wrong_resource" | "revoked" | "expired" | "missing_scope";
    };
export type OAuthAccessTokenValidationResultLabel =
  | "accepted"
  | "not_found"
  | "wrong_resource"
  | "revoked"
  | "expired"
  | "missing_scope";
export type OAuthAccessTokenValidationEventMetadata = {
  eventType: "validation_accepted" | "validation_rejected";
  result: OAuthAccessTokenValidationResultLabel;
  statusCodeClass: "2xx" | "4xx";
};

const apiScopes = new Set<ApiScope>([
  "public:read",
  "profile:read",
  "profile:write",
  "community:read",
  "community:write",
  "profile:contribute",
  "events:read",
  "events:write",
  "events:contribute",
  "assets:read",
  "assets:write",
  "assets:contribute",
  "assets:review:read",
  "assets:review:write",
  "assets:publish",
  "developer:read",
  "developer:write",
  "mcp:read",
  "mcp:write",
]);
// Mirrors `dynamicMcpClientScopes` in @vrdex/api-contracts. `profile:read` is
// requestable because `vrdex_list_my_profiles` needs it; what a client gets for
// naming no scopes stays public-read only, and that default lives in the
// contracts package rather than in this predicate.
const dynamicMcpDualUseResourceScopes = new Set<ApiScope>(["assets:contribute", "events:contribute"]);
const dynamicMcpReadScopes = new Set<ApiScope>([
  "public:read",
  "mcp:read",
  "profile:read",
  "assets:review:read",
  ...dynamicMcpDualUseResourceScopes,
]);
// Mirrors `dynamicMcpResourceWriteScopes` / `dynamicMcpWriteScopes` in
// @vrdex/api-contracts, which Convex functions cannot import. Keep both in step.
const dynamicMcpResourceWriteScopes = new Set<ApiScope>([
  "assets:write",
  "assets:review:write",
  "assets:publish",
  ...dynamicMcpDualUseResourceScopes,
  "events:write",
  "profile:write",
  "profile:contribute",
]);
const dynamicMcpWriteScopes = new Set<ApiScope>(["mcp:write", ...dynamicMcpResourceWriteScopes]);
const resourceWriteScopeList = [...dynamicMcpResourceWriteScopes].join(", ");
const dynamicMcpClientScopeList = [...dynamicMcpReadScopes, ...dynamicMcpWriteScopes].join(", ");
const clientIdPattern = /^vrdx_app_[0-9a-f]{24}$/;
const secretPrefixPattern = /^vrdx_secret_[0-9a-f]{16}$/;
const verifierHashPattern = /^[0-9a-f]{64}$/;
const tokenIdPattern = /^vrdx_at_[0-9a-f]{32}$/;
const authorizationCodeHashPattern = /^[0-9a-f]{64}$/;
const refreshTokenHashPattern = /^[0-9a-f]{64}$/;
const codeChallengePattern = /^[A-Za-z0-9_-]{43,128}$/;

export function normalizeOwnedOAuthClientId(value: string) {
  const clientId = value.trim();

  if (!clientIdPattern.test(clientId)) {
    throw new Error("Owned OAuth client id must use the vrdx_app_<24 hex> format.");
  }

  return clientId;
}

export function oauthRedirectUriMatches(registeredRedirectUri: string, requestedRedirectUri: string) {
  const [registered] = normalizeOAuthRedirectUris([registeredRedirectUri]);
  const [requested] = normalizeOAuthRedirectUris([requestedRedirectUri]);

  if (registered === requested) {
    return true;
  }

  const registeredUrl = new URL(registered);
  const requestedUrl = new URL(requested);

  return registeredUrl.protocol === "http:"
    && requestedUrl.protocol === "http:"
    && isLoopbackHostname(registeredUrl.hostname)
    && isLoopbackHostname(requestedUrl.hostname)
    && registeredUrl.pathname === requestedUrl.pathname
    && registeredUrl.search === requestedUrl.search;
}

export function oauthTokenRedirectUriMatches(authorizationRedirectUri: string, tokenRedirectUri: string) {
  const [authorization] = normalizeOAuthRedirectUris([authorizationRedirectUri]);
  const [tokenRequest] = normalizeOAuthRedirectUris([tokenRedirectUri]);

  if (authorization === tokenRequest) {
    return true;
  }

  const authorizationUrl = new URL(authorization);
  const tokenRequestUrl = new URL(tokenRequest);

  return authorizationUrl.protocol === "http:"
    && tokenRequestUrl.protocol === "http:"
    && isLoopbackHostname(authorizationUrl.hostname)
    && isLoopbackHostname(tokenRequestUrl.hostname)
    && authorizationUrl.port === tokenRequestUrl.port
    && authorizationUrl.pathname === tokenRequestUrl.pathname
    && authorizationUrl.search === tokenRequestUrl.search;
}

export function normalizeOAuthScopes(scopes: readonly string[] | undefined): ApiScope[] {
  const requested = scopes === undefined || scopes.length === 0 ? ["public:read"] : scopes;
  const uniqueScopes = [...new Set(requested)];

  for (const scope of uniqueScopes) {
    if (!apiScopes.has(scope as ApiScope)) {
      throw new Error(`Unsupported OAuth scope: ${scope}`);
    }
  }

  return uniqueScopes as ApiScope[];
}

export function normalizeOAuthRequiredScopes(scopes: readonly string[] | undefined): ApiScope[] {
  return scopes?.length === 0 ? [] : normalizeOAuthScopes(scopes);
}

export function normalizeOAuthCodeChallengeMethod(value: string | undefined): OAuthCodeChallengeMethod {
  const method = value?.trim() || "S256";

  if (method === "S256") {
    return method;
  }

  throw new Error("OAuth authorization code requests must use PKCE code_challenge_method=S256.");
}

export function normalizeOAuthCodeChallenge(value: string) {
  const codeChallenge = value.trim();

  if (!codeChallengePattern.test(codeChallenge)) {
    throw new Error("OAuth code_challenge must be a valid base64url S256 challenge.");
  }

  return codeChallenge;
}

export function normalizeOAuthAuthorizationCodeHash(value: string) {
  const codeHash = value.trim();

  if (!authorizationCodeHashPattern.test(codeHash)) {
    throw new Error("OAuth authorization code hash must be a 64-character lowercase hex digest.");
  }

  return codeHash;
}

export function normalizeOAuthRefreshTokenHash(value: string) {
  const tokenHash = value.trim();

  if (!refreshTokenHashPattern.test(tokenHash)) {
    throw new Error("OAuth refresh token hash must be a 64-character lowercase hex digest.");
  }

  return tokenHash;
}

export function normalizeDynamicMcpScopes(scopes: readonly string[] | undefined) {
  const normalizedScopes = normalizeOAuthScopes(scopes ?? ["public:read", "mcp:read"]);
  const unsupportedScopes = normalizedScopes.filter(
    (scope) => !dynamicMcpReadScopes.has(scope) && !dynamicMcpWriteScopes.has(scope),
  );

  if (unsupportedScopes.length > 0) {
    // Listed from the sets rather than spelled out. The hand-written version had
    // already fallen behind `profile:contribute` before `profile:read` was added
    // to it, so it named scopes this function accepts and omitted others.
    throw new Error(
      `Dynamic MCP clients can only request ${dynamicMcpClientScopeList}.`,
    );
  }

  const writeScopesRequested = normalizedScopes.includes("mcp:write") || normalizedScopes.some(
    (scope) => dynamicMcpResourceWriteScopes.has(scope) && !dynamicMcpDualUseResourceScopes.has(scope),
  );
  // `mcp:write` plus at least one resource. Either half alone is incoherent: the
  // transport scope with nothing to write reaches no tool, and a resource scope
  // without it cannot open a hosted write session to use.
  const completeWriteScopes = normalizedScopes.includes("mcp:write")
    && [...dynamicMcpResourceWriteScopes].some((scope) => normalizedScopes.includes(scope));

  if (writeScopesRequested && !completeWriteScopes) {
    throw new Error(
      `Dynamic MCP write clients must request mcp:write and at least one of ${resourceWriteScopeList}.`,
    );
  }

  if (!normalizedScopes.includes("mcp:read") && !completeWriteScopes) {
    throw new Error(
      `Dynamic MCP clients must request mcp:read, or mcp:write with at least one of ${resourceWriteScopeList}.`,
    );
  }

  return normalizedScopes;
}

export function normalizeOAuthRedirectHost(value: string) {
  const url = new URL(value);

  return url.host.toLowerCase();
}

export function normalizeOAuthClientSecretPrefix(value: string) {
  const secretPrefix = value.trim();

  if (!secretPrefixPattern.test(secretPrefix)) {
    throw new Error("OAuth client secret prefix must use the vrdx_secret_<16 hex> format.");
  }

  return secretPrefix;
}

export function normalizeOAuthClientSecretHash(value: string) {
  const verifierHash = value.trim();

  if (!verifierHashPattern.test(verifierHash)) {
    throw new Error("OAuth client secret verifier hash must be a 64-character lowercase hex digest.");
  }

  return verifierHash;
}

export function normalizeOAuthAccessTokenId(value: string) {
  const tokenId = value.trim();

  if (!tokenIdPattern.test(tokenId)) {
    throw new Error("OAuth access token id must use the vrdx_at_<32 hex> format.");
  }

  return tokenId;
}

export function normalizeOAuthResourceUri(value: string) {
  const normalized = normalizeUrlString(value, { label: "OAuth resource URI", allowLoopbackHttp: true });
  const url = new URL(normalized);

  if (url.pathname === "/" && !url.search) {
    return url.origin;
  }

  return normalized;
}

export function normalizeOAuthTokenExpiry(expiresAt: number, now = Date.now()) {
  if (!Number.isFinite(expiresAt) || expiresAt <= now) {
    throw new Error("OAuth access token expiry must be a future timestamp.");
  }

  return Math.floor(expiresAt);
}

export function validateOAuthAccessTokenRecord(
  token: {
    _id: Id<"oauthAccessTokens">;
    tokenId: string;
    applicationId?: Id<"oauthApplications">;
    dynamicClientId?: Id<"oauthDynamicClients">;
    clientId: string;
    subjectType: "client" | "user";
    userId?: Id<"users">;
    resource: string;
    scopes: ApiScope[];
    status: "active" | "revoked";
    expiresAt: number;
  } | null,
  input: {
    clientId: string;
    resource: string;
    requiredScopes: ApiScope[];
    tokenId: string;
    now?: number;
  },
): OAuthAccessTokenValidationResult {
  if (token === null || token.tokenId !== input.tokenId || token.clientId !== input.clientId) {
    return { ok: false, reason: "not_found" };
  }

  if (token.resource !== input.resource) {
    return { ok: false, reason: "wrong_resource" };
  }

  if (token.status === "revoked") {
    return { ok: false, reason: "revoked" };
  }

  if (token.expiresAt <= (input.now ?? Date.now())) {
    return { ok: false, reason: "expired" };
  }

  if (!hasRequiredApiScopes(token.scopes, input.requiredScopes)) {
    return { ok: false, reason: "missing_scope" };
  }

  return {
    ok: true,
    tokenId: token.tokenId,
    accessTokenRecordId: token._id,
    ...(token.applicationId === undefined ? {} : { applicationId: token.applicationId }),
    ...(token.dynamicClientId === undefined ? {} : { dynamicClientId: token.dynamicClientId }),
    clientId: token.clientId,
    subjectType: token.subjectType,
    ...(token.userId === undefined ? {} : { userId: token.userId }),
    resource: token.resource,
    scopes: token.scopes,
  };
}

export function oauthAccessTokenValidationEventMetadata(
  result: OAuthAccessTokenValidationResult,
): OAuthAccessTokenValidationEventMetadata {
  if (result.ok) {
    return {
      eventType: "validation_accepted",
      result: "accepted",
      statusCodeClass: "2xx",
    };
  }

  return {
    eventType: "validation_rejected",
    result: result.reason,
    statusCodeClass: "4xx",
  };
}

export function normalizeOAuthRevokeReason(value: string | undefined) {
  const reason = value?.trim().replace(/\s+/g, " ");

  if (!reason) {
    return undefined;
  }

  return reason.slice(0, 240);
}
