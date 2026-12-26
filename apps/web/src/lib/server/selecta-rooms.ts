import type { FunctionReturnType } from "convex/server";
import { internal } from "../../../../../convex/_generated/api";
import { publicRooms, type ListedRoom } from "../../../../../convex/_selecta";
import { optionalConvexAdminHttpClient } from "./convex-http";

type Targets = FunctionReturnType<typeof internal.eventSetRooms.linked>;
type Lookup = (publicIds: string[]) => Promise<Targets>;
type DisplayRoom = Pick<ListedRoom, "id" | "code" | "listeners">;
type Listing = DisplayRoom & Pick<Targets[number], "ref" | "setId"> & { expiresAt: number };
export type RoomStatus = Pick<Listing, "ref" | "setId" | "id" | "listeners" | "expiresAt">;

// Keys can come from anonymous requests. Bound both retained entries and timers.
function sharedReads<T>(capacity: number) {
  const entries = new Map<string, { started: number; value: Promise<T> }>();
  return (key: string, load: () => Promise<T>) => {
    const started = Date.now();
    const prior = entries.get(key);
    if (prior && started >= prior.started && started - prior.started < 4_000) return prior;
    const entry = { started, value: load() };
    if (prior || entries.size < capacity) {
      entries.set(key, entry);
      setTimeout(() => { if (entries.get(key) === entry) entries.delete(key); }, 4_000).unref();
    }
    return entry;
  };
}

async function displayRooms(): Promise<DisplayRoom[]> {
  // Display is optional. Exclude operator text before sharing the directory.
  const rooms = await publicRooms(800);
  return rooms?.map(({ id, code, listeners }) => ({ id, code, listeners })) ?? [];
}

export function createListingReader() {
  const directory = sharedReads<DisplayRoom[]>(1);
  const preflight = sharedReads<string[]>(128);
  return async (slug: string, lookup: Lookup, hints?: string[]): Promise<Listing[]> => {
    // A cached hint can skip work but never authorize display. The public set
    // routes already have fresh hints and bypass this website-only preflight.
    const refs = hints ?? await preflight(slug, async () => (await lookup([])).map(link => link.ref)).value;
    if (!refs.length) return [];
    const { started, value } = directory("public", displayRooms);
    const listed = await value;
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
    return await readListings(slug, publicIds => server.query(internal.eventSetRooms.linked, { slug, publicIds }), refs);
  } catch {
    return [];
  }
}
