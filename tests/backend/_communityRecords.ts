import type { Id } from "../../convex/_generated/dataModel";

export function publishedCommunity(slug: string, displayName: string, sortName: string, updatedAt: number) {
  return {
    slug, displayName, sortName,
    aliases: [],
    tags: [],
    claimState: "claimed_verified" as const,
    publicationState: "published" as const,
    publicSurfacingState: "public" as const,
    creationSource: "self" as const,
    updatedAt,
    profileType: "community" as const,
    community: { categoryTags: [] },
  };
}

export function activeOwner(profileId: Id<"profiles">, userId: Id<"users">, now: number) {
  return {
    profileId, userId, roleKey: "owner" as const, state: "active" as const,
    grantedAt: now, updatedAt: now,
  };
}

export function privateMetrics() {
  return {
    currentPopulation: false,
    populationHistory: false,
    groupMemberCount: false,
    groupMemberGrowth: false,
    eventRecaps: false,
  };
}

export function primaryLogo(profileId: Id<"profiles">, assetId: Id<"profileAssets">, updatedAt: number) {
  return {
    profileId,
    assetId,
    placement: "primary_logo" as const,
    position: 0,
    state: "active" as const,
    updatedAt,
  };
}
