import {
  DeveloperOAuthAppResponseSchema,
  DeveloperOAuthAppUpdateRequestSchema,
  normalizeOAuthApplicationDescription,
  normalizeOAuthApplicationName,
  normalizeOAuthOptionalUrl,
  normalizeOAuthRedirectUris,
  normalizeOAuthScopes,
  type OAuthGrantType,
} from "@vrdex/api-contracts";
import { internal } from "@convex-generated-api";
import type { Id } from "../../../../../../../../../convex/_generated/dataModel";

import {
  apiJson,
  publicNotFoundResponse,
} from "@/lib/server/api-v0";
import { evaluateOAuthAppWrite, oauthAppProblem, readOAuthAppWrite } from "@/lib/server/oauth-apps";
import { convexAdminHttpClient } from "@/lib/server/convex-http";

export const dynamic = "force-dynamic";

type RouteContext = {
  params: Promise<{
    clientId: string;
  }>;
};

type OAuthAppUpdate = {
  allowedGrants?: OAuthGrantType[];
  allowedScopes?: ReturnType<typeof normalizeOAuthScopes>;
  description?: string | null;
  displayName?: string;
  docsUrl?: string | null;
  logoUrl?: string | null;
  privacyUrl?: string | null;
  redirectUris?: string[];
  termsUrl?: string | null;
};

function normalizedUpdates(
  data: ReturnType<typeof DeveloperOAuthAppUpdateRequestSchema.parse>,
): OAuthAppUpdate {
  const updates: OAuthAppUpdate = {};
  if ("displayName" in data) {
    updates.displayName = normalizeOAuthApplicationName(data.displayName ?? "");
  }

  if ("description" in data) {
    updates.description =
      data.description === null
        ? null
        : (normalizeOAuthApplicationDescription(data.description) ?? null);
  }

  for (const [field, label] of [
    ["logoUrl", "Logo URL"],
    ["docsUrl", "Docs URL"],
    ["privacyUrl", "Privacy URL"],
    ["termsUrl", "Terms URL"],
  ] as const) {
    if (field in data)
      updates[field] =
        data[field] === null ? null : (normalizeOAuthOptionalUrl(data[field], label) ?? null);
  }

  if ("redirectUris" in data) {
    updates.redirectUris = normalizeOAuthRedirectUris(data.redirectUris ?? []);
  }

  if ("allowedScopes" in data) {
    updates.allowedScopes = normalizeOAuthScopes(data.allowedScopes);
  }

  if ("allowedGrants" in data && data.allowedGrants !== undefined) {
    updates.allowedGrants = data.allowedGrants;
  }
  return updates;
}

export async function PATCH(request: Request, context: RouteContext) {
  const evaluation = await readOAuthAppWrite(request, "update");
  if (!evaluation.ok) return evaluation.response;

  const body = DeveloperOAuthAppUpdateRequestSchema.safeParse(evaluation.rawBody);
  if (!body.success) {
    return oauthAppProblem(
      400,
      "Invalid OAuth app update",
      body.error.issues[0]?.message ?? "The OAuth app update request is invalid.",
    );
  }

  const data = body.data;
  if (Object.keys(data).length === 0) {
    return oauthAppProblem(400, "Invalid OAuth app update", "Send at least one OAuth app field to update.");
  }

  let updates: OAuthAppUpdate;

  try {
    updates = normalizedUpdates(data);
  } catch (error) {
    return oauthAppProblem(
      400,
      "Invalid OAuth app update",
      error instanceof Error ? error.message : "The OAuth app update request is invalid.",
    );
  }

  const { clientId } = await context.params;
  const result = await convexAdminHttpClient().mutation(internal.oauthApps.updateDeveloperApplicationForApiOwner, {
    ownerUserId: evaluation.ownerUserId as Id<"users">,
    clientId,
    ...updates,
  });

  if (!result.ok) {
    if (result.reason === "invalid_update") {
      return oauthAppProblem(400, "Invalid OAuth app update", result.detail);
    }

    return publicNotFoundResponse("OAuth application");
  }

  return apiJson(DeveloperOAuthAppResponseSchema, { application: result.application });
}

export async function DELETE(request: Request, context: RouteContext) {
  const evaluation = await evaluateOAuthAppWrite(request);
  if (!evaluation.ok) {
    return evaluation.response;
  }

  const { clientId } = await context.params;
  const result = await convexAdminHttpClient().mutation(
    internal.oauthApps.revokeDeveloperApplicationForApiOwner,
    {
      ownerUserId: evaluation.ownerUserId as Id<"users">,
      clientId,
    },
  );

  if (!result.ok) {
    return publicNotFoundResponse("OAuth application");
  }

  return apiJson(DeveloperOAuthAppResponseSchema, { application: result.application });
}
