import { ExternalLink, MapPin } from "lucide-react";
import Link from "next/link";
import { Fragment } from "react";
import { actionCardVariants, actionLabelClassName, actionMetaClassName } from "@/components/ui/action-card";
import { CopyValueRow } from "@/components/ui/copy-value-row";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/cn";
import { rememberEventVenue } from "./event-venue-return";
import styles from "./event-public-page.module.css";
import { parseVrcdnStreamLinks } from "../../../../../convex/_vrcdnLinks";
import { type PublicEvent } from "./event-public-page";

export function parseHttpsUrl(url: string | undefined): URL | null {
  if (!url) {
    return null;
  }

  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" ? parsed : null;
  } catch {
    return null;
  }
}

export function eventLinkPresentation(event: PublicEvent) {
  const sourceUrl = parseHttpsUrl(event.source.url);
  const seriesPath =
    event.seriesId && event.communitySlug ? `/${event.communitySlug}/series/${event.seriesId}` : null;
  const publicLinks = event.mediaLinks.filter((link) => parseVrcdnStreamLinks(link.url) === null);
  const isOpenMediaLink = (link: PublicEvent["mediaLinks"][number]) =>
    link.presentation === "open" && (link.type === "watch" || link.type === "stream");
  const hasMediaLinks = publicLinks.some(isOpenMediaLink);
  const linksLabel = hasMediaLinks ? "Media links" : publicLinks.length > 0 ? "Links" : undefined;
  const linksHeading =
    hasMediaLinks && (seriesPath || !publicLinks.every(isOpenMediaLink)) ? "Event links" : linksLabel;
  const hasWorlds = event.worlds.length > 0;
  const hasLocationLinks = hasWorlds || Boolean(sourceUrl);
  return { sourceUrl, seriesPath, publicLinks, linksLabel, linksHeading, hasWorlds, hasLocationLinks } as const;
}

export type EventLinkPresentation = ReturnType<typeof eventLinkPresentation>;

export function eventLocations(
  event: PublicEvent,
  { sourceUrl, hasWorlds, hasLocationLinks }: EventLinkPresentation,
) {
  const locationLinkClassName = cn(
    actionCardVariants({ padding: "sm" }),
    "min-h-11 min-w-0 [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus max-sm:flex-1 max-sm:basis-32 max-sm:px-2 max-sm:py-1.5 max-sm:leading-4",
  );
  return hasLocationLinks ? (
    <div className={cn(styles.locationLinks, "flex flex-wrap gap-2")}>
      {event.worlds.map((world) => (
        <Link
          className={cn(
            locationLinkClassName,
            styles.worldLink,
            "border-accent/50 bg-accent/10 hover:bg-accent/15",
          )}
          data-event-venue
          href={`/${world.slug}`}
          key={world.slug}
          onClick={rememberEventVenue}
        >
          <span className={cn(actionLabelClassName, "font-semibold")}>{world.displayName}</span>
          <span className={cn(actionMetaClassName, "flex items-center gap-1 max-sm:mt-0.5")}>
            <MapPin aria-hidden="true" className="size-3 shrink-0 text-accent-strong" />
            World
          </span>
        </Link>
      ))}
      {sourceUrl ? (
        <a className={locationLinkClassName} href={sourceUrl.href} rel="noreferrer" target="_blank">
          <span
            className={cn(
              actionLabelClassName,
              "font-semibold",
              hasWorlds && "text-foreground decoration-border-strong",
            )}
          >
            {sourceUrl.hostname.split(/(?<=\.)/).map((part, index) => (
              <Fragment key={index}>
                {index > 0 && <wbr />}
                {part}
              </Fragment>
            ))}
          </span>
          <span className={cn(actionMetaClassName, "max-sm:mt-0.5")}>
            {event.source.label} ·{" "}
            <span className="whitespace-nowrap">
              Reference link
              <ExternalLink
                aria-hidden="true"
                className="ms-1 inline size-3 align-text-bottom text-accent-strong"
              />
            </span>
          </span>
        </a>
      ) : null}
    </div>
  ) : null;
}

export function eventLinks({ publicLinks, linksHeading }: EventLinkPresentation) {
  return linksHeading ? (
    <Card aria-labelledby="event-links" surface="white">
      <h2
        className="w-fit scroll-mt-24 text-xl font-semibold tracking-tight focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-current max-sm:scroll-mt-[4.5rem]"
        id="event-links"
        tabIndex={-1}
      >
        {linksHeading}
      </h2>
      <div className="mt-4 grid gap-3">
        {publicLinks.map((link) => {
          const key = `${link.type}-${link.url}`;
          if (link.presentation === "copy") {
            return <CopyValueRow compact key={key} label={link.label} value={link.url} />;
          }
          const hostname = parseHttpsUrl(link.url)?.hostname;
          return (
            <a
              className={cn(
                actionCardVariants({ variant: "accent" }),
                (link.type === "watch" || link.type === "stream") && styles.externalStreamLink,
              )}
              href={link.url}
              key={key}
              rel="noreferrer"
              target="_blank"
            >
              <span className={actionLabelClassName}>{link.label}</span>
              {hostname ? (
                <span className={cn(actionMetaClassName, styles.openLinkLabel, "[overflow-wrap:anywhere]")}>
                  {hostname}
                </span>
              ) : null}
              <ExternalLink
                aria-hidden="true"
                className={cn(styles.outboundIcon, "size-3.5 shrink-0 text-muted")}
              />
            </a>
          );
        })}
      </div>
    </Card>
  ) : null;
}
