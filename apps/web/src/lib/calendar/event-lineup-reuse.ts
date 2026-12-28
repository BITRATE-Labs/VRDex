import type { ReusableLineupRow } from "../../../../../convex/_eventPublic";
import type { SlotFormRow, UntimedFormRow } from "./event-lineup-adapters";

/** A copy gets new editor identities. Sharing a bill does not assign the old feed. */
export function copyLineupRows(rows: readonly ReusableLineupRow[], dateOnly: boolean) {
  const slots: SlotFormRow[] = [];
  const untimed: UntimedFormRow[] = [];
  rows.forEach((row, position) => {
    const key = crypto.randomUUID();
    const billing = {
      position, roleLabel: row.roleLabel ?? "",
      ...(row.performers === undefined ? { personSlug: row.personSlug ?? "" } : {
        personSlug: "", feedPersonEdited: true,
        performers: row.performers.map(({ label, personSlug }) => ({
          label, ...(personSlug ? { personSlug } : {}), editorKey: crypto.randomUUID(),
        })),
      }),
    };
    if (dateOnly || row.offsetMs === undefined) {
      untimed.push({ ...billing, clientKey: key, performerLabel: row.displayLabel });
    } else {
      slots.push({
        ...billing, id: key, displayLabel: row.displayLabel,
        offsetMinutes: String(row.offsetMs / 60_000), offsetMsOverride: row.offsetMs,
        durationMinutes: row.durationMs === undefined ? "" : String(row.durationMs / 60_000),
        durationMsOverride: row.durationMs,
      });
    }
  });
  return { slots, untimed };
}
