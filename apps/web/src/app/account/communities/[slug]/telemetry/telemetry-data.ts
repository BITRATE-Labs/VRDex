type CoverageState = "observed" | "estimated" | "stale" | "unknown" | "degraded";
type PublicMetric =
  | "currentPopulation"
  | "populationHistory"
  | "groupMemberCount"
  | "groupMemberGrowth"
  | "eventRecaps";

export type TelemetryDashboardData = {
  readableCategories?: string[];
  community: { slug: string; displayName: string };
  integration: {
    state: string;
    groupVisibility?: string;
    joinPolicy?: string;
    vrchatGroupId?: string;
    lastSuccessfulObservationAt?: number;
    freshness: "current" | "stale";
    publicMetrics?: Record<PublicMetric, boolean>;
    collector?: {
      accountAlias: string;
      vrchatUserId: string;
      state: string;
    } | null;
  };
  summary: {
    currentPopulation?: number;
    activeInstanceCount?: number;
    peakConcurrency?: number;
    playerHours?: number;
    coverageRatio?: number;
    groupMemberCount?: number;
    groupMemberGrowth?: number;
    worlds?: Array<{ worldId: string; samples: number; population?: number }>;
  };
  population: Array<{
    observedAt: number;
    totalPopulation: number;
    activeInstanceCount: number;
    coverageState: CoverageState;
  }>;
  instancePopulation: Array<{
    sessionId: string;
    observedAt: number;
    population: number;
    vrchatWorldId: string;
    coverageState: CoverageState;
  }>;
  memberCounts: Array<{ observedAt: number; memberCount: number }>;
  rollups: Array<{
    _id?: string;
    eventId?: string;
    grain: "hour" | "day" | "event";
    bucketStartAt: number;
    bucketEndAt: number;
    currentPopulation?: number;
    activeInstanceCount?: number;
    peakConcurrency?: number;
    playerMinutes?: number;
    coverageRatio?: number;
    groupMemberCount?: number;
    groupMemberGrowth?: number;
    worldDistribution?: Array<{ vrchatWorldId: string; samples: number }>;
  }>;
  coverage: Array<{
    startedAt: number;
    endedAt?: number;
    state: CoverageState;
    reason?: string;
  }>;
  sessions: Array<{
    _id: string;
    providerInstanceId: string;
    vrchatWorldId: string;
    state: "open" | "closed";
    openedAt: number;
    lastObservedAt: number;
    closedAt?: number;
  }>;
  associations: Array<{
    _id: string;
    eventId: string;
    sessionId: string;
    state: "suggested" | "confirmed" | "rejected";
    confidence: number;
  }>;
  events: Array<{
    _id: string;
    slug?: string;
    title: string;
    startAt: number;
    endAt?: number;
  }>;
};

export function formatNumber(value: number | undefined, digits = 0) {
  return value === undefined
    ? "Not available"
    : new Intl.NumberFormat("en", { maximumFractionDigits: digits }).format(value);
}

export function formatTime(value: number | undefined) {
  return value === undefined
    ? "Not yet observed"
    : new Intl.DateTimeFormat(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
      }).format(new Date(value));
}

export type ChartPoint = { at: number; value: number; state?: CoverageState };
