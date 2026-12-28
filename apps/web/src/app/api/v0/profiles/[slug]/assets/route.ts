import { publicMediaKitResponse, type SlugRouteContext } from "@/lib/server/api-public-directory";

export const dynamic = "force-dynamic";

export async function GET(request: Request, context: SlugRouteContext) {
  return publicMediaKitResponse(request, context, "assets");
}
