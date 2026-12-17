import { analyticsChoice } from "./_analyticsPreference";
import {
  analyticsContextFromRequest,
  claimAnalyticsMethodForRequest,
  enqueueClaimAnalyticsEvent,
  enqueueRequestResolution,
  timeToFirstCheckBucket,
} from "./_claimAnalytics";
import { claimError } from "./_claimErrors";
import { requireVerifiedActiveBrowserSession } from "./_claimSession";
import { internal } from "./_generated/api";
import { action, internalMutation, internalQuery } from "./_generated/server";
import { discordAdapterConfiguration, verifyDiscordAdministratorPermission } from "./profileClaims.discord";
import {
  requireLinkedDiscordAccount,
  type DiscordAdminAdapterResult,
  type DiscordCommunityClaimAdapterContext,
} from "./profileClaims.policy";
import { v } from "convex/values";

export const getDiscordCommunityClaimForAdapter = internalQuery({
  args: {
    claimRequestId: v.id("profileClaimRequests"),
  },
  handler: async (ctx, args) => {
    const { user } = await requireVerifiedActiveBrowserSession(ctx);
    const claimRequest = await ctx.db.get(args.claimRequestId);

    if (claimRequest === null) {
      throw claimError("PROOF_NOT_FOUND");
    }

    if (claimRequest.userId !== user._id) {
      throw claimError("PROOF_NOT_FOUND");
    }

    if (claimRequest.method !== "discord_community_admin" || claimRequest.state !== "pending") {
      throw claimError("PROOF_NOT_PENDING");
    }

    if (claimRequest.discordGuildId === undefined) {
      throw claimError("INVALID_DISCORD_GUILD_ID");
    }

    const discordAccount = await requireLinkedDiscordAccount(ctx, user._id);

    return {
      claimRequest,
      discordUserId: discordAccount.providerAccountId,
    } satisfies DiscordCommunityClaimAdapterContext;
  },
});

export const recordDiscordCommunityAdminRejection = internalMutation({
  args: {
    claimRequestId: v.id("profileClaimRequests"),
    evidenceSummary: v.string(),
  },
  handler: async (ctx, args) => {
    const claimRequest = await ctx.db.get(args.claimRequestId);

    if (claimRequest === null) {
      throw claimError("PROOF_NOT_FOUND");
    }

    if (claimRequest.method !== "discord_community_admin" || claimRequest.state !== "pending") {
      return { state: claimRequest.state };
    }

    const now = Date.now();
    await ctx.db.patch(claimRequest._id, {
      state: "rejected",
      evidenceSummary: args.evidenceSummary,
      rejectionReason: "Discord Administrator permission was not verified.",
      reviewedAt: now,
      updatedAt: now,
    });

    await enqueueRequestResolution(ctx, claimRequest, "rejected", now);

    return { state: "rejected" as const };
  },
});

export const recordDiscordCommunityVerificationStarted = internalMutation({
  args: { claimRequestId: v.id("profileClaimRequests") },
  handler: async (ctx, args) => {
    const request = await ctx.db.get(args.claimRequestId);
    if (request?.state !== "pending") return;
    const analytics = analyticsContextFromRequest(request);
    if (analytics === null) return;
    const now = Date.now();

    await enqueueClaimAnalyticsEvent(ctx, analytics, {
      event: "claim_verification_started",
      profileType: request.profileType,
      method: claimAnalyticsMethodForRequest(request.method),
      timeToFirstCheckBucket: timeToFirstCheckBucket(now - request.createdAt),
      occurredAt: now,
    });
  },
});

export const verifyDiscordCommunityAdminClaim = action({
  args: {
    claimRequestId: v.id("profileClaimRequests"),
    analyticsBrowserRestriction: v.optional(analyticsChoice),
  },
  handler: async (ctx, args): Promise<DiscordAdminAdapterResult> => {
    const claimContext = (await ctx.runQuery(internal.profileClaims.getDiscordCommunityClaimForAdapter, {
      claimRequestId: args.claimRequestId,
    })) as DiscordCommunityClaimAdapterContext;
    const guildId = claimContext.claimRequest.discordGuildId;

    if (claimContext.claimRequest.analyticsJourneyId)
      await ctx.runMutation(internal.claimAnalytics.restrictBrowserJourney, {
        journeyId: claimContext.claimRequest.analyticsJourneyId,
        browserRestriction: args.analyticsBrowserRestriction,
      });

    if (guildId === undefined) {
      throw claimError("INVALID_DISCORD_GUILD_ID");
    }

    // Configuration validation is not a provider check. Complete it before the
    // authoritative first-check milestone so deployment drift cannot masquerade
    // as verification latency.
    const configuration = discordAdapterConfiguration();

    await ctx.runMutation(internal.profileClaims.recordDiscordCommunityVerificationStarted, {
      claimRequestId: args.claimRequestId,
    });

    const result = await verifyDiscordAdministratorPermission(configuration, guildId, claimContext.discordUserId);

    if (!result.verified) {
      return await ctx.runMutation(internal.profileClaims.recordDiscordCommunityAdminRejection, {
        claimRequestId: args.claimRequestId,
        evidenceSummary: result.evidenceSummary,
      });
    }

    return await ctx.runMutation(internal.profileClaims.recordDiscordCommunityAdminApproval, {
      claimRequestId: args.claimRequestId,
      evidenceSummary: result.evidenceSummary,
      // The identity the bot actually checked, and the provider's own name for
      // the guild — not the label the claimant typed.
      discordUserId: claimContext.discordUserId,
      ...(result.guildName !== undefined ? { guildName: result.guildName } : {}),
    });
  },
});
