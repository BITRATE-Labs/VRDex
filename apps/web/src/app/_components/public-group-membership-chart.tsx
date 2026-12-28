"use client";

import { useEffect, useState } from "react";
import { membershipChartGapLimit } from "@/lib/chart-gap-segments";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

export type GroupMembership = {
  groupCreatedAt?: number;
  latest: { value: number; observedAt: number };
  points: Array<{ observedAt: number; value: number; sampledBefore?: true }>;
};

const date = (at: number) =>
  new Date(at).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
const dateTime = (at: number) =>
  new Date(at).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone: "UTC",
    timeZoneName: "short",
  });

type Point = { observedAt: number; value: number | null };
function appendSegment(line: Point[], previous: Point, point: Point) {
  if (line.length) line.push({ observedAt: previous.observedAt + 1, value: null });
  line.push(previous, point);
}
function membershipSeries(observations: GroupMembership["points"]) {
  const observedLine: Point[] = [];
  const sampledLine: Point[] = [];
  const unobservedLine: Point[] = [];
  for (const [index, point] of observations.entries()) {
    const previous = observations[index - 1];
    const skippedDay =
      previous && Math.floor(point.observedAt / 86_400_000) - Math.floor(previous.observedAt / 86_400_000) > 1;
    if (previous && point.sampledBefore) {
      observedLine.push({ observedAt: previous.observedAt + 1, value: null });
      appendSegment(sampledLine, previous, point);
    } else if (skippedDay) {
      observedLine.push({ observedAt: previous.observedAt + 1, value: null });
      if (point.observedAt - previous.observedAt <= membershipChartGapLimit) {
        appendSegment(unobservedLine, previous, point);
      }
    }
    observedLine.push(point);
  }
  return { observedLine, sampledLine, unobservedLine };
}

export function PublicGroupMembershipChart({
  membership,
  showHeading = true,
}: { membership: GroupMembership; showHeading?: boolean }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  const observations = [...membership.points];
  if (!observations.some((point) => point.observedAt === membership.latest.observedAt)) {
    observations.push(membership.latest);
  }
  observations.sort((a, b) => a.observedAt - b.observedAt);
  const first = observations[0];
  if (!first) return null;

  const foundedAt =
    membership.groupCreatedAt !== undefined && membership.groupCreatedAt <= first.observedAt
      ? membership.groupCreatedAt
      : undefined;
  const today = membership.latest.observedAt <= now && now - membership.latest.observedAt <= 48 * 3600_000;
  const { observedLine, sampledLine, unobservedLine } = membershipSeries(observations);
  const ticks = [...new Set([first.observedAt, observations[observations.length - 1].observedAt])];

  return (
    <div className="min-w-0">
      {showHeading ? <h3 className="flex items-center gap-2 text-sm font-semibold">
        <span aria-hidden="true" className="w-4 border-t-2 border-accent" />
        Total group membership
      </h3> : null}
      {unobservedLine.length > 0 ? (
        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
          <span className="inline-flex items-center gap-1.5">
            <span aria-hidden="true" className="w-4 border-t-2 border-dotted border-muted" />
            Unobserved
          </span>
        </div>
      ) : null}
      <div className="mt-3 h-64 min-w-0 pr-2 sm:pr-0" role="group" aria-label="Total group membership">
        <ResponsiveContainer width="100%" height="100%" minWidth={0}>
          <LineChart data={observations} accessibilityLayer margin={{ top: 12, right: 12, left: 0, bottom: 0 }}>
            <CartesianGrid stroke="var(--border)" vertical={false} />
            <XAxis
              dataKey="observedAt"
              type="number"
              domain={["dataMin", "dataMax"]}
              padding={{ left: 16, right: 28 }}
              ticks={ticks}
              interval="preserveStartEnd"
              tickFormatter={date}
              tickLine={false}
              axisLine={false}
              height={35}
              tickMargin={6}
              minTickGap={28}
              tick={{ fill: "var(--muted)", fontSize: 12 }}
            />
            <YAxis
              width={52}
              allowDecimals={false}
              domain={[0, "auto"]}
              tickLine={false}
              axisLine={false}
              tick={{ fill: "var(--muted)", fontSize: 12 }}
            />
            <Tooltip
              cursor={false}
              content={({ active, label }) => {
                if (!active || typeof label !== "number") return null;
                const point = observations.find((item) => item.observedAt === label);
                if (!point) return null;
                const isFirst = label === first.observedAt;
                const isToday = today && label === membership.latest.observedAt;
                return (
                  <div className="rounded-card border border-border bg-surface px-3 py-2 text-sm shadow-panel">
                    <p className="text-muted">
                      {isFirst ? "First data point collected" : isToday ? "Today" : date(point.observedAt)}
                    </p>
                    {isFirst && isToday ? <p className="mt-1 text-muted">Today</p> : null}
                    {isToday || isFirst ? (
                      <p className="mt-1 text-muted">
                        {isToday ? dateTime(point.observedAt) : date(point.observedAt)}
                      </p>
                    ) : null}
                    {isFirst && foundedAt !== undefined ? (
                      <div className="mt-2 text-muted">
                        <p>Group founded</p>
                        <time dateTime={new Date(foundedAt).toISOString()}>{date(foundedAt)}</time>
                      </div>
                    ) : null}
                    <p className="mt-1 font-medium">
                      {point.value.toLocaleString()} {point.value === 1 ? "member" : "members"}
                    </p>
                  </div>
                );
              }}
            />
            {unobservedLine.length > 0 ? (
              <Line
                data={unobservedLine}
                dataKey="value"
                name="Unobserved"
                type="linear"
                stroke="var(--muted)"
                strokeWidth={2}
                strokeDasharray="3 4"
                dot={false}
                activeDot={false}
                isAnimationActive={false}
              />
            ) : null}
            {sampledLine.length > 0 ? (
              <Line
                data={sampledLine}
                dataKey="value"
                name="Group members"
                type="linear"
                stroke="var(--accent)"
                strokeOpacity={0.55}
                strokeWidth={2}
                strokeDasharray="7 5"
                dot={false}
                activeDot={false}
                isAnimationActive={false}
              />
            ) : null}
            <Line
              data={observedLine}
              dataKey="value"
              name="Group members"
              type="linear"
              stroke="var(--accent)"
              strokeWidth={2}
              dot={({ cx, cy, payload }: { cx?: number; cy?: number; payload?: Point }) =>
                payload?.value == null ? (
                  <g />
                ) : today && payload.observedAt === membership.latest.observedAt ? (
                  <g data-testid="group-today-dot">
                    <circle
                      cx={cx}
                      cy={cy}
                      r={7}
                      fill="var(--surface)"
                      stroke="var(--accent)"
                      strokeWidth={2}
                    />
                    <circle cx={cx} cy={cy} r={3} fill="var(--accent)" />
                  </g>
                ) : (
                  <circle cx={cx} cy={cy} r={3} fill="var(--accent)" />
                )
              }
              isAnimationActive={false}
            />
          </LineChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
