import { ChevronRight } from "lucide-react";
import { TrackedDiscoveryLink } from "./discovery-analytics";
import { PublicSearchResultDetails } from "./public-search-result-details";
import styles from "./discovery-public-page.module.css";
import { ViewerLocalEventDateTime } from "./viewer-local-event-times";
import { EntityImage } from "@/components/ui/entity-image";
import { ProfileAvatarImage } from "@/components/ui/profile-avatar-image";
import { searchProfileNote, type PublicSearchResult } from "@/lib/public-search";
import { VerifiedTrustMark } from "@/components/ui/verified-trust-mark";
import { defaultAvatarAppearance, type AvatarAppearance } from "@/lib/avatar-appearance";
import { cn } from "@/lib/cn";
import { type DiscoveryAnalyticsSurface } from "@/lib/posthog";

function entityLabel(result: PublicSearchResult): string {
  if (result.entityType === "profile") {
    return result.profileType === "community" ? "Community" : "Person";
  }

  return result.entityType === "event" ? "Event" : "World";
}

function resultSubtitle(result: PublicSearchResult): string | undefined {
  const subtitle = result.subtitle?.trim();

  if (!subtitle) {
    return undefined;
  }

  const label = entityLabel(result).toLowerCase();
  const redundantLabels = [label, `${label} profile`];

  return redundantLabels.includes(subtitle.toLowerCase()) ? undefined : subtitle;
}

function communityImage(result: PublicSearchResult, primaryImageUrl: PublicSearchResult["imageUrl"]) {
  const artwork = result.logoImageUrl ?? primaryImageUrl;
  return (
    <span className="relative shrink-0">
      <EntityImage
        alt=""
        className={cn(
          styles.clubArtwork,
          "rounded-card text-base text-foreground",
          artwork && "bg-transparent",
        )}
        imageClassName="object-contain"
        label={result.title}
        sizes="(min-width: 640px) 88px, 56px"
        src={artwork}
      />
      {result.trustLabel === "claimed_verified" ? (
        <VerifiedTrustMark className="verified-trust-mark--avatar" />
      ) : null}
    </span>
  );
}

function singleProfileImage(
  result: PublicSearchResult,
  primaryImageUrl: PublicSearchResult["imageUrl"],
  useQuietFallback: boolean,
) {
  const size = "size-10 sm:size-14";
  const sizes = "(min-width: 640px) 56px, 40px";
  const imageIsLogoOnly = !result.profileImageUrl && Boolean(result.logoImageUrl);

  return (
    <span className="relative shrink-0">
      {imageIsLogoOnly ? (
        <EntityImage
          className={cn(size, "rounded-card border border-border bg-surface-strong text-xs")}
          fallback="Logo"
          imageClassName="!object-contain p-1"
          label={`${result.title} logo`}
          sizes={sizes}
          src={primaryImageUrl}
        />
      ) : useQuietFallback ? (
        <EntityImage
          alt=""
          className={cn(
            size,
            "rounded-card border border-border bg-surface-strong font-semibold text-foreground",
          )}
          label={result.title}
        />
      ) : (
        <ProfileAvatarImage
          appearance={result.avatarAppearance}
          className={cn(
            size,
            "rounded-card bg-[linear-gradient(135deg,var(--canvas-muted),var(--surface-raised))] text-lg text-foreground",
          )}
          label={result.title}
          sizes={sizes}
          src={primaryImageUrl}
        />
      )}
      {result.trustLabel === "claimed_verified" ? (
        <VerifiedTrustMark className="verified-trust-mark--avatar" />
      ) : null}
    </span>
  );
}

function ResultImage({
  result,
  quietFallback = false,
}: {
  result: PublicSearchResult;
  quietFallback?: boolean;
}) {
  const size = "size-10 sm:size-14";
  const sizes = "(min-width: 640px) 56px, 40px";
  const primaryImageUrl =
    result.entityType === "profile" ? (result.profileImageUrl ?? result.imageUrl) : result.imageUrl;
  const appearance = result.avatarAppearance;
  const useQuietFallback =
    quietFallback &&
    !primaryImageUrl &&
    (!appearance ||
      Object.entries(defaultAvatarAppearance).every(
        ([key, value]) => appearance[key as keyof AvatarAppearance] === value,
      ));
  if (result.profileType === "community") return communityImage(result, primaryImageUrl);
  if (result.entityType !== "profile") {
    return (
      <EntityImage
        className={cn(
          size,
          "rounded-card bg-[linear-gradient(135deg,var(--canvas-muted),var(--surface-raised))] text-lg text-foreground",
        )}
        label={result.title}
        sizes={sizes}
        src={primaryImageUrl}
      />
    );
  }

  if (!result.logoImageUrl || !result.profileImageUrl || result.logoImageUrl === result.profileImageUrl) {
    return singleProfileImage(result, primaryImageUrl, useQuietFallback);
  }
  return (
    <span className="relative grid shrink-0 grid-cols-1 sm:grid-cols-2 sm:gap-1">
      <span className="relative">
        <ProfileAvatarImage
          appearance={result.avatarAppearance}
          className={cn(
            size,
            "rounded-card bg-[linear-gradient(135deg,var(--canvas-muted),var(--surface-raised))] text-lg text-foreground",
          )}
          label={result.title}
          sizes={sizes}
          src={result.profileImageUrl}
        />
        {result.trustLabel === "claimed_verified" ? (
          <VerifiedTrustMark className="verified-trust-mark--avatar" />
        ) : null}
      </span>
      <EntityImage
        className="size-5 rounded-control border border-border bg-surface-strong text-xs max-sm:absolute max-sm:-bottom-1 max-sm:-left-1 max-sm:text-[0.45rem] sm:size-14 sm:rounded-card"
        fallback="Logo"
        imageClassName="!object-contain p-0.5 sm:p-1"
        label={`${result.title} logo`}
        sizes="(min-width: 640px) 56px, 20px"
        src={result.logoImageUrl}
        title="Logo"
      />
    </span>
  );
}

export function DiscoveryCard({
  result,
  surface,
}: {
  result: PublicSearchResult;
  surface: DiscoveryAnalyticsSurface;
}) {
  const subtitle = resultSubtitle(result);

  return (
    <TrackedDiscoveryLink
      className={cn(
        styles.directoryCard,
        "group flex min-w-0 items-center gap-3 transition-colors hover:bg-surface-strong focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent-strong sm:gap-x-4",
      )}
      data-discovery-result={`${surface}:${result.routePath}`}
      eventName={result.entityType === "event" ? "event_card_clicked" : "search_result_clicked"}
      href={result.routePath}
      properties={{
        entity_type: result.entityType,
        profile_type: result.profileType,
        surface,
      }}
    >
      <ResultImage result={result} quietFallback />
      <span className={cn(styles.directoryDetails, "flex min-w-0 flex-1 flex-col gap-1")}>
        {result.startsAt === undefined && result.eventDate === undefined ? null : (
          <ViewerLocalEventDateTime
            className="text-sm font-medium text-accent-strong"
            timestamp={result.startsAt}
            eventDate={result.eventDate}
            scheduleKind={result.scheduleKind}
          />
        )}
        <span className="text-lg leading-snug font-semibold wrap-anywhere group-hover:text-accent-strong">
          {result.title}
        </span>
        {subtitle ? <span className="text-sm text-muted wrap-anywhere">{subtitle}</span> : null}
        {result.summary ? (
          <span
            className={cn(
              "text-sm leading-relaxed text-muted wrap-anywhere",
              result.profileType !== "community" && "line-clamp-2",
            )}
          >
            {result.summary}
          </span>
        ) : null}
      </span>
      <ChevronRight
        aria-hidden="true"
        className="size-4 shrink-0 self-center text-muted group-hover:text-accent-strong"
      />
    </TrackedDiscoveryLink>
  );
}

function SearchResultImage({ result }: { result: PublicSearchResult }) {
  const src = result.imageUrl ?? result.profileImageUrl ?? result.logoImageUrl;
  const logo = Boolean(src && src === result.logoImageUrl && src !== result.profileImageUrl);
  const appearance = result.avatarAppearance;
  const customAppearance =
    appearance &&
    Object.entries(defaultAvatarAppearance).some(
      ([key, value]) => appearance[key as keyof AvatarAppearance] !== value,
    );
  const imageProps = {
    alt: "",
    className: "size-10 rounded-card border border-border bg-surface-strong text-foreground sm:size-14",
    label: result.title,
    sizes: "(min-width: 640px) 56px, 40px",
    src,
  };

  return (
    <span className="relative shrink-0">
      {result.entityType === "profile" && !logo && (src || customAppearance) ? (
        <ProfileAvatarImage {...imageProps} appearance={appearance} />
      ) : (
        <EntityImage {...imageProps} imageClassName={logo ? "!object-contain p-1" : undefined} />
      )}
      {result.entityType === "profile" && result.trustLabel === "claimed_verified" ? (
        <VerifiedTrustMark className="verified-trust-mark--avatar" />
      ) : null}
    </span>
  );
}

function resultEventStatus(result: PublicSearchResult, referenceTime: number) {
  const { endAt, startsAt } = result;
  const hasTimedRange =
    result.entityType === "event" &&
    result.scheduleKind !== "date_only" &&
    startsAt !== undefined &&
    Number.isFinite(startsAt) &&
    endAt !== undefined &&
    Number.isFinite(endAt) &&
    endAt > startsAt;
  return hasTimedRange
    ? endAt < referenceTime
      ? "Ended"
      : startsAt > referenceTime
        ? "Upcoming"
        : "In progress"
    : undefined;
}

function supplementaryRoles(result: PublicSearchResult, subtitle?: string) {
  const shownLabels = [subtitle, result.summary].flatMap(
    (text) =>
      text
        ?.toLowerCase()
        .split(/[|·•\n]/u)
        .map((part) => part.trim()) ?? [],
  );
  return [...new Set([...(result.person?.roleTags ?? []), ...(result.person?.tags ?? [])])]
    .filter((label) => !shownLabels.includes(label.trim().toLowerCase()))
    .slice(0, 3);
}

function resultMetadata(result: PublicSearchResult, referenceTime: number, subtitle: string | undefined) {
  const { startsAt } = result;
  const eventStatus = resultEventStatus(result, referenceTime);
  const trustLabel = searchProfileNote(result.trustLabel);
  return (
    <span className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0 text-xs text-muted sm:text-sm">
      <span className="font-medium text-foreground">{entityLabel(result)}</span>
      {eventStatus ? (
        <span
          className={cn(
            "rounded-control border px-1.5 py-0.5 text-xs leading-4 font-semibold",
            eventStatus === "Ended"
              ? "border-border-strong bg-surface-elevated text-muted"
              : "border-accent/40 bg-accent-muted text-accent-strong",
          )}
        >
          {eventStatus}
        </span>
      ) : null}
      {trustLabel ? <span className="text-xs sm:border-s sm:border-border sm:ps-2">{trustLabel}</span> : null}
      {subtitle ? <span>{subtitle}</span> : null}
      {startsAt === undefined && result.eventDate === undefined ? null : (
        <ViewerLocalEventDateTime
          className={cn("text-sm", eventStatus === "Ended" ? "text-muted" : "text-accent-strong")}
          timestamp={startsAt}
          eventDate={result.eventDate}
          scheduleKind={result.scheduleKind}
        />
      )}
    </span>
  );
}

export function SearchResultCard({
  referenceTime,
  result,
}: {
  referenceTime: number;
  result: PublicSearchResult;
}) {
  const subtitle = resultSubtitle(result);
  const roleLabels = supplementaryRoles(result, subtitle);
  const spreadSummary = result.entityType === "event" && Boolean(result.summary);
  const summary = result.summary ? (
    <span
      className={cn(
        styles.standardResultSummary,
        "line-clamp-2 text-sm leading-5 text-muted [overflow-wrap:anywhere]",
        spreadSummary &&
          "col-start-2 row-start-2 [@media(max-width:360px)]:col-span-full [@media(max-width:360px)]:line-clamp-3 [@media(max-width:360px)]:text-[0.8125rem]",
      )}
    >
      {result.summary}
    </span>
  ) : null;

  return (
    <div data-slot="item" role="listitem">
      <TrackedDiscoveryLink
        className={cn(
          styles.standardResultLink,
          "group flex min-h-11 items-start gap-3 p-3 sm:p-4",
          spreadSummary &&
            "grid grid-cols-[auto_minmax(0,1fr)] gap-y-1 [&>*:first-child]:row-span-2 [@media(max-width:360px)]:[&>*:first-child]:row-span-1 [@media(max-width:360px)]:py-2.5",
          (result.person?.genres.length || result.person?.outboundLinks.length) && "pb-1 sm:pb-2",
        )}
        data-search-result=""
        eventName={result.entityType === "event" ? "event_card_clicked" : "search_result_clicked"}
        href={result.routePath}
        properties={{
          entity_type: result.entityType,
          profile_type: result.profileType,
          surface: "search_results",
        }}
      >
        <SearchResultImage result={result} />
        <span className="flex min-w-0 flex-1 flex-col gap-1 [overflow-wrap:anywhere]">
          <span className="text-xl leading-tight font-semibold text-foreground underline decoration-accent/40 underline-offset-4 group-hover:decoration-accent group-focus-visible:decoration-accent">
            {result.title}
          </span>
          {resultMetadata(result, referenceTime, subtitle)}
          {!spreadSummary ? summary : null}
          {roleLabels.length > 0 ? (
            <span className="text-xs font-semibold text-foreground">{roleLabels.join(" · ")}</span>
          ) : null}
        </span>
        {spreadSummary ? summary : null}
      </TrackedDiscoveryLink>
      {result.person ? <PublicSearchResultDetails person={result.person} slug={result.slug} /> : null}
    </div>
  );
}

function posterCaption(result: PublicSearchResult, className: string) {
  return (
    <span className={className}>
      <span className="block text-3xl font-semibold">{result.title}</span>
      {result.summary ? (
        <span className="mt-3 line-clamp-3 block text-sm leading-6 text-white/76">{result.summary}</span>
      ) : null}
    </span>
  );
}

function FeaturedProfileCard({ result }: { result: PublicSearchResult }) {
  const imageIsLogo =
    Boolean(result.logoImageUrl) &&
    result.imageUrl === result.logoImageUrl &&
    result.logoImageUrl !== result.profileImageUrl;

  return (
    <TrackedDiscoveryLink
      className="group grid h-full min-h-72 min-w-0 overflow-hidden rounded-hero border border-border bg-canvas text-white shadow-hero lg:grid-cols-[18rem_minmax(0,1fr)]"
      eventName="featured_card_clicked"
      href={result.routePath}
      properties={{ entity_type: result.entityType, surface: "featured" }}
    >
      <span className="relative">
        {imageIsLogo ? (
          <EntityImage
            className="aspect-square h-auto w-full rounded-none border border-border bg-surface-strong text-4xl lg:size-72"
            fallback="Logo"
            imageClassName="!object-contain p-4"
            label={`${result.title} logo`}
            sizes="(min-width: 1024px) 288px, (min-width: 768px) 50vw, 100vw"
            src={result.imageUrl}
          />
        ) : (
          <ProfileAvatarImage
            appearance={result.avatarAppearance}
            className="aspect-square h-auto w-full rounded-none bg-media text-4xl text-white lg:size-72"
            label={result.title}
            sizes="(min-width: 1024px) 288px, (min-width: 768px) 50vw, 100vw"
            src={result.imageUrl}
          />
        )}
        {result.trustLabel === "claimed_verified" ? (
          <VerifiedTrustMark className="verified-trust-mark--avatar" />
        ) : null}
      </span>
      {posterCaption(
        result,
        "flex min-w-0 flex-col justify-end bg-[linear-gradient(145deg,var(--background),var(--surface-raised))] p-5",
      )}
    </TrackedDiscoveryLink>
  );
}

export function PosterCard({ result }: { result: PublicSearchResult }) {
  if (result.entityType === "profile") {
    return <FeaturedProfileCard result={result} />;
  }

  return (
    <TrackedDiscoveryLink
      className="group relative grid aspect-[4/3] min-h-72 min-w-0 overflow-hidden rounded-hero border border-border bg-media text-white shadow-hero"
      eventName="featured_card_clicked"
      href={result.routePath}
      properties={{ entity_type: result.entityType, surface: "featured" }}
    >
      <EntityImage
        className="absolute inset-0 size-full rounded-none bg-media text-4xl text-white"
        label={result.title}
        sizes="(min-width: 768px) 50vw, 100vw"
        src={result.imageUrl}
      />
      <span
        aria-hidden="true"
        className="absolute inset-0 bg-[linear-gradient(180deg,color-mix(in_srgb,var(--media)_18%,transparent),color-mix(in_srgb,var(--media)_94%,transparent))]"
      />
      {posterCaption(result, "relative flex flex-col justify-end self-stretch p-5")}
    </TrackedDiscoveryLink>
  );
}
