import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { claimAnalyticsContext, enqueueClaimAnalyticsEvent } from "./_claimAnalytics";
import { createProfileSearchDocument, upsertSearchDocument } from "./_searchDocuments";

export function guildClaimFields(profile: Doc<"profiles">, userId: Id<"users">) {
  return {
    profileId: profile._id,
    profileSlug: profile.slug,
    profileType: "community" as const,
    requestedDisplayName: profile.displayName,
    userId,
    method: "discord_community_admin" as const,
  };
}

export async function resolvedDiscordClaim(
  ctx: MutationCtx,
  profile: Doc<"profiles">,
  claimRequestId: Id<"profileClaimRequests">,
  analytics: ReturnType<typeof claimAnalyticsContext>,
  verified: boolean,
  now: number,
) {
  const updatedProfile = await ctx.db.get(profile._id);

  if (updatedProfile !== null) {
    await upsertSearchDocument(ctx.db, createProfileSearchDocument(updatedProfile));
  }

  await enqueueClaimAnalyticsEvent(ctx, analytics, {
    event: "claim_resolved",
    profileType: profile.profileType,
    method: "discord",
    outcome: verified ? "claimed_verified" : "claimed_unverified",
    connectionOnly: false,
    timeToResolutionBucket: "under_1m",
    occurredAt: now,
  });

  return {
    claimRequestId,
    profileId: profile._id,
    claimState: updatedProfile?.claimState ?? profile.claimState,
    profilePath: `/${profile.slug}`,
  };
}
