import { Fragment, type ReactNode } from "react";
import { lineupPerformerLabel } from "@/lib/calendar/lineup-billing";

export function LineupBilling<Credit extends { label: string }>({ label, people, renderPerson, attachPunctuation = false }: {
  label: string;
  people: readonly Credit[];
  attachPunctuation?: boolean;
  renderPerson: (person: Credit, punctuation: string) => ReactNode;
}) {
  // Keep the authored punctuation and billing when we can link each credit in place.
  let cursor = 0;
  let separators: string[] = [];
  for (const person of people) {
    const start = label.indexOf(person.label, cursor);
    if (start === -1 || !person.label) break;
    separators.push(label.slice(cursor, start));
    cursor = start + person.label.length;
  }
  if (separators.length === people.length) {
    separators.push(label.slice(cursor));
  } else {
    // Free-form billing may use an alias or a different name order.
    const customLabel = label !== lineupPerformerLabel(people) ? label : "";
    separators = people.map((_, index) => index > 0 ? ", " : customLabel ? customLabel + " (" : "");
    separators.push(customLabel ? ")" : "");
  }

  return <>
    {separators[0]}
    {people.map((person, index) => {
      const after = separators[index + 1];
      // A rectangular touch target wraps as a unit. Keep a comma or closing
      // bracket with the last word so it cannot start a line by itself.
      const punctuation = attachPunctuation ? after.match(/^[,.:;!?…)\]]+/)?.[0] ?? "" : "";
      return <Fragment key={index}>{renderPerson(person, punctuation)}{after.slice(punctuation.length)}</Fragment>;
    })}
  </>;
}

