import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, type MutationCtx, type QueryCtx } from "./_generated/server";
import { getProfileBySlug } from "./_profileSlugs";
import { fixture, fixtureArgs, rows } from "./e2eMedia.fixture";
import { cleanupRows } from "./e2eMedia.scope";
import { v } from "convex/values";

async function verifiedActor(ctx: QueryCtx, runId: string, suffix: "contributor" | "reviewer") {
  const user = await ctx.db
    .query("users")
    .withIndex("email", (q) => q.eq("email", `${runId}-${suffix}+clerk_test@e2e.vrdex.net`))
    .unique();
  if (!user?.clerkUserId || user.emailVerificationTime === undefined)
    throw new Error("Verified fixture actor required.");
  return user;
}

async function grantActors(ctx: MutationCtx, runId: string, now: number) {
  const actors: Id<"users">[] = [];
  for (const [suffix, feature] of [
    ["contributor", "trusted_publisher"],
    ["reviewer", "media_reviewer"],
  ] as const) {
    const user = await verifiedActor(ctx, runId, suffix);
    actors.push(user._id);
    const previous = await ctx.db
      .query("accountFeatureGrants")
      .withIndex("by_userId_feature_state", (q) =>
        q.eq("userId", user._id).eq("feature", feature).eq("state", "active"),
      )
      .take(3);
    if (previous.length > 1 || previous.some((row) => row.grantedBy.tokenIdentifier !== `e2e:${runId}`))
      throw new Error("Unscoped fixture grant.");
    if (!previous.length)
      await ctx.db.insert("accountFeatureGrants", {
        userId: user._id,
        feature,
        state: "active",
        grantedAt: now,
        updatedAt: now,
        expiresAt: now + 60 * 60_000,
        grantedBy: { tokenIdentifier: `e2e:${runId}`, issuer: "vrdex:e2e", subject: runId },
      });
  }
  return actors;
}

async function assignSubmissions(
  ctx: MutationCtx,
  runId: string,
  profileId: Id<"profiles">,
  contributorId: Id<"users">,
  batchId: Id<"contributionBatches">,
  rowCount: number,
  now: number,
) {
  for (const submission of (await rows(ctx, profileId)).submissions) {
    if (submission.submitterUserId !== contributorId) throw new Error("Unscoped fixture contribution.");
    // Existing-asset replacements inherit the original contribution assignment.
    if (submission.requestKind === "identity_placement" && submission.candidateAssetId) continue;
    const attempt = await ctx.db
      .query("contributionItemAttempts")
      .withIndex("by_submissionId", (q) => q.eq("submissionId", submission._id))
      .unique();
    if (attempt) {
      const revision = await ctx.db.get(attempt.revisionId);
      if (revision?.batchId !== batchId || attempt.actorUserId !== contributorId)
        throw new Error("Unscoped fixture attempt.");
      continue;
    }
    const payload = JSON.stringify({ kind: "media" });
    const revisionId = await ctx.db.insert("contributionItemRevisions", {
      actorUserId: contributorId,
      batchId,
      itemKey: submission._id,
      revision: 1,
      payload,
      bytes: payload.length,
      createdAt: now,
    });
    await ctx.db.insert("contributionItemAttempts", {
      actorUserId: contributorId,
      revisionId,
      oauthClientId: `e2e:${runId}`,
      submissionId: submission._id,
      receipt: { operationId: submission._id, operationState: "committed" },
      createdAt: now,
    });
    rowCount++;
  }
  await ctx.db.patch(batchId, { rowCount });
}

export const grantPublicationActors = internalMutation({
  args: fixtureArgs,
  handler: async (ctx, args) => {
    const profile = await fixture(ctx, args);
    if (profile.claimState !== "unclaimed" || profile.publicationState !== "published")
      throw new Error("Unclaimed fixture required.");
    const now = Date.now();
    const [contributorId, reviewerId] = await grantActors(ctx, args.runId, now);
    let batch = await ctx.db
      .query("contributionBatches")
      .withIndex("by_actor_key", (q) => q.eq("actorUserId", contributorId!).eq("idempotencyKey", `e2e:${args.runId}`))
      .unique();
    const batchId =
      batch?._id ??
      (await ctx.db.insert("contributionBatches", {
        actorUserId: contributorId!,
        idempotencyKey: `e2e:${args.runId}`,
        label: args.runId,
        archived: false,
        rowCount: 0,
        createdAt: now,
      }));
    batch ??= await ctx.db.get(batchId);
    if (!batch || batch.archived || batch.rowCount > 20) throw new Error("Invalid fixture collection.");
    const assignment = await ctx.db
      .query("contributionBatchReviewers")
      .withIndex("by_batch_reviewer", (q) => q.eq("batchId", batchId).eq("reviewerUserId", reviewerId!))
      .unique();
    if (!assignment)
      await ctx.db.insert("contributionBatchReviewers", {
        batchId,
        reviewerUserId: reviewerId!,
        active: true,
        expiresAt: now + 60 * 60_000,
      });
    await assignSubmissions(ctx, args.runId, profile._id, contributorId!, batchId, batch.rowCount, now);
    return { granted: true, batchId };
  },
});

// Public history proof uses only the exact disposable actors and recorded fixture objects.
export async function publicDetailsActors(ctx: QueryCtx, runId: string) {
  const result = [];
  for (const suffix of ["contributor", "reviewer"] as const) {
    const user = await verifiedActor(ctx, runId, suffix);
    const profile = await getProfileBySlug(ctx.db, `${runId}-actor-${suffix}`);
    const owners = profile
      ? await ctx.db
          .query("profileOwners")
          .withIndex("by_profileId_state", (q) => q.eq("profileId", profile._id))
          .take(3)
      : [];
    if (
      profile &&
      (profile.creationSource !== "community" ||
        profile.sourceAttribution?.submitter.tokenIdentifier !== `e2e:${runId}` ||
        profile.sourceAttribution.submitter.issuer !== "vrdex:e2e" ||
        profile.sourceAttribution.submitter.subject !== runId ||
        owners.length !== 1 ||
        owners[0].userId !== user._id ||
        owners[0].roleKey !== "owner")
    )
      throw new Error("Exact public actor fixture required.");
    result.push({ suffix, user, profile, owners });
  }
  return result;
}

async function prepareActorProfiles(
  ctx: MutationCtx,
  runId: string,
  actors: Awaited<ReturnType<typeof publicDetailsActors>>,
  now: number,
) {
  for (const actor of actors) {
    if (!actor.profile) {
      const id = await ctx.db.insert("profiles", {
        profileType: "person",
        slug: `${runId}-actor-${actor.suffix}`,
        displayName: `Synthetic ${actor.suffix}`,
        sortName: `synthetic ${actor.suffix}`,
        aliases: [],
        tags: [],
        claimState: "claimed_verified",
        publicationState: "published",
        publicSurfacingState: "public",
        creationSource: "community",
        person: { roleTags: [] },
        updatedAt: now,
        sourceAttribution: {
          submittedAt: now,
          submitter: { tokenIdentifier: `e2e:${runId}`, issuer: "vrdex:e2e", subject: runId },
        },
      });
      await ctx.db.insert("profileOwners", {
        profileId: id,
        userId: actor.user._id,
        roleKey: "owner",
        state: "active",
        grantedAt: now,
        updatedAt: now,
      });
    }
  }
}

async function changeVisibility(ctx: MutationCtx, target: Doc<"profiles">, action: "hide" | "restore") {
  if (action === "restore" && target.publicSurfacingState === "public") return { changed: false };
  if (target.publicSurfacingState !== (action === "hide" ? "public" : "suppressed"))
    throw new Error("Exact fixture visibility required.");
  await ctx.db.patch(target._id, { publicSurfacingState: action === "hide" ? "suppressed" : "public" });
  return { changed: true };
}

async function ownerHistory(
  ctx: MutationCtx,
  target: Doc<"profiles">,
  assets: Doc<"profileAssets">[],
  source: Doc<"profileAssets">,
  actors: Awaited<ReturnType<typeof publicDetailsActors>>,
  runId: string,
  now: number,
) {
  const existing = assets.filter((asset) => asset.label === `${runId}-owner-history`);
  if (
    existing.length > 1 ||
    existing.some(
      (asset) =>
        asset.source !== "owner_authored" ||
        asset.sourceSubmissionId !== undefined ||
        asset.uploadedBy.issuer !== "vrdex:api" ||
        asset.uploadedBy.subject !== actors[0].user._id,
    )
  )
    throw new Error("Ambiguous fixture owner asset.");
  let ownerAssetId = existing[0]?._id;
  if (!ownerAssetId) {
    const contributor = actors.find((actor) => actor.suffix === "contributor");
    if (!contributor) throw new Error("Fixture contributor required.");
    ownerAssetId = await ctx.db.insert("profileAssets", {
      profileId: target._id,
      storageKey: source.storageKey,
      sourceStorageKey: source.sourceStorageKey,
      downloadStorageKey: source.downloadStorageKey,
      mimeType: source.mimeType,
      byteSize: source.byteSize,
      label: `${runId}-owner-history`,
      visibility: "public",
      source: "owner_authored",
      state: "active",
      uploadedBy: {
        issuer: "vrdex:api",
        subject: contributor.user._id,
        tokenIdentifier: `api:${contributor.user._id}`,
      },
      uploadedAt: now,
      updatedAt: now,
    });
    await ctx.db.insert("profileAssetPlacements", {
      profileId: target._id,
      assetId: ownerAssetId,
      placement: "gallery",
      position: 19,
      state: "active",
      updatedAt: now,
    });
  }
  return { ownerAssetId };
}

export const publicDetailsFixture = internalMutation({
  args: {
    ...fixtureArgs,
    action: v.union(v.literal("prepare"), v.literal("hide"), v.literal("restore")),
    assetId: v.optional(v.id("profileAssets")),
  },
  handler: async (ctx, args) => {
    const target = await fixture(ctx, args);
    if (target.publicationState !== "published" || target.claimState !== "unclaimed")
      throw new Error("Unclaimed fixture required.");
    if (args.action !== "prepare") return changeVisibility(ctx, target, args.action);
    if (target.publicSurfacingState !== "public" || !args.assetId) throw new Error("Public fixture asset required.");
    const data = await cleanupRows(ctx, args);
    const source = data.assets.find(
      (asset) => asset._id === args.assetId && asset.state === "active" && asset.visibility === "public",
    );
    if (!source || !data.submissions.some((row) => row.approvedAssetId === source._id && row.status === "approved"))
      throw new Error("Published fixture object required.");
    const now = Date.now();
    const actors = await publicDetailsActors(ctx, args.runId);
    await prepareActorProfiles(ctx, args.runId, actors, now);
    return ownerHistory(ctx, target, data.assets, source, actors, args.runId, now);
  },
});

export const assignReviewOwner = internalMutation({
  args: { ...fixtureArgs, reviewerEmail: v.string() },
  handler: async (ctx, args) => {
    const profile = await fixture(ctx, args);
    if (args.reviewerEmail !== `${args.runId}-reviewer+clerk_test@e2e.vrdex.net`)
      throw new Error("Run-linked reviewer required.");
    const user = await ctx.db
      .query("users")
      .withIndex("email", (q) => q.eq("email", args.reviewerEmail))
      .unique();
    if (!user?.clerkUserId || user.emailVerificationTime === undefined)
      throw new Error("Verified fixture reviewer required.");
    const { owners, submissions } = await rows(ctx, profile._id);
    if (profile.claimState !== "unclaimed" || owners.length || profile.publicationState !== "published")
      throw new Error("Unclaimed fixture required.");
    if (!submissions.some((s) => ["submitted", "approved"].includes(s.status) && s.submitterUserId !== user._id))
      throw new Error("A different contributor must submit first.");
    const now = Date.now();
    await ctx.db.insert("profileOwners", {
      profileId: profile._id,
      userId: user._id,
      roleKey: "owner",
      state: "active",
      grantedAt: now,
      updatedAt: now,
    });
    await ctx.db.patch(profile._id, {
      claimState: "claimed_unverified",
      claimedAt: now,
      updatedAt: now,
    });
    return { assigned: true };
  },
});

export const exercisePublicationGuards = internalMutation({
  args: {
    ...fixtureArgs,
    action: v.union(v.literal("edit_bio"), v.literal("reselect_primary"), v.literal("revoke_actors")),
  },
  handler: async (ctx, args) => {
    const profile = await fixture(ctx, args);
    if (
      profile.claimState !== "unclaimed" ||
      profile.publicationState !== "published" ||
      profile.publicSurfacingState !== "public"
    )
      throw new Error("Unclaimed fixture required.");
    const actors = await Promise.all(
      ["contributor", "reviewer"].map((suffix) =>
        ctx.db
          .query("users")
          .withIndex("email", (q) => q.eq("email", `${args.runId}-${suffix}+clerk_test@e2e.vrdex.net`))
          .unique(),
      ),
    );
    if (actors.some((user) => !user?.clerkUserId || user.emailVerificationTime === undefined))
      throw new Error("Verified fixture actors required.");
    const now = Date.now();
    if (args.action === "edit_bio")
      await ctx.db.patch(profile._id, {
        bio: "Synthetic unrelated biography edit",
        updatedAt: Math.max(now, profile.updatedAt + 1),
      });
    else if (args.action === "revoke_actors") {
      for (const [index, feature] of ["trusted_publisher", "media_reviewer"].entries()) {
        const grants = await ctx.db
          .query("accountFeatureGrants")
          .withIndex("by_userId_feature_state", (q) =>
            q
              .eq("userId", actors[index]!._id)
              .eq("feature", feature as "trusted_publisher" | "media_reviewer")
              .eq("state", "active"),
          )
          .take(2);
        if (grants.length !== 1 || grants[0].grantedBy.tokenIdentifier !== `e2e:${args.runId}`)
          throw new Error("Exact fixture grant required.");
        await ctx.db.patch(grants[0]._id, { state: "revoked", updatedAt: now });
      }
    } else {
      const primary = await ctx.db
        .query("profileAssetPlacements")
        .withIndex("by_profileId_placement_state_position", (q) =>
          q.eq("profileId", profile._id).eq("placement", "profile_image").eq("state", "active"),
        )
        .take(2);
      const data = await rows(ctx, profile._id);
      if (
        primary.length !== 1 ||
        !data.assets.some(
          (asset) => asset._id === primary[0].assetId && asset.state === "active" && asset.visibility === "public",
        ) ||
        !data.submissions.some(
          (submission) =>
            submission.submitterUserId === actors[0]!._id &&
            submission.status === "approved" &&
            submission.approvedAssetId === primary[0].assetId,
        )
      )
        throw new Error("Exact published fixture selection required.");
      await ctx.db.patch(primary[0]._id, {
        selectionActorUserId: actors[1]!._id,
        selectionOperationId: `e2e:${args.runId}:${crypto.randomUUID()}`,
        updatedAt: Math.max(now, primary[0].updatedAt + 1),
      });
    }
    return { changed: true };
  },
});
