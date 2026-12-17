import type { Id } from "../../convex/_generated/dataModel";

export function unclaimedPerson(slug: string, displayName: string, now = 1) {
  return {
    profileType: "person" as const,
    slug,
    displayName,
    sortName: displayName.toLowerCase(),
    aliases: [],
    tags: [],
    claimState: "unclaimed" as const,
    publicationState: "published" as const,
    publicSurfacingState: "public" as const,
    creationSource: "concierge" as const,
    person: { roleTags: [] },
    updatedAt: now,
  };
}

export function unclaimedCommunityDj(slug: string, displayName: string, now: number) {
  return {
    ...unclaimedPerson(slug, displayName, now),
    creationSource: "community" as const,
    person: { roleTags: ["DJ"] },
  };
}

export function pendingUserProof(
  profileId: Id<"profiles">,
  userId: Id<"users">,
  input: { targetExternalId: string; proofCode: string; createdAt: number; expiresAt: number },
) {
  return {
    profileId,
    userId,
    method: "vrchat_user_proof" as const,
    targetType: "vrchat_user" as const,
    targetExternalId: input.targetExternalId,
    proofCode: input.proofCode,
    state: "pending" as const,
    createdAt: input.createdAt,
    updatedAt: input.createdAt,
    expiresAt: input.expiresAt,
  };
}

export function matchingOwners(
  owners: Array<Record<string, unknown>>,
  equalities: Record<string, unknown>,
  limit: number,
) {
  return owners
    .filter((owner) => Object.entries(equalities).every(([field, value]) => owner[field] === value))
    .slice(0, limit);
}

export function borderedAvatar() {
  return {
    borderEnabled: true,
    borderColor: "#67e8f9",
    borderWidthPx: 4,
    borderSoftnessPx: 12,
    radiusPercent: 18,
  };
}
