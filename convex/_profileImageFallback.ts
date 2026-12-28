import type { Doc } from "./_generated/dataModel";
import type { DatabaseReader } from "./_generated/server";
import { isProfileFieldVisible, visibleProfileList, type ProfileVisibilitySurface } from "./_profileFieldVisibility";
import { parseProfileLinkDestination } from "./_profileLinkDestination";

/** Only userIcon provenance is valid; older rows used profile overrides or avatars. */
export function hasDestinationArtwork(row: Doc<"profileLinkDestinations"> | null) {
  return !!row?.artworkSourceUrl && row.status === "resolved" &&
    (row.kind !== "vrchat_user" || row.artworkType === "user_icon");
}

export function profileImageSources(profile: Doc<"profiles">, surface: ProfileVisibilitySurface) {
  return visibleProfileList(profile, "outboundLinks", profile.outboundLinks ?? [], surface).flatMap(link => {
    const target = parseProfileLinkDestination(link);
    if (!target || (profile.profileType === "person" ? target.kind !== "vrchat_user" : target.kind === "vrchat_user")) return [];
    return [{ ...target, label: link.label || link.url }];
  });
}

export async function automaticProfileImage(db: DatabaseReader, profile: Doc<"profiles">, surface: ProfileVisibilitySurface, hasAuthoredPlacement = false): Promise<string | undefined> {
  if (profile.imageFallback?.disabled || hasAuthoredPlacement || profile.avatarImageUrl || !isProfileFieldVisible(profile, "avatarImageUrl", surface)) return undefined;
  const sources = profileImageSources(profile, surface);
  let selected = sources.slice(0, 1);
  if (profile.profileType === "community") {
    selected = (["vrchat_group", "discord_guild"] as const).flatMap(kind => {
      const preferredKey = kind === "vrchat_group" ? profile.imageFallback?.vrchatGroupKey : profile.imageFallback?.discordGuildKey;
      const candidates = sources.filter(source => source.kind === kind);
      const source = candidates.find(source => source.key === preferredKey) ?? candidates[0];
      return source ? [source] : [];
    });
  } else if (sources.length > 1) {
    const connections = await db.query("profileExternalLinks").withIndex("by_profileId_state", q => q.eq("profileId", profile._id).eq("state", "active")).collect();
    const primary = connections.find(link => link.assetType === "vrchat_user" && link.linkRole === "primary");
    const source = sources.find(source => source.locator === primary?.assetExternalId);
    if (source) selected = [source];
  }
  for (const source of selected) {
    const cached = await db.query("profileLinkDestinations").withIndex("by_key", q => q.eq("key", source.key)).unique();
    if (hasDestinationArtwork(cached)) return `/api/profile-link-artwork/${encodeURIComponent(source.key)}?v=${cached!.observedAt ?? 0}&profile=${encodeURIComponent(profile._id)}&size=512&surface=${surface}`;
  }
  return undefined;
}

function selectedBannerGroup(profile: Doc<"profiles">) {
  const groups = profileImageSources(profile, "profile_page").filter(source => source.kind === "vrchat_group");
  const keys = new Set(groups.map(source => source.key));
  if (profile.primaryGroupSelectionDisabled) return undefined;
  const selectedKey = profile.primaryGroupReference?.key ?? profile.imageFallback?.vrchatGroupKey;
  const key = selectedKey ?? (keys.size === 1 ? groups[0]?.key : undefined);
  if (!key || !keys.has(key)) return undefined;
  return key;
}

async function bannerPlacementAllowsFallback(db: DatabaseReader, profile: Doc<"profiles">) {
  // Deleting an owner upload leaves the placement active for restoration.
  // A hidden upload is still an authored choice, even without a public URL.
  const [placement, duplicate] = await db.query("profileAssetPlacements")
    .withIndex("by_profileId_placement_state_position", q =>
      q.eq("profileId", profile._id).eq("placement", "banner").eq("state", "active")).take(2);
  if (duplicate) return false;
  if (placement) {
    const asset = await db.get(placement.assetId);
    if (!asset || asset.profileId !== profile._id || asset.state !== "deleted" ||
        asset.visibility !== "public" || asset.moderatorSuppressedAt !== undefined || asset.retiredAt !== undefined) return false;
  }
  return true;
}

export async function automaticClubBannerSource(db: DatabaseReader, profile: Doc<"profiles">) {
  if (profile.profileType !== "community" || profile.imageFallback?.disabled || profile.bannerImageUrl
    || !isProfileFieldVisible(profile, "bannerImageUrl", "profile_page")) return undefined;
  const key = selectedBannerGroup(profile);
  if (!key) return undefined;
  const cached = await db.query("profileLinkDestinations").withIndex("by_key", q => q.eq("key", key)).unique();
  if (cached?.status !== "resolved" || cached.groupMetadata?.visibility !== "public" || !cached.bannerSourceUrl
    || cached.observedAt === undefined) return undefined;

  if (!(await bannerPlacementAllowsFallback(db, profile))) return undefined;
  return { key, source: { kind: cached.kind, artworkSourceUrl: cached.bannerSourceUrl, observedAt: cached.observedAt } };
}

export async function automaticClubBanner(db: DatabaseReader, profile: Doc<"profiles">): Promise<string | undefined> {
  const selected = await automaticClubBannerSource(db, profile);
  if (!selected) return undefined;
  return `/api/profile-link-artwork/${encodeURIComponent(selected.key)}?v=${selected.source.observedAt}&profile=${encodeURIComponent(profile._id)}&size=banner`;
}
