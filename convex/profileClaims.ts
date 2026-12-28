import { expireVerification } from "./profileClaims.expiry";
import { analyticsChoice } from "./_analyticsPreference";
import {
  analyticsContextFromAttempt,
  analyticsContextFromRequest,
  claimAnalyticsMethodForAttempt,
  claimAnalyticsMethodForRequest,
  enqueueClaimAnalyticsEvent,
  timeToResolutionBucket,
} from "./_claimAnalytics";
import { claimError } from "./_claimErrors";
import { claimSessionUserOrNull, requireClaimSession } from "./_claimSession";
import { internalMutation, mutation, query } from "./_generated/server";
import { identityEmailVerified } from "./_identity";
import { getPublicProfileMediaKit } from "./_profileAssets";
import { getActiveProfileOwner, userOwnsProfile } from "./_profileOwnership";
import { canReadProfile } from "./_profilePermissions";
import { getProfileBySlug, validateProfileSlug } from "./_profileSlugs";
import { getLinkedProviderAccount } from "./accounts";
import { VRCLINKING_ADAPTER_ENV, optionalEnv, requireClaimableVisibility } from "./profileClaims.policy";
import { v } from "convex/values";

export {
  claimExistingPersonWithDiscord,
  createClaimedDiscordPersonProfile,
  createClaimedDiscordCommunityProfile,
  requestCommunityDiscordAdminClaim,
  recordDiscordCommunityAdminApproval,
} from "./profileClaims.discord";
export {
  getDiscordCommunityClaimForAdapter,
  recordDiscordCommunityAdminRejection,
  recordDiscordCommunityVerificationStarted,
  verifyDiscordCommunityAdminClaim,
} from "./profileClaims.discordVerification";
export { startVrchatProof, getVerificationAttemptForAdapter } from "./profileClaims.vrchat";
export {
  recordVrchatProofVerification,
  recordVrchatProofFailure,
  recordAdapterProofCheckOutcome,
} from "./profileClaims.verification";
export { verifyVrchatProofViaAdapter, reserveAdapterCheck } from "./profileClaims.adapter";

export const getClaimTargetBySlug = query({
  args: {
    profileSlug: v.string(),
  },
  handler: async (ctx, args) => {
    const validation = validateProfileSlug(args.profileSlug);
    if (!validation.ok) {
      return null;
    }

    const profile = await getProfileBySlug(ctx.db, validation.slug);
    if (profile === null) {
      return null;
    }

    const user = await claimSessionUserOrNull(ctx);
    const hasPublicProfile = canReadProfile("public", profile);
    const isOwner = user !== null && (await userOwnsProfile(ctx.db, profile._id, user._id));
    if (!hasPublicProfile && !isOwner) {
      return null;
    }

    const mediaKit = await getPublicProfileMediaKit(ctx.db, profile);

    return {
      avatarImageUrl: (hasPublicProfile ? mediaKit.profileImage?.imageUrl : undefined) ?? profile.avatarImageUrl,
      avatarAppearance: mediaKit.avatarAppearance,
      displayName: profile.displayName,
      hasPublicProfile,
      profileId: profile._id,
      profileType: profile.profileType,
      slug: profile.slug,
    };
  },
});

export const getClaimJourneyContext = query({
  args: { profileSlug: v.string() },
  handler: async (ctx, args) => {
    const validation = validateProfileSlug(args.profileSlug);
    if (!validation.ok) {
      return null;
    }

    const profile = await getProfileBySlug(ctx.db, validation.slug);
    if (profile === null) {
      return null;
    }

    const user = await claimSessionUserOrNull(ctx);
    const publiclyReadable = canReadProfile("public", profile);
    if (user === null) {
      if (!publiclyReadable) {
        return null;
      }

      return {
        viewerContextKey: null,
        ownership: "signed_out" as const,
        verified: false,
        lastVerifiedProof: null,
        emailVerified: false,
        hasDiscord: false,
        vrclinkingConfigured: false,
        pendingClaimRequest: null,
        pendingProof: null,
      };
    }

    const owner = await getActiveProfileOwner(ctx.db, profile._id);
    if (!publiclyReadable && owner?.userId !== user._id) {
      return null;
    }

    const [discordAccount, pendingRequests, pendingProofs] = await Promise.all([
      getLinkedProviderAccount(ctx, user._id, "discord"),
      ctx.db
        .query("profileClaimRequests")
        .withIndex("by_profileId_userId_state_updatedAt", (q) =>
          q.eq("profileId", profile._id).eq("userId", user._id).eq("state", "pending"),
        )
        .order("desc")
        .first(),
      ctx.db
        .query("profileVerificationAttempts")
        .withIndex("by_profileId_userId_state_updatedAt", (q) =>
          q.eq("profileId", profile._id).eq("userId", user._id).eq("state", "pending"),
        )
        // VRCLinking attempts were excluded here while nothing in the browser
        // could create one. The claim form now can, and hiding them left a
        // claimant with a pending attempt looking at the method picker again —
        // no status, no retry, no way to cancel.
        .order("desc")
        .first(),
    ]);
    const request = pendingRequests;
    const proof = pendingProofs;
    // The most recent attempt that has already settled. A pending proof simply
    // disappearing is not evidence it succeeded — the hourly expiry cron and a
    // cancellation from another tab both remove it — so the UI needs the
    // terminal state to tell a completion from either of those.
    const settledProof = await ctx.db
      .query("profileVerificationAttempts")
      .withIndex("by_profileId_userId_state_updatedAt", (q) =>
        q.eq("profileId", profile._id).eq("userId", user._id).eq("state", "verified"),
      )
      .order("desc")
      .first();

    return {
      // Lets the browser distinguish a newly authenticated viewer's first
      // snapshot from an advance for the previous account. The Convex document
      // ID is opaque and is already scoped to this authenticated response.
      viewerContextKey: user._id,
      ownership:
        owner === null ? ("available" as const) : owner.userId === user._id ? ("viewer" as const) : ("other" as const),
      verified: profile.claimState === "claimed_verified",
      // Same source as the gate this display leads into. Every action the claim
      // journey offers goes through `requireVerifiedActiveBrowserSession`, which
      // reads the token claim, so reporting the mirrored column here could invite
      // the user into an action the server then refuses — `ensureUser` mirrors
      // from the client and does not re-run on a token refresh, so an email change
      // leaves the column saying "verified" for an address Clerk dropped.
      //
      // `temporalParsing.getAccess` deliberately still reports the column: its
      // gate is the mirrored one too, for the internalMutation paths that have no
      // browser token. Each display matches its own gate.
      emailVerified: user.email !== undefined && (await identityEmailVerified(ctx)),
      hasDiscord: discordAccount !== null,
      // Whether the deployment can consult VRCLinking at all. The Terraform
      // stack defaults disabled, so in any environment without an adapter
      // deployed, offering the method on profile type alone hands the claimant
      // a choice that reaches `requiredEnv` and throws. All three, not just the
      // endpoint: a URL with either companion secret missing fails just as hard,
      // one layer further in — `proofAdapterHeaders` and `signDelegation` each
      // require their own.
      vrclinkingConfigured: VRCLINKING_ADAPTER_ENV.every((name) => optionalEnv(name) !== undefined),
      pendingClaimRequest: request
        ? {
            id: request._id,
            method: request.method,
            discordGuildId: request.discordGuildId,
            discordGuildName: request.discordGuildName,
            analyticsJourneyId: request.analyticsJourneyId,
          }
        : null,
      // The one fact the UI needs, reported rather than inferred. Watching
      // ownership, `verified`, and the pending row disappearing produced a wrong
      // answer four different ways — it missed owners who were already `viewer`,
      // announced expiries and cancellations as successes, missed a proof that
      // resolved before the pending state ever rendered, and counted
      // connection-only proofs as claims. An advancing timestamp here is
      // unambiguous, and `connectionOnly` says whether ownership actually
      // changed.
      lastVerifiedProof:
        settledProof?.verifiedAt === undefined
          ? null
          : {
              at: settledProof.verifiedAt,
              connectionOnly: settledProof.connectionOnly === true,
              // Which method actually settled it. The browser cannot infer this
              // — a collector or the VRCLinking adapter may resolve an attempt
              // long after the page that started it — and the completion event
              // is attributed from it.
              targetType: settledProof.targetType,
              targetExternalId: settledProof.targetExternalId,
              analyticsJourneyId: settledProof.analyticsJourneyId,
            },
      pendingProof: proof
        ? {
            id: proof._id,
            targetType: proof.targetType,
            targetExternalId: proof.targetExternalId,
            proofCode: proof.proofCode,
            expiresAt: proof.expiresAt,
            expired: proof.expiresAt <= Date.now(),
            analyticsJourneyId: proof.analyticsJourneyId,
          }
        : null,
    };
  },
});

export const cancelClaimJourneyPending = mutation({
  args: {
    profileSlug: v.string(),
    pendingType: v.union(v.literal("claim_request"), v.literal("proof")),
    analyticsBrowserRestriction: v.optional(analyticsChoice),
  },
  handler: async (ctx, args) => {
    const { user } = await requireClaimSession(ctx);
    const validation = validateProfileSlug(args.profileSlug);
    if (!validation.ok) {
      throw claimError("INVALID_PROFILE_SLUG");
    }
    const profile = await getProfileBySlug(ctx.db, validation.slug);
    if (profile === null) {
      throw claimError("PROFILE_NOT_FOUND");
    }

    // Same gate as every other claim endpoint, and for the same reason: a
    // hidden listing answered `{ canceled: false }` while an unused slug threw
    // `PROFILE_NOT_FOUND`, which tells a prober the listing exists. An owner
    // still gets through — they can already see their own.
    const activeOwner = await getActiveProfileOwner(ctx.db, profile._id);
    requireClaimableVisibility(profile, activeOwner, user._id);

    const now = Date.now();

    if (args.pendingType === "claim_request") {
      const request = await ctx.db
        .query("profileClaimRequests")
        .withIndex("by_profileId_userId_state_updatedAt", (q) =>
          q.eq("profileId", profile._id).eq("userId", user._id).eq("state", "pending"),
        )
        .order("desc")
        .first();
      if (request === null) {
        return { canceled: false };
      }
      await ctx.db.patch(request._id, {
        state: "rejected",
        rejectionReason: "Canceled by claimant.",
        reviewedAt: now,
        updatedAt: now,
      });
      const analytics = analyticsContextFromRequest(request);
      if (analytics !== null) {
        analytics.browserRestriction = args.analyticsBrowserRestriction;
        await enqueueClaimAnalyticsEvent(ctx, analytics, {
          event: "claim_resolved",
          profileType: request.profileType,
          method: claimAnalyticsMethodForRequest(request.method),
          outcome: "canceled",
          connectionOnly: false,
          timeToResolutionBucket: timeToResolutionBucket(now - request.createdAt),
          occurredAt: now,
        });
      }
      return { canceled: true };
    }

    const proof = await ctx.db
      .query("profileVerificationAttempts")
      .withIndex("by_profileId_userId_state_updatedAt", (q) =>
        q.eq("profileId", profile._id).eq("userId", user._id).eq("state", "pending"),
      )
      // Same reason the journey context no longer excludes them: the claim form
      // creates VRCLinking attempts now. Leaving the exclusion here made "Start
      // over" a no-op on the one panel that offers it, stranding the claimant on
      // a pending attempt until it expired.
      .order("desc")
      .first();
    if (proof === null) {
      return { canceled: false };
    }
    const resolutionReason = proof.expiresAt <= now ? "expired" : "claimant_canceled";
    await ctx.db.patch(proof._id, {
      state: proof.expiresAt <= now ? "expired" : "failed",
      resolvedAt: now,
      resolutionReason,
      evidenceSummary: "Canceled by claimant.",
      updatedAt: now,
    });
    const analytics = analyticsContextFromAttempt(proof);
    if (analytics !== null) {
      analytics.browserRestriction = args.analyticsBrowserRestriction;
      await enqueueClaimAnalyticsEvent(ctx, analytics, {
        event: "claim_resolved",
        profileType: profile.profileType,
        method: claimAnalyticsMethodForAttempt(proof),
        outcome: proof.expiresAt <= now ? "expired" : "canceled",
        connectionOnly: false,
        timeToResolutionBucket: timeToResolutionBucket(now - proof.createdAt),
        occurredAt: now,
      });
    }
    return { canceled: true };
  },
});

export const expireStaleVerificationAttempts = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    const attempts = await ctx.db
      .query("profileVerificationAttempts")
      .withIndex("by_state_expiresAt", (q) => q.eq("state", "pending").lte("expiresAt", now))
      .take(500);

    await Promise.all(attempts.map((attempt) => expireVerification(ctx, attempt, now)));

    return { expired: attempts.length };
  },
});
