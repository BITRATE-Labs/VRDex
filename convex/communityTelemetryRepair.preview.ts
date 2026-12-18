import { populationPairHasGap } from "./_collectionCoverage";
import { MAX_INTERPOLATION_GAP_MS, TELEMETRY_ROLLUP_VERSION, computePopulationMetrics } from "./_communityTelemetry";
import { resolveEventRecapWindow } from "./_eventRecapWindow";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalAction, internalQuery } from "./_generated/server";
import { populationRollupValues } from "./communityTelemetry";
import { checkTarget, existingRollup, targetFields, type Target } from "./communityTelemetryRepair.targets";
import { v } from "convex/values";

export const preview = internalQuery({
  args: { integrationId: v.id("communityVrchatIntegrations"), ...targetFields },
  returns: v.any(),
  handler: async (ctx, args) => {
    try {
      const integration = await checkTarget(ctx, args.integrationId, args);
      const previous = await existingRollup(ctx, args.integrationId, args);
      if (args.grain === "event") return { status: "event", previous };
      const proposed = await populationRollupValues(ctx, integration, {
        ...args,
        grain: args.grain,
      });
      const raw = await ctx.db
        .query("communityPopulationObservations")
        .withIndex("by_integrationId_observedAt", (q) =>
          q
            .eq("integrationId", integration._id)
            .gte("observedAt", args.bucketStartAt - MAX_INTERPOLATION_GAP_MS)
            .lte("observedAt", args.bucketEndAt + MAX_INTERPOLATION_GAP_MS),
        )
        .first();
      if (!raw) throw new Error("Blocked: raw observations are missing.");
      return { status: "ready", previous, proposed };
    } catch (error) {
      return {
        status: "blocked",
        error: error instanceof Error ? error.message : "Invalid target",
      };
    }
  },
});

export const eventPage = internalQuery({
  args: {
    integrationId: v.id("communityVrchatIntegrations"),
    ...targetFields,
    cursor: v.union(v.string(), v.null()),
    previousAt: v.optional(v.number()),
  },
  returns: v.any(),
  handler: async (ctx, args) => {
    const integration = await checkTarget(ctx, args.integrationId, args);
    const epoch = integration.telemetryEpochStartedAt ?? integration.createdAt;
    const page = await ctx.db
      .query("instancePopulationObservations")
      .withIndex("by_integrationId_observedAt", (q) =>
        q
          .eq("integrationId", integration._id)
          .gte("observedAt", Math.max(epoch, args.bucketStartAt - MAX_INTERPOLATION_GAP_MS))
          .lte("observedAt", args.bucketEndAt + MAX_INTERPOLATION_GAP_MS),
      )
      .paginate({ cursor: args.cursor, numItems: 100 });
    const rows: Array<{
      at: number;
      value: number;
      coverage: string;
      sessionId: Id<"instanceSessions">;
      breakBefore?: boolean;
    }> = [];
    const event = args.eventId ? await ctx.db.get(args.eventId) : null;
    const window = event ? await resolveEventRecapWindow(ctx.db, event, integration) : null;
    const associated = new Set(window?.sessionIds ?? []);
    for (const p of page.page) {
      if (associated.has(p.sessionId))
        rows.push({
          at: p.observedAt,
          value: p.population,
          coverage: p.coverageState,
          sessionId: p.sessionId,
        });
    }
    let previousAt = args.previousAt;
    for (const row of rows) {
      row.breakBefore =
        previousAt !== undefined &&
        row.at > previousAt &&
        row.at - previousAt <= MAX_INTERPOLATION_GAP_MS &&
        (await populationPairHasGap(ctx, {
          integrationId: integration._id,
          epochStartedAt: epoch,
          startAt: previousAt,
          endAt: row.at,
        }));
      previousAt = row.at;
    }
    return {
      rows,
      isDone: page.isDone,
      continueCursor: page.continueCursor,
      lastAt: previousAt,
    };
  },
});

type PreviewRow = {
  at: number;
  value: number;
  coverage: string;
  breakBefore?: boolean;
  sessionId: string;
};

type PreviewTotals = Map<
  number,
  {
    value: number;
    valid: boolean;
    sessions: Set<string>;
    breakBefore: boolean;
  }
>;

function accumulatePage(totals: PreviewTotals, rows: PreviewRow[]) {
  for (const row of rows) {
    const total = totals.get(row.at) ?? {
      value: 0,
      valid: false,
      sessions: new Set<string>(),
      breakBefore: false,
    };
    if (total.sessions.has(row.sessionId)) continue;
    total.sessions.add(row.sessionId);
    total.breakBefore ||= row.breakBefore === true;
    if (row.coverage === "observed" || row.coverage === "estimated") {
      total.value += row.value;
      total.valid = true;
    }
    totals.set(row.at, total);
  }
}

function proposedRollup(totals: PreviewTotals, args: Target, previous: unknown) {
  const points = [...totals].map(([at, t]) => ({
    at,
    value: t.value,
    coverage: t.valid ? "observed" : "unknown",
    breakBefore: t.breakBefore,
  }));
  const metrics = computePopulationMetrics(
    points.map((p) => ({
      observedAt: p.at,
      population: p.value,
      coverageState: p.coverage === "observed" ? "observed" : "unknown",
      breakBefore: p.breakBefore,
      instanceKey: "aggregate",
      worldId: "aggregate",
    })),
    args.bucketStartAt,
    args.bucketEndAt,
  );
  if (!points.length) throw new Error("Blocked: raw observations are missing.");
  return {
    status: "ready",
    previous,
    proposed: {
      peakConcurrency: metrics.peakConcurrency,
      playerMinutes: metrics.playerMinutes,
      coverageRatio: metrics.coverageRatio,
      rollupVersion: TELEMETRY_ROLLUP_VERSION,
      activeInstanceCount: Math.max(
        0,
        ...[...totals]
          .filter(([at]) => at >= args.bucketStartAt && at < args.bucketEndAt)
          .map(([, t]) => t.sessions.size),
      ),
    },
  };
}

export const previewEvent = internalAction({
  args: { integrationId: v.id("communityVrchatIntegrations"), ...targetFields },
  returns: v.any(),
  handler: async (ctx, args): Promise<Record<string, unknown>> => {
    try {
      if (args.grain !== "event") throw new Error("Event preview requires an event target.");
      const previous = await ctx.runQuery(internal.communityTelemetryRepair.preview, args);
      if (previous.status !== "event") return previous;
      let cursor: string | null = null,
        previousAt: number | undefined;
      const totals: PreviewTotals = new Map();
      for (let n = 0; n < 10000; n++) {
        const page: {
          rows: PreviewRow[];
          lastAt?: number;
          isDone: boolean;
          continueCursor: string;
        } = await ctx.runQuery(internal.communityTelemetryRepair.eventPage, {
          ...args,
          cursor,
          ...(previousAt === undefined ? {} : { previousAt }),
        });
        accumulatePage(totals, page.rows);
        if (page.lastAt !== undefined) previousAt = page.lastAt;
        if (page.isDone) return proposedRollup(totals, args, previous.previous);
        cursor = page.continueCursor;
      }
      throw new Error("Event preview exceeded its page limit.");
    } catch (error) {
      return {
        status: "blocked",
        error: error instanceof Error ? error.message : "Event preview failed",
      };
    }
  },
});
