"use client";

import { Star } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useSyncExternalStore, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { SectionTitle } from "@/components/ui/card";
import { EventSchedule } from "@/components/ui/event-schedule";
import { cn } from "@/lib/cn";
import styles from "./discovery-public-page.module.css";
import { useTimelinePreferences } from "./timeline/use-timeline-preferences";

type HeadingProps = { title: string; addEvent: ReactNode };

export function DiscoveryEventsHeading({ title, addEvent, filter }: HeadingProps & { filter?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
      <SectionTitle id="discovery-events" tabIndex={-1} className={cn(styles.sectionTitle, "wrap-anywhere")}>
        {title}
      </SectionTitle>
      <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1">
        {filter ?? <ClearDiscoveryFilter />}
        {addEvent}
      </div>
    </div>
  );
}

function changeFilter(enabled: boolean, keepToggle = false) {
  const url = new URL(window.location.href);
  if (enabled) url.searchParams.set("favorites", "1");
  else url.searchParams.delete("favorites");
  if (!enabled) document.getElementById(keepToggle ? "discovery-favorites" : "discovery-events")?.focus();
  // Keep return positions. Passing Next's router keys back skips search-param updates.
  const entries = Object.entries(history.state ?? {}).filter(([key]) => key.startsWith("vrdex"));
  history.replaceState(Object.fromEntries(entries), "", url);
}

export function ClearDiscoveryFilter({ keepToggle = false }: { keepToggle?: boolean }) {
  const requested = useSearchParams()?.get("favorites") === "1";
  return requested ? (
    <Button className="min-h-11" size="sm" type="button" onClick={() => changeFilter(false, keepToggle)}>
      Clear filter
    </Button>
  ) : null;
}

const subscribeToHydration = () => () => {};

export function DiscoveryUpcomingEvents({ rows, ...heading }: HeadingProps & {
  rows: Array<{ profileIds?: string[]; card: ReactNode }>;
}) {
  const { preferences } = useTimelinePreferences();
  const favorites = new Set(preferences.favoriteProfileIds);
  const requested = useSearchParams()?.get("favorites") === "1";
  const hydrated = useSyncExternalStore(subscribeToHydration, () => true, () => false);
  // A partial projection cannot establish that a favorite is absent.
  const complete = rows.every(row => row.profileIds !== undefined);
  const filtered = requested && complete;
  const visible = filtered
    ? rows.filter(row => row.profileIds?.some(id => favorites.has(id)))
    : rows;

  const filter = complete && (favorites.size > 0 || filtered) ? (
    <Button
      id="discovery-favorites"
      size="sm"
      type="button"
      className="min-h-11 max-w-full gap-[8px] px-[12px] aria-pressed:border-accent aria-pressed:bg-accent-muted"
      aria-pressed={filtered}
      onClick={() => changeFilter(!filtered, favorites.size > 0)}
    >
      <Star aria-hidden="true" className={cn("size-[16px] shrink-0", filtered && "fill-current text-accent")} />
      Favorites only
    </Button>
  ) : null;

  return (
    <>
      <DiscoveryEventsHeading {...heading} filter={filter} />
      {filtered && !hydrated ? (
        <p className="py-3 text-sm text-muted" role="status" data-discovery-pending>Loading…</p>
      ) : visible.length > 0 ? (
        <EventSchedule className={cn(styles.schedule, "mt-2 sm:mt-5")}>
          {visible.map(row => row.card)}
        </EventSchedule>
      ) : (
        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1">
          <p className="text-sm text-muted" role="status">No events from favorite communities or performers</p>
          <ClearDiscoveryFilter keepToggle={favorites.size > 0} />
        </div>
      )}
    </>
  );
}
