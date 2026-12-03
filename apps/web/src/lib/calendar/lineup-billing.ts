/** Compact billing uses whole names while the public lineup can render every credit. */
export function lineupPerformerLabel(people: readonly { label: string }[]): string {
  const labels = people.map(person => person.label.trim()).filter(Boolean);
  let billing = "";
  for (const label of labels) {
    const next = billing ? billing + ", " + label : label;
    if (next.length > 120) return billing.length < 120 ? billing + "…" : billing;
    billing = next;
  }
  return billing;
}

