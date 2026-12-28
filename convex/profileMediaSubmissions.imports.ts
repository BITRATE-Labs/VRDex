import { finalizedMediaFields, importLeaseArgs } from "./profileAssets.fields";
import { recordApiWriteAuditEvent } from "./_apiWriteAuditEvents";
import { assertLiveContributionToken } from "./_contributionAuth";
import {
  changeContributionCharge,
  contributionChargeRefusal,
  effectiveContributionPolicy,
  insertMediaSubmission,
  registerLegacyContribution,
  reservationBytes,
} from "./_contributionCapacity";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, type MutationCtx } from "./_generated/server";
import { isCurrentEmailVerificationAttestation } from "./_identity";
import { requireMcpAttributionText, requireSha256Hex } from "./_mcpWriteReceipts";
import { publicKitAvailable } from "./_mediaReview";
import {
  PROFILE_ASSET_UPLOAD_INTENT_TTL_MS,
  PROFILE_ASSET_UPLOAD_PROCESSING_LEASE_MS,
  PROFILE_ASSET_UPLOAD_PROCESSING_MAX_ATTEMPTS,
  PROFILE_MEDIA_SUBMISSION_RETENTION_MS,
  createProfileAssetUploadIntentRecord,
  finalizeProfileAssetUploadIntentUpload,
  normalizeProfileAssetSourceUrl,
  sanitizeProfileAssetAltText,
  sanitizeProfileAssetCredit,
  sanitizeProfileAssetCreditUrl,
  sanitizeProfileAssetLabel,
} from "./_profileAssets";
import { getProfileBySlug, validateProfileSlug } from "./_profileSlugs";
import {
  assertContributionsEnabled,
  mcpContributorSubject,
  mcpSubmissionSummary,
  normalizeMcpSubmissionSourceUrl,
  openSubmissionCountForProfile,
  openSubmissionCountForUser,
  rejectMcpMediaSubmission,
  sanitizeNote,
  submissionRateLimit,
} from "./profileMediaSubmissions.policy";
import { type ObjectType, v } from "convex/values";

export async function failMcpMediaSubmissionRecord(
  ctx: MutationCtx,
  intent: Doc<"profileAssetUploadIntents">,
  submission: Doc<"profileMediaSubmissions">,
  errorCode: string,
  now: number,
) {
  const normalizedCode = errorCode.trim().slice(0, 80) || "MCP_MEDIA_IMPORT_REJECTED";
  const reservation = await ctx.db
    .query("contributionUploadReservations")
    .withIndex("by_intentId", (q) => q.eq("intentId", intent._id))
    .unique();
  if (reservation && !reservation.receipt) {
    if (reservation.processing) await changeContributionCharge(ctx.db, reservation, 0, -1);
    await ctx.db.patch(reservation._id, {
      state: "failed",
      processing: false,
      receipt: {
        operationId: String(intent._id),
        operationState: "refused",
        resourceId: String(submission._id),
        code: normalizedCode,
      },
    });
  }

  await ctx.db.patch(intent._id, {
    mcpFailureCode: normalizedCode,
    processingToken: undefined,
    processingStartedAt: undefined,
    expiresAt: Math.min(intent.expiresAt, now - 1),
    updatedAt: now,
  });
  if (submission.status === "upload_pending") {
    await ctx.db.patch(submission._id, {
      status: "withdrawn",
      blobDeleteAfter: now + PROFILE_MEDIA_SUBMISSION_RETENTION_MS,
      updatedAt: now,
    });
  }
  return { status: "rejected" as const, errorCode: normalizedCode };
}

function mcpTargetRefusal(profile: Doc<"profiles"> | null, expectedUpdatedAt: number) {
  if (profile === null || profile.publicationState !== "published" || profile.publicSurfacingState !== "public") {
    return "MCP_MEDIA_TARGET_UNAVAILABLE";
  }
  if (profile.claimState !== "unclaimed") return "MCP_MEDIA_TARGET_CLAIMED";
  if (profile.profileType !== "person") return "MCP_MEDIA_TARGET_TYPE";
  if (profile.updatedAt !== expectedUpdatedAt) return "MCP_MEDIA_PROFILE_CHANGED";
  return null;
}

const prepareArgs = {
  actorUserId: v.id("users"),
  oauthClientId: v.string(),
  oauthTokenId: v.string(),
  requestId: v.string(),
  idempotencyKeyHash: v.string(),
  requestFingerprint: v.string(),
  slug: v.string(),
  sourceUrl: v.string(),
  credit: v.string(),
  creditUrl: v.optional(v.string()),
  label: v.optional(v.string()),
  altText: v.optional(v.string()),
  contributorNote: v.optional(v.string()),
  expectedUpdatedAt: v.number(),
  emailVerificationAttestedAt: v.optional(v.number()),
  emailVerified: v.optional(v.boolean()),
};
type PrepareArgs = ObjectType<typeof prepareArgs>;
type ImportIntent = Doc<"profileAssetUploadIntents">;
type Attribution = ReturnType<typeof readAttribution>;

function readAttribution(args: PrepareArgs) {
  const oauthClientId = requireMcpAttributionText(args.oauthClientId, "OAuth client id", 256);
  const oauthTokenId = requireMcpAttributionText(args.oauthTokenId, "OAuth token id", 256);
  const requestId = requireMcpAttributionText(args.requestId, "Request id", 256);
  const idempotencyKeyHash = requireSha256Hex(args.idempotencyKeyHash, "Idempotency key hash");
  const requestFingerprint = requireSha256Hex(args.requestFingerprint, "Request fingerprint");
  return { oauthClientId, oauthTokenId, requestId, idempotencyKeyHash, requestFingerprint };
}

function processingLeaseActive(intent: ImportIntent, now: number) {
  return (
    intent.processingToken !== undefined &&
    (intent.processingStartedAt === undefined ||
      intent.processingStartedAt > now - PROFILE_ASSET_UPLOAD_PROCESSING_LEASE_MS)
  );
}

async function replayMediaImport(
  ctx: MutationCtx,
  args: PrepareArgs,
  existingIntent: ImportIntent,
  requestFingerprint: string,
) {
  if (existingIntent.mcpRequestFingerprint !== requestFingerprint || existingIntent.targetSubmissionId === undefined) {
    return rejectMcpMediaSubmission("MCP_MEDIA_IDEMPOTENCY_CONFLICT");
  }
  const submission = await ctx.db.get(existingIntent.targetSubmissionId);
  if (submission === null || submission.submitterUserId !== args.actorUserId) {
    return rejectMcpMediaSubmission("MCP_MEDIA_SUBMISSION_DENIED");
  }
  if (existingIntent.mcpFailureCode !== undefined) {
    return existingIntent.mcpFailureCode === "MCP_MEDIA_IMPORT_EXPIRED"
      ? { status: "expired" as const }
      : { status: "failed" as const, errorCode: existingIntent.mcpFailureCode };
  }
  if (submission.status !== "upload_pending") {
    return { status: "completed" as const, submission: mcpSubmissionSummary(submission) };
  }
  const now = Date.now();
  if (existingIntent.expiresAt < now) {
    await failMcpMediaSubmissionRecord(ctx, existingIntent, submission, "MCP_MEDIA_IMPORT_EXPIRED", now);
    return { status: "expired" as const };
  }
  // Replaying a finished submission above needs no verification; resuming
  // an import below does.
  if (!args.emailVerified) {
    return { status: "failed" as const, errorCode: "MCP_MEDIA_EMAIL_UNVERIFIED" };
  }
  if (processingLeaseActive(existingIntent, now)) {
    return { status: "processing" as const, submissionId: submission._id };
  }
  return {
    status: "pending" as const,
    intentId: existingIntent._id,
    submissionId: submission._id,
  };
}

async function mediaImportLimit(ctx: MutationCtx, actor: Doc<"users">, eligible: Doc<"profiles">, now: number) {
  const admissionPolicy = await effectiveContributionPolicy(ctx.db, actor._id);
  if (
    admissionPolicy.limits.openActor !== null &&
    (await openSubmissionCountForUser(ctx, actor._id, now)) >= admissionPolicy.limits.openActor
  ) {
    return "MCP_MEDIA_OPEN_USER_LIMIT";
  }
  if (
    admissionPolicy.limits.openTarget !== null &&
    (await openSubmissionCountForProfile(ctx, eligible._id, now)) >= admissionPolicy.limits.openTarget
  ) {
    return "MCP_MEDIA_OPEN_PROFILE_LIMIT";
  }
  const creationLimit = await submissionRateLimit(ctx, actor._id, eligible._id, now);
  if (creationLimit === "user_daily") {
    return "MCP_MEDIA_USER_DAILY_LIMIT";
  }
  if (creationLimit === "profile_daily") {
    return "MCP_MEDIA_PROFILE_DAILY_LIMIT";
  }
  if (creationLimit === "cooldown") {
    return "MCP_MEDIA_COOLDOWN";
  }

  return await contributionChargeRefusal(
    ctx.db,
    { actorUserId: actor._id, profileId: eligible._id },
    reservationBytes(12 * 1024 * 1024),
    1,
  );
}

function importMetadata(args: PrepareArgs) {
  let sourceUrl;
  let credit;
  let label;
  let altText;
  let creditUrl;
  try {
    sourceUrl = normalizeProfileAssetSourceUrl(normalizeMcpSubmissionSourceUrl(args.sourceUrl));
    credit = sanitizeProfileAssetCredit(args.credit);
    label = sanitizeProfileAssetLabel(args.label) ?? "Image";
    altText = sanitizeProfileAssetAltText(args.altText);
    creditUrl = sanitizeProfileAssetCreditUrl(args.creditUrl);
  } catch {
    return null;
  }
  if (sourceUrl === undefined || credit === undefined) {
    return null;
  }
  const contributorNote = sanitizeNote(args.contributorNote, 500);
  return { sourceUrl, credit, label, altText, creditUrl, contributorNote };
}

async function createMediaImport(
  ctx: MutationCtx,
  args: PrepareArgs,
  attribution: Attribution,
  actor: Doc<"users">,
  eligible: Doc<"profiles">,
  now: number,
  refuse: (errorCode: string) => Promise<{ status: "failed"; errorCode: string }>,
) {
  const { oauthClientId, oauthTokenId, requestId, idempotencyKeyHash, requestFingerprint } = attribution;
  const limit = await mediaImportLimit(ctx, actor, eligible, now);
  if (limit) return await refuse(limit);
  const metadata = importMetadata(args);
  if (!metadata) return await refuse("MCP_MEDIA_INPUT_INVALID");
  const { sourceUrl, credit, label, altText, creditUrl, contributorNote } = metadata;
  const subject = mcpContributorSubject(actor._id);
  const submissionId = await insertMediaSubmission(ctx.db, {
    profileId: eligible._id,
    targetProfileSlug: eligible.slug,
    targetProfileDisplayName: eligible.displayName,
    submitterUserId: actor._id,
    submitter: subject,
    requestKind: "kit_asset",
    requestedPlacement: "gallery",
    sourceUrl,
    ...(label === undefined ? {} : { label }),
    ...(altText === undefined ? {} : { altText }),
    credit,
    ...(creditUrl === undefined ? {} : { creditUrl }),
    ...(contributorNote === undefined ? {} : { contributorNote }),
    status: "upload_pending",
    targetProfileUpdatedAt: eligible.updatedAt,

    expiresAt: now + PROFILE_ASSET_UPLOAD_INTENT_TTL_MS,
    createdAt: now,
    updatedAt: now,
  });
  const intent = await createProfileAssetUploadIntentRecord(ctx.db, {
    requestedBy: subject,
    targetProfileId: eligible._id,
    targetSubmissionId: submissionId,
    purpose: "community_proposal",
    sourceUrl,
    label,
    altText,
    credit,
    creditUrl,
    placements: ["gallery"],
    source: "community_submitted",
    now,
  });
  await ctx.db.patch(submissionId, { uploadIntentId: intent.intentId, updatedAt: now });
  await ctx.db.patch(intent.intentId, {
    mcpActorUserId: actor._id,
    mcpOauthClientId: oauthClientId,
    mcpOauthTokenId: oauthTokenId,
    mcpRequestId: requestId,
    mcpIdempotencyKeyHash: idempotencyKeyHash,
    mcpRequestFingerprint: requestFingerprint,
  });
  await registerLegacyContribution(ctx.db, intent.intentId, actor._id, eligible._id);
  await ctx.db.insert("profileAuditEvents", {
    profileId: eligible._id,
    action: "profile_media_submission_created",
    actor: subject,
    sourceType: "community",
    createdAt: now,
  });
  await recordApiWriteAuditEvent(ctx.db, {
    action: "profile_asset_upload_intent_created",
    actorKind: "user_delegated_oauth",
    actorUserId: actor._id,
    oauthClientId,
    oauthTokenId,
    requestId,
    idempotencyKeyHash,
    mcpToolName: "vrdex_profile_media_submit",
    resourceType: "profile_asset_upload_intent",
    routeClass: "authenticated_mcp_write",
    targetProfileId: eligible._id,
    now,
  });

  return { status: "pending" as const, intentId: intent.intentId, submissionId };
}

async function prepareNewMediaImport(ctx: MutationCtx, args: PrepareArgs, attribution: Attribution) {
  const { oauthClientId, idempotencyKeyHash, requestFingerprint } = attribution;
  const existingRefusal = await ctx.db
    .query("mcpProfileMediaSubmissionRefusalReceipts")
    .withIndex("by_actor_client_key", (query) =>
      query
        .eq("actorUserId", args.actorUserId)
        .eq("oauthClientId", oauthClientId)
        .eq("idempotencyKeyHash", idempotencyKeyHash),
    )
    .unique();
  if (existingRefusal !== null) {
    if (existingRefusal.requestFingerprint !== requestFingerprint) {
      return rejectMcpMediaSubmission("MCP_MEDIA_IDEMPOTENCY_CONFLICT");
    }
    return { status: "failed" as const, errorCode: existingRefusal.errorCode };
  }
  const refuse = async (errorCode: string) => {
    await ctx.db.insert("mcpProfileMediaSubmissionRefusalReceipts", {
      actorUserId: args.actorUserId,
      oauthClientId,
      idempotencyKeyHash,
      requestFingerprint,
      errorCode,
      createdAt: Date.now(),
    });
    return { status: "failed" as const, errorCode };
  };
  const actor = await ctx.db.get(args.actorUserId);
  if (actor === null) {
    return await refuse("MCP_MEDIA_EMAIL_UNVERIFIED");
  }
  if (!args.emailVerified) {
    return await refuse("MCP_MEDIA_EMAIL_UNVERIFIED");
  }

  const slug = validateProfileSlug(args.slug);
  const profile = !slug.ok ? null : await getProfileBySlug(ctx.db, slug.slug);
  if (!Number.isSafeInteger(args.expectedUpdatedAt) || args.expectedUpdatedAt < 0) {
    return await refuse("MCP_MEDIA_PROFILE_CHANGED");
  }
  const targetRefusal = mcpTargetRefusal(profile, args.expectedUpdatedAt);
  if (targetRefusal !== null) {
    return await refuse(targetRefusal);
  }
  const eligible = profile!;
  if (!publicKitAvailable(eligible)) return await refuse("MCP_MEDIA_TARGET_UNAVAILABLE");

  const now = Date.now();
  return createMediaImport(ctx, args, attribution, actor, eligible, now, refuse);
}

// Keep the original discriminated result across the new and replayed import paths.
type EmptyPreparation = {
  errorCode?: undefined;
  submission?: undefined;
  submissionId?: undefined;
  intentId?: undefined;
};
type PrepareResult =
  | ({ status: "verification_required" } & EmptyPreparation)
  | ({ status: "expired" } & EmptyPreparation)
  | ({ status: "failed"; errorCode: string } & Omit<EmptyPreparation, "errorCode">)
  | ({ status: "completed"; submission: ReturnType<typeof mcpSubmissionSummary> } & Omit<
      EmptyPreparation,
      "submission"
    >)
  | ({ status: "processing"; submissionId: Id<"profileMediaSubmissions"> } & Omit<EmptyPreparation, "submissionId">)
  | ({
      status: "pending";
      submissionId: Id<"profileMediaSubmissions">;
      intentId: Id<"profileAssetUploadIntents">;
    } & Omit<EmptyPreparation, "submissionId" | "intentId">);

export const prepareMcpMediaSubmission = internalMutation({
  args: prepareArgs,
  handler: async (ctx, args): Promise<PrepareResult> => {
    // Coded so the hosted handler reports the global switch as a deterministic
    // refusal. A plain throw here would read as an indeterminate write.
    if (process.env.VRDEX_PROFILE_MEDIA_SUBMISSIONS_ENABLED !== "true") {
      return rejectMcpMediaSubmission("MCP_MEDIA_DISABLED");
    }
    const attribution = readAttribution(args);
    const { oauthClientId, oauthTokenId, idempotencyKeyHash, requestFingerprint } = attribution;
    const existingIntent = await ctx.db
      .query("profileAssetUploadIntents")
      .withIndex("by_mcp_actor_client_key", (query) =>
        query
          .eq("mcpActorUserId", args.actorUserId)
          .eq("mcpOauthClientId", oauthClientId)
          .eq("mcpIdempotencyKeyHash", idempotencyKeyHash),
      )
      .unique();

    if (args.emailVerificationAttestedAt === undefined || args.emailVerified === undefined) {
      return { status: "verification_required" as const };
    }
    if (!isCurrentEmailVerificationAttestation(args.emailVerificationAttestedAt)) {
      return rejectMcpMediaSubmission("MCP_MEDIA_EMAIL_ATTESTATION_INVALID");
    }

    await assertLiveContributionToken(ctx, args.actorUserId, oauthClientId, oauthTokenId);
    if (existingIntent !== null) return replayMediaImport(ctx, args, existingIntent, requestFingerprint);
    return prepareNewMediaImport(ctx, args, attribution);
  },
});

function hasImportSource(
  intent: ImportIntent | null,
): intent is ImportIntent &
  Required<
    Pick<
      ImportIntent,
      "mcpActorUserId" | "mcpIdempotencyKeyHash" | "targetSubmissionId" | "targetProfileId" | "sourceUrl"
    >
  > {
  return (
    intent !== null &&
    intent.purpose === "community_proposal" &&
    intent.mcpActorUserId !== undefined &&
    intent.mcpIdempotencyKeyHash !== undefined &&
    intent.targetSubmissionId !== undefined &&
    intent.targetProfileId !== undefined &&
    intent.sourceUrl !== undefined
  );
}
function matchesPendingSubmission(
  submission: Doc<"profileMediaSubmissions"> | null,
  intent: ImportIntent,
): submission is Doc<"profileMediaSubmissions"> {
  return (
    submission !== null &&
    submission.profileId === intent.targetProfileId &&
    submission.uploadIntentId === intent._id &&
    submission.submitterUserId === intent.mcpActorUserId &&
    submission.status === "upload_pending"
  );
}
function ownsImportLease(
  intent: ImportIntent | null,
  processingToken: string,
): intent is ImportIntent &
  Required<
    Pick<
      ImportIntent,
      | "mcpActorUserId"
      | "mcpOauthClientId"
      | "mcpOauthTokenId"
      | "mcpRequestId"
      | "mcpIdempotencyKeyHash"
      | "targetSubmissionId"
      | "targetProfileId"
    >
  > {
  return (
    intent !== null &&
    intent.purpose === "community_proposal" &&
    intent.mcpActorUserId !== undefined &&
    intent.mcpOauthClientId !== undefined &&
    intent.mcpOauthTokenId !== undefined &&
    intent.mcpRequestId !== undefined &&
    intent.mcpIdempotencyKeyHash !== undefined &&
    intent.targetSubmissionId !== undefined &&
    intent.targetProfileId !== undefined &&
    intent.processingToken === processingToken
  );
}
export const claimMcpMediaSubmissionImport = internalMutation({
  args: {
    intentId: v.id("profileAssetUploadIntents"),
    processingToken: v.string(),
  },
  handler: async (ctx, args) => {
    const intent = await ctx.db.get(args.intentId);
    if (!hasImportSource(intent)) {
      return { status: "not_found" as const };
    }
    await assertLiveContributionToken(ctx, intent.mcpActorUserId, intent.mcpOauthClientId!, intent.mcpOauthTokenId!);
    const submission = await ctx.db.get(intent.targetSubmissionId);
    if (!matchesPendingSubmission(submission, intent)) {
      return { status: "not_found" as const };
    }
    const now = Date.now();
    if (intent.mcpFailureCode !== undefined || intent.state !== "pending") {
      return { status: "not_found" as const };
    }
    if (intent.expiresAt < now) {
      return await failMcpMediaSubmissionRecord(ctx, intent, submission, "MCP_MEDIA_IMPORT_EXPIRED", now);
    }
    const profile = await ctx.db.get(intent.targetProfileId);
    const targetRefusal = mcpTargetRefusal(profile, submission.targetProfileUpdatedAt);
    if (targetRefusal !== null) {
      return await failMcpMediaSubmissionRecord(ctx, intent, submission, targetRefusal, now);
    }
    if (processingLeaseActive(intent, now)) {
      return { status: "in_use" as const };
    }
    const attempts = intent.processingAttempts ?? 0;
    if (attempts >= PROFILE_ASSET_UPLOAD_PROCESSING_MAX_ATTEMPTS) {
      return await failMcpMediaSubmissionRecord(ctx, intent, submission, "MCP_MEDIA_IMPORT_ATTEMPTS_EXHAUSTED", now);
    }
    await ctx.db.patch(intent._id, {
      processingToken: args.processingToken,
      processingStartedAt: now,
      processingAttempts: attempts + 1,
      updatedAt: now,
    });
    return {
      status: "claimed" as const,
      intentId: intent._id,
      sourceUrl: intent.sourceUrl,
      storageKey: intent.storageKey,
      ...(intent.sourceStorageKey === undefined ? {} : { sourceStorageKey: intent.sourceStorageKey }),
      ...(intent.downloadStorageKey === undefined ? {} : { downloadStorageKey: intent.downloadStorageKey }),
      expiresAt: intent.expiresAt,
    };
  },
});

export const markMcpMediaSubmissionImported = internalMutation({
  args: {
    ...importLeaseArgs,
    ...finalizedMediaFields,
  },
  handler: async (ctx, args) => {
    assertContributionsEnabled();
    const intent = await ctx.db.get(args.intentId);
    if (!ownsImportLease(intent, args.processingToken)) {
      return rejectMcpMediaSubmission("MCP_MEDIA_IMPORT_UNAVAILABLE");
    }
    await assertLiveContributionToken(ctx, intent.mcpActorUserId, intent.mcpOauthClientId!, intent.mcpOauthTokenId!);
    const submission = await ctx.db.get(intent.targetSubmissionId);
    if (
      submission === null ||
      submission.submitterUserId !== intent.mcpActorUserId ||
      submission.status !== "upload_pending"
    ) {
      return rejectMcpMediaSubmission("MCP_MEDIA_IMPORT_UNAVAILABLE");
    }
    const profile = await ctx.db.get(intent.targetProfileId);
    const targetRefusal = mcpTargetRefusal(profile, submission.targetProfileUpdatedAt);
    if (targetRefusal !== null) return rejectMcpMediaSubmission(targetRefusal);

    await finalizeProfileAssetUploadIntentUpload(ctx.db, {
      ...args,
      uploadToken: intent.uploadToken,
      now: Date.now(),
    });
    const updated = await ctx.db.get(submission._id);
    if (updated === null || updated.status !== "submitted") {
      return rejectMcpMediaSubmission("MCP_MEDIA_IMPORT_UNAVAILABLE");
    }
    await recordApiWriteAuditEvent(ctx.db, {
      action: "profile_media_submission_submitted",
      actorKind: "user_delegated_oauth",
      actorUserId: intent.mcpActorUserId,
      oauthClientId: intent.mcpOauthClientId,
      oauthTokenId: intent.mcpOauthTokenId,
      requestId: intent.mcpRequestId,
      idempotencyKeyHash: intent.mcpIdempotencyKeyHash,
      mcpToolName: "vrdex_profile_media_submit",
      resourceType: "profile_media_submission",
      routeClass: "authenticated_mcp_write",
      targetProfileId: intent.targetProfileId,
      targetSubmissionId: submission._id,
      now: Date.now(),
    });
    return mcpSubmissionSummary(updated);
  },
});
