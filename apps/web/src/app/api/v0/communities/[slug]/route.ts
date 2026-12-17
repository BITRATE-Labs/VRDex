import type { SlugRouteContext } from "@/lib/server/api-public-directory";
import { publicProfileReadResponse } from "@/lib/server/api-v0";

export const dynamic = "force-dynamic";

export async function GET(request: Request, context: SlugRouteContext) {
  const { slug } = await context.params;
  return publicProfileReadResponse(request, { slug, profileType: "community" });
}
