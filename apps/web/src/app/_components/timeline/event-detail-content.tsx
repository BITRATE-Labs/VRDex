"use client";
import Image from "next/image";
import { EntityImage } from "@/components/ui/entity-image";
import { useEffect, useId, useRef } from "react";
import { FavoriteButton } from "@/components/ui/favorite-button";
import { InterestButton } from "@/components/ui/interest-button";
import { safeImageUrl } from "@/lib/safe-image";
import { planSaveState, togglePlanAction } from "@/lib/timeline/plan-actions";
import type {
  TimelinePreferences,
  PreferenceAction,
} from "@/lib/timeline/preferences";
import type { CanonicalEvent } from "@/lib/timeline/event-detail";
import type {
  PlanReference,
  TimelineDetailRow,
  TimelineEventIdentity,
} from "../../../../../../convex/_eventTimelineTypes";
import {
  ViewerLocalEventDateTime,
  ViewerLocalEventTimeRange,
} from "../viewer-local-event-times";
import { LineupBilling } from "../lineup-billing";
import styles from "./event-detail.module.css";
export type DetailPreferenceProps = {
  preferences: TimelinePreferences;
  onPreferenceAction(action: PreferenceAction): void;
};
function Save({
  reference,
  label,
  visibleLabelClassName,
  preferences,
  onPreferenceAction,
}: {
  reference: PlanReference;
  label: string;
  visibleLabelClassName?: string;
} & DetailPreferenceProps) {
  const state = planSaveState(preferences.plan, reference);
  return (
    <InterestButton
      label={label}
      state={state}
      visibleLabelClassName={visibleLabelClassName}
      keepLabelWhenSaved
      onToggle={() => {
        const action = togglePlanAction(preferences.plan, reference);
        if (action) onPreferenceAction(action);
      }}
    />
  );
}
function Favorite({
  person,
  preferences,
  onPreferenceAction,
}: {
  person: NonNullable<TimelineDetailRow["performer"]>;
} & DetailPreferenceProps) {
  const saved = preferences.favoriteProfileIds.includes(person.id);
  return (
    <FavoriteButton
      label={person.displayName}
      pressed={saved}
      onToggle={() =>
        onPreferenceAction({
          type: saved ? "remove-favorite" : "add-favorite",
          profileId: person.id,
        })
      }
    />
  );
}
export function EventDetailContent({
  event,
  rows,
  host,
  slotId,
  timeZone,
  hour12 = true,
  ...preferences
}: {
  event: CanonicalEvent;
  rows: ReadonlyArray<TimelineDetailRow>;
  host?: TimelineEventIdentity["host"];
  slotId?: string;
  timeZone: string;
  hour12?: boolean;
} & DetailPreferenceProps) {
  const lineupHeading = useId();
  const lineup = useRef<HTMLElement>(null);
  const selected = useRef<HTMLLIElement | null>(null);
  const selectedIndex = rows.findIndex((row) => row.key === slotId);
  const selectedKey = rows[selectedIndex]?.key;
  useEffect(() => {
    const row = selected.current,
      scroll = row?.closest<HTMLElement>('[data-testid="event-detail-scroll"]');
    if (!row || !scroll || !lineup.current) return;
    const bounds = row.getBoundingClientRect();
    const lineupTop = lineup.current.getBoundingClientRect().top;
    // Keep the heading for early sets when the selection stays in the top half.
    const top = bounds.bottom - lineupTop + 12 <= scroll.clientHeight / 2
      ? lineupTop
      : bounds.top;
    // Only scroll the panel; scrollIntoView would also move the page/chart.
    scroll.scrollTop += top - scroll.getBoundingClientRect().top - 12;
  }, [selectedKey, selectedIndex, slotId]);
  const poster = safeImageUrl(event.posterImageUrl);
  return (
    <div className={styles.content}>
      <h3>{event.title}</h3>
      {event.status === "cancelled" ? <span>Cancelled</span> : null}
      <div className={styles.identity}>
        {event.communitySlug ? (
          <a href={`/${event.communitySlug}`}>{event.communityName}</a>
        ) : (
          event.communityName
        )}
        {host ? <Favorite person={host} {...preferences} /> : null}
      </div>
      <p className={styles.time}>
        <ViewerLocalEventDateTime
          timeZone={timeZone}
          hour12={hour12}
          timestamp={event.startAt}
          eventDate={event.eventDate}
          scheduleKind={event.scheduleKind}
          showYear
        />
        {event.endAt !== undefined ? (
          <>
            {" "}
            -{" "}
            <ViewerLocalEventDateTime
              timestamp={event.endAt}
              timeZone={timeZone}
              hour12={hour12}
              compactRelativeTo={event.startAt}
              yearReferenceAt={event.startAt}
            />
          </>
        ) : event.scheduleKind !== "date_only" ? (
          " · Time TBA"
        ) : null}
      </p>
      <div className={styles.actions}>
        <Save
          reference={{ kind: "event", eventId: event.id }}
          label={event.title}
          visibleLabelClassName={styles.interestLabel}
          {...preferences}
        />
      </div>
      {event.venueLabel ? <p>{event.venueLabel}</p> : null}
      {event.worlds.map((world) => (
        <a className="flex items-center gap-3" key={world.slug} href={`/${world.slug}`}>
          <EntityImage label={world.displayName} src={"heroImageUrl" in world && typeof world.heroImageUrl === "string" ? world.heroImageUrl : undefined} className="h-10 w-16 rounded-control" sizes="64px" />
          {world.displayName}
        </a>
      ))}
      {event.summary ? (
        <p className={styles.description}>{event.summary}</p>
      ) : null}
      {rows.length > 0 ? (
        <section ref={lineup}>
          <h4 className={styles.lineupHeading} id={lineupHeading}>
            Lineup
          </h4>
          <ol className={styles.lineup} aria-labelledby={lineupHeading}>
            {rows.map((row) => (
              <li
                key={row.key}
                ref={row.key === slotId ? selected : undefined}
                data-selected={row.key === slotId}
                data-slot-id={row.kind === "slot" ? row.key : undefined}
              >
                <div className={styles.rowIdentity}>
                  {row.performers?.length ? (
                    <span><LineupBilling label={row.displayLabel} people={row.performers} renderPerson={entry => entry.person ? <a href={"/" + entry.person.slug}>{entry.label}</a> : entry.label} /></span>
                  ) : row.performer ? (
                    <a href={`/${row.performer.slug}`}>{row.displayLabel}</a>
                  ) : (
                    <span>{row.displayLabel}</span>
                  )}
                  {row.roleLabel &&
                  row.roleLabel.trim().toUpperCase() !== "DJ" ? (
                    <span className={styles.meta}>{row.roleLabel}</span>
                  ) : null}
                  {row.startAt !== undefined ? (
                    <ViewerLocalEventTimeRange
                      timeZone={timeZone}
                      hour12={hour12}
                      showTimeZone={false}
                      startAt={row.startAt}
                      endAt={row.endAt}
                      className={styles.meta}
                    />
                  ) : null}
                </div>
                <div className={styles.actions}>
                  {(row.performers?.flatMap(entry => entry.person ? [entry.person] : []) ?? (row.performer ? [row.performer] : [])).map(person => (
                    <Favorite key={person.id} person={person} {...preferences} />
                  ))}
                  {row.kind === "slot" ? (
                    <Save
                      reference={{
                        kind: "set",
                        eventId: event.id,
                        slotId: row.key,
                      }}
                      label={row.displayLabel}
                      visibleLabelClassName={styles.setInterestLabel}
                      {...preferences}
                    />
                  ) : null}
                </div>
              </li>
            ))}
          </ol>
        </section>
      ) : null}
      {poster ? (
        <div className={styles.poster}>
          <Image
            unoptimized
            src={poster}
            alt={`${event.title} poster`}
            width={800}
            height={1000}
          />
        </div>
      ) : null}
    </div>
  );
}
