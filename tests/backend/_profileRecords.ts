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
