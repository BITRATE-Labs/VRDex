import { PublicEventsResponseSchema } from "@vrdex/api-contracts";
import { api } from "@convex-generated-api";
import { publicEventsListRequest } from "@/lib/server/api-public-directory";
import { apiJson } from "@/lib/server/api-v0";
import { convexHttpClient } from "@/lib/server/convex-http";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const list = await publicEventsListRequest(request);
  if (!list.ok) return list.response;

  const { limit } = list;
  const events = await convexHttpClient().query(api.events.listPublicUpcoming, { now: Date.now(), limit });

  return apiJson(PublicEventsResponseSchema, {
    events,
  });
}
