import { localUploadRequestSchema } from "../packages/api-contracts/src/media-upload";
import {
  changeContributionCharge,
  contributionChargeRefusal,
  effectiveContributionPolicy,
  insertMediaSubmission,
  reservationBytes,
} from "./_contributionCapacity";
import type { Doc } from "./_generated/dataModel";
import { internalMutation, type MutationCtx } from "./_generated/server";
import {
  assertProfileAssetIntentCapacity,
  createProfileAssetUploadIntentRecord,
  getProfileMediaVersion,
  normalizeProfileAssetSourceUrl,
} from "./_profileAssets";
import { linkBatchMedia, validateBatchMedia } from "./contributionBatches";
import { authorityArgs, authorize, target, uploadReceiptValidator } from "./contributionUploads.authorization";
import {
  assertSubmissionRateLimits,
  openSubmissionCountForProfile,
  openSubmissionCountForUser,
} from "./profileMediaSubmissions.policy";
import { ConvexError, type ObjectType, v } from "convex/values";

const beginArgs = {
  ...authorityArgs,
  signingToken: v.optional(v.string()),
  mode: v.union(v.literal("owner"), v.literal("contributor")),
  profileId: v.id("profiles"),
  expectedUpdatedAt: v.number(),
  placement: v.union(v.literal("profile_image"), v.literal("primary_logo"), v.literal("gallery")),
  contentType: v.string(),
  byteLength: v.number(),
  sha256: v.string(),
  credit: v.string(),
  sourceUrl: v.optional(v.string()),
  sourceDescription: v.optional(v.string()),
  batchId: v.optional(v.string()),
  itemKey: v.optional(v.string()),
  expectedItemRevision: v.optional(v.number()),
  idempotencyKey: v.string(),
};

type Begin = ObjectType<typeof beginArgs>;

type UploadRequest = ReturnType<typeof localUploadRequestSchema.parse>;

type Linked = Awaited<ReturnType<typeof validateBatchMedia>>;

type Start = {
  ctx: MutationCtx;
  args: Begin;
  request: UploadRequest;
  linked: Linked | null;
  fingerprint: string;
  sourceUrl: string | undefined;
};

type Reservation = Doc<"contributionUploadReservations">;

type Target = Awaited<ReturnType<typeof target>>;

async function requestedBatch(ctx: MutationCtx, args: Begin, request: UploadRequest) {
  const hasBatch =
    request.batchId !== undefined || request.itemKey !== undefined || request.expectedItemRevision !== undefined;
  if (
    hasBatch &&
    (!request.batchId ||
      !request.itemKey ||
      request.expectedItemRevision === undefined ||
      request.mode !== "contributor")
  )
    throw new ConvexError({ code: "UPLOAD_BATCH_UNAVAILABLE" });
  const linked = hasBatch
    ? await validateBatchMedia(ctx, args, request.batchId!, request.itemKey!, request.expectedItemRevision!, true)
    : null;
  return linked;
}

function assertBatchInput(linked: Linked | null, request: UploadRequest) {
  if (linked) {
    if (
      linked.profileId !== request.profileId ||
      linked.expectedUpdatedAt !== request.expectedUpdatedAt ||
      linked.input.placement !== request.placement ||
      linked.input.sha256 !== request.sha256 ||
      linked.input.byteLength !== request.byteLength ||
      linked.input.contentType !== request.contentType ||
      linked.input.credit !== request.credit ||
      linked.input.sourceUrl !== request.sourceUrl ||
      linked.input.source.description !== request.sourceDescription
    )
      throw new ConvexError({ code: "UPLOAD_BATCH_CONFLICT" });
  }
}

async function startRequest(ctx: MutationCtx, args: Begin): Promise<Start> {
  const {
    actorUserId: _actor,
    oauthClientId: _client,
    oauthTokenId: _token,
    emailVerified: _verified,
    emailVerificationAttestedAt: _at,
    signingToken,
    ...input
  } = args;
  if (signingToken !== undefined && (!signingToken || signingToken.length > 128))
    throw new ConvexError({ code: "UPLOAD_INPUT_INVALID" });
  const request = localUploadRequestSchema.parse(input);
  await authorize(ctx, args, request.mode);
  const linked = await requestedBatch(ctx, args, request);
  assertBatchInput(linked, request);
  const sourceUrl = normalizeProfileAssetSourceUrl(request.sourceUrl);
  if (!sourceUrl && !request.sourceDescription) throw new ConvexError({ code: "UPLOAD_PROVENANCE_REQUIRED" });
  const fingerprint = JSON.stringify(request);
  return { ctx, args, request, linked, sourceUrl, fingerprint };
}

async function priorAdmissionRefusal({ ctx, args: { actorUserId, oauthClientId }, request, fingerprint }: Start) {
  const priorRefusal = await ctx.db
    .query("contributionAdmissionRefusals")
    .withIndex("by_actor_client_key", (q) =>
      q.eq("actorUserId", actorUserId).eq("clientId", oauthClientId).eq("key", request.idempotencyKey),
    )
    .unique();
  if (priorRefusal) {
    if (priorRefusal.fingerprint !== fingerprint) throw new ConvexError({ code: "UPLOAD_IDEMPOTENCY_CONFLICT" });
    return { receipt: priorRefusal.receipt };
  }
}

async function refuse(
  { ctx, args: { actorUserId, oauthClientId }, request, fingerprint, linked }: Start,
  code: string,
) {
  const refusals = await ctx.db
    .query("contributionAdmissionRefusals")
    .withIndex("by_actor_client_key", (q) => q.eq("actorUserId", actorUserId))
    .paginate({ cursor: null, numItems: 256, maximumRowsRead: 256, maximumBytesRead: 8 * 1024 * 1024 });
  if (refusals.page.length >= 256 || !refusals.isDone || refusals.pageStatus === "SplitRequired")
    throw new ConvexError({ code: "UPLOAD_REFUSAL_RECEIPT_LIMIT" });
  const result = {
    operationId: crypto.randomUUID(),
    operationState: "refused" as const,
    code,
  };
  await ctx.db.insert("contributionAdmissionRefusals", {
    actorUserId,
    clientId: oauthClientId,
    key: request.idempotencyKey,
    fingerprint,
    receipt: result,
    createdAt: Date.now(),
  });
  if (linked)
    await ctx.db.insert("contributionItemAttempts", {
      actorUserId,
      revisionId: linked.revision._id,
      oauthClientId,
      receipt: result,
      createdAt: Date.now(),
    });
  return { receipt: result };
}

async function findReservation({ ctx, args: { actorUserId, oauthClientId }, request, linked }: Start) {
  let old = await ctx.db
    .query("contributionUploadReservations")
    .withIndex("by_actor_client_key", (q) =>
      q.eq("actorUserId", actorUserId).eq("oauthClientId", oauthClientId).eq("idempotencyKey", request.idempotencyKey),
    )
    .unique();
  if (linked) {
    const previous = await ctx.db
      .query("contributionItemAttempts")
      .withIndex("by_revision", (q) => q.eq("revisionId", linked.revision._id))
      .unique();
    if (previous) {
      if (previous.receipt.operationState === "refused") return { receipt: previous.receipt };
      if (!previous.intentId) throw new ConvexError({ code: "UPLOAD_BATCH_UNAVAILABLE" });
      old = await ctx.db
        .query("contributionUploadReservations")
        .withIndex("by_intentId", (q) => q.eq("intentId", previous.intentId!))
        .unique();
    }
  }
  return { old };
}

async function assertReservation({ ctx, linked, fingerprint }: Start, old: Reservation | null) {
  if (old && linked && old.batchRevisionId !== linked.revision._id)
    throw new ConvexError({ code: "UPLOAD_BATCH_CONFLICT" });
  if (linked && !old && (await ctx.db.get(linked.revision.batchId))?.archived)
    throw new ConvexError({ code: "BATCH_ARCHIVED" });
  if (old && !linked && old.fingerprint !== fingerprint) throw new ConvexError({ code: "UPLOAD_IDEMPOTENCY_CONFLICT" });
}

async function resumeReservation(ctx: MutationCtx, old: Reservation) {
  if (old.state !== "pending" || old.expiresAt <= Date.now()) throw new ConvexError({ code: "UPLOAD_UNAVAILABLE" });
  // Only the first request may issue a target until its signing outcome is
  // recorded. A failed concurrent request must not cancel a usable target.
  if (old.signingToken)
    return {
      receipt: {
        operationId: String(old.intentId),
        operationState: "in_progress" as const,
      },
    };
  const intent = await ctx.db.get(old.intentId);
  if (!intent?.quarantineStorageKey) throw new ConvexError({ code: "UPLOAD_UNAVAILABLE" });
  return {
    intentId: old.intentId,
    expiresAt: old.expiresAt,
    quarantineStorageKey: intent.quarantineStorageKey,
    contentType: old.declaredType,
    byteLength: old.declaredBytes,
  };
}

async function uploadCapacity(start: Start, profile: Target, now: number) {
  const {
    ctx,
    args: { actorUserId },
    request,
  } = start;
  const policy = await effectiveContributionPolicy(ctx.db, actorUserId);
  const charge = reservationBytes(request.byteLength);
  const refusal = await contributionChargeRefusal(ctx.db, { actorUserId, profileId: profile._id }, charge, 1);
  if (refusal) return refuse(start, refusal);
  if (request.mode === "contributor") {
    if (
      policy.limits.openActor !== null &&
      (await openSubmissionCountForUser(ctx, actorUserId, now)) >= policy.limits.openActor
    )
      return refuse(start, "CONTRIBUTION_ACTOR_OPEN_LIMIT");
    if (
      policy.limits.openTarget !== null &&
      (await openSubmissionCountForProfile(ctx, profile._id, now)) >= policy.limits.openTarget
    )
      return refuse(start, "CONTRIBUTION_TARGET_OPEN_LIMIT");
    try {
      await assertSubmissionRateLimits(ctx, actorUserId, profile._id, now);
    } catch {
      return refuse(start, "CONTRIBUTION_ROLLING_LIMIT");
    }
  } else await assertProfileAssetIntentCapacity(ctx.db, profile._id, now);
  return { charge };
}

async function reserveUpload(start: Start, profile: Target, now: number, charge: number) {
  const { ctx, args, sourceUrl, linked, request, fingerprint } = start;
  const { actorUserId, oauthClientId, signingToken } = args;
  await changeContributionCharge(ctx.db, { actorUserId, profileId: profile._id, ledgerVersion: 1 }, charge, 1, false);
  const subject = {
    issuer: "vrdex:api",
    subject: String(actorUserId),
    tokenIdentifier: `api:${actorUserId}`,
  };
  const expiresAt = now + 10 * 60 * 1000;
  const submissionId =
    request.mode === "owner"
      ? undefined
      : await insertMediaSubmission(ctx.db, {
          profileId: profile._id,
          targetProfileSlug: profile.slug,
          targetProfileDisplayName: profile.displayName,
          submitterUserId: actorUserId,
          submitter: subject,
          requestKind: "kit_asset",
          requestedPlacement: "gallery",
          sourceUrl,
          sourceKind: "local",
          sourceDescription: request.sourceDescription,
          credit: request.credit,
          status: "upload_pending",
          targetProfileUpdatedAt: profile.updatedAt,

          expiresAt,
          createdAt: now,
          updatedAt: now,
        });
  const intent = await createProfileAssetUploadIntentRecord(ctx.db, {
    requestedBy: subject,
    targetProfileId: profile._id,
    targetSubmissionId: submissionId,
    originalFileName: "local-image",
    mimeType: request.contentType,
    byteSize: request.byteLength,
    credit: request.credit,
    ...(request.mode === "owner" ? {} : { label: "Image" }),
    sourceUrl,
    placements: [request.mode === "owner" ? request.placement : "gallery"],
    source: request.mode === "owner" ? "owner_authored" : "community_submitted",
    purpose: request.mode === "owner" ? "owner_publish" : "community_proposal",
    now,
  });
  await ctx.db.patch(intent.intentId, {
    issuer: "mcp_local",
    expiresAt,
    // Never derive quarantine from the legacy token or a final key.
    quarantineStorageKey: `profile-assets/quarantine/local/${crypto.randomUUID()}`,
    mcpExpectedMediaVersion: request.mode === "owner" ? await getProfileMediaVersion(ctx.db, profile._id) : undefined,
  });
  if (submissionId) await ctx.db.patch(submissionId, { uploadIntentId: intent.intentId });
  await ctx.db.insert("contributionUploadReservations", {
    intentId: intent.intentId,
    ledgerVersion: 1,
    actorUserId,
    ...(linked ? { batchRevisionId: linked.revision._id } : {}),
    profileId: profile._id,
    oauthClientId,
    idempotencyKey: request.idempotencyKey,
    fingerprint,
    mode: request.mode,
    expectedUpdatedAt: request.expectedUpdatedAt,
    declaredBytes: request.byteLength,
    declaredType: request.contentType,
    sha256: request.sha256,
    chargedBytes: charge,
    quarantineBytes: request.byteLength,
    processing: true,
    signingToken,
    state: "pending",
    expiresAt,
    cleanupAfter: expiresAt + 24 * 60 * 60 * 1000,
    createdAt: now,
  });
  if (linked && submissionId) await linkBatchMedia(ctx, args, linked.revision._id, intent.intentId, submissionId);
  const stored = (await ctx.db.get(intent.intentId))!;
  return {
    intentId: intent.intentId,
    expiresAt,
    quarantineStorageKey: stored.quarantineStorageKey!,
    contentType: request.contentType,
    byteLength: request.byteLength,
  };
}

export const begin = internalMutation({
  args: beginArgs,
  returns: v.union(
    v.object({ receipt: uploadReceiptValidator }),
    v.object({
      intentId: v.id("profileAssetUploadIntents"),
      expiresAt: v.number(),
      quarantineStorageKey: v.string(),
      contentType: v.string(),
      byteLength: v.number(),
    }),
  ),
  handler: async (ctx, args) => {
    const start = await startRequest(ctx, args);
    const { request } = start;
    const { actorUserId } = args;
    const prior = await priorAdmissionRefusal(start);
    if (prior) return prior;
    const lookup = await findReservation(start);
    if (lookup.receipt) return { receipt: lookup.receipt };
    const { old } = lookup;
    await assertReservation(start, old);
    if (old?.receipt) {
      // Replay uses current authority, while the original expected version may
      // have changed because this very command published the asset.
      const current = await ctx.db.get(args.profileId);
      await target(
        ctx,
        actorUserId,
        args.profileId,
        request.mode,
        request.placement,
        current?.updatedAt ?? request.expectedUpdatedAt,
      );
      return { receipt: old.receipt };
    }
    const profile = await target(
      ctx,
      actorUserId,
      args.profileId,
      request.mode,
      request.placement,
      request.expectedUpdatedAt,
      !old,
    );
    if (old) return resumeReservation(ctx, old);
    const now = Date.now();
    const capacity = await uploadCapacity(start, profile, now);
    if ("receipt" in capacity) return capacity;
    return reserveUpload(start, profile, now, capacity.charge);
  },
});
