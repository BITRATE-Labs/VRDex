import type { Doc, Id } from "./_generated/dataModel";
import { importLeaseArgs } from "./profileAssets.fields";
import { internalMutation, internalQuery } from "./_generated/server";
import { isProfileFieldVisible } from "./_profileFieldVisibility";
import { failMcpMediaSubmissionRecord } from "./profileMediaSubmissions.imports";
import { mcpSubmissionSummary, recentSubmissions } from "./profileMediaSubmissions.policy";
import { v } from "convex/values";

type ImportIntent = Doc<"profileAssetUploadIntents">;

function isLeasedProposal(
  intent: ImportIntent | null,
  processingToken: string,
): intent is ImportIntent & { targetSubmissionId: Id<"profileMediaSubmissions"> } {
  return (
    intent !== null &&
    intent.purpose === "community_proposal" &&
    intent.processingToken === processingToken &&
    intent.targetSubmissionId !== undefined
  );
}

export const hasDuplicateMcpMediaSubmissionImport = internalQuery({
  args: {
    ...importLeaseArgs,
    contentSha256: v.string(),
  },
  handler: async (ctx, args) => {
    const intent = await ctx.db.get(args.intentId);
    if (
      !isLeasedProposal(intent, args.processingToken) ||
      intent.targetProfileId === undefined ||
      intent.state !== "pending" ||
      intent.expiresAt < Date.now()
    ) {
      return false;
    }
    const [assets, submissions] = await Promise.all([
      ctx.db
        .query("profileAssets")
        .withIndex("by_profileId", (query) => query.eq("profileId", intent.targetProfileId!))
        .collect(),
      Promise.all(
        (["submitted", "under_review", "approved"] as const).map((status) =>
          ctx.db
            .query("profileMediaSubmissions")
            .withIndex("by_profileId_contentSha256_status", (query) =>
              query
                .eq("profileId", intent.targetProfileId!)
                .eq("contentSha256", args.contentSha256)
                .eq("status", status),
            )
            .first(),
        ),
      ),
    ]);
    return (
      assets.some((asset) => asset.contentSha256 === args.contentSha256) ||
      submissions.some((submission) => submission !== null && submission._id !== intent.targetSubmissionId)
    );
  },
});

// A host throttle occurs before acquisition. Reopen only this worker's lease
// and refund the unused attempt, leaving its admitted capacity and bytes intact.
export const retryMcpMediaSubmissionImport = internalMutation({
  args: {
    ...importLeaseArgs,
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const intent = await ctx.db.get(args.intentId);
    if (
      !intent ||
      intent.purpose !== "community_proposal" ||
      intent.state !== "pending" ||
      intent.mcpFailureCode !== undefined ||
      intent.processingToken !== args.processingToken ||
      !intent.mcpActorUserId ||
      !intent.targetSubmissionId
    ) {
      return false;
    }
    const submission = await ctx.db.get(intent.targetSubmissionId);
    if (submission?.status !== "upload_pending" || submission.submitterUserId !== intent.mcpActorUserId) {
      return false;
    }
    await ctx.db.patch(intent._id, {
      processingToken: undefined,
      processingStartedAt: undefined,
      processingAttempts: Math.max(0, (intent.processingAttempts ?? 1) - 1),
      updatedAt: Date.now(),
    });
    return true;
  },
});

export const failMcpMediaSubmissionImport = internalMutation({
  args: {
    intentId: v.id("profileAssetUploadIntents"),
    processingToken: v.string(),
    errorCode: v.string(),
  },
  handler: async (ctx, args) => {
    const intent = await ctx.db.get(args.intentId);
    if (!isLeasedProposal(intent, args.processingToken) || intent.mcpActorUserId === undefined) {
      return false;
    }
    const submission = await ctx.db.get(intent.targetSubmissionId);
    if (
      submission === null ||
      submission.submitterUserId !== intent.mcpActorUserId ||
      submission.status !== "upload_pending"
    ) {
      return false;
    }
    await failMcpMediaSubmissionRecord(ctx, intent, submission, args.errorCode, Date.now());
    return true;
  },
});

export const getMcpMediaSubmissionImportState = internalQuery({
  args: importLeaseArgs,
  handler: async (ctx, args) => {
    const intent = await ctx.db.get(args.intentId);
    if (intent === null || intent.purpose !== "community_proposal" || intent.targetSubmissionId === undefined) {
      return null;
    }
    const submission = await ctx.db.get(intent.targetSubmissionId);
    if (submission === null) return null;
    return {
      intentState: intent.state,
      ...(intent.mcpFailureCode === undefined ? {} : { failureCode: intent.mcpFailureCode }),
      leaseMatches: intent.processingToken === args.processingToken,
      submission: mcpSubmissionSummary(submission),
    };
  },
});

export const getMcpContributorIdentity = internalQuery({
  args: { actorUserId: v.id("users") },
  handler: async (ctx, args) => {
    const actor = await ctx.db.get(args.actorUserId);
    return actor === null ? null : { clerkUserId: actor.clerkUserId };
  },
});

export const listMcpMediaSubmissionsForActor = internalQuery({
  args: { actorUserId: v.id("users") },
  handler: async (ctx, args) => {
    const rows = await recentSubmissions(ctx, args.actorUserId);
    const submissions = await Promise.all(
      rows.map(async (submission) => {
        let approvedAssetId: Id<"profileAssets"> | undefined;
        if (submission.approvedAssetId !== undefined) {
          const [asset, profile] = await Promise.all([
            ctx.db.get(submission.approvedAssetId),
            ctx.db.get(submission.profileId),
          ]);
          const placements =
            asset === null
              ? []
              : await ctx.db
                  .query("profileAssetPlacements")
                  .withIndex("by_assetId", (query) => query.eq("assetId", asset._id))
                  .collect();
          const activePlacements = placements.filter((placement) => placement.state === "active");
          const visibleOnProfile =
            profile !== null &&
            (activePlacements.length === 0
              ? isProfileFieldVisible(profile, "mediaKit", "profile_page")
              : activePlacements.some((placement) =>
                  placement.placement === "profile_image"
                    ? isProfileFieldVisible(profile, "avatarImageUrl", "profile_page")
                    : placement.placement === "banner"
                      ? isProfileFieldVisible(profile, "bannerImageUrl", "profile_page")
                      : isProfileFieldVisible(profile, "mediaKit", "profile_page"),
                ));
          if (
            asset !== null &&
            asset.profileId === submission.profileId &&
            asset.state === "active" &&
            asset.visibility === "public" &&
            profile !== null &&
            profile.publicationState === "published" &&
            profile.publicSurfacingState === "public" &&
            visibleOnProfile
          ) {
            approvedAssetId = asset._id;
          }
        }
        return {
          ...mcpSubmissionSummary(submission),
          ...(approvedAssetId === undefined ? {} : { approvedAssetId }),
        };
      }),
    );
    return { submissions };
  },
});
