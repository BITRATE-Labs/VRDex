import { selectaRoomCode } from "../packages/api-contracts/src/selecta-room";
import { boundedFetch } from "./_boundedFetch";

// Only the list proves public visibility. Short-code lookup can include unlisted rooms.
const directory = "https://selecta-rooms.basicbit.net/v1/rooms";
// Selecta Rooms/worker.mjs enforces LISTED on admission. Never truncate:
// a later ID could make an earlier six-character label ambiguous.
export const SELECTA_DIRECTORY_LIMIT = 100;
export type ListedRoom = { id: string; code: string; name: string; dj: string; listeners: number };

function validLabel(value: unknown, max: number): value is string {
  return typeof value === "string" && value.trim() === value && [...value].length <= max &&
    /^[\p{L}\p{M}\p{N}\p{P}\p{S} ]*$/u.test(value);
}

// Project an allowlist here, before the directory response crosses any function
// boundary. In particular, the relay's listener capability stays out of VRDex.
function listed(entry: unknown): ListedRoom | null {
  if (!entry || typeof entry !== "object") return null;
  const { room, name, dj, listeners } = entry as Record<string, unknown>;
  const code = selectaRoomCode(room);
  if (typeof room !== "string" || !code || !validLabel(name, 40) || !name || !validLabel(dj, 28) ||
    typeof listeners !== "number" || !Number.isInteger(listeners) || listeners < 0 || listeners > 999) return null;
  return { id: room, code, name, dj, listeners };
}

function publicCode(entry: unknown) {
  const id = entry && typeof entry === "object" && "room" in entry ? entry.room : null;
  return selectaRoomCode(id);
}

// null means the directory could not be checked. An empty array is a successful read.
export async function publicRooms(timeoutMs = 2_500): Promise<ListedRoom[] | null> {
  try {
    const { ok, body } = await boundedFetch(directory, { redirect: "error", cache: "no-store" }, timeoutMs);
    if (!ok || !body || typeof body !== "object" || !("rooms" in body)) return null;
    const { rooms } = body;
    if (!Array.isArray(rooms) || rooms.length > SELECTA_DIRECTORY_LIMIT) return null;
    // A malformed label or count must not hide a code collision, or prevent
    // an unrelated public room from appearing. Never guess between matches.
    const codes = rooms.map(publicCode);
    return rooms.map(listed).filter((room): room is ListedRoom =>
      room !== null && codes.indexOf(room.code) === codes.lastIndexOf(room.code));
  } catch {
    return null;
  }
}
