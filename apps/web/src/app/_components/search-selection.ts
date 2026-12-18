import type { KeyboardEvent } from "react";

export function moveSearchSelection(
  event: KeyboardEvent<HTMLInputElement>,
  count: number,
  open: (visible: boolean) => void,
  select: (update: (current: number) => number) => void,
) {
  if (count <= 0 || (event.key !== "ArrowDown" && event.key !== "ArrowUp")) return false;
  event.preventDefault();
  open(true);
  if (event.key === "ArrowDown") select((current) => (current + 1) % count);
  else select((current) => (current <= 0 ? count - 1 : current - 1));
  return true;
}
