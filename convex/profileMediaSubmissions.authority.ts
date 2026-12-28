import { getAccountFeatureAccess } from "./_accountFeatures";
import { requireActiveBrowserSessionSubject } from "./_browserSessionAuthority";
import type { MutationCtx } from "./_generated/server";
import { reviewActorAttestationArgs, trustedReviewActor } from "./_mediaReview";
import { rebaseArgs } from "./profileMediaSubmissions.validators";
import { v, type ObjectType } from "convex/values";

export async function requireMediaAdministrator(ctx: MutationCtx) {
  const { user, subject } = await requireActiveBrowserSessionSubject(ctx);
  const access = await getAccountFeatureAccess(ctx.db, user._id);
  if (!access.superAdmin) throw new Error("Super admin access is required.");
  return { user, subject };
}

export const mcpRevisionArgs = {
  ...rebaseArgs,
  ...reviewActorAttestationArgs,
  actorUserId: v.id("users"),
};

export async function authorizedRevision(
  ctx: MutationCtx,
  input: ObjectType<typeof mcpRevisionArgs>,
  scope: "assets:review:write" | "assets:publish",
) {
  const {
    actorUserId,
    emailVerified,
    emailVerificationAttestedAt,
    oauthTokenId,
    oauthClientId,
    oauthResource,
    ...args
  } = input;
  const actor = await trustedReviewActor(
    ctx,
    actorUserId,
    { emailVerified, emailVerificationAttestedAt, oauthTokenId, oauthClientId, oauthResource },
    scope,
  );
  return { actor, args };
}
