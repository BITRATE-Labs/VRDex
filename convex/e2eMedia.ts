import { changeContributionCharge, localUploadModes } from "./_contributionCapacity";
import { internalMutation, internalQuery, type MutationCtx } from "./_generated/server";
import { isProfileFieldVisible } from "./_profileFieldVisibility";
import { queueProfileLinkDestinations } from "./_profileLinkDestinationCache";
import { getProfileBySlug } from "./_profileSlugs";
import { failReservation } from "./contributionUploads";
import {
  type FixtureReservation,
  fixture,
  fixtureArgs,
  guard,
  pendingFixtureUpload,
  rows,
  signedTransferSafeAfter,
} from "./e2eMedia.fixture";
import { publicDetailsActors } from "./e2eMedia.publication";

import { cleanupRows } from "./e2eMedia.scope";
import { v } from "convex/values";

export {
  makeRejectedFixtureDue,
  inspectRejectedFixtureDeletion,
  makePendingFixtureDue,
  inspectPendingFixtureCleanup,
} from "./e2eMedia.retention";
export {
  grantPublicationActors,
  publicDetailsFixture,
  assignReviewOwner,
  exercisePublicationGuards,
} from "./e2eMedia.publication";

export const findFixture = internalQuery({
  args: { secret: v.string(), runId: v.string() },
  handler: async (ctx, args) => {
    guard(args.secret);
    if (!/^media-[a-z0-9-]{1,32}$/.test(args.runId)) throw new Error("Invalid media run ID.");
    const profile = await getProfileBySlug(ctx.db, `media-test-${args.runId}`);
    if (profile === null) return { profileId: null };
    await fixture(ctx, { ...args, profileId: profile._id });
    return { profileId: profile._id };
  },
});

export const preflight = internalQuery({
  args: { secret: v.string(), cleanupOnly: v.optional(v.boolean()) },
  handler: async (_ctx, args) => {
    guard(args.secret);
    if (
      process.env.VRDEX_PROFILE_MEDIA_SUBMISSIONS_ENABLED !== "true" ||
      process.env.VRDEX_PROFILE_MEDIA_KIT_ENABLED !== "true" ||
      (!args.cleanupOnly && !localUploadModes().contributor) ||
      process.env.VRDEX_CONTRIBUTION_INTAKE_PAUSED === "true"
    )
      throw new Error("Media fixture flags are unavailable.");
    return { ready: true };
  },
});

export const inspect = internalQuery({
  args: fixtureArgs,
  handler: async (ctx, args) => {
    const profile = await fixture(ctx, args);
    const data = await rows(ctx, args.profileId);
    return {
      mediaKitEnabled: process.env.VRDEX_PROFILE_MEDIA_KIT_ENABLED === "true",
      mediaKitPublic: isProfileFieldVisible(profile, "mediaKit", "profile_page"),
      counts: {
        intents: data.intents.length,
        reservations: data.reservations.length,
        submissions: data.submissions.length,
        assets: data.assets.length,
        placements: data.placements.length,
      },
      submissions: data.submissions.map((s) => ({
        id: s._id,
        status: s.status,
        approvedAssetId: s.approvedAssetId,
      })),
      assets: data.assets.map((a) => ({
        id: a._id,
        state: a.state,
        visibility: a.visibility,
        source: a.source,
      })),
      placements: data.placements.map((p) => ({
        assetId: p.assetId,
        placement: p.placement,
        state: p.state,
      })),
    };
  },
});

// Only aggregate evidence leaves this fixture. Never return retained ledger rows.
export const inspectAudit = internalQuery({
  args: fixtureArgs,
  handler: async (ctx, args) => {
    await fixture(ctx, args);
    const contributor = await ctx.db
      .query("users")
      .withIndex("email", (q) => q.eq("email", `${args.runId}-contributor+clerk_test@e2e.vrdex.net`))
      .unique();
    if (!contributor?.clerkUserId || contributor.emailVerificationTime === undefined)
      throw new Error("Verified fixture contributor required.");
    const [audit, tools] = await Promise.all([
      ctx.db
        .query("apiWriteAuditEvents")
        .withIndex("by_actorUserId_createdAt", (q) => q.eq("actorUserId", contributor._id))
        .take(101),
      ctx.db
        .query("mcpToolEvents")
        .withIndex("by_actorUserId_createdAt", (q) => q.eq("actorUserId", contributor._id))
        .take(101),
    ]);
    if (audit.length > 100 || tools.length > 100) throw new Error("Audit fixture bound exceeded.");
    const common = [
      "_id",
      "_creationTime",
      "actorUserId",
      "ownerUserId",
      "oauthClientId",
      "oauthTokenId",
      "requestId",
      "idempotencyKeyHash",
      "targetProfileId",
      "targetEventId",
      "routeClass",
      "result",
      "createdAt",
    ];
    const auditKeys = new Set([
      ...common,
      "action",
      "actorKind",
      "mcpToolName",
      "resourceType",
      "targetIntentId",
      "targetSubmissionId",
      "assetIds",
    ]);
    const toolKeys = new Set([...common, "toolName", "eventType"]);
    const data = await rows(ctx, args.profileId);
    const privateValues = [
      ...data.submissions.flatMap((s) => [s.sourceUrl, s.privateReason, s.contributorNote]),
      ...data.intents.flatMap((i) => [
        i.uploadToken,
        i.storageKey,
        i.quarantineStorageKey,
        i.sourceStorageKey,
        i.downloadStorageKey,
      ]),
    ].filter((value): value is string => typeof value === "string" && value.length > 0);
    for (const [entries, allowed] of [
      [audit, auditKeys],
      [tools, toolKeys],
    ] as const) {
      for (const entry of entries) {
        const serialized = JSON.stringify(entry);
        if (
          Object.keys(entry).some((key) => !allowed.has(key)) ||
          /https?:\/\/|data:image\/|Bearer\s/i.test(serialized) ||
          privateValues.some((value) => serialized.includes(JSON.stringify(value).slice(1, -1)))
        )
          throw new Error("Audit redaction check failed.");
      }
    }
    const mediaAudit = audit.filter(
      (row) =>
        row.result === "accepted" &&
        row.action === "profile_media_submission_submitted" &&
        row.mcpToolName === "vrdex_profile_media_submit" &&
        row.targetProfileId === args.profileId,
    );
    const mediaTools = tools.filter((row) => row.toolName === "vrdex_profile_media_submit");
    return {
      auditRows: mediaAudit.length,
      toolRows: mediaTools.length,
      deniedToolRows: mediaTools.filter((row) => row.result === "denied").length,
      redacted: true,
    };
  },
});

async function revokeFixtureAccess(ctx: MutationCtx, data: Awaited<ReturnType<typeof cleanupRows>>, now: number) {
  // Freeze new submissions and ordinary owner authority before any external IO.
  await ctx.db.patch(data.profile._id, {
    publicationState: "draft_private",
    claimState: "unclaimed",
    updatedAt: now,
  });
  if (data.profile)
    await queueProfileLinkDestinations(ctx, { ...data.profile, publicationState: "draft_private" }, now);
  for (const owner of data.owners)
    await ctx.db.patch(owner._id, {
      state: "revoked",
      revokedAt: now,
      updatedAt: now,
    });
  for (const intent of data.intents)
    await ctx.db.patch(intent._id, {
      state: "expired",
      // Preserve the mint deadline so retries cannot delete a replayable S3 key.
      expiresAt: intent.issuer === "mcp_local" ? intent.expiresAt : now - 1,
      updatedAt: now,
    });
  for (const submission of data.submissions)
    await ctx.db.patch(submission._id, {
      status: "withdrawn",
      blobDeleteAfter: undefined,
      expiresAt: now - 1,
      updatedAt: now,
    });
}

export const prepareCleanup = internalMutation({
  args: fixtureArgs,
  handler: async (ctx, args) => {
    guard(args.secret);
    if (!/^media-[a-z0-9-]{1,32}$/.test(args.runId)) throw new Error("Invalid media run ID.");
    // A completed DELETE can lose its HTTP response. Absence is already the
    // desired terminal state; no object or unrelated row is touched on retry.
    if ((await ctx.db.get(args.profileId)) === null) {
      const remaining = await rows(ctx, args.profileId);
      if (Object.values(remaining).some((list) => list.length > 0)) {
        throw new Error("Missing fixture profile still has dependent rows.");
      }
      return { storageKeys: [], profileMissing: true };
    }
    const data = await cleanupRows(ctx, args, true);
    const now = Date.now();
    const safeDeleteAfter = signedTransferSafeAfter(data.intents);
    if (now >= safeDeleteAfter)
      for (const row of data.reservations)
        if (pendingFixtureUpload(data, row)) await failReservation(ctx, row, "UPLOAD_EXPIRED");
    await revokeFixtureAccess(ctx, data, now);
    return { storageKeys: data.storageKeys, profileMissing: false, safeDeleteAfter };
  },
});

async function releaseReservations(ctx: MutationCtx, reservations: FixtureReservation[]) {
  for (const row of reservations) {
    if (row.chargedBytes || row.processing)
      await changeContributionCharge(ctx.db, row, -row.chargedBytes, row.processing ? -1 : 0);
    if (row.publishedBytes) {
      const published = await ctx.db
        .query("contributionCapacity")
        .withIndex("by_scope", (q) => q.eq("scope", "published"))
        .unique();
      if (!published || published.bytes < row.publishedBytes) throw new Error("Fixture published charge is invalid.");
      await ctx.db.patch(published._id, { bytes: published.bytes - row.publishedBytes });
    }
    await ctx.db.delete(row._id);
  }
  for (const scope of [
    ...new Set(
      reservations.flatMap((row) => [`actor:${row.actorUserId}`, `target:${row.profileId}`, "deployment", "published"]),
    ),
  ]) {
    const capacity = await ctx.db
      .query("contributionCapacity")
      .withIndex("by_scope", (q) => q.eq("scope", scope))
      .unique();
    if (
      capacity?.bytes === 0 &&
      capacity.processing === 0 &&
      capacity.byteLimit === undefined &&
      capacity.processingLimit === undefined
    )
      await ctx.db.delete(capacity._id);
  }
}

export const finishCleanup = internalMutation({
  args: { ...fixtureArgs, deletedStorageKeys: v.array(v.string()) },
  handler: async (ctx, args) => {
    const data = await cleanupRows(ctx, args);
    if (
      data.profile.publicationState !== "draft_private" ||
      data.owners.some((o) => o.state === "active") ||
      data.intents.some((i) => i.state !== "expired") ||
      JSON.stringify(data.storageKeys) !== JSON.stringify([...new Set(args.deletedStorageKeys)].sort())
    )
      throw new Error("Fixture cleanup changed or was not prepared.");
    if (Date.now() < signedTransferSafeAfter(data.intents))
      throw new Error("Fixture signed transfer may still be valid.");
    const publicActors = await publicDetailsActors(ctx, args.runId);
    for (const actor of publicActors) {
      for (const owner of actor.owners) await ctx.db.delete(owner._id);
      if (actor.profile) await ctx.db.delete(actor.profile._id);
    }
    await releaseReservations(ctx, data.reservations);
    for (const row of [
      ...data.placements,
      ...data.assets,
      ...data.reviewRebases,
      ...data.reviewReceipts,
      ...data.publicationEvidence,
      ...data.publicationRestrictions,
      ...data.submissions,
      ...data.intents,
      ...data.refusalReceipts,
      ...data.featureGrants,
      ...data.batchRows,
    ])
      await ctx.db.delete(row._id);
    return { slug: data.profile.slug, deletedMedia: true, releasedReservations: data.reservations.length };
  },
});
