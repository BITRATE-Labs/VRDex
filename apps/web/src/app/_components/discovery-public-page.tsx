import Link from "next/link";
import { ItemGroup } from "@bitrate-labs/design-system/ui/item-group";
import { CalendarDays, Plus } from "lucide-react";
import { authoredEventSchedule, publicScheduleStatus } from "../../../../../convex/_eventRuntime";
import { DiscoveryFeatureGate, DiscoverySearchForm } from "./discovery-analytics";
import { HomeActiveWorldsSection, type PublicActiveWorld } from "./home-active-worlds";
import { EditPublicSearchLink } from "./public-search-control";
import { searchHref, type SearchResultFilter } from "./search-view-state";
import { SearchViewShell } from "./search-view-shell";
import { DiscoveryResultFocus } from "./discovery-result-focus";
import { EventScheduleRefresh } from "./discovery-schedule-refresh";
import { DiscoveryScheduledEvent } from "./discovery-scheduled-event";
import { ClearDiscoveryFilter, DiscoveryEventsHeading, DiscoveryUpcomingEvents } from "./discovery-upcoming-events";
import { SearchResultsHistory } from "./search-results-history";
import styles from "./discovery-public-page.module.css";
import type { PublicEventPreview } from "./event-public-page";
import { buttonVariants } from "@/components/ui/button";
import { Card, SectionTitle } from "@/components/ui/card";
import { Notice } from "@/components/ui/notice";
import { type PublicSearchResult } from "@/lib/public-search";
import { PageContainer, PageShell } from "@/components/ui/page-shell";
import { cn } from "@/lib/cn";
import { publicEventPath } from "@/lib/event-path";
import { FEATURED_DISCOVERY_UI_FLAG, type DiscoveryAnalyticsSurface } from "@/lib/posthog";
import { DiscoveryCard, SearchResultCard, PosterCard } from "./discovery-cards";

export type { SearchResultFilter } from "./search-view-state";
export type { PublicSearchResult } from "@/lib/public-search";

type DiscoveryEventPreview = PublicEventPreview & { discoveryProfileIds?: string[] };

export type PublicDiscoveryData = {
  featured: PublicSearchResult[];
  upcomingEvents: PublicSearchResult[];
  people: PublicSearchResult[];
  communities: PublicSearchResult[];
  worlds: PublicSearchResult[];
  terms: Array<{
    scope: string;
    key: string;
    label: string;
    usageCount: number;
  }>;
  eventSchedule?: DiscoveryEventPreview[];
};

type DiscoveryStatus = "live" | "missing-url" | "error";

function AddEventLink() {
  return (
    <Link
      className="inline-flex min-h-(--bl-control-lg) items-center gap-1.5 rounded-control text-sm font-medium text-accent-strong hover:underline control-focus"
      href="/events/new"
    >
      <Plus aria-hidden="true" className="size-(--bl-icon-sm) shrink-0" />
      Add event
    </Link>
  );
}

function DiscoveryEventSchedule({ events, now }: { events: DiscoveryEventPreview[]; now: number }) {
  const rows = events.map((event) => {
    const { startAt } = event;
    const hasStart =
      event.scheduleKind !== "date_only" &&
      event.status !== "cancelled" &&
      startAt !== undefined &&
      Number.isFinite(startAt);
    const { scheduledNow, nextTransition } = authoredEventSchedule(event, now);
    const status = publicScheduleStatus(event, now);

    const eventKey =
      publicEventPath(event) ??
      [
        event.communitySlug ?? event.communityName,
        event.slug ?? event.title,
        event.startAt ?? event.eventDate,
      ].join(":");
    return {
      event,
      eventKey,
      scheduledNow,
      status: status === "now" && !scheduledNow ? ("later" as const) : status,
      hasStarted: hasStart && startAt <= now,
      nextTransition: nextTransition ?? (hasStart && startAt > now ? startAt : undefined),
    };
  });
  const nextTransition = Math.min(...rows.map((row) => row.nextTransition ?? Infinity));
  return (
    <section className="min-w-0 border-t border-border pt-3 sm:pt-6">
      {Number.isFinite(nextTransition) ? (
        <EventScheduleRefresh nextTransition={nextTransition} serverNow={now} />
      ) : null}
      <DiscoveryUpcomingEvents
        title={rows.some((row) => row.hasStarted) ? "Events" : "Upcoming events"}
        addEvent={<AddEventLink />}
        rows={rows.map(({ event, eventKey, scheduledNow, status }) => ({
          profileIds: event.discoveryProfileIds,
          card: (
            <DiscoveryScheduledEvent
              event={event}
              key={eventKey}
              resultKey={`upcoming_events:${eventKey}`}
              scheduledNow={scheduledNow}
              status={status}
            />
          ),
        }))}
      />
    </section>
  );
}

function DiscoverySection({
  title,
  headingId,
  empty,
  columns = "responsive",
  results,
  surface,
}: {
  title: string;
  headingId?: string;
  empty: string;
  columns?: "responsive" | "single" | "single-xl";
  results: PublicSearchResult[];
  surface: DiscoveryAnalyticsSurface;
}) {
  return (
    <section className={cn(styles.directory, "min-w-0")}>
      {surface === "upcoming_events" ? (
        <DiscoveryEventsHeading title={title} addEvent={<AddEventLink />} />
      ) : (
        <SectionTitle
          className={cn(
            styles.sectionTitle,
            "wrap-anywhere",
            headingId &&
              "control-focus scroll-mt-24 focus-visible:rounded-control focus-visible:outline-accent",
          )}
          id={headingId}
          tabIndex={headingId ? -1 : undefined}
        >
          {title}
        </SectionTitle>
      )}
      <div
        className={cn(
          "mt-3 grid grid-cols-1 gap-x-4",
          columns === "single" ? "divide-y divide-border" : "gap-y-4 lg:grid-cols-2",
          columns === "single-xl" && "xl:grid-cols-1",
        )}
      >
        {results.length === 0 ? (
          <p className="text-sm leading-6 text-muted">{empty}</p>
        ) : (
          results.map((result) => (
            <DiscoveryCard key={`${result.entityType}-${result.slug}`} result={result} surface={surface} />
          ))
        )}
      </div>
    </section>
  );
}

function DiscoveryRetryLink() {
  return (
    // eslint-disable-next-line @next/next/no-html-link-for-pages -- Retry needs a fresh document request for the same URL.
    <a
      className={cn(buttonVariants({ size: "sm", variant: "secondary" }), "min-h-(--bl-control-lg) shrink-0")}
      href="/discovery"
    >
      Retry
    </a>
  );
}

export function DiscoveryBackendNotice({
  hasFeaturedWorlds,
  kind,
}: {
  hasFeaturedWorlds: boolean;
  kind: "missing-url" | "error";
}) {
  const message =
    kind === "missing-url"
      ? "Discovery data is not available in this environment yet."
      : hasFeaturedWorlds
        ? "Directory unavailable"
        : "Discovery data is temporarily unavailable.";
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-panel border border-border bg-surface px-4 py-3 text-sm leading-6 text-foreground">
      <span>{message}</span>
      {kind === "error" ? <DiscoveryRetryLink /> : null}
    </div>
  );
}

type LandingProps = {
  activeWorldStatus: DiscoveryStatus;
  activeWorlds: PublicActiveWorld[];
  data: PublicDiscoveryData;
  now: number;
  status: DiscoveryStatus;
};

function directoryLayout(
  { data, status, activeWorldStatus, activeWorlds }: LandingProps,
  upcomingCount: number,
) {
  const people = {
    headingId: "people",
    title: "People",
    results: data.people,
    empty: "No people are discoverable yet.",
  };
  const communities = {
    headingId: "communities",
    title: "Communities",
    results: data.communities,
    empty: "No communities are discoverable yet.",
  };
  const communitiesFirst = upcomingCount === 0 && data.communities.length > 0;
  const directory = [
    ...(communitiesFirst ? [communities, people] : [people, communities]),
    { headingId: "worlds", title: "Worlds", results: data.worlds, empty: "No worlds are discoverable yet." },
  ];
  const populatedDirectory = directory.filter(({ results }) => results.length > 0);
  const directorySections = populatedDirectory.length > 0 ? populatedDirectory : directory;
  const showDirectoryShortcuts = populatedDirectory.length > 1;
  const singleDirectory =
    status === "live" &&
    activeWorldStatus === "live" &&
    upcomingCount === 0 &&
    activeWorlds.length === 0 &&
    directorySections.length === 1;
  return { populatedDirectory, directorySections, showDirectoryShortcuts, singleDirectory };
}
type DirectoryLayout = ReturnType<typeof directoryLayout>;

function pairHighlights({ status, activeWorldStatus, activeWorlds }: LandingProps, upcomingCount: number) {
  return status === "live" && activeWorldStatus === "live" && upcomingCount === 1 && activeWorlds.length === 1;
}

function landingHighlights(
  { data, now, status, activeWorldStatus, activeWorlds }: LandingProps,
  eventSchedule: DiscoveryEventPreview[] | undefined,
  upcomingCount: number,
  pairUpcomingAndWorld: boolean,
) {
  const singleUpcomingEventPath =
    status === "live" && upcomingCount === 1
      ? eventSchedule
        ? publicEventPath(eventSchedule[0])
        : data.upcomingEvents[0].routePath
      : undefined;
  const upcoming = eventSchedule ? (
    <DiscoveryEventSchedule events={eventSchedule} now={now} />
  ) : upcomingCount > 0 ? (
    <DiscoverySection
      columns={pairUpcomingAndWorld ? "single-xl" : undefined}
      empty="No events"
      results={data.upcomingEvents}
      surface="upcoming_events"
      title="Upcoming events"
    />
  ) : null;
  const featuredWorlds =
    activeWorlds.length > 0 || (status === "live" && activeWorldStatus !== "live") ? (
      <HomeActiveWorldsSection
        paired={pairUpcomingAndWorld}
        singleUpcomingEventPath={singleUpcomingEventPath}
        worlds={activeWorlds}
      />
    ) : null;
  return pairUpcomingAndWorld ? (
    <div
      className={cn(
        styles.featurePair,
        "contents lg:grid lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] lg:items-start lg:gap-6",
      )}
    >
      {upcoming}
      {featuredWorlds}
    </div>
  ) : (
    <>
      {status === "live" ? upcoming : null}
      {featuredWorlds}
    </>
  );
}

function directoryContent(
  { status, data, activeWorlds }: LandingProps,
  { directorySections, showDirectoryShortcuts }: DirectoryLayout,
) {
  return status === "live" ? (
    <section
      className={cn(
        "grid gap-6",
        directorySections.length === 3
          ? "xl:grid-cols-3"
          : directorySections.length === 2
            ? "xl:grid-cols-2"
            : undefined,
        data.people.length > 0 && data.communities.length > 0 && styles.pairedDirectory,
      )}
    >
      {directorySections.map(({ headingId, title, results, empty }) => (
        <DiscoverySection
          key={headingId}
          columns="single"
          empty={empty}
          headingId={showDirectoryShortcuts ? headingId : undefined}
          results={results}
          surface="home"
          title={title}
        />
      ))}
    </section>
  ) : status === "missing-url" && activeWorlds.length > 0 ? (
    <section className="min-w-0 border-t border-border pt-3 sm:pt-6">
      <SectionTitle className={styles.sectionTitle}>Directory</SectionTitle>
      <Notice className="mt-3 sm:mt-6" variant="dashed">
        Unavailable
      </Notice>
    </section>
  ) : null;
}

export function DiscoveryLandingPage(props: LandingProps) {
  const { data, status, activeWorlds } = props;
  const eventSchedule = data.eventSchedule?.length ? data.eventSchedule : undefined;
  const upcomingCount = eventSchedule?.length ?? data.upcomingEvents.length;
  const directory = directoryLayout(props, upcomingCount);
  const { showDirectoryShortcuts, populatedDirectory, singleDirectory } = directory;
  const pairUpcomingAndWorld = pairHighlights(props, upcomingCount);
  return (
    <PageShell className="max-sm:pt-[clamp(6px,calc(36px_-_1rem),20px)] max-sm:pb-5">
      <PageContainer
        className={cn(styles.discovery, "gap-6 sm:gap-8")}
        data-discovery-results
        max={singleDirectory ? "4xl" : "7xl"}
      >
        <DiscoveryResultFocus />

        <section className={cn(styles.intro, "grid min-w-0 grid-cols-1 gap-3 sm:gap-4")}>
          <h1
            className={cn(
              styles.introTitle,
              "text-3xl leading-tight font-semibold tracking-tight wrap-anywhere sm:text-4xl",
            )}
          >
            Discover VR
          </h1>
          <DiscoverySearchForm
            className={cn(styles.searchForm, "w-full")}
            compact="mobile"
            iconSubmit
            placeholder="Search VRDex"
            surface="home"
            tone="default"
          />
        </section>

        {showDirectoryShortcuts ? (
          <nav aria-label="Discovery categories" className="-mt-3 -mb-2 flex flex-wrap gap-x-1 xl:hidden">
            {populatedDirectory.map(({ headingId, title }) => (
              <Link
                className={cn(
                  buttonVariants({ size: "sm", variant: "ghost" }),
                  "min-h-(--bl-control-lg) underline decoration-border-strong underline-offset-4 hover:decoration-current",
                )}
                href={`#${headingId}`}
                data-discovery-category
                key={headingId}
              >
                {title}
              </Link>
            ))}
          </nav>
        ) : null}

        {status === "error" || (status === "missing-url" && activeWorlds.length === 0) ? (
          <DiscoveryBackendNotice hasFeaturedWorlds={activeWorlds.length > 0} kind={status} />
        ) : null}
        {landingHighlights(props, eventSchedule, upcomingCount, pairUpcomingAndWorld)}
        {data.featured.length > 0 ? (
          <DiscoveryFeatureGate flag={FEATURED_DISCOVERY_UI_FLAG}>
            <section className="min-w-0 border-t border-border pt-6">
              <SectionTitle className={styles.sectionTitle}>Featured</SectionTitle>
              <div className="mt-5 grid gap-4 md:grid-cols-2">
                {data.featured.slice(0, 2).map((result) => (
                  <PosterCard key={`${result.entityType}-${result.slug}`} result={result} />
                ))}
              </div>
            </section>
          </DiscoveryFeatureGate>
        ) : null}
        {directoryContent(props, directory)}
        {status === "live" && upcomingCount === 0 ? (
          <section className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-border pt-3">
            <div className="flex min-w-0 flex-[1_1_10rem] items-center gap-2">
              <CalendarDays aria-hidden="true" className="size-(--bl-icon-sm) shrink-0 text-muted" />
              <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-0.5">
                <h2 id="discovery-events" tabIndex={-1} className="text-base font-semibold wrap-anywhere">Upcoming events</h2>
                <p className="text-sm text-muted">No events</p>
                {data.eventSchedule ? <ClearDiscoveryFilter /> : null}
              </div>
            </div>
            <AddEventLink />
          </section>
        ) : null}
      </PageContainer>
    </PageShell>
  );
}

function filterLabel(filter: SearchResultFilter): string {
  switch (filter) {
    case "event":
      return "Events";
    case "person":
      return "People";
    case "community":
      return "Communities";
    case "world":
      return "Worlds";
    default:
      return "All";
  }
}

function searchFilters(activeFilter: SearchResultFilter, query: string) {
  const filters: SearchResultFilter[] = ["all", "event", "person", "community", "world"];
  return (
    <nav
      aria-label="Entity type"
      className="flex flex-wrap gap-x-[3px] border-b border-border min-[360px]:gap-x-1.5 sm:gap-x-2"
    >
      {filters.map((filter) => {
        const active = filter === activeFilter;

        return (
          <Link
            aria-current={active ? "page" : undefined}
            data-search-filter
            className={cn(
              buttonVariants({ size: "sm", variant: "ghost" }),
              styles.searchFilter,
              "min-h-(--bl-control-lg) min-w-(--bl-control-lg) rounded-none border-b-2 border-transparent px-1 max-sm:text-xs sm:px-3",
              active ? "border-accent-strong !text-accent-strong" : "!text-muted hover:!text-foreground",
            )}
            href={searchHref({ filter, query })}
            key={filter}
          >
            {filterLabel(filter)}
          </Link>
        );
      })}
    </nav>
  );
}

function unavailableSearch(status: DiscoveryStatus, activeFilter: SearchResultFilter, query: string) {
  return (
    <Card className="flex flex-wrap items-center justify-between gap-3" surface="dashed">
      <p className="text-pretty font-medium" role="status">
        {status === "missing-url"
          ? "Search data is not available in this environment yet."
          : "Search data is temporarily unavailable."}
      </p>
      {status === "error" ? (
        // Retry needs a fresh request for the same URL.
        <a
          className={cn(buttonVariants({ size: "sm", variant: "secondary" }), "min-h-(--bl-control-lg)")}
          href={searchHref({ filter: activeFilter, query })}
        >
          Retry
        </a>
      ) : null}
    </Card>
  );
}

export function SearchResultsPage({
  activeFilter,
  query,
  referenceTime,
  results,
  status,
}: {
  activeFilter: SearchResultFilter;
  query: string;
  referenceTime: number;
  results: PublicSearchResult[];
  status: DiscoveryStatus;
}) {
  const hasQuery = Boolean(query.trim());
  const inputId = "standard-search-query";
  return (
    <SearchViewShell
      activeView="standard"
      className="max-sm:py-5"
      hasQuery={hasQuery}
      searchControl={
        <div className={styles.standardSearch}>
          <DiscoverySearchForm
            className={styles.searchForm}
            compact
            defaultQuery={query}
            filter={activeFilter}
            inputId={inputId}
            placeholder="Search VRDex"
            surface="search"
            tone="default"
          />
        </div>
      }
    >
      {hasQuery ? (
        <SearchResultsHistory>
          {searchFilters(activeFilter, query)}
          <p
            className="sr-only wrap-anywhere text-sm font-medium text-muted group-has-[[data-search-draft]]/search-view:not-sr-only group-has-[[data-search-draft]]/search-view:pb-2"
            id="search-results-query"
          >
            Results for <span className="font-semibold text-foreground">{query}</span>
          </p>
          {status !== "live" ? (
            unavailableSearch(status, activeFilter, query)
          ) : results.length === 0 ? (
            <Card className="grid justify-items-start gap-2" surface="strong">
              {activeFilter === "all" ? (
                <>
                  <p className="text-pretty font-semibold">No public results matched that search yet.</p>
                  <p className="text-pretty text-sm leading-6 text-muted">
                    Try a community name, DJ alias, world name, event title, genre, or scene term.
                  </p>
                  <EditPublicSearchLink inputId={inputId} />
                </>
              ) : (
                <>
                  <p className="font-semibold">No {filterLabel(activeFilter).toLowerCase()}</p>
                  <Link
                    className={cn(buttonVariants({ size: "sm", variant: "primary" }), "min-h-(--bl-control-lg)")}
                    href={searchHref({ filter: "all", query })}
                  >
                    Search all
                  </Link>
                </>
              )}
            </Card>
          ) : (
            <ItemGroup
              aria-label="Search results"
              className={styles.standardResults}
              data-brand="vrdex"
              data-variant="ruled"
            >
              {results.map((result) => (
                <SearchResultCard
                  key={`${result.entityType}-${result.slug}`}
                  referenceTime={referenceTime}
                  result={result}
                />
              ))}
            </ItemGroup>
          )}
        </SearchResultsHistory>
      ) : null}
      {activeFilter === "event" ? (
        <Link
          className="inline-flex min-h-(--bl-control-lg) w-fit items-center rounded-control text-sm font-medium text-muted underline underline-offset-4 hover:text-foreground control-focus"
          href="/events/new"
        >
          Add event
        </Link>
      ) : null}
    </SearchViewShell>
  );
}
