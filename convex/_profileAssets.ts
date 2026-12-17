import type { Doc, Id } from "./_generated/dataModel";
import type { DatabaseReader } from "./_generated/server";
import {
  DEFAULT_PROFILE_AVATAR_APPEARANCE,
  type ProfileAssetDisplayPreference,
  type ProfileAssetPlacement,
  type PublicProfileAsset,
  type PublicProfileMediaKit,
} from "./_profileAssets.model";
import {
  assetMetadataFields,
  normalizeProfileAvatarAppearance,
  sanitizeProfileAssetLabel,
} from "./_profileAssets.validation";
import { isProfileFieldVisible, type ProfileVisibilitySurface, visibleProfileField } from "./_profileFieldVisibility";
import { automaticProfileImage } from "./_profileImageFallback";
import { canReadProfile } from "./_profilePermissions";
import { optionalField, safeHttpsUrl } from "./_publicFields";
import type { GenericId } from "convex/values";

export {
  PROFILE_ASSET_UPLOAD_MAX_BYTES,
  PROFILE_ASSET_UPLOAD_INTENT_TTL_MS,
  PROFILE_MEDIA_SUBMISSION_RETENTION_MS,
  PROFILE_ASSET_UPLOAD_PROCESSING_LEASE_MS,
  PROFILE_ASSET_UPLOAD_PROCESSING_MAX_ATTEMPTS,
  PROFILE_ASSET_LABEL_MAX_LENGTH,
  PROFILE_ASSET_CAPTION_MAX_LENGTH,
  PROFILE_ASSET_ALT_TEXT_MAX_LENGTH,
  PROFILE_ASSET_CREDIT_MAX_LENGTH,
  PROFILE_ASSET_CREDIT_URL_MAX_LENGTH,
  PROFILE_ASSET_MAX_ACTIVE_COUNT,
  DEFAULT_PROFILE_AVATAR_APPEARANCE,
  PROFILE_ASSET_MIME_TYPES,
  type ProfileAssetMimeType,
  type ProfileAssetPlacement,
  type PublicProfileAsset,
  type PublicProfileAvatarAppearance,
  type PublicProfileMediaKit,
  type ProfileAssetDisplayPreference,
  selectProfileAssetIdentity,
  getProfileMediaVersion,
  assertProfileMediaVersion,
  type ProfileAssetUploadInput,
  type ProfileAssetAuthSubject,
  type ProfileAssetUploadIntentCreateInput,
} from "./_profileAssets.model";
export {
  hasProfileAssetCapacity,
  assertProfileAssetCapacity,
  assertProfileAssetIntentCapacity,
  normalizeProfileAssetFileName,
  sanitizeProfileAssetLabel,
  sanitizeProfileAssetCaption,
  sanitizeProfileAssetAltText,
  sanitizeProfileAssetCredit,
  sanitizeProfileAssetCreditUrl,
  normalizeProfileAvatarAppearance,
  normalizeProfileAssetMimeType,
  validateProfileAssetByteSize,
  normalizeProfileAssetSourceUrl,
} from "./_profileAssets.validation";
export {
  createUploadToken,
  createProfileAssetStorageKey,
  createProfileAssetVariantStorageKeys,
  createProfileAssetUploadIntentRecord,
} from "./_profileAssets.uploads";
export { consumeProfileAssetUploads } from "./_profileAssets.consume";
export { finalizeProfileAssetUploadIntentUpload } from "./_profileAssets.finalize";

export function publicProfileAssetImageUrl(slug: string, assetId: GenericId<"profileAssets">): string {
  return `/api/v0/profiles/${encodeURIComponent(slug)}/assets/${encodeURIComponent(assetId)}/file`;
}

export function publicProfileAssetDownloadUrl(slug: string, assetId: GenericId<"profileAssets">): string {
  return `/api/v0/profiles/${encodeURIComponent(slug)}/assets/${encodeURIComponent(assetId)}/file?download=1`;
}

export function publicProfileLogoZipUrl(slug: string): string {
  return `/api/v0/profiles/${encodeURIComponent(slug)}/logos.zip`;
}

export async function getProfileAssetDisplayPreference(
  db: DatabaseReader,
  profileId: Id<"profiles">,
): Promise<ProfileAssetDisplayPreference | null> {
  return await db
    .query("profileAssetDisplayPreferences")
    .withIndex("by_profileId", (query) => query.eq("profileId", profileId))
    .unique();
}

function toPublicAsset(
  profile: Doc<"profiles">,
  asset: Doc<"profileAssets">,
  detailsAssetIds: ReadonlySet<Id<"profileAssets">>,
): PublicProfileAsset {
  return {
    assetId: asset._id,
    ...assetMetadataFields(asset),
    mimeType: asset.mimeType,
    byteSize: asset.byteSize,
    ...(asset.downloadMimeType !== undefined ? { downloadMimeType: asset.downloadMimeType } : {}),
    ...(asset.downloadByteSize !== undefined ? { downloadByteSize: asset.downloadByteSize } : {}),
    sourcePreserved: asset.sourceStorageKey !== undefined,
    imageUrl: publicProfileAssetImageUrl(profile.slug, asset._id),
    downloadUrl: publicProfileAssetDownloadUrl(profile.slug, asset._id),
    ...(asset.moderatorSuppressedAt === undefined && detailsAssetIds.has(asset._id)
      ? { detailsUrl: `/${profile.slug}#media-${asset._id}` }
      : {}),
  };
}

function firstPlacedAsset(
  assetsById: Map<Id<"profileAssets">, Doc<"profileAssets">>,
  placements: Doc<"profileAssetPlacements">[],
  placement: ProfileAssetPlacement,
): Doc<"profileAssets"> | undefined {
  const record = placements.find((item) => item.placement === placement);

  return record ? assetsById.get(record.assetId) : undefined;
}

function placedAssets(
  assetsById: Map<Id<"profileAssets">, Doc<"profileAssets">>,
  placements: Doc<"profileAssetPlacements">[],
  placement: ProfileAssetPlacement,
): Doc<"profileAssets">[] {
  return placements
    .filter((item) => item.placement === placement)
    .map((item) => assetsById.get(item.assetId))
    .filter((asset): asset is Doc<"profileAssets"> => asset !== undefined);
}

/** Bounded discovery artwork: only each first authored identity/banner placement. */
export async function getPublicProfileCompactImages(
  db: DatabaseReader,
  profile: Doc<"profiles">,
): Promise<{
  imageUrl?: string;
  logoImageUrl?: string;
  bannerImageUrl?: string;
}> {
  if (!canReadProfile("public", profile)) return {};
  const surface = "discovery";
  const firstPlacement = (placement: "profile_image" | "primary_logo" | "banner") =>
    db
      .query("profileAssetPlacements")
      .withIndex("by_profileId_placement_state_position", (q) =>
        q.eq("profileId", profile._id).eq("placement", placement).eq("state", "active"),
      )
      .first();
  const [avatar, logo, banner, preference] = await Promise.all([
    firstPlacement("profile_image"),
    firstPlacement("primary_logo"),
    firstPlacement("banner"),
    getProfileAssetDisplayPreference(db, profile._id),
  ]);
  const assets = new Map<Id<"profileAssets">, Promise<Doc<"profileAssets"> | null>>();
  async function image(
    placement: Doc<"profileAssetPlacements"> | null,
    field: "avatarImageUrl" | "bannerImageUrl" | "mediaKit",
  ) {
    if (placement === null || !isProfileFieldVisible(profile, field, surface)) return undefined;
    let pending = assets.get(placement.assetId);
    if (pending === undefined) {
      pending = db.get(placement.assetId);
      assets.set(placement.assetId, pending);
    }
    const asset = await pending;
    return asset !== null &&
      asset.profileId === profile._id &&
      asset.state === "active" &&
      asset.visibility === "public" &&
      asset.moderatorSuppressedAt === undefined &&
      asset.retiredAt === undefined
      ? publicProfileAssetImageUrl(profile.slug, asset._id)
      : undefined;
  }
  const [profileImage, logoImageUrl, placedBanner] = await Promise.all([
    image(avatar, "avatarImageUrl"),
    image(logo, "mediaKit"),
    image(banner, "bannerImageUrl"),
  ]);
  const compact =
    preference?.compactDisplay === "logo" || (!profileImage && logoImageUrl)
      ? (logoImageUrl ?? profileImage)
      : (profileImage ?? logoImageUrl);
  const automatic =
    compact === undefined
      ? await automaticProfileImage(db, profile, surface, avatar !== null || logo !== null)
      : undefined;
  const imageUrl =
    compact ??
    safeHttpsUrl(visibleProfileField(profile, "avatarImageUrl", profile.avatarImageUrl, surface)) ??
    automatic;
  const bannerImageUrl =
    placedBanner ?? safeHttpsUrl(visibleProfileField(profile, "bannerImageUrl", profile.bannerImageUrl, surface));
  return {
    ...optionalField("imageUrl", imageUrl),
    ...optionalField("logoImageUrl", logoImageUrl),
    ...optionalField("bannerImageUrl", bannerImageUrl),
  };
}

type PlacementIndex = {
  assetsById: Map<Id<"profileAssets">, Doc<"profileAssets">>;
  sortedPlacements: Doc<"profileAssetPlacements">[];
};

function visibleMedia(
  profile: Doc<"profiles">,
  surface: ProfileVisibilitySurface,
  assets: Doc<"profileAssets">[],
  { assetsById, sortedPlacements }: PlacementIndex,
) {
  const avatarVisible = isProfileFieldVisible(profile, "avatarImageUrl", surface);
  const bannerVisible = isProfileFieldVisible(profile, "bannerImageUrl", surface);
  const mediaKitVisible = isProfileFieldVisible(profile, "mediaKit", surface);
  const placementsByAssetId = new Map<Id<"profileAssets">, Doc<"profileAssetPlacements">[]>();
  for (const placement of sortedPlacements) {
    const current = placementsByAssetId.get(placement.assetId) ?? [];
    current.push(placement);
    placementsByAssetId.set(placement.assetId, current);
  }
  const visibleAssets = assets.filter((asset) => {
    const assetPlacements = placementsByAssetId.get(asset._id) ?? [];
    if (assetPlacements.length === 0) return mediaKitVisible;
    return assetPlacements.some((placement) => {
      if (placement.placement === "profile_image") return avatarVisible;
      if (placement.placement === "banner") return bannerVisible;
      return mediaKitVisible;
    });
  });
  const profileImageAsset = avatarVisible ? firstPlacedAsset(assetsById, sortedPlacements, "profile_image") : undefined;
  const bannerAsset = bannerVisible ? firstPlacedAsset(assetsById, sortedPlacements, "banner") : undefined;
  const primaryLogoAsset = mediaKitVisible ? firstPlacedAsset(assetsById, sortedPlacements, "primary_logo") : undefined;
  const additionalLogoAssets = placedAssets(assetsById, sortedPlacements, "additional_logo").filter(
    (asset) => mediaKitVisible && asset._id !== primaryLogoAsset?._id,
  );
  const galleryAssets = mediaKitVisible
    ? placedAssets(assetsById, sortedPlacements, "gallery").filter(
        (asset) => sanitizeProfileAssetLabel(asset.label) !== undefined,
      )
    : [];
  return {
    mediaKitVisible,
    visibleAssets,
    profileImageAsset,
    bannerAsset,
    primaryLogoAsset,
    additionalLogoAssets,
    galleryAssets,
  };
}

function detailPageAssets(profile: Doc<"profiles">, { assetsById, sortedPlacements }: PlacementIndex) {
  // Website destinations follow profile-page visibility even on discovery reads.
  // Logos render in both modes; gallery cards require the page's gallery flag.
  const pageMediaKitVisible =
    canReadProfile("public", profile) && isProfileFieldVisible(profile, "mediaKit", "profile_page");
  const galleryEnabled =
    process.env.VRDEX_PROFILE_MEDIA_KIT_ENABLED === "true" || process.env.VRDEX_ENABLE_PLAYWRIGHT_FIXTURES === "true";
  const pagePrimaryLogo = pageMediaKitVisible
    ? firstPlacedAsset(assetsById, sortedPlacements, "primary_logo")
    : undefined;
  const detailsAssetIds = new Set<Id<"profileAssets">>([
    ...(pagePrimaryLogo ? [pagePrimaryLogo._id] : []),
    ...(pageMediaKitVisible
      ? placedAssets(assetsById, sortedPlacements, "additional_logo").map((asset) => asset._id)
      : []),
    ...(pageMediaKitVisible && galleryEnabled
      ? placedAssets(assetsById, sortedPlacements, "gallery")
          .filter((asset) => sanitizeProfileAssetLabel(asset.label) !== undefined)
          .map((asset) => asset._id)
      : []),
  ]);
  return detailsAssetIds;
}

async function projectMediaKit(
  db: DatabaseReader,
  profile: Doc<"profiles">,
  index: PlacementIndex,
  media: ReturnType<typeof visibleMedia>,
  preference: ProfileAssetDisplayPreference | null,
  surface: ProfileVisibilitySurface,
): Promise<PublicProfileMediaKit> {
  const {
    mediaKitVisible,
    visibleAssets,
    profileImageAsset,
    bannerAsset,
    primaryLogoAsset,
    additionalLogoAssets,
    galleryAssets,
  } = media;
  const { assetsById, sortedPlacements } = index;
  const detailsAssetIds = detailPageAssets(profile, index);
  const projectAsset = (asset: Doc<"profileAssets">) => toPublicAsset(profile, asset, detailsAssetIds);
  const profileImage = profileImageAsset ? projectAsset(profileImageAsset) : undefined;
  const primaryLogo = primaryLogoAsset ? projectAsset(primaryLogoAsset) : undefined;
  const additionalLogos = additionalLogoAssets.map(projectAsset);
  const logos = primaryLogo ? [primaryLogo, ...additionalLogos] : additionalLogos;
  const featuredCandidate = firstPlacedAsset(assetsById, sortedPlacements, "featured");
  const featuredAsset = galleryAssets.find((asset) => asset._id === featuredCandidate?._id);
  const orderedAssets = mediaKitVisible
    ? [
        ...galleryAssets,
        ...visibleAssets.filter((asset) => !galleryAssets.some((galleryAsset) => galleryAsset._id === asset._id)),
      ]
    : [];
  const { compactDisplay, avatarAppearance } = displaySettings(preference, profileImage, primaryLogo);
  // Any authored placement, including private media, prevents an automatic
  // replacement. A hidden upload is not an absent upload.
  const hasAuthoredPlacement = sortedPlacements.some(
    (placement) => placement.placement === "profile_image" || placement.placement === "primary_logo",
  );
  const automaticAvatarImageUrl = await automaticProfileImage(db, profile, surface, hasAuthoredPlacement);
  return {
    ...(automaticAvatarImageUrl ? { automaticAvatarImageUrl } : {}),
    ...(profileImage ? { profileImage } : {}),
    ...(bannerAsset ? { banner: projectAsset(bannerAsset) } : {}),
    ...(featuredAsset ? { featuredAsset: projectAsset(featuredAsset) } : {}),
    ...(primaryLogo ? { primaryLogo } : {}),
    additionalLogos,
    logos,
    assets: orderedAssets.map(projectAsset),
    galleryAssets: galleryAssets.map(projectAsset),
    ...(logos.length > 0 ? { logoZipUrl: publicProfileLogoZipUrl(profile.slug) } : {}),
    compactDisplay,
    avatarAppearance,
  };
}

function displaySettings(
  preference: ProfileAssetDisplayPreference | null,
  profileImage?: PublicProfileAsset,
  primaryLogo?: PublicProfileAsset,
) {
  const compactDisplay: PublicProfileMediaKit["compactDisplay"] =
    preference?.compactDisplay === "logo" || (!profileImage && primaryLogo) ? "logo" : "profile_image";
  const avatarAppearance =
    preference?.avatarAppearance === undefined
      ? DEFAULT_PROFILE_AVATAR_APPEARANCE
      : normalizeProfileAvatarAppearance(preference.avatarAppearance);
  return { compactDisplay, avatarAppearance } as const;
}

export async function getPublicProfileMediaKit(
  db: DatabaseReader,
  profile: Doc<"profiles">,
  options: {
    preference?: ProfileAssetDisplayPreference | null;
    surface?: ProfileVisibilitySurface;
  } = {},
): Promise<PublicProfileMediaKit> {
  const surface = options.surface ?? "profile_page";
  const preferencePromise =
    "preference" in options
      ? Promise.resolve(options.preference ?? null)
      : getProfileAssetDisplayPreference(db, profile._id);
  const [assets, placements, preference] = await Promise.all([
    db
      .query("profileAssets")
      .withIndex("by_profileId_state_visibility", (query) =>
        query.eq("profileId", profile._id).eq("state", "active").eq("visibility", "public"),
      )
      .collect(),
    db
      .query("profileAssetPlacements")
      .withIndex("by_profileId_state", (query) => query.eq("profileId", profile._id).eq("state", "active"))
      .collect(),
    preferencePromise,
  ]);
  const assetsById = new Map(assets.map((asset) => [asset._id, asset]));
  const sortedPlacements = [...placements].sort((first, second) => first.position - second.position);
  const index = { assetsById, sortedPlacements };
  const media = visibleMedia(profile, surface, assets, index);
  return projectMediaKit(db, profile, index, media, preference, surface);
}
