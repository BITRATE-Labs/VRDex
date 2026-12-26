import { rejectBearerTokenQuery, rejectInvalidOrRateLimitedPublicApiRequest } from "@/lib/server/api-v0";
import { liveSetRooms, type RoomStatus } from "@/lib/server/selecta-rooms";
import { validateEventSlug } from "../../../../../../../../convex/_eventSlugs";

export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ slug: string }> }) {
  const rejected = rejectBearerTokenQuery(request) ?? await rejectInvalidOrRateLimitedPublicApiRequest(request);
  if (rejected) {
    rejected.headers.set("Cache-Control", "no-store");
    return rejected;
  }
  const validation = validateEventSlug((await context.params).slug);
  const rooms = validation.ok ? await liveSetRooms(validation.slug) : [];
  const status: RoomStatus[] = rooms.map(({ ref, setId, name, listeners, expiresAt }) =>
    ({ ref, setId, name, listeners, expiresAt }));
  return Response.json(status, { headers: { "Cache-Control": "no-store" } });
}
