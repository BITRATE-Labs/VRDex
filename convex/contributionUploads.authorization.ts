import { assertCapacityNotRevoked, localUploadModes } from "./_contributionCapacity";
import type { Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { isCurrentEmailVerificationAttestation } from "./_identity";
import { userOwnsProfile } from "./_profileOwnership";
import { requireContributionBatch, validateBatchMedia } from "./contributionBatches";
import { assertEligibleTarget } from "./profileMediaSubmissions.policy";
import { ConvexError, v } from "convex/values";
import {
  contributionAuthorityArgs,
  type ContributionAuthority as Authority,
  contributionDelegation,
  requireActiveClient,
} from "./_contributionAuth";
export const authorityArgs = contributionAuthorityArgs;

export const uploadReceiptValidator = v.object({
  operationId: v.string(),
  operationState: v.union(v.literal("committed"), v.literal("refused"), v.literal("in_progress")),
  resourceId: v.optional(v.string()),
  code: v.optional(v.string()),
});

export const receipt = (intentId: Id<"profileAssetUploadIntents">, code?: string) => ({
  operationId: String(intentId),
  operationState: "refused" as const,
  code: code ?? "UPLOAD_UNAVAILABLE",
});

export async function authorize(ctx: MutationCtx, args: Authority, mode: "owner" | "contributor") {
  if (!localUploadModes()[mode]) throw new ConvexError({ code: "UPLOAD_DISABLED" });
  if (
    !args.emailVerified ||
    !isCurrentEmailVerificationAttestation(args.emailVerificationAttestedAt) ||
    !(await ctx.db.get(args.actorUserId))
  )
    throw new ConvexError({ code: "UPLOAD_ACTOR_DENIED" });
  const token = await contributionDelegation(ctx, args, true, "UPLOAD_DELEGATION_DENIED");
  await requireActiveClient(ctx, token, "UPLOAD_DELEGATION_DENIED");
  const requiredScope = mode === "owner" ? "assets:write" : "assets:contribute";
  if (!token.scopes.includes(requiredScope)) throw new ConvexError({ code: "UPLOAD_DELEGATION_DENIED", requiredScope });
}

export async function target(
  ctx: MutationCtx,
  actor: Id<"users">,
  profileId: Id<"profiles">,
  mode: "owner" | "contributor",
  placement: "profile_image" | "primary_logo" | "gallery",
  expected: number,
  newKitIntake = false,
) {
  const profile = await ctx.db.get(profileId);
  if (!profile || profile.updatedAt !== expected) throw new ConvexError({ code: "UPLOAD_TARGET_CHANGED" });
  if (mode === "contributor") return assertEligibleTarget(profile, "gallery", newKitIntake);
  if ((profile.profileType === "person" ? "profile_image" : "primary_logo") !== placement)
    throw new ConvexError({ code: "UPLOAD_PLACEMENT_INVALID" });
  if (profile.claimState === "unclaimed" || !(await userOwnsProfile(ctx.db, profileId, actor)))
    throw new ConvexError({ code: "UPLOAD_TARGET_DENIED" });
  return profile;
}

export function reservationByIntent(ctx: MutationCtx, intentId: Id<"profileAssetUploadIntents">) {
  return ctx.db
    .query("contributionUploadReservations")
    .withIndex("by_intentId", (q) => q.eq("intentId", intentId))
    .unique();
}

export async function reservation(ctx: MutationCtx, intentId: Id<"profileAssetUploadIntents">, args: Authority) {
  const row = await reservationByIntent(ctx, intentId);
  if (
    !row ||
    row.actorUserId !== args.actorUserId ||
    (!row.batchRevisionId && row.oauthClientId !== args.oauthClientId)
  )
    throw new ConvexError({ code: "UPLOAD_UNAVAILABLE" });
  await authorize(ctx, args, row.mode);
  await assertCapacityNotRevoked(ctx.db, row.actorUserId, row.createdAt);
  if (row.capacityRevokedAt !== undefined) throw new ConvexError({ code: "CONTRIBUTION_CAPACITY_REVOKED" });
  if (process.env.VRDEX_CONTRIBUTION_INTAKE_PAUSED === "true")
    throw new ConvexError({ code: "CONTRIBUTION_INTAKE_PAUSED" });
  if (row.batchRevisionId) {
    const rev = await ctx.db.get(row.batchRevisionId);
    if (!rev) throw new ConvexError({ code: "UPLOAD_BATCH_UNAVAILABLE" });
    if (row.receipt && (rev.kind !== undefined || !rev.payload)) {
      await requireContributionBatch(ctx, { ...args, batchId: rev.batchId }, true);
      // Terminal replay needs retained scope/ownership, not the private manifest.
      // Missing kind is not inferred from the reservation or receipt.
      if (rev.actorUserId !== args.actorUserId || rev.kind !== "media")
        throw new ConvexError({ code: "UPLOAD_BATCH_UNAVAILABLE" });
      return row;
    }
    // Unfinished work, or a legacy unpurged revision without retained kind,
    // still requires validation of the original manifest.
    await validateBatchMedia(ctx, args, String(rev.batchId), rev.itemKey, rev.revision, true);
  }
  return row;
}
