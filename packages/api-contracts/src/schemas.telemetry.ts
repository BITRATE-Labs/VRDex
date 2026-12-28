import * as z from "zod/v4";
import { slug, timestampMs } from "./schemas.primitives";

const PublicTelemetryWorldDistributionSchema = z.object({
  vrchatWorldId: z.string().startsWith("wrld_"),
  samples: z.number().int().nonnegative(),
});

const PublicTelemetryRollupSchema = z.object({
  startAt: z.number().int().nonnegative(),
  endAt: z.number().int().nonnegative(),
  durationMinutes: z.number().nonnegative(),
  currentPopulation: z.number().int().nonnegative().optional(),
  activeInstanceCount: z.number().int().nonnegative(),
  peakConcurrency: z.number().int().nonnegative(),
  playerHours: z.number().nonnegative(),
  coverageRatio: z.number().min(0).max(1),
  groupMemberCount: z.number().int().nonnegative().optional(),
  groupMemberGrowth: z.number().int().optional(),
  worldDistribution: z.array(PublicTelemetryWorldDistributionSchema),
});

export const PublicStatisticsRangeInputSchema = z.object({
  statisticsStartAt: timestampMs.optional().describe("Community statistics start in Unix milliseconds. Supply both bounds; the elapsed range must be at most 24 hours."),
  statisticsEndAt: timestampMs.optional().describe("Exclusive community statistics end in Unix milliseconds, after the start and no later than now. Person profiles reject statistics ranges."),
}).superRefine(({ statisticsStartAt: start, statisticsEndAt: end }, ctx) => {
  if (start === undefined && end === undefined) return;
  if (start === undefined || end === undefined || start >= end || end - start > 86_400_000 || end > Date.now()) {
    ctx.addIssue({ code: "custom", message: "Supply both bounds, with end after start, no later than now, and at most 24 elapsed hours apart." });
  }
});

export const PublicProfileReadInputSchema = PublicStatisticsRangeInputSchema.safeExtend({
  slug,
  profileType: z.enum(["person", "community"]).optional(),
}).refine(input => input.profileType !== "person" || input.statisticsStartAt === undefined, {
  message: "Statistics ranges are only available for community profiles.",
});

const PublicPopulationPointSchema = z.object({
  observedAt: timestampMs,
  population: z.number().int().nonnegative(),
  instanceCount: z.number().int().nonnegative(),
}).strict();

export const PublicGroupPopulationSeriesSchema = z.object({
  startAt: timestampMs,
  endAt: timestampMs,
  coverageRatio: z.number().min(0).max(1),
  peakConcurrency: z.number().int().nonnegative(),
  playerHours: z.number().nonnegative(),
  buckets: z.array(z.object({
    startAt: timestampMs,
    endAt: timestampMs,
    populationMin: z.number().int().nonnegative().optional(),
    populationMax: z.number().int().nonnegative().optional(),
    populationLast: z.number().int().nonnegative().optional(),
    instanceCountMin: z.number().int().nonnegative().optional(),
    instanceCountMax: z.number().int().nonnegative().optional(),
    instanceCountLast: z.number().int().nonnegative().optional(),
    observedAt: timestampMs.optional(),
    observedSpans: z.array(z.object({
      startAt: timestampMs.describe("First in-window observation of the complete continuous segment. Repeated across bucket fragments of that segment."),
      endAt: timestampMs.describe("Last in-window observation of the complete continuous segment. Join fragments only when both segment bounds match."),
      points: z.array(PublicPopulationPointSchema).max(6),
    }).strict()),
  }).strict()).max(720),
}).strict();

const PublicManagedCommunityTelemetrySchema = z.object({
  publicationPolicy: z.literal("managed_categories").optional(),
  populationSeries: PublicGroupPopulationSeriesSchema.optional(),
  schemaVersion: z.literal(1),
  rollupVersion: z.string().min(1),
  freshness: z.enum(["current", "stale"]),
  observedAt: z.number().int().nonnegative().optional(),
  definitions: z.record(z.string(), z.object({
    unit: z.string().min(1),
    grain: z.string().min(1),
    gapPolicy: z.string().min(1),
  })),
  currentPopulation: z.object({
    value: z.number().int().nonnegative(),
    activeInstanceCount: z.number().int().nonnegative(),
    observedAt: z.number().int().nonnegative(),
    coverage: z.enum(["observed", "estimated", "stale", "unknown", "degraded"]),
  }).optional(),
  populationHistory: z.array(PublicTelemetryRollupSchema).optional(),
  groupMemberCount: z.object({
    value: z.number().int().nonnegative(),
    observedAt: z.number().int().nonnegative(),
  }).optional(),
  groupMemberGrowth: z.object({
    value: z.number().int(),
    startAt: z.number().int().nonnegative(),
    endAt: z.number().int().nonnegative(),
  }).optional(),
  instanceHistory: z.array(z.object({
    world: z.object({ slug, displayName: z.string().min(1) }).nullable(),
    openedAt: z.number().int().nonnegative(),
    lastObservedAt: z.number().int().nonnegative(),
    closedAt: z.number().int().nonnegative().optional(),
  })).max(20).optional(),
  eventRecaps: z.array(PublicTelemetryRollupSchema.extend({
    event: z.object({ slug, title: z.string().min(1) }).optional(),
  })).optional(),
}).meta({ description: "Managed community telemetry with category-specific public permissions." });

export const PublicAutomaticGroupStatisticsSchema = PublicManagedCommunityTelemetrySchema
  .omit({ instanceHistory: true, eventRecaps: true, populationHistory: true, publicationPolicy: true })
  .extend({
    publicationPolicy: z.literal("automatic_aggregate"),
    currentPopulation: PublicManagedCommunityTelemetrySchema.shape.currentPopulation.unwrap().strict().optional(),
    groupMemberCount: PublicManagedCommunityTelemetrySchema.shape.groupMemberCount.unwrap().strict().optional(),
    groupMemberGrowth: PublicManagedCommunityTelemetrySchema.shape.groupMemberGrowth.unwrap().strict().optional(),
    definitions: z.object({
      currentPopulation: PublicManagedCommunityTelemetrySchema.shape.definitions.valueType.strict().optional(),
      populationHistory: PublicManagedCommunityTelemetrySchema.shape.definitions.valueType.strict().optional(),
      groupMemberCount: PublicManagedCommunityTelemetrySchema.shape.definitions.valueType.strict().optional(),
      groupMemberGrowth: PublicManagedCommunityTelemetrySchema.shape.definitions.valueType.strict().optional(),
    }).strict(),
    populationHistory: z.array(PublicTelemetryRollupSchema.omit({ worldDistribution: true, groupMemberCount: true, groupMemberGrowth: true }).strict()).optional(),
  }).strict().meta({ description: "Public group aggregate statistics without world, instance, event or named membership details." });

export const PublicCommunityTelemetrySchema = z.union([
  PublicAutomaticGroupStatisticsSchema,
  PublicManagedCommunityTelemetrySchema,
]);

export const PublicGroupMembershipSchema = z.object({
  groupCreatedAt: timestampMs.optional(),
  latest: z.object({ value: z.number().int().nonnegative(), observedAt: timestampMs }),
  points: z.array(z.object({
    observedAt: timestampMs,
    value: z.number().int().nonnegative(),
    sampledBefore: z.literal(true).optional(),
  })).max(500),
}).meta({ description: "Timestamped observed membership for the primary linked VRChat group." });
