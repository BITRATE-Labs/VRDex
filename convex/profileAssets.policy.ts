import type { AuthSubject } from "./_communityAuthority";
import type { Doc, Id } from "./_generated/dataModel";
import type { DatabaseReader, MutationCtx } from "./_generated/server";
import { requireUser } from "./_identity";
import { normalizeProfilePublicSectionOrder } from "./_profileAppearance";
import {
  assertProfileAssetIntentCapacity,
  getProfileAssetDisplayPreference,
  normalizeProfileAvatarAppearance,
} from "./_profileAssets";
import { userOwnsProfile } from "./_profileOwnership";
import { getProfileBySlug, validateProfileSlug } from "./_profileSlugs";
import { ConvexError, v } from "convex/values";

import { profileAssetPlacement } from "./schema.fields";
import { mediaDescriptionFields } from "./profileAssets.fields";
export { profilePublicSection, profileAssetPlacement } from "./schema.fields";
export { profileAssetUploadIntentId } from "./profileAssets.fields";

export const profileId = v.id("profiles");

export const profileAssetUploadIntentArgs = {
  originalFileName: v.optional(v.string()),
  sourceUrl: v.optional(v.string()),
  mimeType: v.string(),
  byteSize: v.optional(v.number()),
};

export const profileAssetAttachMetadataArgs = {
  ...mediaDescriptionFields,
  placements: v.optional(v.array(profileAssetPlacement)),
  position: v.optional(v.number()),
};

const nullableMetadataValue = v.union(v.string(), v.null());

export const mcpProfileAssetMetadataPatch = v.object({
  label: v.optional(nullableMetadataValue),
  caption: v.optional(nullableMetadataValue),
  altText: v.optional(nullableMetadataValue),
  credit: v.optional(nullableMetadataValue),
  creditUrl: v.optional(nullableMetadataValue),
});

export const PROFILE_ASSET_ACCESSIBILITY_GENERATION_DAILY_LIMIT = 20;

export const PROFILE_ASSET_ACCESSIBILITY_GENERATION_COOLDOWN_MS = 5_000;

export const PROFILE_ASSET_ACCESSIBILITY_REQUEST_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

export const PROFILE_ASSET_ACCESSIBILITY_MODEL = /^[a-z0-9][a-z0-9._:-]{0,99}$/iu;

export function assertProfileMediaKitEnabled() {
  if (process.env.VRDEX_PROFILE_MEDIA_KIT_ENABLED !== "true") {
    throw new ConvexError("Profile media kits are not enabled.");
  }
}

export function profileMediaDirectUploadEnabled() {
  return process.env.VRDEX_PROFILE_MEDIA_DIRECT_UPLOAD_ENABLED === "true";
}

export function assertProfileMediaAccessibilityGenerationEnabled() {
  if (process.env.VRDEX_PROFILE_MEDIA_ACCESSIBILITY_GENERATION_ENABLED !== "true") {
    throw new Error("Profile media accessibility generation is not enabled.");
  }
}

export function requestsGalleryPlacement(
  placements:
    | Array<"profile_image" | "banner" | "primary_logo" | "additional_logo" | "gallery" | "featured">
    | undefined,
) {
  return placements?.some((placement) => placement === "gallery" || placement === "featured") ?? false;
}

export async function requireOwnedAppearanceProfile(ctx: MutationCtx, requestedProfileId: Id<"profiles">) {
  const { user } = await requireUser(ctx);
  const profile = await ctx.db.get(requestedProfileId);

  if (profile === null) {
    throw new Error("Profile not found.");
  }

  if (!(await userOwnsProfile(ctx.db, profile._id, user._id))) {
    throw new Error("Only the profile owner can update profile appearance.");
  }

  return profile;
}

export function apiOwnerAuthSubject(userId: Doc<"users">["_id"]): AuthSubject {
  return {
    tokenIdentifier: `api:${userId}`,
    issuer: "vrdex:api",
    subject: String(userId),
    displayName: "API user",
  };
}

export function profilePath(profile: Doc<"profiles">): string {
  return `/${profile.slug}`;
}

export async function requireApiOwnedClaimedProfileBySlug(ctx: MutationCtx, slug: string, ownerUserId: Id<"users">) {
  const validation = validateProfileSlug(slug);

  if (!validation.ok) {
    throw new Error("Current profile slug is invalid.");
  }

  const profile = await getProfileBySlug(ctx.db, validation.slug);

  if (profile === null) {
    throw new Error("Profile was not found.");
  }

  if (!(await userOwnsProfile(ctx.db, profile._id, ownerUserId))) {
    throw new Error("You do not have permission to update this profile.");
  }

  if (profile.claimState === "unclaimed") {
    throw new Error("Only a claimed profile owner can update profile assets.");
  }

  return profile;
}

export function rejectMcpMediaMutation(message: string): never {
  throw new ConvexError({ code: "MCP_MEDIA_INVALID", message });
}

export async function requireMcpOwnedClaimedProfileBySlug(ctx: MutationCtx, slug: string, ownerUserId: Id<"users">) {
  try {
    return await requireApiOwnedClaimedProfileBySlug(ctx, slug, ownerUserId);
  } catch {
    return rejectMcpMediaMutation("The owned claimed profile is unavailable.");
  }
}

export async function assertMcpProfileAssetIntentCapacity(db: DatabaseReader, profileId: Id<"profiles">, now: number) {
  try {
    await assertProfileAssetIntentCapacity(db, profileId, now);
  } catch {
    rejectMcpMediaMutation("The profile media quota is full.");
  }
}

export async function patchProfileDisplayPreference(
  ctx: MutationCtx,
  requestedProfileId: Id<"profiles">,
  values: {
    avatarAppearance?: ReturnType<typeof normalizeProfileAvatarAppearance>;
    sectionOrder?: ReturnType<typeof normalizeProfilePublicSectionOrder>;
    showMemberCount?: boolean;
    showMemberHistory?: boolean;
  },
) {
  const existing = await getProfileAssetDisplayPreference(ctx.db, requestedProfileId);
  const now = Date.now();

  if (existing === null) {
    await ctx.db.insert("profileAssetDisplayPreferences", {
      profileId: requestedProfileId,
      compactDisplay: "auto",
      ...values,
      updatedAt: now,
    });
    return;
  }

  await ctx.db.patch(existing._id, {
    ...values,
    updatedAt: now,
  });
}
