import { claimError } from "./_claimErrors";
import type { Id } from "./_generated/dataModel";
import { userOwnsProfile } from "./_profileOwnership";
import { canReadProfile } from "./_profilePermissions";
import { getProfileBySlug, validateProfileSlug } from "./_profileSlugs";

export async function requireProfileFromSlug(db: Parameters<typeof getProfileBySlug>[0], slug: string) {
  const validation = validateProfileSlug(slug);

  if (!validation.ok) {
    throw claimError("INVALID_PROFILE_SLUG");
  }

  const profile = await getProfileBySlug(db, validation.slug);

  if (profile === null) {
    throw claimError("PROFILE_NOT_FOUND");
  }

  return profile;
}

/**
 * Resolve a slug for an owner-only mutation, refusing in a way that says
 * nothing about listings the public cannot see.
 *
 * `NOT_PROFILE_OWNER` for a hidden slug and `PROFILE_NOT_FOUND` for an unused
 * one told a prober that a draft, opted-out, or suppressed listing exists. A
 * publicly readable profile is different: its existence is not a secret, so a
 * non-owner still gets the accurate `NOT_PROFILE_OWNER` there.
 */
export async function requireOwnedProfileFromSlug(
  db: Parameters<typeof getProfileBySlug>[0],
  slug: string,
  userId: Id<"users">,
) {
  const profile = await requireProfileFromSlug(db, slug);

  if (!(await userOwnsProfile(db, profile._id, userId))) {
    throw claimError(canReadProfile("public", profile) ? "NOT_PROFILE_OWNER" : "PROFILE_NOT_FOUND");
  }

  return profile;
}
