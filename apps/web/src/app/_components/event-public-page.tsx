"use client";

import { inferLineupEnds } from "@vrdex/api-contracts";
import { useQueries, useQuery } from "convex/react";
import { ArrowUp, ChevronRight } from "lucide-react";
import Link from "next/link";
import { type CSSProperties, useId, useMemo, useState } from "react";
import type { FunctionReturnType } from "convex/server";
import { api } from "@convex-generated-api";
import { EventContributionControls } from "../events/event-contribution-controls";
import {
  actionCardVariants,
  actionLabelClassName,
  actionMetaClassName,
  inlineActionClassName,
} from "@/components/ui/action-card";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EntityImage } from "@/components/ui/entity-image";
import { PageContainer, PageShell } from "@/components/ui/page-shell";
import { PublicBackendNotice } from "./public-backend-notice";
import { initialsFor } from "@/lib/initials";
import { cn } from "@/lib/cn";
import { safeImageBackground } from "@/lib/safe-image";
import { publicEventPath } from "@/lib/event-path";
import { avatarFrameStyle, type AvatarAppearance } from "@/lib/avatar-appearance";
import { EventWatchForEvent } from "./event-live-watch";
import { useCurrentTimestamp } from "./event-watch-surface";
import { EventPublicHero } from "./event-public-hero";
import { useEventLineupReturn } from "./event-lineup-return";
import { useEventOnAir } from "./use-event-on-air";
import { SetRecordings, type RecordingRow } from "./set-recordings";
import { useSetRooms, SetRoom, type RoomProps } from "./set-room";
import { useEventVenueReturn } from "./event-venue-return";
import { LineupBilling } from "./lineup-billing";
import { useFragmentBackFocus } from "./use-fragment-back-focus";
import styles from "./event-public-page.module.css";
import { authoredEventSchedule, isInScheduledWatchWindow, timedEventRuntimeEndAt } from "../../../../../convex/_eventRuntime";
import { ViewerLocalEventTimeRange } from "./viewer-local-event-times";
import { EventScheduleNowLabel } from "./event-preview-card";
import {
  eventLinkPresentation,
  type EventLinkPresentation,
  eventLocations,
  eventLinks,
} from "./event-public-links";

export { EventPreviewCard, EventScheduleNowLabel } from "./event-preview-card";

type EventSourceType = "manual" | "community" | "partner" | "import" | "ai_suggested" | "contributor";
type EventMediaLinkType = "event_page" | "watch" | "stream" | "vrcdn" | "discord" | "ticket" | "other";
type EventMediaLinkPresentation = "open" | "copy";
type ProfileTrustLabel = "community_submitted" | "unclaimed" | "claimed_unverified" | "claimed_verified";

type ProjectedEvent = NonNullable<FunctionReturnType<typeof api.events.getPublicBySlug>>;
export type EventOutboundLinks = ProjectedEvent["participants"][number]["outboundLinks"];

type DiscordTimestampSet = {
  shortTime: string;
  longTime: string;
  shortDate: string;
  longDate: string;
  shortDateTime: string;
  longDateTime: string;
  relative: string;
};

export type PublicEventPreview = {
  slug?: string;
  title: string;
  startAt?: number;
  scheduleKind?: "timed" | "date_only";
  eventDate?: string;
  doorsOpenAt?: number;
  endAt?: number;
  timezone?: string;
  status?: "scheduled" | "cancelled";
  communityName?: string;
  communitySlug?: string;
  summary?: string;
  posterImageUrl?: string;
  bannerImageUrl?: string;
  thumbnailImageUrl?: string;
  communityImageUrl?: string;
  communityAvatarAppearance?: AvatarAppearance;
  source: {
    sourceType: EventSourceType;
    label: string;
    url?: string;
  };
  worlds: Array<{
    slug: string;
    displayName: string;
  }>;
  participantCount: number;
  slotCount: number;
  nextSlots?: Array<{
    startAt: number;
    endAt?: number;
    displayLabel: string;
    roleLabel: string;
    performer?: {
      slug: string;
      displayName: string;
    };
  }>;
};

export type PublicEvent = Omit<PublicEventPreview, "worlds"> & {
  venueLabel?: string;
  lineup?: PublicEventLineupEntry[];
  id: string;
  slug: string;
  seriesId?: string;
  watchSurfaceEnabled: boolean;
  watchMode?: ProjectedEvent["watchMode"];
  authoredBannerImageUrl?: string;
  authoredThumbnailImageUrl?: string;
  authoredMediaLinks: Array<{
    type: EventMediaLinkType;
    label: string;
    url: string;
    presentation: EventMediaLinkPresentation;
  }>;
  mediaLinks: Array<{
    type: EventMediaLinkType;
    label: string;
    url: string;
    presentation: EventMediaLinkPresentation;
  }>;
  worlds: Array<{
    slug: string;
    displayName: string;
    tags: string[];
    summary?: string;
    heroImageUrl?: string;
    association: {
      sourceType: EventSourceType;
      confirmationState: "confirmed" | "unconfirmed";
      confirmedAt?: number;
    };
  }>;
  participants: Array<{
    slug: string;
    displayName: string;
    roleLabel: string;
    outboundLinks?: EventOutboundLinks;
    trustLabel: ProfileTrustLabel;
    imageUrl?: string;
    avatarAppearance?: AvatarAppearance;
    source: {
      sourceType: EventSourceType;
      label: string;
      url?: string;
    };
  }>;
  slots: Array<{
    playbackKey?: string;
    stream?: ProjectedEvent["slots"][number]["stream"];
    position: number;
    startAt: number;
    endAt?: number;
    displayLabel: string;
    roleLabel: string;
    discord: DiscordTimestampSet;
    performer?: {
      slug: string;
      displayName: string;
      outboundLinks?: EventOutboundLinks;
      trustLabel: ProfileTrustLabel;
      imageUrl?: string;
      avatarAppearance?: AvatarAppearance;
    };
    source: {
      sourceType: EventSourceType;
      label: string;
      url?: string;
    };
  }>;
};

const eventPosterOverlay =
  "linear-gradient(135deg, color-mix(in srgb, var(--media) 72%, transparent), color-mix(in srgb, var(--media) 72%, transparent))";

const watchArtScrim = "linear-gradient(180deg, rgb(0 0 0 / 36%), rgb(0 0 0 / 68%))";

function EventAvatar({
  appearance,
  imageUrl,
  label,
}: {
  appearance?: AvatarAppearance;
  imageUrl?: string;
  label: string;
}) {
  return (
    <EntityImage
      alt=""
      className="size-14 rounded-control border border-accent/20 bg-accent/10 text-xs text-accent-strong"
      fallback={initialsFor(label, "V")}
      label={label}
      sizes="56px"
      src={imageUrl}
      style={appearance ? avatarFrameStyle(undefined, appearance) : undefined}
    />
  );
}

export function EventBackendNotice({ kind }: { kind: "missing-url" | "error" }) {
  return <PublicBackendNotice kind={kind} page="event" />;
}

export type PublicEventLineupEntry = {
  performers?: Array<{ label: string; personSlug?: string }>;
  key: string;
  position: number;
  displayLabel: string;
  roleLabel?: string;
  startAt?: number;
  endAt?: number;
  authoredEndAt?: number;
  performer?: PublicEvent["slots"][number]["performer"];
};

/** Legacy payloads remain usable while the backend and web deploy separately. */
export function eventLineupForDisplay(event: PublicEvent): PublicEventLineupEntry[] {
  if (event.lineup !== undefined) return inferLineupEnds(event.lineup, event.endAt);
  const slots = event.scheduleKind === "date_only" ? [] : event.slots;
  const represented = new Set(slots.flatMap((slot) => (slot.performer ? [slot.performer.slug] : [])));
  return inferLineupEnds<PublicEventLineupEntry>(
    [
      ...slots.map((slot) => ({ ...slot, key: slot.playbackKey ?? `slot-${slot.position}-${slot.startAt}` })),
      ...event.participants
        .filter((person) => !represented.has(person.slug))
        .map((person, index) => ({
          key: `person-${person.slug}`,
          position: slots.length + index,
          displayLabel: person.displayName,
          roleLabel: person.roleLabel,
          performer: person,
        })),
    ],
    event.endAt,
  );
}

export function EventPublicPage({ event: initialEvent }: { event: PublicEvent }) {
  const projection = useQuery(api.events.getPublicBySlug, { slug: initialEvent.slug });
  const event = projection === undefined ? initialEvent : projection;
  return event ? <EventPublicPageContent event={event} resolved={projection !== undefined} /> : null;
}

type LineupReturn = ReturnType<typeof useEventLineupReturn>;

function soloPerformer(row: PublicEventLineupEntry) {
  const credits = row.performers;
  const soloCredit = credits?.length === 1 && credits[0].label === row.displayLabel ? credits[0] : undefined;
  return (credits?.length ?? 0) > 1 ? undefined : (row.performer?.slug ?? soloCredit?.personSlug);
}

function lineupBilling(
  row: PublicEventLineupEntry,
  soloSlug: string | undefined,
  metadataId: string | undefined,
  rememberLineupRow: LineupReturn["rememberLineupRow"],
) {
  const credits = row.performers;
  return (
    <span className={cn(styles.billing, soloSlug && inlineActionClassName)}>
      {!soloSlug && credits?.length ? (
        <LineupBilling
          attachPunctuation
          label={row.displayLabel}
          people={credits}
          renderPerson={(person, punctuation) =>
            person.personSlug ? (
              <Link
                aria-describedby={metadataId}
                aria-label={person.label}
                className={styles.credit}
                href={`/${person.personSlug}`}
                onClick={(event) => rememberLineupRow(row.key, event)}
              >
                <span className={inlineActionClassName}>{person.label}</span>
                {punctuation}
              </Link>
            ) : (
              person.label + punctuation
            )
          }
        />
      ) : (
        row.displayLabel
      )}
    </span>
  );
}

type CurrentLabel = "On air" | "Scheduled now";

function useLineupRecordings(event: PublicEvent, hasSets: boolean) {
  // An unavailable recordings query (including during a rolling deploy)
  // must not take down the published schedule.
  const recordingQueries = useMemo((): Parameters<typeof useQueries>[0] => hasSets
    ? { links: { query: api.eventSets.forLineup, args: { slug: event.slug } } }
    : {}, [event.slug, hasSets]);
  const { links } = useQueries(recordingQueries) as { links?: FunctionReturnType<typeof api.eventSets.forLineup> | Error };
  return links instanceof Error ? undefined : links;
}

function lineupWatchWindow(event: PublicEvent, resolved: boolean, hasSets: boolean) {
  return resolved && hasSets && event.watchSurfaceEnabled && event.watchMode !== "performer_sequence"
    && event.scheduleKind !== "date_only" && event.startAt !== undefined
    ? { doorsOpenAt: event.doorsOpenAt, startAt: event.startAt, endAt: event.endAt } : null;
}

function useCurrentLineupRow(
  event: PublicEvent,
  lineup: PublicEventLineupEntry[],
  watchWindow: ReturnType<typeof lineupWatchWindow>,
) {
  const authoredRows = (event.lineup ?? []).flatMap(({ key, displayLabel, startAt, authoredEndAt: endAt }) => {
    if (
      startAt === undefined ||
      !Number.isFinite(startAt) ||
      endAt === undefined ||
      !Number.isFinite(endAt) ||
      endAt <= startAt
    )
      return [];
    return [{ key, displayLabel, startAt, endAt }];
  });
  const now = useCurrentTimestamp([
    event.startAt ?? Infinity,
    event.endAt === undefined ? Infinity : event.endAt + 1,
    ...(watchWindow ? [watchWindow.doorsOpenAt ?? watchWindow.startAt, timedEventRuntimeEndAt(watchWindow) + 1] : []),
    ...authoredRows.flatMap((row) => [row.startAt, row.endAt]),
  ]);
  const onAirKey = useEventOnAir(event.id,
    watchWindow && isInScheduledWatchWindow({ ...watchWindow, now }) ? event.slug : undefined);
  const onAir = lineup.find(row => row.key === onAirKey && row.startAt !== undefined);
  const scheduledRows =
    now !== null && authoredEventSchedule(event, now).scheduledNow
      ? authoredRows.filter((row) => row.startAt <= now && now < row.endAt)
      : [];
  const scheduledRow = scheduledRows.length === 1 ? scheduledRows[0] : undefined;
  return { onAir, scheduledRow };
}

function lineupMetadata(
  row: PublicEventLineupEntry,
  metadataId: string | undefined,
  roleLabel: string | undefined,
  hideRole: boolean,
  currentLabel: CurrentLabel | undefined,
) {
  if (!metadataId) return null;
  return (
    <div className={styles.lineupMeta} id={metadataId}>
      {currentLabel || roleLabel ? (
        <span className={hideRole && !currentLabel ? "contents" : styles.lineupNotes}>
          {currentLabel ? <span className={styles.currentSlot}>{currentLabel}</span> : null}
          {roleLabel ? <span className={hideRole ? "sr-only" : "text-muted"}>{roleLabel}</span> : null}
        </span>
      ) : null}
      {row.startAt !== undefined ? (
        <ViewerLocalEventTimeRange
          className={styles.setTime}
          disambiguateOffset
          endAt={row.endAt}
          startAt={row.startAt}
        />
      ) : null}
    </div>
  );
}

function currentRowAria(label: CurrentLabel | undefined) {
  if (!label) return undefined;
  return label === "On air" ? "true" : "time";
}

function lineupItem(
  row: PublicEventLineupEntry,
  index: number,
  currentLabel: CurrentLabel | undefined,
  slug: string,
  links: RecordingRow | undefined,
  room: RoomProps | undefined,
  repeatedTimedDj: boolean,
  lineupMetadataId: string,
  rememberLineupRow: LineupReturn["rememberLineupRow"],
) {
  const roleLabel = row.roleLabel?.trim().toLowerCase() === "participant" ? undefined : row.roleLabel;
  const hideRole = repeatedTimedDj && roleLabel?.trim() === "DJ";
  const metadataId = roleLabel || row.startAt !== undefined ? `${lineupMetadataId}-${index}` : undefined;
  const soloSlug = soloPerformer(row);
  const content = (
    <>
      {lineupBilling(row, soloSlug, metadataId, rememberLineupRow)}
      {lineupMetadata(row, metadataId, roleLabel, hideRole, currentLabel)}
      {row.performer?.imageUrl || row.performer?.avatarAppearance ? (
        <span className={styles.portrait}>
          <EventAvatar
            appearance={row.performer.avatarAppearance}
            imageUrl={row.performer.imageUrl}
            label={row.displayLabel}
          />
        </span>
      ) : null}
    </>
  );

  return (
    <li
      tabIndex={-1}
      id={row.startAt === undefined ? undefined : "set-" + row.key}
      aria-current={currentRowAria(currentLabel)}
      data-lineup-row={row.key}
      key={row.key}
    >
      {soloSlug ? (
        <Link
          aria-label={row.displayLabel}
          aria-describedby={metadataId}
          className={styles.lineupEntry}
          href={`/${soloSlug}`}
          onClick={(event) => rememberLineupRow(row.key, event)}
        >
          {content}
        </Link>
      ) : (
        <div className={styles.lineupEntry}>{content}</div>
      )}
      {room ? <SetRoom {...room} /> : null}
      {links ? <SetRecordings slug={slug} row={links} /> : null}
    </li>
  );
}

function EventPublicLineup({
  event,
  resolved,
  lineup,
  listRef,
  rememberLineupRow,
}: {
  event: PublicEvent;
  resolved: boolean;
  lineup: PublicEventLineupEntry[];
} & Pick<ReturnType<typeof useEventLineupReturn>, "listRef" | "rememberLineupRow">) {
  const lineupMetadataId = useId();
  const hasSets = event.status === "scheduled" && Boolean(event.lineup?.some(row => row.startAt !== undefined));
  const recordings = useLineupRecordings(event, hasSets);
  const rooms = useSetRooms(event.id, hasSets ? event.slug : undefined);
  const watchWindow = lineupWatchWindow(event, resolved, hasSets);
  const { onAir, scheduledRow } = useCurrentLineupRow(event, lineup, watchWindow);
  const current = onAir ?? scheduledRow;
  const label = onAir ? "On air" : "Scheduled now";
  const djRows = lineup.filter((row) => row.roleLabel?.trim() === "DJ");
  const repeatedTimedDj = djRows.length > 1 && djRows.every((row) => row.startAt !== undefined);

  return (
    <Card className={styles.lineup} surface="white">
      <div className="flex flex-wrap items-center justify-between gap-2 sm:justify-start sm:gap-4">
        <h2
          className={cn(styles.lineupTitle, "scroll-mt-24 text-xl font-semibold tracking-tight")}
          id="event-lineup"
          tabIndex={-1}
        >
          Lineup
        </h2>
        <Link
          className={cn(
            styles.watchReturn,
            buttonVariants({ variant: "secondary", size: "sm" }),
            "min-h-11 min-w-11 shrink-0 gap-1.5 border-border-strong py-0 sm:min-h-7",
          )}
          href="#event-watch"
          data-managed-fragment
        >
          <ArrowUp aria-hidden="true" className="size-3.5" />
          Watch
        </Link>
      </div>
      {current && lineup.length > 4 ? (
        <p className="mt-2 flex flex-wrap items-center gap-2 text-sm" role="status">
          <EventScheduleNowLabel label={label} />
          <strong className="min-w-0 [overflow-wrap:anywhere]">{current.displayLabel}</strong>
          {!onAir && scheduledRow ? (
            <ViewerLocalEventTimeRange
              className={cn(styles.summaryTime, "text-muted")}
              disambiguateOffset
              endAt={scheduledRow.endAt}
              startAt={scheduledRow.startAt}
            />
          ) : null}
        </p>
      ) : null}
      <ol ref={listRef} className="mt-2 divide-y divide-border">
        {lineup.map((row, index) =>
          lineupItem(
            row,
            index,
            row.key === current?.key ? label : undefined,
            event.slug,
            recordings?.find(item => item.eventId === event.id && item.setId === row.key),
            rooms.get(row.key),
            repeatedTimedDj,
            lineupMetadataId,
            rememberLineupRow,
          ),
        )}
      </ol>
    </Card>
  );
}

function eventArtwork(event: PublicEvent) {
  const bannerStyle = safeImageBackground(event.bannerImageUrl, eventPosterOverlay);
  const watchBannerArt = safeImageBackground(event.bannerImageUrl, watchArtScrim);
  const watchPosterArt = safeImageBackground(event.posterImageUrl, watchArtScrim);
  const watchArt = watchBannerArt ?? watchPosterArt;
  const desktopWatchArt =
    watchBannerArt && watchBannerArt.backgroundImage !== watchPosterArt?.backgroundImage
      ? watchBannerArt
      : undefined;
  return { bannerStyle, watchArt, desktopWatchArt };
}

function hostPlacement(event: PublicEvent, hasLocationLinks: boolean) {
  const showHostBeforePoster =
    !hasLocationLinks && !event.watchSurfaceEnabled && Boolean(event.posterImageUrl && event.communitySlug);
  const hasCompactHost =
    showHostBeforePoster || (hasLocationLinks && Boolean(event.communitySlug || event.communityName));
  return { showHostBeforePoster, hasCompactHost };
}

function standaloneHostLayout(
  event: PublicEvent,
  lineup: PublicEventLineupEntry[],
  { bannerStyle }: ReturnType<typeof eventArtwork>,
  { seriesPath, sourceUrl }: EventLinkPresentation,
) {
  return (
    Boolean(event.communitySlug || event.communityName) &&
    !bannerStyle &&
    !event.posterImageUrl &&
    !event.watchSurfaceEnabled &&
    event.worlds.length === 0 &&
    lineup.length === 0 &&
    event.slots.length === 0 &&
    !seriesPath &&
    !sourceUrl &&
    event.mediaLinks.length === 0
  );
}

function eventHost(event: PublicEvent, standaloneHost: boolean, showHostBeforePoster: boolean) {
  return event.communitySlug ? (
    <Link
      className={cn(
        actionCardVariants({ variant: standaloneHost ? "surface" : "accent" }),
        "flex items-center gap-3",
        showHostBeforePoster && "max-sm:border-accent/50",
        standaloneHost &&
          "max-w-full justify-self-start focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus",
      )}
      href={`/${event.communitySlug}`}
    >
      <EventAvatar
        appearance={event.communityAvatarAppearance}
        imageUrl={event.communityImageUrl}
        label={event.communityName ?? "Community profile"}
      />
      <span className="min-w-0 [overflow-wrap:anywhere]">
        <span className={actionLabelClassName}>{event.communityName ?? "Community profile"}</span>
        <span className={actionMetaClassName}>Host</span>
      </span>
      {showHostBeforePoster ? (
        <ChevronRight aria-hidden="true" className="ml-auto size-4 shrink-0 text-accent-strong sm:hidden" />
      ) : null}
    </Link>
  ) : event.communityName ? (
    <div
      className={cn(
        "rounded-control border border-border bg-surface px-4 py-3 font-medium",
        standaloneHost && "max-w-full justify-self-start [overflow-wrap:anywhere]",
      )}
    >
      {event.communityName}
    </div>
  ) : (
    <Card surface="white">
      <p className="leading-6 text-muted">No host listed.</p>
    </Card>
  );
}

function eventMedia(
  event: PublicEvent,
  lineup: PublicEventLineupEntry[],
  artwork: ReturnType<typeof eventArtwork>,
  links: EventLinkPresentation,
  posterRef: LineupReturn["posterRef"],
) {
  const { watchArt, desktopWatchArt } = artwork;
  const { showHostBeforePoster, hasCompactHost } = hostPlacement(event, links.hasLocationLinks);
  const standaloneHost = standaloneHostLayout(event, lineup, artwork, links);
  const hostDetails = eventHost(event, standaloneHost, showHostBeforePoster);
  return (
    <section className={cn(styles.media, "grid grid-cols-[minmax(0,1fr)] items-start gap-4")}>
      <div className={styles.lead}>
        <div
          aria-label="Watch"
          className={cn(
            styles.watch,
            "scroll-mt-24 focus-visible:rounded-card focus-visible:outline-2 focus-visible:outline-accent max-sm:scroll-mt-[4.5rem]",
          )}
          id="event-watch"
          role="region"
          tabIndex={-1}
          style={
            watchArt
              ? ({
                  "--event-watch-art": watchArt.backgroundImage,
                  "--event-watch-desktop-art": desktopWatchArt?.backgroundImage,
                } as CSSProperties)
              : undefined
          }
        >
          <EventWatchForEvent event={event} />
        </div>
        {eventLocations(event, links)}
        {hasCompactHost ? <div className={cn(styles.mobileHost, "mt-2 sm:hidden")}>{hostDetails}</div> : null}
      </div>
      {event.posterImageUrl ? (
        <div className={cn(styles.poster, "lg:sticky lg:top-6")}>
          <a
            href={event.posterImageUrl}
            target="_blank"
            rel="noreferrer"
            className="block overflow-hidden rounded-card border border-border bg-surface"
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              ref={posterRef}
              src={event.posterImageUrl}
              alt={event.title + " poster"}
              className="h-auto w-full object-contain"
            />
          </a>
        </div>
      ) : null}

      {standaloneHost ? (
        hostDetails
      ) : (
        <div className={cn(styles.details, "text-sm", hasCompactHost && "max-sm:hidden")}>{hostDetails}</div>
      )}
    </section>
  );
}

function EventPublicPageContent({ event, resolved }: { event: PublicEvent; resolved: boolean }) {
  const [reportOpen, setReportOpen] = useState(false);
  const fragmentScope = useFragmentBackFocus<HTMLDivElement>();
  const canHost = useQuery(
    api.events.getHostAccess,
    event.communitySlug ? { slug: event.slug, communitySlug: event.communitySlug } : "skip",
  );
  const lineup = eventLineupForDisplay(event);
  const { listRef, posterRef, rememberLineupRow } = useEventLineupReturn(event.slug, event.posterImageUrl);
  const artwork = eventArtwork(event);
  const { bannerStyle } = artwork;
  const links = eventLinkPresentation(event);
  const { seriesPath, linksLabel } = links;
  const eventPath = publicEventPath(event);
  useEventVenueReturn(fragmentScope, eventPath ?? event.slug);
  return (
    <PageShell
      className={cn(styles.page, "pt-[var(--event-mobile-space,0.75rem)] pb-3 sm:py-6 lg:py-7")}
      tone="event"
    >
      <PageContainer className="gap-[var(--event-mobile-space,0.75rem)] sm:gap-5" ref={fragmentScope}>
        <EventPublicHero
          bannerStyle={bannerStyle}
          canHost={canHost === true}
          event={event}
          eventPath={eventPath}
          hasLineup={lineup.length > 0}
          linksLabel={linksLabel}
          seriesPath={seriesPath}
          onReport={() => setReportOpen(true)}
        />

        {event.source.sourceType === "contributor" ? (
          <p className="text-sm text-muted">{event.source.label}</p>
        ) : null}
        <EventContributionControls
          eventId={event.id}
          reportOpen={reportOpen}
          onReportClose={() => setReportOpen(false)}
        />
        <div className={styles.eventBody}>
          {eventMedia(event, lineup, artwork, links, posterRef)}
          {lineup.length > 0 ? (
            <EventPublicLineup
              event={event}
              resolved={resolved}
              lineup={lineup}
              listRef={listRef}
              rememberLineupRow={rememberLineupRow}
            />
          ) : null}
        </div>

        {eventLinks(links)}
      </PageContainer>
    </PageShell>
  );
}
