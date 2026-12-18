import type { Id } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import {
  committedUploadWithLegacyToken,
  type FixtureIntent,
  fixture,
  pendingFixtureUpload,
  rows,
} from "./e2eMedia.fixture";

type FixtureRows = Awaited<ReturnType<typeof rows>>;

type FixtureRun = { secret: string; runId: string; profileId: Id<"profiles"> };

function assertStorageIdle(data: FixtureRows, allowPendingLocal: boolean) {
  // An expired DB lease does not fence the importer's captured S3 credentials
  // or object keys. Keep failed workers fail-closed until their storage work is
  // known to have stopped; age alone cannot make external deletion safe.
  if (
    data.intents.some((i) => i.processingToken !== undefined) ||
    data.reservations.some(
      (r) =>
        (r.processing && !(allowPendingLocal && pendingFixtureUpload(data, r))) ||
        r.state === "processing" ||
        (r.processingToken !== undefined && !committedUploadWithLegacyToken(data, r)) ||
        r.signingToken !== undefined ||
        r.cleanupToken !== undefined ||
        r.cleanupLeaseUntil !== undefined,
    ) ||
    data.submissions.some((s) => s.blobCleanupToken !== undefined || s.legalHoldAt !== undefined)
  )
    throw new Error("Media fixture has active storage work or a legal hold.");
}

async function checkUploadReservations(ctx: QueryCtx, data: FixtureRows, args: FixtureRun) {
  for (const reservation of data.reservations) {
    const actor = await ctx.db.get(reservation.actorUserId);
    if (
      reservation.profileId !== args.profileId ||
      reservation.mode !== "contributor" ||
      reservation.batchRevisionId !== undefined ||
      reservation.allowanceId !== undefined ||
      actor?.email !== `${args.runId}-contributor+clerk_test@e2e.vrdex.net` ||
      !data.intents.some(
        (intent) =>
          intent._id === reservation.intentId &&
          data.submissions.some(
            (submission) =>
              submission.uploadIntentId === intent._id && submission.submitterUserId === reservation.actorUserId,
          ),
      )
    )
      throw new Error("Non-fixture upload reservation.");
  }
}
async function checkFixtureActors(ctx: QueryCtx, data: FixtureRows, args: FixtureRun) {
  for (const submission of data.submissions) {
    const user = await ctx.db.get(submission.submitterUserId);
    if (user?.email !== `${args.runId}-contributor+clerk_test@e2e.vrdex.net`)
      throw new Error("Non-fixture contributor found.");
    if (submission.uploadIntentId && !data.intents.some((i) => i._id === submission.uploadIntentId))
      throw new Error("Unscoped fixture intent.");
  }
  await checkUploadReservations(ctx, data, args);
  for (const owner of data.owners) {
    const user = await ctx.db.get(owner.userId);
    if (user?.email !== `${args.runId}-reviewer+clerk_test@e2e.vrdex.net`) throw new Error("Non-fixture owner found.");
  }
}

function recordIntentKeys(keys: Set<string>, intent: FixtureIntent, data: FixtureRows) {
  if (intent.purpose !== "community_proposal" || !data.submissions.some((s) => s.uploadIntentId === intent._id))
    throw new Error("Non-proposal fixture intent.");
  const date = new Date(intent.createdAt).toISOString().slice(0, 10);
  const token = intent.uploadToken.slice(0, 24);
  if (!/^[a-zA-Z0-9_-]+$/.test(token)) throw new Error("Invalid fixture storage token.");
  for (const key of [
    intent.storageKey,
    intent.quarantineStorageKey,
    intent.sourceStorageKey,
    intent.downloadStorageKey,
  ]) {
    if (!key) continue;
    if (
      key.includes("..") ||
      !(
        key.startsWith(`profile-assets/${date}/${token}/`) ||
        key.startsWith(`profile-assets/quarantine/${date}/${token}/`) ||
        (intent.issuer === "mcp_local" &&
          key === intent.quarantineStorageKey &&
          /^profile-assets\/quarantine\/local\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
            key,
          ))
      )
    )
      throw new Error("Unscoped fixture storage key.");
    keys.add(key);
  }
}

function fixtureStorageKeys(data: FixtureRows) {
  const keys = new Set<string>();
  // The DB relationship alone is insufficient: every object must also live
  // beneath the random upload token and creation date of a scoped intent.
  // Approved assets may reference only those exact recorded intent keys.
  for (const intent of data.intents) recordIntentKeys(keys, intent, data);
  for (const asset of data.assets) {
    if (
      ![asset.storageKey, asset.sourceStorageKey, asset.downloadStorageKey].every(
        (key) => key === undefined || keys.has(key),
      )
    )
      throw new Error("Unscoped fixture asset.");
  }
  if (data.placements.some((p) => !data.assets.some((a) => a._id === p.assetId)))
    throw new Error("Unscoped fixture placement.");
  return [...keys].sort();
}

async function cleanupActors(ctx: QueryCtx, args: FixtureRun) {
  const contributor = await ctx.db
    .query("users")
    .withIndex("email", (q) => q.eq("email", `${args.runId}-contributor+clerk_test@e2e.vrdex.net`))
    .unique();
  const reviewer = await ctx.db
    .query("users")
    .withIndex("email", (q) => q.eq("email", `${args.runId}-reviewer+clerk_test@e2e.vrdex.net`))
    .unique();
  const disposableActors = new Set([contributor?._id, reviewer?._id]);
  const featureGrants = (
    await Promise.all(
      [...disposableActors]
        .filter((id): id is Id<"users"> => id !== undefined)
        .map(async (userId) =>
          (
            await Promise.all(
              (["trusted_publisher", "media_reviewer"] as const).flatMap((feature) =>
                (["active", "revoked"] as const).map((state) =>
                  ctx.db
                    .query("accountFeatureGrants")
                    .withIndex("by_userId_feature_state", (q) =>
                      q.eq("userId", userId).eq("feature", feature).eq("state", state),
                    )
                    .take(3),
                ),
              ),
            )
          ).flat(),
        ),
    )
  ).flat();
  if (featureGrants.length > 2 || featureGrants.some((row) => row.grantedBy.tokenIdentifier !== `e2e:${args.runId}`))
    throw new Error("Unscoped media fixture feature grant.");
  return { contributor, reviewer, disposableActors, featureGrants };
}

async function scopedAssignment(
  ctx: QueryCtx,
  args: FixtureRun,
  data: FixtureRows,
  actors: Awaited<ReturnType<typeof cleanupActors>>,
) {
  const { contributor, reviewer } = actors;
  const batch = contributor
    ? await ctx.db
        .query("contributionBatches")
        .withIndex("by_actor_key", (q) =>
          q.eq("actorUserId", contributor._id).eq("idempotencyKey", `e2e:${args.runId}`),
        )
        .unique()
    : null;
  const revisions = batch
    ? await ctx.db
        .query("contributionItemRevisions")
        .withIndex("by_batch_key_revision", (q) => q.eq("batchId", batch._id))
        .take(21)
    : [];
  const assignments = batch
    ? await ctx.db
        .query("contributionBatchReviewers")
        .withIndex("by_batch_reviewer", (q) => q.eq("batchId", batch._id))
        .take(3)
    : [];
  const attempts = (
    await Promise.all(
      revisions.map((revision) =>
        ctx.db
          .query("contributionItemAttempts")
          .withIndex("by_revision", (q) => q.eq("revisionId", revision._id))
          .take(2),
      ),
    )
  ).flat();
  if (
    revisions.length > 20 ||
    attempts.length !== revisions.length ||
    assignments.length > 1 ||
    assignments.some((row) => row.reviewerUserId !== reviewer?._id) ||
    revisions.some((row) => row.actorUserId !== contributor?._id || row.legalHoldAt !== undefined) ||
    attempts.some(
      (row) =>
        row.actorUserId !== contributor?._id ||
        row.oauthClientId !== `e2e:${args.runId}` ||
        !data.submissions.some((submission) => submission._id === row.submissionId),
    )
  )
    throw new Error("Unscoped media fixture assignment.");
  return [...attempts, ...revisions, ...assignments, ...(batch ? [batch] : [])];
}

async function scopedReviews(
  ctx: QueryCtx,
  args: FixtureRun,
  data: FixtureRows,
  actors: Awaited<ReturnType<typeof cleanupActors>>,
) {
  const { disposableActors, contributor } = actors;
  const reviewRows = await Promise.all(
    data.submissions.map(async (submission) => {
      const [rebases, reviewReceipts, publicationEvidence] = await Promise.all([
        ctx.db
          .query("mediaReviewRebases")
          .withIndex("by_submissionId", (q) => q.eq("submissionId", submission._id))
          .take(21),
        ctx.db
          .query("mediaReviewReceipts")
          .withIndex("by_submissionId", (q) => q.eq("submissionId", submission._id))
          .take(21),
        ctx.db
          .query("mediaPublicationEvidence")
          .withIndex("by_submissionId", (q) => q.eq("submissionId", submission._id))
          .take(21),
      ]);
      if (
        rebases.length > 20 ||
        reviewReceipts.length > 20 ||
        publicationEvidence.length > 20 ||
        [...rebases, ...reviewReceipts, ...publicationEvidence].some((row) => !disposableActors.has(row.actorUserId))
      )
        throw new Error("Unscoped media fixture review row.");
      return { rebases, reviewReceipts, publicationEvidence };
    }),
  );
  const submissionIds = new Set(data.submissions.map((row) => row._id));
  const publicationRestrictions = await ctx.db
    .query("mediaPublicationRestrictions")
    .withIndex("by_profileId_kind", (q) => q.eq("profileId", args.profileId))
    .take(21);
  if (
    publicationRestrictions.length > 20 ||
    publicationRestrictions.some(
      (row) => !submissionIds.has(row.submissionId) || !disposableActors.has(row.actorUserId),
    )
  )
    throw new Error("Unscoped media fixture publication restriction.");
  // Refusal receipts have no profile ID, so the exact disposable actor is the
  // boundary. Normal account cleanup does not remove this idempotency namespace.
  const refusalReceipts =
    contributor === null
      ? []
      : await ctx.db
          .query("mcpProfileMediaSubmissionRefusalReceipts")
          .withIndex("by_actor_client_key", (q) => q.eq("actorUserId", contributor._id))
          .take(21);
  if (refusalReceipts.length > 20) throw new Error("Media fixture receipt bound exceeded.");
  return {
    refusalReceipts,
    publicationRestrictions,
    reviewRebases: reviewRows.flatMap((row) => row.rebases),
    reviewReceipts: reviewRows.flatMap((row) => row.reviewReceipts),
    publicationEvidence: reviewRows.flatMap((row) => row.publicationEvidence),
  };
}

export async function cleanupRows(
  ctx: QueryCtx,
  args: { secret: string; runId: string; profileId: Id<"profiles"> },
  allowPendingLocal = false,
) {
  const profile = await fixture(ctx, args);
  const data = await rows(ctx, profile._id);
  assertStorageIdle(data, allowPendingLocal);
  await checkFixtureActors(ctx, data, args);
  const storageKeys = fixtureStorageKeys(data);
  const actors = await cleanupActors(ctx, args);
  const batchRows = await scopedAssignment(ctx, args, data, actors);
  const reviews = await scopedReviews(ctx, args, data, actors);
  return { profile, ...data, ...reviews, featureGrants: actors.featureGrants, batchRows, storageKeys };
}
