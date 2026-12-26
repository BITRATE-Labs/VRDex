import { boundedFetch } from "./_boundedFetch";

const directory = "https://selecta-rooms.basicbit.net/v1/rooms";
const idPattern = /^[a-f0-9]{64}$/;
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
  if (typeof room !== "string" || !idPattern.test(room) || !validLabel(name, 40) || !name || !validLabel(dj, 28) ||
    typeof listeners !== "number" || !Number.isInteger(listeners) || listeners < 0 || listeners > 999) return null;
  return { id: room, code: room.slice(0, 6).toUpperCase(), name, dj, listeners };
}

export async function publicRooms(): Promise<ListedRoom[]> {
  try {
    const { ok, body } = await boundedFetch(directory, { redirect: "error", cache: "no-store" }, 2500);
    if (!ok || !body || typeof body !== "object" || !("rooms" in body)) return [];
    const { rooms } = body;
    if (!Array.isArray(rooms) || rooms.length > 100) return [];
    const entries = rooms.map(listed);
    // A malformed entry could hide a second match for a short code.
    if (!entries.every(room => room !== null)) return [];
    return entries.filter(room => entries.filter(other => other.code === room.code).length === 1);
  } catch {
    return [];
  }
}
