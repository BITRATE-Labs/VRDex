import type { Doc, Id } from "./_generated/dataModel";
import type { DatabaseReader, MutationCtx } from "./_generated/server";
import { primaryGroupSelection } from "./_groupObservationPolicy";
import { getProfileFieldVisibility } from "./_profileFieldVisibility";
import { parseProfileLinkDestination } from "./_profileLinkDestination";
import { queueProfileLinkDestinations } from "./_profileLinkDestinationCache";
import { PROFILE_LINK_MAX_COUNT, profileLinkDestinationKey, sanitizeProfileLinks } from "./_profileLinks";
import { canReadProfile } from "./_profilePermissions";
import { createProfileSortName, sanitizePrimaryGroupUrl } from "./_profileSubmissions";
import {
  addChangedField,
  requireEditableFields,
  sanitizeApiProfileUpdateInput,
  type ApiProfileUpdateInput,
  type ProfileEditSubject,
  type SanitizedApiProfileUpdate,
} from "./_profileUpdates.fields";
import { reindexProfileSearchDocument } from "./_searchDocuments";
import { assertIdentityNotSuppressed } from "./_suppressions";
import { refreshClubPages } from "./worldDisplayPages";

export {
  PROFILE_HEADLINE_MAX_LENGTH,
  PROFILE_BIO_MAX_LENGTH,
  PROFILE_REGION_MAX_LENGTH,
  PROFILE_TIMEZONE_MAX_LENGTH,
  PROFILE_PERSON_PRONOUNS_MAX_LENGTH,
  type ApiProfileUpdateInput,
  type SanitizedApiProfileUpdate,
  namesNestedGroupField,
  submittedEditableFields,
  assertSubmittedFieldsEditable,
  type ProfileEditSubject,
  previewProfileUpdate,
  sanitizeApiProfileUpdateInput,
} from "./_profileUpdates.fields";

/**
 * Refuse an edit that would put a retracted identity back on public surfaces.
 *
 * Renaming is a second way in: an editor can leave the display name alone and
 * put the suppressed name in aliases, which the public projection exposes and
 * search indexes. Both count as names here.
 *
 * Only when the profile is actually publicly readable. An opted-out or
 * suppressed profile surfaces nothing through an edit, which never changes
 * `publicSurfacingState`, so guarding it would block editing a profile that is
 * already retracted. Republication re-checks the identity.
 */
export async function assertProfileEditNotSuppressed(
  db: DatabaseReader,
  profile: Doc<"profiles">,
  input: Pick<ApiProfileUpdateInput, "aliases" | "displayName">,
): Promise<void> {
  const renamesProfile =
    input.displayName !== undefined &&
    createProfileSortName(input.displayName) !== createProfileSortName(profile.displayName);
  // Changed, not merely submitted. The editor posts the alias list it rendered on
  // every save, so treating any defined `aliases` as a proposed identity would
  // re-ask the suppression question about names already on the profile -- and a
  // profile carrying a legacy alias that a later name-only request covers would
  // refuse every edit, including a bio typo, with no way for the writer to see
  // why or to act on it. Adding such a name is refused; leaving it where it
  // already is has to stay editable.
  const changesAliases =
    input.aliases !== undefined && JSON.stringify(input.aliases) !== JSON.stringify(profile.aliases);

  if ((!renamesProfile && !changesAliases) || !canReadProfile("public", profile)) {
    return;
  }

  await assertIdentityNotSuppressed(db, {
    // No profileId: an accepted request against *this* profile would otherwise
    // match every proposed name, so an already-opted-out profile could never be
    // renamed even though renaming never restores public surfacing.
    // No slug either: this path patches displayName and sortName only, so it
    // never occupies a slug derived from the new name, and checking one would
    // reject an unrelated /p/bob owner renaming to a name whose base slug
    // happens to be suppressed.
    slugs: [],
    // Aliases only when they would actually be visible. A private alias is
    // absent from public pages and search, so submitting it here would reject an
    // edit that surfaces nothing.
    displayNames: [
      input.displayName ?? profile.displayName,
      ...(getProfileFieldVisibility(profile, "aliases") === "private" ? [] : (input.aliases ?? profile.aliases)),
    ],
    profileType: profile.profileType,
    // Uses the approved default rather than an edit-specific sentence: only
    // "This profile cannot be submitted." and "This profile cannot be created."
    // carry BASIC's sign-off, and unapproved public copy must not ship.
  });
}

type ProfileUpdateOptions = {
  profile: Doc<"profiles">;
  input: ApiProfileUpdateInput;
  subject?: ProfileEditSubject;
  contributorUserId?: Id<"users">;
  now: number;
};

function primaryLink(options: ProfileUpdateOptions, sanitized: SanitizedApiProfileUpdate) {
  const links = (sanitized.patch.outboundLinks ?? options.profile.outboundLinks ?? []) as NonNullable<
    Doc<"profiles">["outboundLinks"]
  >;
  const previous = options.profile.primaryGroupReference;
  const selected =
    options.input.primaryGroupUrl !== undefined
      ? options.input.primaryGroupUrl
      : previous && links.some((link) => parseProfileLinkDestination(link)?.key === previous.key)
        ? previous.url
        : null;
  const url = sanitizePrimaryGroupUrl(selected, options.profile.profileType, links);
  return { previous, url };
}

function updatePrimaryReference(options: ProfileUpdateOptions, sanitized: SanitizedApiProfileUpdate) {
  const { previous, url } = primaryLink(options, sanitized);
  if (url !== previous?.url || (options.input.primaryGroupUrl !== undefined && previous?.inferred)) {
    if (url && !options.contributorUserId) throw new Error("Authenticated contributor is required.");
    sanitized.patch.primaryGroupReference =
      url && options.contributorUserId
        ? { url, key: parseProfileLinkDestination(url)!.key, contributorUserId: options.contributorUserId }
        : undefined;
    addChangedField(sanitized.changedFields, "outboundLinks");
  }
}

function updateGroupChoice(options: ProfileUpdateOptions, sanitized: SanitizedApiProfileUpdate) {
  requireEditableFields(options.profile, ["outboundLinks"], options.subject ?? "claimed_owner");
  if (
    options.profile.profileType === "community" &&
    options.input.outboundLinks !== undefined &&
    options.contributorUserId
  )
    sanitized.patch.inferredGroupContributorUserId = options.contributorUserId;
  if (options.input.primaryGroupUrl !== undefined) {
    sanitized.patch.primaryGroupSelectionDisabled = options.input.primaryGroupUrl === null;
    if (sanitized.patch.primaryGroupSelectionDisabled !== options.profile.primaryGroupSelectionDisabled)
      addChangedField(sanitized.changedFields, "outboundLinks");
  }
  updatePrimaryReference(options, sanitized);
}

function updateInferredGroup(options: ProfileUpdateOptions, sanitized: SanitizedApiProfileUpdate) {
  if (
    options.input.outboundLinks !== undefined &&
    options.input.primaryGroupUrl === undefined &&
    (!options.profile.primaryGroupReference || options.profile.primaryGroupReference.inferred)
  ) {
    const selection = primaryGroupSelection({ ...options.profile, ...sanitized.patch });
    sanitized.patch.primaryGroupReference = selection
      ? { ...selection, contributorUserId: options.contributorUserId ?? selection.contributorUserId }
      : undefined;
  }
}

export async function applyApiProfileUpdate(ctx: MutationCtx, options: ProfileUpdateOptions) {
  const input =
    options.input.primaryGroupUrl !== undefined && options.input.outboundLinks === undefined
      ? { ...options.input, outboundLinks: options.profile.outboundLinks ?? [] }
      : options.input;
  const sanitized = sanitizeApiProfileUpdateInput(options.profile, input, options.subject ?? "claimed_owner");
  if (options.input.primaryGroupUrl !== undefined || options.input.outboundLinks !== undefined) {
    updateGroupChoice(options, sanitized);
  }
  updateInferredGroup(options, sanitized);
  return await persistProfileUpdate(ctx, options, sanitized);
}

/** Append only validated new links, retaining exact server-owned stored rows. */
export async function appendCommunityProfileLinks(
  ctx: MutationCtx,
  profile: Doc<"profiles">,
  additions: unknown,
  now: number,
  contributorUserId: Id<"users">,
) {
  const links = sanitizeProfileLinks(additions, "community_submitted");
  requireEditableFields(profile, ["outboundLinks"], "community_submitter");
  const merged = [...(profile.outboundLinks ?? [])];
  const destinations = new Set(merged.map(profileLinkDestinationKey));
  for (const link of links) {
    const destination = profileLinkDestinationKey(link);
    if (!destinations.has(destination)) {
      merged.push(link);
      destinations.add(destination);
    }
  }
  if (merged.length > PROFILE_LINK_MAX_COUNT) throw new Error("BATCH_LINK_LIMIT");
  return await persistProfileUpdate(
    ctx,
    { profile, now },
    {
      changedFields: merged.length === (profile.outboundLinks ?? []).length ? [] : ["outboundLinks"],
      patch: {
        outboundLinks: merged,
        ...(profile.profileType === "community" ? { inferredGroupContributorUserId: contributorUserId } : {}),
      },
    },
  );
}

async function persistProfileUpdate(
  ctx: MutationCtx,
  options: { profile: Doc<"profiles">; now: number },
  sanitized: SanitizedApiProfileUpdate,
) {
  const { db } = ctx;

  // Nothing to write, so nothing to reindex either. A save that changed no
  // value should not bump `updatedAt` or touch the search document.
  if (sanitized.changedFields.length === 0) {
    return { changedFields: [], profile: options.profile };
  }

  await db.patch(options.profile._id, {
    ...sanitized.patch,
    updatedAt: options.now,
  } as Partial<Doc<"profiles">>);

  const updatedProfile = await db.get(options.profile._id);
  if (updatedProfile !== null) {
    // A delta, not a replay. This path used to record the whole vocabulary on
    // every write and never release anything, so removing a tag left discovery
    // correct and its `usageCount` permanently holding a reference that no
    // longer existed -- and every unchanged term was incremented again on each
    // save. Barely visible while only the API could reach it; the profile editor
    // makes this the ordinary way a tag changes.
    await reindexProfileSearchDocument(db, updatedProfile, options.now);
    if (
      updatedProfile.profileType === "community" &&
      canReadProfile("public", updatedProfile) &&
      updatedProfile.displayName !== options.profile.displayName
    ) {
      await refreshClubPages(ctx, updatedProfile._id);
    }
    await queueProfileLinkDestinations(ctx, updatedProfile, options.now, { previousProfile: options.profile });
  }

  return {
    changedFields: sanitized.changedFields,
    profile: updatedProfile ?? options.profile,
  };
}
