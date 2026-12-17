import Link from "next/link";
import { ArrowDown, ChevronRight, ExternalLink } from "lucide-react";
import { type ReactNode } from "react";
import { EventScheduleNowLabel } from "./event-public-page";
import { ViewerLocalEventDateTime } from "./viewer-local-event-times";
import { ProfileAvatarImage } from "./profile-avatar-image";
import streamStyles from "./profile-vrcdn-streams.module.css";
import { ProfileSectionNavigation } from "./profile-section-navigation";
import { buttonVariants } from "@/components/ui/button";
import { VerifiedTrustMark } from "@/components/ui/verified-trust-mark";
import { initialsFor } from "@/lib/initials";
import { cn } from "@/lib/cn";
import { PROFILE_SUGGESTION_LABEL, PROFILE_SUGGESTION_QUERY } from "@/lib/auth-copy";
import { profileClaimPath } from "@/lib/profile-claim";
import { type ProfileView } from "./profile-public-view";

export const quietContributionStyle =
  "!text-muted underline decoration-border-strong underline-offset-4 hover:decoration-current";

function communityEvent(view: ProfileView) {
  const {
    identity: { aboutCopy },
    events: { eventSchedules },
    yearReferenceAt,
    feature: {
      hasCommunityEvents,
      featuredEvent,
      featuredEventPath,
      featuredGroupLink,
      showCommunityEventListLink,
    },
  } = view;
  const communityHeroLinkClassName =
    "inline-flex min-h-11 w-fit items-center gap-1.5 rounded-control text-sm font-medium text-white underline decoration-current/50 underline-offset-4 hover:decoration-current focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white";
  return hasCommunityEvents ? (
    <div className={cn("grid min-w-0 gap-1", aboutCopy && "lg:col-start-1 lg:row-start-2")}>
      {featuredEvent && featuredEventPath ? (
        <Link
          className="group grid min-h-11 w-full max-w-lg grid-cols-[minmax(0,1fr)_auto] items-center gap-2 rounded-control border border-white/45 bg-white/10 px-3 py-2 text-white hover:border-white/65 hover:bg-white/15 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white sm:gap-3"
          href={featuredEventPath}
        >
          <span className="min-w-0">
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs leading-4 font-medium text-white/85">
              <span>Hosted event</span>
              {eventSchedules.get(featuredEvent)?.scheduledNow ? <EventScheduleNowLabel onArtwork /> : null}
            </span>
            <span className="block wrap-anywhere text-base leading-5 font-bold group-hover:underline">
              {featuredEvent.title}
            </span>
            <ViewerLocalEventDateTime
              className="block text-sm leading-5 text-white/90"
              eventDate={featuredEvent.eventDate}
              scheduleKind={featuredEvent.scheduleKind}
              timestamp={featuredEvent.startAt}
              yearReferenceAt={yearReferenceAt}
            />
          </span>
          <ChevronRight aria-hidden="true" className="size-4 text-white/90" />
        </Link>
      ) : null}
      {featuredGroupLink ? (
        <a
          className={cn(
            buttonVariants({ variant: "inverse", size: "sm" }),
            "min-h-11 w-fit gap-2 border-white/50 bg-transparent px-3 hover:bg-white/10 focus-visible:ring-white",
          )}
          href={featuredGroupLink.href}
          rel="noreferrer"
          target="_blank"
        >
          VRChat group
          <ExternalLink aria-hidden="true" className="size-4" />
        </a>
      ) : null}
      {showCommunityEventListLink ? (
        <ProfileSectionNavigation returnSection="events">
          <Link className={communityHeroLinkClassName} href="#profile-events" data-managed-fragment>
            Hosted events
            <ArrowDown aria-hidden="true" className="size-3.5" />
          </Link>
        </ProfileSectionNavigation>
      ) : null}
    </div>
  ) : null;
}

function ownershipActions(view: ProfileView) {
  const {
    profile,
    embedded,
    profileBasePath,
    layout: { useCompactCommunity, useCompactIdentity },
  } = view;
  const isPerson = profile.profileType === "person";
  const ownershipActionClassName = cn(
    "shrink-0 whitespace-nowrap max-sm:min-h-11",
    useCompactCommunity && quietContributionStyle,
  );
  const stackOwnershipPrompt = !embedded && isPerson && !useCompactIdentity;
  return (
    <div
      className={cn(
        "flex flex-wrap items-center gap-x-3 gap-y-2",
        stackOwnershipPrompt && "basis-full sm:basis-auto",
      )}
    >
      <p
        className={cn(
          "text-sm text-muted",
          (useCompactIdentity || stackOwnershipPrompt) && "basis-full sm:basis-auto",
        )}
      >
        {isPerson ? "Is this your profile?" : "Manage this community?"}
      </p>
      <Link
        className={cn(
          buttonVariants({ size: "sm", variant: useCompactCommunity ? "ghost" : "secondary" }),
          ownershipActionClassName,
        )}
        href={profileClaimPath(profile.slug, "profile")}
      >
        Claim profile
      </Link>
      {/* Offered to every reader of an unclaimed profile rather than
          only to those who could act on it: this page is server
          rendered with no viewer, and the editor handles sign-in. */}
      <Link
        className={cn(buttonVariants({ size: "sm", variant: "ghost" }), ownershipActionClassName)}
        href={`${profileBasePath}/edit${PROFILE_SUGGESTION_QUERY}`}
      >
        {PROFILE_SUGGESTION_LABEL}
      </Link>
    </div>
  );
}

export function profileOwnershipPrompt(view: ProfileView) {
  const {
    identity: { canClaim },
    layout: { useCompactIdentity, useCompactCommunity, moveOwnershipBelowContent },
  } = view;
  return canClaim ? (
    <aside
      aria-label="Profile ownership"
      className={
        useCompactIdentity
          ? cn("grid gap-2 border-t border-border py-4", useCompactCommunity ? "lg:py-2" : "px-4 sm:px-6")
          : cn(
              "flex flex-wrap items-center justify-between gap-x-6 gap-y-3 py-2",
              moveOwnershipBelowContent && "border-t border-border pt-4",
            )
      }
    >
      {!moveOwnershipBelowContent ? (
        <p className={useCompactIdentity ? "text-sm font-medium text-foreground" : "text-sm text-muted"}>
          Unclaimed
        </p>
      ) : null}
      {ownershipActions(view)}
    </aside>
  ) : null;
}

function profileAvatar(view: ProfileView) {
  const {
    profile,
    media: { avatarImageUrl, avatarStyle },
    layout: { useCompactCommunity, useCompactIdentity, useSideBySideMobileIdentity },
  } = view;
  return (
    <div
      className={cn(
        "relative w-fit shrink-0",
        useCompactCommunity && "@max-[12rem]/compact-community:self-start @max-[9rem]/compact-community:hidden",
      )}
    >
      <div
        className={cn(
          "relative flex items-center justify-center overflow-hidden font-semibold",
          useCompactIdentity
            ? "size-14 rounded-control border border-border-strong bg-surface-elevated text-xl text-foreground sm:size-16"
            : "size-24 bg-white/20 text-3xl shadow-panel",
          useCompactCommunity && "max-sm:size-[56px] max-sm:text-[min(1.25rem,24px)]",
          useSideBySideMobileIdentity && "max-sm:size-14 max-sm:text-xl",
        )}
        style={useCompactIdentity ? undefined : avatarStyle}
      >
        <ProfileAvatarImage
          alt={`${profile.displayName} display image`}
          fallback={initialsFor(profile.displayName)}
          src={avatarImageUrl}
        />
      </div>
      {profile.trustLabel === "claimed_verified" ? (
        <VerifiedTrustMark className="verified-trust-mark--avatar" />
      ) : null}
    </div>
  );
}

function nameAndTrust(view: ProfileView) {
  const {
    profile,
    identity: { canClaim },
    layout: { useCompactCommunity, useCompactIdentity, moveOwnershipBelowContent, useSideBySideMobileIdentity },
  } = view;
  return (
    <div className="min-w-0">
      <h1
        className={cn(
          "break-words font-semibold",
          useCompactIdentity ? "text-3xl leading-tight sm:text-4xl" : "text-4xl leading-none sm:text-5xl",
          (useCompactCommunity || useSideBySideMobileIdentity) && "max-sm:text-2xl max-sm:leading-tight",
        )}
        id={`profile-title-${profile.slug}`}
      >
        {profile.displayName}
      </h1>
      {canClaim && moveOwnershipBelowContent ? (
        <p
          className={cn(
            "mt-1 text-sm font-semibold",
            useCompactCommunity ? "text-foreground" : "text-white/75",
          )}
        >
          Unclaimed
        </p>
      ) : null}
    </div>
  );
}

function profileSummary(view: ProfileView) {
  const {
    profile,
    identity: { aliases, remainingAliases, metadata },
    layout: { useCompactCommunity, useCompactIdentity, useSideBySideMobileIdentity },
  } = view;
  return (
    <div
      className={cn(
        "flex min-w-0",
        useCompactIdentity ? "items-center gap-3 sm:gap-4" : "flex-col gap-6 sm:flex-row sm:items-center",
        useCompactCommunity && "max-sm:@container/compact-community max-sm:flex-wrap max-sm:gap-[12px]",
        useSideBySideMobileIdentity &&
          "max-sm:grid max-sm:grid-cols-[auto_minmax(0,1fr)] max-sm:items-center max-sm:gap-x-3 max-sm:gap-y-0",
      )}
    >
      {profileAvatar(view)}
      <div
        className={cn(
          "min-w-0",
          useCompactCommunity && "max-sm:grow max-sm:basis-[min-content]",
          useSideBySideMobileIdentity && "max-sm:contents",
        )}
      >
        {nameAndTrust(view)}
        <div className={useSideBySideMobileIdentity ? "max-sm:col-span-2" : undefined}>
          {aliases.length > 0 ? (
            <div className="mt-2 flex flex-wrap items-center gap-x-2 text-sm text-white/75">
              <span>AKA {aliases.join(", ")}</span>
              {remainingAliases.length > 0 ? (
                <details>
                  <summary className="cursor-pointer">+{remainingAliases.length} more</summary>
                  <span className="mt-1 block">{remainingAliases.join(", ")}</span>
                </details>
              ) : null}
            </div>
          ) : null}
          {profile.headline ? (
            <p className="mt-3 max-w-2xl text-base leading-7 text-white/85">{profile.headline}</p>
          ) : null}
          {metadata.length > 0 ? <p className="mt-2 text-sm text-white/70">{metadata.join(" / ")}</p> : null}
        </div>
      </div>
    </div>
  );
}

function visitorNavigation(view: ProfileView) {
  const {
    identity: { aboutCopy },
    links: { vrcdnStreams },
    navigation: { visitorLinks, visitorDestinations },
  } = view;
  return visitorLinks.length > 0 ? (
    <ProfileSectionNavigation
      className={cn(
        "flex flex-wrap gap-x-1 max-sm:justify-center max-sm:gap-x-0.5 max-sm:rounded-control max-sm:px-0.5 max-sm:ring-1 max-sm:ring-white/20 max-sm:ring-inset",
        aboutCopy && "lg:col-span-2 lg:row-start-2",
      )}
    >
      {visitorLinks.map(({ id, label }) => {
        const streamShortcut =
          id === visitorDestinations.streams.id && vrcdnStreams[0]?.item.link.source !== "community_submitted";
        const link = (
          <Link
            className={cn(
              "inline-flex min-h-11 items-center rounded-control px-2 text-sm font-medium text-white underline decoration-white/50 underline-offset-4 hover:decoration-current focus-visible:outline-2 focus-visible:outline-white max-sm:min-w-11 max-sm:justify-center max-sm:px-1",
              streamShortcut && streamStyles.streamShortcut,
            )}
            href={"#" + id}
            data-managed-fragment
            key={id}
          >
            {label}
          </Link>
        );

        return streamShortcut ? (
          <span className="relative flex" key={id}>
            {link}
            <span className={streamStyles.shortcutStatus}>Live now</span>
          </span>
        ) : (
          link
        );
      })}
    </ProfileSectionNavigation>
  ) : null;
}

function profileBanner(view: ProfileView) {
  const {
    identity: { aboutCopy },
    media: { bannerStyle },
    navigation: { visitorLinks },
    feature: { hasCommunityEvents },
    layout: { useCompactIdentity, useCompactCommunity, isRichPublicCommunity },
  } = view;
  return (
    <div
      className={
        useCompactIdentity
          ? cn("p-4 sm:p-6", useCompactCommunity && "max-sm:p-[16px]")
          : "relative bg-media bg-cover bg-center p-5 text-white sm:p-6"
      }
      style={bannerStyle}
    >
      {bannerStyle ? <span aria-hidden="true" className="absolute inset-0 bg-black/60" /> : null}
      <div
        className={cn(
          "relative grid gap-7",
          (isRichPublicCommunity || visitorLinks.length > 0) && "max-sm:gap-4",
          aboutCopy ? "lg:grid-cols-[minmax(0,1.2fr)_minmax(18rem,0.8fr)] lg:items-center" : undefined,
        )}
      >
        {profileSummary(view)}
        {visitorNavigation(view)}
        {communityEvent(view)}
        {aboutCopy ? (
          <div
            className={cn(
              "border-white/20 lg:border-l lg:pl-7",
              hasCommunityEvents && "lg:col-start-2 lg:row-span-2 lg:row-start-1",
            )}
          >
            <h2 className="text-sm font-semibold text-white/70">About</h2>
            <p className="mt-2 max-w-xl text-base leading-7 text-white/88">{aboutCopy}</p>
          </div>
        ) : null}
      </div>
    </div>
  );
}

export function profileHero(view: ProfileView, profileLinks: ReactNode, profileOwnership: ReactNode) {
  const {
    profile,
    links: { creatorLinks },
    layout: { useCompactCommunity, useCompactIdentity, isRichPublicPerson, moveOwnershipBelowContent },
  } = view;
  return (
    <div
      className={
        useCompactIdentity
          ? cn(
              "mx-auto w-full max-w-2xl rounded-panel border border-border-strong bg-surface-strong",
              !useCompactCommunity && "shadow-panel",
            )
          : "contents"
      }
    >
      <section
        aria-labelledby={`profile-title-${profile.slug}`}
        className={
          useCompactIdentity
            ? cn(
                useCompactCommunity &&
                  creatorLinks.length > 0 &&
                  "lg:grid lg:grid-cols-[minmax(0,1fr)_13rem] lg:items-center",
              )
            : cn(
                "overflow-hidden rounded-card border border-border bg-media shadow-panel",
                isRichPublicPerson && "max-sm:[html[data-theme=light]_&]:shadow-sm",
              )
        }
      >
        {profileBanner(view)}
        {useCompactCommunity && creatorLinks.length > 0 ? profileLinks : null}
      </section>

      {!moveOwnershipBelowContent ? profileOwnership : null}
    </div>
  );
}
