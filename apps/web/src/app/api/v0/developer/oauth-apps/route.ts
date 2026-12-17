import {
  DeveloperOAuthAppCreateRequestSchema,
  DeveloperOAuthAppCreateResponseSchema,
  DeveloperOAuthAppsResponseSchema,
  normalizeOAuthApplicationDescription,
  normalizeOAuthApplicationName,
  normalizeOAuthClientType,
  normalizeOAuthGrantTypes,
  normalizeOAuthOptionalUrl,
  normalizeOAuthRedirectUris,
  normalizeOAuthScopes,
  parseDeveloperCredentialListQueryParams,
} from "@vrdex/api-contracts";
import { internal } from "@convex-generated-api";
import type { Id } from "../../../../../../../../convex/_generated/dataModel";

import {
  apiJson,
  rejectBearerTokenQuery,
} from "@/lib/server/api-v0";
import { evaluateDeveloperReadRequest } from "@/lib/server/api-developer-read";
import {
  createOAuthAppCredentials,
  readOAuthAppWrite,
  oauthAppCreationProblem,
  oauthAppProblem,
} from "@/lib/server/oauth-apps";
import { convexAdminHttpClient } from "@/lib/server/convex-http";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const rejected = rejectBearerTokenQuery(request);
  if (rejected !== null) {
    return rejected;
  }

  const evaluation = await evaluateDeveloperReadRequest(request);
  if (!evaluation.ok) {
    return evaluation.response;
  }

  const url = new URL(request.url);
  const { includeRevoked, limit } = parseDeveloperCredentialListQueryParams(url.searchParams);
  const applications = await convexAdminHttpClient().query(
    internal.oauthApps.listDeveloperApplicationsForApiOwner,
    {
      ownerUserId: evaluation.ownerUserId as Id<"users">,
      includeRevoked,
      limit,
    },
  );

  return apiJson(DeveloperOAuthAppsResponseSchema, { applications });
}

function parseCreateInput(rawBody: unknown) {
  const body = DeveloperOAuthAppCreateRequestSchema.safeParse(rawBody);
  if (!body.success) {
    return oauthAppProblem(
      400,
      "Invalid OAuth app request",
      body.error.issues[0]?.message ?? "The OAuth app request is invalid.",
    );
  }
  const { data } = body;
  try {
    const clientType = normalizeOAuthClientType(data.clientType ?? "public");
    const displayName = normalizeOAuthApplicationName(data.displayName);
    const description = normalizeOAuthApplicationDescription(data.description);
    const logoUrl = normalizeOAuthOptionalUrl(data.logoUrl, "Logo URL");
    const docsUrl = normalizeOAuthOptionalUrl(data.docsUrl, "Docs URL");
    const privacyUrl = normalizeOAuthOptionalUrl(data.privacyUrl, "Privacy URL");
    const termsUrl = normalizeOAuthOptionalUrl(data.termsUrl, "Terms URL");
    const redirectUris = normalizeOAuthRedirectUris(data.redirectUris);
    const allowedScopes = normalizeOAuthScopes(data.allowedScopes);
    const allowedGrants = normalizeOAuthGrantTypes(data.allowedGrants, clientType);
    return {
      clientType,
      displayName,
      redirectUris,
      allowedGrants,
      allowedScopes,
      ...(description === undefined ? {} : { description }),
      ...(logoUrl === undefined ? {} : { logoUrl }),
      ...(docsUrl === undefined ? {} : { docsUrl }),
      ...(privacyUrl === undefined ? {} : { privacyUrl }),
      ...(termsUrl === undefined ? {} : { termsUrl }),
      ...(data.ownerCommunitySlug === undefined
        ? {}
        : { ownerCommunitySlug: data.ownerCommunitySlug }),
    };
  } catch (error) {
    return oauthAppProblem(
      400,
      "Invalid OAuth app request",
      error instanceof Error ? error.message : "The OAuth app request is invalid.",
    );
  }
}

export async function POST(request: Request) {
  const evaluation = await readOAuthAppWrite(request, "create");
  if (!evaluation.ok) return evaluation.response;

  const normalized = parseCreateInput(evaluation.rawBody);
  if (normalized instanceof Response) return normalized;

  const credentials = await createOAuthAppCredentials(normalized.clientType);
  if (credentials instanceof Response) return credentials;

  let application: unknown;

  try {
    application = await convexAdminHttpClient().mutation(internal.oauthApps.createDeveloperApplicationForApiOwner, {
      ownerUserId: evaluation.ownerUserId as Id<"users">,
      clientId: credentials.clientId,
      ...normalized,
      ...credentials.verifierFields,
    });
  } catch (error) {
    return oauthAppCreationProblem(error);
  }

  const response = apiJson(DeveloperOAuthAppCreateResponseSchema, {
    application,
    ...credentials.secretFields,
  });

  response.headers.set("cache-control", "private, no-store");

  return response;
}
