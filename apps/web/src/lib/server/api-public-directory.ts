import {
  parsePublicEventsListQueryParams,
  PublicProfileAssetsResponseSchema,
  PublicProfileLogosResponseSchema,
  PublicWorldEventsResponseSchema,
  PublicWorldSchema,
} from "@vrdex/api-contracts";
import { api } from "@convex-generated-api";
import {
  apiJson,
  publicNotFoundResponse,
  rejectBearerTokenQuery,
  rejectInvalidOrRateLimitedPublicApiRequest,
} from "@/lib/server/api-v0";
import { convexHttpClient } from "@/lib/server/convex-http";

export type SlugRouteContext = { params: Promise<{ slug: string }> };

// Query credentials must be rejected before optional authentication or quota accounting.
export async function publicReadRejection(request: Request) {
  return rejectBearerTokenQuery(request) ?? rejectInvalidOrRateLimitedPublicApiRequest(request);
}

export async function publicEventsListRequest(request: Request, fallback?: number) {
  const rejected = await publicReadRejection(request);
  if (rejected !== null) return { ok: false as const, response: rejected };

  const { limit } = parsePublicEventsListQueryParams(new URL(request.url).searchParams, fallback);
  return { ok: true as const, limit };
}

export async function publicWorldResponse(
  request: Request,
  context: SlugRouteContext,
  view: "world" | "events",
) {
  const rejected = await publicReadRejection(request);
  if (rejected !== null) return rejected;

  const { slug } = await context.params;
  const client = convexHttpClient();
  const input = { slug, now: Date.now() };
  if (view === "events") {
    const events = await client.query(api.worlds.getPublicEventsBySlug, input);
    return events === null ? publicNotFoundResponse("World") : apiJson(PublicWorldEventsResponseSchema, events);
  }

  const world = await client.query(api.worlds.getPublicBySlug, input);
  return world === null ? publicNotFoundResponse("World") : apiJson(PublicWorldSchema, world);
}

export async function publicMediaKitResponse(
  request: Request,
  context: SlugRouteContext,
  view: "assets" | "logos",
) {
  const rejected = await publicReadRejection(request);
  if (rejected !== null) return rejected;

  const { slug } = await context.params;
  const result = await convexHttpClient().query(api.profileAssets.listPublicBySlug, { slug });
  if (result === null) return publicNotFoundResponse("Profile");

  const profile = {
    profileType: result.profileType,
    slug: result.slug,
    displayName: result.displayName,
  };
  const { mediaKit } = result;
  if (view === "logos") {
    return apiJson(PublicProfileLogosResponseSchema, {
      ...profile,
      primaryLogo: mediaKit.primaryLogo,
      additionalLogos: mediaKit.additionalLogos,
      logos: mediaKit.logos,
      logoZipUrl: mediaKit.logoZipUrl,
    });
  }

  return apiJson(PublicProfileAssetsResponseSchema, { ...profile, assets: mediaKit.assets, mediaKit });
}
