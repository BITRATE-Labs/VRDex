import { PublicEventsResponseSchema } from "@vrdex/api-contracts";
import { api } from "@convex-generated-api";
import { publicReadRejection, type SlugRouteContext } from "@/lib/server/api-public-directory";
import { apiJson, publicNotFoundResponse } from "@/lib/server/api-v0";
import { convexHttpClient } from "@/lib/server/convex-http";

export const dynamic = "force-dynamic";

export async function GET(request: Request, context: SlugRouteContext) {
  const rejected = await publicReadRejection(request);
  if (rejected !== null) return rejected;

  const { slug } = await context.params;
  const profile = await convexHttpClient().query(api.profiles.getPublicBySlug, {
    slug,
    profileType: "person",
    now: Date.now(),
  });

  if (profile === null) {
    return publicNotFoundResponse("Person profile");
  }

  return apiJson(PublicEventsResponseSchema, { events: profile.upcomingEvents });
}
