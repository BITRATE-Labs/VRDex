import { ExternalLink } from "lucide-react";
import Link from "next/link";
import { useId } from "react";
import { cn } from "@/lib/cn";
import { safeImageBackground } from "@/lib/safe-image";
import { publicEventPath } from "@/lib/event-path";
import { ViewerLocalEventDateTime } from "./viewer-local-event-times";
import { type PublicEventPreview } from "./event-public-page";
import { parseHttpsUrl } from "./event-public-links";

const eventPreviewOverlay =
  "linear-gradient(135deg, color-mix(in srgb, var(--media) 72%, transparent), color-mix(in srgb, var(--media) 69%, transparent))";

export function UnconfirmedAppearance({ id }: { id?: string }) {
  return <span id={id} className="block wrap-anywhere text-xs font-medium text-foreground">Unconfirmed appearance</span>;
}

export function EventScheduleNowLabel({
  onArtwork = false,
  label = "Now",
}: {
  onArtwork?: boolean;
  label?: "Now" | "Scheduled now" | "On air";
}) {
  return (
    <span
      className={cn(
        "inline-block rounded-control border px-2 py-0.5 text-sm font-bold leading-5",
        onArtwork
          ? "border-sky-200 bg-sky-200 text-slate-950"
          : "border-accent/80 bg-accent-muted text-accent-strong",
      )}
    >
      {label}
    </span>
  );
}

type PreviewProps = {
  event: PublicEventPreview;
  variant?: "default" | "series" | "community";
  seriesSummary?: string;
  scheduledNow?: boolean;
  yearReferenceAt?: number;
};

function previewPresentation(
  { event, variant = "default", seriesSummary, scheduledNow = false, yearReferenceAt }: PreviewProps,
  titleId: string,
) {
  const dateId = titleId + "-date";
  const sourceUrl = parseHttpsUrl(event.source.url)?.href;
  const thumbnailStyle = safeImageBackground(event.thumbnailImageUrl, eventPreviewOverlay);
  const details = event.worlds.map((world) => world.displayName);
  const eventPath = publicEventPath(event);
  const isSeries = variant === "series";
  const hasDate =
    event.startAt !== undefined || (event.scheduleKind === "date_only" && event.eventDate !== undefined);
  const hasSeriesDate = isSeries && hasDate;
  const hasDatedTitle = hasSeriesDate && Boolean(eventPath);
  const summary = isSeries && event.summary === seriesSummary ? undefined : event.summary;
  const dateTime = (
    <ViewerLocalEventDateTime
      timestamp={event.startAt}
      eventDate={event.eventDate}
      scheduleKind={event.scheduleKind}
      yearReferenceAt={yearReferenceAt}
    />
  );
  const useThemeColors = !thumbnailStyle;
  const compactWithoutArtwork = !isSeries && useThemeColors;
  return {
    event,
    variant,
    scheduledNow,
    titleId,
    dateId,
    appearanceId: event.appearanceConfirmed === false ? titleId + "-appearance" : undefined,
    sourceUrl,
    thumbnailStyle,
    details,
    eventPath,
    isSeries,
    hasDate,
    hasSeriesDate,
    hasDatedTitle,
    summary,
    dateTime,
    useThemeColors,
    compactWithoutArtwork,
  };
}

type Preview = ReturnType<typeof previewPresentation>;

function previewDate({
  event,
  scheduledNow,
  hasSeriesDate,
  hasDatedTitle,
  dateId,
  dateTime,
  useThemeColors,
  isSeries,
  compactWithoutArtwork,
}: Preview) {
  return (
    <div
      className={cn(
        "flex flex-wrap items-center text-sm font-medium",
        isSeries || compactWithoutArtwork ? "gap-x-3 gap-y-1" : "gap-x-4 gap-y-1",
        useThemeColors ? "text-muted" : "text-white/84",
      )}
    >
      {scheduledNow ? <EventScheduleNowLabel onArtwork={!useThemeColors} /> : null}
      {hasSeriesDate ? (
        <span
          className={cn(
            "text-lg font-semibold leading-tight",
            useThemeColors ? "text-foreground" : "text-white",
          )}
          id={hasDatedTitle ? dateId : undefined}
        >
          {dateTime}
        </span>
      ) : (
        dateTime
      )}
      {doorsTime(event, compactWithoutArtwork)}
      {!compactWithoutArtwork && event.communityName ? (
        <span className={isSeries ? undefined : "min-w-0 font-normal [overflow-wrap:anywhere]"}>
          {event.communityName}
        </span>
      ) : null}
    </div>
  );
}

function doorsTime(event: PublicEventPreview, compactWithoutArtwork: boolean) {
  return event.startAt !== undefined && event.doorsOpenAt !== undefined && event.doorsOpenAt < event.startAt ? (
    <span className={compactWithoutArtwork ? "sm:border-s sm:border-border-strong sm:ps-3" : undefined}>
      Doors <ViewerLocalEventDateTime timestamp={event.doorsOpenAt} compactRelativeTo={event.startAt} />
    </span>
  ) : null;
}

function previewLink({
  event,
  variant,
  eventPath,
  compactWithoutArtwork,
  isSeries,
  hasDatedTitle,
  titleId,
  dateId,
  appearanceId,
}: Preview) {
  return eventPath ? (
    <Link
      className={cn(
        "control-focus rounded-sm underline decoration-1 hover:decoration-2 focus-visible:outline-offset-4 focus-visible:outline-current",
        compactWithoutArtwork ? "underline-offset-[6px]" : "underline-offset-4",
        variant === "default" && "sm:block",
        !isSeries &&
          "max-sm:flex max-sm:min-h-(--bl-control-lg) max-sm:min-w-(--bl-control-lg) max-sm:items-center max-sm:[overflow-wrap:anywhere]",
      )}
      href={eventPath}
      data-profile-event={variant === "community" || undefined}
      id={hasDatedTitle ? titleId : undefined}
      aria-labelledby={hasDatedTitle ? titleId + " " + dateId : undefined}
      aria-describedby={appearanceId}
    >
      {event.title}
    </Link>
  ) : (
    event.title
  );
}

function previewHeading(preview: Preview) {
  const { isSeries, compactWithoutArtwork, hasDate } = preview;
  return (
    <h3
      className={cn(
        isSeries ? "mt-2 text-base font-medium [overflow-wrap:anywhere]" : "font-semibold tracking-[-0.04em]",
        !isSeries && (compactWithoutArtwork ? "text-xl sm:text-2xl" : "text-2xl"),
        compactWithoutArtwork && "break-words",
        compactWithoutArtwork && hasDate && "mt-2",
        !isSeries && !compactWithoutArtwork && "mt-4",
      )}
    >
      {previewLink(preview)}
    </h3>
  );
}

function previewDetails({
  event,
  variant,
  details,
  summary,
  sourceUrl,
  appearanceId,
  isSeries,
  compactWithoutArtwork,
}: Preview) {
  return (
    <div
      className={cn(
        "grid px-4",
        isSeries ? "gap-2 py-2.5" : compactWithoutArtwork ? "gap-2 pb-4 pt-3" : "gap-3 py-4",
      )}
    >
      {summary ? <p className="leading-6 text-muted">{summary}</p> : null}
      <div
        className={cn(
          "flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted",
          variant === "community" && "max-sm:items-center",
        )}
      >
        {appearanceId ? <UnconfirmedAppearance id={appearanceId} /> : null}
        {details.map((detail) => (
          <span key={detail}>{detail}</span>
        ))}
        {sourceUrl ? (
          <a
            className={cn(
              "control-focus inline-flex min-w-0 items-center gap-1 font-medium text-accent-strong underline decoration-accent/35 underline-offset-4 [overflow-wrap:anywhere]",
              compactWithoutArtwork && "min-h-6 text-sm",
              variant === "community" && "max-sm:min-h-(--bl-control-lg) max-sm:min-w-(--bl-control-lg)",
            )}
            href={sourceUrl}
            rel="noreferrer"
            target="_blank"
          >
            {event.source.label}
            <ExternalLink aria-hidden="true" className="size-3 shrink-0" />
          </a>
        ) : (
          <span>{event.source.label}</span>
        )}
      </div>
    </div>
  );
}

export function EventPreviewCard(props: PreviewProps) {
  const titleId = useId();
  const preview = previewPresentation(props, titleId);
  const { event, compactWithoutArtwork, isSeries, useThemeColors, thumbnailStyle, hasDate } = preview;
  return (
    <article
      className={cn(
        "group overflow-hidden rounded-card border border-border bg-surface-strong text-sm transition hover:-translate-y-0.5",
        compactWithoutArtwork && "self-start",
      )}
    >
      <div
        className={cn(
          "px-4",
          !compactWithoutArtwork &&
            "bg-[linear-gradient(135deg,var(--canvas-muted),var(--surface-raised))] bg-cover bg-center",
          isSeries ? "py-3" : compactWithoutArtwork ? "pt-4" : "min-h-28 py-4",
          useThemeColors ? "text-foreground" : "bg-media text-white",
        )}
        style={thumbnailStyle}
      >
        {!compactWithoutArtwork || hasDate ? previewDate(preview) : null}
        {previewHeading(preview)}
        {compactWithoutArtwork && event.communityName ? (
          <p className="mt-2 break-words text-sm font-medium text-muted">{event.communityName}</p>
        ) : null}
      </div>
      {previewDetails(preview)}
    </article>
  );
}
