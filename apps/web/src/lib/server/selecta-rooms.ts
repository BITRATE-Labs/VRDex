import type { FunctionReturnType } from "convex/server";
import { internal } from "../../../../../convex/_generated/api";
import { publicRooms, type ListedRoom } from "../../../../../convex/_selecta";
import { optionalConvexAdminHttpClient } from "./convex-http";

type Targets = FunctionReturnType<typeof internal.eventSetRooms.linked>;
type Lookup = (publicIds: string[]) => Promise<Targets>;
type DisplayRoom = Pick<ListedRoom, "id" | "code" | "listeners">;
type Listing = DisplayRoom & Pick<Targets[number], "ref" | "setId"> & { expiresAt: number };
export type RoomStatus = Pick<Listing, "ref" | "setId" | "listeners" | "expiresAt">;

// Share the sanitized directory for four seconds in this web process. Never
// cache authorization, keep the raw response or reuse an expired success.
export function createListingReader() {
  let pending: { started: number; rooms: Promise<DisplayRoom[]> } | undefined;
  function directory() {
    const started = Date.now();
    if (pending && started >= pending.started && started - pending.started < 4_000) return pending;
    // Display is optional. A slow directory must not hold up the public set API.
    // Room operators may rename their rooms at any time. Keep their text out of public rows.
    const rooms = publicRooms(800).then(result => result?.map(({ id, code, listeners }) => ({ id, code, listeners })) ?? []);
    const request = { started, rooms };
    pending = request;
    setTimeout(() => { if (pending === request) pending = undefined; }, 4_000).unref();
    return request;
  }
  return async (lookup: Lookup, hints?: string[]): Promise<Listing[]> => {
    const refs = hints ?? (await lookup([])).map(link => link.ref);
    if (!refs.length) return [];
    const { started, rooms } = directory();
    const listed = await rooms;
    if (!listed.length) return [];
    // Recheck the slot, grant and exact attachment after the network read.
    const links = await lookup(listed.map(room => room.id));
    const result: Listing[] = [];
    for (const { ref, setId, index, endAt } of links) {
      const room = listed[index];
      const expiresAt = Math.min(endAt, started + 15_000);
      if (room && refs.includes(ref) && expiresAt > Date.now()) result.push({ ...room, ref, setId, expiresAt });
    }
    return result;
  };
}

const readListings = createListingReader();
export async function liveSetRooms(slug: string, refs?: string[]) {
  try {
    const server = optionalConvexAdminHttpClient();
    if (!server) return [];
    return await readListings(publicIds => server.query(internal.eventSetRooms.linked, { slug, publicIds }), refs);
  } catch {
    return [];
  }
}
