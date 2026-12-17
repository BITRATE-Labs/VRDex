import { mergeVerifiedVrchatLinks } from "@/lib/profile-link-verification";
import { parseProfileLinkDestination } from "../../../../../convex/_profileLinkDestination";
import { normalizeVrchatTargetId } from "../../../../../convex/_vrchatIdentity";
import { type CSSProperties } from "react";
import { authoredEventSchedule } from "../../../../../convex/_eventRuntime";
import { avatarFrameStyle, defaultAvatarAppearance, type AvatarAppearance } from "@/lib/avatar-appearance";
import { publicEventPath } from "@/lib/event-path";
import { uniqueProfileIdentityItems } from "@/lib/profile-identity-items";
import { hasRenderableProfileMediaKit } from "@/lib/profile-media-kit";
import { safeImageBackground, safeImageUrl } from "@/lib/safe-image";
import { twitchLinkForLiveClaim, twitchLoginFromUrl } from "@/lib/twitch-url";
import { parseVrcdnStreamLinks, vrcdnPlaybackHref } from "../../../../../convex/_vrcdnLinks";
import { type ProfilePublicSectionKey, type PublicProfile } from "./profile-public-page";

const profileSectionKeys: ProfilePublicSectionKey[] = [
  "about",
  "events",
  "links",
  "media_kit",
  "worlds",
  "details",
];
const defaultProfileSectionOrder: ProfilePublicSectionKey[] = [...profileSectionKeys];

function normalizeProfileSectionOrder(
  input: readonly ProfilePublicSectionKey[] | undefined,
): ProfilePublicSectionKey[] {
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

function profileEvents(profile: PublicProfile, embedded: boolean, yearReferenceAt?: number) {
  const isPerson = profile.profileType === "person";
  const eventPreviews = isPerson ? profile.upcomingEvents : profile.hostedEvents;
  const recentEventsOnly = !isPerson && !embedded && eventPreviews.length === 0 && Boolean(profile.recentEvents?.length);
  const recentSets = isPerson && !embedded ? profile.recentSets ?? [] : [];
  const scheduleNow = embedded ? undefined : yearReferenceAt;
  const eventSchedules = new Map(
    eventPreviews.map((event) => {
      if (scheduleNow === undefined) return [event, undefined] as const;
      const authored = authoredEventSchedule(event, scheduleNow);
      const { startAt } = event;
      const hasTimedStart =
        event.scheduleKind !== "date_only" &&
        event.status !== "cancelled" &&
        startAt !== undefined &&
        Number.isFinite(startAt);
      return [
        event,
        {
          scheduledNow: authored.scheduledNow,
          started: hasTimedStart && startAt <= scheduleNow,
          nextTransition:
            authored.nextTransition ?? (hasTimedStart && startAt > scheduleNow ? startAt : Infinity),
        },
      ] as const;
    }),
  );
  const eventSectionLabel = recentSets.length && !eventPreviews.length ? "Recent sets"
    : recentSets.length || [...eventSchedules.values()].some((schedule) => schedule?.started) ? "Events" : "Upcoming events";
  const nextEventTransition = Math.min(
    ...[...eventSchedules.values()].map((schedule) => schedule?.nextTransition ?? Infinity),
  );
  return { eventPreviews, recentSets, recentEventsOnly, scheduleNow, eventSchedules, eventSectionLabel, nextEventTransition };
}

function profileIdentity(profile: PublicProfile) {
  const isPerson = profile.profileType === "person";
  const canClaim = profile.trustLabel === "community_submitted" || profile.trustLabel === "unclaimed";
  // Owner-authored personalization wins when present; the factual/community
  // bio remains the fallback instead of rendering two competing About blocks.
  // An unclaimed record has no owner yet, so its longer community narrative is
  // not treated as owner-authored personalization.
  const aboutCopy = canClaim ? profile.bio?.trim() : profile.about?.trim() || profile.bio?.trim();
  const focusItems = uniqueProfileIdentityItems(
    isPerson
      ? [...profile.person.roleTags, ...profile.tags]
      : [profile.community.subtype, ...profile.community.categoryTags, ...profile.tags].filter(
          (item): item is string => Boolean(item),
        ),
  );
  const aliases = profile.aliases.slice(0, 3);
  const remainingAliases = profile.aliases.slice(3);
  const metadata = uniqueProfileIdentityItems([
    isPerson ? profile.person.pronouns : profile.community.subtype,
    profile.region,
    ...(profile.headline ? [] : focusItems.slice(0, 4)),
  ]);
  return { canClaim, aboutCopy, focusItems, aliases, remainingAliases, metadata };
}

function profileMedia(profile: PublicProfile, mediaKitGalleryEnabled: boolean, embedded: boolean) {
  const bannerStyle = safeImageBackground(profile.bannerImageUrl);
  const avatarImageUrl = safeImageUrl(profile.avatarImageUrl);
  const showUnframedClubImage = profile.profileType === "community" && !embedded && !!avatarImageUrl;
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
  return {
    bannerStyle,
    showUnframedClubImage,
    hasDefaultAvatarFrame,
    avatarImageUrl,
    mediaKit,
    avatarAppearance,
    avatarStyle,
    galleryAssets,
    remainingLogos,
    hasMediaKit,
  };
}

function profileDestinations(profile: PublicProfile) {
  const visibleLinks = mergeVerifiedVrchatLinks(profile.outboundLinks, profile.verifiedConnections ?? []).map(
    (link) => ({ ...link, type: link.type ?? "website", source: link.source ?? "owner_authored" }),
  );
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

    const handle =
      ("handle" in item.link && typeof item.link.handle === "string" ? item.link.handle : undefined) ??
      item.link.label.replace(/^Discord\s*:?\s*/i, "").trim();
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
  const groupDestination = creatorLinks.length === 1 ? parseProfileLinkDestination(creatorLinks[0].link) : null;
  const hasPrimaryGroupLink = groupDestination?.kind === "vrchat_group";
  return {
    visibleLinks,
    twitchLink,
    discordHandles,
    vrcdnStreams,
    creatorLinks,
    groupDestination,
    hasPrimaryGroupLink,
  };
}

type ProfileData = {
  profile: PublicProfile;
  embedded: boolean;
  yearReferenceAt?: number;
  mediaKitGalleryEnabled: boolean;
  identity: ReturnType<typeof profileIdentity>;
  media: ReturnType<typeof profileMedia>;
  events: ReturnType<typeof profileEvents>;
  links: ReturnType<typeof profileDestinations>;
};

function isDefaultPresentation(
  { media: { mediaKit, hasDefaultAvatarFrame } }: ProfileData,
  sectionOrder: ProfilePublicSectionKey[],
) {
  return (
    mediaKit.compactDisplay === "profile_image" &&
    hasDefaultAvatarFrame &&
    sectionOrder.every((section, index) => section === defaultProfileSectionOrder[index])
  );
}

function hasIdentityDetails({ profile, identity: { aboutCopy, aliases, focusItems, metadata } }: ProfileData) {
  return Boolean(
    profile.headline?.trim() ||
    profile.about?.trim() ||
    aboutCopy ||
    profile.timezone?.trim() ||
    aliases.length ||
    focusItems.length ||
    metadata.length ||
    profile.genres.length ||
    profile.verifiedConnections?.length,
  );
}

function hasIdentityMedia({
  media: { avatarImageUrl, bannerStyle, mediaKit, hasMediaKit, galleryAssets },
}: ProfileData) {
  return Boolean(
    avatarImageUrl ||
    bannerStyle ||
    mediaKit.profileImage ||
    mediaKit.banner ||
    hasMediaKit ||
    mediaKit.featuredAsset ||
    mediaKit.assets.length ||
    galleryAssets.length,
  );
}

function isSparse(data: ProfileData, sectionOrder: ProfilePublicSectionKey[]) {
  return (
    !data.embedded &&
    data.identity.canClaim &&
    isDefaultPresentation(data, sectionOrder) &&
    !hasIdentityMedia(data) &&
    !hasIdentityDetails(data) &&
    data.events.eventPreviews.length === 0 &&
    data.events.recentSets.length === 0 &&
    data.profile.worldCredits.length === 0
  );
}

function compactLayout(data: ProfileData, sectionOrder: ProfilePublicSectionKey[]) {
  const {
    profile,
    links: { visibleLinks, hasPrimaryGroupLink },
  } = data;
  const isPerson = profile.profileType === "person";
  const hasSparseIdentity = isSparse(data, sectionOrder);
  const useCompactCommunity =
    !isPerson &&
    hasSparseIdentity &&
    !profile.telemetry &&
    !profile.groupMembership &&
    (visibleLinks.length === 0 || (visibleLinks.length === 1 && hasPrimaryGroupLink));
  const useCompactIdentity =
    useCompactCommunity || (isPerson && hasSparseIdentity && visibleLinks.length === 0);
  return { useCompactCommunity, useCompactIdentity };
}

function profileLayout(data: ProfileData, sectionOrder: ProfilePublicSectionKey[]) {
  const { profile, embedded } = data;
  const isPerson = profile.profileType === "person";
  const { useCompactCommunity, useCompactIdentity } = compactLayout(data, sectionOrder);
  const isRichPublicCommunity = !isPerson && !embedded && !useCompactIdentity;
  const isRichPublicPerson = isPerson && !embedded && !useCompactIdentity;
  const useSideBySideMobileIdentity = isRichPublicCommunity || isRichPublicPerson;
  const moveOwnershipBelowContent = !embedded && (!isPerson || isRichPublicPerson);
  return {
    showCommunityActions: !isPerson && !embedded,
    useCompactCommunity,
    useCompactIdentity,
    isRichPublicCommunity,
    isRichPublicPerson,
    useSideBySideMobileIdentity,
    moveOwnershipBelowContent,
  };
}

function featuredGroup(creatorLinks: ProfileData["links"]["creatorLinks"], featuredEventPath?: string | null) {
  const communityGroupLinks = featuredEventPath
    ? creatorLinks.flatMap(({ link, href }) => {
        const destination = parseProfileLinkDestination(link);
        if (destination?.kind !== "vrchat_group") return [];

        const metadata =
          link.destination?.targetKey === destination.key && link.destination.kind === destination.kind
            ? link.destination
            : undefined;
        const resolvedGroupId =
          !destination.locator.startsWith("grp_") && metadata?.status === "resolved" && metadata.entityId
            ? normalizeVrchatTargetId(metadata.entityId, "vrchat_group")
            : null;
        const verified = link.verifiedAt !== undefined;
        return [
          {
            href,
            key: resolvedGroupId ? `vrchat_group:${resolvedGroupId}` : destination.key,
            verified,
            eligible: (link.source === "owner_authored" || verified) && metadata?.status !== "invalid",
          },
        ];
      })
    : [];
  return new Set(communityGroupLinks.map(({ key }) => key)).size === 1
    ? (communityGroupLinks.find(({ eligible, verified }) => eligible && verified) ??
        communityGroupLinks.find(({ eligible }) => eligible))
    : undefined;
}

function communityFeature(
  { events: { eventPreviews, eventSchedules }, links: { creatorLinks } }: ProfileData,
  isRichPublicCommunity: boolean,
) {
  const hasSingleCommunityEvent = isRichPublicCommunity && eventPreviews.length === 1;
  const hasCommunityEvents = isRichPublicCommunity && eventPreviews.length > 0;
  const featuredEvent = hasCommunityEvents
    ? eventPreviews.find(event => publicEventPath(event) && eventSchedules.get(event)?.scheduledNow)
      ?? eventPreviews.find(event => publicEventPath(event) && !eventSchedules.get(event)?.started)
      ?? eventPreviews.find(event => publicEventPath(event))
    : undefined;
  const featuredEventPath = featuredEvent ? publicEventPath(featuredEvent) : undefined;
  const featuredGroupLink = featuredGroup(creatorLinks, featuredEventPath);
  const showCommunityEventListLink = hasCommunityEvents && (!featuredEventPath || eventPreviews.length > 1);
  return {
    hasSingleCommunityEvent,
    hasCommunityEvents,
    featuredEvent,
    featuredEventPath,
    featuredGroupLink,
    showCommunityEventListLink,
  };
}

function profileNavigation(
  data: ProfileData,
  isRichPublicPerson: boolean,
  sectionOrder: ProfilePublicSectionKey[],
) {
  const {
    profile,
    links: { creatorLinks, discordHandles, vrcdnStreams },
    events: { eventPreviews, eventSectionLabel, recentSets },
    media: { hasMediaKit },
  } = data;
  const secondaryOrder = sectionOrder.filter(
    (section) => section === "events" || section === "media_kit" || section === "worlds",
  );
  const visitorDestinations = {
    links: {
      id: "profile-links",
      label: "Links",
      available: creatorLinks.length > 0 || discordHandles.length > 0,
    },
    streams: { id: "profile-streams", label: "VRCDN", available: vrcdnStreams.length > 0 },
    events: { id: "profile-events", label: eventSectionLabel, available: eventPreviews.length > 0 || recentSets.length > 0 },
    media_kit: { id: "profile-media-kit", label: "Media kit", available: hasMediaKit },
    worlds: { id: "profile-worlds", label: "Worlds", available: profile.worldCredits.length > 0 },
  };
  const linksColumnSection =
    isRichPublicPerson && visitorDestinations.links.available && visitorDestinations.streams.available
      ? secondaryOrder.find((section) => visitorDestinations[section].available)
      : undefined;
  const visitorLinks = isRichPublicPerson
    ? (["links", "streams", ...secondaryOrder] as const)
        .map((section) => visitorDestinations[section])
        .filter(({ available }) => available)
    : [];
  return { secondaryOrder, visitorDestinations, linksColumnSection, visitorLinks };
}

export function publicProfileView(
  profile: PublicProfile,
  mediaKitGalleryEnabled: boolean,
  embedded: boolean,
  yearReferenceAt?: number,
) {
  const data: ProfileData = {
    profile,
    embedded,
    yearReferenceAt,
    mediaKitGalleryEnabled,
    media: profileMedia(profile, mediaKitGalleryEnabled, embedded),
    events: profileEvents(profile, embedded, yearReferenceAt),
    identity: profileIdentity(profile),
    links: profileDestinations(profile),
  };
  const profileBasePath = `/${profile.slug}`;
  const sectionOrder = normalizeProfileSectionOrder(profile.appearance?.sectionOrder);
  const layout = profileLayout(data, sectionOrder);
  const feature = communityFeature(data, layout.isRichPublicCommunity);
  const navigation = profileNavigation(data, layout.isRichPublicPerson, sectionOrder);
  return { ...data, profileBasePath, layout, feature, navigation };
}

export type ProfileView = ReturnType<typeof publicProfileView>;
