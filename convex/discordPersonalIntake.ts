import { getBrowserAdminMode } from "./adminMode";
import { ConvexError, v, type ObjectType, type Infer } from "convex/values";
import { internalMutation, internalQuery, mutation, query, type QueryCtx, type MutationCtx } from "./_generated/server";
import type { Id, Doc } from "./_generated/dataModel";
import { requireUser } from "./_identity";
import { activeBrowserSessionSubjectOrNull, requireActiveBrowserSessionSubject } from "./_browserSessionAuthority";
import { EventIntakeUpdatePatchSchema, eventIntakeUpdatePatchValidator } from "./_eventConnectors";
import { normalizeIntakePublication } from "./_eventContributionPreflight";
import { sanitizeEventDraftInput } from "./_eventInputs";
import {
  canUpdateEvent,
  getPublishedWorldBySlug,
  insertCommunityEventRecord,
  patchCommunityEventFieldsAsStaffRecord,
  recordEventAuditEvent,
  refreshEventArtworkSearch,
  requireBrowserManagedCommunity,
} from "./events";
import { correctionFields } from "./eventCorrections";
import { enqueueEventSync } from "./_eventSync";
import { DISCORD_SNOWFLAKE, resolveDiscordUserId } from "./_discordIntake";
import {
  attachIntakeArtwork,
  getActorIntakeDraft,
  publicIntakeCommunityBySlug,
  resolvePersonalSubmission,
  saveIntakeDraft,
  EVENT_INTAKE_DRAFT_TTL_MS,
} from "./_eventIntake";
import { eventPathForRecord } from "./_eventPaths";
import { EVENT_POSTER_MAX_BYTES, mergePersonalLineupSuggestions } from "../packages/api-contracts/src/event-intake";

const attachment = v.object({ id: v.string(), url: v.string(), contentType: v.string(), byteLength: v.number() });
async function fingerprintOf(value: unknown) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(value)));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
export const selectedMessageArgs = {
  interactionId: v.string(),
  invokerDiscordUserId: v.string(),
  channelId: v.string(),
  guildId: v.optional(v.string()),
  message: v.object({
    messageId: v.string(),
    authorId: v.optional(v.string()),
    editedAt: v.optional(v.number()),
    sourceText: v.string(),
    attachments: v.array(attachment),
  }),
};
type SelectedMessage = ObjectType<typeof selectedMessageArgs>;
function validateAttachment(item: Infer<typeof attachment>) {
  let url: URL;
  try {
    url = new URL(item.url);
  } catch {
    throw new ConvexError({ code: "DISCORD_INTAKE_INVALID" });
  }
  if (
    !DISCORD_SNOWFLAKE.test(item.id) ||
    url.protocol !== "https:" ||
    !["cdn.discordapp.com", "media.discordapp.net"].includes(url.hostname) ||
    !url.pathname.startsWith("/attachments/") ||
    url.username ||
    url.password ||
    url.port ||
    !["image/png", "image/jpeg", "image/webp"].includes(item.contentType) ||
    !Number.isSafeInteger(item.byteLength) ||
    item.byteLength < 1 ||
    item.byteLength > EVENT_POSTER_MAX_BYTES
  )
    throw new ConvexError({ code: "DISCORD_INTAKE_INVALID" });
}
function validateSelection(input: SelectedMessage) {
  const ids = [
    input.interactionId,
    input.invokerDiscordUserId,
    input.channelId,
    input.guildId,
    input.message.messageId,
    input.message.authorId,
  ].filter((id): id is string => id !== undefined);
  if (
    ids.some((id) => !DISCORD_SNOWFLAKE.test(id)) ||
    input.message.sourceText.length > 12_000 ||
    input.message.attachments.length > 10
  )
    throw new ConvexError({ code: "DISCORD_INTAKE_INVALID" });
  if (input.message.editedAt !== undefined && !Number.isFinite(new Date(input.message.editedAt).getTime()))
    throw new ConvexError({ code: "DISCORD_INTAKE_INVALID" });
  for (const item of input.message.attachments) validateAttachment(item);
}
type PersonalSubmission = Doc<"discordPersonalIntakeSubmissions">;
async function existingSelection(ctx: MutationCtx, prior: PersonalSubmission, fingerprint: string) {
  if (prior.eventId) {
    const event = await ctx.db.get(prior.eventId);
    if (
      event?.publicationState === "published" &&
      event.eventStatus !== "cancelled" &&
      event.moderationRemovedAt === undefined
    )
      return {
        kind: "event" as const,
        eventPath: await eventPathForRecord(ctx.db, event),
        changed: prior.fingerprint !== fingerprint,
      };
    return { kind: "unavailable" as const };
  }
  const draft = prior.draftId ? await ctx.db.get(prior.draftId) : null;
  if (draft && draft.expiresAt > Date.now() && draft.resolvedAt === undefined)
    return { kind: "draft" as const, draftId: draft._id, changed: prior.fingerprint !== fingerprint };
  if (prior.expiresAt > Date.now()) return { kind: "unavailable" as const };
  await ctx.db.delete(prior._id);
  return null;
}
export const captureSelectedMessage = internalMutation({
  args: selectedMessageArgs,
  handler: async (ctx, input) => {
    validateSelection(input);
    const actorUserId = await resolveDiscordUserId(ctx, input.invokerDiscordUserId);
    if (!actorUserId) return { kind: "link_required" as const };
    if (!input.message.sourceText.trim() && !input.message.attachments.length) return { kind: "unavailable" as const };
    const fingerprint = await fingerprintOf({
      ...input.message,
      attachments: input.message.attachments.map(({ id, contentType, byteLength }) => ({
        id,
        contentType,
        byteLength,
      })),
    });
    const prior = await ctx.db
      .query("discordPersonalIntakeSubmissions")
      .withIndex("by_actor_source", (q) =>
        q.eq("actorUserId", actorUserId).eq("channelId", input.channelId).eq("messageId", input.message.messageId),
      )
      .unique();
    if (prior) {
      const known = await existingSelection(ctx, prior, fingerprint);
      if (known) return known;
    }
    const now = Date.now();
    const submissionId = await ctx.db.insert("discordPersonalIntakeSubmissions", {
      actorUserId,
      discordUserId: input.invokerDiscordUserId,
      channelId: input.channelId,
      messageId: input.message.messageId,
      interactionId: input.interactionId,
      fingerprint,
      ...(input.message.authorId ? { authorId: input.message.authorId } : {}),
      ...(input.guildId ? { guildId: input.guildId } : {}),
      ...(input.message.editedAt !== undefined ? { sourceEditedAt: input.message.editedAt } : {}),
      attachments: input.message.attachments,
      preparationStatus: "pending",
      createdAt: now,
      updatedAt: now,
      expiresAt: now + EVENT_INTAKE_DRAFT_TTL_MS,
    });
    const { draftId } = await saveIntakeDraft(
      ctx.db,
      actorUserId,
      { patch: { sourceText: input.message.sourceText } },
      now,
      { personalSubmissionId: submissionId },
    );
    await ctx.db.patch(submissionId, { draftId });
    return { kind: "draft" as const, draftId, changed: false };
  },
});

async function ownSubmission(ctx: Pick<QueryCtx, "db">, actorUserId: Id<"users">, draftId: Id<"eventIntakeDrafts">) {
  const draft = await getActorIntakeDraft(ctx.db, actorUserId, draftId);
  const submission = draft.personalSubmissionId ? await ctx.db.get(draft.personalSubmissionId) : null;
  if (
    !submission ||
    submission.actorUserId !== actorUserId ||
    submission.draftId !== draftId ||
    submission.preparationStatus === "resolved"
  )
    throw new Error("DRAFT_ACCESS");
  return { draft, submission };
}
const prepareArgs = { actorUserId: v.id("users"), draftId: v.id("eventIntakeDrafts"), expectedVersion: v.number() };
const tokenArgs = { ...prepareArgs, token: v.string() };
async function preparation(
  ctx: Pick<QueryCtx, "db">,
  args: { actorUserId: Id<"users">; draftId: Id<"eventIntakeDrafts">; expectedVersion: number; token: string },
) {
  const { draft, submission } = await ownSubmission(ctx, args.actorUserId, args.draftId);
  if (
    submission.preparationStatus !== "processing" ||
    submission.preparationToken !== args.token ||
    (submission.preparationExpiresAt ?? 0) <= Date.now()
  )
    throw new Error("PREPARATION_EXPIRED");
  if (draft.version !== args.expectedVersion || submission.preparationVersion !== args.expectedVersion)
    throw new ConvexError({ code: "VERSION_CONFLICT" });
  return { draft, submission };
}

export const getSubmission = query({
  args: { draftId: v.id("eventIntakeDrafts") },
  handler: async (ctx, args) => {
    const { userId } = await requireUser(ctx);
    const { draft, submission } = await ownSubmission(ctx, userId, args.draftId);
    let ownerCommunitySlug = submission.ownerCommunitySlug ?? null;
    if (!ownerCommunitySlug && draft.fields.communitySlug) {
      const session = await activeBrowserSessionSubjectOrNull(ctx);
      if (session && (await getBrowserAdminMode(ctx, session.userId))) {
        ownerCommunitySlug = (await publicIntakeCommunityBySlug(ctx.db, draft.fields.communitySlug))?.slug ?? null;
      }
    }
    const status =
      submission.preparationStatus === "processing" && (submission.preparationExpiresAt ?? 0) <= Date.now()
        ? "failed"
        : submission.preparationStatus;
    return {
      status,
      preparationExpiresAt: submission.preparationExpiresAt ?? null,
      ownerCommunitySlug,
      target: submission.reviewTarget ?? null,
      attachments: submission.attachments.map((item, index) => ({
        id: item.id,
        url: item.url,
        label: `Poster ${index + 1}`,
      })),
    };
  },
});

const claimArgs = {
  ...prepareArgs,
  attachmentId: v.optional(v.string()),
  skipPoster: v.optional(v.boolean()),
  retry: v.optional(v.boolean()),
};
type ClaimArgs = ObjectType<typeof claimArgs>;
type Selection = Awaited<ReturnType<typeof ownSubmission>>;
async function restorePreparation(ctx: MutationCtx, args: ClaimArgs, { draft, submission }: Selection) {
  // Shared poster writes use the draft version, so invalidate an expired worker before retrying.
  if (
    submission.preparationStatus === "processing" ||
    (draft.artworkIntentSourceId && draft.fields.posterSourceId === undefined)
  ) {
    await ctx.db.patch(draft._id, {
      version: draft.version + 1,
      updatedAt: Date.now(),
      ...(draft.fields.posterSourceId === undefined ? { artworkIntentSourceId: undefined } : {}),
    });
    ({ draft, submission } = await ownSubmission(ctx, args.actorUserId, args.draftId));
  }
  // Recover completed artwork if the previous run stopped before saving its source field.
  if (draft.fields.posterSourceId === undefined && draft.artworkSourceId) {
    await saveIntakeDraft(ctx.db, args.actorUserId, {
      draftId: draft._id,
      expectedVersion: draft.version,
      patch: { posterSourceId: draft.artworkSourceId },
    });
    ({ draft, submission } = await ownSubmission(ctx, args.actorUserId, args.draftId));
  }
  return { draft, submission };
}
async function startPreparation(ctx: MutationCtx, args: ClaimArgs, { draft, submission }: Selection) {
  const needsPoster = !args.skipPoster && draft.fields.posterSourceId === undefined;
  if (needsPoster && submission.attachments.length > 1 && !args.attachmentId)
    return { kind: "choose_poster" as const, version: draft.version };
  const selected = !needsPoster
    ? undefined
    : args.attachmentId
      ? submission.attachments.find((item) => item.id === args.attachmentId)
      : submission.attachments[0];
  if (args.attachmentId && !selected && needsPoster) throw new Error("POSTER_NOT_FOUND");
  const token = crypto.randomUUID();
  await ctx.db.patch(submission._id, {
    preparationStatus: "processing",
    preparationToken: token,
    preparationVersion: draft.version,
    preparationExpiresAt: Date.now() + 300_000,
  });
  return {
    kind: "run" as const,
    token,
    version: draft.version,
    sourceText: draft.fields.sourceText,
    posterSourceId: draft.fields.posterSourceId,
    ...(selected ? { attachment: selected } : {}),
  };
}
export const claimPreparation = internalMutation({
  args: claimArgs,
  handler: async (ctx, args) => {
    const { draft, submission } = await ownSubmission(ctx, args.actorUserId, args.draftId);
    if (draft.version !== args.expectedVersion) throw new ConvexError({ code: "VERSION_CONFLICT" });
    if (submission.preparationStatus === "ready" || (submission.preparationStatus === "failed" && !args.retry))
      return { kind: submission.preparationStatus, version: draft.version };
    if (submission.preparationStatus === "processing" && (submission.preparationExpiresAt ?? 0) > Date.now())
      return { kind: "processing" as const, version: draft.version };
    const selection = await restorePreparation(ctx, args, { draft, submission });
    return startPreparation(ctx, args, selection);
  },
});
export const checkPreparation = internalQuery({
  args: tokenArgs,
  handler: async (ctx, args) => {
    await preparation(ctx, args);
    return null;
  },
});

export const adoptPreparedPoster = internalMutation({
  args: { ...tokenArgs, posterAssetId: v.id("eventPosterSources"), completedVersion: v.number() },
  handler: async (ctx, args) => {
    const { draft, submission } = await ownSubmission(ctx, args.actorUserId, args.draftId);
    const artwork = draft.artworkAssetId ? await ctx.db.get(draft.artworkAssetId) : null;
    if (
      submission.preparationToken !== args.token ||
      submission.preparationStatus !== "processing" ||
      (submission.preparationExpiresAt ?? 0) <= Date.now()
    )
      throw new Error("PREPARATION_EXPIRED");
    if (
      submission.preparationVersion !== args.expectedVersion ||
      draft.version !== args.completedVersion ||
      args.completedVersion !== args.expectedVersion + 1 ||
      artwork?.sourceId !== args.posterAssetId ||
      artwork.appliedDraftVersion !== draft.version ||
      draft.fields.posterSourceId === null
    )
      throw new ConvexError({ code: "VERSION_CONFLICT" });
    const saved = await saveIntakeDraft(
      ctx.db,
      args.actorUserId,
      { draftId: args.draftId, expectedVersion: draft.version, patch: { posterSourceId: args.posterAssetId } },
      Date.now(),
      { preparationToken: args.token },
    );
    return saved;
  },
});
export const finishPreparation = internalMutation({
  args: { ...tokenArgs, patch: v.any() },
  handler: async (ctx, args) => {
    const { submission } = await preparation(ctx, args);
    // Only suggestions can come from preparation, never accepted event fields.
    const keys = Object.keys(args.patch ?? {});
    if (keys.some((key) => !["tentative", "evidence", "questions"].includes(key)))
      throw new Error("INVALID_PREPARATION_PATCH");
    const saved = await saveIntakeDraft(
      ctx.db,
      args.actorUserId,
      { draftId: args.draftId, expectedVersion: args.expectedVersion, patch: args.patch },
      Date.now(),
      { preparationToken: args.token },
    );
    await ctx.db.patch(submission._id, {
      preparationStatus: "ready",
      preparationToken: undefined,
      preparationExpiresAt: undefined,
      attachments: [],
    });
    return saved;
  },
});
export const failPreparation = internalMutation({
  args: { actorUserId: v.id("users"), draftId: v.id("eventIntakeDrafts"), token: v.string() },
  handler: async (ctx, args) => {
    const { draft, submission } = await ownSubmission(ctx, args.actorUserId, args.draftId);
    if (submission.preparationToken === args.token) {
      await ctx.db.patch(draft._id, {
        version: draft.version + 1,
        updatedAt: Date.now(),
        ...(draft.fields.posterSourceId === undefined ? { artworkIntentSourceId: undefined } : {}),
      });
      await ctx.db.patch(submission._id, {
        preparationStatus: "failed",
        preparationToken: undefined,
        preparationExpiresAt: undefined,
      });
    }
    return null;
  },
});
export const discard = mutation({
  args: { draftId: v.id("eventIntakeDrafts"), expectedVersion: v.number() },
  handler: async (ctx, args) => {
    const { userId } = await requireUser(ctx);
    const { draft, submission } = await ownSubmission(ctx, userId, args.draftId);
    if (draft.version !== args.expectedVersion) throw new ConvexError({ code: "VERSION_CONFLICT" });
    await resolvePersonalSubmission(ctx, draft._id, submission._id);
    return null;
  },
});
export const selectUpdateTarget = mutation({
  args: { draftId: v.id("eventIntakeDrafts"), expectedVersion: v.number(), eventId: v.optional(v.id("events")) },
  handler: async (ctx, args) => {
    const { user, subject } = await requireActiveBrowserSessionSubject(ctx);
    const { draft, submission } = await ownSubmission(ctx, user._id, args.draftId);
    if (draft.version !== args.expectedVersion) throw new ConvexError({ code: "VERSION_CONFLICT" });
    if (!args.eventId) {
      let version = draft.version;
      if (submission.reviewTarget) {
        const original = submission.reviewTarget.createFields ?? {};
        const patch = {
          ...Object.fromEntries(Object.keys(submission.reviewTarget.baseline).map((key) => [key, null])),
          ...original,
        };
        version = (
          await saveIntakeDraft(ctx.db, user._id, {
            draftId: draft._id,
            expectedVersion: draft.version,
            patch: { ...patch, sharedLineup: true },
          })
        ).version;
      }
      await ctx.db.patch(submission._id, { reviewTarget: undefined });
      return { version };
    }
    const event = await ctx.db.get(args.eventId);
    if (
      !event ||
      !(await canUpdateEvent(ctx.db, event, subject, user._id, Boolean(await getBrowserAdminMode(ctx, user._id))))
    )
      throw new Error("You do not have permission to update this event.");
    const baseline = await correctionFields(ctx.db, event);
    const createFields = submission.reviewTarget
      ? (submission.reviewTarget.createFields ?? {})
      : {
          ...Object.fromEntries(
            Object.keys(baseline).map((key) => [key, draft.fields[key as keyof typeof draft.fields] ?? null]),
          ),
          tentative: draft.fields.tentative ?? null,
        };
    const imported = createFields.tentative;
    const fields = {
      ...Object.fromEntries(Object.entries(baseline).map(([key, value]) => [key, value ?? null])),
      sourceText: draft.fields.sourceText,
      posterSourceId: draft.fields.posterSourceId,
      tentative: {
        ...imported,
        ...(imported?.lineup ? { lineup: mergePersonalLineupSuggestions(baseline.lineup ?? [], imported.lineup) } : {}),
      },
      evidence: draft.fields.evidence,
      questions: draft.fields.questions,
    };
    const saved = await saveIntakeDraft(ctx.db, user._id, {
      draftId: draft._id,
      expectedVersion: draft.version,
      patch: { ...fields, sharedLineup: true },
    });
    await ctx.db.patch(submission._id, {
      reviewTarget: { eventId: event._id, updatedAt: event.updatedAt, baseline, createFields },
    });
    return { version: saved.version };
  },
});

const operation = v.union(
  v.object({ kind: v.literal("owner_create"), communitySlug: v.string() }),
  v.object({
    kind: v.literal("owner_update"),
    eventId: v.id("events"),
    expectedUpdatedAt: v.number(),
    patch: eventIntakeUpdatePatchValidator,
    artwork: v.union(v.literal("keep"), v.literal("replace"), v.literal("remove")),
  }),
);
const publishArgs = {
  draftId: v.id("eventIntakeDrafts"),
  expectedVersion: v.number(),
  idempotencyKey: v.string(),
  operation,
};
type PublishArgs = ObjectType<typeof publishArgs>;
type OwnerSession = Awaited<ReturnType<typeof requireActiveBrowserSessionSubject>>;
type Owner = { ctx: MutationCtx; session: OwnerSession; adminMode: boolean };
async function previousPublication(
  ctx: MutationCtx,
  args: PublishArgs,
  submission: PersonalSubmission,
  fingerprint: string,
) {
  if (
    submission.ownerKey !== args.idempotencyKey ||
    submission.ownerFingerprint !== fingerprint ||
    submission.ownerVersion !== args.expectedVersion
  )
    throw new Error("IDEMPOTENCY_CONFLICT");
  const event = submission.eventId ? await ctx.db.get(submission.eventId) : null;
  if (!event) throw new Error("EVENT_NOT_FOUND");
  return { eventId: event._id, eventPath: await eventPathForRecord(ctx.db, event), outcome: submission.ownerOutcome! };
}
async function createOwnerEvent(
  { ctx, session: { user, subject }, adminMode }: Owner,
  draft: Selection["draft"],
  operation: Extract<PublishArgs["operation"], { kind: "owner_create" }>,
) {
  if (draft.fields.communitySlug !== operation.communitySlug) throw new Error("COMMUNITY_MISMATCH");
  const community = await requireBrowserManagedCommunity(ctx.db, operation.communitySlug, subject, user._id, adminMode);
  if (draft.fields.sourceUrl?.startsWith("https://discord.com/channels/")) throw new Error("PRIVATE_SOURCE_URL");
  const normalized = normalizeIntakePublication(draft.fields);
  const startAt = normalized.schedule.startAt;
  if (normalized.schedule.scheduleKind !== "timed" || startAt === undefined) throw new Error("Starts is required.");
  const fields = normalized.fields;
  const input = {
    ...sanitizeEventDraftInput({
      title: fields.title!,
      communitySlug: community.slug,
      startAt,
      timezone: fields.timezone!,
      endAt: normalized.endAt,
      doorsOpenAt: normalized.doorsOpenAt,
      venueLabel: fields.venueLabel ?? undefined,
      summary: fields.summary ?? undefined,
      sourceUrl: fields.sourceUrl ?? undefined,
      worldSlug: fields.worldSlug ?? undefined,
      lineup: normalized.lineup,
    }),
    startAt,
  };
  const created = await insertCommunityEventRecord(ctx, {
    input,
    community,
    world: await getPublishedWorldBySlug(ctx.db, input.worldSlug),
    submitter: subject,
    actorSurface: "browser",
    publicationState: "published",
  });
  return created.eventId;
}
async function updateOwnerEvent(
  { ctx, session: { user, subject }, adminMode }: Owner,
  operation: Extract<PublishArgs["operation"], { kind: "owner_update" }>,
) {
  const target = await ctx.db.get(operation.eventId);
  if (!target || !target.slug || !(await canUpdateEvent(ctx.db, target, subject, user._id, adminMode)))
    throw new Error("You do not have permission to update this event.");
  const patch = EventIntakeUpdatePatchSchema.parse(operation.patch);
  // Public source attribution is kept from the canonical event, never copied from the private import.
  if ("sourceUrl" in patch) throw new Error("PRIVATE_SOURCE_URL");
  await patchCommunityEventFieldsAsStaffRecord(
    ctx,
    {
      actorUserId: user._id,
      slug: target.slug,
      expectedUpdatedAt: operation.expectedUpdatedAt,
      patch,
      preserveUnchangedLineup: true,
    },
    adminMode,
  );
  const eventId = target._id;
  if (operation.artwork === "remove") await ctx.db.patch(eventId, { posterImageUrl: undefined });
  return eventId;
}
async function applyArtwork(
  { ctx, session: { user } }: Owner,
  args: PublishArgs,
  eventId: Id<"events">,
  draft: Selection["draft"],
) {
  const event = (await ctx.db.get(eventId))!;
  if (args.operation.kind === "owner_create" || args.operation.artwork === "replace")
    await attachIntakeArtwork(ctx, draft, event);
  if (args.operation.kind === "owner_update" && args.operation.artwork !== "keep") {
    const updatedAt = Math.max(Date.now(), event.updatedAt + 1);
    await ctx.db.patch(eventId, { updatedAt });
    const current = (await ctx.db.get(eventId))!;
    await refreshEventArtworkSearch(ctx.db, current, updatedAt);
    await recordEventAuditEvent(ctx.db, {
      eventId,
      actorUserId: user._id,
      actorSurface: "browser",
      action: "updated",
      changedFields: ["posterImageUrl"],
      now: updatedAt,
    });
  }
  return event;
}
export const publishReviewedDraft = mutation({
  args: publishArgs,
  handler: async (ctx, args) => {
    const session = await requireActiveBrowserSessionSubject(ctx);
    const { user } = session;
    if (!args.idempotencyKey || args.idempotencyKey.length > 200) throw new Error("INVALID_IDEMPOTENCY_KEY");
    const submission = await ctx.db
      .query("discordPersonalIntakeSubmissions")
      .withIndex("by_draftId", (q) => q.eq("draftId", args.draftId))
      .unique();
    if (!submission || submission.actorUserId !== user._id) throw new Error("DRAFT_ACCESS");
    const fingerprint = await fingerprintOf(args.operation);
    if (submission.ownerKey) return previousPublication(ctx, args, submission, fingerprint);
    const { draft } = await ownSubmission(ctx, user._id, args.draftId);
    if (draft.version !== args.expectedVersion) throw new ConvexError({ code: "VERSION_CONFLICT" });
    if (draft.artworkIntentSourceId || (draft.fields.posterSourceId && !draft.artworkAssetId))
      throw new Error("ARTWORK_NOT_READY");
    const adminMode = Boolean(await getBrowserAdminMode(ctx, user._id));
    const owner = { ctx, session, adminMode };
    const outcome = args.operation.kind === "owner_create" ? ("published" as const) : ("updated" as const);
    const eventId =
      args.operation.kind === "owner_create"
        ? await createOwnerEvent(owner, draft, args.operation)
        : await updateOwnerEvent(owner, args.operation);
    const event = await applyArtwork(owner, args, eventId, draft);
    await ctx.db.patch(submission._id, {
      ownerKey: args.idempotencyKey,
      ownerFingerprint: fingerprint,
      ownerVersion: args.expectedVersion,
      ownerOutcome: outcome,
    });
    await resolvePersonalSubmission(ctx, draft._id, submission._id, eventId);
    await enqueueEventSync(ctx.db, ctx.scheduler, eventId, "upsert");
    return { eventId, eventPath: await eventPathForRecord(ctx.db, event), outcome };
  },
});
