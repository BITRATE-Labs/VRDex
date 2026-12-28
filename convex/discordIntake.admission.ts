import {
  buildDraftSourceText,
  buildSourceText,
  discordAttachmentValidator,
  discordIntakeEnabled,
  findRunLink,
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

type SkipReason = "connector_inactive" | "authority_lost" | "binding_cap" | "source_deleted" | "trigger_deleted";

const skipReason = v.union(
  v.literal("connector_inactive"),
  v.literal("authority_lost"),
  v.literal("binding_cap"),
  v.literal("source_deleted"),
  v.literal("trigger_deleted"),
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

async function deferWhileRunning(ctx: MutationCtx, connector: AnnouncementConnector, run: AnnouncementRun) {
  const runId = run._id;
  // One run per author at a time: two concurrent runs over the same post would each insert its link.
  // A running row past its lease defers this run too: sweepStalledRuns closes it, alerts, and joins its posts to this run.
  const running = await ctx.db
    .query("discordIntakeRuns")
    .withIndex("by_connectorId_authorId_state", (q) =>
      q.eq("connectorId", connector._id).eq("authorId", run.authorId).eq("state", "running"),
    )
    .first();
  if (running) {
    await cancelPendingSchedule(ctx.db, ctx.scheduler, run.scheduledFunctionId);
    const scheduledFunctionId = await ctx.scheduler.runAfter(
      quietWindowMs(connector),
      internal.discordIntakeRun.runPending,
      { runId },
    );
    await ctx.db.patch(runId, { scheduledFunctionId });
    return true;
  }
  return false;
}

async function admissionFailure(ctx: MutationCtx, connector: AnnouncementConnector, now: number) {
  const pause = (lastError: "authority_lost" | "binding_cap") =>
    ctx.db.patch(connector._id, { state: "paused", lastError, updatedAt: now });

  try {
    await requireConnectorAuthority(ctx, connector.communityProfileId, connector.authorityUserId);
  } catch (error) {
    if (!(error instanceof ConvexError) || (error.data as { code?: unknown } | null)?.code !== "CONNECTOR_FORBIDDEN")
      throw error;
    await pause("authority_lost");
    return "authority_lost" as const;
  }

  const dayStart = new Date(now).setUTCHours(0, 0, 0, 0);
  const today = await ctx.db
    .query("discordIntakeRuns")
    .withIndex("by_connectorId_startedAt", (q) => q.eq("connectorId", connector._id).gte("startedAt", dayStart))
    .take(DAILY_RUN_CAP);
  if (today.length >= DAILY_RUN_CAP) {
    await pause("binding_cap");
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

async function claimMessages(
  ctx: MutationCtx,
  run: AnnouncementRun,
  connector: AnnouncementConnector,
  triggers: IntakeMessage[],
  now: number,
) {
  const recent = await ctx.db
    .query("discordIntakeMessages")
    .withIndex("by_connectorId_authorId_createdAt", (q) =>
      q
        .eq("connectorId", connector._id)
        .eq("authorId", run.authorId)
        .gte("createdAt", now - CONTEXT_MS),
    )
    // ponytail: newest 100 context posts; the source text keeps only 12,000 characters anyway.
    .order("desc")
    .take(100);
  const messages = [...new Map([...recent, ...triggers].map((row) => [row.messageId, row])).values()];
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
  return { messages, newest, unusedContext };
}

async function activeBinding(ctx: MutationCtx, run: AnnouncementRun) {
  const connector = await ctx.db.get(run.connectorId);
  const community = connector && (await ctx.db.get(connector.communityProfileId));
  if (
    !discordIntakeEnabled() ||
    !connectorsEnabled() ||
    !connector ||
    connector.state !== "active" ||
    connector.direction === "off" ||
    !community?.slug
  )
    return null;
  return { connector, community };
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
    const binding = await activeBinding(ctx, run);
    if (!binding) return skip("connector_inactive");
    const { connector, community } = binding;

    if (await deferWhileRunning(ctx, connector, run)) return { kind: "skip" as const, reason: "deferred" as const };
    const failure = await admissionFailure(ctx, connector, now);
    if (failure) return skip(failure);

    const triggers = await triggerRows(ctx.db, connector._id, run.triggerMessageIds);
    const { priorEvents, priorEventIds } = await findRunLink(ctx.db, connector._id, run.triggerMessageIds);
    const flagged = triggers.some((row) => row.deletedAt !== undefined)
      ? await flagDeletedSources(ctx, connector, priorEventIds, now)
      : false;
    if (triggers.every((row) => row.deletedAt !== undefined))
      return skip(flagged ? "source_deleted" : "trigger_deleted");

    const { messages, newest, unusedContext } = await claimMessages(ctx, run, connector, triggers, now);
    await ctx.db.patch(runId, { state: "running", startedAt: now });
    return {
      kind: "run" as const,
      authorityUserId: connector.authorityUserId,
      mode: connector.mode,
      sourceText: buildDraftSourceText(messages),
      modelText: buildSourceText(messages, run.triggerMessageIds),
      sourceUrl: messageUrl(newest),
      posters: pickPosterAttachments(triggers, unusedContext),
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
