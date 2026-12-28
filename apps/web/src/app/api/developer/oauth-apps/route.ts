import { convexAuthToken } from "@/lib/server/auth";
import { api } from "@convex-generated-api";
import {
  normalizeOAuthApplicationDescription,
  normalizeOAuthApplicationName,
  normalizeOAuthClientType,
  normalizeOAuthGrantTypes,
  normalizeOAuthOptionalUrl,
  normalizeOAuthRedirectUris,
  normalizeOAuthScopes,
} from "@vrdex/api-contracts";

import {
  createOAuthAppCredentials,
  oauthAppCreationProblem,
  oauthAppProblem,
} from "@/lib/server/oauth-apps";

import { convexHttpClient } from "@/lib/server/convex-http";
import {
  unauthenticatedResponse,
  isUnauthenticatedError,
} from "@/lib/server/auth";

export const dynamic = "force-dynamic";

function requestBodyValue(body: unknown) {
  return body !== null && typeof body === "object" ? (body as Record<string, unknown>) : {};
}

function stringList(value: unknown) {
  return Array.isArray(value) ? value.map(String) : [];
}

function optionalString(value: unknown) {
  return typeof value === "string" ? value : undefined;
}

function normalizeCreateInput(data: Record<string, unknown>) {
  const clientType = normalizeOAuthClientType(String(data.clientType ?? "public"));
  const displayName = normalizeOAuthApplicationName(String(data.displayName ?? ""));
  const description = normalizeOAuthApplicationDescription(optionalString(data.description));
  const docsUrl = normalizeOAuthOptionalUrl(optionalString(data.docsUrl), "Docs URL");
  const privacyUrl = normalizeOAuthOptionalUrl(optionalString(data.privacyUrl), "Privacy URL");
  const ownerCommunitySlug = optionalString(data.ownerCommunitySlug);
  const redirectUris = normalizeOAuthRedirectUris(stringList(data.redirectUris));
  const allowedScopes = normalizeOAuthScopes(stringList(data.allowedScopes));
  const allowedGrants = normalizeOAuthGrantTypes(stringList(data.allowedGrants), clientType);
  return {
    clientType,
    displayName,
    redirectUris,
    allowedGrants,
    allowedScopes,
    ...(description === undefined ? {} : { description }),
    ...(docsUrl === undefined ? {} : { docsUrl }),
    ...(privacyUrl === undefined ? {} : { privacyUrl }),
    ...(ownerCommunitySlug === undefined ? {} : { ownerCommunitySlug }),
  };
}

export async function POST(request: Request) {
  const authToken = await convexAuthToken();

  if (authToken === undefined) {
    return oauthAppProblem(401, "Sign in required", "A signed-in VRDex account is required to create OAuth apps.");
  }

  let body: Record<string, unknown>;

  try {
    body = requestBodyValue(await request.json());
  } catch {
    return oauthAppProblem(400, "Invalid JSON", "Send a JSON object when creating an OAuth app.");
  }

  let normalized: ReturnType<typeof normalizeCreateInput>;

  try {
    normalized = normalizeCreateInput(body);
  } catch (error) {
    return oauthAppProblem(
      400,
      "Invalid OAuth app request",
      error instanceof Error ? error.message : "The OAuth app request is invalid.",
    );
  }

  const credentials = await createOAuthAppCredentials(normalized.clientType);
  if (credentials instanceof Response) return credentials;

  const convex = convexHttpClient();

  convex.setAuth(authToken);

  let application: unknown;

  try {
    application = await convex.mutation(api.oauthApps.createPersonalApplication, {
      clientId: credentials.clientId,
      ...normalized,
      ...credentials.verifierFields,
    });
  } catch (error) {
    if (isUnauthenticatedError(error)) return unauthenticatedResponse("/developers/apps");
    return oauthAppCreationProblem(error);
  }

  return Response.json(
    {
      application,
      ...credentials.secretFields,
    },
    {
      headers: {
        "cache-control": "private, no-store",
      },
    },
  );
}
