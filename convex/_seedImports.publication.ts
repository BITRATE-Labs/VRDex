import type { Doc } from "./_generated/dataModel";
import { isHttpsUrl } from "./_inputValidation";
import { sanitizeProfileLinksLeniently } from "./_profileLinks";
import {
  PROFILE_ALIAS_MAX_COUNT,
  PROFILE_ALIAS_MAX_LENGTH,
  PROFILE_DISPLAY_NAME_MAX_LENGTH,
  PROFILE_DISPLAY_NAME_MIN_LENGTH,
  PROFILE_SUBTYPE_MAX_LENGTH,
  PROFILE_TAG_MAX_COUNT,
  PROFILE_TAG_MAX_LENGTH,
} from "./_profileSubmissions";
import {
  PROFILE_BIO_MAX_LENGTH,
  PROFILE_HEADLINE_MAX_LENGTH,
  PROFILE_PERSON_PRONOUNS_MAX_LENGTH,
  PROFILE_REGION_MAX_LENGTH,
  PROFILE_TIMEZONE_MAX_LENGTH,
} from "./_profileUpdates";
import {
  SAFE_PUBLIC_IMPORT_FIELD_KEYS,
  type SeedImportBatchReviewState,
  type SeedImportCandidateReviewState,
  type SeedImportFieldReviewState,
  type SeedImportPublicationField,
} from "./_seedImports.model";
import { normalizeSafePrivateSeedFieldValue } from "./_seedImports.normalization";
import { parseVrcdnStreamLinks } from "./_vrcdnLinks";

function hasSafeOutboundLinkValues(value: unknown): boolean {
  if (!Array.isArray(value)) {
    return false;
  }

  return value.every((entry) => {
    if (entry === null || typeof entry !== "object") {
      return false;
    }

    const url = (entry as { url?: unknown }).url;

    if (typeof url !== "string") {
      return false;
    }

    // The same exemption the writer applies. A VRCDN stream is stored as an
    // identifier rather than an address, so an HTTPS-only predicate refuses a
    // value `sanitizeProfileLinks` produced itself: the field is accepted and
    // then publication reports `unsafe_public_field` forever, for a stream that
    // publishes fine when the same person pastes a panel URL instead.
    //
    // Exact match only, so an arbitrary `vrcdn:` string is still refused.
    return url === parseVrcdnStreamLinks(url)?.reference || isHttpsUrl(url);
  });
}

export function isSafePublicSeedImportField(field: SeedImportPublicationField): boolean {
  if (!SAFE_PUBLIC_IMPORT_FIELD_KEYS.has(field.fieldKey)) {
    return false;
  }

  if (field.sourceUrl !== undefined && !isHttpsUrl(field.sourceUrl)) {
    return false;
  }

  if (field.fieldKey === "outboundLinks") {
    return hasSafeOutboundLinkValues(field.value);
  }

  return true;
}

/**
 * Whether a bulk publish run may accept this field on the operator's behalf.
 *
 * Only `unreviewed` qualifies. `rejected` and `needs_correction` record a real
 * review decision and must survive a bulk run, so trusting a source is never
 * the same as undoing a rejection.
 */
export function canBulkAcceptSeedImportField(reviewState: SeedImportFieldReviewState): boolean {
  return reviewState === "unreviewed";
}

/**
 * Whether a bulk publish run may accept this candidate on the operator's behalf.
 *
 * Mirrors `canBulkAcceptSeedImportField`: only `unreviewed` qualifies, so an
 * explicit `rejected` or `needs_correction` decision survives a bulk run.
 */
export function canBulkAcceptSeedImportCandidate(reviewState: SeedImportCandidateReviewState): boolean {
  return reviewState === "unreviewed";
}

/**
 * Whether a bulk publish run may approve this batch on the operator's behalf.
 *
 * `rejected` and `superseded` are review decisions, not initial workflow states,
 * so reversing them requires a deliberate `setBatchReviewState` call rather than
 * a side effect of bulk publishing.
 */
export function canBulkApproveSeedImportBatch(reviewState: SeedImportBatchReviewState): boolean {
  return reviewState === "draft" || reviewState === "ready_for_review" || reviewState === "approved";
}

const PUBLIC_LIST_FIELD_LIMITS: Record<string, { maxItems: number; maxLength: number }> = {
  aliases: { maxItems: PROFILE_ALIAS_MAX_COUNT, maxLength: PROFILE_ALIAS_MAX_LENGTH },
  tags: { maxItems: PROFILE_TAG_MAX_COUNT, maxLength: PROFILE_TAG_MAX_LENGTH },
  "person.roleTags": { maxItems: PROFILE_TAG_MAX_COUNT, maxLength: PROFILE_TAG_MAX_LENGTH },
  "community.categoryTags": { maxItems: PROFILE_TAG_MAX_COUNT, maxLength: PROFILE_TAG_MAX_LENGTH },
};

const PUBLIC_TEXT_FIELD_LIMITS: Record<string, number> = {
  headline: PROFILE_HEADLINE_MAX_LENGTH,
  bio: PROFILE_BIO_MAX_LENGTH,
  region: PROFILE_REGION_MAX_LENGTH,
  timezone: PROFILE_TIMEZONE_MAX_LENGTH,
  "person.pronouns": PROFILE_PERSON_PRONOUNS_MAX_LENGTH,
  "community.subtype": PROFILE_SUBTYPE_MAX_LENGTH,
};

/**
 * Whether an accepted field would exceed the bounds the rest of the app enforces
 * on public profiles.
 *
 * Private seed staging is deliberately more permissive than a public profile: it
 * accepts far longer text and longer lists so a source can be captured verbatim.
 * Writing those values straight onto a public profile would store data no public
 * editing path could ever produce.
 */
export function exceedsPublicProfileLimits(
  field: Pick<Doc<"seedImportCandidateFields">, "fieldKey" | "value">,
): boolean {
  const listLimits = PUBLIC_LIST_FIELD_LIMITS[field.fieldKey];

  if (listLimits !== undefined) {
    const values = Array.isArray(field.value) ? field.value : [];

    return (
      values.length > listLimits.maxItems ||
      values.some((value) => typeof value === "string" && value.trim().length > listLimits.maxLength)
    );
  }

  const textLimit = PUBLIC_TEXT_FIELD_LIMITS[field.fieldKey];

  if (textLimit !== undefined) {
    return typeof field.value === "string" && field.value.trim().length > textLimit;
  }

  return false;
}

/**
 * Whether the publication mapper can actually convert this field.
 *
 * `normalizeSafePrivateSeedFieldValue` is the same function the mapper calls, and
 * it throws on unsupported keys and malformed values — an `aliases` string instead
 * of an array, a link with an HTTPS URL but no label. Running it here turns those
 * into a blocker instead of an exception mid-page.
 */
export function isMappableSeedImportField(
  field: Pick<Doc<"seedImportCandidateFields">, "fieldKey" | "value">,
): boolean {
  try {
    normalizeSafePrivateSeedFieldValue(field.fieldKey, field.value);
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether a proposed display name is outside the bounds the public profile paths
 * enforce. Seed normalization allows up to 160 characters and no minimum, so a
 * name valid in staging can be invalid as a public profile.
 */
export function displayNameOutsidePublicLimits(displayName: string): boolean {
  const normalized = displayName.trim();

  return normalized.length < PROFILE_DISPLAY_NAME_MIN_LENGTH || normalized.length > PROFILE_DISPLAY_NAME_MAX_LENGTH;
}

/**
 * Field-level review and safety gates.
 *
 * Shared by the queue-time and publish-time gates: field review states can change
 * between queueing and publishing, so consuming the queue has to re-run these or
 * a field moved back to `needs_correction` would simply be dropped and the
 * profile published anyway.
 */
/**
 * Whether a field would put anything on a profile.
 *
 * An empty list and a blank string are both accepted values that render as
 * nothing, so neither is evidence that a publication will show something.
 *
 * Links are counted after normalization, not before. Publication runs them
 * through `sanitizeProfileLinksLeniently`, which drops what it cannot turn into
 * a publishable link -- so a field holding only `panel.vrcdn.live/dashboard`
 * has a non-zero array length and still publishes nothing.
 */
/**
 * Seed fields that reach a profile but never reach its page.
 *
 * `about` is projected by `toPublicProfile` and rendered by nothing --
 * `ProfilePublicPage`'s About block shows `bio`. Genres and timezone reach the
 * search corpus but have no place on the page either. A candidate whose only
 * public content is one of these publishes exactly the display-name-only
 * profile `no_publicly_visible_field` exists to refuse, so they do not count as
 * something to see.
 *
 * The other resolution is to render them, which is a product decision rather
 * than a gate fix; until someone makes it, the gate declines to publish a page
 * that would look empty.
 */
const UNRENDERED_SEED_FIELD_KEYS = new Set(["about", "genres", "timezone"]);

export function hasSeedFieldContent(field: Pick<SeedImportPublicationField, "fieldKey" | "value">): boolean {
  if (UNRENDERED_SEED_FIELD_KEYS.has(field.fieldKey)) {
    return false;
  }

  if (field.fieldKey === "outboundLinks") {
    return sanitizeProfileLinksLeniently(field.value, "reviewed").links.length > 0;
  }

  if (Array.isArray(field.value)) {
    // Entries, not length. The import normalizers do not drop blank strings, so
    // an accepted public `tags: [""]` arrived here as content -- while the page
    // filters falsy metadata out and renders the same display-name-only profile
    // this gate exists to refuse. A list of nothing is nothing, the same way an
    // empty list already was.
    return field.value.some((entry) =>
      typeof entry !== "string" ? entry !== null && entry !== undefined : entry.trim().length > 0,
    );
  }

  if (typeof field.value === "string") {
    return field.value.trim().length > 0;
  }

  return field.value !== null && field.value !== undefined;
}
