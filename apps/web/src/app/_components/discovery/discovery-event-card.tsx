"use client";

import { Star } from "lucide-react";
import type { MouseEvent } from "react";
import { EntityImage } from "@/components/ui/entity-image";
import { InterestButton } from "@/components/ui/interest-button";
import { initialsFor } from "@/lib/initials";
import { formatCalendarDate } from "@/lib/calendar/zoned-date-time";
import type { FavoriteLineupResult } from "@/lib/discovery/favorite-lineup";
import type { DiscoverySnapshot } from "@/lib/discovery/controller";
import type { TimelinePreferences } from "@/lib/timeline/preferences";
import type { TimelineActions } from "../timeline/timeline-event-bar";
import type { HomeBrowse } from "../home-browse-provider";
import styles from "./discovery.module.css";

type Available = Extract<DiscoverySnapshot, { kind: "available" }>;
export type DiscoveryEventCardProps = {
  event: Available["events"][number];
  matchingPeople?: FavoriteLineupResult["items"][number]["performers"];
  preferences: TimelinePreferences;
  timeZone: string;
  hour12: boolean;
  onSelect: HomeBrowse["selectEvent"];
  onSave: TimelineActions["onSave"];
};

function CalendarArt({ dateTime, timeZone, title }: { dateTime?: string; timeZone: string; title: string }) {
  // A calendar date is a literal day. Only a timed event should shift with the viewer's zone.
  const date = dateTime && new Date(dateTime);
  const zone = dateTime?.includes("T") ? timeZone : "UTC";
  return (
    <span className={styles.calendarArt}>
      {date ? (
        <>
          <span>{date.toLocaleString(undefined, { timeZone: zone, month: "short" })}</span>
          <strong>{date.toLocaleString(undefined, { timeZone: zone, day: "numeric" })}</strong>
        </>
      ) : <strong>{initialsFor(title)}</strong>}
      <svg aria-hidden="true" viewBox="0 0 120 48" fill="none" stroke="currentColor" strokeWidth="3">
        {[0, 8, 16, 24].map((y) => (
          <path key={y} transform={`translate(0 ${y})`} d="M-8 0 16 24 40 0 64 24 88 0 112 24 136 0" />
        ))}
      </svg>
    </span>
  );
}

export function DiscoveryEventCard({
  event,
  matchingPeople,
  preferences,
  timeZone,
  hour12,
  onSelect,
  onSave,
}: DiscoveryEventCardProps) {
  const saved = preferences.plan.some(
    (reference) => reference.kind === "event" && reference.eventId === event.id,
  );
  const schedule = event.schedule;
  let date: { label: string; dateTime: string } | undefined;
  if (schedule.kind === "date_only") {
    try {
      date = {
        label: formatCalendarDate(schedule.eventDate),
        dateTime: schedule.eventDate,
      };
    } catch {
      // Keep the host visible if a stored date is invalid.
    }
  } else {
    const start = new Date(schedule.startAt);
    if (Number.isFinite(schedule.startAt) && Number.isFinite(start.getTime())) {
      date = {
        label: new Intl.DateTimeFormat(undefined, {
          timeZone,
          weekday: "short",
          month: "short",
          day: "numeric",
          hour: "numeric",
          minute: "2-digit",
          hour12,
        }).format(start),
        dateTime: start.toISOString(),
      };
    }
  }
  const open = (activation: MouseEvent<HTMLAnchorElement>) => {
    if (
      activation.defaultPrevented ||
      activation.button !== 0 ||
      activation.metaKey ||
      activation.ctrlKey ||
      activation.shiftKey ||
      activation.altKey
    )
      return;
    activation.preventDefault();
    onSelect({ eventId: event.id, slug: event.slug }, activation.currentTarget);
  };
  return (
    <article className={`${styles.card} ${styles.eventCard}`} data-testid="discovery-event-card">
      <div className={styles.eventMetadata}>
        {date && <time className={styles.eventTime} dateTime={date.dateTime}>{date.label}</time>}
        <h4 className={styles.name}>
          <a href={event.href} onClick={open}>
            {event.title}
          </a>
        </h4>
        <p>
          <a className={styles.host} href={`/${event.host.slug}`}>
            {event.host.displayName}
          </a>
        </p>
        <div className={styles.favoriteSummary}>
          {matchingPeople && matchingPeople.length > 0 && (
            <ul className={styles.performers} aria-label="Favorite people">
              {matchingPeople.map((person) => (
                <li key={person.id}>
                  <a href={`/${person.slug}`} data-favorite="true">
                    <Star size={12} aria-hidden="true" />
                    {person.displayName}
                  </a>
                </li>
              ))}
            </ul>
          )}
        </div>
        <InterestButton
          label={event.title}
          state={saved ? "saved" : "unsaved"}
          className={styles.save}
          visibleLabelClassName={styles.preferenceLabel}
          onToggle={() => onSave({ kind: "event", eventId: event.id })}
        />
      </div>
      <div className={styles.artwork}>
        <a
          className={styles.artworkLink}
          href={event.href}
          aria-label={`Open ${event.title}`}
          tabIndex={-1}
          onClick={open}
        >
          <EntityImage
            className={styles.poster}
            label={event.title}
            alt=""
            src={event.posterImageUrl}
            fallback={<CalendarArt dateTime={date?.dateTime} timeZone={timeZone} title={event.title} />}
            imageClassName={styles.contained}
            sizes="(max-width: 760px) 34vw, 160px"
          />
        </a>
      </div>
    </article>
  );
}
