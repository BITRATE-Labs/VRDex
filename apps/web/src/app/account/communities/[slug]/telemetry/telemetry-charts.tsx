import { Card, SectionTitle } from "@/components/ui/card";
import { Notice } from "@/components/ui/notice";
import { type TelemetryDashboardData, formatNumber, formatTime, type ChartPoint } from "./telemetry-data";
import { type TelemetryState } from "./use-telemetry-dashboard";

export function LineChart({
  label,
  maxGapMs = 6 * 60_000,
  points,
}: {
  label: string;
  maxGapMs?: number;
  points: ChartPoint[];
}) {
  const drawablePoints = points.filter(
    (point) => point.state === undefined || point.state === "observed" || point.state === "estimated",
  );
  if (drawablePoints.length < 2)
    return <Notice variant="dashed">Not enough observed data for this range.</Notice>;
  const width = 720;
  const height = 220;
  const minAt = drawablePoints[0]!.at;
  const maxAt = drawablePoints[drawablePoints.length - 1]!.at;
  const maxValue = Math.max(1, ...drawablePoints.map((point) => point.value));
  const coordinate = (point: ChartPoint) => ({
    x: ((point.at - minAt) / Math.max(1, maxAt - minAt)) * width,
    y: height - (point.value / maxValue) * (height - 16),
  });
  const segments: ChartPoint[][] = [];
  for (const point of drawablePoints) {
    const segment = segments.at(-1);
    const previous = segment?.at(-1);
    if (!segment || !previous || point.at - previous.at > maxGapMs) segments.push([point]);
    else if (point.state !== previous.state) segments.push([previous, point]);
    else segment.push(point);
  }
  return (
    <div>
      <svg
        aria-label={`${label}. Maximum ${formatNumber(maxValue)}.`}
        className="h-56 w-full overflow-visible"
        role="img"
        viewBox={`0 0 ${width} ${height}`}
      >
        <line className="stroke-border" x1="0" x2={width} y1={height - 1} y2={height - 1} />
        {segments.map((segment, index) => (
          <polyline
            className="fill-none stroke-accent"
            key={`${segment[0]!.at}-${index}`}
            points={segment
              .map((point) => {
                const value = coordinate(point);
                return `${value.x},${value.y}`;
              })
              .join(" ")}
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth="3"
            strokeDasharray={(segment.at(-1)?.state ?? segment[0]?.state) === "estimated" ? "8 7" : undefined}
          />
        ))}
      </svg>
      <div className="mt-2 flex justify-between text-xs text-muted">
        <span>{formatTime(minAt)}</span>
        <span>{formatTime(maxAt)}</span>
      </div>
    </div>
  );
}

function SummaryCard({ label, value, detail }: { label: string; value: string; detail: string }) {
  return (
    <Card padding="sm" surface="strong">
      <p className="text-sm text-muted">{label}</p>
      <p className="mt-2 text-3xl font-semibold tracking-tight">{value}</p>
      <p className="mt-2 text-xs text-muted">{detail}</p>
    </Card>
  );
}

export function TelemetrySummary({
  data,
  canRead,
}: {
  data: TelemetryDashboardData;
  canRead: (category: string) => boolean;
}) {
  return (
    <div className="grid grid-cols-2 gap-3 xl:grid-cols-5">
      {canRead("current_population") ? (
        <SummaryCard
          detail={`${data.summary.activeInstanceCount} active instances`}
          label="Current population"
          value={formatNumber(data.summary.currentPopulation)}
        />
      ) : null}
      {canRead("population_history") ? (
        <SummaryCard
          detail="Observed range"
          label="Peak concurrency"
          value={formatNumber(data.summary.peakConcurrency)}
        />
      ) : null}
      {canRead("population_history") ? (
        <SummaryCard
          detail="Gap-aware estimate"
          label="Player hours"
          value={formatNumber(data.summary.playerHours, 1)}
        />
      ) : null}
      {canRead("group_size") ? (
        <SummaryCard
          detail={
            canRead("membership_movement") ? `${formatNumber(data.summary.groupMemberGrowth)} growth` : ""
          }
          label="Group members"
          value={formatNumber(data.summary.groupMemberCount)}
        />
      ) : null}
      {canRead("population_history") ? (
        <SummaryCard
          detail="Observed time only"
          label="Coverage"
          value={`${formatNumber((data.summary.coverageRatio ?? 0) * 100, 1)}%`}
        />
      ) : null}
    </div>
  );
}

export function TelemetryCharts({
  charts,
  canRead,
}: {
  charts: TelemetryState["charts"];
  canRead: (category: string) => boolean;
}) {
  const { rangeHours, populationPoints, activeInstancePoints, members } = charts;

  const maxGapMs = rangeHours === 24 ? 6 * 60_000 : rangeHours === 168 ? 2 * 60 * 60_000 : 2 * 24 * 60 * 60_000;

  return (
    <div className="grid gap-6 xl:grid-cols-3">
      {canRead("population_history") ? (
        <Card padding="lg">
          <SectionTitle>Population</SectionTitle>
          <div className="mt-7">
            <LineChart
              label="Population over time. Solid segments are observed, dashed segments are estimated, and missing coverage is blank"
              maxGapMs={maxGapMs}
              points={populationPoints}
            />
          </div>
          <p className="mt-4 text-xs text-muted">Solid observed · dashed estimated · blank missing</p>
        </Card>
      ) : null}
      {canRead("population_history") ? (
        <Card padding="lg">
          <SectionTitle>Active instances</SectionTitle>
          <div className="mt-7">
            <LineChart label="Active instances over time" maxGapMs={maxGapMs} points={activeInstancePoints} />
          </div>
        </Card>
      ) : null}
      {canRead("group_size") ? (
        <Card padding="lg">
          <SectionTitle>Group members</SectionTitle>
          <div className="mt-7">
            <LineChart
              label="Group members over time"
              maxGapMs={7 * 60 * 60_000}
              points={members.map((point) => ({
                at: point.observedAt,
                value: point.memberCount,
              }))}
            />
          </div>
        </Card>
      ) : null}
    </div>
  );
}
