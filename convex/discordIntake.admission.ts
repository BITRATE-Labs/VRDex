import {
  buildSourceText,
  discordAttachmentValidator,
  discordIntakeEnabled,
  findRunLink,
  importFrom,
  messageReferenceInstant,
  messageRow,
  messageUrl,
  pickPosterAttachments,
  quietWindowMs,
} from "./_discordIntake";
import { connectorMode, connectorsEnabled, requireConnectorAuthority } from "./_eventConnectors";
import { cancelPendingSchedule } from "./_eventSync";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, type DatabaseReader, type MutationCtx } from "./_generated/server";
import { notifyOps } from "./_opsAlerts";
import type { AnnouncementConnector, IntakeMessage } from "./discordIntake.messages";
import { ConvexError, v } from "convex/values";

export const DAY_MS = 86_400_000;

const CONTEXT_MS = 6 * 3_600_000;

const DAILY_RUN_CAP = 20;

type SkipReason = "connector_inactive" | "authority_lost" | "binding_cap" | "source_deleted" | "trigger_deleted" | "trigger_empty" | "superseded";

const skipReason = v.union(
  v.literal("connector_inactive"),
  v.literal("authority_lost"),
  v.literal("binding_cap"),
  v.literal("source_deleted"),
  v.literal("trigger_deleted"),
  v.literal("trigger_empty"),
  v.literal("superseded"),
  v.literal("deferred"),
);

export const capAlertKey = (connectorId: Id<"eventConnectors">) => `discord-intake-cap:${connectorId}`;

export const triggerRows = async (db: DatabaseReader, connectorId: Id<"eventConnectors">, messageIds: string[]) =>
  (await Promise.all(messageIds.map((messageId) => messageRow(db, connectorId, messageId)))).filter(
    (row) => row !== null,
  );

export const sourceRow = (db: DatabaseReader, connectorId: Id<"eventConnectors">, messageId: string) =>
  db
    .query("discordIntakeSources")
    .withIndex("by_connectorId_messageId", (q) => q.eq("connectorId", connectorId).eq("messageId", messageId))
    .first();

export type AnnouncementRun = Doc<"discordIntakeRuns">;

export const triggerRevision = (row: IntakeMessage) => (row.deletedAt === undefined ? row.updatedAt : null);

export function pausedByDailyCap(connector: AnnouncementConnector) {
  return connector.kind === "discord_announcements" && connector.direction === "import" &&
    connector.state === "paused" && connector.lastError === "binding_cap";
}

async function reschedulePending(ctx: MutationCtx, run: AnnouncementRun, at: number) {
  await cancelPendingSchedule(ctx.db, ctx.scheduler, run.scheduledFunctionId);
  const scheduledFunctionId = await ctx.scheduler.runAt(at, internal.discordIntakeRun.runPending, { runId: run._id });
  await ctx.db.patch(run._id, { scheduledFunctionId });
}

// The gateway may have acknowledged this page already. Keep the original batch
// pending so a duplicate delivery is never required to wake it up.
async function deferUntilReset(ctx: MutationCtx, run: AnnouncementRun, connector: AnnouncementConnector) {
  const now = Date.now();
  const pausedAt = connector.state === "paused" ? connector.updatedAt : now;
  const reset = new Date(pausedAt).setUTCHours(24, 0, 0, 0);
  await reschedulePending(ctx, run, Math.max(now, reset) + quietWindowMs(connector));
  return { kind: "skip", reason: "binding_cap" } as const;
}

async function deferWhileRunning(ctx: MutationCtx, connector: AnnouncementConnector, run: AnnouncementRun) {
  // One run per author at a time: two concurrent runs over the same post would each insert its link.
  // A running row past its lease defers this run too: sweepStalledRuns closes it, alerts, and joins its posts to this run.
  const running = await ctx.db
    .query("discordIntakeRuns")
    .withIndex("by_connectorId_authorId_state", (q) =>
      q.eq("connectorId", connector._id).eq("authorId", run.authorId).eq("state", "running"),
    )
    .first();
  if (!running) return false;
  await reschedulePending(ctx, run, Date.now() + quietWindowMs(connector));
  return true;
}

export async function authorityLost(ctx: MutationCtx, connector: AnnouncementConnector, now: number) {
  try {
    await requireConnectorAuthority(ctx, connector.communityProfileId, connector.authorityUserId);
    return false;
  } catch (error) {
    if (!(error instanceof ConvexError) || (error.data as { code?: unknown } | null)?.code !== "CONNECTOR_FORBIDDEN")
      throw error;
    await ctx.db.patch(connector._id, { state: "paused", lastError: "authority_lost", updatedAt: now });
    return true;
  }
}

async function admissionFailure(ctx: MutationCtx, connector: AnnouncementConnector, now: number) {
  if (await authorityLost(ctx, connector, now)) return "authority_lost" as const;
  const dayStart = new Date(now).setUTCHours(0, 0, 0, 0);
  const today = await ctx.db
    .query("discordIntakeRuns")
    .withIndex("by_connectorId_startedAt", (q) => q.eq("connectorId", connector._id).gte("startedAt", dayStart))
    .take(DAILY_RUN_CAP);
  if (today.length >= DAILY_RUN_CAP) {
    // Pin the legacy activation before updatedAt moves to the start of this pause.
    await ctx.db.patch(connector._id, {
      state: "paused", lastError: "binding_cap", updatedAt: now, discordImportFrom: importFrom(connector),
    });
    await notifyOps(ctx, {
      key: capAlertKey(connector._id),
      subject: "Discord intake daily cap reached",
      body: `Discord intake connector ${connector._id} (community ${connector.communityProfileId}) reached its daily run cap.`,
    });
    await ctx.scheduler.runAt(dayStart + DAY_MS, internal.discordIntake.resumeConnector, {
      connectorId: connector._id,
    });
    return "binding_cap" as const;
  }
  return null;
}

async function flagDeletedSources(
  ctx: MutationCtx,
  connector: AnnouncementConnector,
  priorEventIds: Awaited<ReturnType<typeof findRunLink>>["priorEventIds"],
  now: number,
) {
  let flagged = false;
  // An event loses its Discord source only when every post that ever fed it is gone; the event itself is never touched.
  for (const eventId of priorEventIds) {
    const sources = await ctx.db
      .query("discordIntakeSources")
      .withIndex("by_eventId", (q) => q.eq("eventId", eventId))
      .collect();
    const rows = await Promise.all(sources.map((row) => messageRow(ctx.db, row.connectorId, row.messageId)));
    if (!rows.every((row) => row === null || row.deletedAt !== undefined)) continue;
    const links = await ctx.db
      .query("eventSyncLinks")
      .withIndex("by_eventId", (q) => q.eq("eventId", eventId))
      .collect();
    for (const link of links) {
      if (link.connectorId !== connector._id || link.state !== "linked") continue;
      await ctx.db.patch(link._id, { state: "external_deleted", updatedAt: now });
      flagged = true;
    }
  }
  return flagged;
}

const changedAt = (post: IntakeMessage) => post.deletedAt ?? post.editedAt ?? post.createdAt;

const hasAnnouncementContent = (post: IntakeMessage) =>
  post.deletedAt === undefined && (post.content.trim().length > 0 || post.attachments.length > 0);

// A reconnect can deliver hours of an author's history in one second. Only
// posts inside the same original quiet window should share an event link.
async function takeFirstBatch(
  ctx: MutationCtx,
  connector: AnnouncementConnector,
  run: AnnouncementRun,
  posts: IntakeMessage[],
) {
  const ordered = [...posts].sort((a, b) => changedAt(a) - changedAt(b));
  const windowMs = quietWindowMs(connector);
  const split = ordered.findIndex((row, i) => i > 0 && changedAt(row) - changedAt(ordered[i - 1]) > windowMs);
  if (split < 0) return posts;
  const batch = ordered.slice(0, split);
  const remaining = ordered.slice(split).map(row => row.messageId);
  await ctx.db.patch(run._id, { triggerMessageIds: batch.map(row => row.messageId) });
  const runId = await ctx.db.insert("discordIntakeRuns", {
    connectorId: connector._id, authorId: run.authorId, triggerMessageIds: remaining, state: "pending", createdAt: Date.now(),
  });
  const scheduledFunctionId = await ctx.scheduler.runAfter(windowMs, internal.discordIntakeRun.runPending, { runId });
  await ctx.db.patch(runId, { scheduledFunctionId });
  return batch;
}

async function claimMessages(
  ctx: MutationCtx,
  run: AnnouncementRun,
  connector: AnnouncementConnector,
  triggers: IntakeMessage[],
  now: number,
) {
  const lastChange = Math.max(...triggers.map(changedAt));
  const recent = await ctx.db
    .query("discordIntakeMessages")
    .withIndex("by_connectorId_authorId_createdAt", (q) =>
      q
        .eq("connectorId", connector._id)
        .eq("authorId", run.authorId)
        .gte("createdAt", Math.max(now - CONTEXT_MS, importFrom(connector)))
        .lte("createdAt", lastChange),
    )
    // ponytail: newest 100 context posts; the source text keeps only 12,000 characters anyway.
    .order("desc")
    .take(100);
  const earlier = recent.filter(row => changedAt(row) <= lastChange);
  const messages = [...new Map([...earlier, ...triggers].map((row) => [row.messageId, row])).values()];
  const newest = messages.filter((row) => row.deletedAt === undefined).sort((a, b) => b.createdAt - a.createdAt)[0];
  // A context post another run already used is that run's flyer, not this one's.
  const context = messages.filter(
    (row) => row.attachments.length > 0 && !run.triggerMessageIds.includes(row.messageId),
  );
  const unusedContext = (
    await Promise.all(
      context.map(async (row) => ((await sourceRow(ctx.db, connector._id, row.messageId)) ? null : row)),
    )
  ).filter((row) => row !== null);
  const { sourceText, modelText, sourceIds } = buildSourceText(messages, run.triggerMessageIds);
  const posters = pickPosterAttachments(triggers, unusedContext);
  const posterUrls = new Set(posters.map(item => item.url));
  for (const row of unusedContext) {
    if (row.attachments.some(item => posterUrls.has(item.url))) sourceIds.add(row.messageId);
  }
  sourceIds.add(newest.messageId);
  const revisions = messages
    .filter(row => sourceIds.has(row.messageId) && !run.triggerMessageIds.includes(row.messageId))
    .map(row => ({ id: row._id, revision: row.updatedAt }));
  return { sourceText, modelText, sourceUrl: messageUrl(newest), posters, revisions };
}

export async function runBinding(ctx: MutationCtx, run: AnnouncementRun) {
  const connector = await ctx.db.get(run.connectorId);
  const community = connector && (await ctx.db.get(connector.communityProfileId));
  if (
    !discordIntakeEnabled() ||
    !connectorsEnabled() ||
    !connector ||
    connector.kind !== "discord_announcements" ||
    connector.direction !== "import" ||
    !community?.slug
  )
    return null;
  if (pausedByDailyCap(connector)) return { capped: connector };
  return connector.state === "active" ? { connector, community } : null;
}
/** Starts a debounced run, or closes it with a skip reason when the connector, its authority, its daily cap, or the posts no longer allow one. */
export const claimRun = internalMutation({
  args: { runId: v.id("discordIntakeRuns") },
  returns: v.union(
    v.object({ kind: v.literal("skip"), reason: skipReason }),
    v.object({
      kind: v.literal("run"),
      authorityUserId: v.id("users"),
      mode: connectorMode,
      sourceText: v.string(),
      modelText: v.string(),
      sourceUrl: v.string(),
      posters: v.array(discordAttachmentValidator),
      timeSources: v.array(v.object({ id: v.string(), text: v.string(), referenceInstant: v.string() })),
      context: v.object({
        trigger: v.literal("discord"),
        communitySlug: v.string(),
        connectorId: v.id("eventConnectors"),
        mode: connectorMode,
        priorEvents: v.array(v.object({ sourceMessageId: v.string(), eventSlug: v.string() })),
      }),
      draftId: v.optional(v.id("eventIntakeDrafts")),
    }),
  ),
  handler: async (ctx, { runId }) => {
    const now = Date.now();
    const run = await ctx.db.get(runId);
    // A stale invocation must not overwrite a run another invocation started or finished.
    if (run?.state !== "pending") return { kind: "skip" as const, reason: "connector_inactive" as const };
    const skip = async (reason: SkipReason) => {
      await ctx.db.patch(runId, { state: "done", reason, finishedAt: now });
      return { kind: "skip" as const, reason };
    };
    const binding = await runBinding(ctx, run);
    if (!binding) return skip("connector_inactive");
    if (binding.capped) return deferUntilReset(ctx, run, binding.capped);
    const { connector, community } = binding;

    if (await deferWhileRunning(ctx, connector, run)) return { kind: "skip" as const, reason: "deferred" as const };
    const failure = await admissionFailure(ctx, connector, now);
    if (failure === "binding_cap") return deferUntilReset(ctx, run, connector);
    if (failure) return skip(failure);

    // A pending batch may span a pause. Only posts changed in this activation may reach extraction.
    const from = importFrom(connector);
    const rows = await triggerRows(ctx.db, connector._id, run.triggerMessageIds);
    const inScope = rows.filter(
      (row) => row.createdAt >= from || (row.editedAt ?? 0) >= from || (row.deletedAt ?? 0) >= from,
    );
    const triggers = await takeFirstBatch(ctx, connector, run, inScope);
    const triggerMessageIds = triggers.map((row) => row.messageId);
    if (triggers.length === 0) return skip(rows.length ? "superseded" : "trigger_deleted");
    const { priorEvents, priorEventIds } = await findRunLink(ctx.db, connector._id, triggerMessageIds);
    const flagged = triggers.some((row) => row.deletedAt !== undefined)
      ? await flagDeletedSources(ctx, connector, priorEventIds, now)
      : false;
    if (triggers.every((row) => row.deletedAt !== undefined))
      return skip(flagged ? "source_deleted" : "trigger_deleted");
    // Earlier context alone must never start extraction after a blanking edit.
    if (!triggers.some(hasAnnouncementContent)) return skip("trigger_empty");

    const { revisions, ...sources } = await claimMessages(
      ctx,
      { ...run, triggerMessageIds },
      connector,
      triggers,
      now,
    );
    await ctx.db.patch(runId, {
      state: "running",
      startedAt: now,
      triggerMessageIds,
      claim: {
        authorityUserId: connector.authorityUserId,
        communityProfileId: connector.communityProfileId,
        importFrom: from,
        triggerRevisions: triggers.map(triggerRevision),
        context: revisions,
      },
    });
    return {
      kind: "run" as const,
      authorityUserId: connector.authorityUserId,
      mode: connector.mode,
      ...sources,
      timeSources: triggers
        .filter((row) => row.deletedAt === undefined)
        .map((row) => ({ id: row.messageId, text: row.content, referenceInstant: messageReferenceInstant(row) })),
      context: {
        trigger: "discord" as const,
        communitySlug: community.slug,
        connectorId: connector._id,
        mode: connector.mode,
        priorEvents,
      },
      ...(run.draftId ? { draftId: run.draftId } : {}),
    };
  },
});
