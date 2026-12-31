import { inferLineupEnds, joinLineupSlot } from "@vrdex/api-contracts";
import type { PlaybackSlot } from "./event-playback";
export type LineupSlot = PlaybackSlot & { performerId?: string; label?: string };
export function sameLineupSource(a: LineupSlot, b: LineupSlot): boolean {
  return !!a.stream && !!b.stream && a.stream.streamId === b.stream.streamId && a.stream.questUrl === b.stream.questUrl;
}
export function reconcileSlot(previous: LineupSlot, slots: readonly LineupSlot[]): LineupSlot | undefined {
  if (!previous.stream) return undefined;
  const sameSource = (slot: LineupSlot) => sameLineupSource(slot, previous);
  const exact = slots.filter(slot => slot.key === previous.key);
  if (exact.length) return exact.length === 1 && sameSource(exact[0]) ? exact[0] : undefined;
  if (!previous.performerId) return undefined;
  const matches = slots.filter(slot => slot.performerId === previous.performerId && slot.startAt === previous.startAt && sameSource(slot));
  return matches.length === 1 ? matches[0] : undefined;
}
export function followingSlot(current: LineupSlot, slots: readonly LineupSlot[]): LineupSlot | undefined {
  if (current.followingBlocked) return undefined;
  const index = slots.findIndex(slot => slot.key === current.key);
  if (index < 0 || slots.filter(slot => slot.key === current.key).length !== 1) return undefined;
  // Only the current transition matters, including same-start siblings on either side.
  const neighbors = slots.slice(Math.max(0, index - 1), index + 3);
  if (neighbors.some((slot, i) => i > 0 && slot.startAt <= neighbors[i-1].startAt)) return undefined;
  return slots[index + 1];
}
export function nextSlot(current: LineupSlot, slots: readonly LineupSlot[], scheduleNow: number): LineupSlot | undefined {
  const candidate = followingSlot(current, slots);
  const index = slots.findIndex(slot => slot.key === current.key);
  const effectiveEnd = inferLineupEnds(slots)[index + 1]?.endAt ?? slots[index + 2]?.startAt;
  return effectiveEnd !== undefined && scheduleNow >= effectiveEnd ? undefined : candidate;
}

/** A missed set must not pin a browser listener to the old source for the rest of the night. */
export function browserFollowSlot(current: LineupSlot, slots: readonly LineupSlot[], now: number) {
  const next = nextSlot(current, slots, now);
  if (next) return next;

  const from = slots.findIndex(slot => slot.key === current.key);
  if (from < 0 || !slots[from + 2] || now < slots[from + 2].startAt) return;
  const live = joinLineupSlot(slots, now);
  if (!live?.stream) return;
  const to = slots.findIndex(slot => slot.key === live.key);
  if (to <= from + 1) return;

  // Rejoin only a unique, active DJ across ordered, linked rows. Never cue
  // the next future set across a gap, an untimed row or an ambiguous start.
  for (let i = from; i < to; i++) {
    if (!slots[i + 1].stream || followingSlot(slots[i], slots) !== slots[i + 1]) return;
  }
  return slots[to];
}
