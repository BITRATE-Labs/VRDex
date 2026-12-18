import Link from "next/link";
import type { CSSProperties } from "react";
import { ArrowDown, ArrowRight, CalendarDays, Flag, ListMusic } from "lucide-react";

import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import type { PublicEvent } from "./event-public-page";
import styles from "./event-public-page.module.css";
import { useCurrentTimestamp } from "./event-watch-surface";
import { ViewerLocalEventDateTime } from "./viewer-local-event-times";

function EventEndLabel({ endAt }: { endAt: number }) {
  const now = useCurrentTimestamp([endAt + 1]);
  return now !== null && now > endAt ? "Ended" : "End";
}

type EventHeroProps = {
  bannerStyle?: CSSProperties;
  canHost: boolean;
  event: PublicEvent;
  eventPath: string | undefined;
  hasLineup: boolean;
  linksLabel: "Links" | "Media links" | undefined;
  seriesPath: string | null;
  onReport: () => void;
};
function HeroActions({ eventPath, canHost, linksLabel, bannerStyle, onReport }: EventHeroProps) {
  const actionClassName = cn(
    buttonVariants({ variant: bannerStyle ? "secondary" : "surface" }),
    "h-11 min-w-11 gap-1 whitespace-nowrap px-1.5 py-0 text-xs sm:h-9 sm:min-w-9 sm:px-3 [&_svg]:hidden [&_svg]:size-3.5 [&_svg]:shrink-0 min-[360px]:[&_svg]:block",
    "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:ring-0",
    bannerStyle ? "outline-white" : "outline-accent-strong",
  );
  const tooltipClassName =
    "pointer-events-none absolute bottom-full left-0 z-20 mb-2 hidden whitespace-nowrap rounded-control border border-border bg-surface px-2 py-1 text-xs text-foreground shadow-lg group-focus-within:block sm:top-full sm:right-0 sm:bottom-auto sm:left-auto sm:mt-2 sm:mb-0";
  const actionTooltipClassName = cn(tooltipClassName, "group-hover:block");
  return (
    <nav
      aria-label="Event actions"
      className={cn(
        styles.heroActions,
        "mt-3 flex shrink-0 flex-wrap gap-1.5 sm:order-first sm:mt-0 sm:justify-end",
      )}
    >
      {eventPath && canHost ? (
        <span className="group relative inline-flex">
          <Link aria-label="Host view" className={actionClassName} href={`${eventPath}/host`}>
            <ListMusic aria-hidden="true" />
            Host view
          </Link>
          <span role="tooltip" className={cn(tooltipClassName, "sm:group-hover:block")}>
            Host view
          </span>
        </span>
      ) : null}
      {eventPath ? (
        <span className="group relative inline-flex">
          <a aria-label="Add to calendar" className={actionClassName} href={`${eventPath}/calendar.ics`}>
            <CalendarDays aria-hidden="true" />
            Calendar
          </a>
          <span role="tooltip" className={actionTooltipClassName}>
            Add to calendar
          </span>
        </span>
      ) : null}
      {linksLabel ? (
        <Link className={actionClassName} href="#event-links" data-managed-fragment>
          <ArrowDown aria-hidden="true" className="block!" />
          {linksLabel}
        </Link>
      ) : null}
      <span className="group relative inline-flex">
        <button
          type="button"
          aria-label="Report event"
          aria-haspopup="dialog"
          className={cn(
            actionClassName,
            "border-transparent bg-transparent text-inherit! hover:border-transparent hover:bg-current/10",
          )}
          onClick={onReport}
        >
          <Flag aria-hidden="true" />
          Report
        </button>
        <span role="tooltip" className={actionTooltipClassName}>
          Report event
        </span>
      </span>
    </nav>
  );
}
function showEventEnd({ event, linksLabel, seriesPath }: EventHeroProps) {
  const { startAt, endAt } = event;
  const hasTimedRange =
    startAt !== undefined &&
    Number.isFinite(startAt) &&
    endAt !== undefined &&
    Number.isFinite(endAt) &&
    endAt > startAt;
  return (
    event.status !== "cancelled" &&
    Number.isFinite(endAt) &&
    (hasTimedRange || (Boolean(linksLabel || seriesPath) && event.watchSurfaceEnabled && startAt !== undefined))
  );
}
function HeroSchedule({ props, detailTextClassName }: { props: EventHeroProps; detailTextClassName: string }) {
  const { event, bannerStyle, hasLineup } = props;
  const showEndStatus = showEventEnd(props);
  const startTime = (
    <ViewerLocalEventDateTime
      className={cn(
        "block text-base leading-snug font-semibold tabular-nums sm:text-lg",
        event.scheduleKind !== "date_only" && "max-[360px]:text-sm",
        bannerStyle ? "text-white" : "text-foreground",
      )}
      timestamp={event.startAt}
      eventDate={event.eventDate}
      scheduleKind={event.scheduleKind}
      showYear
    />
  );
  return (
    <>
      {event.status === "cancelled" ? (
        <p className="mb-3 text-sm font-semibold uppercase tracking-[0.2em]">Cancelled</p>
      ) : null}
      {hasLineup ? (
        <div
          className={cn(
            "flex flex-wrap items-center gap-x-4",
            event.scheduleKind !== "date_only" && "max-[360px]:gap-x-2",
          )}
        >
          {startTime}
          <Link
            className="inline-flex min-h-11 min-w-11 items-center rounded-control text-sm font-medium underline decoration-current/50 underline-offset-4 hover:decoration-current focus-visible:outline-2 focus-visible:outline-current sm:min-h-8"
            href="#event-lineup"
            data-managed-fragment
          >
            Lineup
          </Link>
        </div>
      ) : (
        startTime
      )}
      {event.scheduleKind !== "date_only" && (event.doorsOpenAt !== undefined || event.endAt !== undefined) ? (
        <div
          className={cn(
            "mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-sm tabular-nums sm:mt-2 sm:gap-x-5",
            detailTextClassName,
          )}
        >
          {event.doorsOpenAt !== undefined ? (
            <span>
              <span>Doors open</span>{" "}
              <ViewerLocalEventDateTime timestamp={event.doorsOpenAt} compactRelativeTo={event.startAt} />
            </span>
          ) : null}
          {event.endAt !== undefined ? (
            <span>
              <span>{showEndStatus ? <EventEndLabel endAt={event.endAt} /> : "End"}</span>{" "}
              <ViewerLocalEventDateTime timestamp={event.endAt} compactRelativeTo={event.startAt} />
            </span>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
export function EventPublicHero(props: EventHeroProps) {
  const { event, bannerStyle, seriesPath } = props;
  const seriesTitleId = seriesPath ? "public-event-title" : undefined;
  const detailTextClassName = bannerStyle ? "text-white/80" : "text-muted";
  return (
    <section
      aria-labelledby={seriesTitleId}
      className={cn(
        "overflow-hidden rounded-hero border border-border shadow-sm",
        bannerStyle ? "bg-media" : "bg-surface-strong",
      )}
    >
      <div
        className={cn(
          styles.heroLead,
          "flex flex-col bg-cover bg-center px-4 py-[var(--event-mobile-space,1rem)] sm:min-h-56 sm:p-6 lg:min-h-60 lg:p-8",
          bannerStyle
            ? "text-white"
            : "bg-[linear-gradient(135deg,var(--surface-strong),var(--surface-raised))] text-foreground",
        )}
        style={bannerStyle}
      >
        <div className={cn(styles.heroContent, "flex flex-1 flex-col justify-end sm:mt-3 lg:mt-2")}>
          <div className="max-w-4xl">
            <HeroSchedule props={props} detailTextClassName={detailTextClassName} />
            {seriesPath ? (
              <Link
                className={cn(
                  "flex min-h-11 min-w-11 w-fit items-center gap-1.5 rounded-control border border-accent/55 bg-accent/15 px-2.5 text-sm font-semibold transition-colors hover:border-accent hover:bg-accent/20 focus-visible:outline-2 focus-visible:outline-current sm:min-h-8",
                  !bannerStyle && "text-accent-strong",
                )}
                href={seriesPath}
              >
                Upcoming nights
                <ArrowRight aria-hidden="true" className="size-4 shrink-0" />
              </Link>
            ) : null}
            <h1
              id={seriesTitleId}
              className="mt-3 text-4xl leading-[1.05] font-semibold tracking-[-0.05em] [overflow-wrap:anywhere] sm:mt-4 sm:text-7xl sm:leading-none"
            >
              {event.title}
            </h1>
            {event.summary ? (
              <p
                className={cn(
                  styles.heroSummary,
                  "mt-3 max-w-2xl text-base leading-6 [overflow-wrap:anywhere] sm:mt-4 sm:text-lg sm:leading-7",
                  bannerStyle && "text-white/82",
                )}
              >
                {event.summary}
              </p>
            ) : null}
            {event.venueLabel ? (
              <p className={cn("mt-3 text-sm", detailTextClassName)}>{event.venueLabel}</p>
            ) : null}
          </div>
        </div>
        <HeroActions {...props} />
      </div>
    </section>
  );
}
