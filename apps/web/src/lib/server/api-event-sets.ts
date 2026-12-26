import { api } from "@convex-generated-api";
import { PublicEventSetSchema, PublicEventSetsSchema, PublicSetRoomSchema, type PublicEventSet } from "@vrdex/api-contracts";
import {
  apiJson, publicDataUnavailableResponse, publicNotFoundResponse,
  rejectBearerTokenQuery, rejectInvalidOrRateLimitedPublicApiRequest,
} from "./api-v0";
import { convexHttpClient } from "./convex-http";

function uncached(response: Response) {
  response.headers.set("Cache-Control", "no-store");
  return response;
}

async function listedRooms(slug: string, refs?: string[]) {
  const rooms = new Map<string, NonNullable<PublicEventSet["set"]["room"]>>();
  if (!refs?.length) return rooms;
  try {
    const result = await convexHttpClient().action(api.eventSetRooms.live, { slug });
    for (const { ref, setId, id, code, expiresAt } of result) {
      const room = PublicSetRoomSchema.safeParse({ id, code });
      if (room.success && refs.includes(ref) && expiresAt > Date.now()) rooms.set(setId, room.data);
    }
  } catch {
    rooms.clear();
  }
  return rooms;
}

export async function publicEventSetsResponse(request: Request, params: { slug: string; setId?: string }) {
  const rejected = rejectBearerTokenQuery(request) ?? await rejectInvalidOrRateLimitedPublicApiRequest(request);
  if (rejected) return uncached(rejected);

  const { slug, setId } = params;
  try {
    if (setId !== undefined) {
      if (!setId || setId.length > 128) return uncached(publicNotFoundResponse("Set"));
      const result = await convexHttpClient().query(api.eventSets.getPublic, { slug, setId });
      if (result?.set.id !== setId) return uncached(publicNotFoundResponse("Set"));
      const { roomRefs, set, ...event } = result;
      const room = (await listedRooms(slug, roomRefs)).get(set.id);
      return uncached(apiJson(PublicEventSetSchema, { ...event, set: { ...set, room } }));
    }

    const result = await convexHttpClient().query(api.eventSets.listPublic, { slug });
    if (!result) return uncached(publicNotFoundResponse("Event"));
    // The observation can expire in transit even when the lineup hasn't changed.
    const { onAir, roomRefs, sets, ...event } = result;
    const rooms = await listedRooms(slug, roomRefs);
    const now = Date.now();
    const current = onAir && onAir.observedAt <= now && now < onAir.expiresAt;
    return uncached(apiJson(PublicEventSetsSchema, {
      ...event, sets: sets.map(set => ({ ...set, room: rooms.get(set.id) })), ...(current ? { onAir } : {}),
    }));
  } catch {
    return uncached(publicDataUnavailableResponse("Set"));
  }
}
