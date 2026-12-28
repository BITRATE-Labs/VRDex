import type { Doc } from "./_generated/dataModel";
import type { ProfileLinkSource } from "./_profileLinks";
import {
  PROFILE_EDITABLE_FIELDS,
  canEditProfileField,
  type ProfileEditableField,
  type ProfilePermissionSubject,
} from "./_profilePermissions";
import {
  PROFILE_ALIAS_MAX_COUNT,
  PROFILE_ALIAS_MAX_LENGTH,
  PROFILE_DISPLAY_NAME_MAX_LENGTH,
  PROFILE_DISPLAY_NAME_MIN_LENGTH,
  PROFILE_SUBTYPE_MAX_LENGTH,
  PROFILE_TAG_MAX_COUNT,
  PROFILE_TAG_MAX_LENGTH,
  createProfileSortName,
  normalizeProfileInlineText,
  profileInputError,
  sanitizeProfileTextList,
  requireBoundedText,
  optionalBoundedText as sanitizeOptionalText,
} from "./_profileSubmissions";
import { matchesStoredLinks, preserveLinkSources } from "./_profileUpdates.links";
import { ConvexError } from "convex/values";

export const PROFILE_HEADLINE_MAX_LENGTH = 160;

export const PROFILE_BIO_MAX_LENGTH = 600;

export const PROFILE_REGION_MAX_LENGTH = 80;

export const PROFILE_TIMEZONE_MAX_LENGTH = 80;

export const PROFILE_PERSON_PRONOUNS_MAX_LENGTH = 80;

type NullableString = string | null | undefined;

export type ApiProfileUpdateInput = {
  displayName?: string;
  aliases?: string[];
  tags?: string[];
  headline?: NullableString;
  bio?: NullableString;
  region?: NullableString;
  timezone?: NullableString;
  person?: {
    pronouns?: NullableString;
    roleTags?: string[];
  };
  community?: {
    subtype?: NullableString;
    categoryTags?: string[];
  };
  outboundLinks?: unknown;
  primaryGroupUrl?: string | null;
};

export type SanitizedApiProfileUpdate = {
  changedFields: ProfileEditableField[];
  patch: Record<string, unknown>;
};

function hasOwn<T extends object>(input: T, key: PropertyKey): boolean {
  return Object.prototype.hasOwnProperty.call(input, key);
}

/**
 * Whether a submitted list is exactly what the profile already holds.
 *
 * The editor posts every group it rendered, so a group nobody touched arrives on
 * every save and gets validated again. That is fine until the stored value is
 * outside a limit the writer cannot fix -- a profile published before a cap
 * existed, or seeded past one -- at which point the resubmitted array fails
 * validation and refuses an unrelated bio or display-name correction, naming a
 * field the writer never opened.
 *
 * An untouched group is left out of the patch entirely: nothing to validate,
 * nothing to write, nothing in the history. Changing it still has to satisfy the
 * limits, so this grandfathers what is there without letting anything new past.
 */
function matchesStoredList(submitted: unknown, stored: unknown): boolean {
  return JSON.stringify(submitted ?? null) === JSON.stringify(stored ?? null);
}

/**
 * Whether a submitted scalar is already what the profile holds.
 *
 * Normalized exactly as `optionalBoundedText` would, minus the length check --
 * which is the whole point. A profile seeded before the current limits can hold
 * a headline or a pronoun string longer than one of them, and the editor posts
 * every field it rendered on every save, so validating before comparing refused
 * a link or bio correction the writer did make over a value they never touched.
 * The same grandfathering the display name and the lists already get. A real
 * edit is still validated, so nothing new arrives this way.
 */
function matchesStoredText(submitted: NullableString, stored: string | undefined): boolean {
  if (submitted === null || submitted === undefined) {
    return stored === undefined;
  }

  const value = normalizeProfileInlineText(submitted);

  return (value.length === 0 ? undefined : value) === stored;
}

function optionalBoundedText(input: NullableString, fieldName: string, maxLength: number): string | undefined {
  return sanitizeOptionalText(input ?? undefined, fieldName, maxLength);
}

export function addChangedField(fields: ProfileEditableField[], field: ProfileEditableField) {
  if (!fields.includes(field)) {
    fields.push(field);
  }
}

/**
 * Every editable field this request carries, whatever its value turns out to be.
 *
 * Exported so a caller can settle permission *before* doing anything else that
 * answers differently for a value the writer may not read. The suppression
 * lookup was the case: it ran first, so submitting a guessed alias at a profile
 * whose aliases are private returned `IDENTITY_SUPPRESSED` for a retracted name
 * and the cannot-edit refusal for anything else -- which discloses who has asked
 * to be suppressed, to anyone signed in.
 */
/**
 * What each nested group has to name before it counts as submitted.
 *
 * Defined once because two places ask it. The preflight below decides whether a
 * group is subject to the permission check, and the sanitizer decides whether it
 * belongs in `unchangedFields`; a group that counts for one and not the other is
 * the response oracle the preflight exists to close. `{ "person": {} }` asked for
 * nothing either way.
 */
const NESTED_GROUP_PROPERTIES = {
  person: ["pronouns", "roleTags"],
  community: ["subtype", "categoryTags"],
} as const;

export function namesNestedGroupField(
  input: ApiProfileUpdateInput,
  group: keyof typeof NESTED_GROUP_PROPERTIES,
): boolean {
  const value = (input as Record<string, unknown>)[group];

  if (typeof value !== "object" || value === null) {
    return false;
  }

  return NESTED_GROUP_PROPERTIES[group].some((property) => hasOwn(value as Record<string, unknown>, property));
}

export function submittedEditableFields(input: ApiProfileUpdateInput): ProfileEditableField[] {
  return PROFILE_EDITABLE_FIELDS.filter((field): field is ProfileEditableField => {
    if (field === "outboundLinks" && hasOwn(input, "primaryGroupUrl")) return true;
    if (field === "slug" || !hasOwn(input as Record<string, unknown>, field)) {
      return false;
    }

    // An empty nested group reached the permission check as a submitted field,
    // so the refusal it produced depended on whether that group happened to be
    // withheld -- a withheld one answered with the field-specific message and an
    // editable one fell through to the generic empty-request error. Both are
    // requests that asked for nothing, and they have to answer the same.
    return field === "person" || field === "community" ? namesNestedGroupField(input, field) : true;
  });
}

export function assertSubmittedFieldsEditable(
  profile: Doc<"profiles">,
  input: ApiProfileUpdateInput,
  subject: ProfileEditSubject,
): void {
  requireEditableFields(profile, submittedEditableFields(input), subject);
}

export function requireEditableFields(
  profile: Doc<"profiles">,
  changedFields: ProfileEditableField[],
  subject: ProfileEditSubject,
) {
  for (const field of changedFields) {
    if (!canEditProfileField(subject, profile, field)) {
      // Its own code, because no value the caller could send would be accepted.
      // Reported as a validation failure it reached the API as a 400, telling a
      // client to repair a field that was never the problem, and the generated
      // contract has always classified a non-editable field as 403.
      throw new ConvexError({
        code: "PROFILE_FIELD_FORBIDDEN",
        message:
          subject === "claimed_owner"
            ? `Only a claimed profile owner can update the ${field} field.`
            : `The ${field} field cannot be edited on a profile you do not own.`,
      });
    }
  }
}

/**
 * Who is writing. Everything else about the edit is identical, which is the
 * point: the owner path and the community path share one sanitizer and one
 * field policy, and differ only in which fields each subject may touch and what
 * provenance the links carry.
 */
export type ProfileEditSubject = Extract<
  ProfilePermissionSubject,
  "claimed_owner" | "community_submitter" | "moderator"
>;

const LINK_SOURCE_BY_SUBJECT: Record<ProfileEditSubject, ProfileLinkSource> = {
  // A signed-in person editing somebody else's profile did not author these
  // links, and the public page renders the distinction as a trust signal.
  claimed_owner: "owner_authored",
  community_submitter: "community_submitted",
  moderator: "community_submitted",
};

export function previewProfileUpdate(
  profile: Doc<"profiles">,
  input: ApiProfileUpdateInput,
  subject: ProfileEditSubject,
): Doc<"profiles"> {
  assertSubmittedFieldsEditable(profile, input, subject);
  const { patch } = sanitizeApiProfileUpdateInput(profile, input, subject);
  return { ...profile, ...patch } as Doc<"profiles">;
}

type Edit = {
  profile: Doc<"profiles">;
  input: ApiProfileUpdateInput;
  subject: ProfileEditSubject;
  patch: Record<string, unknown>;
  changedFields: ProfileEditableField[];
  unchangedFields: ProfileEditableField[];
};

function updateName({ profile, input, patch, unchangedFields, changedFields }: Edit) {
  // Grandfathered like the lists. The editor submits the name on every save, and
  // a profile published before `display_name_outside_public_limits` existed can
  // hold one that is too short or too long -- so revalidating it refused a bio or
  // link correction the writer did make, over a name they did not touch. A rename
  // is still validated, so nothing new gets in this way.
  if (hasOwn(input, "displayName") && input.displayName === profile.displayName) {
    unchangedFields.push("displayName");
  } else if (hasOwn(input, "displayName")) {
    const displayName = requireBoundedText(
      input.displayName ?? "",
      "Display name",
      PROFILE_DISPLAY_NAME_MIN_LENGTH,
      PROFILE_DISPLAY_NAME_MAX_LENGTH,
    );

    patch.displayName = displayName;
    patch.sortName = createProfileSortName(displayName);
    addChangedField(changedFields, "displayName");
  }
}

function updateLists({ profile, input, patch, unchangedFields, changedFields }: Edit) {
  if (hasOwn(input, "aliases") && matchesStoredList(input.aliases, profile.aliases)) {
    unchangedFields.push("aliases");
  } else if (hasOwn(input, "aliases")) {
    patch.aliases = sanitizeProfileTextList(input.aliases, "Aliases", {
      maxItems: PROFILE_ALIAS_MAX_COUNT,
      maxLength: PROFILE_ALIAS_MAX_LENGTH,
    });
    addChangedField(changedFields, "aliases");
  }

  if (hasOwn(input, "tags") && matchesStoredList(input.tags, profile.tags)) {
    unchangedFields.push("tags");
  } else if (hasOwn(input, "tags")) {
    patch.tags = sanitizeProfileTextList(input.tags, "Tags", {
      maxItems: PROFILE_TAG_MAX_COUNT,
      maxLength: PROFILE_TAG_MAX_LENGTH,
    });
    addChangedField(changedFields, "tags");
  }
}

const editableText = [
  ["headline", "Headline", PROFILE_HEADLINE_MAX_LENGTH],
  ["bio", "Bio", PROFILE_BIO_MAX_LENGTH],
  ["region", "Region", PROFILE_REGION_MAX_LENGTH],
  ["timezone", "Timezone", PROFILE_TIMEZONE_MAX_LENGTH],
] as const;

function updateText({ profile, input, patch, unchangedFields, changedFields }: Edit) {
  for (const [field, label, limit] of editableText) {
    if (!hasOwn(input, field)) continue;
    if (matchesStoredText(input[field], profile[field])) unchangedFields.push(field);
    else {
      patch[field] = optionalBoundedText(input[field], label, limit);
      addChangedField(changedFields, field);
    }
  }
}

function updateLinks({ profile, input, subject, patch, unchangedFields, changedFields }: Edit) {
  if (hasOwn(input, "outboundLinks") && matchesStoredLinks(input.outboundLinks, profile.outboundLinks)) {
    unchangedFields.push("outboundLinks");
  } else if (hasOwn(input, "outboundLinks")) {
    patch.outboundLinks = preserveLinkSources(profile, input.outboundLinks, LINK_SOURCE_BY_SUBJECT[subject]);
    addChangedField(changedFields, "outboundLinks");
  }
}

function updatePerson({ profile, input, patch, unchangedFields, changedFields }: Edit) {
  if (input.person === undefined) return;
  if (profile.profileType !== "person") {
    throw profileInputError("Person fields cannot be updated for a community profile.");
  }

  const person = { ...profile.person };
  let changed = false;

  // Grandfathered like the top-level scalars: a seeded pronoun string longer
  // than the current cap refused every other correction on the profile until
  // somebody shortened one the writer had not touched.
  if (hasOwn(input.person, "pronouns") && !matchesStoredText(input.person.pronouns, profile.person.pronouns)) {
    const pronouns = optionalBoundedText(input.person.pronouns, "Pronouns", PROFILE_PERSON_PRONOUNS_MAX_LENGTH);

    if (pronouns === undefined) {
      delete person.pronouns;
    } else {
      person.pronouns = pronouns;
    }

    changed = true;
  }

  // Grandfathered the same way the top-level lists are: the editor rebuilds and
  // posts this array on every save, so a profile whose stored roles already
  // exceed a cap could not save a bio, headline or pronoun correction either.
  if (hasOwn(input.person, "roleTags") && !matchesStoredList(input.person.roleTags, profile.person.roleTags)) {
    person.roleTags = sanitizeProfileTextList(input.person.roleTags, "Role tags", {
      maxItems: PROFILE_TAG_MAX_COUNT,
      maxLength: PROFILE_TAG_MAX_LENGTH,
    });
    changed = true;
  }

  if (changed) {
    patch.person = person;
    addChangedField(changedFields, "person");
  } else if (namesNestedGroupField(input, "person")) {
    // Submitted and identical. Recorded so the permission check still sees it:
    // without this, private role tags are guessable the same way private
    // aliases were, by reading success or refusal off the reply.
    //
    // A nested object that names no field is not a submission. `{"person":{}}`
    // recorded here counted toward "at least one editable field" and returned
    // success for a request that asked for nothing, which is the same empty
    // write the top-level check refuses.
    unchangedFields.push("person");
  }
}

function updateCommunity({ profile, input, patch, unchangedFields, changedFields }: Edit) {
  if (input.community === undefined) return;
  if (profile.profileType !== "community") {
    throw profileInputError("Community fields cannot be updated for a person profile.");
  }

  const community = { ...profile.community };
  let changed = false;

  // Grandfathered the same way, for the same reason.
  if (hasOwn(input.community, "subtype") && !matchesStoredText(input.community.subtype, profile.community.subtype)) {
    const subtype = optionalBoundedText(input.community.subtype, "Community subtype", PROFILE_SUBTYPE_MAX_LENGTH);

    if (subtype === undefined) {
      delete community.subtype;
    } else {
      community.subtype = subtype;
    }

    changed = true;
  }

  if (
    hasOwn(input.community, "categoryTags") &&
    !matchesStoredList(input.community.categoryTags, profile.community.categoryTags)
  ) {
    community.categoryTags = sanitizeProfileTextList(input.community.categoryTags, "Category tags", {
      maxItems: PROFILE_TAG_MAX_COUNT,
      maxLength: PROFILE_TAG_MAX_LENGTH,
    });
    changed = true;
  }

  if (changed) {
    patch.community = community;
    addChangedField(changedFields, "community");
  } else if (namesNestedGroupField(input, "community")) {
    unchangedFields.push("community");
  }
}

export function sanitizeApiProfileUpdateInput(
  profile: Doc<"profiles">,
  input: ApiProfileUpdateInput,
  subject: ProfileEditSubject = "claimed_owner",
): SanitizedApiProfileUpdate {
  const patch: Record<string, unknown> = {};
  const changedFields: ProfileEditableField[] = [];
  // Groups the writer sent that turned out to match what is stored. Kept, not
  // just counted, because permission is a question about what was *submitted*.
  //
  // Skipping the permission check for a group that happened to match made this
  // an oracle: a signed-in non-owner could post a guessed alias array at an
  // unclaimed profile whose aliases are private, and read the answer off the
  // response -- an exact guess took the no-op path and succeeded, a wrong guess
  // was refused by name. Neither advances `updatedAt`, so the guesses could run
  // as long as they liked. Private tags and links had the same shape.
  const unchangedFields: ProfileEditableField[] = [];
  const edit = { profile, input, subject, patch, unchangedFields, changedFields };
  updateName(edit);
  updateLists(edit);
  updateText(edit);
  updateLinks(edit);
  updatePerson(edit);
  updateCommunity(edit);

  if (changedFields.length === 0 && unchangedFields.length === 0) {
    throw profileInputError("At least one editable profile field is required.");
  }

  // Permission is checked on everything submitted, including the groups that
  // matched what is stored. A writer sending a field they may not touch is
  // refused whether or not the value happens to match -- otherwise the reply
  // tells them whether their guess was right, and their guess was at the value.
  requireEditableFields(profile, [...changedFields, ...unchangedFields], subject);

  return { changedFields: changedFields.filter((field) => fieldChanged(profile, field, patch)), patch };
}

/**
 * Whether a submitted field differs from what the profile already holds.
 *
 * The editor posts every field group it rendered on every save, so without this
 * a display-name typo fix records "aliases, tags, links, headline, bio, roles
 * updated" -- and a save that changed nothing records a broad update anyway.
 * That history is the record a claiming owner inherits and the operator surface
 * reads back, so it has to say what actually happened.
 *
 * Structural comparison by serialization: these are arrays of strings and small
 * plain objects, and a deep-equality helper for that is more machinery than the
 * job needs.
 */
function fieldChanged(profile: Doc<"profiles">, field: ProfileEditableField, patch: Record<string, unknown>): boolean {
  if (!Object.prototype.hasOwnProperty.call(patch, field)) {
    return false;
  }

  return (
    JSON.stringify(patch[field] ?? null) !==
    JSON.stringify((profile as unknown as Record<string, unknown>)[field] ?? null)
  );
}
