import { BadgeCheck, ChevronRight, Clock3, Plus, Ruler, Trash2, Undo2 } from "lucide-react";
import { useId, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { LibraryChoice } from "./library-choice";
import type { LibraryFit } from "./library-data";
import { LibraryNotes, LibraryVersion } from "./library-optional";

const maxFits = 12;
const stages = {
  planned: { label: "Planned", Icon: Clock3 },
  fitted: { label: "Fitted", Icon: Ruler },
  tested: { label: "Tested", Icon: BadgeCheck },
};

type FitProps = {
  bases: string[];
  fits: LibraryFit[];
  onChange: (fits: LibraryFit[]) => void;
};

function FitStatus({ value, onChange }: {
  value: LibraryFit["status"];
  onChange: (status: LibraryFit["status"]) => void;
}) {
  const group = useId();
  return (
    <fieldset className="min-w-0 text-sm">
      <legend className="mb-(--bl-control-gap) font-medium">Status</legend>
      <div className="@container grid grid-cols-3 gap-1 rounded-control border border-border bg-canvas-muted p-1">
        {(["planned", "fitted", "tested"] as const).map(status => {
          const { label, Icon } = stages[status];
          return (
            <label key={status} className="relative min-w-0">
              <input type="radio" name={group} value={status} checked={status === value}
                className="peer absolute inset-0 size-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
                onChange={() => onChange(status)} />
              <span className="flex min-h-(--bl-control-sm) items-center justify-center gap-1.5 rounded-control border border-transparent text-muted peer-hover:text-foreground peer-checked:border-accent peer-checked:bg-accent-muted peer-checked:font-semibold peer-checked:text-accent-strong peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent-strong forced-colors:peer-checked:border-[Highlight] peer-disabled:opacity-(--bl-control-disabled-opacity) any-pointer-coarse:min-h-(--bl-target-touch)">
                <Icon aria-hidden="true" className="hidden size-4 shrink-0 @[17rem]:block" />
                <span className="min-w-0 wrap-anywhere">{label}</span>
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

function FitSummary({ fit, onOpen }: { fit: LibraryFit; onOpen: () => void }) {
  const { label, Icon } = stages[fit.status];
  return (
    <button type="button" onClick={onOpen}
      className="control-focus flex min-h-(--bl-control-lg) w-full min-w-0 cursor-pointer items-center gap-3 rounded-control border border-border bg-surface px-3 py-2 text-left text-sm hover:border-accent">
      <span className="grid min-w-0 flex-1">
        <span className="truncate font-medium">{fit.base}</span>
        {fit.revision && <span className="truncate text-xs text-muted">{fit.revision}</span>}
      </span>
      <span className="flex shrink-0 items-center gap-1.5 text-muted">
        <Icon aria-hidden="true" className="size-4" /> {label}
      </span>
      <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted" />
    </button>
  );
}

function FitFields({ fit, index, bases, update, onRemove }: {
  fit: LibraryFit;
  index: number;
  bases: string[];
  update: (changes: Partial<LibraryFit>) => void;
  onRemove: () => void;
}) {
  return (
    <fieldset data-fit-controls tabIndex={-1} className="control-focus grid min-w-0 gap-4 rounded-control">
      <legend className="sr-only">Fit {index + 1}</legend>
      <div className="flex min-w-0 items-end gap-1">
        <div className="min-w-0 flex-1">
          <LibraryChoice label="Avatar base" kind="base" value={fit.base} options={bases}
            required maxLength={120} onChange={base => update({ base })} />
        </div>
        <Button type="button" variant="dangerGhost" className="shrink-0 px-3" title="Remove fit"
          aria-label={"Remove fit " + (index + 1)} onClick={onRemove}>
          <Trash2 aria-hidden="true" className="size-4" />
        </Button>
      </div>
      <FitStatus value={fit.status} onChange={status => update({ status })} />
      <LibraryVersion label="Fit revision" value={fit.revision} onChange={revision => update({ revision })} />
      <LibraryNotes label="Fit notes" value={fit.notes} onChange={notes => update({ notes })} />
    </fieldset>
  );
}

export function LibraryFits({ bases, fits, onChange }: FitProps) {
  const heading = useId();
  const section = useRef<HTMLElement>(null);
  const [active, setActive] = useState(0);
  const [removed, setRemoved] = useState<{ fit: LibraryFit; index: number }[]>([]);
  const last = removed.at(-1);

  function baseField() {
    return section.current?.querySelector<HTMLInputElement>("[data-fit-base]");
  }

  function select(index: number, focusTarget = "[data-fit-controls]") {
    setActive(index);
    // Only a new fit needs its base picker open. Preserve access to the other controls.
    requestAnimationFrame(() => section.current?.querySelector<HTMLElement>(focusTarget)?.focus());
  }

  // Keep the only required fit field visible until the browser accepts it.
  function switchTo(index: number) {
    if (baseField()?.reportValidity() !== false) select(index);
  }

  function insert(restoring: boolean) {
    if (fits.length >= maxFits || baseField()?.reportValidity() === false) return;
    const next = [...fits];
    const index = restoring && last ? last.index : fits.length;
    if (restoring && last) {
      next.splice(index, 0, last.fit);
      setRemoved(removed.slice(0, -1));
    } else {
      next.push({ base: "", revision: "", status: "planned", notes: "" });
    }
    onChange(next);
    select(index, restoring ? undefined : "[data-fit-base]");
  }

  function remove() {
    const fit = fits[active];
    if (fit.base.trim() || fit.revision || fit.notes || fit.status !== "planned") {
      setRemoved([...removed, { fit, index: active }].slice(-maxFits));
    }
    onChange(fits.filter((_, i) => i !== active));
    select(Math.max(0, Math.min(active, fits.length - 2)), "[data-fit-action]");
  }

  function update(change: Partial<LibraryFit>) {
    onChange(fits.map((fit, i) => i === active ? { ...fit, ...change } : fit));
  }

  return (
    <section ref={section} aria-labelledby={heading}
      className="grid min-w-0 content-start gap-4 border-t border-border pt-5 md:border-t-0 md:border-l md:pt-0 md:pl-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={heading} className="text-lg font-semibold">
          My fits
          {fits.length > 1 && <span className="ml-2 text-sm font-normal text-muted">{fits.length} / {maxFits}</span>}
        </h3>
        <Button data-fit-action type="button" size="sm" onClick={() => insert(false)} disabled={fits.length >= maxFits}>
          <Plus aria-hidden="true" className="size-4" /> Add fit
        </Button>
      </div>
      {last && fits.length < maxFits && (
        <div className="flex min-w-0 items-center justify-between gap-2 rounded-control bg-surface-strong pl-3 text-sm">
          <span className="truncate" role="status">Removed {last.fit.base.trim() || "fit"}</span>
          <Button type="button" size="sm" variant="ghost" className="shrink-0" onClick={() => insert(true)}>
            <Undo2 aria-hidden="true" className="size-4" /> Undo
          </Button>
        </div>
      )}
      {!fits.length && !last && <p className="text-sm text-muted">No fits yet</p>}
      {fits.map((fit, index) => index === active ? (
        <FitFields key={fits.length + "-" + index} fit={fit} index={index}
          bases={bases} update={update} onRemove={remove} />
      ) : (
        <FitSummary key={index} fit={fit} onOpen={() => switchTo(index)} />
      ))}
    </section>
  );
}
