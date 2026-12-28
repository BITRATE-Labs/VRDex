import { guildClaimFields, resolvedDiscordClaim } from "./profileClaims.guild";
import { analyticsChoice } from "./_analyticsPreference";
import { boundedFetch } from "./_boundedFetch";
import {
  claimAnalyticsContext,
  claimAnalyticsEntrySource,
  enqueueClaimAnalyticsEvent,
  enqueueRequestResolution,
} from "./_claimAnalytics";
import { claimError } from "./_claimErrors";
import { requireVerifiedActiveBrowserSession } from "./_claimSession";
import { getActiveProfileLinks, linkProfileToAsset, recordExternalControlProof } from "./_externalControl";
import type { Doc } from "./_generated/dataModel";
import { internalMutation, mutation, type MutationCtx } from "./_generated/server";
import { createClaimedDiscordProfileForUser } from "./_profileClaimCreation";
import { queueProfileLinkDestinations } from "./_profileLinkDestinationCache";
import { approveProfileClaimForUser, getActiveProfileOwner } from "./_profileOwnership";
import { canReadProfile } from "./_profilePermissions";
import { createProfileSearchDocument, upsertSearchDocument } from "./_searchDocuments";
import { requireSecureOutboundUrl } from "./_secureUrl";
import {
  DISCORD_ADMINISTRATOR_PERMISSION,
  DISCORD_GUILD_ID_PATTERN,
  claimedCommunityProfileArgs,
  claimedPersonProfileArgs,
  getClaimableProfileBySlug,
  optionalEnv,
  requireLinkedDiscordAccount,
  requireNoSuitableMatchConfirmed,
  requiredEnv,
  type DiscordGuild,
  type DiscordGuildMember,
  type DiscordRole,
} from "./profileClaims.policy";
import { v, type ObjectType } from "convex/values";

type DiscordAdapterConfiguration = {
  baseUrl: string;
  botToken: string;
};

export function discordAdapterConfiguration(): DiscordAdapterConfiguration {
  return {
    baseUrl: requireSecureOutboundUrl(
      optionalEnv("DISCORD_API_BASE_URL") ?? "https://discord.com/api/v10",
      "discord_api_url",
    ),
    botToken: requiredEnv("DISCORD_BOT_TOKEN"),
  };
}

async function fetchDiscordJson<T>(configuration: DiscordAdapterConfiguration, path: string): Promise<T> {
  const response = await boundedFetch(`${configuration.baseUrl}${path}`, {
    headers: {
      authorization: `Bot ${configuration.botToken}`,
    },
  });

  if (!response.ok) {
    throw claimError("ADAPTER_UNAVAILABLE", `discord_${response.status}`);
  }

  return response.body as T;
}

export async function verifyDiscordAdministratorPermission(
  configuration: DiscordAdapterConfiguration,
  discordGuildId: string,
  discordUserId: string,
) {
  const [guild, member, roles] = await Promise.all([
    fetchDiscordJson<DiscordGuild>(configuration, `/guilds/${encodeURIComponent(discordGuildId)}`),
    fetchDiscordJson<DiscordGuildMember>(
      configuration,
      `/guilds/${encodeURIComponent(discordGuildId)}/members/${encodeURIComponent(discordUserId)}`,
    ),
    fetchDiscordJson<DiscordRole[]>(configuration, `/guilds/${encodeURIComponent(discordGuildId)}/roles`),
  ]);

  // The provider's own name for the guild. The claim request carries a caller-
  // supplied label, which must never reach a durable proof or link: an admin of
  // a real server could otherwise present it under a misleading name.
  const guildName = typeof guild.name === "string" && guild.name.length > 0 ? guild.name : undefined;

  if (guild.owner_id === discordUserId) {
    return {
      verified: true,
      guildName,
      evidenceSummary: `Discord user ${discordUserId} owns guild ${guild.name ?? discordGuildId}.`,
    };
  }

  const roleIds = new Set([discordGuildId, ...(member.roles ?? [])]);
  const permissions = roles
    .filter((role) => roleIds.has(role.id))
    .reduce((combined, role) => combined | BigInt(role.permissions), BigInt(0));
  const verified = (permissions & DISCORD_ADMINISTRATOR_PERMISSION) !== BigInt(0);

  return {
    verified,
    guildName,
    evidenceSummary: verified
      ? `Discord user ${discordUserId} has Administrator permission in guild ${guild.name ?? discordGuildId}.`
      : `Discord user ${discordUserId} does not have Administrator permission in guild ${guild.name ?? discordGuildId}.`,
  };
}

export const claimExistingPersonWithDiscord = mutation({
  args: {
    profileSlug: v.string(),
    analyticsJourneyId: v.optional(v.string()),
    analyticsEntrySource: v.optional(claimAnalyticsEntrySource),
    analyticsBrowserRestriction: v.optional(analyticsChoice),
  },
  handler: async (ctx, args) => {
    const { subject, user } = await requireVerifiedActiveBrowserSession(ctx);
    const [{ profile, activeOwner }, discordAccount] = await Promise.all([
      getClaimableProfileBySlug(ctx.db, args.profileSlug, "person", user._id),
      requireLinkedDiscordAccount(ctx, user._id),
    ]);

    if (activeOwner !== null && activeOwner.userId !== user._id) {
      throw claimError("PROFILE_ALREADY_OWNED");
    }

    if (activeOwner !== null) {
      return {
        profileId: profile._id,
        claimState: profile.claimState,
        profilePath: `/${profile.slug}`,
        state: "already_owned" as const,
      };
    }

    const now = Date.now();
    const analytics = claimAnalyticsContext(
      args.analyticsJourneyId,
      args.analyticsEntrySource,
      args.analyticsBrowserRestriction,
    );
    const claimRequestId = await ctx.db.insert("profileClaimRequests", {
      profileId: profile._id,
      profileSlug: profile.slug,
      profileType: "person",
      requestedDisplayName: profile.displayName,
      userId: user._id,
      method: "discord_person",
      state: "approved",
      evidenceSource: "discord_api",
      evidenceSummary: `Linked Discord account ${discordAccount.providerAccountId} claimed person profile.`,
      createdAt: now,
      updatedAt: now,
      verifiedAt: now,
      reviewedAt: now,
      analyticsJourneyId: analytics.journeyId,
      analyticsEntrySource: analytics.entrySource,
    });

    await enqueueClaimAnalyticsEvent(ctx, analytics, {
      event: "claim_attempt_created",
      profileType: "person",
      method: "discord",
      occurredAt: now,
    });

    await approveProfileClaimForUser(ctx.db, {
      profile,
      profileId: profile._id,
      userId: user._id,
      grantedByClaimRequestId: claimRequestId,
      verified: false,
      now,
      actor: subject,
      note: "Discord person claim grants owner control without stronger profile verification.",
    });

    return resolvedDiscordClaim(ctx, profile, claimRequestId, analytics, false, now);
  },
});

async function createWithDiscord(
  ctx: MutationCtx,
  noSuitableMatchConfirmed: boolean,
  input: Parameters<typeof createClaimedDiscordProfileForUser>[1]["input"],
) {
  requireNoSuitableMatchConfirmed(noSuitableMatchConfirmed);
  const { subject, user } = await requireVerifiedActiveBrowserSession(ctx);
  const discordAccount = await requireLinkedDiscordAccount(ctx, user._id);

  const result = await createClaimedDiscordProfileForUser(ctx.db, {
    userId: user._id,
    discordProviderAccountId: discordAccount.providerAccountId,
    input,
    now: Date.now(),
    actor: subject,
  });
  const profile = await ctx.db.get(result.profileId);
  if (profile) await queueProfileLinkDestinations(ctx, profile, Date.now());
  return result;
}

export const createClaimedDiscordPersonProfile = mutation({
  args: claimedPersonProfileArgs,
  handler: (ctx, args) =>
    createWithDiscord(ctx, args.noSuitableMatchConfirmed, {
      profileType: "person",
      displayName: args.displayName,
      aliases: args.aliases,
      tags: args.tags,
      person: args.person,
    }),
});

export const createClaimedDiscordCommunityProfile = mutation({
  args: claimedCommunityProfileArgs,
  handler: (ctx, args) =>
    createWithDiscord(ctx, args.noSuitableMatchConfirmed, {
      profileType: "community",
      displayName: args.displayName,
      aliases: args.aliases,
      tags: args.tags,
      community: args.community,
    }),
});

/**
 * Opens a pending Discord Administrator check for `verifyDiscordCommunityAdminClaim`
 * to resolve through the bot token.
 *
 * The claim UI now proves guild control during the OAuth round-trip and claims
 * in one step, so nothing calls this today. It is kept deliberately: it and its
 * verifier are the bot-token path, which the deferred discord-gateway work
 * builds on for ongoing re-validation, and the claim journey still resumes any
 * pending request this created.
 */
export const requestCommunityDiscordAdminClaim = mutation({
  args: {
    profileSlug: v.string(),
    discordGuildId: v.string(),
    discordGuildName: v.optional(v.string()),
    analyticsJourneyId: v.optional(v.string()),
    analyticsEntrySource: v.optional(claimAnalyticsEntrySource),
    analyticsBrowserRestriction: v.optional(analyticsChoice),
  },
  handler: async (ctx, args) => {
    const { user } = await requireVerifiedActiveBrowserSession(ctx);
    const [{ profile, activeOwner }, discordAccount] = await Promise.all([
      getClaimableProfileBySlug(ctx.db, args.profileSlug, "community", user._id),
      requireLinkedDiscordAccount(ctx, user._id),
    ]);
    const discordGuildId = args.discordGuildId.trim();
    if (!DISCORD_GUILD_ID_PATTERN.test(discordGuildId)) {
      throw claimError("INVALID_DISCORD_GUILD_ID");
    }

    if (activeOwner !== null && activeOwner.userId !== user._id) {
      throw claimError("PROFILE_ALREADY_OWNED");
    }

    if (activeOwner !== null) {
      return {
        profileId: profile._id,
        profilePath: `/${profile.slug}`,
        state: "already_owned" as const,
      };
    }

    const now = Date.now();
    const analytics = claimAnalyticsContext(
      args.analyticsJourneyId,
      args.analyticsEntrySource,
      args.analyticsBrowserRestriction,
    );
    const existingRequest = await ctx.db
      .query("profileClaimRequests")
      .withIndex("by_profileId_userId_state_updatedAt", (q) =>
        q.eq("profileId", profile._id).eq("userId", user._id).eq("state", "pending"),
      )
      .filter((q) =>
        q.and(q.eq(q.field("method"), "discord_community_admin"), q.eq(q.field("discordGuildId"), discordGuildId)),
      )
      .order("desc")
      .first();

    if (existingRequest) {
      if (existingRequest.analyticsJourneyId === undefined) {
        await ctx.db.patch(existingRequest._id, {
          analyticsJourneyId: analytics.journeyId,
          analyticsEntrySource: analytics.entrySource,
          updatedAt: now,
        });
        await enqueueClaimAnalyticsEvent(ctx, analytics, {
          event: "claim_attempt_created",
          profileType: "community",
          method: "discord",
          occurredAt: existingRequest.createdAt,
        });
      }
      return {
        claimRequestId: existingRequest._id,
        profileId: profile._id,
        profilePath: `/${profile.slug}`,
        state: "pending_admin_verification" as const,
      };
    }

    const claimRequestId = await ctx.db.insert("profileClaimRequests", {
      ...guildClaimFields(profile, user._id),
      state: "pending",
      discordGuildId,
      ...(args.discordGuildName?.trim() ? { discordGuildName: args.discordGuildName.trim() } : {}),
      evidenceSource: "discord_api",
      evidenceSummary: `Linked Discord account ${discordAccount.providerAccountId} requested Administrator verification.`,
      createdAt: now,
      updatedAt: now,
      analyticsJourneyId: analytics.journeyId,
      analyticsEntrySource: analytics.entrySource,
    });

    await enqueueClaimAnalyticsEvent(ctx, analytics, {
      event: "claim_attempt_created",
      profileType: "community",
      method: "discord",
      occurredAt: now,
    });

    return {
      claimRequestId,
      profileId: profile._id,
      profilePath: `/${profile.slug}`,
      state: "pending_admin_verification" as const,
    };
  },
});

const discordApprovalArgs = {
  claimRequestId: v.id("profileClaimRequests"),
  evidenceSummary: v.string(),
  discordUserId: v.string(),
  guildName: v.optional(v.string()),
};
export const recordDiscordCommunityAdminApproval = internalMutation({
  args: discordApprovalArgs,
  handler: async (ctx, args) => {
    const { profile, claimRequest } = await pendingDiscordClaim(ctx, args.claimRequestId);

    const now = Date.now();

    // Same recheck the VRChat proof path does, and needed more here: these
    // requests never expire, so a claimant can sit on one until after
    // moderation has made the listing draft, opted out, or suppressed and then
    // verify. The check at request time cannot speak for a decision taken
    // after it.
    const currentOwner = await getActiveProfileOwner(ctx.db, profile._id);

    if (currentOwner?.userId !== claimRequest.userId && !canReadProfile("public", profile)) {
      await ctx.db.patch(claimRequest._id, {
        state: "rejected",
        evidenceSummary: "The listing stopped being claimable before this request was verified.",
        reviewedAt: now,
        updatedAt: now,
      });
      await enqueueRequestResolution(ctx, claimRequest, "not_claimable", now);

      // Returned, not thrown. A throw rolls this mutation back, taking the
      // patch with it, so the request would stay pending and every retry would
      // repeat the Discord calls to reach the same dead end.
      return { state: "rejected" as const, reason: "not_claimable" as const };
    }

    // Another claimant won while this request was out at Discord. Letting
    // `approveProfileClaimForUser` throw rolled the whole mutation back, so the
    // request stayed pending and every retry repeated the provider calls to
    // fail on the same conflict. Settle it here instead, as the proof path
    // does.
    if (currentOwner !== null && currentOwner.userId !== claimRequest.userId) {
      await ctx.db.patch(claimRequest._id, {
        state: "rejected",
        evidenceSummary: "Another claimant took ownership before this request was verified.",
        reviewedAt: now,
        updatedAt: now,
      });
      await enqueueRequestResolution(ctx, claimRequest, "conflict", now);

      // Same reason as above: throwing would roll the rejection back.
      return { state: "rejected" as const, reason: "already_owned" as const };
    }

    // Same rule as the OAuth path: Administrator in a server the claimant named
    // proves they run that server, not that the server is this listing's. Read
    // before the link below is written, and only associations somebody else put
    // on record count — otherwise the claim corroborates itself on the retry.
    const guildBacksThisProfile =
      claimRequest.discordGuildId !== undefined &&
      (await getActiveProfileLinks(ctx.db, profile._id, "discord_guild")).some(
        (link) =>
          link.assetExternalId === claimRequest.discordGuildId &&
          link.provenance !== "directory_reference" &&
          link.linkedByUserId !== claimRequest.userId,
      );

    await ctx.db.patch(claimRequest._id, {
      state: "approved",
      evidenceSummary: args.evidenceSummary,
      verifiedAt: now,
      reviewedAt: now,
      updatedAt: now,
    });
    await approveProfileClaimForUser(ctx.db, {
      profile,
      profileId: profile._id,
      userId: claimRequest.userId,
      grantedByClaimRequestId: claimRequest._id,
      verified: guildBacksThisProfile,
      now,
      note: guildBacksThisProfile
        ? "Discord Administrator permission verified by the Discord claim adapter for a server already backing this profile."
        : "Discord Administrator permission verified by the Discord claim adapter. The server did not already back this profile, so ownership is unverified.",
    });

    await linkApprovedGuild(ctx, claimRequest, profile, args, now);

    const updatedProfile = await ctx.db.get(profile._id);
    if (updatedProfile !== null) {
      await upsertSearchDocument(ctx.db, createProfileSearchDocument(updatedProfile));
    }

    await enqueueRequestResolution(
      ctx,
      claimRequest,
      guildBacksThisProfile ? "claimed_verified" : "claimed_unverified",
      now,
    );

    return {
      profileId: profile._id,
      claimState: updatedProfile?.claimState ?? profile.claimState,
    };
  },
});

async function pendingDiscordClaim(ctx: MutationCtx, claimRequestId: Doc<"profileClaimRequests">["_id"]) {
  const claimRequest = await ctx.db.get(claimRequestId);

  if (claimRequest === null) {
    throw claimError("PROOF_NOT_FOUND");
  }

  if (claimRequest.method !== "discord_community_admin" || claimRequest.state !== "pending") {
    throw claimError("PROOF_NOT_PENDING");
  }

  if (claimRequest.profileId === undefined) {
    throw claimError("PROFILE_NOT_FOUND");
  }

  const profile = await ctx.db.get(claimRequest.profileId);

  if (profile === null || profile.profileType !== "community") {
    throw claimError("PROFILE_NOT_FOUND");
  }
  return { profile, claimRequest };
}

async function linkApprovedGuild(
  ctx: MutationCtx,
  claimRequest: Doc<"profileClaimRequests">,
  profile: Doc<"profiles">,
  args: ObjectType<typeof discordApprovalArgs>,
  now: number,
) {
  // The bot-token path proves the same thing the OAuth round-trip does, so it
  // has to leave the same durable record. Without it the guild is verified but
  // absent from the connection model: nothing shows under `/account/connections`
  // and nothing can delegate a VRC Linking credential for it.
  if (claimRequest.discordGuildId !== undefined) {
    // `claimRequest.discordGuildName` is a caller-supplied label from the
    // request step. Only the name the bot read from Discord may become durable
    // — otherwise an admin of a real server could display it under any name
    // they liked.
    const displayName = args.guildName === undefined ? {} : { assetDisplayName: args.guildName };
    const proofId = await recordExternalControlProof(ctx.db, {
      userId: claimRequest.userId,
      assetType: "discord_guild",
      assetExternalId: claimRequest.discordGuildId,
      ...displayName,
      controlLevel: "administrator",
      evidenceSource: "discord_bot",
      evidenceSummary: args.evidenceSummary,
      // The Discord identity the bot actually checked. Reconciliation treats a
      // proof with no recorded subject as belonging to whoever verifies next,
      // so leaving this off would let a later OAuth round-trip by a different
      // Discord account revoke this one.
      evidenceSubjectId: args.discordUserId,
      now,
    });

    await linkProfileToAsset(ctx, {
      profileId: profile._id,
      assetType: "discord_guild",
      assetExternalId: claimRequest.discordGuildId,
      ...displayName,
      linkedByUserId: claimRequest.userId,
      verifiedByProofId: proofId,
      now,
    });
  }
}
