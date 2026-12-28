import { PublicEventsResponseSchema } from "@vrdex/api-contracts";
import { api } from "@convex-generated-api";
import { publicEventsListRequest, type SlugRouteContext } from "@/lib/server/api-public-directory";
import { apiJson, publicNotFoundResponse } from "@/lib/server/api-v0";
import { convexHttpClient } from "@/lib/server/convex-http";

export const dynamic = "force-dynamic";

export async function GET(request: Request, context: SlugRouteContext) {
  const list = await publicEventsListRequest(request, 6);
  if (!list.ok) return list.response;

  const { limit } = list;
  const { slug } = await context.params;
  const now = Date.now();
  const profile = await convexHttpClient().query(api.profiles.getPublicBySlug, {
    slug,
    profileType: "community",
    now,
    includeTelemetry: false,
  });

  if (profile === null) {
    return publicNotFoundResponse("Community profile");
  }

  const events = await convexHttpClient().query(api.events.listHostedByCommunitySlug, {
    communitySlug: slug,
    now,
    limit,
  });

  return apiJson(PublicEventsResponseSchema, { events });
}
