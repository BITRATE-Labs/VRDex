import { apiRateLimitResponseHeaders, checkApiRateLimit, clientIpForRequest } from "@/lib/server/api-rate-limit";
import { rejectBearerTokenQuery } from "@/lib/server/api-v0";
import { liveSetRooms, type RoomStatus } from "@/lib/server/selecta-rooms";
import { validateEventSlug } from "../../../../../../../../convex/_eventSlugs";

export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ slug: string }> }) {
  const headers = { "Cache-Control": "no-store" };
  const rejected = rejectBearerTokenQuery(request);
  if (rejected) {
    rejected.headers.set("Cache-Control", "no-store");
    return rejected;
  }
  if (request.headers.has("authorization")) return Response.json([], { status: 400, headers });
  try {
    const ip = clientIpForRequest(request);
    // Without trusted forwarding, every viewer would compete for one polling bucket.
    if (ip === "unknown") return Response.json([], { headers });
    const budget = await checkApiRateLimit({
      identity: { kind: "ip", value: ip }, routeClass: "event_live_display",
    });
    if (!budget.allowed) return Response.json([], { status: 429, headers: { ...headers, ...apiRateLimitResponseHeaders(budget) } });
  } catch {
    return Response.json([], { status: 503, headers });
  }
  const validation = validateEventSlug((await context.params).slug);
  const rooms = validation.ok ? await liveSetRooms(validation.slug) : [];
  // id comes from the current public directory, not the saved attachment.
  const status: RoomStatus[] = rooms.map(({ ref, setId, id, listeners, expiresAt }) =>
    ({ ref, setId, id, listeners, expiresAt }));
  return Response.json(status, { headers });
}
