import { TELEMETRY_ROLLUP_VERSION } from "./_communityTelemetry";
import { resolveEventRecapWindow } from "./_eventRecapWindow";
import { internalMutation, internalQuery } from "./_generated/server";
import {
  checkRange,
  checkTarget,
  existingRollup,
  key,
  scopeFields,
  targetFields,
} from "./communityTelemetryRepair.targets";
import { paginationOptsValidator } from "convex/server";
import { v } from "convex/values";

export { preview, eventPage, previewEvent } from "./communityTelemetryRepair.preview";
export { repairTarget, refresh } from "./communityTelemetryRepair.execution";

export const inventory = internalQuery({
  args: {
    ...scopeFields,
    grain: targetFields.grain,
    legacy: v.optional(v.boolean()),
    paginationOpts: paginationOptsValidator,
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    checkRange(args.startAt, args.endAt);
    if (args.paginationOpts.numItems < 1 || args.paginationOpts.numItems > 50)
      throw new Error("Inventory page limit is 50.");
    const integration = await ctx.db.get(args.integrationId);
    if (!integration) throw new Error("Missing integration.");
    if (args.grain === "event") {
      if (!integration.communityProfileId) return { page: [], isDone: true, continueCursor: "" };
      const page = await ctx.db
        .query("events")
        .withIndex("by_communityProfileId_startAt", (q) =>
          q
            .eq("communityProfileId", integration.communityProfileId!)
            .gte("startAt", args.startAt)
            .lt("startAt", args.endAt),
        )
        .paginate(args.paginationOpts);
      const targets = [];
      for (const e of page.page) {
        const window = await resolveEventRecapWindow(ctx.db, e, integration);
        if (window?.rangeValid && window.sessionIds.length && window.endAt <= args.endAt)
          targets.push({
            grain: "event",
            bucketStartAt: window.startAt,
            bucketEndAt: window.endAt,
            eventId: e._id,
          });
      }
      return { ...page, page: targets };
    }
    if (args.legacy && !integration.communityProfileId) return { page: [], isDone: true, continueCursor: "" };
    const page = args.legacy
      ? await ctx.db
          .query("communityTelemetryRollups")
          .withIndex("by_communityProfileId_integrationId_grain_bucketStartAt", (q) =>
            q
              .eq("communityProfileId", integration.communityProfileId!)
              .eq("integrationId", undefined)
              .eq("grain", args.grain)
              .gte("bucketStartAt", args.startAt)
              .lt("bucketStartAt", args.endAt),
          )
          .paginate(args.paginationOpts)
      : await ctx.db
          .query("communityTelemetryRollups")
          .withIndex("by_integrationId_grain_bucketStartAt", (q) =>
            q
              .eq("integrationId", args.integrationId)
              .eq("grain", args.grain)
              .gte("bucketStartAt", args.startAt)
              .lt("bucketStartAt", args.endAt),
          )
          .paginate(args.paginationOpts);
    return {
      ...page,
      page: page.page
        .filter((r) => r.bucketEndAt <= args.endAt)
        .map((r) => ({
          grain: r.grain,
          bucketStartAt: r.bucketStartAt,
          bucketEndAt: r.bucketEndAt,
        })),
    };
  },
});

export const begin = internalMutation({
  args: {
    ...scopeFields,
    inventoryId: v.string(),
    expectedTargets: v.number(),
  },
  returns: v.id("communityTelemetryRepairRuns"),
  handler: async (ctx, args) => {
    checkRange(args.startAt, args.endAt);
    if (
      !args.inventoryId ||
      args.inventoryId.length > 100 ||
      !Number.isSafeInteger(args.expectedTargets) ||
      args.expectedTargets < 1 ||
      args.expectedTargets > 100000
    )
      throw new Error("Invalid repair inventory.");
    const previous = await ctx.db
      .query("communityTelemetryRepairRuns")
      .withIndex("by_inventoryId", (q) => q.eq("inventoryId", args.inventoryId))
      .unique();
    if (previous) {
      if (
        previous.integrationId !== args.integrationId ||
        previous.startAt !== args.startAt ||
        previous.endAt !== args.endAt ||
        previous.expectedTargets !== args.expectedTargets
      )
        throw new Error("Inventory scope changed.");
      return previous._id;
    }
    for (const state of ["assembling", "active"] as const) {
      const active = await ctx.db
        .query("communityTelemetryRepairRuns")
        .withIndex("by_version_state", (q) => q.eq("version", TELEMETRY_ROLLUP_VERSION).eq("state", state))
        .first();
      if (active) throw new Error("Another repair is active; resume it first.");
    }
    const integration = await ctx.db.get(args.integrationId);
    if (!integration) throw new Error("Missing integration.");
    return ctx.db.insert("communityTelemetryRepairRuns", {
      ...args,
      epochStartedAt: integration.telemetryEpochStartedAt ?? integration.createdAt,
      version: TELEMETRY_ROLLUP_VERSION,
      registeredTargets: 0,
      state: "assembling",
      createdAt: Date.now(),
    });
  },
});

export const append = internalMutation({
  args: {
    runId: v.id("communityTelemetryRepairRuns"),
    targets: v.array(v.object(targetFields)),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const run = await ctx.db.get(args.runId);
    if (!run || run.state !== "assembling" || args.targets.length > 50) throw new Error("Invalid inventory assembly.");
    let added = 0;
    for (const target of args.targets) {
      if (target.bucketStartAt < run.startAt || target.bucketEndAt > run.endAt)
        throw new Error("Target exceeds inventory scope.");
      await checkTarget(ctx, run.integrationId, target);
      const previous = await ctx.db
        .query("communityTelemetryRepairTargets")
        .withIndex("by_runId_key", (q) => q.eq("runId", run._id).eq("key", key(target)))
        .unique();
      if (previous) {
        if (previous.bucketEndAt !== target.bucketEndAt) throw new Error("Target scope changed.");
        continue;
      }
      const rollup = await existingRollup(ctx, run.integrationId, target);
      await ctx.db.insert("communityTelemetryRepairTargets", {
        ...target,
        runId: run._id,
        key: key(target),
        ...(rollup ? { rollupId: rollup._id } : {}),
        state: "pending",
        updatedAt: Date.now(),
      });
      added++;
    }
    if (run.registeredTargets + added > run.expectedTargets) throw new Error("Inventory scope exceeds target count.");
    await ctx.db.patch(run._id, {
      registeredTargets: run.registeredTargets + added,
    });
    return null;
  },
});

export const seal = internalMutation({
  args: { runId: v.id("communityTelemetryRepairRuns") },
  returns: v.null(),
  handler: async (ctx, { runId }) => {
    const run = await ctx.db.get(runId);
    if (!run || run.registeredTargets !== run.expectedTargets) throw new Error("Inventory is incomplete.");
    if (run.state === "assembling") await ctx.db.patch(runId, { state: "active" });
    return null;
  },
});

export const getRun = internalQuery({
  args: { runId: v.id("communityTelemetryRepairRuns") },
  returns: v.any(),
  handler: (ctx, { runId }) => ctx.db.get(runId),
});
