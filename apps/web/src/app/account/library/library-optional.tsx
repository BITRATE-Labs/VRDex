import { ChevronDown, FileText, Minus, Plus } from "lucide-react";
import { useId } from "react";

import { Button } from "@/components/ui/button";
import { Input, Textarea } from "@/components/ui/field";
import { stepVersion } from "./library-original";

type OptionalField = {
  label: string;
  value: string;
  onChange: (value: string) => void;
};

export function LibraryVersion({ label, value, onChange }: OptionalField) {
  const inputId = useId();
  const lower = stepVersion(value, -1);
  const higher = stepVersion(value, 1);
  return (
    <div className="grid min-w-0 content-start gap-(--bl-control-gap) text-sm">
      <label className="font-medium" htmlFor={inputId}>{label}</label>
      <div className="flex min-w-0 items-center rounded-control border border-field-border bg-surface-strong focus-within:border-accent">
        <Input id={inputId} maxLength={80} value={value} placeholder="Optional" spellCheck={false}
          className="min-h-[calc(var(--bl-control-lg)-2px)] flex-1 border-0 bg-transparent px-2.5 tabular-nums"
          onChange={event => onChange(event.target.value)} />
        {(higher !== null || lower !== null) && (
          <div className="mr-0.5 flex shrink-0 items-center">
            <Button type="button" size="sm" variant="ghost" className="px-2" disabled={lower === null}
              title={"Decrease " + label} onClick={() => lower !== null && onChange(lower)}>
              <Minus aria-hidden="true" className="size-3.5" />
              <span className="sr-only">Decrease {label}</span>
            </Button>
            <Button type="button" size="sm" variant="ghost" className="px-2" disabled={higher === null}
              title={"Increase " + label} onClick={() => higher !== null && onChange(higher)}>
              <Plus aria-hidden="true" className="size-3.5" />
              <span className="sr-only">Increase {label}</span>
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

export function LibraryNotes({ label, value, onChange }: OptionalField) {
  return (
    <details className="group/notes min-w-0">
      <summary className="control-focus flex min-h-(--bl-control-lg) cursor-pointer list-none items-center gap-2 rounded-control text-sm font-medium hover:text-accent [&::-webkit-details-marker]:hidden">
        <FileText aria-hidden="true" className="size-4 shrink-0 text-muted" />
        <span className="shrink-0">{label}</span>
        <span aria-hidden="true" className="truncate font-normal text-muted group-open/notes:hidden">{value}</span>
        <ChevronDown aria-hidden="true" className="ml-auto size-4 shrink-0 text-muted group-open/notes:rotate-180" />
      </summary>
      <Textarea aria-label={label} rows={3} maxLength={1200} value={value}
        className="block resize-y text-sm" onChange={event => onChange(event.target.value)} />
    </details>
  );
}
