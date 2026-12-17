import { convexTest } from "convex-test";

import { api, internal } from "../../convex/_generated/api";
import { schema } from "./_convexTestSchema";
import { claimAnalyticsModules } from "./_claimAnalyticsModules";

import type { Id } from "../../convex/_generated/dataModel";
import type { DatabaseReader, MutationCtx } from "../../convex/_generated/server";
import { recordExternalControlProof } from "../../convex/_externalControl";
import { newClerkUserId, webSessionIdentity } from "./_clerkTestIdentity";
import { activeOwner } from "./_communityRecords";

process.env.POSTHOG_DEPLOYMENT_CATEGORY = "staging";

export const modules = {
  "../../convex/_generated/api.ts": () => import("../../convex/_generated/api"),
  "../../convex/profileConnections.ts": () => import("../../convex/profileConnections"),
  ...claimAnalyticsModules,
  "../../convex/discordVerification.ts": () => import("../../convex/discordVerification"),
  "../../convex/vrclinkingCredentials.ts": () => import("../../convex/vrclinkingCredentials"),
};
export { schema };

export function activeProofsForUser(db: DatabaseReader, userId: Id<"users">) {
  return db.query("externalControlProofs")
    .withIndex("by_userId_state", (q) => q.eq("userId", userId).eq("state", "active"))
    .collect();
}

/**
 * Reserve a generation and apply a reconciliation with it, as the OAuth action
 * does. Ordering tests call the two mutations directly instead, so they can
 * choose which generation arrives when.
 */
export async function recordGuilds(
  asUser: { mutation: (fn: never, args: never) => Promise<unknown> },
  discordUserId: string,
  guilds: { id: string; name?: string; controlLevel: "manager" | "administrator" | "owner" }[],
) {
  const { generation } = (await asUser.mutation(
    internal.discordVerification.reserveGuildVerificationGeneration as never,
    { discordUserId } as never,
  )) as { generation: number };

  return (await asUser.mutation(internal.discordVerification.recordGuildControlProofs as never, {
    discordUserId,
    generation,
    guilds,
  } as never)) as { recorded: number; revoked: number; superseded: boolean };
}

export async function seedCommunity({ db }: Pick<MutationCtx, "db">, slug: string, now: number) {
  return db.insert("profiles", {
    profileType: "community",
    slug,
    displayName: slug,
    sortName: slug,
    aliases: [],
    tags: [],
    claimState: "unclaimed",
    publicationState: "published",
    publicSurfacingState: "public",
    creationSource: "concierge",
    community: { categoryTags: [] },
    updatedAt: now,
  });
}

export async function seedDiscordControl(
  t: ReturnType<typeof convexTest>,
  userId: Id<"users">,
  guildId: string,
  now: number,
  controlLevel: "owner" | "administrator",
) {
  await t.run(async (ctx) => {
    await recordExternalControlProof(ctx.db, {
      userId,
      assetType: "discord_guild",
      assetExternalId: guildId,
      controlLevel,
      evidenceSource: "discord_oauth",
      now,
    });
  });
}

export async function seedOwnedCommunity(t: ReturnType<typeof convexTest>, slug: string, now: number) {
  return await t.run(async (ctx) => {
    const clerkUserId = newClerkUserId();
    const userId = await ctx.db.insert("users", {
      clerkUserId: clerkUserId,
      email: `${slug}@example.test`,
      emailVerificationTime: now,
    });
    const profileId = await seedCommunity(ctx, slug, now);
    await ctx.db.insert("profileOwners", activeOwner(profileId, userId, now));

    return {
      userId,
      identity: await webSessionIdentity(ctx, userId),
    };
  });
}

/**
 * The route's sequence, as the backend sees it: reserve a row, then activate
 * it once the key is in the store. Tests that only need a live delegation use
 * this rather than repeating both calls.
 */
export async function delegateCredential(
  t: ReturnType<typeof convexTest>,
  identity: Parameters<ReturnType<typeof convexTest>["withIdentity"]>[0],
  profileSlug: string,
  guildId: string,
) {
  const reserved = await t
    .withIdentity(identity)
    .mutation(api.vrclinkingCredentials.reserveCredential, { profileSlug, guildId });

  await t
    .withIdentity(identity)
    .mutation(api.vrclinkingCredentials.activateCredential, {
      profileSlug,
      credentialId: reserved.credentialId,
    });

  return reserved;
}
