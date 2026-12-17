import type { Doc } from "./_generated/dataModel";
import type { DatabaseReader } from "./_generated/server";
import { getPublicCommunityTelemetry, getPublicGroupMembership } from "./_communityTelemetryPublic";
import { getPublicCommunityHostedEvents, getPublicPersonUpcomingEvents } from "./_eventPublic";
import type { PublicProfileMediaKit } from "./_profileAssets";
import { isProfileFieldVisible } from "./_profileFieldVisibility";
import type { toPublicProfile } from "./_profilePublic";

export { profileAtRoute } from "./_profileSlugs";

export async function publicEvents(db: DatabaseReader, profile: Doc<"profiles">, now: number) {
  return profile.profileType === "person"
    ? {
        upcomingEvents: await getPublicPersonUpcomingEvents(db, profile._id, now),
        hostedEvents: [],
      }
    : {
        upcomingEvents: [],
        hostedEvents: await getPublicCommunityHostedEvents(db, profile._id, now),
      };
}

export async function communityStatistics(
  db: DatabaseReader,
  profile: Doc<"profiles">,
  now: number,
  range?: { startAt: number; endAt: number },
  includeTelemetry = true,
) {
  if (profile.profileType !== "community" || !includeTelemetry) return { telemetry: null, groupMembership: null };
  const telemetry = await getPublicCommunityTelemetry(db, profile._id, now, range);
  const groupMembership = await getPublicGroupMembership(db, profile._id);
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
