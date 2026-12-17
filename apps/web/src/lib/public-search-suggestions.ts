import type { PublicSearchResult } from "./public-search";

export type SearchSuggestion = Pick<PublicSearchResult,
  "entityType" | "profileType" | "routePath" | "slug" | "subtitle" | "title" |
  "imageUrl" | "profileImageUrl" | "logoImageUrl" | "avatarAppearance" | "trustLabel"
>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseAppearance(value: unknown): SearchSuggestion["avatarAppearance"] {
  if (!isRecord(value) || typeof value.borderEnabled !== "boolean" ||
    typeof value.borderColor !== "string" ||
    typeof value.borderWidthPx !== "number" || !Number.isFinite(value.borderWidthPx) ||
    typeof value.borderSoftnessPx !== "number" || !Number.isFinite(value.borderSoftnessPx) ||
    typeof value.radiusPercent !== "number" || !Number.isFinite(value.radiusPercent)) return undefined;

  return {
    borderEnabled: value.borderEnabled,
    borderColor: value.borderColor,
    borderWidthPx: value.borderWidthPx,
    borderSoftnessPx: value.borderSoftnessPx,
    radiusPercent: value.radiusPercent,
  };
}

function matchesSuggestionPath(entityType: string, slug: string, routePath: string) {
  // Match the public canonical route grammar, including the result's own slug.
  // No URL parsing/normalization that could turn an unsafe path into a target.
  if (entityType === "event") {
    const match = /^\/([a-z0-9]+(?:-[a-z0-9]+)*)\/events\/([a-z0-9]+(?:-[a-z0-9]+)*)$/.exec(
      routePath,
    );
    if (!match || match[2] !== slug) return false;
  } else if (routePath !== `/${slug}`) return false;
  return true;
}

function suggestionDestination(
  entityType: unknown,
  profileType: unknown,
  slug: unknown,
  title: unknown,
  routePath: unknown,
) {
  if (entityType !== "profile" && entityType !== "event" && entityType !== "world") return null;
  if (
    entityType === "profile"
      ? profileType !== "person" && profileType !== "community"
      : profileType !== undefined
  )
    return null;
  if (
    typeof slug !== "string" ||
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) ||
    typeof title !== "string" ||
    !title.trim() ||
    typeof routePath !== "string"
  )
    return null;
  if (!matchesSuggestionPath(entityType, slug, routePath)) return null;
  return {
    entityType,
    slug,
    routePath,
    title,
    ...(profileType === "person" || profileType === "community" ? ({ profileType } as const) : {}),
  } as const;
}

function optionalText(value: unknown): value is string | undefined {
  return value === undefined || typeof value === "string";
}

function validTrustLabel(value: unknown): value is SearchSuggestion["trustLabel"] {
  return (
    value === undefined ||
    value === "community_submitted" ||
    value === "unclaimed" ||
    value === "claimed_unverified" ||
    value === "claimed_verified"
  );
}

function suggestionDetails(
  subtitle: unknown,
  imageUrl: unknown,
  profileImageUrl: unknown,
  logoImageUrl: unknown,
  trustLabel: unknown,
) {
  if (
    !optionalText(subtitle) ||
    !optionalText(imageUrl) ||
    !optionalText(profileImageUrl) ||
    !optionalText(logoImageUrl) ||
    !validTrustLabel(trustLabel)
  )
    return null;
  return {
    ...(subtitle !== undefined ? { subtitle } : {}),
    ...(imageUrl !== undefined ? { imageUrl } : {}),
    ...(profileImageUrl !== undefined ? { profileImageUrl } : {}),
    ...(logoImageUrl !== undefined ? { logoImageUrl } : {}),
    ...(trustLabel !== undefined ? { trustLabel } : {}),
  };
}

function parseSuggestion(value: unknown): SearchSuggestion | null {
  if (!isRecord(value)) return null;
  const {
    entityType,
    profileType,
    slug,
    routePath,
    title,
    subtitle,
    imageUrl,
    profileImageUrl,
    logoImageUrl,
    trustLabel,
  } = value;
  const destination = suggestionDestination(entityType, profileType, slug, title, routePath);
  if (!destination) return null;
  const details = suggestionDetails(subtitle, imageUrl, profileImageUrl, logoImageUrl, trustLabel);
  if (!details) return null;
  const avatarAppearance = parseAppearance(value.avatarAppearance);
  if (value.avatarAppearance !== undefined && avatarAppearance === undefined) return null;

  return {
    ...destination,
    ...details,
    ...(avatarAppearance !== undefined ? { avatarAppearance } : {}),
  };
}

export function parsePublicSearchSuggestions(value: unknown): SearchSuggestion[] {
  if (!isRecord(value) || !Array.isArray(value.results)) return [];
  const results: SearchSuggestion[] = [];
  for (const row of value.results) {
    const suggestion = parseSuggestion(row);
    if (!suggestion) return [];
    results.push(suggestion);
  }
  return results;
}
