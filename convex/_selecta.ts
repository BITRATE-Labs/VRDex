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

function publicCode(entry: unknown) {
  const id = entry && typeof entry === "object" && "room" in entry ? entry.room : null;
  return typeof id === "string" && idPattern.test(id) ? id.slice(0, 6).toUpperCase() : null;
}

export async function publicRooms(timeoutMs = 2_500): Promise<ListedRoom[]> {
  try {
    const { ok, body } = await boundedFetch(directory, { redirect: "error", cache: "no-store" }, timeoutMs);
    if (!ok || !body || typeof body !== "object" || !("rooms" in body)) return [];
    const { rooms } = body;
    if (!Array.isArray(rooms) || rooms.length > 100) return [];
    // A malformed label or count must not hide a prefix collision, or prevent
    // an unrelated public room from appearing. Never guess between matches.
    const codes = rooms.map(publicCode);
    return rooms.map(listed).filter((room): room is ListedRoom =>
      room !== null && codes.indexOf(room.code) === codes.lastIndexOf(room.code));
  } catch {
    return [];
  }
}
