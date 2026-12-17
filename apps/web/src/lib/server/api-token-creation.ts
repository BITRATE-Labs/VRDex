import {
  createApiTokenValue,
  hashApiTokenValue,
  normalizeApiTokenLabel,
  normalizeApiTokenScopes,
} from "@vrdex/api-contracts";

import { normalizeDeveloperTokenExpiry } from "./api-developer-read";
import { temporalTokenScopeEligibilityProblem } from "./api-token-errors";
import { apiProblemResponse } from "./api-v0";

export function tokenProblem(status: 400 | 401 | 403 | 500, title: string, detail: string) {
  return apiProblemResponse({ type: "about:blank", title, status, detail });
}

function optionalExpiry(value: unknown) {
  if (value === undefined || value === null || value === "") {
    return undefined;
  }

  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error("Token expiry must be a timestamp in milliseconds.");
  }

  return normalizeDeveloperTokenExpiry(Math.floor(value));
}

function tokenFields(body: Record<string, unknown>) {
  const label = normalizeApiTokenLabel(String(body.label ?? ""));
  const scopes = normalizeApiTokenScopes(Array.isArray(body.scopes) ? body.scopes : undefined);
  const expiresAt = optionalExpiry(body.expiresAt);

  return { label, scopes, ...(expiresAt === undefined ? {} : { expiresAt }) };
}

// Each route authenticates its caller and chooses its own mutation. Only the
// verification fields are stored. The raw value goes in the one-time response.
export async function prepareDeveloperToken(body: Record<string, unknown>) {
  let fields: ReturnType<typeof tokenFields>;

  try {
    fields = tokenFields(body);
  } catch (error) {
    return {
      ok: false,
      response: tokenProblem(
        400,
        "Invalid API token request",
        error instanceof Error ? error.message : "The API token request is invalid.",
      ),
    } as const;
  }

  const { tokenPrefix, tokenValue } = createApiTokenValue();

  try {
    const pepper = process.env.VRDEX_API_TOKEN_PEPPER?.trim();
    if (!pepper) throw new Error("VRDEX_API_TOKEN_PEPPER is required for API token creation.");
    const verifierHash = await hashApiTokenValue(tokenValue, pepper);
    return { ok: true, fields: { ...fields, tokenPrefix, verifierHash }, tokenValue } as const;
  } catch {
    return {
      ok: false,
      response: tokenProblem(
        500,
        "API token creation is unavailable",
        "The server is not configured to create API tokens.",
      ),
    } as const;
  }
}

export function tokenCreationFailure(error: unknown) {
  const eligibility = temporalTokenScopeEligibilityProblem(error);
  if (eligibility !== null) {
    return tokenProblem(403, eligibility.title, eligibility.detail);
  }
  return tokenProblem(
    500,
    "API token creation is unavailable",
    "The server could not create this API token.",
  );
}
