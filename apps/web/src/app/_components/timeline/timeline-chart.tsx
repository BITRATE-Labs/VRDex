"use client";
import { useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import type {
  SavedResolution,
  TimelineEvent,
  TimelineRange,
} from "../../../../../../convex/_eventTimelineTypes";
import { localDayBands, timeToX } from "@/lib/timeline/geometry";
import type { EventLane } from "@/lib/timeline/packing";
import { HOUR, inRange } from "@/lib/timeline/window-cache";
import { TimelineEventBar, type TimelineActions } from "./timeline-event-bar";
import { TimelineDateMarkers } from "./timeline-date-markers";
import { TimelineNight, nightLayout } from "./timeline-night";
import styles from "./timeline.module.css";

const minTabTargetWidth = 44;

function syncChartTabStops(root: HTMLDivElement, clipped: WeakSet<HTMLButtonElement>) {
  const left = root.getBoundingClientRect().left + root.clientLeft;
  const right = left + root.clientWidth;
  const clips = new Map<Element, { left: number; right: number; top: number; bottom: number }>();
  const clipBounds = (element: Element) => {
    let bounds = clips.get(element);
    if (!bounds) {
      const box = element.getBoundingClientRect();
      const left = box.left + element.clientLeft;
      const top = box.top + element.clientTop;
      bounds = { left, right: left + element.clientWidth, top, bottom: top + element.clientHeight };
      clips.set(element, bounds);
    }
    return bounds;
  };
  const buttons = Array.from(root.querySelectorAll("button"), (button) => {
    const bounds = button.getBoundingClientRect();
    let paintedLeft = bounds.left;
    let paintedRight = bounds.right;
    let paintedTop = bounds.top;
    let paintedBottom = bounds.bottom;
    const card = button.closest(`.${styles.event}, .${styles.nightBar}`);
    // A button can extend beyond its card or a clipped loading lane.
    for (const clip of [card, button.closest(`.${styles.lanes}[data-viewport-loading]`)]) {
      if (!clip) continue;
      const box = clipBounds(clip);
      paintedLeft = Math.max(paintedLeft, box.left);
      paintedRight = Math.min(paintedRight, box.right);
      paintedTop = Math.max(paintedTop, box.top);
      paintedBottom = Math.min(paintedBottom, box.bottom);
    }
    const paintedWidth = paintedRight - paintedLeft;
    const visibleWidth = Math.min(paintedRight, right) - Math.max(paintedLeft, left);
    const buttonOverlap = Math.min(bounds.right, right) - Math.max(bounds.left, left);
    const cardBounds = card && clipBounds(card);
    const cardFits = cardBounds && cardBounds.left >= left && cardBounds.right <= right;
    // WebKit scrolls the entire control into view when focus hits only a sliver.
    // A fully contained short card can expose a smaller target by design.
    const visible = paintedWidth > 0 && paintedBottom > paintedTop
      && visibleWidth >= Math.min(minTabTargetWidth, cardFits ? paintedWidth : bounds.width)
      && buttonOverlap >= Math.min(minTabTargetWidth, bounds.width);
    return { button, visible };
  });

  for (const { button, visible } of buttons) {
    if (visible && clipped.delete(button)) {
      button.removeAttribute("tabindex");
    } else if (!visible && button.tabIndex === 0) {
      button.tabIndex = -1;
      clipped.add(button);
    }
  }
}

export function TimelineChart({
  scroller,
  records,
  lanes,
  saved,
  loadingStatus,
  quietState,
  viewportLoading,
  emptyState,
  hour12,
  range,
  now,
  slotCoverage,
  onPan,
  onWidth,
  onNext,
  ...actions
}: TimelineActions & {
  scroller: RefObject<HTMLDivElement | null>;
  records: TimelineEvent[];
  lanes: ReadonlyArray<EventLane>;
  saved: SavedResolution[];
  loadingStatus?: ReactNode;
  quietState?: ReactNode;
  viewportLoading: boolean;
  emptyState?: ReactNode;
  hour12: boolean;
  range: TimelineRange;
  now: number;
  slotCoverage: Record<string, "partial" | "complete">;
  onPan: (instant: number) => void;
  onWidth: (width: number) => void;
  onNext: () => void;
}) {
  const clippedButtons = useRef(new WeakSet<HTMLButtonElement>());
  const rangeDescriptionId = useId();
  const drag = useRef<{ x: number; scroll: number; moved: boolean } | null>(
    null,
  );
  const suppressClick = useRef(false);
  const origin =
    Math.floor(range.startAt / (48 * HOUR)) * 48 * HOUR - 48 * HOUR;
  const canvasRange = {
    startAt: origin,
    endAt: origin + 144 * HOUR,
    timeZone: range.timeZone,
  };
  const markCurrentTime = now >= origin && now < canvasRange.endAt;
  const nowX = timeToX({ instant: now, origin, pixelsPerHour: 100 });
  const visibleSaved = saved.filter((item) => {
    if (item.kind !== "available" || item.status === "cancelled") return false;
    const schedule = item.slot?.schedule ?? item.event.schedule;
    return (
      schedule.kind === "timed" &&
      schedule.endAt > now &&
      inRange({ schedule }, range)
    );
  });
  const nightLanes = nightLayout(visibleSaved);
  const nightHeight = nightLanes.length
    ? (Math.max(...nightLanes.map((l) => l.lane)) + 1) * 50
    : 0;
  const viewportHeight = Math.max(1, ...lanes.map((l) => l.lane + 1)) * 94;
  const [settledHeight, setSettledHeight] = useState(viewportHeight);
  if (!viewportLoading && viewportHeight !== settledHeight) {
    setSettledHeight(viewportHeight);
  }
  const height = viewportLoading ? settledHeight : viewportHeight;
  const showEmptyState = Boolean(emptyState);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || showEmptyState) return;
    const target = timeToX({
      instant: range.startAt,
      origin,
      pixelsPerHour: 100,
    });
    if (Math.abs(el.scrollLeft - target) > 1) {
      if (drag.current) drag.current.scroll += target - el.scrollLeft;
      el.scrollTo({ left: target });
    }
  }, [origin, range.startAt, scroller, showEmptyState]);
  useLayoutEffect(() => {
    if (scroller.current && !showEmptyState) {
      syncChartTabStops(scroller.current, clippedButtons.current);
    }
  });
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width;
      if (!width) return;
      if (!showEmptyState) syncChartTabStops(el, clippedButtons.current);
      onWidth(width);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [onWidth, scroller, showEmptyState]);
  useLayoutEffect(() => {
    const root = scroller.current;
    if (!root || showEmptyState) return;
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        entry.target.toggleAttribute("data-axis-label-visible", entry.intersectionRatio === 1);
      }
    }, { root, threshold: 1 });
    root.querySelectorAll("[data-axis-label], [data-current-time-label]").forEach((label) => observer.observe(label));
    return () => observer.disconnect();
  }, [origin, range.timeZone, scroller, showEmptyState, markCurrentTime]);
  if (showEmptyState) {
    return <div ref={scroller} className={styles.scroller} data-testid="favorites-empty-state">{emptyState}</div>;
  }
  const formatHour = new Intl.DateTimeFormat(undefined, {
    timeZone: range.timeZone,
    hour: "numeric",
  });
  const formatMinute = new Intl.DateTimeFormat(undefined, {
    timeZone: range.timeZone,
    minute: "numeric",
  });
  const formatHourMinute = new Intl.DateTimeFormat(undefined, {
    timeZone: range.timeZone,
    hour: "numeric",
    minute: "2-digit",
  });
  const formatRangeEndpoint = new Intl.DateTimeFormat(undefined, {
    timeZone: range.timeZone,
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  });
  return (
      <div
        ref={scroller}
        className={styles.scroller}
        role="region"
        aria-label="Timeline chart"
        aria-describedby={rangeDescriptionId}
        tabIndex={0}
        onScroll={(event) => {
          const anchor = origin + (event.currentTarget.scrollLeft / 100) * HOUR;
          if (Math.abs(anchor - range.startAt) > HOUR / 200) onPan(anchor);
        }}
        onKeyDown={(event) => {
          if (event.key === "Tab") {
            syncChartTabStops(event.currentTarget, clippedButtons.current);
          }
          if (event.target !== event.currentTarget) return;
          if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
            event.preventDefault();
            onPan(range.startAt + (event.key === "ArrowRight" ? 1 : -1) * HOUR);
          }
        }}
        onPointerDown={(event) => {
          suppressClick.current = false;
          if (event.pointerType === "mouse" && event.button === 0)
            drag.current = {
              x: event.clientX,
              scroll: event.currentTarget.scrollLeft,
              moved: false,
            };
        }}
        onPointerMove={(event) => {
          const current = drag.current;
          if (!current) return;
          const delta = event.clientX - current.x;
          if (Math.abs(delta) > 5) {
            current.moved = true;
            event.currentTarget.setPointerCapture(event.pointerId);
            event.currentTarget.scrollLeft = current.scroll - delta;
          }
        }}
        onPointerUp={() => {
          suppressClick.current = drag.current?.moved ?? false;
          drag.current = null;
        }}
        onPointerCancel={() => {
          drag.current = null;
        }}
        onClickCapture={(event) => {
          if (suppressClick.current) {
            event.preventDefault();
            event.stopPropagation();
            suppressClick.current = false;
          }
        }}
      >
        <div className={styles.canvas} style={{ width: 14400 }}>
          <div className={styles.axes}>
            <div className={styles.dayAxis} aria-hidden="true">
              {localDayBands(canvasRange).map((day) => (
                <div
                  key={day.startAt}
                  style={{
                    left: timeToX({
                      instant: day.startAt,
                      origin,
                      pixelsPerHour: 100,
                    }),
                    width: ((day.endAt - day.startAt) / HOUR) * 100,
                  }}
                >
                  <span data-axis-label>{day.label}</span>
                </div>
              ))}
            </div>
            <div className={styles.hourAxis} aria-hidden="true">
              {Array.from({ length: 144 }, (_, i) => (
                <span key={i} data-axis-label style={{ left: i * 100 }}>
                  {Number(formatMinute.format(origin + i * HOUR)) === 0
                    ? formatHour.format(origin + i * HOUR)
                    : formatHourMinute.format(origin + i * HOUR)}
                </span>
              ))}
            </div>
            {markCurrentTime && (
              <div
                className={styles.now}
                aria-label="Current time"
                style={{ left: nowX }}
              >
                <span data-current-time-label>
                  {new Intl.DateTimeFormat(undefined, {
                    timeZone: range.timeZone,
                    hour: "numeric",
                    minute: "2-digit",
                  }).format(now)}
                </span>
              </div>
            )}
          </div>
          {nightHeight > 0 && (
            <TimelineNight
              saved={visibleSaved}
              range={range}
              origin={origin}
              hour12={hour12}
              onNext={onNext}
              records={records}
              slotCoverage={slotCoverage}
              now={now}
              {...actions}
            />
          )}
          <div
            data-testid="public-timeline-lanes"
            data-loading-placeholder={loadingStatus ? true : undefined}
            data-viewport-loading={viewportLoading || undefined}
            className={styles.lanes}
            style={{ height }}
          >
            {loadingStatus}
            {quietState}
            {lanes.map((lane) => {
              const event = records.find((e) => e.id === lane.eventId);
              return event ? (
                <TimelineEventBar
                  key={event.id}
                  event={event}
                  origin={origin}
                  visibleStartAt={range.startAt}
                  top={lane.lane * 94 + 8}
                  {...actions}
                />
              ) : null;
            })}
          </div>
          <TimelineDateMarkers records={records} range={range} origin={origin} {...actions} />
          {markCurrentTime && <div aria-hidden="true" className={styles.nowLine} style={{ left: nowX }} />}
        </div>
        <span id={rangeDescriptionId} hidden>
          {formatRangeEndpoint.format(range.startAt)} to {formatRangeEndpoint.format(range.endAt)}
        </span>
      </div>
  );
}
