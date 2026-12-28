export const selectaRoomIdPattern = /^[a-f0-9]{64}$/;

// Selecta 0.8.0, src/room-link.ts publicCode. The first 40 bits fit exactly
// in a JS number. Different full IDs can produce the same six characters.
export function selectaRoomCode(id: unknown) {
  if (typeof id !== "string" || !selectaRoomIdPattern.test(id)) return null;
  return (Number.parseInt(id.slice(0, 10), 16) % 36 ** 6).toString(36).toUpperCase().padStart(6, "0");
}
