import { MAX_INTERPOLATION_GAP_MS } from "./_communityTelemetry";
import { resolveEventRecapWindow } from "./_eventRecapWindow";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { readLegacyRollupMapping, readManagedIntegration } from "./_groupObservationPolicy";
import { v } from "convex/values";

export const targetFields = {
  grain: v.union(v.literal("hour"), v.literal("day"), v.literal("event")),
  bucketStartAt: v.number(),
  bucketEndAt: v.number(),
  eventId: v.optional(v.id("events")),
};

export type Target = Pick<
  Doc<"communityTelemetryRepairTargets">,
  "grain" | "bucketStartAt" | "bucketEndAt" | "eventId"
>;

export const key = (t: Target) => `${t.grain}:${t.bucketStartAt}:${t.eventId ?? ""}`;

export const scopeFields = {
  integrationId: v.id("communityVrchatIntegrations"),
  startAt: v.number(),
  endAt: v.number(),
};

export function checkRange(start: number, end: number) {
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    end <= start ||
    end - start > 93 * 86400_000 ||
    end > Date.now()
  )
    throw new Error("Invalid repair scope: choose a past range of at most 93 days.");
}

async function checkEventTarget(
  ctx: QueryCtx | MutationCtx,
  integration: Doc<"communityVrchatIntegrations">,
  t: Target,
) {
  if (!t.eventId || !integration.communityProfileId) throw new Error("Blocked: missing event mapping.");
  const event = await ctx.db.get(t.eventId);
  const current = await readManagedIntegration(ctx.db, integration.communityProfileId);
  if (
    event?.scheduleKind === "date_only" ||
    current?._id !== integration._id ||
    event?.communityProfileId !== integration.communityProfileId ||
    event.startAt !== t.bucketStartAt
  )
    throw new Error("Blocked: event scope changed.");
  const window = await resolveEventRecapWindow(ctx.db, event, integration);
  if (!window?.rangeValid || window.endAt !== t.bucketEndAt) throw new Error("Blocked: event scope changed.");
  if (!window.sessionIds.length) throw new Error("Blocked: event has no confirmed instance.");
}

export async function checkTarget(
  ctx: QueryCtx | MutationCtx,
  integrationId: Id<"communityVrchatIntegrations">,
  t: Target,
) {
  const integration = await ctx.db.get(integrationId);
  if (!integration) throw new Error("Blocked: integration is missing.");
  const epoch = integration.telemetryEpochStartedAt ?? integration.createdAt;
  checkRange(t.bucketStartAt, t.bucketEndAt);
  if (t.bucketStartAt < epoch) throw new Error("Blocked: ambiguous historical epoch mapping.");
  if (t.grain === "event") {
    await checkEventTarget(ctx, integration, t);
  } else if (t.eventId || t.bucketEndAt - t.bucketStartAt !== (t.grain === "hour" ? 3600_000 : 86400_000)) {
    throw new Error("Blocked: invalid bucket identity.");
  }
  if (t.grain !== "event") {
    const raw = await ctx.db
      .query("communityPopulationObservations")
      .withIndex("by_integrationId_observedAt", (q) =>
        q
          .eq("integrationId", integrationId)
          .gte("observedAt", Math.max(epoch, t.bucketStartAt - MAX_INTERPOLATION_GAP_MS))
          .lte("observedAt", t.bucketEndAt + MAX_INTERPOLATION_GAP_MS),
      )
      .first();
    if (!raw) throw new Error("Blocked: raw observations are missing.");
  }
  return integration;
}

export async function existingRollup(
  ctx: QueryCtx | MutationCtx,
  integrationId: Id<"communityVrchatIntegrations">,
  t: Target,
) {
  const rows = t.eventId
    ? await ctx.db
        .query("communityTelemetryRollups")
        .withIndex("by_integrationId_eventId_rollupVersion", (q) =>
          q.eq("integrationId", integrationId).eq("eventId", t.eventId),
        )
        .take(2)
    : await ctx.db
        .query("communityTelemetryRollups")
        .withIndex("by_integrationId_grain_bucketStartAt", (q) =>
          q.eq("integrationId", integrationId).eq("grain", t.grain).eq("bucketStartAt", t.bucketStartAt),
        )
        .take(2);
  if (rows.length > 1) throw new Error("Blocked: duplicate rollup identity.");
  const integration = await ctx.db.get(integrationId);
  if (integration?.communityProfileId) {
    const legacy = t.eventId
      ? await ctx.db
          .query("communityTelemetryRollups")
          .withIndex("by_eventId_integrationId", (q) => q.eq("eventId", t.eventId).eq("integrationId", undefined))
          .take(2)
      : await ctx.db
          .query("communityTelemetryRollups")
          .withIndex("by_communityProfileId_integrationId_grain_bucketStartAt", (q) =>
            q
              .eq("communityProfileId", integration.communityProfileId!)
              .eq("integrationId", undefined)
              .eq("grain", t.grain)
              .eq("bucketStartAt", t.bucketStartAt),
          )
          .take(2);
    if (legacy.length) {
      const mapping = await readLegacyRollupMapping(ctx.db, integration.communityProfileId);
      if (rows.length || legacy.length > 1 || mapping.kind !== "resolved" || mapping.integration._id !== integrationId)
        throw new Error("Blocked: ambiguous legacy rollup mapping.");
      return legacy[0];
    }
  }
  return rows[0] ?? null;
}
