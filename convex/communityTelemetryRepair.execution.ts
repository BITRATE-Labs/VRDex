import { TELEMETRY_ROLLUP_VERSION } from "./_communityTelemetry";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { internalMutation, type MutationCtx } from "./_generated/server";
import { checkTarget, existingRollup, type Target } from "./communityTelemetryRepair.targets";
import { v } from "convex/values";

type RepairRun = Doc<"communityTelemetryRepairRuns">;

type RepairTarget = Doc<"communityTelemetryRepairTargets">;

async function computeTarget(ctx: MutationCtx, run: RepairRun, t: RepairTarget) {
  const integration = await checkTarget(ctx, run.integrationId, t);
  if ((integration.telemetryEpochStartedAt ?? integration.createdAt) !== run.epochStartedAt)
    throw new Error("Blocked: presentation epoch changed.");
  await existingRollup(ctx, run.integrationId, t);
  if (t.jobId && (await ctx.db.get(t.jobId))) {
    await ctx.runMutation(internal.communityTelemetry.continueEventRecapJob, { jobId: t.jobId });
  } else {
    await ctx.runMutation(internal.communityTelemetry.recomputeRollup, {
      integrationId: run.integrationId,
      ...(integration.communityProfileId ? { communityProfileId: integration.communityProfileId } : {}),
      grain: t.grain,
      bucketStartAt: t.bucketStartAt,
      bucketEndAt: t.bucketEndAt,
      ...(t.eventId ? { eventId: t.eventId } : {}),
    });
  }
}

async function checkRecomputedTarget(ctx: MutationCtx, run: RepairRun, t: RepairTarget) {
  const job = t.eventId
    ? await ctx.db
        .query("communityTelemetryEventRecapJobs")
        .withIndex("by_eventId", (q) => q.eq("eventId", t.eventId!))
        .first()
    : null;
  if (job?.failure) throw new Error(job.failure);
  const output = await existingRollup(ctx, run.integrationId, t);
  if (!job && !matchingOutput(output, run, t)) throw new Error("Recomputation produced no matching corrected rollup.");
  await ctx.db.patch(t._id, {
    ...(output ? { rollupId: output._id } : {}),
    ...(job ? { jobId: job._id } : {}),
    state: job ? "pending" : "corrected",
    error: undefined,
    updatedAt: Date.now(),
  });
}

export const repairTarget = internalMutation({
  args: { targetId: v.id("communityTelemetryRepairTargets") },
  returns: v.null(),
  handler: async (ctx, { targetId }): Promise<null> => {
    const t = await ctx.db.get(targetId);
    if (!t || t.state === "corrected") return null;
    const run = await ctx.db.get(t.runId);
    if (!run || run.state !== "active" || run.version !== TELEMETRY_ROLLUP_VERSION) return null;
    try {
      await computeTarget(ctx, run, t);
      await checkRecomputedTarget(ctx, run, t);
    } catch (error) {
      await ctx.db.patch(targetId, {
        state: "failed",
        error: (error instanceof Error ? error.message : "Repair failed").slice(0, 500),
        updatedAt: Date.now(),
      });
    }
    return null;
  },
});

async function refreshTarget(ctx: MutationCtx, run: RepairRun, t: RepairTarget) {
  let state = t.state;
  if (state !== "pending" || !t.eventId) return state;
  const job = await ctx.db
    .query("communityTelemetryEventRecapJobs")
    .withIndex("by_eventId", (q) => q.eq("eventId", t.eventId!))
    .unique();
  if (job) {
    if (job.failure) {
      state = "failed";
      await ctx.db.patch(t._id, {
        state,
        error: job.failure,
        jobId: job._id,
        updatedAt: Date.now(),
      });
    } else if (
      job.integrationId !== run.integrationId ||
      job.bucketStartAt !== t.bucketStartAt ||
      job.bucketEndAt !== t.bucketEndAt
    ) {
      state = "failed";
      await ctx.db.patch(t._id, {
        state,
        error: "Replacement recap scope differs from inventory",
        updatedAt: Date.now(),
      });
    } else if (t.jobId !== job._id)
      await ctx.db.patch(t._id, {
        jobId: job._id,
        updatedAt: Date.now(),
      });
  } else if (t.jobId) {
    const row = await existingRollup(ctx, run.integrationId, t);
    state = matchingOutput(row, run, t) ? "corrected" : "failed";
    await ctx.db.patch(t._id, {
      state,
      ...(row ? { rollupId: row._id } : {}),
      jobId: undefined,
      ...(state === "failed" ? { error: "Recap stopped without a corrected target" } : {}),
      updatedAt: Date.now(),
    });
  }
  return state;
}

export const refresh = internalMutation({
  args: {
    runId: v.id("communityTelemetryRepairRuns"),
    cursor: v.optional(v.string()),
  },
  returns: v.any(),
  handler: async (ctx, { runId, cursor }) => {
    const run = await ctx.db.get(runId);
    if (!run) throw new Error("Missing repair run.");
    const counts = { pending: 0, corrected: 0, failed: 0, blocked: 0 };
    const page = await ctx.db
      .query("communityTelemetryRepairTargets")
      .withIndex("by_runId_key", (q) => q.eq("runId", runId))
      .paginate({ cursor: cursor ?? null, numItems: 50 });
    for (const t of page.page) {
      const state = await refreshTarget(ctx, run, t);
      counts[state]++;
    }
    let outstanding = false;
    for (const state of ["pending", "failed", "blocked"] as const) {
      if (
        await ctx.db
          .query("communityTelemetryRepairTargets")
          .withIndex("by_runId_state", (q) => q.eq("runId", runId).eq("state", state))
          .first()
      )
        outstanding = true;
    }
    const complete = !outstanding && run.registeredTargets === run.expectedTargets && run.state !== "assembling";
    if (complete && run.state !== "complete") await ctx.db.patch(runId, { state: "complete" });
    return {
      ...counts,
      runId,
      complete,
      isDone: page.isDone,
      continueCursor: page.continueCursor,
      registeredTargets: run.registeredTargets,
      expectedTargets: run.expectedTargets,
    };
  },
});

function matchingOutput(
  row: Doc<"communityTelemetryRollups"> | null,
  run: Doc<"communityTelemetryRepairRuns">,
  target: Target,
) {
  return (
    row !== null &&
    row.integrationId === run.integrationId &&
    row.grain === target.grain &&
    row.eventId === target.eventId &&
    row.bucketStartAt === target.bucketStartAt &&
    row.bucketEndAt === target.bucketEndAt &&
    row.rollupVersion === run.version &&
    row.computedAt >= run.createdAt
  );
}
