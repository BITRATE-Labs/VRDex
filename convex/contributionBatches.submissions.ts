import {
  contributionItemInputSchema,
  type ContributionItemInput,
} from "../packages/api-contracts/src/contribution-batches";
import type { ContributionAuthority } from "./_contributionAuth";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { canReadProfile } from "./_profilePermissions";
import { createProfileSortName } from "./_profileSubmissions";
import { exceedsPublicProfileLimits, isSafePublicSeedImportField } from "./_seedImports";
import { applyContributionLinks, createCommunityProfileRecord } from "./profiles";

function safeFields(input: ContributionItemInput) {
  const fields =
    input.kind === "profile_links"
      ? [["outboundLinks", input.links]]
      : input.kind === "profile_create"
        ? Object.entries(input.profile).filter(([key]) => !["displayName", "profileType"].includes(key))
        : [];
  return fields.every(
    ([fieldKey, value]) =>
      isSafePublicSeedImportField({
        fieldKey: String(fieldKey),
        value,
        confidence: "high",
        reviewState: "accepted",
        visibility: "public",
      }) && !exceedsPublicProfileLimits({ fieldKey: String(fieldKey), value }),
  );
}

export async function replaySubmission(
  ctx: MutationCtx,
  kind: ContributionItemInput["kind"],
  rev: Doc<"contributionItemRevisions">,
  old: Doc<"contributionItemAttempts">,
) {
  if (kind === "media" && old.submissionId && rev.payload) {
    const media = await ctx.db.get(old.submissionId);
    const input = contributionItemInputSchema.parse(JSON.parse(rev.payload));
    if (media?.status === "upload_pending")
      return {
        operationId: String(rev._id),
        operationState: "in_progress" as const,
        code: input.kind === "media" && input.transport === "url" ? "URL_UPLOAD_REQUIRED" : "UPLOAD_REQUIRED",
      };
  }
  return old.receipt;
}

async function submissionRefusal(ctx: MutationCtx, input: ContributionItemInput) {
  let code: string | undefined;
  if (input.source.publication !== "public_allowed") code = "SOURCE_PRIVATE";
  if (!safeFields(input)) code = "SOURCE_UNSAFE";
  if (input.kind === "profile_create") {
    const matches = await ctx.db
      .query("profiles")
      .withIndex("by_profileType_sortName", (q) =>
        q.eq("profileType", input.profile.profileType).eq("sortName", createProfileSortName(input.profile.displayName)),
      )
      .take(1);
    if (input.identity.resolution !== "new_identity" || matches.length) code = "NEEDS_REVIEW";
  }
  return code;
}

async function applyProfile(
  ctx: MutationCtx,
  args: ContributionAuthority,
  input: ContributionItemInput,
  code?: string,
) {
  let profileId: Id<"profiles"> | undefined, profileUpdatedAt: number | undefined;
  if (!code) {
    if (input.kind === "profile_create")
      profileId = (
        await createCommunityProfileRecord(
          ctx,
          input.profile,
          {
            issuer: "vrdex:api",
            subject: String(args.actorUserId),
            tokenIdentifier: `api:${args.actorUserId}`,
          },
          args.actorUserId,
        )
      ).profileId;
    if (input.kind === "profile_links") {
      const targetId = ctx.db.normalizeId("profiles", input.profileId),
        profile = targetId ? await ctx.db.get(targetId) : null;
      if (!profile || !canReadProfile("public", profile) || profile.claimState !== "unclaimed")
        code = "BATCH_TARGET_UNAVAILABLE";
      else if (profile.updatedAt !== input.expectedUpdatedAt) code = "PROFILE_CHANGED";
      else
        profileId = (await applyContributionLinks(ctx, profile, args.actorUserId, input.expectedUpdatedAt, input.links))
          ._id;
    }
    if (profileId) profileUpdatedAt = (await ctx.db.get(profileId))!.updatedAt;
  }
  return { profileId, profileUpdatedAt, code };
}

export async function completeSubmission(
  ctx: MutationCtx,
  args: ContributionAuthority,
  rev: Doc<"contributionItemRevisions">,
  input: ContributionItemInput,
) {
  const refusal = await submissionRefusal(ctx, input);
  if (input.kind === "media" && !refusal)
    return {
      operationId: String(rev._id),
      operationState: "in_progress" as const,
      code: input.transport === "local" ? "UPLOAD_REQUIRED" : "URL_UPLOAD_REQUIRED",
    };
  const { profileId, profileUpdatedAt, code } = await applyProfile(ctx, args, input, refusal);
  const receipt = {
    operationId: String(rev._id),
    operationState: code ? ("refused" as const) : ("committed" as const),
    ...(code ? { code } : {}),
    ...(profileId ? { resourceId: String(profileId) } : {}),
  };
  // No catch after publication: any unexpected failure rolls the entire transaction back.
  await ctx.db.insert("contributionItemAttempts", {
    actorUserId: args.actorUserId,
    revisionId: rev._id,
    oauthClientId: args.oauthClientId,
    receipt,
    ...(profileId ? { profileId, profileUpdatedAt } : {}),
    createdAt: Date.now(),
  });
  return receipt;
}
