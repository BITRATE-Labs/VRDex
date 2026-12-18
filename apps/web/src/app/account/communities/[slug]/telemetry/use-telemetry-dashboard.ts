import { useConvexAuth, useMutation, useQuery } from "convex/react";
import { useEffect, useMemo, useState } from "react";
import { api } from "@convex-generated-api";
import { type TelemetryDashboardData, type ChartPoint } from "./telemetry-data";

function chartPoints(
  data: TelemetryDashboardData | null | undefined,
  population: TelemetryDashboardData["population"],
  cutoff: number,
  rangeHours: number,
  metric: "currentPopulation" | "activeInstanceCount",
): ChartPoint[] {
  if (!data) return [];
  if (rangeHours === 24)
    return population.map((point) => ({
      at: point.observedAt,
      value: metric === "currentPopulation" ? point.totalPopulation : point.activeInstanceCount,
      state: point.coverageState,
    }));
  const grain = rangeHours === 168 ? "hour" : "day";

  return data.rollups.flatMap((rollup) => {
    // Both series need a population observation and coverage. A missing sample is a gap.

    if (
      rollup.grain !== grain ||
      !(rollup.bucketStartAt >= cutoff) ||
      rollup.currentPopulation === undefined ||
      rollup.coverageRatio === undefined ||
      !(rollup.coverageRatio > 0)
    )
      return [];

    const value = rollup[metric];

    return value === undefined ? [] : [{ at: rollup.bucketStartAt, value }];
  });
}

export function useTelemetryDashboard(communitySlug: string, fixtureData?: TelemetryDashboardData) {
  const { isAuthenticated, isLoading: isAuthLoading } = useConvexAuth();
  const liveData: TelemetryDashboardData | null | undefined = useQuery(
    api.communityTelemetry.getPrivateDashboard,
    fixtureData || isAuthLoading || !isAuthenticated ? "skip" : { communitySlug },
  );
  const data = fixtureData ?? liveData;
  const associateEventInstance = useMutation(api.communityTelemetry.associateEventInstance);
  const reviewAssociationSuggestion = useMutation(api.communityTelemetry.reviewAssociationSuggestion);
  const [rangeHours, setRangeHours] = useState(24);
  const [eventId, setEventId] = useState("");
  const [sessionId, setSessionId] = useState("");
  const [inspectedSessionId, setInspectedSessionId] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const referenceNow = fixtureData?.integration.lastSuccessfulObservationAt ?? Date.now();
  const cutoff = referenceNow - rangeHours * 60 * 60_000;
  const population = useMemo(
    () => (data?.population ?? []).filter((point) => point.observedAt >= cutoff),
    [data, cutoff],
  );
  const members = useMemo(
    () => (data?.memberCounts ?? []).filter((point) => point.observedAt >= cutoff),
    [data, cutoff],
  );

  const populationPoints = useMemo(
    () => chartPoints(data, population, cutoff, rangeHours, "currentPopulation"),
    [cutoff, data, population, rangeHours],
  );

  const activeInstancePoints = useMemo(
    () => chartPoints(data, population, cutoff, rangeHours, "activeInstanceCount"),
    [cutoff, data, population, rangeHours],
  );

  async function perform(action: () => Promise<unknown>, success: string) {
    setBusy(true);
    setMessage(null);
    try {
      await action();
      setMessage(success);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "The telemetry change failed.");
    } finally {
      setBusy(false);
    }
  }

  return {
    isAuthenticated,
    isAuthLoading,
    data,
    mounted,
    message,
    rangeHours,
    setRangeHours,

    charts: { rangeHours, members, populationPoints, activeInstancePoints },

    inspection: { cutoff, inspectedSessionId, setInspectedSessionId },

    association: {
      communitySlug,
      associateEventInstance,
      reviewAssociationSuggestion,
      eventId,
      setEventId,
      sessionId,
      setSessionId,
      busy,
      fixtureData,
      perform,
    },
  };
}

export type TelemetryState = ReturnType<typeof useTelemetryDashboard>;
