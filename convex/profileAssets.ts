import { activeBrowserSessionOrNull } from "./_browserSessionAuthority";
import { internalMutation, mutation, query } from "./_generated/server";
import { requireUser } from "./_identity";
import { normalizeProfilePublicSectionOrder, toPublicProfileAppearance } from "./_profileAppearance";
import {
  getProfileAssetDisplayPreference,
  getPublicProfileMediaKit,
  normalizeProfileAvatarAppearance,
} from "./_profileAssets";
import { isProfileFieldVisible } from "./_profileFieldVisibility";
import { activeOwnedProfiles, userOwnsProfile } from "./_profileOwnership";
import { canReadProfile } from "./_profilePermissions";
import { getProfileBySlug, profileAtRoute, validateProfileSlug } from "./_profileSlugs";
import { projectPublicMediaDetails } from "./_publicMediaDetails";
import {
  PROFILE_ASSET_ACCESSIBILITY_GENERATION_COOLDOWN_MS,
  PROFILE_ASSET_ACCESSIBILITY_GENERATION_DAILY_LIMIT,
  PROFILE_ASSET_ACCESSIBILITY_MODEL,
  PROFILE_ASSET_ACCESSIBILITY_REQUEST_ID,
  assertProfileMediaAccessibilityGenerationEnabled,
  assertProfileMediaKitEnabled,
  patchProfileDisplayPreference,
  profileId,
  profilePublicSection,
  requireOwnedAppearanceProfile,
} from "./profileAssets.policy";
import { v } from "convex/values";

export {
  createUploadIntent,
  createUploadIntentForApiProfileOwner,
  createImportIntentForMcpOwner,
  createUploadIntentForOwnedProfile,
  cancelOwnedUploadIntent,
  claimUploadIntentForStorage,
  claimMcpImportIntentForStorage,
} from "./profileAssets.intents";
export {
  getUploadIntentForDirectStorage,
  getUploadIntentStateForStorageCleanup,
  releaseUploadIntentStorageClaim,
  markUploadIntentUploaded,
  hasDuplicateAssetForUpload,
  hasDuplicateAssetForMcpImport,
  markMcpImportIntentUploaded,
  releaseMcpImportIntentStorageClaim,
  getMcpImportIntentStateForStorageCleanup,
} from "./profileAssets.storage";
export { getOwnedMediaForMcpActor, listOwnedMediaKitProfiles } from "./profileAssets.inventory";
export {
  manageOwnedMediaForMcpActor,
  updateOwnedAssetMetadata,
  reorderOwnedGallery,
  setOwnedFeaturedAsset,
  setOwnedAssetDeleted,
} from "./profileAssets.management";

export const claimOwnedAccessibilityGeneration = mutation({
  args: {
    profileId,
    requestId: v.string(),
    provider: v.literal("openai"),
    model: v.string(),
    imageBytes: v.number(),
  },
  handler: async (ctx, args) => {
    assertProfileMediaKitEnabled();
    assertProfileMediaAccessibilityGenerationEnabled();
    const profile = await requireOwnedAppearanceProfile(ctx, args.profileId);
    const { user } = await requireUser(ctx);
    const requestId = args.requestId.trim();
    const provider = args.provider.trim();
    const model = args.model.trim();
    if (
      !PROFILE_ASSET_ACCESSIBILITY_REQUEST_ID.test(requestId) ||
      provider !== "openai" ||
      !PROFILE_ASSET_ACCESSIBILITY_MODEL.test(model)
    ) {
      throw new Error("Accessibility generation request metadata is invalid.");
    }
    if (!Number.isSafeInteger(args.imageBytes) || args.imageBytes <= 0 || args.imageBytes > 1_500_000) {
      throw new Error("Accessibility generation image is too large.");
    }

    const replay = await ctx.db
      .query("profileAssetAccessibilityGenerationEvents")
      .withIndex("by_requestId", (query) => query.eq("requestId", requestId))
      .unique();
    if (replay !== null && replay.userId === user._id && replay.profileId === profile._id) {
      return { eventId: replay._id, replay: true, userId: user._id };
    }
    if (replay !== null) {
      throw new Error("Accessibility generation request is invalid.");
    }

    const now = Date.now();
    const recent = await ctx.db
      .query("profileAssetAccessibilityGenerationEvents")
      .withIndex("by_userId_createdAt", (query) =>
        query.eq("userId", user._id).gt("createdAt", now - 24 * 60 * 60 * 1_000),
      )
      .collect();
    if (recent.length >= PROFILE_ASSET_ACCESSIBILITY_GENERATION_DAILY_LIMIT) {
      throw new Error("Accessibility generation limit reached. Try again tomorrow.");
    }
    const latest = recent.reduce((value, event) => Math.max(value, event.createdAt), 0);
    if (latest > now - PROFILE_ASSET_ACCESSIBILITY_GENERATION_COOLDOWN_MS) {
      throw new Error("Wait a moment before generating again.");
    }

    const eventId = await ctx.db.insert("profileAssetAccessibilityGenerationEvents", {
      requestId,
      userId: user._id,
      profileId: profile._id,
      provider,
      model,
      result: "started",
      imageBytes: args.imageBytes,
      createdAt: now,
    });
    return { eventId, replay: false, userId: user._id };
  },
});

export const finishAccessibilityGeneration = internalMutation({
  args: {
    eventId: v.id("profileAssetAccessibilityGenerationEvents"),
    requestId: v.string(),
    result: v.union(v.literal("succeeded"), v.literal("failed")),
    descriptionLength: v.optional(v.number()),
    latencyMs: v.number(),
    errorCode: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const event = await ctx.db.get(args.eventId);
    if (event === null || event.requestId !== args.requestId || event.result !== "started") {
      return false;
    }
    await ctx.db.patch(event._id, {
      result: args.result,
      ...(args.descriptionLength !== undefined
        ? { descriptionLength: Math.max(0, Math.round(args.descriptionLength)) }
        : {}),
      latencyMs: Math.max(0, Math.round(args.latencyMs)),
      ...(args.errorCode !== undefined ? { errorCode: args.errorCode.slice(0, 80) } : {}),
      completedAt: Date.now(),
    });
    return true;
  },
});

export const listOwnedAppearanceProfiles = query({
  args: {},
  handler: async (ctx) => {
    const activeSession = await activeBrowserSessionOrNull(ctx);

    if (activeSession === null) {
      return null;
    }
    const { user } = activeSession;

    const profiles = await activeOwnedProfiles(ctx.db, user._id);
    const results = [];

    for (const profile of profiles) {
      if (profile === null) {
        continue;
      }

      const preference = await getProfileAssetDisplayPreference(ctx.db, profile._id);
      const mediaKit = await getPublicProfileMediaKit(ctx.db, profile, { preference });
      const appearance = toPublicProfileAppearance(preference);
      results.push({
        hasPublicProfile: canReadProfile("public", profile),
        profileId: profile._id,
        profileType: profile.profileType,
        slug: profile.slug,
        displayName: profile.displayName,
        headline: profile.headline,
        avatarImageUrl:
          profile.profileType === "community"
            ? (mediaKit.primaryLogo?.imageUrl ??
              mediaKit.profileImage?.imageUrl ??
              profile.avatarImageUrl ??
              mediaKit.automaticAvatarImageUrl)
            : (mediaKit.profileImage?.imageUrl ?? profile.avatarImageUrl ?? mediaKit.automaticAvatarImageUrl),
        compactDisplay: mediaKit.compactDisplay,
        avatarAppearance: mediaKit.avatarAppearance,
        sectionOrder: appearance.sectionOrder,
        showMemberCount: appearance.showMemberCount,
        showMemberHistory: appearance.showMemberHistory,
      });
    }

    return results.sort((first, second) => first.displayName.localeCompare(second.displayName));
  },
});

export const updateAppearance = mutation({
  args: {
    profileId,
    borderEnabled: v.boolean(),
    borderColor: v.string(),
    borderWidthPx: v.number(),
    borderSoftnessPx: v.number(),
    radiusPercent: v.number(),
    sectionOrder: v.array(profilePublicSection),
    showMemberCount: v.optional(v.boolean()),
    showMemberHistory: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const profile = await requireOwnedAppearanceProfile(ctx, args.profileId);
    const avatarAppearance = normalizeProfileAvatarAppearance(args);
    const sectionOrder = normalizeProfilePublicSectionOrder(args.sectionOrder);

    await patchProfileDisplayPreference(ctx, profile._id, {
      avatarAppearance,
      sectionOrder,
      ...(profile.profileType === "community" && args.showMemberCount !== undefined
        ? { showMemberCount: args.showMemberCount }
        : {}),
      ...(profile.profileType === "community" && args.showMemberHistory !== undefined
        ? { showMemberHistory: args.showMemberHistory }
        : {}),
    });

    return {
      profileId: profile._id,
      avatarAppearance,
      sectionOrder,
    };
  },
});

export const updateAvatarAppearance = mutation({
  args: {
    profileId,
    borderEnabled: v.boolean(),
    borderColor: v.string(),
    borderWidthPx: v.number(),
    borderSoftnessPx: v.number(),
    radiusPercent: v.number(),
  },
  handler: async (ctx, args) => {
    const profile = await requireOwnedAppearanceProfile(ctx, args.profileId);
    const avatarAppearance = normalizeProfileAvatarAppearance(args);

    await patchProfileDisplayPreference(ctx, profile._id, { avatarAppearance });

    return {
      profileId: profile._id,
      avatarAppearance,
    };
  },
});

export const updatePublicSectionOrder = mutation({
  args: {
    profileId,
    sectionOrder: v.array(profilePublicSection),
  },
  handler: async (ctx, args) => {
    const profile = await requireOwnedAppearanceProfile(ctx, args.profileId);
    const sectionOrder = normalizeProfilePublicSectionOrder(args.sectionOrder);

    await patchProfileDisplayPreference(ctx, profile._id, { sectionOrder });

    return {
      profileId: profile._id,
      sectionOrder,
    };
  },
});

export const listPublicBySlug = query({
  args: {
    slug: v.string(),
  },
  handler: async (ctx, args) => {
    const profile = await profileAtRoute(ctx.db, { slug: args.slug });

    if (profile === null || !canReadProfile("public", profile)) {
      return null;
    }

    return {
      profileType: profile.profileType,
      slug: profile.slug,
      displayName: profile.displayName,
      mediaKit: await getPublicProfileMediaKit(ctx.db, profile),
    };
  },
});

export const getPublicAssetForStorage = query({
  args: {
    slug: v.string(),
    assetId: v.string(),
  },
  handler: async (ctx, args) => {
    const validation = validateProfileSlug(args.slug);
    const assetId = ctx.db.normalizeId("profileAssets", args.assetId);

    if (!validation.ok || assetId === null) {
      return null;
    }

    const profile = await getProfileBySlug(ctx.db, validation.slug);

    if (profile === null || !canReadProfile("public", profile)) {
      return null;
    }

    const asset = await ctx.db.get(assetId);

    if (
      asset === null ||
      asset.profileId !== profile._id ||
      asset.state !== "active" ||
      asset.visibility !== "public"
    ) {
      return null;
    }

    const placements = await ctx.db
      .query("profileAssetPlacements")
      .withIndex("by_assetId", (query) => query.eq("assetId", asset._id))
      .collect();
    const activePlacements = placements.filter((placement) => placement.state === "active");
    const visibleOnProfile =
      activePlacements.length === 0
        ? isProfileFieldVisible(profile, "mediaKit", "profile_page")
        : activePlacements.some((placement) => {
            if (placement.placement === "profile_image") {
              return isProfileFieldVisible(profile, "avatarImageUrl", "profile_page");
            }
            if (placement.placement === "banner") {
              return isProfileFieldVisible(profile, "bannerImageUrl", "profile_page");
            }
            return isProfileFieldVisible(profile, "mediaKit", "profile_page");
          });

    if (!visibleOnProfile) {
      return null;
    }

    const kit = await getPublicProfileMediaKit(ctx.db, profile, { surface: "profile_page" });
    const selected = kit.compactDisplay === "logo" ? kit.primaryLogo : kit.profileImage;
    return {
      revision: String(Math.floor(asset.updatedAt)),
      nowPlayingEligible: selected?.assetId === asset._id,
      profileType: profile.profileType,
      slug: profile.slug,
      displayName: profile.displayName,
      assetId: asset._id,
      label: asset.label,
      creditUrl: asset.creditUrl,
      storageKey: asset.storageKey,
      downloadStorageKey: asset.downloadStorageKey,
      originalFileName: asset.originalFileName,
      mimeType: asset.mimeType,
      byteSize: asset.byteSize,
      downloadMimeType: asset.downloadMimeType,
      downloadByteSize: asset.downloadByteSize,
    };
  },
});

export const getOwnedAssetForStorage = query({
  args: {
    profileId: v.string(),
    assetId: v.string(),
  },
  handler: async (ctx, args) => {
    assertProfileMediaKitEnabled();
    const activeSession = await activeBrowserSessionOrNull(ctx);
    const profileId = ctx.db.normalizeId("profiles", args.profileId);
    const assetId = ctx.db.normalizeId("profileAssets", args.assetId);

    if (
      activeSession === null ||
      profileId === null ||
      assetId === null ||
      !(await userOwnsProfile(ctx.db, profileId, activeSession.userId))
    ) {
      return null;
    }

    const [profile, asset] = await Promise.all([ctx.db.get(profileId), ctx.db.get(assetId)]);

    if (profile === null || asset === null || asset.profileId !== profile._id) {
      return null;
    }

    return {
      displayName: profile.displayName,
      label: asset.label,
      storageKey: asset.storageKey,
      downloadStorageKey: asset.downloadStorageKey,
      originalFileName: asset.originalFileName,
      mimeType: asset.mimeType,
      byteSize: asset.byteSize,
      downloadMimeType: asset.downloadMimeType,
      downloadByteSize: asset.downloadByteSize,
    };
  },
});

export const getPublicAssetDetails = query({
  args: { slug: v.string(), assetId: v.string() },
  handler: async (ctx, args) => {
    const validation = validateProfileSlug(args.slug);
    const assetId = ctx.db.normalizeId("profileAssets", args.assetId);
    if (!validation.ok || assetId === null) return null;
    const profile = await getProfileBySlug(ctx.db, validation.slug);
    if (!profile || !canReadProfile("public", profile)) return null;
    const kit = await getPublicProfileMediaKit(ctx.db, profile);
    const publicAssets = [
      ...kit.assets,
      ...kit.galleryAssets,
      ...kit.logos,
      kit.profileImage,
      kit.banner,
      kit.featuredAsset,
      kit.primaryLogo,
    ];
    const publicAsset = publicAssets.find((asset) => asset?.assetId === assetId);
    if (!publicAsset) return null;
    const asset = await ctx.db.get(assetId);
    if (!asset || asset.profileId !== profile._id || asset.moderatorSuppressedAt !== undefined) return null;
    return await projectPublicMediaDetails(ctx.db, { profile, asset, publicAsset });
  },
});
