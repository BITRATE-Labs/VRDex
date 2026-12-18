import type { AuthSubject } from "./_communityAuthority";
import type { Doc, Id } from "./_generated/dataModel";
import type { DatabaseReader } from "./_generated/server";
import { profileLinkInputValidator } from "./_profileLinks";
import { userOwnsProfile } from "./_profileOwnership";
import { canReadProfile } from "./_profilePermissions";
import { ConvexError, v } from "convex/values";

export const profileType = v.union(v.literal("person"), v.literal("community"));

export const PROFILE_LOOKUP_RESULT_LIMIT = 12;

export const nullableString = v.union(v.string(), v.null());

export const profileLinkArgs = {
  primaryGroupUrl: v.optional(nullableString),
  outboundLinks: v.optional(v.array(profileLinkInputValidator)),
};

export const apiProfileUpdateArgs = {
  displayName: v.optional(v.string()),
  aliases: v.optional(v.array(v.string())),
  tags: v.optional(v.array(v.string())),
  headline: v.optional(nullableString),
  bio: v.optional(nullableString),
  region: v.optional(nullableString),
  timezone: v.optional(nullableString),
  person: v.optional(
    v.object({
      pronouns: v.optional(nullableString),
      roleTags: v.optional(v.array(v.string())),
    }),
  ),
  community: v.optional(
    v.object({
      subtype: v.optional(nullableString),
      categoryTags: v.optional(v.array(v.string())),
    }),
  ),
  ...profileLinkArgs,
  // No `expectedUpdatedAt` here. Every update mutation declares its own as
  // `v.number()`, so the guard is enforced by the validator rather than by a
  // branch a caller can route around by omitting the field.
};

export function boundedLimit(value: number | undefined, fallback: number, max: number): number {
  return Math.max(1, Math.min(value ?? fallback, max));
}

export function toApiOwnedProfileSummary(profile: Doc<"profiles">) {
  return {
    id: profile._id,
    slug: profile.slug,
    profileType: profile.profileType,
    displayName: profile.displayName,
    headline: profile.headline,
    claimState: profile.claimState,
    publicationState: profile.publicationState,
    publicSurfacingState: profile.publicSurfacingState,
    creationSource: profile.creationSource,
    claimedAt: profile.claimedAt,
    publishedAt: profile.publishedAt,
    updatedAt: profile.updatedAt,
    // The replace-not-merge fields, so an owner reading their own profile can
    // send one back without destroying the rest of it. An agent adding a link
    // to a profile it could not read would otherwise post a one-element array.
    //
    // No visibility filtering here, unlike `toPublicProfile`: this answers only
    // to the owner, over a route that already required `profile:read`, and a
    // field they hid from the public page is still a field they are editing.
    aliases: profile.aliases,
    tags: profile.tags,
    // `source` dropped rather than echoed. The server assigns it from who is
    // writing, and returning it would invite a client to send it back.
    primaryGroupUrl: profile.primaryGroupReference?.url,
    outboundLinks: (profile.outboundLinks ?? []).map((link) => ({
      type: link.type,
      url: link.url,
      ...(link.label === undefined ? {} : { label: link.label }),
      ...(link.labelMode === undefined ? {} : { labelMode: link.labelMode }),
      ...(link.handle === undefined ? {} : { handle: link.handle }),
      ...(link.presentation === undefined ? {} : { presentation: link.presentation }),
    })),
    // Narrowed on `profileType`: the document is a union and only one half of
    // it carries each of these.
    ...(profile.profileType === "person" && profile.person !== undefined ? { person: profile.person } : {}),
    ...(profile.profileType === "community" && profile.community !== undefined ? { community: profile.community } : {}),
  };
}

export function toApiProfileWriteResponse(profile: Doc<"profiles">) {
  return {
    profileId: profile._id,
    slug: profile.slug,
    profileType: profile.profileType,
    // Root-level, per #264. The `/p/` and `/c/` prefixes this branch was written
    // against are gone.
    profilePath: `/${profile.slug}`,
    // Computed here rather than by each caller, so no write path can report a
    // public path it did not check is actually readable.
    publiclyViewable: canReadProfile("public", profile),
  };
}

export function apiOwnerAuthSubject(userId: Doc<"users">["_id"]): AuthSubject {
  return {
    tokenIdentifier: `api:${userId}`,
    issuer: "vrdex:api",
    subject: String(userId),
    displayName: "API user",
  };
}

/**
 * Refusals a hosted MCP tool should relay rather than flatten.
 *
 * The event write tools collapse every failure into one denial, which is right
 * when the cause is ownership of something the caller cannot see. It is wrong
 * for profiles, where most refusals name something the agent can act on -- a
 * headline over its length, a `discord` link pointing at the wrong host, a
 * profile that is claimed, an identity that asked not to be listed. Flattening
 * those turns a fixable request into a retry loop.
 */
const RELAYED_PROFILE_WRITE_ERROR_CODES = new Set([
  "IDENTITY_SUPPRESSED",
  "PROFILE_CHANGED",
  "PROFILE_NOT_FOUND",
  "PROFILE_FIELD_FORBIDDEN",
  "PROFILE_CONTRIBUTE_SCOPE_REQUIRED",
  "INVALID_PROFILE_LINK",
  "PROFILE_CLAIMED",
  "PROFILE_INPUT_INVALID",
]);

export function asMcpProfileWriteError(error: unknown) {
  return error instanceof ConvexError &&
    typeof error.data?.code === "string" &&
    RELAYED_PROFILE_WRITE_ERROR_CODES.has(error.data.code)
    ? error
    : new ConvexError({ code: "MCP_WRITE_DENIED" });
}

/**
 * The subject an editor acts as on this profile, plus the two refusals that
 * come before any per-field check.
 *
 * Shared by the browser, API-token and hosted-MCP paths so they cannot drift.
 * The API path used to require ownership outright, which made the community
 * correction the browser already allows invisible to anyone driving VRDex from a
 * tool -- and unclaimed profiles are most of them, so that was most of the
 * value. One helper, because a permission rule copied into three callers is a
 * rule that will be fixed in one of them.
 */
export async function resolveProfileEditSubject(
  db: DatabaseReader,
  profile: Doc<"profiles">,
  userId: Id<"users">,
  /**
   * Whether the calling credential may act as a community contributor.
   *
   * Undefined for the browser, where the signed-in user is acting directly and
   * there is no delegation to bound. A credential passes what it was actually
   * granted: a token or OAuth session holding only `profile:write` was issued
   * against a consent screen reading "Edit your profiles", and letting it
   * correct strangers' profiles would widen a grant its user never made.
   */
  contributeGranted?: boolean,
  adminMode = false,
) {
  const owns = await userOwnsProfile(db, profile._id, userId);
  const editSubject =
    adminMode && !owns ? ("moderator" as const) : owns ? ("claimed_owner" as const) : ("community_submitter" as const);

  // Readability first, and only then the claimed-profile message. The other
  // order tells anyone who guesses the slug of a draft or opted-out claimed
  // profile that it exists and is claimed -- a distinction the generic
  // not-found is there to withhold from someone who cannot read it at all.
  //
  // The scope refusal below is under the same rule and for the same reason: a
  // credential without the contribution grant that guessed a hidden slug would
  // otherwise get a distinct 403 where an unknown slug gets 404, and learn the
  // profile exists from the difference.
  if (!canReadProfile(editSubject, profile)) {
    throw new ConvexError({ code: "PROFILE_NOT_FOUND", message: "Profile was not found." });
  }

  // Ahead of the per-field checks, so a claimed profile gives the reason
  // rather than a field name the editor cannot act on.
  if (!adminMode && !owns && profile.claimState !== "unclaimed") {
    throw new ConvexError({
      code: "PROFILE_CLAIMED",
      message: "This profile has been claimed, so only its owner can edit it.",
    });
  }

  // Last of the three, and after the claimed check on purpose. Claim state is
  // already public, so leading with it is both safe and accurate: telling a
  // caller to go get `profile:contribute` for a profile they still could not
  // write would send them after a grant that would not help.
  if (!owns && contributeGranted === false) {
    throw new ConvexError({
      code: "PROFILE_CONTRIBUTE_SCOPE_REQUIRED",
      message: "Editing a profile you do not own requires the profile:contribute scope.",
    });
  }

  return { owns, editSubject };
}

/**
 * Refuse a write pinned to a revision the profile has already moved past.
 *
 * `outboundLinks` replaces the whole list rather than merging into it, so two
 * contributors correcting the same unclaimed profile from a tool were silently
 * dropping each other's links -- the second read, the first wrote, the second
 * wrote its own list over the top.
 *
 * Call it after the permission checks and before the per-field ones. A caller
 * who lost the race should be told to re-read, not told which of their fields
 * was unacceptable against a version they were not looking at.
 *
 * Required of every update, with no ownership exemption. Owning a profile does
 * not mean being its only writer: the same person can have the browser form
 * open and an agent editing through a tool, and the agent replacing a stale
 * link list deletes what they just added in the other window. The argument is
 * required by the validators rather than checked for here, so a caller cannot
 * decline the guard by leaving it out -- which is the whole reason the browser
 * mutation has always demanded one.
 */
export function assertProfileRevision(profile: Doc<"profiles">, expectedUpdatedAt: number) {
  if (expectedUpdatedAt !== profile.updatedAt) {
    throw new ConvexError({
      code: "PROFILE_CHANGED",
      message: "This profile changed while you were editing it. Reload to see the current version.",
    });
  }
}

const profileAssetPlacement = v.union(
  v.literal("profile_image"),
  v.literal("banner"),
  v.literal("primary_logo"),
  v.literal("additional_logo"),
);

export const profileAssetUploadInput = v.object({
  intentId: v.id("profileAssetUploadIntents"),
  uploadToken: v.string(),
  label: v.optional(v.string()),
  caption: v.optional(v.string()),
  placements: v.array(profileAssetPlacement),
  position: v.optional(v.number()),
});
