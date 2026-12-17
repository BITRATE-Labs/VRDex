import { ArrowDown, ArrowRight, ExternalLink } from "lucide-react";
import Link from "next/link";
import { EntityImage } from "@/components/ui/entity-image";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card, Eyebrow } from "@/components/ui/card";
import { cn } from "@/lib/cn";
import { safeImageUrl } from "@/lib/safe-image";
import type { ReactNode } from "react";
import { type PublicWorld } from "./world-public-page";

function linkSourceLabel(source: PublicWorld["outboundLinks"][number]["source"]): string {
  if (source === "owner_authored") {
    return "Owner-authored";
  }

  if (source === "partner_provided") {
    return "Partner-provided";
  }

  // No writer produces community-submitted world links today; the variant is
  // shared with profile links. Named explicitly so it cannot fall through to
  // "Reviewed", which would overstate how the link got here.
  if (source === "community_submitted") {
    return "Community-submitted";
  }

  return "Reviewed";
}

export function safeHttpsUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" ? parsed.href : null;
  } catch {
    return null;
  }
}

function visibilityLabel(status: PublicWorld["visibilityStatus"]): string {
  if (status === "community_labs") {
    return "Community Labs";
  }

  if (status === "public") {
    return "Public";
  }

  if (status === "private") {
    return "Private";
  }

  return "Unknown";
}

function platformLabel(platform: PublicWorld["platformCompatibility"][number]): string {
  if (platform === "pc") {
    return "PC";
  }

  if (platform === "android") {
    return "Android / Quest";
  }

  return "iOS";
}

export function PillList({ items, onArtwork }: { items: string[]; onArtwork?: boolean }) {
  return (
    <div className="flex flex-wrap gap-2">
      {items.map((item) => (
        <Badge className="text-sm" variant={onArtwork ? "inverse" : "accent"} key={item}>
          {item}
        </Badge>
      ))}
    </div>
  );
}

const referenceLinkClassName =
  "min-h-11 max-w-full flex-col items-start gap-0.5 whitespace-normal py-1.5 text-left";

const navigationLinkClassName =
  "inline-flex min-h-11 items-center gap-1.5 rounded-control text-sm font-medium underline decoration-current/40 underline-offset-4 hover:decoration-current focus-visible:outline-2 focus-visible:outline-offset-2";

function referenceContent(referenceUrl: string | null) {
  return referenceUrl ? (
    <>
      <span className="flex items-center gap-1.5">
        Reference link
        <ExternalLink aria-hidden="true" className="size-3.5 shrink-0" />
      </span>
      <span className="text-xs font-normal [overflow-wrap:anywhere]" id="world-reference-host">
        {new URL(referenceUrl).hostname}
      </span>
    </>
  ) : null;
}

function worldDestinations(world: PublicWorld) {
  const canonicalWorldUrl = world.canonicalVrchatWorldUrl ? safeHttpsUrl(world.canonicalVrchatWorldUrl) : null;
  const sourceUrl = world.sourceUrl ? safeHttpsUrl(world.sourceUrl) : null;
  const referenceUrl = sourceUrl === canonicalWorldUrl ? null : sourceUrl;
  const heroDestinationUrl = canonicalWorldUrl ?? referenceUrl;
  const lowerReferenceUrl = canonicalWorldUrl ? referenceUrl : null;
  const outboundLinks = world.outboundLinks.flatMap((link) => {
    const href = safeHttpsUrl(link.url);
    return href ? [{ ...link, href }] : [];
  });
  const hasLowerLinks = lowerReferenceUrl || outboundLinks.length > 0;
  return {
    canonicalWorldUrl,
    referenceUrl,
    lowerReferenceUrl,
    heroDestinationUrl,
    outboundLinks,
    hasLowerLinks,
    referenceLinkContent: referenceContent(referenceUrl),
  };
}

function worldContent(
  world: PublicWorld,
  { referenceUrl, outboundLinks }: ReturnType<typeof worldDestinations>,
) {
  const { upcoming, recent } = world.eventContext;
  const hasEvents = upcoming.length > 0 || recent.length > 0;
  const hasTags = world.tags.length > 0;
  const hasCredits = world.creatorAttributions.length > 0;
  const description = world.description?.trim();
  const hasDetails =
    description || hasEvents || hasTags || hasCredits || referenceUrl || outboundLinks.length > 0;
  const hasPlatforms = world.platformCompatibility.length > 0;
  return { hasEvents, hasTags, hasCredits, description, hasDetails, hasPlatforms };
}

export function worldPresentation(world: PublicWorld) {
  const links = worldDestinations(world);
  const content = worldContent(world, links);
  const { canonicalWorldUrl } = links;
  const { hasDetails, hasPlatforms } = content;
  const heroImageUrl = safeImageUrl(world.heroImageUrl);
  const isSparse =
    !heroImageUrl &&
    !hasDetails &&
    !canonicalWorldUrl &&
    !world.vrchatWorldId &&
    !world.summary?.trim() &&
    !hasPlatforms &&
    world.media.length === 0;
  const hasLaunchDetails = hasPlatforms && Boolean(canonicalWorldUrl);
  const heroMetaClassName = heroImageUrl ? "text-white/76" : "text-muted";
  return { world, ...links, ...content, heroImageUrl, isSparse, hasLaunchDetails, heroMetaClassName };
}

export type WorldPresentation = ReturnType<typeof worldPresentation>;

function worldProperties(view: WorldPresentation) {
  const { isSparse, heroMetaClassName, hasLaunchDetails, hasPlatforms, world, heroImageUrl } = view;
  const platformDetails = (
    <div className={cn(isSparse && "sm:ps-4")}>
      <dt className={cn(heroMetaClassName, hasLaunchDetails && "max-sm:font-medium max-sm:text-inherit")}>
        Platforms
      </dt>
      <dd className={cn("mt-1", isSparse ? "text-base font-semibold" : "font-medium")}>
        {hasPlatforms ? (
          <PillList items={world.platformCompatibility.map(platformLabel)} onArtwork={Boolean(heroImageUrl)} />
        ) : (
          "Unknown"
        )}
      </dd>
    </div>
  );
  const visibilityDetails = (
    <div className={cn(isSparse && "border-s border-border ps-4")}>
      <dt className={heroMetaClassName}>{isSparse ? "World visibility" : "Visibility"}</dt>
      <dd className={cn("mt-1", isSparse ? "text-base font-semibold" : "font-medium")}>
        {visibilityLabel(world.visibilityStatus)}
      </dd>
    </div>
  );
  return { platformDetails, visibilityDetails };
}

function primaryLink({
  heroDestinationUrl,
  canonicalWorldUrl,
  hasLaunchDetails,
  heroImageUrl,
  referenceLinkContent,
}: WorldPresentation) {
  return heroDestinationUrl ? (
    <a
      className={cn(
        buttonVariants({ variant: "primary" }),
        hasLaunchDetails && "max-sm:min-h-11",
        !canonicalWorldUrl && referenceLinkClassName,
        heroImageUrl
          ? "focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-media"
          : "focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface-strong",
      )}
      aria-label={canonicalWorldUrl ? undefined : "Reference link"}
      aria-describedby={canonicalWorldUrl ? undefined : "world-reference-host"}
      href={heroDestinationUrl}
      rel="noreferrer"
      target="_blank"
    >
      {canonicalWorldUrl ? "Open VRChat world" : referenceLinkContent}
    </a>
  ) : null;
}

function worldActions(view: WorldPresentation) {
  const { hasEvents, hasLaunchDetails, heroImageUrl } = view;
  const heroDestination = primaryLink(view);
  return heroDestination || hasEvents ? (
    <div
      className={cn(
        "flex flex-wrap items-center gap-x-3 gap-y-1 lg:[@media(min-height:864px)]:block",
        hasLaunchDetails ? "mt-3 sm:col-span-2 sm:row-start-4 sm:mt-5 sm:justify-self-start" : "mt-5",
        !heroDestination && "lg:[@media(min-height:864px)]:hidden",
      )}
    >
      {heroDestination}
      {hasEvents ? (
        <Link
          className={cn(
            navigationLinkClassName,
            "lg:[@media(min-height:864px)]:hidden",
            heroImageUrl
              ? "text-white/90 focus-visible:outline-white"
              : "text-accent-strong focus-visible:outline-accent",
          )}
          href="#world-events"
        >
          Events
          <ArrowDown aria-hidden="true" className="size-3.5" />
        </Link>
      ) : null}
    </div>
  ) : null;
}

function titleAndSummary(view: WorldPresentation, platformDetails: ReactNode, actions: ReactNode) {
  const { world, heroImageUrl, isSparse, hasLaunchDetails } = view;
  return (
    <>
      <h1
        className={cn(
          "font-semibold leading-none tracking-[-0.05em] [overflow-wrap:anywhere]",
          heroImageUrl ? "text-5xl sm:text-7xl" : "text-4xl sm:text-5xl",
          isSparse && "sm:text-[2.625rem]",
          hasLaunchDetails && "sm:col-span-2 sm:row-start-1",
          hasLaunchDetails && heroImageUrl && "max-sm:text-[2.625rem]",
        )}
      >
        {world.displayName}
      </h1>
      {hasLaunchDetails ? (
        <div className="mt-4 sm:contents">
          <dl className="text-sm sm:col-start-2 sm:row-start-3 sm:mt-5">{platformDetails}</dl>
          {actions}
        </div>
      ) : null}
      {!isSparse && world.summary ? (
        <p
          className={cn(
            "mt-4 max-w-2xl text-base leading-7 sm:text-lg",
            hasLaunchDetails && "max-sm:leading-6 sm:col-span-2 sm:row-start-2",
            heroImageUrl ? "text-white/82" : "text-muted",
          )}
        >
          {world.summary}
        </p>
      ) : null}
    </>
  );
}

function launchDetails(view: WorldPresentation) {
  const { isSparse, hasLaunchDetails, hasPlatforms } = view;
  const { platformDetails, visibilityDetails } = worldProperties(view);
  const actions = worldActions(view);
  return (
    <div className={cn("min-w-0", hasLaunchDetails && "sm:grid sm:grid-cols-[auto_minmax(0,1fr)] sm:gap-x-6")}>
      {titleAndSummary(view, platformDetails, actions)}
      {isSparse ? (
        <dl className="mt-5 grid grid-cols-2 items-center gap-y-4 border-t border-border-strong pt-5 text-sm sm:mt-7 sm:grid-cols-[1.2fr_1fr_1fr] sm:pt-6">
          <div className="max-sm:col-span-2 max-sm:border-b max-sm:border-border max-sm:pb-4 sm:border-e sm:border-border sm:pe-4">
            <dt className="font-medium text-muted">VRChat link</dt>
            <dd className="mt-1 text-xl font-semibold max-sm:leading-7 sm:text-base">Not listed</dd>
          </div>
          {platformDetails}
          {visibilityDetails}
        </dl>
      ) : (
        <dl
          className={cn(
            "flex flex-wrap items-start gap-x-6 gap-y-3 text-sm",
            hasLaunchDetails ? "mt-3 sm:col-start-1 sm:row-start-3 sm:mt-5" : "mt-5",
          )}
        >
          {visibilityDetails}
          {hasPlatforms && !hasLaunchDetails ? platformDetails : null}
        </dl>
      )}
      {hasLaunchDetails ? null : actions}
      {isSparse ? (
        <Link
          className={cn(
            navigationLinkClassName,
            "mt-2 text-accent-strong focus-visible:outline-accent sm:hidden [@media(scripting:none)]:hidden",
          )}
          href="/discovery"
        >
          Discovery
          <ArrowRight aria-hidden="true" className="size-3.5" />
        </Link>
      ) : null}
    </div>
  );
}

export function WorldHero({ view }: { view: WorldPresentation }) {
  const { world, heroImageUrl, isSparse, hasLaunchDetails } = view;
  return (
    <section
      className={cn(
        "overflow-hidden rounded-hero border border-border",
        heroImageUrl ? "bg-media text-white shadow-hero" : "bg-surface-strong text-foreground shadow-sm",
        isSparse && "border-border-strong sm:[html:not([data-theme=light])_&]:border-muted/55",
      )}
    >
      <div
        className={cn(
          "p-6 sm:p-8",
          isSparse && "sm:p-10",
          heroImageUrl && "grid items-center gap-6 lg:grid-cols-[1.1fr_1fr] lg:p-10",
          hasLaunchDetails && "max-sm:p-4",
        )}
      >
        {launchDetails(view)}
        {heroImageUrl ? (
          <EntityImage
            label={world.displayName}
            src={heroImageUrl}
            className="aspect-video w-full rounded-card border border-white/20 text-4xl"
            sizes="(min-width: 1024px) 45vw, 100vw"
            priority
          />
        ) : null}
      </div>
    </section>
  );
}

export function WorldLinks({ view }: { view: WorldPresentation }) {
  const { hasLowerLinks, lowerReferenceUrl, outboundLinks, referenceLinkContent } = view;
  return hasLowerLinks ? (
    <section
      className={cn(
        "grid gap-4",
        lowerReferenceUrl && outboundLinks.length > 0 && "lg:grid-cols-[0.9fr_1.1fr]",
      )}
    >
      {lowerReferenceUrl ? (
        <Card surface="white">
          <Eyebrow>Primary links</Eyebrow>
          <a
            className={cn(buttonVariants({ variant: "secondary" }), referenceLinkClassName, "mt-4")}
            aria-label="Reference link"
            aria-describedby="world-reference-host"
            href={lowerReferenceUrl}
            rel="noreferrer"
            target="_blank"
          >
            {referenceLinkContent}
          </a>
        </Card>
      ) : null}

      {outboundLinks.length > 0 ? (
        <Card surface="white">
          <Eyebrow>Creator links</Eyebrow>
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            {outboundLinks.map((link) => (
              <a
                className="rounded-card border border-border bg-surface px-4 py-3 text-sm"
                href={link.href}
                key={`${link.type}-${link.url}`}
                rel="noreferrer"
                target="_blank"
              >
                <span className="block font-medium">{link.label}</span>
                <span className="mt-1 block text-xs text-muted">{linkSourceLabel(link.source)}</span>
              </a>
            ))}
          </div>
        </Card>
      ) : null}
    </section>
  ) : null;
}
