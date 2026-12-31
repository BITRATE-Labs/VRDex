import { announcementBoundaries, pausedByDailyCap } from "./_discordIntake";
import { discordIntakeAlertKey } from "./_eventSync";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, type MutationCtx } from "./_generated/server";
import { notifyOps, resolveOps } from "./_opsAlerts";
import { capAlertKey } from "./discordIntake.admission";
import { restartQuietWindow } from "./discordIntake.messages";
import { v } from "convex/values";

// Longer than an action can run, so a run whose action died without failRun stops blocking its author.
const RUNNING_LEASE_MS = 15 * 60_000;

/** Closes a run that could not finish and alerts ops when the connector's last three runs all failed. */
export const failRun = internalMutation({
  args: { runId: v.id("discordIntakeRuns"), reason: v.string() },
  returns: v.null(),
  handler: async (ctx, { runId, reason }) => {
    const run = await ctx.db.get(runId);
    if (!run || run.state === "done" || run.state === "failed") return null;
    await closeFailedRun(ctx, run, reason, Date.now());
    return null;
  },
});

async function closeFailedRun(ctx: MutationCtx, run: Doc<"discordIntakeRuns">, reason: string, now: number) {
  // A run that failed before its claim still ranks in the alarm's window of recently started runs.
  await ctx.db.patch(run._id, { state: "failed", reason, startedAt: run.startedAt ?? now, finishedAt: now });
  if (run.draftId && (await ctx.db.get(run.draftId))) await ctx.db.patch(run.draftId, { expiresAt: now });
  const latest = await ctx.db
    .query("discordIntakeRuns")
    .withIndex("by_connectorId_startedAt", (q) => q.eq("connectorId", run.connectorId))
    .order("desc")
    .take(3);
  if (latest.length === 3 && latest.every((row) => row.state === "failed")) {
    const connector = await ctx.db.get(run.connectorId);
    await notifyOps(ctx, {
      key: discordIntakeAlertKey(run.connectorId),
      subject: "Discord intake runs failing",
      body: `Discord intake connector ${run.connectorId} (community ${connector?.communityProfileId}) failed its last 3 runs: ${latest.map((row) => row.reason).join(", ")}.`,
    });
  }
}

// An uncached delete only guards against an in-flight page or live delivery.
// Age from receipt, even if the post was old or the channel never advances again.
const DELETE_MARKER_MS = 6 * 3_600_000;
async function expireDeleteMarkers(ctx: MutationCtx, now: number) {
  const markers = await ctx.db
    .query("discordIntakeMessages")
    .withIndex("by_authorId_deletedAt", (q) =>
      q.eq("authorId", "").gte("deletedAt", 0).lte("deletedAt", now - DELETE_MARKER_MS),
    )
    .take(100);
  for (const marker of markers) await ctx.db.delete(marker._id);
}

/** The only closer of running rows past their lease: alerts ops and requeues each one's posts once. */
export const sweepStalledRuns = internalMutation({
  args: {},
  returns: v.object({ closed: v.number(), retried: v.number() }),
  handler: async (ctx) => {
    const now = Date.now();
    await expireDeleteMarkers(ctx, now);
    const stalled = await ctx.db
      .query("discordIntakeRuns")
      .withIndex("by_state_startedAt", (q) => q.eq("state", "running").lte("startedAt", now - RUNNING_LEASE_MS))
      .take(50);
    let retried = 0;
    for (const row of stalled) {
      const connector = await ctx.db.get(row.connectorId);
      let retryId: Id<"discordIntakeRuns"> | undefined;
      // Safe to redo: finishRun writes events and links atomically, so a dead action wrote neither. Once only: a post that kills the action must not burn the daily cap.
      if (!row.stalledRetry && connector && connector.direction !== "off" &&
        (connector.state === "active" || pausedByDailyCap(connector))) {
        for (const messageId of row.triggerMessageIds)
          retryId = await restartQuietWindow(ctx, connector, row.authorId, messageId);
      }
      if (retryId) {
        await ctx.db.patch(retryId, { stalledRetry: true });
        retried++;
      }
      // Dropped posts get a key per run: the connector key may be inside its dedupe window, which would swallow the last word on them.
      await notifyOps(ctx, {
        key: retryId ? discordIntakeAlertKey(row.connectorId) : `discord-intake-dropped:${row._id}`,
        subject: "Discord intake run stalled",
        body: `Discord intake connector ${row.connectorId} (community ${connector?.communityProfileId}) run ${row._id} stalled; its posts were ${retryId ? "requeued" : "not requeued"}.`,
      });
      // Last: its three-failures alert shares the connector key, and that email would say nothing about the requeue.
      await closeFailedRun(ctx, row, "stalled", now);
    }
    return { closed: stalled.length, retried };
  },
});

/** Reopens a connector the daily run cap paused; any other pause stays. */
export const resumeConnector = internalMutation({
  args: { connectorId: v.id("eventConnectors") },
  returns: v.null(),
  handler: async (ctx, { connectorId }) => {
    const connector = await ctx.db.get(connectorId);
    if (connector && pausedByDailyCap(connector)) {
      // A budget reset continues the same import, including its acknowledged page.
      const now = Date.now();
      await ctx.db.patch(connectorId, {
        state: "active", lastError: undefined, updatedAt: now,
        ...announcementBoundaries(connector, { state: "active" }, now),
      });
    }
    await resolveOps(ctx, capAlertKey(connectorId));
    return null;
  },
});
