import type { SeriesPoint } from "../../../../../../../convex/_clubAnalyticsMath";
import type { Doc } from "../../../../../../../convex/_generated/dataModel";
import { observedChartPoints } from "./club-analytics-model";

export type InstanceObservation = SeriesPoint &
  Pick<Doc<"instancePopulationObservations">, "userCount" | "queueSize" | "platforms">;
export type InstanceChartPoint = {
  at: number;
  label: string;
  population: number | null;
  windows: number | null;
  android: number | null;
  queueSize: number | null;
  userCount: number | null;
  platforms: Record<string, number> | null;
};

const minute = 60_000;

function countersDisagree(point: InstanceObservation) {
  return (
    point.userCount != null &&
    Math.abs(point.value - point.userCount) >= Math.max(5, 0.45 * Math.max(point.value, point.userCount))
  );
}

function bounded(first: InstanceObservation, last: InstanceObservation, closedAt?: number | null) {
  return last.at > first.at && (closedAt == null || closedAt <= first.at || closedAt > last.at);
}

function markDisagreements(
  measured: InstanceObservation[],
  index: number,
  rejected: Set<number>,
  closedAt?: number | null,
) {
  const point = measured[index]!;
  const before = measured[index - 1]!;
  let end = index;
  while (
    end + 1 < measured.length &&
    countersDisagree(measured[end + 1]!) &&
    measured[end + 1]!.at - measured[end]!.at <= 4 * minute
  )
    end++;
  const last = measured[end]!;
  const after = measured[end + 1];
  if (
    after &&
    !countersDisagree(before) &&
    bounded(before, after, closedAt) &&
    last.at - point.at <= 12 * minute &&
    point.at - before.at <= 12 * minute &&
    after.at - last.at <= 12 * minute
  ) {
    for (const suspect of measured.slice(index, end + 1)) {
      const nearby =
        before.value + ((after.value - before.value) * (suspect.at - before.at)) / (after.at - before.at);
      if (
        Math.abs(suspect.value - nearby) >= 5 &&
        Math.abs(suspect.userCount! - nearby) <= Math.max(3, 0.35 * nearby)
      )
        rejected.add(suspect.at);
    }
  }
  return end;
}

function isolatedDrop(
  before: InstanceObservation,
  point: InstanceObservation,
  after: InstanceObservation,
  closedAt?: number | null,
) {
  const nearbyLow = Math.min(before.value, after.value);
  const nearbyHigh = Math.max(before.value, after.value);
  return (
    bounded(before, after, closedAt) &&
    after.at - before.at <= 20 * minute &&
    nearbyHigh - nearbyLow <= 0.3 * nearbyHigh &&
    nearbyLow - point.value >= 8 &&
    point.value <= 0.2 * nearbyLow
  );
}

export function filterInstanceObservations(
  observations: InstanceObservation[],
  { closedAt, androidSupported }: { closedAt?: number | null; androidSupported?: boolean } = {},
): InstanceObservation[] {
  const measured = observations.filter((point) => point.coverage === "observed");
  const rejected = new Set<number>();
  for (let index = 1; index < measured.length - 1; index++) {
    const point = measured[index]!;
    const before = measured[index - 1]!;
    if (countersDisagree(point)) {
      index = markDisagreements(measured, index, rejected, closedAt);
    } else if (point.userCount == null) {
      const after = measured[index + 1]!;
      if (isolatedDrop(before, point, after, closedAt)) rejected.add(point.at);
    }
  }

  let skipped = false;
  return observations.flatMap((point) => {
    if (rejected.has(point.at)) {
      skipped = true;
      return [];
    }
    const kept = { ...point, ...(skipped ? { breakBefore: true } : {}) };
    skipped = false;
    if (androidSupported === false && kept.platforms) {
      const platforms = { ...kept.platforms };
      delete platforms.android;
      kept.platforms = platforms;
    }
    return [kept];
  });
}

export function instanceChartPoints(observations: InstanceObservation[]): InstanceChartPoint[] {
  const byTime = new Map(observations.map((point) => [point.at, point]));
  return observedChartPoints(observations).map((point) => {
    const source = point.value !== null ? byTime.get(point.at) : undefined;
    return {
      at: point.at,
      label: point.label,
      population: point.value,
      windows: source?.platforms?.standalonewindows ?? null,
      android: source?.platforms?.android ?? null,
      queueSize: source?.queueSize ?? null,
      userCount: source?.userCount ?? null,
      platforms: source?.platforms ?? null,
    };
  });
}
