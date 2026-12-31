"use client";
import { LoaderCircle } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import type { PlanReference, TimelineRange } from "../../../../../../convex/_eventTimelineTypes";
import { Button, buttonVariants } from "@/components/ui/button";
import { formatZonedDateTimeInput, parseZonedDateTimeInput } from "@/lib/calendar/zoned-date-time";
import {
  readTimelineNavigation,
  normalizeTimelineAnchor,
  timelineNavigationHref,
  type TimelineNavigation,
} from "@/lib/timeline/navigation";
import { localDayBands } from "@/lib/timeline/geometry";
import { isPastSaved, nextSavedStart, togglePlanAction } from "@/lib/timeline/plan-actions";
import { PLAN_LIMIT } from "@/lib/timeline/preferences";
import { HOUR, inRange, recentEventTime, timelineQueryRange } from "@/lib/timeline/window-cache";
import { useTimelinePreferences } from "./use-timeline-preferences";
import { useTimelineData } from "./use-timeline-data";
import { TimelineToolbar } from "./timeline-toolbar";
import { TimelineChart } from "./timeline-chart";
import { TimelineRecent } from "./timeline-recent";
import { TimelineNight } from "./timeline-night";
import { type TimelineActions } from "./timeline-event-bar";
import styles from "./timeline.module.css";
import {
  HomeBrowseProvider,
  useHomeBrowse,
  useOptionalHomeBrowse,
  type TimelineSelection,
} from "../home-browse-provider";
import { readHomeRailPosition } from "../home-rail-history";
export type { TimelineSelection } from "../home-browse-provider";
type Runtime = {
  now: number;
  navigation: TimelineNavigation;
  timeZone: string;
  hour12: boolean;
};
function ScheduleLoadingMessage() {
  return (
    <span className={styles.loadingMessage}>
      <LoaderCircle aria-hidden="true" className="shrink-0 motion-safe:animate-spin" size={14} />
      Loading events
    </span>
  );
}
function ScheduleChartLoading() {
  return (
    <div className={styles.chartLoadingStatus} role="status">
      <ScheduleLoadingMessage />
    </div>
  );
}
export function HomeSchedule(
  props: { onSelectionChange?: (selection: TimelineSelection | null) => void } = {},
) {
  const browse = useOptionalHomeBrowse();
  return browse ? (
    <HomeScheduleContent {...props} />
  ) : (
    <HomeBrowseProvider>
      <HomeScheduleContent {...props} />
    </HomeBrowseProvider>
  );
}

function canRestoreScroll(top: number, saved: NonNullable<ReturnType<typeof readHomeRailPosition>>) {
  return !(
    !Number.isFinite(top) ||
    top < 0 ||
    saved.viewportWidth !== window.innerWidth ||
    saved.viewportHeight !== window.innerHeight ||
    Math.abs(top - window.scrollY) <= 1
  );
}

function restoreRailScroll(
  root: HTMLElement,
  saved: NonNullable<ReturnType<typeof readHomeRailPosition>>,
  top: number,
) {
  const rail = document.getElementById(`discovery-${saved.rail}-rail`);
  const card = Array.from(rail?.children ?? []).find(
    (item) => item.getAttribute("data-home-rail-item") === saved.itemId,
  );
  const maxTop = (document.scrollingElement?.scrollHeight ?? 0) - root.clientHeight;
  if (card && top <= maxTop) window.scrollTo({ top, behavior: "instant" });
}

function HomeScheduleContent({
  onSelectionChange,
}: { onSelectionChange?: (selection: TimelineSelection | null) => void } = {}) {
  const browse = useHomeBrowse();
  const [runtime, setRuntime] = useState<Runtime | null>(null);
  const releaseReturnScroll = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    const navigation = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
    const saved = readHomeRailPosition();
    if (navigation?.type !== "back_forward" || !saved) return;

    const root = document.documentElement;
    const previous = root.style.overflowAnchor;
    const interaction = new AbortController();
    let frame = 0;
    let observer: MutationObserver | undefined;
    // The loading chart can shrink underneath the browser's restored page position.
    root.style.overflowAnchor = "none";
    function release() {
      if (interaction.signal.aborted) return;
      interaction.abort();
      cancelAnimationFrame(frame);
      observer?.disconnect();
      root.style.overflowAnchor = previous;
      releaseReturnScroll.current = null;
    }
    function restore() {
      if (interaction.signal.aborted) return;
      const top = saved?.top;
      if (!saved || top === undefined || !canRestoreScroll(top, saved)) {
        release();
        return;
      }

      const discover = document.getElementById("discover-heading")?.closest("section");
      if (discover?.getAttribute("aria-busy") === "true") {
        if (!observer) {
          observer = new MutationObserver(restore);
          observer.observe(discover, { attributeFilter: ["aria-busy"] });
        }
        return;
      }
      restoreRailScroll(root, saved, top);
      release();
    }
    for (const event of ["wheel", "touchstart", "pointerdown", "keydown"]) {
      window.addEventListener(event, release, { capture: true, passive: true, signal: interaction.signal });
    }
    releaseReturnScroll.current = () => {
      if (frame) return;
      // Keep anchoring off through the first paint of the settled lanes.
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(restore);
      });
    };
    return release;
  }, []);
  const onScheduleSettled = useCallback(() => releaseReturnScroll.current?.(), []);
  useEffect(() => {
    if (browse.kind !== "ready") return;
    const frame = requestAnimationFrame(() => {
      const navigation = readTimelineNavigation(new URLSearchParams(window.location.search));
      setRuntime({
        now: Date.now(),
        navigation,
        timeZone: browse.timeZone,
        hour12: browse.hour12,
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [browse.kind, browse.timeZone, browse.hour12]);
  return (
    <>
      <noscript>
        <style>{`[data-home-schedule] { display: none !important; }`}</style>
      </noscript>
      {runtime ? (
        <ScheduleContent
          runtime={runtime}
          onSelectionChange={onSelectionChange}
          onScheduleSettled={onScheduleSettled}
        />
      ) : (
        <section data-home-schedule className={styles.schedule} aria-label="Schedule">
          <TimelineToolbar
            navigation={{ anchor: null, timeZone: null, favoritesOnly: false }}
            date=""
            timeZone=""
            hour12
            disabled
            onNavigate={() => {}}
            onDate={() => {}}
            onPan={() => {}}
            onNow={() => {}}
          >
            <div className={styles.status} />
          </TimelineToolbar>
          <div tabIndex={-1} className={styles.scroller} data-pending-scroller>
            <div className={styles.canvas} style={{ width: 14400 }}>
              <div className={styles.dayAxis} data-loading-axis aria-hidden="true" />
              <div className={styles.hourAxis} data-loading-axis aria-hidden="true" />
              <div className={styles.lanes} data-loading-placeholder>
                <ScheduleChartLoading />
              </div>
            </div>
          </div>
        </section>
      )}
    </>
  );
}

type ScheduleProps = {
  runtime: Runtime;
  onSelectionChange?: (selection: TimelineSelection | null) => void;
  onScheduleSettled: () => void;
};
function useScheduleNavigation({ runtime, onSelectionChange, onScheduleSettled }: ScheduleProps) {
  const [navigation, setNavigation] = useState(runtime.navigation);
  // The first hour of Now is context. Keep it on screen without making
  // yesterday the selected date, or moving the chart on every clock tick.
  const [nowView, setNowView] = useState(runtime.now);
  const [now, setNow] = useState(runtime.now);
  const [width, setWidth] = useState(1000);
  const browse = useHomeBrowse();
  const { selection, registerBeforeTimeZoneChange, setDisplayTimeZone } = browse;
  const notifySelection = useEffectEvent((value: TimelineSelection | null) => onSelectionChange?.(value));
  const lastSelection = useRef(selection);
  useEffect(() => {
    if (lastSelection.current !== selection) {
      lastSelection.current = selection;
      notifySelection(selection);
    }
  }, [selection]);
  const preference = useTimelinePreferences();
  const pending = useRef<{
    timer: ReturnType<typeof setTimeout>;
    flush: () => void;
  } | null>(null);
  const timeZone = browse.timeZone ?? runtime.timeZone;
  const anchor = navigation.anchor ?? nowView - HOUR;
  const range: TimelineRange = {
    startAt: anchor,
    endAt: anchor + (width / 100) * HOUR,
    timeZone,
  };
  const data = useTimelineData({
    range: timelineQueryRange(range, now),
    favoritesOnly: navigation.favoritesOnly,
    favoriteProfileIds: preference.preferences.favoriteProfileIds,
    plan: preference.preferences.plan,
  });
  useEffect(() => {
    if (data.isCurrentViewport && data.kind !== "loading" && data.savedState !== "loading") {
      onScheduleSettled();
    }
  }, [data.isCurrentViewport, data.kind, data.savedState, onScheduleSettled]);
  const cancelReplace = useCallback(() => {
    if (pending.current !== null) {
      clearTimeout(pending.current.timer);
      pending.current = null;
    }
  }, []);
  const writeUrl = useCallback((state: TimelineNavigation, push: boolean) => {
    const href = timelineNavigationHref({
      pathname: window.location.pathname,
      searchParams: new URLSearchParams(window.location.search),
      state,
    });
    const railPosition = push ? undefined : readHomeRailPosition();
    window.history[push ? "pushState" : "replaceState"](
      railPosition ? { vrdexHomeRailPosition: railPosition } : null,
      "",
      href,
    );
  }, []);
  const flushReplace = useCallback(() => {
    const update = pending.current;
    cancelReplace();
    update?.flush();
  }, [cancelReplace]);
  useEffect(() => registerBeforeTimeZoneChange(flushReplace), [registerBeforeTimeZoneChange, flushReplace]);
  const navigate = (changes: Partial<TimelineNavigation>, push = true) => {
    if (push) flushReplace();
    else cancelReplace();
    const next = { ...navigation, timeZone, ...changes };
    if (changes.timeZone) setDisplayTimeZone(changes.timeZone);
    next.anchor = normalizeTimelineAnchor(next.anchor);
    if (changes.anchor !== undefined && next.anchor === null) {
      const current = Date.now();
      setNowView(current);
      setNow(current);
    }
    setNavigation(next);
    if (push) writeUrl(next, true);
    else {
      const pageUrl = window.location.href;
      const flush = () => {
        // A departure outside our input handlers must never rewrite its destination.
        if (window.location.href === pageUrl) writeUrl(next, false);
        pending.current = null;
      };
      pending.current = { timer: setTimeout(flush, 300), flush };
    }
  };
  useEffect(() => {
    const pop = () => {
      cancelReplace();
      const parsed = readTimelineNavigation(new URLSearchParams(window.location.search));
      if (parsed.anchor === null) setNowView(Date.now());
      setNavigation(parsed);
      setDisplayTimeZone(parsed.timeZone ?? new Intl.DateTimeFormat().resolvedOptions().timeZone);
    };
    // Next can keep Home mounted while a destination loads. Flush before its
    // delegated handlers navigate so Back restores the last viewed anchor.
    const click = (event: MouseEvent) => {
      if (event.target instanceof Element && event.target.closest('a[href], [role="option"]')) flushReplace();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Enter" && event.target instanceof Element && event.target.closest("form"))
        flushReplace();
    };
    document.addEventListener("click", click, true);
    document.addEventListener("submit", flushReplace, true);
    document.addEventListener("keydown", key, true);
    const clock = setInterval(() => setNow(Date.now()), 60_000);
    window.addEventListener("popstate", pop);
    return () => {
      cancelReplace();
      clearInterval(clock);
      window.removeEventListener("popstate", pop);
      document.removeEventListener("click", click, true);
      document.removeEventListener("submit", flushReplace, true);
      document.removeEventListener("keydown", key, true);
    };
  }, [cancelReplace, flushReplace, setDisplayTimeZone]);
  const onSelect = (next: TimelineSelection, invoker: HTMLButtonElement) => {
    browse.selectEvent(next, invoker);
  };
  const onSave = (reference: PlanReference) => {
    const action = togglePlanAction(preference.preferences.plan, reference);
    if (!action) return;
    browse.onPreferenceAction(action);
  };
  const pastSelections =
    preference.preferences.plan.length >= PLAN_LIMIT
      ? data.saved.filter((item) => isPastSaved(item, now)).map((item) => item.reference)
      : [];
  const actions: TimelineActions = {
    selection,
    plan: preference.preferences.plan,
    favoriteProfileIds: preference.preferences.favoriteProfileIds,
    onSelect,
    onSave,
    onFavorite: (profileId) => {
      browse.onPreferenceAction({
        type: preference.preferences.favoriteProfileIds.includes(profileId)
          ? "remove-favorite"
          : "add-favorite",
        profileId,
      });
    },
  };
  return {
    browse,
    preference,
    pastSelections,
    actions,
    navigation,
    data,
    range,
    now,
    anchor,
    dateInstant: navigation.anchor ?? (now >= range.startAt && now < range.endAt ? now : nowView),
    timeZone,
    setWidth,
    navigate,
  };
}

type Navigation = ReturnType<typeof useScheduleNavigation>;
function viewportEvents({ data, range, now, actions }: Navigation) {
  const visible = data.records.filter((event) => inRange(event, range));
  const recent =
    range.startAt <= now && now < range.endAt
      ? data.records.filter((event) => !inRange(event, range) && recentEventTime(event, now) !== undefined)
      : [];
  const empty = visible.length === 0 && recent.length === 0;
  const compactEmpty =
    data.isCurrentViewport &&
    (data.kind === "ready" || data.revalidating) &&
    data.savedState === "ready" &&
    empty &&
    actions.plan.length === 0;
  // Buffered events outside the viewport must not push the only visible
  // listings (date-only or open-ended) below the chart's scroll boundary.
  const onlyMarkers =
    data.isCurrentViewport && visible.length > 0 && visible.every((event) => event.schedule.kind !== "timed");
  return { visible, recent, empty, compactEmpty, onlyMarkers };
}

function favoritesState(
  { data, navigation, actions }: Navigation,
  { empty, compactEmpty }: ReturnType<typeof viewportEvents>,
) {
  const noFavorites =
    navigation.favoritesOnly && data.isCurrentViewport && data.kind === "ready" && !data.revalidating && empty;
  const showFavoritesEmptyState = navigation.favoritesOnly && compactEmpty;
  const showInlineFavoritesRecovery = noFavorites && data.savedState === "ready" && actions.plan.length > 0;
  return { noFavorites, showFavoritesEmptyState, showInlineFavoritesRecovery };
}

function loadingState({ data }: Navigation, { visible }: ReturnType<typeof viewportEvents>) {
  const retainedRefresh = data.revalidating && data.isCurrentViewport;
  // A pending save or refresh should leave the published schedule readable.
  const loadingEvents = data.kind === "loading" && !retainedRefresh;
  const showChartLoading = loadingEvents && visible.length === 0;
  const backgroundLoading = !showChartLoading && (data.kind === "loading" || data.savedState === "loading");
  return { loadingEvents, showChartLoading, backgroundLoading };
}

type NextEvent = { title: string; startAt: number; dateOnly: boolean };

function upcomingEvent({ data, range, timeZone }: Navigation): NextEvent | undefined {
  let next: NextEvent | undefined;
  for (const { title, schedule, status } of data.records) {
    if (status === "cancelled") continue;
    let startAt: number | undefined;
    if (schedule.kind === "date_only") {
      const nominal = Date.parse(schedule.eventDate);
      const days = localDayBands({ startAt: nominal - 36 * HOUR, endAt: nominal + 36 * HOUR, timeZone });
      startAt = days.find(day => formatZonedDateTimeInput(day.startAt, timeZone).slice(0, 10) === schedule.eventDate)?.startAt;
    } else startAt = schedule.startAt;
    if (startAt === undefined || startAt < range.endAt || (next && startAt >= next.startAt)) continue;
    next = { title, startAt, dateOnly: schedule.kind === "date_only" };
  }
  return next;
}

function QuietHours({ next, timeZone, hour12, onJump }: {
  next?: NextEvent;
  timeZone: string;
  hour12: boolean;
  onJump: (instant: number) => void;
}) {
  return (
    <div className={styles.quietHours}>
      <div>
        {next ? (
          <>
            <div className={styles.upcoming}>
              <strong>{next.title}</strong>
              <span>{new Intl.DateTimeFormat(undefined, {
                timeZone, weekday: "short", month: "short", day: "numeric",
                ...(!next.dateOnly && { hour: "numeric", minute: "2-digit", hour12 }),
              }).format(next.startAt)}</span>
            </div>
            <Button size="sm" onClick={() => onJump(next.startAt)}>Next event</Button>
          </>
        ) : (
          <>
            <span>No events</span>
            <Link href="/discovery" className={buttonVariants({ size: "sm" })}>Browse events</Link>
            <Link href="/events/new" className={buttonVariants({ size: "sm", variant: "ghost" })}>Add event</Link>
          </>
        )}
      </div>
    </div>
  );
}
function ScheduleStatus({
  navigation: { data, browse, preference, pastSelections },
  favorites: { showInlineFavoritesRecovery, noFavorites, showFavoritesEmptyState },
  clearFavoritesFilter,
  nextEvent,
  jumpTo,
}: {
  navigation: Navigation;
  favorites: ReturnType<typeof favoritesState>;
  clearFavoritesFilter: React.ReactNode;
  nextEvent: number | undefined;
  jumpTo: (instant: number) => void;
}) {
  return (
    <div
      className={styles.status}
      role="status"
      aria-label="Schedule data state"
      data-state={data.kind}
      data-favorites-recovery={showInlineFavoritesRecovery || undefined}
    >
      {data.kind === "error" && (
        <>
          Events unavailable{" "}
          <Button size="sm" onClick={() => void data.retry()}>
            Retry
          </Button>
        </>
      )}
      {data.kind === "partial" && (
        <>
          More events available{" "}
          <Button size="sm" onClick={() => void data.loadMore()}>
            More
          </Button>
        </>
      )}
      {noFavorites && !showFavoritesEmptyState && (
        <span className={styles.favoritesSummary}>No events from favorite communities or performers</span>
      )}
      {showInlineFavoritesRecovery && clearFavoritesFilter}
      {nextEvent !== undefined && (
        <Button size="sm" onClick={() => jumpTo(nextEvent)}>
          Next event
        </Button>
      )}
      {preference.persistence === "session" && <span>Not saved</span>}
      {pastSelections.length > 0 && (
        <Button
          size="sm"
          onClick={() => browse.onPreferenceAction({ type: "remove-plans", references: pastSelections })}
        >
          Clear past selections
        </Button>
      )}
      {data.savedState === "error" && (
        <>
          <span>Events unavailable</span>
          <Button size="sm" onClick={() => void data.retry()}>
            Retry
          </Button>
        </>
      )}
    </div>
  );
}

function quietHoursState(state: Navigation, empty: boolean) {
  const { data, navigation, range, now } = state;
  if (!empty || !data.isCurrentViewport || data.kind !== "ready" || data.revalidating || data.savedState !== "ready") {
    return { nextEvent: undefined, showQuietHours: false };
  }
  return {
    nextEvent: upcomingEvent(state),
    showQuietHours: !navigation.favoritesOnly && nextSavedStart(data.saved, range.endAt, now) === undefined,
  };
}

function ScheduleContent(props: ScheduleProps) {
  const { runtime } = props;
  const state = useScheduleNavigation(props);
  const { preference, actions, navigation, data, range, now, anchor, timeZone, setWidth, navigate } = state;
  const chartScroller = useRef<HTMLDivElement>(null);
  // Keep the current row while panning. Explicit jumps start at the saved
  // sets and the first public lane, even when Now keeps the same time.
  const jumpTo = (instant: number | null) => {
    if (chartScroller.current) chartScroller.current.scrollTop = 0;
    navigate({ anchor: instant });
  };
  const nextSaved = () => {
    const next = nextSavedStart(data.saved, range.endAt, now);
    if (next !== undefined) jumpTo(next);
  };
  const viewport = viewportEvents(state);
  const { recent, empty, compactEmpty, onlyMarkers } = viewport;
  const favorites = favoritesState(state, viewport);
  const { showFavoritesEmptyState, showInlineFavoritesRecovery } = favorites;
  const { loadingEvents, showChartLoading, backgroundLoading } = loadingState(state, viewport);
  const clearFilterFocused = useRef(false);
  useLayoutEffect(() => {
    // The browser moves focus to the body when a focused control is removed.
    if (clearFilterFocused.current && document.activeElement === document.body) {
      clearFilterFocused.current = false;
      document.getElementById("schedule-favorites")?.focus();
    }
  }, [showFavoritesEmptyState, showInlineFavoritesRecovery]);
  const { nextEvent, showQuietHours } = quietHoursState(state, empty);
  const clearFavoritesFilter = (
    <Button
      size="sm"
      type="button"
      variant="primary"
      onFocus={() => {
        clearFilterFocused.current = true;
      }}
      onBlur={() => {
        clearFilterFocused.current = false;
      }}
      onClick={(event) => {
        if (event.currentTarget === document.activeElement) {
          document.getElementById("schedule-favorites")?.focus();
        }
        navigate({ favoritesOnly: false });
      }}
    >
      Clear filter
    </Button>
  );
  function selectDate(value: string) {
    try {
      jumpTo(parseZonedDateTimeInput(`${value}T12:00`, timeZone, "Date"));
    } catch {
      jumpTo(null);
    }
  }
  function selectNow() {
    jumpTo(null);
  }
  return (
    <section data-home-schedule className={styles.schedule} aria-labelledby="schedule-heading">
      <TimelineToolbar
        navigation={navigation}
        loadingEvents={loadingEvents && !showChartLoading}
        timeZone={timeZone}
        hour12={runtime.hour12}
        date={formatZonedDateTimeInput(state.dateInstant, timeZone).slice(0, 10)}
        onNavigate={navigate}
        onDate={selectDate}
        onPan={(hours) => {
          const visibleHours = (range.endAt - range.startAt) / HOUR;
          const overlappingHours = Math.max(1, Math.ceil(visibleHours) - 1);
          const step = Math.min(Math.abs(hours), overlappingHours);
          navigate({ anchor: anchor + Math.sign(hours) * step * HOUR });
        }}
        onNow={selectNow}
      >
        <ScheduleStatus
          navigation={state}
          favorites={favorites}
          clearFavoritesFilter={clearFavoritesFilter}
          nextEvent={showQuietHours ? undefined : nextEvent?.startAt}
          jumpTo={jumpTo}
        />
      </TimelineToolbar>
      <div className="sr-only" role="status" aria-label="Schedule refresh">
        {backgroundLoading && "Loading events"}
      </div>
      {preference.preferences.plan.length > 0 && (
        <TimelineNight
          saved={data.saved}
          range={range}
          onNext={nextSaved}
          records={data.records}
          now={now}
          {...actions}
        />
      )}
      <TimelineChart
        scroller={chartScroller}
        records={data.records}
        lanes={compactEmpty || showInlineFavoritesRecovery || onlyMarkers ? [] : data.eventLanes}
        saved={data.saved}
        hour12={runtime.hour12}
        viewportLoading={!data.isCurrentViewport || data.kind === "loading"}
        loadingStatus={showChartLoading ? <ScheduleChartLoading /> : undefined}
        quietState={showQuietHours && (
          <QuietHours next={nextEvent} timeZone={timeZone} hour12={runtime.hour12} onJump={jumpTo} />
        )}
        emptyState={
          showFavoritesEmptyState ? (
            <div className={styles.emptyState}>
              <p role="status">No events from favorite communities or performers</p>
              {clearFavoritesFilter}
            </div>
          ) : null
        }
        range={range}
        now={now}
        slotCoverage={data.slotCoverage}
        onPan={(instant) => navigate({ anchor: instant }, false)}
        onWidth={setWidth}
        onNext={nextSaved}
        {...actions}
      />
      <TimelineRecent records={recent} now={now} timeZone={timeZone} hour12={runtime.hour12} {...actions} />
    </section>
  );
}
