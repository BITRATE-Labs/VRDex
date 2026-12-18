import { publicWorldResponse, type SlugRouteContext } from "@/lib/server/api-public-directory";

export const dynamic = "force-dynamic";

export async function GET(request: Request, context: SlugRouteContext) {
  return publicWorldResponse(request, context, "events");
}
