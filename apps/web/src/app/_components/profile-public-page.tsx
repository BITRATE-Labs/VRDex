import type { PublicVerifiedConnection } from "@vrdex/api-contracts";
import type { Id } from "../../../../../convex/_generated/dataModel";
import { type ProfileLinkDestinationMetadata } from "../../../../../convex/_profileLinkPresentation";
import { Fragment } from "react";
import { type PublicEventPreview } from "./event-public-page";
import { HomeLiveNow } from "./home-live-now";
import streamStyles from "./profile-vrcdn-streams.module.css";
import { ProfilePrivateRecord } from "./profile-private-record";
import { PublicGroupMembershipChart, type GroupMembership } from "./public-group-membership-chart";
import { CommunityPopulationHistory } from "./public-group-population-chart";
import {
  CommunityActivityDetails,
  CommunityActivitySection,
  CommunityActivitySummary,
} from "./community-activity-layout";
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
  person: {
    pronouns?: string;
    roleTags: string[];
  };
};

type PublicCommunityProfile = PublicProfileBase & {
  profileType: "community";
  community: {
    subtype?: string;
    categoryTags: string[];
  };
  groupMembership?: GroupMembership;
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
      peakConcurrency: number;
      playerHours: number;
      durationMinutes: number;
      coverageRatio: number;
    }>;
  };
};

export type PublicProfile = PublicPersonProfile | PublicCommunityProfile;

function publishedActivity(telemetry: PublicCommunityProfile["telemetry"]) {
  const automatic = telemetry?.publicationPolicy === "automatic_aggregate";
  const instanceHistory = automatic ? undefined : telemetry?.instanceHistory;
  const eventRecaps = automatic ? undefined : telemetry?.eventRecaps;
  return { instanceHistory, eventRecaps };
}

function activityHistory(
  { telemetry, groupMembership }: PublicCommunityProfile,
  showCount: boolean,
  showHistory: boolean,
) {
  const memberCount = showCount ? (groupMembership?.latest ?? telemetry?.groupMemberCount) : undefined;
  const membershipHistory =
    showHistory && groupMembership ? (
      <div className="mt-6">
        <PublicGroupMembershipChart membership={groupMembership} />
      </div>
    ) : null;
  const { instanceHistory, eventRecaps } = publishedActivity(telemetry);
  const history = telemetry?.populationHistory ?? [];
  const historyMax = Math.max(1, ...history.map((point) => point.peakConcurrency));
  const hasPopulation = telemetry?.currentPopulation || history.length > 0;
  return { memberCount, membershipHistory, instanceHistory, eventRecaps, history, historyMax, hasPopulation };
}

function hasActivity(profile: PublicCommunityProfile, data: ReturnType<typeof activityHistory>) {
  const { hasPopulation, memberCount, membershipHistory, instanceHistory, eventRecaps } = data;
  return Boolean(
    hasPopulation ||
    memberCount ||
    profile.telemetry?.groupMemberGrowth ||
    membershipHistory ||
    instanceHistory?.length ||
    eventRecaps?.length,
  );
}

function CommunityActivity({ profile }: { profile: PublicCommunityProfile }) {
  const { telemetry, groupMembership } = profile;
  const showCount = profile.appearance?.showMemberCount !== false;
  const showHistory = profile.appearance?.showMemberHistory !== false;
  if (telemetry?.populationSeries)
    return (
      <CommunityPopulationHistory
        key={profile.slug}
        slug={profile.slug}
        initialActivity={{ telemetry, groupMembership, showCount, showHistory }}
        now={telemetry.populationSeries.endAt}
      />
    );
  const activity = activityHistory(profile, showCount, showHistory);
  if (!hasActivity(profile, activity)) return null;
  const { memberCount, membershipHistory, instanceHistory, eventRecaps, history, historyMax, hasPopulation } =
    activity;
  return (
    <CommunityActivitySection freshness={hasPopulation ? telemetry?.freshness : undefined}>
      <CommunityActivitySummary
        currentPopulation={telemetry?.currentPopulation}
        memberCount={memberCount}
        memberGrowth={telemetry?.groupMemberGrowth}
      />
      {membershipHistory}
      {history.length > 0 ? (
        <div
          className="mt-6"
          aria-label="Hourly peak population history. Missing buckets are blank."
          role="img"
        >
          <div className="flex h-32 items-end gap-1 border-b border-border" aria-hidden="true">
            {history.map((point) => {
              const missing = point.currentPopulation === undefined || point.coverageRatio <= 0;
              return (
                <span
                  className={cn(
                    "min-w-1 flex-1",
                    missing ? "bg-transparent" : "bg-accent",
                    !missing && (point.coverageRatio < 0.5 ? "opacity-30" : "opacity-85"),
                  )}
                  key={point.startAt}
                  style={{
                    height: missing ? 0 : `${Math.max(3, (point.peakConcurrency / historyMax) * 100)}%`,
                  }}
                />
              );
            })}
          </div>
          <p className="mt-2 text-xs text-muted">Hourly peak population · gaps remain unfilled</p>
        </div>
      ) : null}
      <CommunityActivityDetails instanceHistory={instanceHistory} eventRecaps={eventRecaps} />
    </CommunityActivitySection>
  );
}

export function ProfileBackendNotice({ kind }: { kind: "missing-url" | "error" }) {
  return <PublicBackendNotice kind={kind} page="profile" />;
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

        {profile.profileType === "community" ? <CommunityActivity profile={profile} /> : null}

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
