import { parsePublicActiveWorldsQueryParams, PublicActiveWorldsResponseSchema } from "@vrdex/api-contracts";
import { api } from "@convex-generated-api";
import { publicReadRejection } from "@/lib/server/api-public-directory";
import { apiJson } from "@/lib/server/api-v0";
import { convexHttpClient } from "@/lib/server/convex-http";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const rejected = await publicReadRejection(request);
  if (rejected !== null) return rejected;

  const url = new URL(request.url);
  const { limit } = parsePublicActiveWorldsQueryParams(url.searchParams);
  const worlds = await convexHttpClient().query(api.worlds.listHomeActiveWorlds, { now: Date.now(), limit });

  return apiJson(PublicActiveWorldsResponseSchema, { worlds });
}
