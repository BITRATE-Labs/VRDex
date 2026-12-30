import { api } from "@convex-generated-api";

import {
  prepareDeveloperToken,
  tokenCreationFailure,
  tokenProblem,
} from "@/lib/server/api-token-creation";
import { convexHttpClient } from "@/lib/server/convex-http";
import {
  convexAuthToken,
  unauthenticatedResponse,
  isUnauthenticatedError,
} from "@/lib/server/auth";

export const dynamic = "force-dynamic";

function requestBodyValue(body: unknown) {
  return body !== null && typeof body === "object" ? (body as Record<string, unknown>) : {};
}

export async function POST(request: Request) {
  const authToken = await convexAuthToken();

  if (authToken === undefined) {
    return tokenProblem(401, "Sign in required", "A signed-in VRDex account is required to create API tokens.");
  }

  let body: Record<string, unknown>;

  try {
    body = requestBodyValue(await request.json());
  } catch {
    return tokenProblem(400, "Invalid JSON", "Send a JSON object when creating an API token.");
  }

  if (Array.isArray(body.scopes) && body.scopes.includes("wardrobe:sync")) {
    if (body.scopes.length !== 1 || request.headers.get("origin") !== new URL(request.url).origin
        || request.headers.get("content-type")?.split(";")[0] !== "application/json") {
      return tokenProblem(403, "Wardrobe sync", "Open Wardrobe on this account to connect.");
    }
  }
  const token = await prepareDeveloperToken(body);
  if (!token.ok) {
    return token.response;
  }

  const convex = convexHttpClient();

  convex.setAuth(authToken);

  try {
    const savedToken = await convex.mutation(api.apiTokens.createPersonalToken, token.fields);

    return Response.json(
      {
        token: savedToken,
        tokenValue: token.tokenValue,
      },
      {
        headers: {
          "cache-control": "private, no-store",
        },
      },
    );
  } catch (error) {
    if (isUnauthenticatedError(error)) {
      return unauthenticatedResponse("/developers/tokens");
    }
    return tokenCreationFailure(error);
  }
}
