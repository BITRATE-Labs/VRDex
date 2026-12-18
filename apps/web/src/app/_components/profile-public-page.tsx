import type { PublicVerifiedConnection } from "@vrdex/api-contracts";
import type { Id } from "../../../../../convex/_generated/dataModel";
import { type ProfileLinkDestinationMetadata } from "../../../../../convex/_profileLinkPresentation";
import { Fragment } from "react";
import { type PublicEventPreview } from "./event-public-page";
import { HomeLiveNow } from "./home-live-now";
import streamStyles from "./profile-vrcdn-streams.module.css";
import { ProfilePrivateRecord } from "./profile-private-record";
import { PublicGroupMembershipChart, type GroupMembership } from "./public-group-membership-chart";
import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { ItemGroup } from "@bitrate-labs/design-system/ui/item-group";
import { SectionTitle } from "@/components/ui/card";
import { inlineActionClassName } from "@/components/ui/action-card";
import { EntityImage } from "@/components/ui/entity-image";
import { formatCalendarDate } from "@/lib/calendar/zoned-date-time";
import { publicEventPath } from "@/lib/event-path";
import { safeImageUrl } from "@/lib/safe-image";
import type { RecentClubSlot } from "../../../../../convex/_eventPublic";
import type { ProfileSet } from "./profile-recent-sets";
import { LineupBilling } from "./lineup-billing";
import { RecentClubEventsSection } from "./profile-section-navigation";
import { FreshClubPopulation } from "./fresh-club-population";
import { ViewerLocalEventDateTime } from "./viewer-local-event-times";
import type { PopulationSeries } from "@/lib/public-group-statistics";
import { PublicBackendNotice } from "./public-backend-notice";
import { PageContainer, PageShell } from "@/components/ui/page-shell";
import { type AvatarAppearance } from "@/lib/avatar-appearance";
import { cn } from "@/lib/cn";
import type { TwitchLiveState } from "@/lib/server/twitch-live";
import type { VrcdnLiveState } from "@/lib/vrcdn-live";
import { publicProfileView } from "./profile-public-view";
import { profileSections, profileStreams } from "./profile-public-sections";
import { profileOwnershipPrompt, profileHero } from "./profile-public-identity";
import { type WorldCreatorRole } from "./world-credit";

type ProfileTrustLabel = "community_submitted" | "unclaimed" | "claimed_unverified" | "claimed_verified";
type ProfileLinkType =
  | "vrchat_profile"
  | "vrcdn"
  | "discord"
  | "soundcloud"
  | "mixcloud"
  | "twitch"
  | "youtube"
  | "spotify"
  | "bandcamp"
  | "instagram"
  | "linktree"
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
type LinkSource = "owner_authored" | "reviewed" | "partner_provided" | "community_submitted";
type LinkPresentation = "icon" | "copy";

type PublicProfileGenre = {
  slug: string;
  displayName: string;
  displayLabel?: string;
  featured?: boolean;
};

type PublicProfileAsset = {
  assetId: string;
  label?: string;
  caption?: string;
  altText?: string;
  credit?: string;
  creditUrl?: string;
  detailsUrl?: string;
  mimeType: string;
  byteSize: number;
  downloadMimeType?: string;
  downloadByteSize?: number;
  sourcePreserved?: boolean;
  imageUrl: string;
  downloadUrl: string;
};

type PublicProfileMediaKit = {
  profileImage?: PublicProfileAsset;
  banner?: PublicProfileAsset;
  featuredAsset?: PublicProfileAsset;
  primaryLogo?: PublicProfileAsset;
  additionalLogos: PublicProfileAsset[];
  logos: PublicProfileAsset[];
  assets: PublicProfileAsset[];
  galleryAssets?: PublicProfileAsset[];
  logoZipUrl?: string;
  compactDisplay: "profile_image" | "logo";
  avatarAppearance?: PublicProfileAvatarAppearance;
};

type PublicProfileAvatarAppearance = AvatarAppearance;
export type ProfilePublicSectionKey = "about" | "events" | "links" | "media_kit" | "worlds" | "details";
type PublicProfileAppearance = {
  sectionOrder: ProfilePublicSectionKey[];
  showMemberCount?: boolean;
  showMemberHistory?: boolean;
};

type PublicProfileBase = {
  id?: string;
  profileType: "person" | "community";
  slug: string;
  displayName: string;
  aliases: string[];
  tags: string[];
  genres: PublicProfileGenre[];
  headline?: string;
  bio?: string;
  about?: string;
  avatarImageUrl?: string;
  bannerImageUrl?: string;
  region?: string;
  timezone?: string;
  trustLabel: ProfileTrustLabel;
  updatedAt?: number;
  source?: {
    sourceType: "community";
    label: string;
    submittedAt?: number;
  };
  verifiedConnections?: PublicVerifiedConnection[];
  outboundLinks: Array<{
    type: ProfileLinkType;
    label: string;
    labelMode?: "automatic" | "custom";
    destination?: ProfileLinkDestinationMetadata;
    url: string;
    handle?: string;
    presentation?: LinkPresentation;
    source: LinkSource;
  }>;
  worldCredits: Array<{
    slug: string;
    displayName: string;
    roles: WorldCreatorRole[];
    heroImageUrl?: string;
    tags: string[];
    summary?: string;
    sourceLabel?: string;
  }>;
  upcomingEvents: PublicEventPreview[];
  hostedEvents: PublicEventPreview[];
  appearance?: PublicProfileAppearance;
  mediaKit?: PublicProfileMediaKit;
  twitchLive?: TwitchLiveState;
  vrcdnLive?: Record<string, VrcdnLiveState>;
};

type PublicPersonProfile = PublicProfileBase & {
  profileType: "person";
  recentSets?: ProfileSet[];
  person: {
    pronouns?: string;
    roleTags: string[];
  };
};

type RecentClubPreview = Omit<PublicEventPreview, "nextSlots"> & { nextSlots?: RecentClubSlot[] };

type PublicCommunityProfile = PublicProfileBase & {
  profileType: "community";
  community: {
    subtype?: string;
    categoryTags: string[];
  };
  recentEvents?: RecentClubPreview[];
  groupMembership?: GroupMembership & { recentGrowth?: { value: number; startAt: number; endAt: number; days: number } };
  telemetry?: {
    publicationPolicy?: "automatic_aggregate" | "managed_categories";
    populationSeries?: PopulationSeries;
    freshness: "current" | "stale";
    observedAt?: number;
    currentPopulation?: { value: number; activeInstanceCount: number; observedAt: number };
    populationHistory?: Array<{
      startAt: number;
      currentPopulation?: number;
      peakConcurrency: number;
      coverageRatio: number;
    }>;
    groupMemberCount?: { value: number; observedAt: number };
    groupMemberGrowth?: { value: number; startAt: number; endAt: number };
    instanceHistory?: Array<{
      world: { slug: string; displayName: string } | null;
      openedAt: number;
      lastObservedAt: number;
      closedAt?: number;
    }>;
    eventRecaps?: Array<{
      event?: { slug: string; title: string };
      startAt: number;
      currentPopulation?: number;
      peakConcurrency: number;
      playerHours: number;
      durationMinutes: number;
      coverageRatio: number;
    }>;
  };
};

export type PublicProfile = PublicPersonProfile | PublicCommunityProfile;

function RecentClubEvent({
  event, peak, yearReferenceAt,
}: {
  event: RecentClubPreview;
  peak?: number;
  yearReferenceAt?: number;
}) {
  const path = publicEventPath(event);
  const artwork = safeImageUrl(event.thumbnailImageUrl) ?? safeImageUrl(event.posterImageUrl);
  // Recent events have no "now" cutoff. Their preview holds the first published slots.
  const slots = event.nextSlots ?? [];
  const rowClassName = cn(
    "flex min-h-[44px] min-w-0 flex-wrap items-center gap-x-3 gap-y-2 rounded-control pt-3 @xs:px-2",
    slots.length > 0 ? "pb-1" : "pb-3",
  );
  const action = cn(inlineActionClassName, "inline-flex min-h-[44px] min-w-[44px] max-w-full items-center rounded-control font-medium wrap-anywhere focus-visible:outline-2 focus-visible:outline-accent");
  const content = (
    <>
      <div className="grid min-w-0 flex-[1_1_9rem] items-center gap-x-4 gap-y-1 @2xl:grid-cols-[12rem_minmax(0,1fr)_auto]">
        <strong className={cn("wrap-anywhere font-semibold leading-snug @xs:text-lg", path && "underline decoration-accent/50 underline-offset-4 group-hover:decoration-current")}>{event.title}</strong>
        {event.scheduleKind === "date_only" && event.eventDate ? (
          <time className="text-sm text-muted @2xl:-order-1" dateTime={event.eventDate}>{formatCalendarDate(event.eventDate)}</time>
        ) : (
          <ViewerLocalEventDateTime className="text-sm text-muted tabular-nums @2xl:-order-1"
            timestamp={event.startAt} yearReferenceAt={yearReferenceAt} />
        )}
        {peak === undefined ? null : <span className="text-sm text-muted"><strong className="text-foreground tabular-nums">{peak.toLocaleString("en-US")}</strong> peak online</span>}
      </div>
      {artwork ? (
        <EntityImage alt="" label={event.title} src={artwork} sizes="64px" imageClassName="object-contain"
          className="-order-1 size-[64px] shrink-0 rounded-control @xs:order-none @2xl:size-[48px]" />
      ) : null}
      {path ? <ChevronRight className="hidden size-4 shrink-0 text-muted group-hover:text-foreground @xs:block" aria-hidden="true" /> : null}
    </>
  );

  return (
    <div role="listitem" className="min-w-0">
      {path ? (
        <Link className={cn(rowClassName, "group hover:bg-surface-elevated focus-visible:bg-surface-elevated focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent")} href={path} data-recent-event="event">
          {content}
        </Link>
      ) : <div className={rowClassName}>{content}</div>}
      {slots.length > 0 ? (
        <div className="flex min-w-0 flex-wrap items-center gap-x-4 pb-2 text-sm @xs:px-2 @2xl:ml-[13rem]">
          {path && event.slotCount > slots.length ? (
            <Link href={`${path}#event-lineup`} className={action} data-recent-event="lineup"
              aria-label={`Full lineup for ${event.title}`}>
              Full lineup
            </Link>
          ) : <span className="text-muted">Lineup</span>}
          <ul className="flex min-w-0 flex-wrap items-center gap-x-4">
            {slots.map(({ performer, performers, displayLabel, startAt }, index) => {
              const creditKey = `${event.slug ?? event.title}:${index}`;
              const label = performer && /^Session \d+$/.test(displayLabel) ? performer.displayName : displayLabel;
              return (
                <li key={`${startAt}-${index}`} className="min-w-0 wrap-anywhere font-medium">
                  {performers?.length ? (
                    <LineupBilling
                      label={displayLabel}
                      people={performers}
                      attachPunctuation
                      renderPerson={(person, punctuation) => person.personSlug ? (
                        <Link className={action} href={`/${person.personSlug}`} aria-label={person.label}
                          data-recent-event={`${creditKey}:${performers.indexOf(person)}`}>
                          {person.label}{punctuation}
                        </Link>
                      ) : person.label + punctuation}
                    />
                  ) : performer ? (
                    <Link className={action} href={`/${performer.slug}`} data-recent-event={creditKey}>
                      {label}
                    </Link>
                  ) : label}
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

function groupActivityData({ telemetry, groupMembership, appearance }: PublicCommunityProfile) {
  const memberCount = appearance?.showMemberCount === false ? undefined : groupMembership?.latest ?? telemetry?.groupMemberCount;
  const population = telemetry?.freshness === "current" ? telemetry.currentPopulation : undefined;
  return {
    memberCount,
    growth: memberCount && groupMembership?.recentGrowth,
    population: population && population.value > 0 ? population : undefined,
    showMembershipHistory: appearance?.showMemberHistory !== false && groupMembership,
  };
}

function GroupActivity({ profile }: { profile: PublicCommunityProfile }) {
  const { memberCount, growth, population, showMembershipHistory } = groupActivityData(profile);
  if (!population && !memberCount && !showMembershipHistory) return null;
  return (
    <section aria-label="Group activity" className="grid gap-2 border-t border-border py-5">
      {population ? <FreshClubPopulation population={population} /> : null}
      {memberCount ? (
        <p className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted">
          <span><strong className="text-foreground">{memberCount.value.toLocaleString("en-US")}</strong> members</span>
          {growth ? (
            <span>
              <strong className="text-foreground">{new Intl.NumberFormat("en-US", { signDisplay: "exceptZero" }).format(growth.value)}</strong>
              {` (${growth.days} ${growth.days === 1 ? "day" : "days"})`}
            </span>
          ) : null}
        </p>
      ) : null}
      {showMembershipHistory ? (
        <details className="text-sm">
          <summary className="w-fit cursor-pointer py-2 font-medium">Total group membership</summary>
          <PublicGroupMembershipChart membership={showMembershipHistory} showHeading={false} />
        </details>
      ) : null}
    </section>
  );
}

function CommunityActivity({ profile, yearReferenceAt }: { profile: PublicCommunityProfile; yearReferenceAt?: number }) {
  const { telemetry } = profile;
  const recaps = new Map<string, number>();
  if (telemetry?.publicationPolicy !== "automatic_aggregate") {
    for (const recap of telemetry?.eventRecaps ?? []) {
      // Only an in-window reading sets currentPopulation. Coverage measures interpolated time.
      if (recap.event && recap.currentPopulation !== undefined) recaps.set(recap.event.slug, recap.peakConcurrency);
    }
  }

  return <>
    <GroupActivity profile={profile} />
    {profile.recentEvents?.length ? (
      <RecentClubEventsSection>
        <SectionTitle id="recent-club-events">Recent events</SectionTitle>
        <ItemGroup className="@container mt-2 gap-0 divide-y divide-border" data-brand="vrdex" data-variant="ruled">
          {profile.recentEvents.map(event => (
            <RecentClubEvent key={event.slug ?? event.title} event={event} yearReferenceAt={yearReferenceAt}
              peak={event.slug ? recaps.get(event.slug) : undefined} />
          ))}
        </ItemGroup>
      </RecentClubEventsSection>
    ) : null}
  </>;
}

export function ProfileBackendNotice({ kind }: { kind: "missing-url" | "error" }) {
  return <PublicBackendNotice kind={kind} page="profile" />;
}

function communityActivity({ profile, embedded, yearReferenceAt }: ReturnType<typeof publicProfileView>) {
  return profile.profileType === "community" && !embedded
    ? <CommunityActivity profile={profile} yearReferenceAt={yearReferenceAt} />
    : null;
}

export function ProfilePublicPage({
  profile,
  mediaKitGalleryEnabled,
  embedded = false,
  yearReferenceAt,
}: {
  profile: PublicProfile;
  mediaKitGalleryEnabled: boolean;
  embedded?: boolean;
  yearReferenceAt?: number;
}) {
  const view = publicProfileView(profile, mediaKitGalleryEnabled, embedded, yearReferenceAt);
  const { useCompactCommunity, isRichPublicCommunity, isRichPublicPerson, moveOwnershipBelowContent } =
    view.layout;
  const { visitorDestinations, secondaryOrder, linksColumnSection } = view.navigation;
  const secondarySections = profileSections(view);
  const profileLinks = profileStreams(view, secondarySections);
  const profileOwnership = profileOwnershipPrompt(view);
  const { profileBasePath } = view;
  const Shell = embedded ? Fragment : PageShell;
  return (
    <Shell
      {...(embedded
        ? {}
        : {
            className: cn(
              useCompactCommunity && "max-sm:px-[clamp(12px,calc(24px_-_0.5rem),16px)] max-sm:py-[32px]",
              isRichPublicPerson && visitorDestinations.links.available && "max-sm:pt-6",
            ),
          })}
    >
      <PageContainer
        className={cn(
          useCompactCommunity && "max-w-2xl lg:gap-4",
          isRichPublicCommunity && "max-sm:gap-3",
          isRichPublicPerson && streamStyles.profile,
        )}
      >
        {profileHero(view, profileLinks, profileOwnership)}
        {profile.profileType === "person" && <HomeLiveNow key={profile.slug} performerSlug={profile.slug} />}
        {!useCompactCommunity ? profileLinks : null}

        {communityActivity(view)}

        {secondaryOrder.map((section) => {
          const content = section === linksColumnSection ? null : secondarySections[section];
          return content ? <Fragment key={section}>{content}</Fragment> : null;
        })}

        {moveOwnershipBelowContent ? profileOwnership : null}

        {!embedded ? (
          <ProfilePrivateRecord
            profilePath={profileBasePath}
            slug={profile.slug}
            community={profile.profileType !== "person"}
            profileId={profile.id as Id<"profiles"> | undefined}
          />
        ) : null}
      </PageContainer>
    </Shell>
  );
}
