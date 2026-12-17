import { parseDeveloperCredentialListQueryParams } from "@vrdex/api-contracts";
import type { Id } from "../../../../../convex/_generated/dataModel";

import { evaluateDeveloperCredentialRequest } from "./api-user-authority";
import { rejectBearerTokenQuery, type ApiBearerCredentialContext } from "./api-v0";

export {
  apiUserAuthorityForCredential as developerReadAuthorityForCredential,
  type ApiUserAuthority as DeveloperReadAuthority,
} from "./api-user-authority";

export function canCreatePersonalApiToken(credential: ApiBearerCredentialContext) {
  return credential.kind === "api_token" && credential.ownerKind === "user";
}

export function normalizeDeveloperTokenExpiry(expiresAt: number | undefined, now = Date.now()) {
  if (expiresAt === undefined) {
    return undefined;
  }

  if (!Number.isFinite(expiresAt) || expiresAt <= now) {
    throw new Error("API token expiry must be a future timestamp.");
  }

  return Math.floor(expiresAt);
}

export async function evaluateDeveloperListRequest(request: Request) {
  const rejected = rejectBearerTokenQuery(request);
  if (rejected !== null) {
    return { ok: false, response: rejected } as const;
  }

  const evaluation = await evaluateDeveloperCredentialRequest(request, "developer:read");
  if (!evaluation.ok) {
    return evaluation;
  }

  const { includeRevoked, limit } = parseDeveloperCredentialListQueryParams(new URL(request.url).searchParams);
  return {
    ok: true,
    args: { ownerUserId: evaluation.ownerUserId as Id<"users">, includeRevoked, limit },
  } as const;
}

export async function evaluateDeveloperWriteRequest(request: Request) {
  return await evaluateDeveloperCredentialRequest(request, "developer:write");
}
