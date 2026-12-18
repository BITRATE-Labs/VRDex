"use client";

import { useEffect, useState } from "react";
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { PublicCommunityTelemetrySchema, PublicProfileSchema } from "@vrdex/api-contracts";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { chartGapSegments, populationChartGapLimit } from "@/lib/chart-gap-segments";
import { Field, Input } from "@/components/ui/field";
import {
  buildPopulationChartModel,
  formatPopulationObservation,
  localStatisticsDate,
  localStatisticsDay,
  populationRangeInput,
  type PopulationSeries,
  type StatisticsRange,
} from "@/lib/public-group-statistics";
import {
  type CommunityActivityEntries,
  CommunityActivityDetails,
  CommunityActivitySection,
  CommunityActivitySummary,
} from "./community-activity-layout";
import { type GroupMembership, PublicGroupMembershipChart } from "./public-group-membership-chart";

function ObservationDetails({
  point,
}: {
  point: ReturnType<typeof buildPopulationChartModel>["observations"][number];
}) {
  return (
    <>
      <time dateTime={new Date(point.observedAt).toISOString()}>
        {formatPopulationObservation(point.observedAt)}
      </time>
      <p>
        {point.population.toLocaleString()} people · {point.instanceCount.toLocaleString()} instances
      </p>
    </>
  );
}

export function PublicGroupPopulationChart({
  series,
  range,
  onRangeChange,
}: {
  series: PopulationSeries;
  range: StatisticsRange;
  onRangeChange: (range: StatisticsRange) => void;
}) {
  const model = buildPopulationChartModel(series, series.endAt);
  const populationGaps = chartGapSegments(
    model.points.map((point) => ({ at: point.observedAt, value: point.population })),
    populationChartGapLimit,
  );
  const instanceGaps = chartGapSegments(
    model.points.map((point) => ({ at: point.observedAt, value: point.instanceCount })),
    populationChartGapLimit,
  );
  const [selected, setSelected] = useState<number | null>(null);
  const [rangeError, setRangeError] = useState(false);
  const observation = selected === null ? undefined : model.observations[selected];
  return (
    <div className="min-w-0 population-history">
      <div className="flex flex-wrap items-end gap-3">
        <h3 className="mr-auto text-sm font-semibold">Population history</h3>
        <Field>
          Inspect day
          <Input
            aria-label="Inspect day"
            type="date"
            value={range ? localStatisticsDate(range.startAt) : ""}
            onChange={(event) => {
              const next = localStatisticsDay(event.target.value);
              const valid =
                next === null || (next.endAt <= Date.now() && next.endAt - next.startAt <= 86_400_000);
              setRangeError(!valid);
              if (valid) {
                setSelected(null);
                onRangeChange(next);
              }
            }}
          />
        </Field>
        <Button
          variant="secondary"
          onClick={() => {
            setSelected(null);
            setRangeError(false);
            onRangeChange(null);
          }}
        >
          Last 24 hours
        </Button>
      </div>
      {rangeError ? (
        <p className="mt-2 text-sm text-danger" role="alert">
          Choose a completed day of at most 24 hours.
        </p>
      ) : null}
      {model.observations.length === 0 ? (
        <p className="mt-4 text-sm text-muted">No observations</p>
      ) : (
        <>
          <div className="mt-3 h-64 min-w-0" role="img" aria-label="Population history">
            <ResponsiveContainer width="100%" height="100%" minWidth={0}>
              <LineChart data={model.points} margin={{ top: 12, right: 12, left: 0, bottom: 0 }}>
                <CartesianGrid stroke="var(--border)" vertical={false} />
                <XAxis
                  dataKey="observedAt"
                  type="number"
                  domain={[series.startAt, series.endAt]}
                  tickFormatter={(at) =>
                    new Date(at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
                  }
                  tickCount={4}
                  tickLine={false}
                  axisLine={false}
                  minTickGap={28}
                  tick={{ fill: "var(--muted)", fontSize: 11 }}
                />
                <YAxis
                  allowDecimals={false}
                  width={44}
                  domain={[0, "dataMax"]}
                  tickLine={false}
                  axisLine={false}
                  tick={{ fill: "var(--muted)", fontSize: 11 }}
                />
                <Tooltip
                  cursor={false}
                  content={({ active, label }) => {
                    const point =
                      active && typeof label === "number"
                        ? model.observations.find((point) => point.observedAt === label)
                        : undefined;
                    return point ? (
                      <div className="rounded-card border border-border bg-surface px-3 py-2 text-sm shadow-panel">
                        <ObservationDetails point={point} />
                      </div>
                    ) : null;
                  }}
                />
                {populationGaps.map((segment) => (
                  <ReferenceLine
                    key={segment[0].x}
                    segment={segment}
                    stroke="var(--accent)"
                    strokeOpacity={0.65}
                    strokeWidth={2}
                    strokeDasharray="1 4"
                    strokeLinecap="round"
                  />
                ))}
                {instanceGaps.map((segment) => (
                  <ReferenceLine
                    key={segment[0].x}
                    segment={segment}
                    stroke="var(--muted)"
                    strokeOpacity={0.65}
                    strokeWidth={2}
                    strokeDasharray="1 4"
                    strokeLinecap="round"
                  />
                ))}
                <Line
                  name="People"
                  dataKey="population"
                  type="linear"
                  stroke="var(--accent)"
                  strokeWidth={2}
                  connectNulls={false}
                  isAnimationActive={false}
                  dot={({
                    cx,
                    cy,
                    payload,
                  }: {
                    cx?: number;
                    cy?: number;
                    payload?: { observedAt: number; population: number | null };
                  }) =>
                    payload?.population == null ? (
                      <g />
                    ) : (
                      <circle
                        cx={cx}
                        cy={cy}
                        r={3}
                        fill="var(--accent)"
                        data-observed-at={payload.observedAt}
                      />
                    )
                  }
                />
                <Line
                  name="Instances"
                  dataKey="instanceCount"
                  type="linear"
                  stroke="var(--muted)"
                  strokeWidth={2}
                  strokeDasharray="4 3"
                  connectNulls={false}
                  isAnimationActive={false}
                  dot={false}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
          <p className="mt-2 flex flex-wrap gap-4 text-xs text-muted">
            <span>
              <span
                aria-hidden="true"
                className="mr-1 inline-block w-5 border-t-2 border-accent align-middle"
              />
              People
            </span>
            <span>
              <span
                aria-hidden="true"
                className="mr-1 inline-block w-5 border-t-2 border-dashed border-muted align-middle"
              />
              Instances
            </span>
            {populationGaps.length || instanceGaps.length ? (
              <span>
                <span
                  aria-hidden="true"
                  className="mr-1 inline-block w-5 border-t-2 border-dotted border-muted align-middle"
                />
                Unobserved
              </span>
            ) : null}
          </p>
          <Field className="mt-3">
            Observation
            <input
              aria-label="Observation"
              type="range"
              min={0}
              max={model.observations.length - 1}
              value={selected ?? 0}
              onFocus={() => setSelected(selected ?? 0)}
              onChange={(event) => setSelected(Number(event.target.value))}
            />
          </Field>
          {observation ? (
            <div className="mt-2 text-sm" role="status" aria-label="Observation details">
              <ObservationDetails point={observation} />
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}

type PublicTelemetry = ReturnType<typeof PublicCommunityTelemetrySchema.parse>;
type ActivityTelemetry = CommunityActivityEntries &
  Pick<PublicTelemetry, "publicationPolicy" | "populationSeries" | "groupMemberCount" | "groupMemberGrowth"> & {
    currentPopulation?: Omit<NonNullable<PublicTelemetry["currentPopulation"]>, "coverage">;
  };

type CommunityActivity = {
  telemetry?: ActivityTelemetry;
  groupMembership?: GroupMembership;
  showCount: boolean;
  showHistory: boolean;
};

const activityProjection = PublicProfileSchema.pick({
  telemetry: true,
  groupMembership: true,
  appearance: true,
});

function freshPopulation(current: ActivityTelemetry["currentPopulation"], now: number) {
  return current && now >= current.observedAt && now - current.observedAt <= 360_000 ? current : undefined;
}
function visibleMembership({ telemetry, groupMembership, showCount, showHistory }: CommunityActivity) {
  const memberCount = showCount ? (groupMembership?.latest ?? telemetry?.groupMemberCount) : undefined;
  const memberGrowth = telemetry?.groupMemberGrowth;
  const membershipHistory = showHistory ? groupMembership : undefined;
  const automatic = telemetry?.publicationPolicy === "automatic_aggregate";
  const instanceHistory = automatic ? undefined : telemetry?.instanceHistory;
  const eventRecaps = automatic ? undefined : telemetry?.eventRecaps;
  return { memberCount, memberGrowth, membershipHistory, instanceHistory, eventRecaps };
}
function hasActivity({
  memberCount,
  memberGrowth,
  membershipHistory,
  instanceHistory,
  eventRecaps,
}: ReturnType<typeof visibleMembership>) {
  return Boolean(
    memberCount || memberGrowth || membershipHistory || instanceHistory?.length || eventRecaps?.length,
  );
}

function useCommunityActivity(slug: string, initialActivity: CommunityActivity, initialNow: number) {
  const [request, setRequest] = useState<{ range: StatisticsRange; revision: number }>({
    range: null,
    revision: 0,
  });
  const [loadedRange, setLoadedRange] = useState<StatisticsRange>(null);
  const [activity, setActivity] = useState(initialActivity);
  const [now, setNow] = useState(initialNow);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    const abort = new AbortController();
    const query = new URLSearchParams(
      Object.entries(populationRangeInput(request.range)).map(([key, value]) => [key, String(value)]),
    );
    void fetch(`/api/v0/communities/${encodeURIComponent(slug)}${query.size ? `?${query}` : ""}`, {
      signal: abort.signal,
      cache: "no-store",
    })
      .then(async (response) => {
        if (!response.ok) throw new Error("Profile read failed");
        const { telemetry, groupMembership, appearance } = activityProjection.parse(await response.json());
        const preferences =
          appearance && typeof appearance === "object"
            ? (appearance as {
                showMemberCount?: unknown;
                showMemberHistory?: unknown;
              })
            : undefined;
        if (abort.signal.aborted) return;
        setActivity({
          telemetry,
          groupMembership,
          showCount: preferences?.showMemberCount !== false,
          showHistory: preferences?.showMemberHistory !== false,
        });
        setLoadedRange(request.range);
      })
      .catch(() => {
        if (!abort.signal.aborted) setError(true);
      })
      .finally(() => {
        if (!abort.signal.aborted) setLoading(false);
      });
    return () => abort.abort();
  }, [request, slug]);
  function changeRange(range: StatisticsRange) {
    setLoading(true);
    setError(false);
    setRequest((previous) => ({ range, revision: previous.revision + 1 }));
  }
  return { activity, loading, error, now, loadedRange, changeRange };
}

function currentPopulation(current: NonNullable<ActivityTelemetry["currentPopulation"]>) {
  return (
    <Card className="mt-3" padding="sm" surface="strong">
      <p className="text-sm text-muted">In group instances</p>
      <p className="mt-2 text-3xl font-semibold">{current.value.toLocaleString("en-GB")} people</p>
      <p className="mt-1 text-xs text-muted">
        {current.activeInstanceCount.toLocaleString("en-GB")} active instances
      </p>
    </Card>
  );
}

export function CommunityPopulationHistory({
  slug,
  initialActivity,
  now: initialNow,
}: {
  slug: string;
  initialActivity: CommunityActivity;
  now: number;
}) {
  const { activity, loading, error, now, loadedRange, changeRange } = useCommunityActivity(
    slug,
    initialActivity,
    initialNow,
  );
  const { telemetry } = activity;
  const current = telemetry?.currentPopulation;
  const series = telemetry?.populationSeries;
  const fresh = freshPopulation(current, now);
  const visible = visibleMembership(activity);
  const showPopulation = series || fresh || error;
  if (!showPopulation && !hasActivity(visible)) return null;
  const { memberCount, memberGrowth, membershipHistory, instanceHistory, eventRecaps } = visible;
  return (
    <CommunityActivitySection>
      <CommunityActivitySummary memberCount={memberCount} memberGrowth={memberGrowth} />
      {showPopulation ? (
        <div className="mt-5 min-w-0">
          {series || fresh ? <p className="text-xs text-muted">{fresh ? "Current" : "Stale"}</p> : null}
          {fresh ? currentPopulation(fresh) : null}
          {error ? (
            <p className="mt-4 text-sm text-danger" role="alert">
              Profile read failed
            </p>
          ) : null}
          {series ? (
            <div className="mt-6" aria-busy={loading}>
              <PublicGroupPopulationChart series={series} range={loadedRange} onRangeChange={changeRange} />
            </div>
          ) : null}
        </div>
      ) : null}
      {membershipHistory ? (
        <div className="mt-6">
          <PublicGroupMembershipChart membership={membershipHistory} />
        </div>
      ) : null}
      <CommunityActivityDetails instanceHistory={instanceHistory} eventRecaps={eventRecaps} />
    </CommunityActivitySection>
  );
}
