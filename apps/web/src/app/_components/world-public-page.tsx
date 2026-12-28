import { ChevronRight, ExternalLink, MapPin } from "lucide-react";
import Link from "next/link";
import { EntityImage } from "@/components/ui/entity-image";
import { PublicBackendNotice } from "./public-backend-notice";
import { Card, Eyebrow, SectionTitle } from "@/components/ui/card";
import { PageContainer, PageShell } from "@/components/ui/page-shell";
import { cn } from "@/lib/cn";
import { publicEventPath } from "@/lib/event-path";
import { safeImageBackground } from "@/lib/safe-image";
import { ViewerLocalEventDateTime } from "./viewer-local-event-times";
import { WorldEventsFocus } from "./world-events-focus";
import { type WorldCreatorRole, worldCreatorRoleLabel } from "./world-credit";
import {
  PillList,
  safeHttpsUrl,
  worldPresentation,
  type WorldPresentation,
  WorldHero,
  WorldLinks,
} from "./world-public-hero";

type WorldVisibilityStatus = "unknown" | "private" | "community_labs" | "public";
type PlatformCompatibility = "pc" | "android" | "ios";

type WorldLinkType =
  | "vrchat_world"
  | "website"
  | "gumroad"
  | "jinxxy"
  | "payhip"
  | "woocommerce"
  | "kofi"
  | "patreon"
  | "commissions"
  | "generic_store"
  | "other";
type WorldLinkSource = "owner_authored" | "reviewed" | "partner_provided" | "community_submitted";
type EventSourceType = "manual" | "community" | "partner" | "import" | "ai_suggested" | "contributor";

type PublicWorldEventPreview = {
  slug?: string;
  communitySlug?: string;
  title: string;
  startAt?: number;
  eventDate?: string;
  scheduleKind?: "timed" | "date_only";
  doorsOpenAt?: number;
  endAt?: number;
  timezone?: string;
  communityName?: string;
  summary?: string;
  posterImageUrl?: string;
  bannerImageUrl?: string;
  thumbnailImageUrl?: string;
  mediaLinks: Array<{
    type: "event_page" | "watch" | "stream" | "vrcdn" | "discord" | "ticket" | "other";
    label: string;
    url: string;
    presentation: "open" | "copy";
  }>;
  source: {
    sourceType: EventSourceType;
    label: string;
    url?: string;
  };
  worldAssociation: {
    sourceType: EventSourceType;
    confirmationState: "confirmed";
    confirmedAt?: number;
  };
};

export type PublicWorld = {
  slug: string;
  displayName: string;
  tags: string[];
  summary?: string;
  description?: string;
  vrchatWorldId?: string;
  canonicalVrchatWorldUrl?: string;
  sourceUrl?: string;
  visibilityStatus: WorldVisibilityStatus;
  platformCompatibility: PlatformCompatibility[];
  heroImageUrl?: string;
  media: Array<{
    kind: "image" | "video" | "link";
    url: string;
    label?: string;
    credit?: string;
  }>;
  creatorAttributions: Array<{
    role: WorldCreatorRole;
    displayName: string;
    profileSlug?: string;
    profileType?: "person" | "community";
    sourceLabel?: string;
    imageUrl?: string;
  }>;
  outboundLinks: Array<{
    type: WorldLinkType;
    label: string;
    url: string;
    source: WorldLinkSource;
  }>;
  source?: {
    sourceType: "owner" | "community" | "partner" | "moderator" | "import";
    label: string;
    url?: string;
    confirmedAt?: number;
  };
  eventContext: {
    upcoming: PublicWorldEventPreview[];
    recent: PublicWorldEventPreview[];
  };
};

// Keep event text legible over artwork in either theme.
const worldEventArtworkOverlay =
  "linear-gradient(135deg, var(--surface-strong) 30%, color-mix(in srgb, var(--surface-strong) 88%, transparent))";

function WorldEventBucket({ heading, events }: { heading: string; events: PublicWorldEventPreview[] }) {
  return (
    <section className="grid min-w-0 content-start gap-3">
      <h3 className="text-base font-semibold text-foreground">{heading}</h3>
      {events.map((event) => {
        const sourceUrl = event.source.url ? safeHttpsUrl(event.source.url) : null;
        const eventPath = publicEventPath(event);
        const artworkStyle = safeImageBackground(event.thumbnailImageUrl, worldEventArtworkOverlay);

        return (
          <article
            className="min-w-0 rounded-card border border-border bg-surface-strong bg-cover bg-center p-3 text-sm sm:p-4"
            key={`${event.slug ?? event.title}-${event.eventDate ?? event.startAt}`}
            style={artworkStyle}
          >
            <h4 className="break-words font-semibold leading-snug tracking-[-0.03em]">
              {eventPath ? (
                <Link
                  className="inline-flex min-h-11 min-w-11 max-w-full items-center gap-2 rounded-control text-lg text-accent-strong underline decoration-accent/45 underline-offset-4 hover:decoration-current focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent max-sm:flex max-sm:justify-between"
                  href={eventPath}
                >
                  <span className="min-w-0 [overflow-wrap:anywhere]">{event.title}</span>
                  <ChevronRight aria-hidden="true" className="size-4 shrink-0" />
                </Link>
              ) : (
                <span className="flex min-h-11 items-center text-base">{event.title}</span>
              )}
            </h4>
            <div className="mt-1.5 grid gap-1">
              <ViewerLocalEventDateTime
                className="min-w-0 break-words text-sm font-semibold text-foreground"
                timestamp={event.startAt}
                eventDate={event.eventDate}
                scheduleKind={event.scheduleKind}
              />
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
                <span className="inline-flex items-center gap-1">
                  <MapPin aria-hidden="true" className="size-3.5 shrink-0" />
                  Confirmed venue
                </span>
                {event.mediaLinks.length > 0 ? (
                  <span className="border-s border-border-strong ps-3">
                    {event.mediaLinks.length} media link{event.mediaLinks.length === 1 ? "" : "s"}
                  </span>
                ) : null}
              </div>
            </div>
            {event.communityName ? <p className="mt-1 text-muted">Hosted by {event.communityName}</p> : null}
            <div className="mt-2 break-words text-xs text-muted">
              {sourceUrl ? (
                <a
                  className="inline-flex min-h-11 min-w-11 max-w-full items-center gap-1.5 rounded-control text-sm font-medium text-muted underline decoration-border-strong underline-offset-4 hover:text-accent-strong hover:decoration-current focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                  href={sourceUrl}
                  rel="noreferrer"
                  target="_blank"
                >
                  <span className="min-w-0 [overflow-wrap:anywhere]">{event.source.label}</span>
                  <ExternalLink aria-hidden="true" className="size-3.5 shrink-0" />
                </a>
              ) : (
                <span>{event.source.label}</span>
              )}
            </div>
            {event.summary ? <p className="mt-2 break-words leading-6 text-muted">{event.summary}</p> : null}
          </article>
        );
      })}
    </section>
  );
}

export function WorldBackendNotice({ kind }: { kind: "missing-url" | "error" }) {
  return <PublicBackendNotice kind={kind} page="world" />;
}

function WorldEvents({ view }: { view: WorldPresentation }) {
  const {
    hasEvents,
    world: {
      eventContext: { upcoming, recent },
    },
  } = view;
  return hasEvents ? (
    <Card surface="white" className="max-sm:border-0 max-sm:bg-transparent max-sm:p-0 max-sm:shadow-none">
      <WorldEventsFocus />
      <SectionTitle
        className="scroll-mt-24 focus-visible:rounded-control focus-visible:outline-2 focus-visible:outline-accent max-sm:[@media(scripting:none)]:scroll-mt-32"
        id="world-events"
        tabIndex={-1}
      >
        Events at this world
      </SectionTitle>
      <div
        className={cn(
          "mt-4 grid gap-4 sm:mt-6",
          upcoming.length > 0 &&
            recent.length > 0 &&
            "lg:grid-cols-2 max-lg:[&>section+section]:border-t max-lg:[&>section+section]:border-border max-lg:[&>section+section]:pt-4",
        )}
      >
        {upcoming.length > 0 ? <WorldEventBucket heading="Upcoming and active" events={upcoming} /> : null}
        {recent.length > 0 ? <WorldEventBucket heading="Recent" events={recent} /> : null}
      </div>
    </Card>
  ) : null;
}

function WorldAttribution({ view }: { view: WorldPresentation }) {
  const { world, hasTags, hasCredits } = view;
  return hasTags || hasCredits ? (
    <section className={cn("grid gap-4", hasTags && hasCredits && "lg:grid-cols-[1fr_2fr]")}>
      {hasTags ? (
        <Card surface="white">
          <Eyebrow>Tags</Eyebrow>
          <div className="mt-4">
            <PillList items={world.tags} />
          </div>
        </Card>
      ) : null}

      {hasCredits ? (
        <Card surface="white">
          <Eyebrow>Creator attribution</Eyebrow>
          <div className="mt-4 space-y-3">
            {world.creatorAttributions.map((attribution) => {
              const href =
                attribution.profileSlug && attribution.profileType ? `/${attribution.profileSlug}` : null;
              const content = (
                <>
                  <EntityImage
                    label={attribution.displayName}
                    src={attribution.imageUrl}
                    className="size-12 rounded-control"
                    sizes="48px"
                  />
                  <span className="min-w-0">
                    <span className="block break-words font-medium">{attribution.displayName}</span>
                    <span className="block text-muted">{worldCreatorRoleLabel(attribution.role)}</span>
                  </span>
                </>
              );

              return href ? (
                <Link
                  className="flex items-center gap-3 rounded-card border border-border bg-surface px-4 py-3 text-sm"
                  href={href}
                  key={`${attribution.role}-${attribution.displayName}`}
                >
                  {content}
                </Link>
              ) : (
                <div
                  className="flex items-center gap-3 rounded-card border border-border bg-surface px-4 py-3 text-sm"
                  key={`${attribution.role}-${attribution.displayName}`}
                >
                  {content}
                </div>
              );
            })}
          </div>
        </Card>
      ) : null}
    </section>
  ) : null;
}

export function WorldPublicPage({ world }: { world: PublicWorld }) {
  const view = worldPresentation(world);
  const { isSparse, heroImageUrl, hasDetails, description } = view;
  return (
    <PageShell tone="world" className={cn(isSparse && "sm:pt-[clamp(3rem,16vh,9rem)]")}>
      <PageContainer max={!heroImageUrl && !hasDetails ? "3xl" : undefined}>
        <WorldHero view={view} />
        {description ? (
          <Card surface="white">
            <SectionTitle>About this world</SectionTitle>
            <p className="mt-4 max-w-3xl text-sm leading-7 text-muted sm:text-base">{world.description}</p>
          </Card>
        ) : null}
        <WorldEvents view={view} />
        <WorldAttribution view={view} />
        <WorldLinks view={view} />
      </PageContainer>
    </PageShell>
  );
}
