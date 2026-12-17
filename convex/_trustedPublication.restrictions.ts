import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";

function profileRestriction(ctx: Pick<QueryCtx, "db">, profileId: Id<"profiles">, kind: "identity" | "dispute") {
  return ctx.db
    .query("mediaPublicationRestrictions")
    .withIndex("by_profileId_kind", (q) => q.eq("profileId", profileId).eq("kind", kind))
    .first();
}
function contentRestriction(
  ctx: Pick<QueryCtx, "db">,
  contentSha256: string | undefined,
  kind: "rejection" | "suppression",
) {
  return contentSha256
    ? ctx.db
        .query("mediaPublicationRestrictions")
        .withIndex("by_contentSha256_kind", (q) => q.eq("contentSha256", contentSha256).eq("kind", kind))
        .first()
    : null;
}

// Review versions hash restrictions in this order. Preserve it on replay.
export function reviewRestrictionReads(ctx: Pick<QueryCtx, "db">, profileId: Id<"profiles">, contentSha256?: string) {
  return [
    profileRestriction(ctx, profileId, "identity"),
    profileRestriction(ctx, profileId, "dispute"),
    contentRestriction(ctx, contentSha256, "rejection"),
    contentRestriction(ctx, contentSha256, "suppression"),
  ] as const;
}

export async function publicationRestrictions(
  ctx: Pick<QueryCtx, "db">,
  profileId: Id<"profiles">,
  contentSha256?: string,
) {
  return Promise.all([
    profileRestriction(ctx, profileId, "identity"),
    profileRestriction(ctx, profileId, "dispute"),
    contentRestriction(ctx, contentSha256, "suppression"),
    contentRestriction(ctx, contentSha256, "rejection"),
  ]);
}

export async function recordPublicationRestriction(
  ctx: MutationCtx,
  submission: Doc<"profileMediaSubmissions">,
  actorUserId: Doc<"users">["_id"],
  kind: "rejection" | "suppression" | "dispute" | "identity",
) {
  return ctx.db.insert("mediaPublicationRestrictions", {
    profileId: submission.profileId,
    contentSha256: submission.contentSha256,
    submissionId: submission._id,
    actorUserId,
    kind,
    correctionOfOperationId: submission.publicationOperationId,
    createdAt: Date.now(),
  });
}
