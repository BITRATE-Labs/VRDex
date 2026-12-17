import type { PublicVerifiedConnection } from "@vrdex/api-contracts";
import { mergeVerifiedVrchatLinks, isVerifiedVrchatLink } from "@/lib/profile-link-verification";
import Link from "next/link";
import { ArrowDown, ChevronRight, ExternalLink } from "lucide-react";
import { ItemGroup } from "@bitrate-labs/design-system/ui/item-group";
import { inlineActionClassName } from "@/components/ui/action-card";
import type { Id } from "../../../../../convex/_generated/dataModel";
import { profileLinkHasCustomLabel,profileLinkPresentation,type ProfileLinkDestinationMetadata } from "../../../../../convex/_profileLinkPresentation";
import { parseProfileLinkDestination } from "../../../../../convex/_profileLinkDestination";
import { normalizeVrchatTargetId } from "../../../../../convex/_vrchatIdentity";
import { Fragment, type CSSProperties, type ReactNode } from "react";

import type { RecentClubSlot } from "../../../../../convex/_eventPublic";
import { LineupBilling } from "./lineup-billing";
import { authoredEventSchedule } from "../../../../../convex/_eventRuntime";
import { EventPreviewCard, EventScheduleNowLabel, type PublicEventPreview } from "./event-public-page";
import { EventScheduleRefresh } from "./discovery-schedule-refresh";
import { ViewerLocalEventDateTime, ViewerLocalEventTime } from "./viewer-local-event-times";
import { PublicMediaAssetCard } from "./public-media-asset-card";
import { EntityImage } from "@/components/ui/entity-image";
import { CommunityProfileActions } from "./community-profile-actions";
import { ProfileAvatarImage } from "./profile-avatar-image";
import { HomeLiveNow } from "./home-live-now";
import { ProfileVrcdnStreams } from "./profile-vrcdn-streams";
import streamStyles from "./profile-vrcdn-streams.module.css";
import { ProfilePrivateRecord } from "./profile-private-record";
import { ProfileSectionNavigation, RecentClubEventsSection } from "./profile-section-navigation";
import { ProfileRecentSets, type ProfileSet } from "./profile-recent-sets";
import { PublicGroupMembershipChart, type GroupMembership } from "./public-group-membership-chart";
import { FreshClubPopulation } from "./fresh-club-population";
import type { PopulationSeries } from "@/lib/public-group-statistics";
import { buttonVariants } from "@/components/ui/button";
import { Card, Eyebrow, SectionHeading, SectionTitle } from "@/components/ui/card";
import { PageContainer, PageShell } from "@/components/ui/page-shell";
import { searchProfileNote } from "@/lib/public-search";
import { VerifiedTrustMark } from "@/components/ui/verified-trust-mark";
import { avatarFrameStyle, defaultAvatarAppearance, type AvatarAppearance } from "@/lib/avatar-appearance";
import { cn } from "@/lib/cn";
import { formatCalendarDate } from "@/lib/calendar/zoned-date-time";
import { publicEventPath } from "@/lib/event-path";
import { uniqueProfileIdentityItems } from "@/lib/profile-identity-items";
import { PROFILE_SUGGESTION_LABEL, PROFILE_SUGGESTION_QUERY } from "@/lib/auth-copy";
import { profileClaimPath } from "@/lib/profile-claim";
import { hasRenderableProfileMediaKit } from "@/lib/profile-media-kit";
import { safeImageBackground, safeImageUrl } from "@/lib/safe-image";
import type { TwitchLiveState } from "@/lib/server/twitch-live";
import type { VrcdnLiveState } from "@/lib/vrcdn-live";
import { twitchLinkForLiveClaim, twitchLoginFromUrl } from "@/lib/twitch-url";
import { parseVrcdnStreamLinks, vrcdnPlaybackHref } from "../../../../../convex/_vrcdnLinks";

type ProfileTrustLabel =
  | "community_submitted"
  | "unclaimed"
  | "claimed_unverified"
  | "claimed_verified";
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
type WorldCreatorRole =
  | "world_author"
  | "builder"
  | "venue_operator"
  | "community_operator"
  | "media_credit"
  | "storefront_owner";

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
type ProfilePublicSectionKey = "about" | "events" | "links" | "media_kit" | "worlds" | "details";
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
    populationHistory?: Array<{ startAt: number; currentPopulation?: number; peakConcurrency: number; coverageRatio: number }>;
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

function initialsFor(name: string): string {
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join("");

  return initials || "VR";
}

const profileSectionKeys: ProfilePublicSectionKey[] = [
  "about",
  "events",
  "links",
  "media_kit",
  "worlds",
  "details",
];
const defaultProfileSectionOrder: ProfilePublicSectionKey[] = [...profileSectionKeys];

function normalizeProfileSectionOrder(input: readonly ProfilePublicSectionKey[] | undefined): ProfilePublicSectionKey[] {
  const seen = new Set<ProfilePublicSectionKey>();
  const normalized: ProfilePublicSectionKey[] = [];

  for (const section of input ?? []) {
    if (!profileSectionKeys.includes(section) || seen.has(section)) {
      continue;
    }

    seen.add(section);
    normalized.push(section);
  }

  for (const section of defaultProfileSectionOrder) {
    if (!seen.has(section)) {
      normalized.push(section);
    }
  }

  return normalized;
}

function safeHttpsUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && !parsed.username && !parsed.password ? parsed.href : null;
  } catch {
    return null;
  }
}

function roleLabel(role: WorldCreatorRole): string {
  return role
    .split("_")
    .map((word) => `${word[0]?.toUpperCase() ?? ""}${word.slice(1)}`)
    .join(" ");
}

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

function CommunityActivity({ profile, yearReferenceAt }: { profile: PublicCommunityProfile; yearReferenceAt?: number }) {
  const { telemetry, groupMembership } = profile;
  const memberCount = profile.appearance?.showMemberCount === false ? undefined : groupMembership?.latest ?? telemetry?.groupMemberCount;
  const growth = memberCount && groupMembership?.recentGrowth;
  const population = telemetry?.freshness === "current" ? telemetry.currentPopulation : undefined;
  const showMembershipHistory = profile.appearance?.showMemberHistory !== false && groupMembership;
  const recaps = new Map<string, number>();
  if (telemetry?.publicationPolicy !== "automatic_aggregate") {
    for (const recap of telemetry?.eventRecaps ?? []) {
      // Only an in-window reading sets currentPopulation. Coverage measures interpolated time.
      if (recap.event && recap.currentPopulation !== undefined) recaps.set(recap.event.slug, recap.peakConcurrency);
    }
  }

  return <>
    {(population && population.value > 0) || memberCount || showMembershipHistory ? (
      <section aria-label="Group activity" className="grid gap-2 border-t border-border py-5">
        {population && population.value > 0 ? <FreshClubPopulation population={population} /> : null}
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
    ) : null}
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
  return (
    <PageShell className="py-10">
      <PageContainer max="3xl">
      <Card className="shadow-panel" padding="lg">
        <Eyebrow>Public profile</Eyebrow>
        <h1 className="mt-4 text-4xl font-semibold tracking-[-0.04em]">
          {kind === "missing-url" ? "Convex URL not configured" : "Profile read failed"}
        </h1>
        <p className="mt-4 max-w-2xl text-sm leading-7 text-muted">
          {kind === "missing-url"
            ? "Run the local backend bootstrap before loading public profile pages from this worktree."
            : "Start the local Convex backend and reload this page once the profile query is reachable."}
        </p>
        <Link
          className={cn(buttonVariants({ size: "lg", variant: "secondary" }), "mt-6")}
          href="/"
        >
          Back to homepage
        </Link>
      </Card>
      </PageContainer>
    </PageShell>
  );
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
  const isPerson = profile.profileType === "person";
  const bannerStyle = safeImageBackground(profile.bannerImageUrl);
  const avatarImageUrl = safeImageUrl(profile.avatarImageUrl);
  const showUnframedClubImage = !isPerson && !embedded && !!avatarImageUrl;
  const mediaKit = profile.mediaKit ?? {
    additionalLogos: [],
    logos: [],
    assets: [],
    galleryAssets: [],
    compactDisplay: "profile_image" as const,
  };
  const avatarAppearance = mediaKit.avatarAppearance ?? defaultAvatarAppearance;
  const hasDefaultAvatarFrame = Object.entries(defaultAvatarAppearance).every(
    ([key, value]) => avatarAppearance[key as keyof AvatarAppearance] === value,
  );
  const avatarStyle: CSSProperties = avatarFrameStyle(undefined,
    showUnframedClubImage && hasDefaultAvatarFrame ? { ...avatarAppearance, borderEnabled: false } : avatarAppearance,
  );
  const eventPreviews = isPerson ? profile.upcomingEvents : profile.hostedEvents;
  const recentEventsOnly = !isPerson && !embedded && eventPreviews.length === 0 && Boolean(profile.recentEvents?.length);
  const recentSets = isPerson && !embedded ? profile.recentSets ?? [] : [];
  const scheduleNow = embedded ? undefined : yearReferenceAt;
  const eventSchedules = new Map(eventPreviews.map((event) => {
    if (scheduleNow === undefined) return [event, undefined] as const;
    const authored = authoredEventSchedule(event, scheduleNow);
    const { startAt } = event;
    const hasTimedStart = event.scheduleKind !== "date_only" && event.status !== "cancelled"
      && startAt !== undefined && Number.isFinite(startAt);
    return [event, {
      scheduledNow: authored.scheduledNow,
      started: hasTimedStart && startAt <= scheduleNow,
      nextTransition: authored.nextTransition ?? (hasTimedStart && startAt > scheduleNow ? startAt : Infinity),
    }] as const;
  }));
  const eventSectionLabel = recentSets.length && !eventPreviews.length ? "Recent sets"
    : recentSets.length || [...eventSchedules.values()].some((schedule) => schedule?.started) ? "Events" : "Upcoming events";
  const nextEventTransition = Math.min(...[...eventSchedules.values()].map((schedule) => schedule?.nextTransition ?? Infinity));
  const canClaim = profile.trustLabel === "community_submitted" || profile.trustLabel === "unclaimed";
  const showCommunityActions = !isPerson && !embedded;
  const clubSource = showCommunityActions ? searchProfileNote(profile.trustLabel) : undefined;
  // Owner-authored personalization wins when present; the factual/community
  // bio remains the fallback instead of rendering two competing About blocks.
  // An unclaimed record has no owner yet, so its longer community narrative is
  // not treated as owner-authored personalization.
  const aboutCopy = canClaim
    ? profile.bio?.trim()
    : profile.about?.trim() || profile.bio?.trim();
  const focusItems = uniqueProfileIdentityItems(
    isPerson
      ? [...profile.person.roleTags, ...profile.tags]
      : [profile.community.subtype, ...profile.community.categoryTags, ...profile.tags].filter(
          (item): item is string => Boolean(item),
        ),
  );
  const visibleLinks = mergeVerifiedVrchatLinks(profile.outboundLinks, profile.verifiedConnections ?? [])
    .map(link => ({ ...link, type: link.type ?? "website", source: link.source ?? "owner_authored" }));
  const validLinks = visibleLinks
    // VRCDN resolved before the HTTPS filter, because its stored value is an
    // identifier rather than an address and `safeHttpsUrl` drops it. Filtering
    // first took the stream back out of `vrcdnStreams` below, which is the whole
    // watch and copy surface for a creator whose only link is their stream.
    .map((link) => ({ link, href: vrcdnPlaybackHref(link.url) ?? safeHttpsUrl(link.url) }))
    .filter(
      (item): item is { link: (typeof visibleLinks)[number]; href: string } =>
        item.href !== null && item.href !== undefined,
    );
  // Use the same channel for the live probe and the rendered link.
  const selectedTwitchLink = twitchLinkForLiveClaim(visibleLinks);
  const twitchLink =
    (selectedTwitchLink && validLinks.find(({ link }) => link === selectedTwitchLink)) ??
    validLinks.find(({ link }) => link.type === "twitch" && twitchLoginFromUrl(link.url));
  const discordHandles = validLinks.flatMap((item) => {
    if (item.link.type !== "discord" || parseProfileLinkDestination(item.link)?.kind === "discord_guild") {
      return [];
    }

    const handle = ("handle" in item.link && typeof item.link.handle === "string" ? item.link.handle : undefined) ?? item.link.label.replace(/^Discord\s*:?\s*/i, "").trim();
    return handle && handle.toLowerCase() !== "discord" ? [{ handle, item }] : [];
  });
  const vrcdnStreams = validLinks.flatMap((item) => {
    const { link } = item;
    if (link.type !== "vrcdn") {
      return [];
    }

    const providerUrl = new URL(link.url);
    const stream = providerUrl.search || providerUrl.hash ? null : parseVrcdnStreamLinks(link.url);
    return stream ? [{ item, label: link.label, stream }] : [];
  });
  const creatorLinks = validLinks.filter(
    (item) =>
      !discordHandles.some((discord) => discord.item === item) &&
      !vrcdnStreams.some((vrcdn) => vrcdn.item === item),
  );
  const aliases = profile.aliases.slice(0, 3);
  const remainingAliases = profile.aliases.slice(3);
  const metadata = uniqueProfileIdentityItems([
    isPerson ? profile.person.pronouns : profile.community.subtype,
    profile.region,
    ...(profile.headline ? [] : focusItems.slice(0, 4)),
  ]);
  const galleryAssets = mediaKit.galleryAssets ?? [];
  const galleryAssetIds = new Set([
    ...galleryAssets.map((asset) => asset.assetId),
    ...(mediaKit.featuredAsset ? [mediaKit.featuredAsset.assetId] : []),
  ]);
  const remainingLogos = mediaKit.logos.filter((asset) => !galleryAssetIds.has(asset.assetId));
  const hasMediaKit = hasRenderableProfileMediaKit({
    additionalLogoCount: mediaKit.additionalLogos.length,
    galleryAssetCount: galleryAssets.length,
    galleryEnabled: mediaKitGalleryEnabled,
    hasPrimaryLogo: mediaKit.primaryLogo !== undefined,
    logoCount: mediaKit.logos.length,
  });
  const profileBasePath = `/${profile.slug}`;
  const sectionOrder = normalizeProfileSectionOrder(profile.appearance?.sectionOrder);
  const secondaryOrder = sectionOrder.filter((section) => section === "events" || section === "media_kit" || section === "worlds");
  const hasDefaultAppearance = mediaKit.compactDisplay === "profile_image"
    && hasDefaultAvatarFrame
    && sectionOrder.every((section, index) => section === defaultProfileSectionOrder[index]);
  const hasSparseIdentity = !embedded && canClaim && hasDefaultAppearance
    && !avatarImageUrl && !bannerStyle && !mediaKit.profileImage && !mediaKit.banner
    && !profile.headline?.trim() && !profile.about?.trim() && !aboutCopy && !profile.timezone?.trim()
    && aliases.length === 0 && focusItems.length === 0 && metadata.length === 0 && profile.genres.length === 0
    && !profile.verifiedConnections?.length
    && !hasMediaKit && !mediaKit.featuredAsset && mediaKit.assets.length === 0 && galleryAssets.length === 0
    && eventPreviews.length === 0 && recentSets.length === 0 && profile.worldCredits.length === 0;
  const groupDestination = creatorLinks.length === 1 ? parseProfileLinkDestination(creatorLinks[0].link) : null;
  const hasPrimaryGroupLink = groupDestination?.kind === "vrchat_group";
  const useCompactCommunity = !isPerson && hasSparseIdentity && !profile.telemetry && !profile.groupMembership
    && (visibleLinks.length === 0 || (visibleLinks.length === 1 && hasPrimaryGroupLink));
  const useCompactIdentity = useCompactCommunity || (isPerson && hasSparseIdentity && visibleLinks.length === 0);
  const isRichPublicCommunity = !isPerson && !embedded && !useCompactIdentity;
  const hasSingleCommunityEvent = isRichPublicCommunity && eventPreviews.length === 1;
  const hasCommunityEvents = isRichPublicCommunity && eventPreviews.length > 0;
  const featuredEvent = hasCommunityEvents
    ? eventPreviews.find(event => publicEventPath(event) && eventSchedules.get(event)?.scheduledNow)
      ?? eventPreviews.find(event => publicEventPath(event) && !eventSchedules.get(event)?.started)
      ?? eventPreviews.find(event => publicEventPath(event))
    : undefined;
  const featuredEventPath = featuredEvent ? publicEventPath(featuredEvent) : undefined;
  const communityGroupLinks = featuredEventPath ? creatorLinks.flatMap(({ link, href }) => {
    const destination = parseProfileLinkDestination(link);
    if (destination?.kind !== "vrchat_group") return [];

    const metadata = link.destination?.targetKey === destination.key && link.destination.kind === destination.kind
      ? link.destination : undefined;
    const resolvedGroupId = !destination.locator.startsWith("grp_") && metadata?.status === "resolved" && metadata.entityId
      ? normalizeVrchatTargetId(metadata.entityId, "vrchat_group") : null;
    const verified = link.verifiedAt !== undefined;
    return [{
      href,
      key: resolvedGroupId ? `vrchat_group:${resolvedGroupId}` : destination.key,
      verified,
      eligible: (link.source === "owner_authored" || verified) && metadata?.status !== "invalid",
    }];
  }) : [];
  const featuredGroupLink = new Set(communityGroupLinks.map(({ key }) => key)).size === 1
    ? communityGroupLinks.find(({ eligible, verified }) => eligible && verified)
      ?? communityGroupLinks.find(({ eligible }) => eligible)
    : undefined;
  const showCommunityEventListLink = hasCommunityEvents && (!featuredEventPath || eventPreviews.length > 1);
  const isRichPublicPerson = isPerson && !embedded && !useCompactIdentity;
  const useSideBySideMobileIdentity = isRichPublicCommunity || isRichPublicPerson;
  const moveOwnershipBelowContent = !embedded && (!isPerson || isRichPublicPerson);
  const visitorDestinations = {
    links: { id: "profile-links", label: "Links", available: creatorLinks.length > 0 || discordHandles.length > 0 },
    streams: { id: "profile-streams", label: "VRCDN", available: vrcdnStreams.length > 0 },
    events: { id: "profile-events", label: eventSectionLabel, available: eventPreviews.length > 0 || recentSets.length > 0 },
    media_kit: { id: "profile-media-kit", label: "Media kit", available: hasMediaKit },
    worlds: { id: "profile-worlds", label: "Worlds", available: profile.worldCredits.length > 0 },
  };
  const linksColumnSection = isRichPublicPerson && visitorDestinations.links.available && visitorDestinations.streams.available
    ? secondaryOrder.find((section) => visitorDestinations[section].available)
    : undefined;
  const visitorLinks = isRichPublicPerson
    ? (["links", "streams", ...secondaryOrder] as const)
      .map((section) => visitorDestinations[section])
      .filter(({ available }) => available)
    : [];
  function visitorHeading(section: "events" | "media_kit" | "worlds") {
    const { id, label } = visitorDestinations[section];
    return isRichPublicPerson ? (
      <SectionTitle
        className={cn("scroll-mt-24 focus-visible:rounded-control focus-visible:outline-2 focus-visible:outline-accent", section === "worlds" && "[@media(scripting:none)]:scroll-mt-32")}
        id={id}
        tabIndex={-1}
      >
        {label}
      </SectionTitle>
    ) : <SectionHeading>{label}</SectionHeading>;
  }
  const quietContributionStyle = "!text-muted underline decoration-border-strong underline-offset-4 hover:decoration-current";
  const ownershipActionClassName = cn("shrink-0 whitespace-nowrap max-sm:min-h-11", useCompactCommunity && quietContributionStyle);
  const secondarySections: Partial<Record<ProfilePublicSectionKey, ReactNode>> = {
    events: visitorDestinations.events.available || (!isPerson && !recentEventsOnly) ? (
      <section className={cn(
        "border-t border-border",
        useCompactCommunity ? "pb-4 pt-5 lg:pt-3" : "py-8",
        isRichPublicCommunity && "max-sm:py-5",
        hasSingleCommunityEvent && "lg:grid lg:grid-cols-2 lg:gap-x-3",
      )}>
        {scheduleNow !== undefined && Number.isFinite(nextEventTransition) ? (
          <EventScheduleRefresh nextTransition={nextEventTransition} serverNow={scheduleNow} />
        ) : null}
        <div className="flex flex-wrap items-center justify-between gap-3">
          {isPerson
            ? visitorHeading("events")
            : (
              <SectionTitle
                className={cn(
                  useCompactCommunity ? "text-xl" : "max-sm:text-xl",
                  hasCommunityEvents && "scroll-mt-24 focus-visible:rounded-control focus-visible:outline-2 focus-visible:outline-accent [@media(scripting:none)]:scroll-mt-32",
                )}
                id={hasCommunityEvents ? "profile-events" : undefined}
                tabIndex={hasCommunityEvents ? -1 : undefined}
              >
                Hosted events
              </SectionTitle>
            )}
          {!isPerson && embedded ? (
            <Link
              className={cn(buttonVariants({ variant: "ghost", size: "sm" }), "min-h-11 shrink-0 whitespace-nowrap", quietContributionStyle)}
              href={`/events/new?community=${encodeURIComponent(profile.slug)}`}
            >
              Add event
            </Link>
          ) : null}
        </div>
        {eventPreviews.length > 0 ? (
          <div className={cn(
            "mt-5 grid gap-3",
            isRichPublicCommunity && "max-sm:mt-3",
            hasSingleCommunityEvent && "lg:col-start-1",
            !hasSingleCommunityEvent && linksColumnSection !== "events" && "lg:grid-cols-2",
          )}>
            {eventPreviews.map((event) => (
              <EventPreviewCard event={event} key={`${event.slug ?? event.title}-${event.startAt}`} variant={isRichPublicCommunity ? "community" : undefined} scheduledNow={eventSchedules.get(event)?.scheduledNow} yearReferenceAt={yearReferenceAt} />
            ))}
          </div>
        ) : !isPerson ? <p className="mt-2 text-sm font-medium text-foreground">No events</p> : null}
        {recentSets.length > 0 ? (
          <>
            {eventPreviews.length > 0 ? <h3 className="mt-6 text-lg font-semibold">Recent sets</h3> : null}
            <ProfileRecentSets sets={recentSets} artist={profile.displayName} yearReferenceAt={yearReferenceAt} />
          </>
        ) : null}
      </section>
    ) : null,
    media_kit: hasMediaKit ? (
      <section className="border-t border-border py-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {visitorHeading("media_kit")}
          {mediaKit.logoZipUrl ? (
            <a className={cn(buttonVariants({ size: "sm", variant: "secondary" }), "max-sm:min-h-11")} download href={mediaKit.logoZipUrl}>
              Download logos
            </a>
          ) : null}
        </div>
        {mediaKitGalleryEnabled && mediaKit.featuredAsset ? (
          <div className="mt-5">
            <PublicMediaAssetCard asset={mediaKit.featuredAsset} featured label="Featured media" />
          </div>
        ) : null}
        <div className={cn("mt-5 grid gap-3 sm:grid-cols-2", linksColumnSection !== "media_kit" && "lg:grid-cols-3")}>
          {mediaKitGalleryEnabled ? (
            galleryAssets
              .filter((asset) => asset.assetId !== mediaKit.featuredAsset?.assetId)
              .map((asset, index) => (
                <PublicMediaAssetCard asset={asset} compactOnMobile key={asset.assetId} label={`Media ${index + 1}`} />
              ))
          ) : (
            <>
              {mediaKit.primaryLogo ? <PublicMediaAssetCard asset={mediaKit.primaryLogo} label="Primary logo" /> : null}
              {mediaKit.additionalLogos.map((asset, index) => (
                <PublicMediaAssetCard asset={asset} key={asset.assetId} label={`Logo ${index + 2}`} />
              ))}
            </>
          )}
          {mediaKitGalleryEnabled
            ? remainingLogos.map((asset, index) => (
                <PublicMediaAssetCard asset={asset} compactOnMobile key={asset.assetId} label={`Logo ${index + 1}`} />
              ))
            : null}
        </div>
      </section>
    ) : null,
    worlds: profile.worldCredits.length > 0 ? (
      <section className="border-t border-border py-8">
        {visitorHeading("worlds")}
        <div className={cn("mt-5 grid gap-3", linksColumnSection !== "worlds" && "lg:grid-cols-2")}>
          {profile.worldCredits.map((world) => (
            <Link
              className="group grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 rounded-card border border-border bg-surface-strong p-4 text-sm transition hover:border-border-strong focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent sm:items-start sm:gap-x-4 sm:gap-y-3"
              href={`/${world.slug}`}
              data-profile-world={isRichPublicPerson || undefined}
              key={world.slug}
            >
              <EntityImage
                className={cn("h-11 w-16 rounded-control border border-border bg-canvas-muted text-foreground sm:h-16 sm:w-24", world.summary && "sm:row-span-2")}
                label={world.displayName}
                sizes="(min-width: 640px) 96px, 64px"
                src={world.heroImageUrl}
              />
              <span className="min-w-0 break-words">
                <span className="block text-lg font-semibold">{world.displayName}</span>
                <span className="mt-1 block font-medium text-foreground">{world.roles.map(roleLabel).join(", ")}</span>
              </span>
              <ChevronRight aria-hidden="true" className="size-4 text-muted group-hover:text-accent-strong sm:mt-1" />
              {world.summary ? (
                <span className="col-span-3 line-clamp-3 break-words leading-6 text-muted sm:col-span-2 sm:col-start-2 sm:line-clamp-2">{world.summary}</span>
              ) : null}
            </Link>
          ))}
        </div>
      </section>
    ) : null,
  };

  const profileLinks = (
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
      links={creatorLinks.map(({ link, href }) => {
        const connection = link.verifiedAt === undefined ? undefined : profile.verifiedConnections?.find(connection =>
          isVerifiedVrchatLink(link.url, [{ ...connection, verified: true }]));
        const display = profileLinkPresentation(link, connection?.assetExternalId);
        const hideCaption = useCompactCommunity && !profileLinkHasCustomLabel(link)
          && (display.label === profile.displayName || (groupDestination?.locator.startsWith("grp_")
            && display.label === profileLinkPresentation({ type: link.type, url: link.url }).label));
        return {
          href, type: link.type, key: `${link.type}-${link.url}`, ...display,
          hideCaption,
          platform: link.type === "twitch" ? "Twitch" : display.platform,
          label: link.type === "twitch" ? twitchLoginFromUrl(link.url) ?? display.label : connection && !profileLinkHasCustomLabel(link)
            ? connection.displayName || display.label : display.label,
          live: link === twitchLink?.link && profile.twitchLive?.status === "live",
          verifiedAt: link.verifiedAt,
        };
      })}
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
  const communityHeroLinkClassName = "inline-flex min-h-11 w-fit items-center gap-1.5 rounded-control text-sm font-medium text-white underline decoration-current/50 underline-offset-4 hover:decoration-current focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white";
  const communityEventEntry = hasCommunityEvents ? (
    <div className={cn("grid min-w-0 gap-1", aboutCopy && "lg:col-start-1 lg:row-start-2")}>
      {featuredEvent && featuredEventPath ? (
        <Link
          className="group grid min-h-11 w-full max-w-lg grid-cols-[minmax(0,1fr)_auto] items-center gap-2 rounded-control border border-white/45 bg-white/10 px-3 py-2 text-white hover:border-white/65 hover:bg-white/15 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white sm:gap-3"
          href={featuredEventPath}
        >
          <span className="min-w-0">
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs leading-4 font-medium text-white/85">
              <span>{eventSchedules.get(featuredEvent)?.started ? "Hosted event" : "Next event"}</span>
              {eventSchedules.get(featuredEvent)?.scheduledNow ? <EventScheduleNowLabel onArtwork /> : null}
            </span>
            <span className="block wrap-anywhere text-base leading-5 font-bold group-hover:underline">{featuredEvent.title}</span>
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
      {featuredEvent?.nextSlots?.length && featuredEvent.scheduleKind !== "date_only" ? (
        <details className="w-full max-w-lg px-3 text-sm text-white">
          <summary className="w-fit cursor-pointer py-2 font-medium">Lineup preview</summary>
          <ul className="grid gap-1 pb-2">
            {featuredEvent.nextSlots.map((slot, index) => (
              <li className="flex flex-wrap gap-x-2" key={index}>
                <ViewerLocalEventTime timestamp={slot.startAt} />
                <span>{slot.performer?.displayName ?? slot.displayLabel}</span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {featuredGroupLink ? (
        <a
          className={cn(buttonVariants({ variant: "inverse", size: "sm" }), "min-h-11 w-fit gap-2 border-white/50 bg-transparent px-3 hover:bg-white/10 focus-visible:ring-white")}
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
          <Link
            className={communityHeroLinkClassName}
            href="#profile-events"
            data-managed-fragment
          >
            Hosted events
            <ArrowDown aria-hidden="true" className="size-3.5" />
          </Link>
        </ProfileSectionNavigation>
      ) : null}
    </div>
  ) : null;
  const stackOwnershipPrompt = !embedded && isPerson && !useCompactIdentity;
  const profileOwnership = canClaim && !showCommunityActions ? (
    <aside
      aria-label="Profile ownership"
      className={useCompactIdentity
        ? cn("grid gap-2 border-t border-border py-4", useCompactCommunity ? "lg:py-2" : "px-4 sm:px-6")
        : cn("flex flex-wrap items-center justify-between gap-x-6 gap-y-3 py-2", moveOwnershipBelowContent && "border-t border-border pt-4")}
    >
      {!moveOwnershipBelowContent
        ? <p className={useCompactIdentity ? "text-sm font-medium text-foreground" : "text-sm text-muted"}>Unclaimed</p>
        : null}
      <div className={cn("flex flex-wrap items-center gap-x-3 gap-y-2", stackOwnershipPrompt && "basis-full sm:basis-auto")}>
        <p className={cn("text-sm text-muted", (useCompactIdentity || stackOwnershipPrompt) && "basis-full sm:basis-auto")}>
          {isPerson ? "Is this your profile?" : "Manage this community?"}
        </p>
        <Link
          className={cn(buttonVariants({ size: "sm", variant: useCompactCommunity ? "ghost" : "secondary" }), ownershipActionClassName)}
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
    </aside>
  ) : null;
  const Shell = embedded ? Fragment : PageShell;
  return (
    <Shell {...(embedded ? {} : { className: cn(
      useCompactCommunity && "max-sm:px-[clamp(12px,calc(24px_-_0.5rem),16px)] max-sm:py-[32px]",
      isRichPublicPerson && visitorDestinations.links.available && "max-sm:pt-6",
    ) })}>
      <PageContainer className={cn(
        useCompactCommunity && "max-w-2xl lg:gap-4",
        isRichPublicCommunity && "max-sm:gap-3",
        isRichPublicPerson && streamStyles.profile,
      )}>

        <div className={useCompactIdentity ? cn("mx-auto w-full max-w-2xl rounded-panel border border-border-strong bg-surface-strong", !useCompactCommunity && "shadow-panel") : "contents"}>
          <section
            aria-labelledby={`profile-title-${profile.slug}`}
            className={useCompactIdentity
              ? cn(
                  showCommunityActions && "relative",
                  useCompactCommunity && creatorLinks.length > 0 && "lg:grid lg:grid-cols-[minmax(0,1fr)_13rem] lg:items-center lg:pe-14",
                )
              : cn(
                "rounded-card border border-border bg-media shadow-panel",
                showCommunityActions ? "relative" : "overflow-hidden",
                isRichPublicPerson && "max-sm:[html[data-theme=light]_&]:shadow-sm",
              )}
          >
            {!isPerson && bannerStyle ? (
              <div aria-hidden="true" className={cn("aspect-[5.5] border-b border-border bg-cover bg-center", showCommunityActions && "rounded-t-[inherit]")} style={bannerStyle} />
            ) : null}
            {showCommunityActions ? <CommunityProfileActions slug={profile.slug} canClaim={canClaim} /> : null}
            <div
              className={cn(
                useCompactIdentity
                  ? cn("p-4 sm:p-6", useCompactCommunity && "max-sm:p-[16px]")
                  : "relative bg-media bg-cover bg-center p-5 text-white sm:p-6",
                isRichPublicCommunity && "max-sm:@container/club-identity max-sm:p-[16px]",
                showCommunityActions && !bannerStyle && (useCompactCommunity && creatorLinks.length > 0
                  ? "max-lg:pe-16" : "pe-16"),
                showCommunityActions && !useCompactIdentity && "rounded-b-[inherit]",
                showCommunityActions && !useCompactIdentity && !bannerStyle && "rounded-t-[inherit]",
              )}
              style={isPerson ? bannerStyle : undefined}
            >
              {isPerson && bannerStyle ? <span aria-hidden="true" className="absolute inset-0 bg-black/60" /> : null}
              <div
                className={cn(
                  "relative grid gap-7",
                  (isRichPublicCommunity || visitorLinks.length > 0) && "max-sm:gap-4",
                  aboutCopy ? "lg:grid-cols-[minmax(0,1.2fr)_minmax(18rem,0.8fr)] lg:items-center" : undefined,
                )}
              >
                <div className={cn(
                  "flex min-w-0",
                  useCompactIdentity ? "items-center gap-3 sm:gap-4" : "flex-col gap-6 sm:flex-row sm:items-center",
                  useCompactCommunity && "max-sm:@container/compact-community max-sm:flex-wrap max-sm:gap-[12px]",
                  useSideBySideMobileIdentity && "max-sm:grid max-sm:grid-cols-[auto_minmax(0,1fr)] max-sm:items-center max-sm:gap-x-3 max-sm:gap-y-0",
                  isRichPublicCommunity && "@max-[14rem]/club-identity:flex @max-[14rem]/club-identity:gap-[12px]",
                )}>
                  <div className={cn(
                    "relative w-fit shrink-0",
                    useCompactCommunity && "@max-[12rem]/compact-community:self-start @max-[9rem]/compact-community:hidden",
                  )}>
                    <div
                      className={cn(
                        "relative flex items-center justify-center overflow-hidden font-semibold",
                        useCompactIdentity
                          ? "size-14 rounded-control border border-border-strong bg-surface-elevated text-xl text-foreground sm:size-16"
                          : "size-24 text-3xl",
                        !useCompactIdentity && !showUnframedClubImage && "bg-white/20 shadow-panel",
                        useCompactCommunity && "max-sm:size-[56px] max-sm:text-[min(1.25rem,24px)]",
                        useSideBySideMobileIdentity && "max-sm:size-14 max-sm:text-xl",
                        isRichPublicCommunity && "@max-[14rem]/club-identity:size-[56px] @max-[14rem]/club-identity:text-[24px]",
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
                  <div className={cn(
                    "min-w-0",
                    useCompactCommunity && "max-sm:grow max-sm:basis-[min-content]",
                    useSideBySideMobileIdentity && "max-sm:contents",
                  )}>
                    <div className="min-w-0">
                      <h1
                        className={cn(
                          "break-words font-semibold",
                          useCompactIdentity ? "text-3xl leading-tight sm:text-4xl" : "text-4xl leading-none sm:text-5xl",
                          (useCompactCommunity || useSideBySideMobileIdentity) && "max-sm:text-2xl max-sm:leading-tight",
                          isRichPublicCommunity && "@max-[14rem]/club-identity:text-xl",
                        )}
                        id={`profile-title-${profile.slug}`}
                      >
                        {profile.displayName}
                      </h1>
                      {clubSource ? (
                        <p className={cn("mt-1 text-sm", useCompactCommunity ? "text-muted" : "text-white/75")}>{clubSource}</p>
                      ) : null}
                      {isPerson && canClaim && moveOwnershipBelowContent ? (
                        <p className="mt-1 text-sm font-semibold text-white/75">Unclaimed</p>
                      ) : null}
                    </div>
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
                      {profile.headline ? <p className="mt-3 max-w-2xl text-base leading-7 text-white/85">{profile.headline}</p> : null}
                      {metadata.length > 0 ? <p className="mt-2 text-sm text-white/70">{metadata.join(" / ")}</p> : null}
                    </div>
                  </div>
                </div>
                {visitorLinks.length > 0 ? (
                  <ProfileSectionNavigation
                    className={cn(
                      "flex flex-wrap gap-x-1 max-sm:justify-center max-sm:gap-x-0.5 max-sm:rounded-control max-sm:px-0.5 max-sm:ring-1 max-sm:ring-white/20 max-sm:ring-inset",
                      aboutCopy && "lg:col-span-2 lg:row-start-2",
                    )}
                  >
                    {visitorLinks.map(({ id, label }) => {
                      const streamShortcut = id === visitorDestinations.streams.id && vrcdnStreams[0]?.item.link.source !== "community_submitted";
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
                      ) : link;
                    })}
                  </ProfileSectionNavigation>
                ) : null}
                {communityEventEntry}
                {aboutCopy ? (
                  <div className={cn(
                    "border-white/20 lg:border-l lg:pl-7",
                    hasCommunityEvents && "lg:col-start-2 lg:row-span-2 lg:row-start-1",
                  )}>
                    <h2 className="text-sm font-semibold text-white/70">About</h2>
                    <p className="mt-2 max-w-xl text-base leading-7 text-white/88">{aboutCopy}</p>
                  </div>
                ) : null}
              </div>
            </div>
            {useCompactCommunity && creatorLinks.length > 0 ? profileLinks : null}
          </section>

          {!moveOwnershipBelowContent ? profileOwnership : null}
        </div>

        {profile.profileType === "person" && <HomeLiveNow key={profile.slug} performerSlug={profile.slug} />}
        {!useCompactCommunity ? profileLinks : null}

        {!isPerson && !embedded ? <CommunityActivity profile={profile} yearReferenceAt={yearReferenceAt} /> : null}

        {secondaryOrder.map((section) => {
          const content = section === linksColumnSection ? null : secondarySections[section];
          return content ? <Fragment key={section}>{content}</Fragment> : null;
        })}

        {moveOwnershipBelowContent ? profileOwnership : null}

        {!embedded ? <ProfilePrivateRecord profilePath={profileBasePath} slug={profile.slug} community={!isPerson} profileId={profile.id as Id<"profiles"> | undefined} /> : null}
      </PageContainer>
    </Shell>
  );
}
