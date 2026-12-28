import type { Doc } from "./_generated/dataModel";
import type { DatabaseReader } from "./_generated/server";
import { getPublicCommunityTelemetry, getPublicGroupMembership } from "./_communityTelemetryPublic";
import { getPublicCommunityEventContext, getPublicPersonEventContext } from "./_eventPublic";
import { recentPerformerSets } from "./_eventSets";
import { automaticClubBanner } from "./_profileImageFallback";
import type { PublicProfileMediaKit } from "./_profileAssets";
import { isProfileFieldVisible } from "./_profileFieldVisibility";
import type { toPublicProfile } from "./_profilePublic";

export { profileAtRoute } from "./_profileSlugs";

type ProfileSections = { includeClubPage?: boolean; includeRecentSets?: boolean };

export async function publicEvents(
  db: DatabaseReader,
  profile: Doc<"profiles">,
  now: number,
  options: ProfileSections = {},
) {
  if (profile.profileType === "person") {
    const { upcomingEvents, startedCandidates } = await getPublicPersonEventContext(db, profile._id, now);
    return {
      upcomingEvents,
      hostedEvents: [],
      ...(options.includeRecentSets
        ? { recentSets: await recentPerformerSets(db, profile._id, startedCandidates, now) }
        : {}),
    };
  }
  return {
    upcomingEvents: [],
    ...(await getPublicCommunityEventContext(db, profile._id, now, !!options.includeClubPage)),
  };
}

export async function communityStatistics(
  db: DatabaseReader,
  profile: Doc<"profiles">,
  now: number,
  range?: { startAt: number; endAt: number },
  includeTelemetry = true,
  includeClubPage = false,
) {
  if (profile.profileType !== "community" || !includeTelemetry) return { telemetry: null, groupMembership: null };
  const telemetry = await getPublicCommunityTelemetry(db, profile._id, now, range, includeClubPage);
  const groupMembership = await getPublicGroupMembership(db, profile._id, includeClubPage, now);
  return { telemetry, groupMembership };
}

export function profilePageImages(
  profile: Doc<"profiles">,
  publicProfile: ReturnType<typeof toPublicProfile>,
  mediaKit: PublicProfileMediaKit,
) {
  const legacyAvatarImageUrl =
    "avatarImageUrl" in publicProfile && typeof publicProfile.avatarImageUrl === "string"
      ? publicProfile.avatarImageUrl
      : undefined;
  const legacyBannerImageUrl =
    "bannerImageUrl" in publicProfile && typeof publicProfile.bannerImageUrl === "string"
      ? publicProfile.bannerImageUrl
      : undefined;
  const logo =
    profile.profileType === "community" && isProfileFieldVisible(profile, "avatarImageUrl", "profile_page")
      ? mediaKit.primaryLogo?.imageUrl
      : undefined;
  return {
    avatarImageUrl: logo ?? mediaKit.profileImage?.imageUrl ?? legacyAvatarImageUrl ?? mediaKit.automaticAvatarImageUrl,
    bannerImageUrl: mediaKit.banner?.imageUrl ?? legacyBannerImageUrl,
  };
}

export async function publicPageImages(
  db: DatabaseReader,
  profile: Doc<"profiles">,
  publicProfile: ReturnType<typeof toPublicProfile>,
  mediaKit: PublicProfileMediaKit,
  includeClubPage?: boolean,
) {
  const images = profilePageImages(profile, publicProfile, mediaKit);
  if (includeClubPage && images.bannerImageUrl == null) {
    images.bannerImageUrl = await automaticClubBanner(db, profile);
  }
  return images;
}
