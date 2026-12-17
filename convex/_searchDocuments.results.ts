import { eventSortEndAt } from "./_eventSchedule";
import type { Doc } from "./_generated/dataModel";
import type { PublicProfileMediaKit } from "./_profileAssets";
import type { toProfileLookupResult } from "./_profileLookup";
import { profileNameMatchRank } from "./_profileNameSearch";
import type { ProfileTrustLabel } from "./_profileStates";
import { optionalField } from "./_publicFields";
import { createVocabularyKey } from "./_vocabulary";

export type SearchEntityType = Doc<"searchDocuments">["entityType"];

export type PublicSearchResult = {
  entityType: SearchEntityType;
  profileType?: "person" | "community";
  slug: string;
  routePath: string;
  title: string;
  subtitle?: string;
  summary?: string;
  imageUrl?: string;
  profileImageUrl?: string;
  logoImageUrl?: string;
  avatarAppearance?: PublicProfileMediaKit["avatarAppearance"];
  trustLabel?: ProfileTrustLabel;
  source?: {
    sourceType: Doc<"searchDocuments">["sourceType"];
    label: string;
  };
  person?: NonNullable<ReturnType<typeof toProfileLookupResult>>;
  claimEligible?: boolean;
  startsAt?: number;
  endAt?: number;
  eventDate?: string;
  scheduleKind?: "timed" | "date_only";
  score: number;
};

const ENTITY_TYPE_WEIGHT: Record<SearchEntityType, number> = {
  event: 18,
  profile: 12,
  world: 10,
};

export function normalizeInlineText(input: string | undefined): string {
  return (input ?? "").trim().replace(/\s+/g, " ");
}

export function normalizeSearchQuery(input: string): string {
  return normalizeInlineText(input).slice(0, 120);
}

export function createSearchToken(input: string): string {
  return createVocabularyKey(input).replace(/_/g, " ");
}

type RuntimeSearchDocument = Doc<"searchDocuments"> & Pick<Doc<"events">, "endAt">;

function effectiveFeaturedRank(document: RuntimeSearchDocument): number {
  if (
    document.entityType === "event" &&
    (document.scheduleKind === "date_only" || document.startsAt !== undefined) &&
    eventSortEndAt({ ...document, startAt: document.startsAt }) < Date.now()
  ) {
    return Math.min(document.featuredRank, 8);
  }

  return document.featuredRank;
}

function vocabularyScore(document: RuntimeSearchDocument, queryToken: string) {
  if (!queryToken) return 0;
  return document.vocabularyKeys.some((key) => key.endsWith(`:${queryToken.replace(/\s+/g, "_")}`)) ? 80 : 0;
}

function searchScore(document: RuntimeSearchDocument, query: string | undefined) {
  const queryToken = createSearchToken(query ?? "");
  const exactBoost = queryToken && document.exactTokens.includes(queryToken) ? 200 : 0;
  const vocabularyBoost = vocabularyScore(document, queryToken);
  const freshnessBoost =
    document.startsAt !== undefined && eventSortEndAt({ ...document, startAt: document.startsAt }) >= Date.now()
      ? 30
      : 0;
  const identityRank = profileNameMatchRank(document.searchNames ?? [document.title, document.slug], query ?? "");
  // Exact identities beat taxonomy keywords; exact keywords still beat partial
  // profiles. Full identity names are independent of the suffix-index budget.
  const nameRank =
    identityRank === 6 ? 7 : Math.max(exactBoost > 0 ? 6 : 0, document.entityType === "profile" ? identityRank : 0);
  const score =
    nameRank * 1_000 +
    exactBoost +
    vocabularyBoost +
    freshnessBoost +
    document.trustRank +
    effectiveFeaturedRank(document) +
    ENTITY_TYPE_WEIGHT[document.entityType];
  return score;
}

function searchImages(document: RuntimeSearchDocument, mediaKit?: PublicProfileMediaKit) {
  const profileImageUrl = mediaKit?.profileImage?.imageUrl;
  const logoImageUrl = mediaKit?.primaryLogo?.imageUrl;
  const preferredProfileImageUrl =
    mediaKit?.compactDisplay === "logo" ? (logoImageUrl ?? profileImageUrl) : (profileImageUrl ?? logoImageUrl);
  const imageUrl =
    document.entityType === "profile"
      ? (preferredProfileImageUrl ?? mediaKit?.automaticAvatarImageUrl ?? document.imageUrl)
      : document.imageUrl;
  return { imageUrl, profileImageUrl, logoImageUrl };
}

export function toPublicSearchResult(
  document: RuntimeSearchDocument,
  query: string | undefined,
  mediaKit?: PublicProfileMediaKit,
): PublicSearchResult {
  const score = searchScore(document, query);
  const { imageUrl, profileImageUrl, logoImageUrl } = searchImages(document, mediaKit);

  return {
    entityType: document.entityType,
    ...optionalField("profileType", document.profileType),
    slug: document.slug,
    // Profiles and worlds still derive their root path so documents indexed under
    // retired prefixes do not keep dead links. Event paths carry community context,
    // so their indexed route must be preserved.
    //
    // Slugless events keep `String(event._id)` as their slug, but the constructor
    // marks those `hidden`, so they never reach this public projection.
    routePath: document.entityType === "event" ? document.routePath : `/${document.slug}`,
    title: document.title,
    ...optionalField("subtitle", document.subtitle),
    ...optionalField("summary", document.summary),
    ...optionalField("imageUrl", imageUrl),
    ...optionalField("profileImageUrl", profileImageUrl),
    ...optionalField("logoImageUrl", logoImageUrl),
    ...(document.entityType === "profile" && mediaKit ? { avatarAppearance: mediaKit.avatarAppearance } : {}),
    ...optionalField("startsAt", document.scheduleKind === "date_only" ? undefined : document.startsAt),
    ...optionalField("endAt", document.scheduleKind === "date_only" ? undefined : document.endAt),
    ...optionalField("eventDate", document.eventDate),
    ...optionalField("scheduleKind", document.scheduleKind),
    source:
      document.sourceType && document.sourceLabel
        ? { sourceType: document.sourceType, label: document.sourceLabel }
        : undefined,
    score,
  };
}

export function sortSearchResults(results: PublicSearchResult[]): PublicSearchResult[] {
  return [...results].sort((first, second) => {
    if (second.score !== first.score) {
      return second.score - first.score;
    }

    return first.title.localeCompare(second.title);
  });
}
