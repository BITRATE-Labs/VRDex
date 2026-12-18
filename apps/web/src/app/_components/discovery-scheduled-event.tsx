import { CalendarDays, ChevronRight, MapPin } from "lucide-react";
import Link from "next/link";

import { EntityImage } from "@/components/ui/entity-image";
import { eventScheduleRowVariants, type EventScheduleStatus } from "@/components/ui/event-schedule";
import { cn } from "@/lib/cn";
import { publicEventPath } from "@/lib/event-path";
import { safeImageUrl } from "@/lib/safe-image";
import { TrackedDiscoveryLink } from "./discovery-analytics";
import styles from "./discovery-public-page.module.css";
import type { PublicEventPreview } from "./event-public-page";
import { ViewerLocalEventDateTime, ViewerLocalEventTime } from "./viewer-local-event-times";

const linkStyle = cn(
  styles.eventLink,
  "rounded-control underline decoration-accent/55 underline-offset-4 hover:decoration-current focus-visible:outline-2 focus-visible:outline-accent-strong",
);

function LineupPreview({ event, resultKey }: { event: PublicEventPreview; resultKey: string }) {
  const slots = event.nextSlots ?? [];
  const path = publicEventPath(event);
  const showRoles = slots.some((slot) => slot.roleLabel.trim().toLowerCase() !== "dj");

  return (
    <div className={styles.eventLineup}>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <h4 className="font-semibold">Lineup</h4>
        {path && event.slotCount > slots.length ? (
          <Link
            className={cn(linkStyle, "gap-1 text-sm font-medium text-accent-strong")}
            data-discovery-result={`${resultKey}:lineup`}
            href={`${path}#event-lineup`}
          >
            View all {event.slotCount}
            <ChevronRight aria-hidden="true" className="size-3.5 shrink-0" />
          </Link>
        ) : null}
      </div>
      {slots.length > 0 ? (
        <ul className={styles.setList}>
          {slots.map((slot, index) => (
            <li key={`${slot.startAt}:${slot.displayLabel}:${index}`}>
              <ViewerLocalEventTime
                className="font-mono text-sm whitespace-nowrap text-muted"
                timestamp={slot.startAt}
              />
              <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 font-medium">
                {slot.performer ? (
                  <Link
                    className={cn(linkStyle, "text-accent-strong")}
                    data-discovery-result={`${resultKey}:slot:${slot.startAt}:${index}:${slot.performer.slug}`}
                    href={`/${slot.performer.slug}`}
                  >
                    <span>{slot.performer.displayName}</span>
                  </Link>
                ) : (
                  <span>{slot.displayLabel}</span>
                )}
                {showRoles && slot.roleLabel ? (
                  <span className="text-sm font-normal text-muted">{slot.roleLabel}</span>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function EventLocation({ event, resultKey }: { event: PublicEventPreview; resultKey: string }) {
  const world = event.worlds[0];
  return (
    <>
      {event.communityName || world ? (
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
          {event.communityName ? (
            <span className="inline-flex min-w-0 flex-wrap items-baseline gap-x-1.5">
              <span className="text-sm text-muted">Hosted by</span>
              {event.communitySlug ? (
                <Link
                  className={cn(linkStyle, "font-medium")}
                  data-discovery-result={`${resultKey}:host`}
                  href={`/${event.communitySlug}`}
                >
                  <span>{event.communityName}</span>
                </Link>
              ) : (
                event.communityName
              )}
            </span>
          ) : null}
          {world ? (
            <span className="inline-flex min-w-0 items-center gap-1 text-sm text-muted">
              <MapPin aria-hidden="true" className="size-3.5 shrink-0" />
              <span>
                <span className="sr-only">World: </span>
                {world.displayName}
              </span>
            </span>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

export function DiscoveryScheduledEvent({
  event,
  resultKey,
  scheduledNow,
  status,
}: {
  event: PublicEventPreview;
  resultKey: string;
  scheduledNow: boolean;
  status: EventScheduleStatus;
}) {
  const path = publicEventPath(event);
  const artwork =
    safeImageUrl(event.thumbnailImageUrl) ??
    safeImageUrl(event.posterImageUrl) ??
    safeImageUrl(event.communityImageUrl);

  const showLineup = Boolean(event.nextSlots?.length || (path && event.slotCount > 0));

  return (
    <article
      className={cn(
        eventScheduleRowVariants({ status }),
        "min-w-0 grid-cols-1 gap-3 p-4 wrap-anywhere sm:grid-cols-1 sm:gap-5 sm:p-6",
        showLineup && styles.splitEvent,
      )}
    >
      <div className={cn(styles.eventDetails, artwork && styles.eventWithArt)}>
        {artwork ? (
          <EntityImage
            alt=""
            className={cn(
              styles.eventArt,
              "rounded-card border border-border has-[img]:border-0 has-[img]:bg-transparent",
            )}
            imageClassName="object-contain"
            label={event.title}
            sizes="(min-width: 900px) 112px, 56px"
            src={artwork}
          />
        ) : null}
        <div className="grid min-w-0 gap-1">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm font-medium text-muted">
            {scheduledNow ? <span className="font-semibold text-foreground">Now</span> : null}
            {event.startAt !== undefined || event.eventDate ? (
              <span className="inline-flex min-w-0 items-start gap-2">
                <CalendarDays aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                <ViewerLocalEventDateTime
                  className="min-w-0"
                  groupTime
                  timestamp={event.startAt}
                  eventDate={event.eventDate}
                  scheduleKind={event.scheduleKind}
                />
              </span>
            ) : null}
          </div>
          <h3 className={cn(styles.eventTitle, "text-section leading-snug font-semibold sm:text-xl")}>
            {path ? (
              <TrackedDiscoveryLink
                className={cn(linkStyle, "text-accent-strong")}
                eventName="event_card_clicked"
                data-discovery-result={resultKey}
                href={path}
                properties={{ entity_type: "event", surface: "upcoming_events" }}
              >
                <span>{event.title}</span>
              </TrackedDiscoveryLink>
            ) : (
              event.title
            )}
          </h3>

          <EventLocation event={event} resultKey={resultKey} />
        </div>
        {event.summary ? (
          <p className="line-clamp-3 text-body-sm text-muted sm:line-clamp-2">{event.summary}</p>
        ) : null}
      </div>
      {showLineup ? <LineupPreview event={event} resultKey={resultKey} /> : null}
    </article>
  );
}
