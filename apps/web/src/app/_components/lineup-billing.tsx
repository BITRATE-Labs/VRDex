import { Fragment, type ReactNode } from "react";
import { lineupPerformerLabel } from "@/lib/calendar/lineup-billing";

export function LineupBilling<Credit extends { label: string }>({ label, people, renderPerson }: {
  label: string;
  people: readonly Credit[];
  renderPerson: (person: Credit) => ReactNode;
}) {
  // Keep the authored punctuation and billing when we can link each credit in place.
  let cursor = 0;
  const parts: Array<{ before: string; person: Credit }> = [];
  for (const person of people) {
    const start = label.indexOf(person.label, cursor);
    if (start === -1 || !person.label) break;
    parts.push({ before: label.slice(cursor, start), person });
    cursor = start + person.label.length;
  }
  if (parts.length === people.length) return <>
    {parts.map(({ before, person }, index) => <Fragment key={index}>{before}{renderPerson(person)}</Fragment>)}
    {label.slice(cursor)}
  </>;

  // Free-form billing may use an alias or a different name order.
  const customLabel = label !== lineupPerformerLabel(people) ? label : "";
  return <>
    {customLabel ? customLabel + " (" : null}
    {people.map((person, index) => <Fragment key={index}>{index > 0 ? ", " : null}{renderPerson(person)}</Fragment>)}
    {customLabel ? ")" : null}
  </>;
}

