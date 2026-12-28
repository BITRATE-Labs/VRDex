import { ProfileRecentSets } from "./profile-recent-sets";
import { isVerifiedVrchatLink } from "@/lib/profile-link-verification";
import Link from "next/link";
import { ChevronRight } from "lucide-react";
import {
  profileLinkHasCustomLabel,
  profileLinkPresentation,
} from "../../../../../convex/_profileLinkPresentation";
import { type ReactNode } from "react";
import { EventPreviewCard } from "./event-public-page";
import { EventScheduleRefresh } from "./discovery-schedule-refresh";
import { PublicMediaAssetCard } from "./public-media-asset-card";
import { EntityImage } from "@/components/ui/entity-image";
import { ProfileVrcdnStreams } from "./profile-vrcdn-streams";
import { buttonVariants } from "@/components/ui/button";
import { SectionHeading, SectionTitle } from "@/components/ui/card";
import { cn } from "@/lib/cn";
import { twitchLoginFromUrl } from "@/lib/twitch-url";
import { type ProfilePublicSectionKey } from "./profile-public-page";
import { type ProfileView } from "./profile-public-view";
import { quietContributionStyle } from "./profile-public-identity";
import { worldCreatorRoleLabel } from "./world-credit";

type SectionContent = Partial<Record<ProfilePublicSectionKey, ReactNode>>;

function visitorHeading(view: ProfileView, section: "events" | "media_kit" | "worlds") {
  const {
    navigation: { visitorDestinations },
    layout: { isRichPublicPerson },
  } = view;
  const { id, label } = visitorDestinations[section];
  return isRichPublicPerson ? (
    <SectionTitle
      className={cn(
        "scroll-mt-24 focus-visible:rounded-control focus-visible:outline-2 focus-visible:outline-accent",
        section === "worlds" && "[@media(scripting:none)]:scroll-mt-32",
      )}
      id={id}
      tabIndex={-1}
    >
      {label}
    </SectionTitle>
  ) : (
    <SectionHeading>{label}</SectionHeading>
  );
}

function eventCards(view: ProfileView) {
  const {
    yearReferenceAt,
    events: { eventPreviews, eventSchedules },
    layout: { isRichPublicCommunity },
    feature: { hasSingleCommunityEvent },
    navigation: { linksColumnSection },
  } = view;
  return eventPreviews.length > 0 ? (
    <div
      className={cn(
        "mt-5 grid gap-3",
        isRichPublicCommunity && "max-sm:mt-3",
        hasSingleCommunityEvent && "lg:col-start-1",
        !hasSingleCommunityEvent && linksColumnSection !== "events" && "lg:grid-cols-2",
      )}
    >
      {eventPreviews.map((event) => (
        <EventPreviewCard
          event={event}
          key={`${event.slug ?? event.title}-${event.startAt}`}
          variant={isRichPublicCommunity ? "community" : undefined}
          scheduledNow={eventSchedules.get(event)?.scheduledNow}
          yearReferenceAt={yearReferenceAt}
        />
      ))}
    </div>
  ) : view.profile.profileType !== "person" ? (
    <p className="mt-2 text-sm font-medium text-foreground">No events</p>
  ) : null;
}

function eventSectionHeading(view: ProfileView) {
  const {
    profile,
    layout: { useCompactCommunity },
    feature: { hasCommunityEvents },
  } = view;
  const isPerson = profile.profileType === "person";
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      {isPerson ? (
        visitorHeading(view, "events")
      ) : (
        <SectionTitle
          className={cn(
            useCompactCommunity ? "text-xl" : "max-sm:text-xl",
            hasCommunityEvents &&
              "scroll-mt-24 focus-visible:rounded-control focus-visible:outline-2 focus-visible:outline-accent [@media(scripting:none)]:scroll-mt-32",
          )}
          id={hasCommunityEvents ? "profile-events" : undefined}
          tabIndex={hasCommunityEvents ? -1 : undefined}
        >
          Hosted events
        </SectionTitle>
      )}
      {!isPerson && view.embedded ? (
        <Link
          className={cn(
            buttonVariants({ variant: "ghost", size: "sm" }),
            "min-h-11 shrink-0 whitespace-nowrap",
            quietContributionStyle,
          )}
          href={`/events/new?community=${encodeURIComponent(profile.slug)}`}
        >
          Add event
        </Link>
      ) : null}
    </div>
  );
}

function eventsSection(view: ProfileView) {
  const {
    profile,
    events: { eventPreviews, scheduleNow, nextEventTransition, recentSets, recentEventsOnly },
    layout: { useCompactCommunity, isRichPublicCommunity },
    feature: { hasSingleCommunityEvent },
  } = view;
  const isPerson = profile.profileType === "person";
  if (!view.navigation.visitorDestinations.events.available && (isPerson || recentEventsOnly)) return null;
  return (
    <section
      className={cn(
        "border-t border-border",
        useCompactCommunity ? "pb-4 pt-5 lg:pt-3" : "py-8",
        isRichPublicCommunity && "max-sm:py-5",
        hasSingleCommunityEvent && "lg:grid lg:grid-cols-2 lg:gap-x-3",
      )}
    >
      {scheduleNow !== undefined && Number.isFinite(nextEventTransition) ? (
        <EventScheduleRefresh nextTransition={nextEventTransition} serverNow={scheduleNow} />
      ) : null}
      {eventSectionHeading(view)}
      {eventCards(view)}
      {recentSets.length > 0 ? (
        <>
          {eventPreviews.length > 0 ? <h3 className="mt-6 text-lg font-semibold">Recent sets</h3> : null}
          <ProfileRecentSets sets={recentSets} artist={profile.displayName} yearReferenceAt={view.yearReferenceAt} />
        </>
      ) : null}
    </section>
  );
}

function mediaSection(view: ProfileView) {
  const {
    mediaKitGalleryEnabled,
    media: { hasMediaKit, mediaKit, galleryAssets, remainingLogos },
    navigation: { linksColumnSection },
  } = view;
  if (!hasMediaKit) return null;
  return (
    <section className="border-t border-border py-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {visitorHeading(view, "media_kit")}
        {mediaKit.logoZipUrl ? (
          <a
            className={cn(buttonVariants({ size: "sm", variant: "secondary" }), "max-sm:min-h-11")}
            download
            href={mediaKit.logoZipUrl}
          >
            Download logos
          </a>
        ) : null}
      </div>
      {mediaKitGalleryEnabled && mediaKit.featuredAsset ? (
        <div className="mt-5">
          <PublicMediaAssetCard asset={mediaKit.featuredAsset} featured label="Featured media" />
        </div>
      ) : null}
      <div
        className={cn("mt-5 grid gap-3 sm:grid-cols-2", linksColumnSection !== "media_kit" && "lg:grid-cols-3")}
      >
        {mediaKitGalleryEnabled ? (
          galleryAssets
            .filter((asset) => asset.assetId !== mediaKit.featuredAsset?.assetId)
            .map((asset, index) => (
              <PublicMediaAssetCard
                asset={asset}
                compactOnMobile
                key={asset.assetId}
                label={`Media ${index + 1}`}
              />
            ))
        ) : (
          <>
            {mediaKit.primaryLogo ? (
              <PublicMediaAssetCard asset={mediaKit.primaryLogo} label="Primary logo" />
            ) : null}
            {mediaKit.additionalLogos.map((asset, index) => (
              <PublicMediaAssetCard asset={asset} key={asset.assetId} label={`Logo ${index + 2}`} />
            ))}
          </>
        )}
        {mediaKitGalleryEnabled
          ? remainingLogos.map((asset, index) => (
              <PublicMediaAssetCard
                asset={asset}
                compactOnMobile
                key={asset.assetId}
                label={`Logo ${index + 1}`}
              />
            ))
          : null}
      </div>
    </section>
  );
}

function worldsSection(view: ProfileView) {
  const {
    profile,
    layout: { isRichPublicPerson },
    navigation: { linksColumnSection },
  } = view;
  if (!profile.worldCredits.length) return null;
  return (
    <section className="border-t border-border py-8">
      {visitorHeading(view, "worlds")}
      <div className={cn("mt-5 grid gap-3", linksColumnSection !== "worlds" && "lg:grid-cols-2")}>
        {profile.worldCredits.map((world) => (
          <Link
            className="group grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 rounded-card border border-border bg-surface-strong p-4 text-sm transition hover:border-border-strong focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent sm:items-start sm:gap-x-4 sm:gap-y-3"
            href={`/${world.slug}`}
            data-profile-world={isRichPublicPerson || undefined}
            key={world.slug}
          >
            <EntityImage
              className={cn(
                "h-11 w-16 rounded-control border border-border bg-canvas-muted text-foreground sm:h-16 sm:w-24",
                world.summary && "sm:row-span-2",
              )}
              label={world.displayName}
              sizes="(min-width: 640px) 96px, 64px"
              src={world.heroImageUrl}
            />
            <span className="min-w-0 break-words">
              <span className="block text-lg font-semibold">{world.displayName}</span>
              <span className="mt-1 block font-medium text-foreground">
                {world.roles.map(worldCreatorRoleLabel).join(", ")}
              </span>
            </span>
            <ChevronRight
              aria-hidden="true"
              className="size-4 text-muted group-hover:text-accent-strong sm:mt-1"
            />
            {world.summary ? (
              <span className="col-span-3 line-clamp-3 break-words leading-6 text-muted sm:col-span-2 sm:col-start-2 sm:line-clamp-2">
                {world.summary}
              </span>
            ) : null}
          </Link>
        ))}
      </div>
    </section>
  );
}

export function profileSections(view: ProfileView): SectionContent {
  return { events: eventsSection(view), media_kit: mediaSection(view), worlds: worldsSection(view) };
}

type CreatorLink = ProfileView["links"]["creatorLinks"][number]["link"];

function hideGroupCaption(
  view: ProfileView,
  link: CreatorLink,
  display: ReturnType<typeof profileLinkPresentation>,
) {
  const {
    profile,
    links: { groupDestination },
    layout: { useCompactCommunity },
  } = view;
  return (
    useCompactCommunity &&
    !profileLinkHasCustomLabel(link) &&
    (display.label === profile.displayName ||
      (groupDestination?.locator.startsWith("grp_") &&
        display.label === profileLinkPresentation({ type: link.type, url: link.url }).label))
  );
}

function creatorLink(view: ProfileView, { link, href }: ProfileView["links"]["creatorLinks"][number]) {
  const {
    profile,
    links: { twitchLink },
  } = view;
  const connection =
    link.verifiedAt === undefined
      ? undefined
      : profile.verifiedConnections?.find((connection) =>
          isVerifiedVrchatLink(link.url, [{ ...connection, verified: true }]),
        );
  const display = profileLinkPresentation(link, connection?.assetExternalId);
  const hideCaption = hideGroupCaption(view, link, display);
  return {
    href,
    type: link.type,
    key: `${link.type}-${link.url}`,
    ...display,
    hideCaption,
    platform: link.type === "twitch" ? "Twitch" : display.platform,
    label:
      link.type === "twitch"
        ? (twitchLoginFromUrl(link.url) ?? display.label)
        : connection && !profileLinkHasCustomLabel(link)
          ? connection.displayName || display.label
          : display.label,
    live: link === twitchLink?.link && profile.twitchLive?.status === "live",
    verifiedAt: link.verifiedAt,
  };
}

export function profileStreams(view: ProfileView, secondarySections: SectionContent) {
  const {
    profile,
    links: { creatorLinks, discordHandles, vrcdnStreams },
    layout: { useCompactCommunity, isRichPublicCommunity, isRichPublicPerson },
    navigation: { visitorDestinations, linksColumnSection },
  } = view;
  return (
    <ProfileVrcdnStreams
      compactLinks={useCompactCommunity}
      compactMobileSpacing={isRichPublicCommunity}
      linksHeadingId={isRichPublicPerson ? visitorDestinations.links.id : undefined}
      streamsSectionId={isRichPublicPerson ? visitorDestinations.streams.id : undefined}
      linksColumnContent={linksColumnSection ? secondarySections[linksColumnSection] : undefined}
      discordHandles={discordHandles.map(({ handle, item }) => ({
        handle,
        key: item.link.url,
      }))}
      initialLiveStates={profile.vrcdnLive}
      links={creatorLinks.map((item) => creatorLink(view, item))}
      profileSlug={profile.slug}
      profileId={profile.id}
      displayName={profile.displayName}
      streams={vrcdnStreams.map(({ item, label, stream }) => ({
        claimable: true,
        communitySubmitted: item.link.source === "community_submitted",
        key: `${item.link.type}-${item.link.url}`,
        label,
        pcUrl: stream.pcUrl,
        questUrl: stream.questUrl,
        directVideoUrl: stream.directVideoUrl,
        streamId: stream.streamId,
      }))}
    />
  );
}
