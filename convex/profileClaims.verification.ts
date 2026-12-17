import { expireVerification } from "./profileClaims.expiry";
import {
  analyticsContextFromAttempt,
  claimAnalyticsMethodForAttempt,
  enqueueAttemptResolution,
  enqueueClaimAnalyticsEvent,
  timeToFirstCheckBucket,
} from "./_claimAnalytics";
import { claimError } from "./_claimErrors";
import {
  getActiveControlProof,
  getActiveProfileLinks,
  linkProfileToAsset,
  recordExternalControlProof,
} from "./_externalControl";
import type { Doc } from "./_generated/dataModel";
import { internalMutation, type MutationCtx } from "./_generated/server";
import { approveProfileClaimForUser, getActiveProfileOwner } from "./_profileOwnership";
import { canReadProfile } from "./_profilePermissions";
import { createProfileSearchDocument, upsertSearchDocument } from "./_searchDocuments";
import { vrclinkingSecretRefForRow } from "./_vrclinkingSecretRef";
import { proofAuditNote } from "./profileClaims.policy";
import { v, type ObjectType } from "convex/values";

const proofVerificationArgs = {
  attemptId: v.id("profileVerificationAttempts"),
  evidenceSource: v.union(v.literal("vrchat_api"), v.literal("vrclinking"), v.literal("manual")),
  evidenceSummary: v.string(),
  actorSurface: v.optional(v.union(v.literal("collector"), v.literal("adapter"))),
  // The delegation a VRC Linking attestation came from, re-validated here so
  // the check and the ownership grant are one transaction. Checking it in a
  // separate mutation left a window in which the owner could revoke or
  // repoint the delegation and the grant would still land on its say-so.
  vrclinkingDelegation: v.optional(
    v.object({
      credentialId: v.id("communityVrclinkingCredentials"),
      secretRef: v.string(),
    }),
  ),
};
type ProofVerification = ObjectType<typeof proofVerificationArgs>;
type Attempt = Doc<"profileVerificationAttempts">;

export const recordVrchatProofVerification = internalMutation({
  args: proofVerificationArgs,
  handler: async (ctx, args) => {
    if (!(await delegationStillActive(ctx, args))) return { state: "unavailable" as const };

    const attempt = await ctx.db.get(args.attemptId);

    if (attempt === null) {
      throw claimError("PROOF_NOT_FOUND");
    }

    if (attempt.state !== "pending") return await settledVerification(ctx, attempt);

    const now = Date.now();
    if (attempt.expiresAt <= now) return await expireVerification(ctx, attempt, now);

    const profile = await ctx.db.get(attempt.profileId);
    if (profile === null) {
      throw claimError("PROFILE_NOT_FOUND");
    }

    const ownership = await checkVerificationOwner(ctx, args, attempt, profile, now);
    if (ownership.state !== undefined) return ownership;
    const { ownedByClaimant } = ownership;

    return await completeVerification(ctx, args, attempt, profile, ownedByClaimant, now);
  },
});

export const recordVrchatProofFailure = internalMutation({
  args: {
    attemptId: v.id("profileVerificationAttempts"),
    evidenceSource: v.optional(v.union(v.literal("vrchat_api"), v.literal("vrclinking"), v.literal("manual"))),
    evidenceSummary: v.string(),
    actorSurface: v.optional(v.union(v.literal("adapter"), v.literal("cron"))),
  },
  handler: async (ctx, args) => {
    const attempt = await ctx.db.get(args.attemptId);

    if (attempt === null) {
      throw claimError("PROOF_NOT_FOUND");
    }

    if (attempt.state !== "pending") {
      return { state: attempt.state };
    }

    const now = Date.now();
    const resolutionReason = attempt.expiresAt <= now ? "expired" : "verification_failed";
    await ctx.db.patch(attempt._id, {
      state: attempt.expiresAt <= now ? "expired" : "failed",
      resolvedAt: now,
      resolutionReason,
      ...(args.evidenceSource !== undefined ? { evidenceSource: args.evidenceSource } : {}),
      evidenceSummary: args.evidenceSummary,
      updatedAt: now,
    });

    const profile = await ctx.db.get(attempt.profileId);
    if (profile !== null) {
      await enqueueAttemptResolution(
        ctx,
        attempt,
        profile.profileType,
        attempt.expiresAt <= now ? "expired" : "rejected",
        now,
      );
    }

    return { state: attempt.expiresAt <= now ? "expired" : "failed" };
  },
});

export const recordAdapterProofCheckOutcome = internalMutation({
  args: {
    attemptId: v.id("profileVerificationAttempts"),
    outcome: v.union(
      v.literal("not_found"),
      v.literal("found"),
      v.literal("rate_limited"),
      v.literal("auth_required"),
      v.literal("provider_unavailable"),
    ),
    now: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const attempt = await ctx.db.get(args.attemptId);
    if (!attempt || attempt.state !== "pending") return { recorded: false };
    const now = args.now ?? Date.now();
    await ctx.db.patch(attempt._id, {
      firstCheckAt: attempt.firstCheckAt ?? now,
      lastCheckAt: now,
      checkCount: (attempt.checkCount ?? 0) + 1,
      lastCheckOutcome: args.outcome,
      updatedAt: now,
    });
    if (attempt.firstCheckAt === undefined) {
      const analytics = analyticsContextFromAttempt(attempt);
      const profile = await ctx.db.get(attempt.profileId);
      if (analytics !== null && profile !== null) {
        await enqueueClaimAnalyticsEvent(ctx, analytics, {
          event: "claim_verification_started",
          profileType: profile.profileType,
          method: claimAnalyticsMethodForAttempt(attempt),
          timeToFirstCheckBucket: timeToFirstCheckBucket(now - attempt.createdAt),
          occurredAt: now,
        });
      }
    }
    return { recorded: true };
  },
});

async function delegationStillActive(ctx: MutationCtx, args: ProofVerification) {
  if (args.vrclinkingDelegation !== undefined) {
    const credential = await ctx.db.get(args.vrclinkingDelegation.credentialId);

    // Derived, matching selection and `recordCredentialUse`. Reading the
    // stored value here rejected any row registered before the ARN form was
    // retired — and rejecting at this point is the worst of the three: the
    // provider call is already spent and the match already found, so the
    // claimant is told `unavailable` after a verification that succeeded.
    if (
      credential === null ||
      credential.state !== "active" ||
      vrclinkingSecretRefForRow(credential) !== args.vrclinkingDelegation.secretRef
    ) {
      return false;
    }

    const proof = await getActiveControlProof(
      ctx.db,
      credential.delegatedByUserId,
      "discord_guild",
      credential.guildId,
    );

    if (proof === null || (proof.revalidateAfter !== undefined && proof.revalidateAfter <= Date.now())) {
      return false;
    }
  }
  return true;
}
async function settledVerification(ctx: MutationCtx, attempt: Attempt) {
  // The collector fleet polls the same attempt the adapter action is
  // verifying, so it can settle it while that fetch is in flight. Throwing
  // reported an error for a click whose ownership grant had already
  // succeeded, so report the settled outcome instead.
  if (attempt.state === "verified") {
    const settled = await ctx.db.get(attempt.profileId);

    if (settled === null) {
      throw claimError("PROFILE_NOT_FOUND");
    }

    return {
      claimRequestId: undefined,
      profileId: settled._id,
      claimState: settled.claimState,
      connectionOnly: attempt.connectionOnly === true,
      completedTarget: {
        targetType: attempt.targetType,
        targetExternalId: attempt.targetExternalId,
        at: attempt.verifiedAt,
      },
    };
  }

  throw claimError("PROOF_NOT_PENDING");
}

async function checkVerificationOwner(
  ctx: MutationCtx,
  args: ProofVerification,
  attempt: Attempt,
  profile: Doc<"profiles">,
  now: number,
) {
  const existingOwner = await getActiveProfileOwner(ctx.db, profile._id);
  const ownedByClaimant = existingOwner !== null && existingOwner.userId === attempt.userId;

  // Another claimant won while this attempt was out at the adapter. Left to
  // `approveProfileClaimForUser`, the throw rolls the whole mutation back, so
  // the attempt stays pending and retries keep spending delegated provider
  // calls until it expires — and `vrclinking` attempts have no collector
  // wrapper to settle them. The collector's own conflict handling stays for
  // the batch path; this covers the direct one.
  if (existingOwner !== null && !ownedByClaimant) {
    await ctx.db.patch(attempt._id, {
      state: "failed",
      resolvedAt: now,
      resolutionReason: "already_owned",
      evidenceSource: args.evidenceSource,
      evidenceSummary: "Another claimant took ownership before this proof resolved.",
      updatedAt: now,
    });
    await enqueueAttemptResolution(ctx, attempt, profile.profileType, "conflict", now);

    // Named, like the Discord claim path. Unnamed, the browser could not tell
    // this from a real negative, so a claimant who lost a race was told no
    // server had confirmed their account — when the attestation may well have
    // matched and only the listing moved underneath it.
    return { state: "failed" as const, reason: "already_owned" as const };
  }

  // Attempts stay pending for a day, so the claimability check at the start
  // cannot speak for a moderation decision taken after it. A listing made
  // draft, opted out, or safety-suppressed in that window must not still hand
  // itself over because a proof was already in flight.
  //
  // Settled rather than thrown: the collector's caller only treats an
  // ownership conflict as terminal, so throwing would have it retry an
  // attempt that can never succeed until it expires.
  if (!ownedByClaimant && !canReadProfile("public", profile)) {
    await ctx.db.patch(attempt._id, {
      state: "failed",
      resolvedAt: now,
      resolutionReason: "not_claimable",
      evidenceSource: args.evidenceSource,
      evidenceSummary: "The listing stopped being claimable before this proof resolved.",
      updatedAt: now,
    });

    await enqueueAttemptResolution(ctx, attempt, profile.profileType, "not_claimable", now);

    return { state: "failed" as const, reason: "not_claimable" as const };
  }
  return { ownedByClaimant };
}
async function completeVerification(
  ctx: MutationCtx,
  args: ProofVerification,
  attempt: Attempt,
  profile: Doc<"profiles">,
  ownedByClaimant: boolean,
  now: number,
) {
  // Same rule as the Discord paths, and for the same reason. Placing a proof
  // code in a VRChat group's description proves the claimant administers that
  // group; it says nothing about whether the group is the one this listing
  // represents, and `startVrchatProof` takes the target id from the claimant.
  // Without this the Discord guard is decorative: claim any listing with any
  // guild to get `claimed_unverified`, then upgrade it to `claimed_verified`
  // with a throwaway VRChat group. Read before the link is written below, and
  // only associations somebody else recorded count.
  const assetType = attempt.targetType === "vrchat_group" ? "vrchat_group" : "vrchat_user";
  const assetBacksThisProfile = (await getActiveProfileLinks(ctx.db, profile._id, assetType)).some(
    (link) =>
      link.assetExternalId === attempt.targetExternalId &&
      link.provenance !== "directory_reference" &&
      link.linkedByUserId !== attempt.userId,
  );

  // An existing owner proving control of *another* account or group is adding
  // a connection, not claiming the profile again. Writing an approved claim
  // request and re-running the ownership grant filled the audit trail with
  // history asserting ownership was granted a second time, for a profile whose
  // ownership never changed.
  //
  // The test is "can this proof change anything", not "is the owner already
  // verified". An owner sitting at `claimed_unverified` who proves a target
  // the listing does not name cannot upgrade either — nothing about the
  // profile changes — so that is a connection too. Only a proof that actually
  // upgrades is a claim.
  const upgradesClaimState = profile.claimState !== "claimed_verified" && assetBacksThisProfile;
  const connectionOnly = ownedByClaimant && !upgradesClaimState;

  const claimRequestId = connectionOnly
    ? undefined
    : await ctx.db.insert("profileClaimRequests", {
        profileId: profile._id,
        profileSlug: profile.slug,
        profileType: profile.profileType,
        requestedDisplayName: profile.displayName,
        userId: attempt.userId,
        method: attempt.method,
        state: "approved",
        vrchatTargetId: attempt.targetExternalId,
        evidenceSource: args.evidenceSource,
        evidenceSummary: args.evidenceSummary,
        createdAt: now,
        updatedAt: now,
        verifiedAt: now,
        reviewedAt: now,
        analyticsJourneyId: attempt.analyticsJourneyId,
        analyticsEntrySource: attempt.analyticsEntrySource,
      });

  await ctx.db.patch(attempt._id, {
    state: "verified",
    resolvedAt: now,
    resolutionReason: connectionOnly ? "connection_added" : "verified",
    connectionOnly,
    evidenceSource: args.evidenceSource,
    evidenceSummary: args.evidenceSummary,
    verifiedAt: now,
    updatedAt: now,
  });
  if (!connectionOnly) {
    await approveProfileClaimForUser(ctx.db, {
      profile,
      profileId: profile._id,
      userId: attempt.userId,
      ...(claimRequestId === undefined ? {} : { grantedByClaimRequestId: claimRequestId }),
      verified: assetBacksThisProfile,
      now,
      note: assetBacksThisProfile
        ? proofAuditNote(attempt.targetType, args.evidenceSource)
        : `${proofAuditNote(attempt.targetType, args.evidenceSource)} The target did not already back this profile, so ownership is unverified.`,
    });
  }

  // Record the durable control proof and profile association so VRChat
  // targets participate in the same many-to-many link model as Discord
  // guilds, rather than the association living only on the claim request.
  // A VRC Linking attestation targets a `usr_…` account just as a direct
  // proof does, so it earns the same connection; skipping it left a profile
  // verified with nothing shown under its connections.
  const proofId = await recordExternalControlProof(ctx.db, {
    userId: attempt.userId,
    assetType,
    assetExternalId: attempt.targetExternalId,
    // A group proof shows the claimant can edit the group's description,
    // which staff roles can also do. That is authority to administer, not
    // evidence of ownership, and recording `owner` would overstate it and
    // could satisfy a future owner-only check. A bio on one's own profile
    // does prove `self`.
    controlLevel: assetType === "vrchat_user" ? "self" : "administrator",
    evidenceSource: args.evidenceSource,
    evidenceSummary: args.evidenceSummary,
    now,
  });

  await linkProfileToAsset(ctx, {
    profileId: profile._id,
    assetType,
    assetExternalId: attempt.targetExternalId,
    linkedByUserId: attempt.userId,
    verifiedByProofId: proofId,
    now,
  });
  const updatedProfile = await ctx.db.get(profile._id);
  if (updatedProfile !== null) {
    await upsertSearchDocument(ctx.db, createProfileSearchDocument(updatedProfile));
  }

  await enqueueAttemptResolution(
    ctx,
    attempt,
    profile.profileType,
    assetBacksThisProfile ? "claimed_verified" : "claimed_unverified",
    now,
    connectionOnly,
  );

  return {
    claimRequestId,
    profileId: profile._id,
    claimState: updatedProfile?.claimState ?? profile.claimState,
    connectionOnly,
    completedTarget: { targetType: attempt.targetType, targetExternalId: attempt.targetExternalId, at: now },
  };
}
