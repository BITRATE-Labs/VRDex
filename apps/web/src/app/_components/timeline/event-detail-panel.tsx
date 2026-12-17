"use client";
import { useEffect, useEffectEvent, useRef, useSyncExternalStore, type MouseEventHandler } from "react";
import { publicEventPath } from "@/lib/event-path";
import { Button, buttonVariants } from "@/components/ui/button";
import type { TimelineSelection } from "../home-browse-provider";
import { useEventDetail } from "./use-event-detail";
import { useEventRoster } from "./use-event-roster";
import { EventDetailContent, type DetailPreferenceProps } from "./event-detail-content";
import styles from "./event-detail.module.css";
const narrowQuery = "(max-width: 999px)";
function subscribeNarrow(onChange: () => void) {
  const query = window.matchMedia(narrowQuery);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}
const isNarrow = () => window.matchMedia(narrowQuery).matches;
const serverNarrow = () => false;

function useDetailPanel(selection: TimelineSelection | null, onClose: () => void) {
  const detail = useEventDetail({ slug: selection?.slug ?? null });
  const event = detail.kind === "available" ? detail.event : null;
  const roster = useEventRoster(event, selection?.slotId);
  const narrow = useSyncExternalStore(subscribeNarrow, isNarrow, serverNarrow);
  const dialog = useRef<HTMLDialogElement>(null);
  const dismiss = () => {
    dialog.current?.close();
    onClose();
  };
  const href = event ? publicEventPath(event) : null;
  const close = useEffectEvent(dismiss);
  const unavailable =
    detail.kind === "unavailable" ||
    roster.state.kind === "unavailable" ||
    (event !== null && event.id !== selection?.eventId);
  const visible = selection !== null && !unavailable;
  useEffect(() => {
    const element = dialog.current;
    if (!narrow || !visible || !element) return;
    element.showModal();
    return () => element.close();
  }, [narrow, visible]);
  useEffect(() => {
    if (unavailable) close();
  }, [unavailable]);
  useEffect(() => {
    if (!selection) return;
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) {
        e.preventDefault();
        close();
      }
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [selection]);
  return { detail, event, roster, narrow, dialog, dismiss, href, unavailable };
}

type Roster = ReturnType<typeof useEventRoster>;
function selectedSet(roster: Roster, selection: TimelineSelection) {
  const rows = roster.state.kind === "available" ? roster.state.rows : [];
  const selected =
    roster.state.kind === "available" &&
    !roster.state.complete &&
    roster.selected &&
    !rows.some((row) => row.key === roster.selected?.key)
      ? roster.selected
      : undefined;
  const showIssue =
    selection.slotId &&
    !rows.some((row) => row.key === selection.slotId) &&
    (roster.selectedRead.kind === "error" || roster.selectedRead.kind === "unavailable");
  return { showIssue, rows: selected ? [selected, ...rows] : rows };
}

function selectedSetIssue(roster: Roster) {
  return (
    <div role="status" className={styles.notice}>
      {roster.selectedRead.kind === "error" ? (
        <>
          Events unavailable{" "}
          <Button size="sm" aria-label="Retry selected set" onClick={() => void roster.retrySelected()}>
            Retry
          </Button>
        </>
      ) : (
        "Unavailable"
      )}
    </div>
  );
}

function rosterNotices(roster: Roster, hasEvent: boolean) {
  return (
    <>
      {hasEvent && roster.state.kind === "loading" ? (
        <p role="status" className={styles.notice}>
          Loading events
        </p>
      ) : null}
      {hasEvent &&
      (roster.state.kind === "error" || (roster.state.kind === "available" && roster.state.failed)) ? (
        <div role="status" className={styles.notice}>
          Events unavailable{" "}
          <Button size="sm" onClick={() => void roster.retry()}>
            Retry
          </Button>
        </div>
      ) : null}
      {roster.state.kind === "available" && !roster.state.complete && !roster.state.failed ? (
        <div role="status" className={styles.notice}>
          {roster.state.loading ? (
            "Loading events"
          ) : (
            <>
              <Button size="sm" onClick={() => void roster.more()}>
                More
              </Button>
            </>
          )}
        </div>
      ) : null}
    </>
  );
}

export function EventDetailPanel({
  selection,
  timeZone,
  hour12,
  onClose,
  onFollowLink,
  ...preferences
}: {
  selection: TimelineSelection | null;
  timeZone: string;
  hour12: boolean;
  onClose(): void;
  onFollowLink: MouseEventHandler<HTMLElement>;
} & DetailPreferenceProps) {
  const { detail, event, roster, narrow, dialog, dismiss, href, unavailable } = useDetailPanel(
    selection,
    onClose,
  );
  if (!selection || unavailable) return null;
  const { rows, showIssue } = selectedSet(roster, selection);
  const content = (
    <>
      <div className={styles.header}>
        {href ? (
          <a
            href={href}
            aria-label="Open full event page"
            className={`${buttonVariants({ size: "sm", variant: "secondary" })} ${styles.fullPage}`}
          >
            Event page
          </a>
        ) : null}
        <Button className={styles.close} autoFocus={narrow} size="sm" variant="ghost" onClick={dismiss}>
          Close
        </Button>
      </div>
      <div className={styles.scroll} data-testid="event-detail-scroll">
        {detail.kind === "loading" ? (
          <p role="status" className={styles.notice}>
            Loading events
          </p>
        ) : null}
        {detail.kind === "error" ? (
          <div role="status" className={styles.notice}>
            Events unavailable{" "}
            <Button size="sm" onClick={detail.retry}>
              Retry
            </Button>
          </div>
        ) : null}
        {event && showIssue ? selectedSetIssue(roster) : null}
        {event ? (
          <EventDetailContent
            event={event}
            timeZone={timeZone}
            hour12={hour12}
            rows={rows}
            host={roster.state.kind === "available" ? roster.state.host : undefined}
            slotId={selection.slotId}
            {...preferences}
          />
        ) : null}
        {rosterNotices(roster, Boolean(event))}
      </div>
    </>
  );
  return narrow ? (
    <dialog
      ref={dialog}
      className={styles.panel}
      aria-label="Event details"
      onClick={onFollowLink}
      onCancel={(event) => {
        event.preventDefault();
        dismiss();
      }}
    >
      {content}
    </dialog>
  ) : (
    <section className={styles.panel} aria-label="Event details" onClick={onFollowLink}>
      {content}
    </section>
  );
}
