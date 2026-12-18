import { loadEventsWithFixtureCapacity } from "./_eventCapacityFixture";
import { bindVrcdnTestAccount } from "./_eventOutputAccountFixture";

import { convexTest } from "convex-test";
import { schema } from "./_convexTestSchema";

import { newClerkUserId } from "./_clerkTestIdentity";
import { activeOwner, publishedCommunity } from "./_communityRecords";

export const modules = {
  "../../convex/_generated/api.ts": () => import("../../convex/_generated/api"),
  "../../convex/events.ts": loadEventsWithFixtureCapacity,
  "../../convex/communityTelemetry.ts": () => import("../../convex/communityTelemetry"),
  "../../convex/profileAssets.ts": () => import("../../convex/profileAssets"),
  "../../convex/search.ts": () => import("../../convex/search"),
};
export { schema };
export const NOW = Date.parse("2026-07-24T12:00:00.000Z");

export async function seedOwnedCommunity(
  t: ReturnType<typeof convexTest>,
  { bindOutputAccount = true } = {},
) {
  return t.run(async (ctx) => {
    const clerkUserId = newClerkUserId();
    const userId = await ctx.db.insert("users", {
      clerkUserId: clerkUserId,
      name: "Community Owner",
      email: "owner@example.com",
      emailVerificationTime: NOW,
    });
    const profileId = await ctx.db.insert("profiles", publishedCommunity("faceless", "The Faceless", "the faceless", NOW));
    if (bindOutputAccount) bindVrcdnTestAccount(profileId, "vrcdn/main");
    await ctx.db.insert("profileOwners", activeOwner(profileId, userId, NOW));

    return {
      profileId,
      userId,
      identity: {
        subject: clerkUserId, emailVerified: true,
        issuer: "test",
        tokenIdentifier: `test|${userId}`,
      },
    };
  });
}

export function optedOutCommunity(slug: string, displayName: string, sortName: string) {
  return {
    profileType: "community" as const,
    slug,
    displayName,
    sortName,
    aliases: [],
    tags: [],
    claimState: "unclaimed" as const,
    publicationState: "published" as const,
    publicSurfacingState: "opted_out" as const,
    creationSource: "community" as const,
    community: { categoryTags: [] },
    updatedAt: NOW,
  };
}

export function publishedWorld(slug: string, displayName: string) {
  return {
    slug,
    displayName,
    sortName: displayName.toLowerCase(),
    tags: [],
    visibilityStatus: "public" as const,
    platformCompatibility: [],
    media: [],
    creatorAttributions: [],
    outboundLinks: [],
    publicationState: "published" as const,
    creationSource: "community" as const,
    updatedAt: NOW,
  };
}
