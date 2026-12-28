import type { PublicSearchGenre, PublicSearchPerson } from "@/lib/public-search";
import type { AvatarAppearance } from "@/lib/avatar-appearance";

type ProfileTrustLabel = "community_submitted" | "unclaimed" | "claimed_unverified" | "claimed_verified";
export type ProfileLookupLinkType = PublicSearchPerson["outboundLinks"][number]["type"];
export type LookupStatus = "live" | "missing-url" | "error";
export type OptionalPublicText = string | null | undefined;

export type PublicProfileGenre = Omit<PublicSearchGenre, "displayLabel"> & {
  displayLabel?: OptionalPublicText;
};

export type PublicProfileLookupResult = {
  slug: string;
  displayName: string;
  profilePath: string;
  aliases: string[];
  tags: string[];
  genres: PublicProfileGenre[];
  roleTags: string[];
  headline?: OptionalPublicText;
  bio?: OptionalPublicText;
  avatarImageUrl?: OptionalPublicText;
  avatarImageKind?: "logo" | "profile";
  avatarAppearance?: AvatarAppearance;
  accentColor?: OptionalPublicText;
  secondaryColor?: OptionalPublicText;
  region?: OptionalPublicText;
  timezone?: OptionalPublicText;
  trustLabel: ProfileTrustLabel;
  sourceLabel?: string;
  outboundLinks: PublicSearchPerson["outboundLinks"];
};

export type SeedLookupViewerAccess = {
  allowed: boolean;
  source: "feature_grant" | "none" | "signed_out" | "super_admin";
};

export type PrivateSeedLookupResult = {
  id: string;
  displayName: string;
  proposedSlug?: string;
  reviewState: string;
  publicationState: "draft_private" | "review_pending" | "published_unclaimed";
  reviewedAt?: number;
  /**
   * Where the candidate went once it published.
   *
   * The lookup covers published records now, and naming a person it cannot take
   * you to is the smaller half of the surface that used to drop them entirely.
   */
  publishedProfileSlug?: string;
  source: {
    name: string;
    observedAt?: number;
  } | null;
  fields: Array<{
    id: string;
    fieldKey: string;
    value: unknown;
    sourceLabel: string;
    confidence: string;
    reviewState: string;
    visibility: string;
    sourceObservedAt?: number;
    lastCheckedAt?: number;
    reviewedAt?: number;
  }>;
};

export type ProfileLookupDisplayResult = PublicProfileLookupResult | PrivateSeedLookupResult;

export function isPrivateSeedLookupResult(
  result: ProfileLookupDisplayResult,
): result is PrivateSeedLookupResult {
  return "publicationState" in result;
}

export type BulkLookupEntry = {
  query: string;
  results: ProfileLookupDisplayResult[];
};
