import { analyticsChoice } from "./_analyticsPreference";
import {
  claimAnalyticsContext,
  claimAnalyticsEntrySource,
  claimAnalyticsMethodForAttempt,
  enqueueAttemptResolution,
  enqueueClaimAnalyticsEvent,
} from "./_claimAnalytics";
import { claimError } from "./_claimErrors";
import { allocateShortClaimCode } from "./_claimProofCodes";
import { requireVerifiedActiveBrowserSession } from "./_claimSession";
import { internalQuery, mutation } from "./_generated/server";
import { normalizeVrchatTargetId } from "./_vrchatIdentity";
import {
  ADAPTER_CHECK_COOLDOWN_MS,
  DAY_MS,
  MAX_OPEN_PROOF_ATTEMPTS,
  createProofCode,
  getClaimableProfileBySlug,
  proofMethodForTarget,
  requireCompatibleProofTarget,
  vrchatTargetType,
} from "./profileClaims.policy";
import { v } from "convex/values";

export const startVrchatProof = mutation({
  args: {
    profileSlug: v.string(),
    targetType: vrchatTargetType,
    targetExternalId: v.string(),
    analyticsJourneyId: v.optional(v.string()),
    analyticsEntrySource: v.optional(claimAnalyticsEntrySource),
    analyticsBrowserRestriction: v.optional(analyticsChoice),
  },
  handler: async (ctx, args) => {
    const { user } = await requireVerifiedActiveBrowserSession(ctx);
    const { profile, activeOwner } = await getClaimableProfileBySlug(
      ctx.db,
      args.profileSlug,
      args.targetType === "vrchat_group" ? "community" : "person",
      user._id,
    );
    requireCompatibleProofTarget(profile, args.targetType);

    if (activeOwner !== null && activeOwner.userId !== user._id) {
      throw claimError("PROFILE_ALREADY_OWNED");
    }

    // A VRC Linking attestation names a VRChat account exactly as a direct
    // proof does — it becomes the `assetExternalId` of a `self`-level
    // `vrchat_user` proof — so it gets the same validation. Trimming alone let
    // arbitrary text become the identity of a durable control proof.
    const targetExternalId = normalizeVrchatTargetId(
      args.targetExternalId,
      args.targetType === "vrclinking" ? "vrchat_user" : args.targetType,
    );
    if (!targetExternalId) {
      throw claimError("INVALID_VRCHAT_TARGET", args.targetType);
    }

    const now = Date.now();
    const requestedAnalytics = claimAnalyticsContext(
      args.analyticsJourneyId,
      args.analyticsEntrySource,
      args.analyticsBrowserRestriction,
    );

    const pendingAttempts = await ctx.db
      .query("profileVerificationAttempts")
      .withIndex("by_profileId_userId_state_updatedAt", (q) =>
        q.eq("profileId", profile._id).eq("userId", user._id).eq("state", "pending"),
      )
      .collect();
    const existingAttempt = pendingAttempts.find(
      (attempt) =>
        attempt.userId === user._id &&
        attempt.targetType === args.targetType &&
        attempt.targetExternalId === targetExternalId &&
        attempt.expiresAt > now,
    );

    if (existingAttempt) {
      const analyticsJourneyId = existingAttempt.analyticsJourneyId ?? requestedAnalytics.journeyId;
      if (existingAttempt.analyticsJourneyId === undefined) {
        await ctx.db.patch(existingAttempt._id, {
          analyticsJourneyId: requestedAnalytics.journeyId,
          analyticsEntrySource: requestedAnalytics.entrySource,
        });
        await enqueueClaimAnalyticsEvent(ctx, requestedAnalytics, {
          event: "claim_attempt_created",
          profileType: profile.profileType,
          method: claimAnalyticsMethodForAttempt(existingAttempt),
          occurredAt: existingAttempt.createdAt,
        });
      }
      return {
        attemptId: existingAttempt._id,
        profileId: profile._id,
        proofCode: existingAttempt.proofCode,
        expiresAt: existingAttempt.expiresAt,
        analyticsJourneyId,
      };
    }

    await Promise.all(
      pendingAttempts
        .filter((attempt) => attempt.expiresAt <= now)
        .map(async (attempt) => {
          await ctx.db.patch(attempt._id, {
            state: "expired",
            resolvedAt: now,
            resolutionReason: "expired",
            updatedAt: now,
          });
          await enqueueAttemptResolution(ctx, attempt, profile.profileType, "expired", now);
        }),
    );

    // A per-attempt cooldown alone is bypassable: unlimited pending attempts,
    // each read once, still spends provider quota one attempt at a time. Cap
    // how many of a given target type a claimant may hold open. Counted per
    // type so a VRC Linking backlog cannot lock someone out of VRChat proofs,
    // and checked only on the create path so re-reading an existing code always
    // works — the cap is on how much polling a claimant can queue, not on
    // reading back what they already queued.
    const openAttempts = await ctx.db
      .query("profileVerificationAttempts")
      .withIndex("by_userId_state", (q) => q.eq("userId", user._id).eq("state", "pending"))
      .collect();

    if (
      openAttempts.filter((attempt) => attempt.targetType === args.targetType && attempt.expiresAt > now).length >=
      MAX_OPEN_PROOF_ATTEMPTS
    ) {
      // Its own code, not `PROOF_NOT_PENDING`: nothing was created and nothing
      // was resolved, and the outstanding attempts may well be on other
      // profiles, so the copy has to point somewhere the claimant can act.
      throw claimError("TOO_MANY_OPEN_PROOFS", args.targetType);
    }

    // The open-attempt cap alone does not bound an adapter-backed target. It
    // counts `pending` rows, cancelling makes a row `failed`, and the adapter
    // cooldown lives on the attempt — so submit, consult, "Start over", repeat
    // spends a delegated community's provider quota as fast as the claimant can
    // click, with `MAX_OPEN_PROOF_ATTEMPTS` never reached. Rate-limiting
    // creation is what closes that: the loop can only turn as often as a single
    // attempt could be re-checked.
    if (args.targetType === "vrclinking") {
      const previous = await ctx.db
        .query("profileVerificationAttempts")
        .withIndex("by_userId_targetType_createdAt", (q) =>
          q
            .eq("userId", user._id)
            .eq("targetType", args.targetType)
            .gt("createdAt", now - ADAPTER_CHECK_COOLDOWN_MS),
        )
        .first();

      if (previous !== null) {
        throw claimError("ADAPTER_COOLDOWN", args.targetType);
      }
    }

    const attemptId = await ctx.db.insert("profileVerificationAttempts", {
      profileId: profile._id,
      userId: user._id,
      method: proofMethodForTarget(args.targetType),
      targetType: args.targetType,
      targetExternalId,
      proofCode:
        args.targetType === "vrclinking"
          ? createProofCode()
          : await allocateShortClaimCode(ctx.db, args.targetType, targetExternalId, now),
      state: "pending",
      createdAt: now,
      updatedAt: now,
      expiresAt: now + DAY_MS,
      analyticsJourneyId: requestedAnalytics.journeyId,
      analyticsEntrySource: requestedAnalytics.entrySource,
    });
    const attempt = await ctx.db.get(attemptId);

    if (attempt === null) {
      throw claimError("PROOF_NOT_FOUND");
    }

    await enqueueClaimAnalyticsEvent(ctx, requestedAnalytics, {
      event: "claim_attempt_created",
      profileType: profile.profileType,
      method: claimAnalyticsMethodForAttempt(attempt),
      occurredAt: now,
    });

    return {
      attemptId,
      profileId: profile._id,
      proofCode: attempt.proofCode,
      expiresAt: attempt.expiresAt,
      analyticsJourneyId: requestedAnalytics.journeyId,
    };
  },
});

export const getVerificationAttemptForAdapter = internalQuery({
  args: {
    attemptId: v.id("profileVerificationAttempts"),
  },
  handler: async (ctx, args) => {
    const { user } = await requireVerifiedActiveBrowserSession(ctx);
    const attempt = await ctx.db.get(args.attemptId);

    if (attempt === null) {
      return null;
    }

    if (attempt.userId !== user._id) {
      throw claimError("PROOF_NOT_FOUND");
    }

    const profile = await ctx.db.get(attempt.profileId);

    if (profile === null) {
      return null;
    }

    return {
      attempt,
      profile: {
        id: profile._id,
        slug: profile.slug,
        profileType: profile.profileType,
        displayName: profile.displayName,
      },
    };
  },
});
