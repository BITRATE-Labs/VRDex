import { v } from "convex/values";

import { apiRouteClasses, type ApiRouteClass, type ApiScope } from "../packages/api-contracts/src/auth";
import { timingSafeEqualString } from "../packages/api-contracts/src/tokens";
import type { Id } from "./_generated/dataModel";

export type { ApiRouteClass, ApiScope };
export { timingSafeEqualString };
export {
  normalizeApiTokenExpiry,
  normalizeApiTokenLabel,
  normalizeApiTokenScopes,
} from "../packages/api-contracts/src/tokens";

export const apiTokenHashVersion = "sha256-pepper-v1";

export const apiScopeValidator = v.union(
  v.literal("public:read"),
  v.literal("profile:read"),
  v.literal("profile:write"),
  v.literal("community:read"),
  v.literal("community:write"),
  v.literal("profile:contribute"),
  v.literal("events:read"),
  v.literal("events:write"),
  v.literal("events:contribute"),
  v.literal("assets:read"),
  v.literal("assets:write"),
  v.literal("assets:contribute"),
  v.literal("assets:review:read"),
  v.literal("assets:review:write"),
  v.literal("assets:publish"),
  v.literal("developer:read"),
  v.literal("developer:write"),
  v.literal("mcp:read"),
  v.literal("mcp:write"),
  v.literal("time:parse"),
  v.literal("wardrobe:sync"),
);

export const apiRouteClassValidator = v.union(
  v.literal("anonymous_public_read"),
  v.literal("profile_asset_file"),
  v.literal("authenticated_public_read"),
  v.literal("developer_credential_management"),
  v.literal("oauth_authorize"),
  v.literal("oauth_token"),
  v.literal("oauth_dynamic_client_registration"),
  v.literal("asset_upload_intent"),
  v.literal("public_write"),
  v.literal("anonymous_mcp_public_read"),
  v.literal("authenticated_mcp"),
  v.literal("authenticated_mcp_write"),
  v.literal("time_parse"),
);

export const apiTokenOwnerKindValidator = v.union(v.literal("user"), v.literal("community"));
export const apiTokenStatusValidator = v.union(v.literal("active"), v.literal("revoked"));
export const apiTokenTrustTierValidator = v.union(v.literal("personal"), v.literal("trusted_partner"));
export const apiTokenEventTypeValidator = v.union(
  v.literal("created"),
  v.literal("validation_accepted"),
  v.literal("validation_rejected"),
  v.literal("revoked"),
);
export const apiTokenValidationResultValidator = v.union(
  v.literal("accepted"),
  v.literal("not_found"),
  v.literal("revoked"),
  v.literal("expired"),
  v.literal("missing_scope"),
);
export const apiStatusCodeClassValidator = v.union(
  v.literal("2xx"),
  v.literal("3xx"),
  v.literal("4xx"),
  v.literal("5xx"),
);

export const apiRouteClassValues: ApiRouteClass[] = [...apiRouteClasses];

export type ApiTokenValidationResult =
  | {
      ok: true;
      tokenId: Id<"apiTokens">;
      ownerKind: "user" | "community";
      ownerUserId: Id<"users">;
      ownerCommunityProfileId?: Id<"profiles">;
      trustTier: "personal" | "trusted_partner";
      scopes: ApiScope[];
    }
  | {
      ok: false;
      reason: "not_found" | "revoked" | "expired" | "missing_scope";
    };

export type ApiTokenValidationEventMetadata = {
  eventType: "validation_accepted" | "validation_rejected";
  result: "accepted" | "not_found" | "revoked" | "expired" | "missing_scope";
  statusCodeClass: "2xx" | "4xx";
};

const tokenPrefixPattern = /^vrdx_[0-9a-f]{24}$/;
const verifierHashPattern = /^[0-9a-f]{64}$/;

export function normalizeApiTokenPrefix(value: string) {
  const tokenPrefix = value.trim();

  if (!tokenPrefixPattern.test(tokenPrefix)) {
    throw new Error("API token prefix must use the vrdx_<24 hex> format.");
  }

  return tokenPrefix;
}

export function normalizeApiTokenVerifierHash(value: string) {
  const verifierHash = value.trim();

  if (!verifierHashPattern.test(verifierHash)) {
    throw new Error("API token verifier hash must be a 64-character lowercase hex digest.");
  }

  return verifierHash;
}

export function normalizeApiTokenRevokeReason(value: string | undefined) {
  const reason = value?.trim().replace(/\s+/g, " ");

  if (!reason) {
    return undefined;
  }

  return reason.slice(0, 240);
}

export function hasRequiredApiScopes(grantedScopes: readonly ApiScope[], requiredScopes: readonly ApiScope[]) {
  const granted = new Set(grantedScopes);

  return requiredScopes.every((scope) => granted.has(scope));
}

export function tokenAccessProblem(
  token: { status: "active" | "revoked"; scopes: readonly ApiScope[] },
  request: { requiredScopes: readonly ApiScope[]; now?: number },
  expiresAt: number | undefined,
): "revoked" | "expired" | "missing_scope" | null {
  if (token.status === "revoked") return "revoked";
  if (expiresAt !== undefined && expiresAt <= (request.now ?? Date.now())) return "expired";
  if (!hasRequiredApiScopes(token.scopes, request.requiredScopes)) return "missing_scope";
  return null;
}

// An abandoned browser window cannot clean up a pairing. Limit the first
// authenticated request on the server. Keep any owner-specified expiry.
export function effectiveApiTokenExpiry(token: {
  scopes: readonly ApiScope[];
  createdAt: number;
  lastUsedAt?: number;
  expiresAt?: number;
}) {
  if (token.lastUsedAt !== undefined || !token.scopes.includes("wardrobe:sync")) return token.expiresAt;
  const firstUseBy = token.createdAt + 180_000;
  return Math.min(token.expiresAt ?? firstUseBy, firstUseBy);
}

export function validateApiTokenRecord(
  token: {
    _id: Id<"apiTokens">;
    verifierHash: string;
    ownerKind: "user" | "community";
    ownerUserId: Id<"users">;
    ownerCommunityProfileId?: Id<"profiles">;
    scopes: ApiScope[];
    status: "active" | "revoked";
    createdAt: number;
    lastUsedAt?: number;
    expiresAt?: number;
    trustTier: "personal" | "trusted_partner";
  } | null,
  input: {
    verifierHash: string;
    requiredScopes: ApiScope[];
    now?: number;
  },
): ApiTokenValidationResult {
  if (token === null || !timingSafeEqualString(token.verifierHash, input.verifierHash)) {
    return { ok: false, reason: "not_found" };
  }

  const reason = tokenAccessProblem(token, input, effectiveApiTokenExpiry(token));
  if (reason) return { ok: false, reason };

  return {
    ok: true,
    tokenId: token._id,
    ownerKind: token.ownerKind,
    ownerUserId: token.ownerUserId,
    ...(token.ownerCommunityProfileId !== undefined ? { ownerCommunityProfileId: token.ownerCommunityProfileId } : {}),
    trustTier: token.trustTier,
    scopes: token.scopes,
  };
}

export function apiTokenValidationEventMetadata(result: ApiTokenValidationResult): ApiTokenValidationEventMetadata {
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

export const personalCredentialListArgs = {
  includeRevoked: v.optional(v.boolean()),
  limit: v.optional(v.number()),
};

export function credentialListLimit(value: number | undefined) {
  if (value === undefined || !Number.isFinite(value)) return 50;
  return Math.max(1, Math.min(Math.floor(value), 100));
}
