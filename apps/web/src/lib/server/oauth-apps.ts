import {
  createOAuthClientId,
  createOAuthClientSecretValue,
  hashOAuthClientSecretValue,
  type OAuthClientType,
} from "@vrdex/api-contracts";
import { apiProblemResponse, rejectBearerTokenQuery } from "./api-v0";
import { evaluateDeveloperWriteRequest } from "./api-developer-read";

export async function evaluateOAuthAppWrite(request: Request) {
  const rejected = rejectBearerTokenQuery(request);
  if (rejected !== null) return { ok: false as const, response: rejected };
  return evaluateDeveloperWriteRequest(request);
}

export async function readOAuthAppWrite(request: Request, operation: "create" | "update") {
  const evaluation = await evaluateOAuthAppWrite(request);
  if (!evaluation.ok) return evaluation;
  try {
    const rawBody: unknown = await request.json();
    return { ok: true as const, ownerUserId: evaluation.ownerUserId, rawBody };
  } catch {
    return {
      ok: false as const,
      response: oauthAppProblem(
        400,
        "Invalid JSON",
        operation === "create"
          ? "Send a JSON object when creating an OAuth app."
          : "Send a JSON object when updating an OAuth app.",
      ),
    };
  }
}

function oauthClientSecretPepper() {
  const pepper = process.env.VRDEX_OAUTH_CLIENT_SECRET_PEPPER?.trim();

  if (!pepper) {
    throw new Error(
      "VRDEX_OAUTH_CLIENT_SECRET_PEPPER is required for OAuth client secret creation.",
    );
  }

  return pepper;
}

export function oauthAppProblem(status: 400 | 401 | 403 | 404 | 500, title: string, detail: string) {
  return apiProblemResponse({
    type: "about:blank",
    title,
    status,
    detail,
  });
}

export function oauthAppCreationProblem(error: unknown) {
  const detail = error instanceof Error ? error.message : "The OAuth app could not be created.";

  if (detail.includes("not found")) {
    return oauthAppProblem(404, "Community profile not found", detail);
  }

  if (detail.includes("permission") || detail.includes("Only the community owner")) {
    return oauthAppProblem(403, "OAuth app owner is not manageable", detail);
  }

  return oauthAppProblem(400, "Invalid OAuth app request", detail);
}

export async function createOAuthAppCredentials(clientType: OAuthClientType) {
  const clientId = createOAuthClientId();
  const clientSecret = clientType === "confidential" ? createOAuthClientSecretValue() : undefined;
  let verifierHash: string | undefined;

  try {
    verifierHash =
      clientSecret === undefined
        ? undefined
        : await hashOAuthClientSecretValue(clientSecret.secretValue, oauthClientSecretPepper());
  } catch {
    return oauthAppProblem(
      500,
      "OAuth app creation is unavailable",
      "The server is not configured to create OAuth client secrets.",
    );
  }
  return {
    clientId,
    verifierFields: {
      ...(clientSecret === undefined ? {} : { clientSecretPrefix: clientSecret.secretPrefix }),
      ...(verifierHash === undefined ? {} : { verifierHash }),
    },
    secretFields: {
      ...(clientSecret === undefined ? {} : { clientSecretValue: clientSecret.secretValue }),
    },
  };
}
