import { api } from "@convex-generated-api";
import { PublicEventSetSchema, PublicEventSetsSchema } from "@vrdex/api-contracts";
import {
  apiJson, publicDataUnavailableResponse, publicNotFoundResponse,
  rejectBearerTokenQuery, rejectInvalidOrRateLimitedPublicApiRequest,
} from "./api-v0";
import { convexHttpClient } from "./convex-http";

function uncached(response: Response) {
  response.headers.set("Cache-Control", "no-store");
  return response;
}

export async function publicEventSetsResponse(request: Request, params: { slug: string; setId?: string }) {
  const rejected = rejectBearerTokenQuery(request) ?? await rejectInvalidOrRateLimitedPublicApiRequest(request);
  if (rejected) return uncached(rejected);

  const { slug, setId } = params;
  try {
    if (setId !== undefined) {
      if (!setId || setId.length > 128) return uncached(publicNotFoundResponse("Set"));
      const result = await convexHttpClient().query(api.eventSets.getPublic, { slug, setId });
      return uncached(result?.set.id === setId ? apiJson(PublicEventSetSchema, result) : publicNotFoundResponse("Set"));
    }

    const result = await convexHttpClient().query(api.eventSets.listPublic, { slug });
    if (!result) return uncached(publicNotFoundResponse("Event"));
    // The observation can expire in transit even when the lineup hasn't changed.
    const { onAir, ...lineup } = result;
    const now = Date.now();
    const current = onAir && onAir.observedAt <= now && now < onAir.expiresAt;
    return uncached(apiJson(PublicEventSetsSchema, current ? result : lineup));
  } catch {
    return uncached(publicDataUnavailableResponse("Set"));
  }
}
