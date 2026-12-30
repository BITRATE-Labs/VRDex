import {
  DeveloperTokenCreateRequestSchema,
  DeveloperTokenCreateResponseSchema,
  DeveloperTokensResponseSchema,
} from "@vrdex/api-contracts";
import { internal } from "@convex-generated-api";
import type { Id } from "../../../../../../../../convex/_generated/dataModel";

import { apiJson, rejectBearerTokenQuery } from "@/lib/server/api-v0";
import {
  canCreatePersonalApiToken,
  evaluateDeveloperListRequest,
  evaluateDeveloperWriteRequest,
} from "@/lib/server/api-developer-read";
import {
  prepareDeveloperToken,
  tokenCreationFailure,
  tokenProblem,
} from "@/lib/server/api-token-creation";
import { convexAdminHttpClient } from "@/lib/server/convex-http";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const list = await evaluateDeveloperListRequest(request);
  if (!list.ok) return list.response;

  const tokens = await convexAdminHttpClient().query(
    internal.apiTokens.listDeveloperTokensForApiOwner,
    list.args,
  );
  return apiJson(DeveloperTokensResponseSchema, { tokens });
}

export async function POST(request: Request) {
  const rejected = rejectBearerTokenQuery(request);
  if (rejected !== null) {
    return rejected;
  }

  const evaluation = await evaluateDeveloperWriteRequest(request);
  if (!evaluation.ok) {
    return evaluation.response;
  }

  if (!canCreatePersonalApiToken(evaluation.context.credential)) {
    return tokenProblem(
      403,
      "Personal API token creation requires a personal API token",
      "User-delegated OAuth access tokens cannot create persistent personal API tokens.",
    );
  }

  let rawBody: unknown;

  try {
    rawBody = await request.json();
  } catch {
    return tokenProblem(400, "Invalid JSON", "Send a JSON object when creating an API token.");
  }

  const body = DeveloperTokenCreateRequestSchema.safeParse(rawBody);
  if (!body.success) {
    return tokenProblem(
      400,
      "Invalid API token request",
      body.error.issues[0]?.message ?? "The API token request is invalid.",
    );
  }

  if (body.data.scopes?.includes("wardrobe:sync")) {
    return tokenProblem(403, "Browser session required", "Connect Wardrobe from the account page.");
  }
  const token = await prepareDeveloperToken(body.data);
  if (!token.ok) {
    return token.response;
  }

  try {
    const savedToken = await convexAdminHttpClient().mutation(
      internal.apiTokens.createDeveloperTokenForApiOwner,
      {
        ownerUserId: evaluation.ownerUserId as Id<"users">,
        ...token.fields,
      },
    );

    const response = apiJson(DeveloperTokenCreateResponseSchema, {
      token: savedToken,
      tokenValue: token.tokenValue,
    });

    response.headers.set("cache-control", "private, no-store");
    return response;
  } catch (error) {
    return tokenCreationFailure(error);
  }
}
