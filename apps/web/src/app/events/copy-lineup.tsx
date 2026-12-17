"use client";

import { useId, useMemo, useRef, useState } from "react";
import { useQueries } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "@convex-generated-api";
import { Button } from "@/components/ui/button";
import { ChevronRight, X } from "lucide-react";
import { formatCalendarDate, formatZonedDateTimeInput } from "@/lib/calendar/zoned-date-time";
import { formatLineupTimeRange } from "@/lib/calendar/event-lineup-display";
import { copyLineupRows } from "@/lib/calendar/event-lineup-reuse";

type Props = {
  communitySlug: string;
  currentSlug?: string;
  startAt?: number;
  dateOnly: boolean;
  timezone: string;
  onAccept(draft: ReturnType<typeof copyLineupRows>): void;
};

type Sources = FunctionReturnType<typeof api.events.listLineupSources>;
type Preview = FunctionReturnType<typeof api.events.previewLineupSource>;

function lineupStatus(
  events: Sources | Error | undefined,
  sourceSlug: string,
  selected: Sources[number] | undefined,
  rows: Preview | Error | undefined,
) {
  if (events instanceof Error) return "Unavailable";
  if (!events) return "Loading…";
  if (!events.length) return "No events";
  if (!sourceSlug) return null;
  if (!selected || rows instanceof Error || rows === null) return "Unavailable";
  if (!rows) return "Loading…";
  if (!rows.length) return "No lineup";
  return rows.length > 80 ? "80 max" : null;
}

function LineupPreview({ rows, dateOnly, startAt, timezone }: Pick<Props, "dateOnly" | "startAt" | "timezone"> & {
  rows: NonNullable<Preview>;
}) {
  const eventDate = formatZonedDateTimeInput(startAt, timezone).slice(0, 10);
  return (
    <ol aria-label="Lineup preview" className="divide-y divide-border border-y border-border">
      {rows.map((row, index) => {
        const start = dateOnly || row.offsetMs === undefined ? undefined : (startAt ?? 0) + row.offsetMs;
        const end = start === undefined || row.durationMs === undefined ? undefined : start + row.durationMs;
        const names = row.performers?.map(person => person.label);
        return <li key={index} className="grid grid-cols-1 gap-1 py-3 text-sm [overflow-wrap:anywhere]">
          <p className="font-semibold">{row.displayLabel}{row.roleLabel ? <span className="font-normal text-muted"> · {row.roleLabel}</span> : null}</p>
          {names?.some(name => !row.displayLabel.includes(name)) ? <p>{names.join(" · ")}</p> : null}
          <span className="tabular-nums text-muted">{start === undefined ? "Untimed" :
            formatLineupTimeRange({ startAt: start, endAt: end, relative: startAt === undefined, eventDate, timezone })}</span>
        </li>;
      })}
    </ol>
  );
}

export function CopyLineup({ communitySlug, currentSlug, startAt, dateOnly, timezone, onAccept }: Props) {
  const title = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [sourceSlug, setSourceSlug] = useState("");
  const queries = useMemo((): Parameters<typeof useQueries>[0] => {
    if (!open) return {};
    const args: Record<string, string> = { communitySlug };
    if (currentSlug) args.currentSlug = currentSlug;
    return {
      events: { query: api.events.listLineupSources, args },
      ...(sourceSlug ? { rows: { query: api.events.previewLineupSource, args: { ...args, sourceSlug } } } : {}),
    };
  }, [open, communitySlug, currentSlug, sourceSlug]);
  const { events, rows } = useQueries(queries) as {
    events?: Sources | Error;
    rows?: Preview | Error;
  };
  const sources = Array.isArray(events) ? events : [];
  const selected = sources.find(event => event.slug === sourceSlug);
  const available = selected && Array.isArray(rows) && rows.length > 0 && rows.length <= 80;
  const status = lineupStatus(events, sourceSlug, selected, rows);

  function choose(slug: string) {
    setSourceSlug(slug);
    requestAnimationFrame(() => {
      const target = slug ? "[data-change-source]" : `[data-source="${sourceSlug}"]`;
      dialog.current?.querySelector<HTMLElement>(target)?.focus();
      if (slug) dialog.current?.scrollTo(0, 0);
    });
  }

  return <>
    <Button type="button" className="min-h-11" onClick={event => {
      // WebKit does not focus a button on a pointer click. Give the native
      // dialog a consistent return target for Cancel and Escape.
      event.currentTarget.focus({ preventScroll: true });
      setOpen(true);
      dialog.current?.showModal();
    }}>Copy lineup</Button>
    <dialog ref={dialog} aria-labelledby={title} onClose={() => { setSourceSlug(""); setOpen(false); }}
      className="fixed inset-0 m-auto max-h-[90dvh] w-[calc(100%-24px)] max-w-lg rounded-panel border border-border bg-background text-foreground backdrop:bg-black/60">
      <div className="grid grid-cols-1 gap-4 p-[min(1rem,16px)] sm:p-6">
        <div className="flex items-center justify-between gap-2">
          <h2 id={title} className="text-xl font-semibold">Copy lineup</h2>
          <Button type="button" aria-label="Close" variant="ghost" className="size-11 shrink-0 p-0" onClick={() => dialog.current?.close()}>
            <X className="size-5" aria-hidden="true" />
          </Button>
        </div>
        {!sourceSlug && sources.length ? <ol className="divide-y divide-border" aria-label="From event">
          {sources.map(event => <li key={event.slug}>
            <Button type="button" variant="ghost" className="min-h-11 w-full justify-between gap-2 px-1 text-left" data-source={event.slug} onClick={() => choose(event.slug)}>
              <span className="grid min-w-0 gap-1 [overflow-wrap:anywhere]">
                <span>{event.title}</span>
                <span className="font-normal text-muted">{formatCalendarDate(event.eventDate)}</span>
              </span>
              <ChevronRight className="size-4 shrink-0" aria-hidden="true" />
            </Button>
          </li>)}
        </ol> : null}
        {sourceSlug ? <div className="flex flex-wrap items-center justify-between gap-2">
          {selected ? <div className="min-w-0 [overflow-wrap:anywhere]">
            <h3 className="font-semibold">{selected.title}</h3>
            <p className="text-sm text-muted">{formatCalendarDate(selected.eventDate)}</p>
          </div> : null}
          <Button type="button" data-change-source className="min-h-11" onClick={() => choose("")}>Change</Button>
        </div> : null}
        {status ? <p role="status" className="text-sm text-muted">{status}</p> : null}
        {available ? <LineupPreview rows={rows} dateOnly={dateOnly} startAt={startAt} timezone={timezone} /> : null}
        {sourceSlug ? <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="ghost" className="min-h-11" onClick={() => dialog.current?.close()}>Cancel</Button>
          <Button type="button" variant="primary" className="min-h-11" disabled={!available} onClick={() => {
            if (!available) return;
            dialog.current?.close();
            onAccept(copyLineupRows(rows, dateOnly));
          }}>Use lineup</Button>
        </div> : null}
      </div>
    </dialog>
  </>;
}
