import type { Doc } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { enqueueAttemptResolution } from "./_claimAnalytics";

export async function expireVerification(ctx: MutationCtx, attempt: Doc<"profileVerificationAttempts">, now: number) {
  await ctx.db.patch(attempt._id, {
    state: "expired",
    resolvedAt: now,
    resolutionReason: "expired",
    updatedAt: now,
  });
  const profile = await ctx.db.get(attempt.profileId);
  if (profile !== null) {
    await enqueueAttemptResolution(ctx, attempt, profile.profileType, "expired", now);
  }
  return { state: "expired" as const };
}
