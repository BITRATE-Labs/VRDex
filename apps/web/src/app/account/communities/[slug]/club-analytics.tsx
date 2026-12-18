"use client";

import { membershipChartGapLimit } from "@/lib/chart-gap-segments";
import { useEffect, useMemo, useState } from "react";
import { useClubDisplayAttempt, useClubDisplayFreshness } from "./club-display-freshness";
import { useQueries, useQuery } from "convex/react";
import { api } from "@convex-generated-api";
import { Card, SectionTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { ClubChart, metricTime } from "./club-chart";
import { ClubAssociationSuggestions } from "./club-association-suggestions";
import { ClubInstanceDetail, ClubInstanceList } from "./club-instances";
import { ClubRangeControls, useClubRange } from "./club-range";
import { membershipRangePoints, markMembershipMilestones, localDateKey } from "./club-analytics-model";
import { useClubWorkspace } from "./club-workspace";
import { ClubMembershipMovement, ClubMembershipActivity } from "./club-membership";
import {
  type Context,
  type Bucket,
  PreferencesEditor,
  DailyDetail,
  EventRecaps,
  Metric,
} from "./club-analytics-panels";

type DashboardProps = {
  context: Context;
  currentFresh: boolean;
  mode?: "home" | "analytics";
};
function useDashboard({ context, currentFresh, mode = "home" }: DashboardProps) {
  const workspace = useClubWorkspace();
  const communitySlug = workspace.community.slug;
  const { location, update, bounds, days } = useClubRange(context.preferences.rangeDays);
  const [customize, setCustomize] = useState(false);
  const [clockNow, setClockNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setClockNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  const can = (category: (typeof context.readableCategories)[number]) =>
    context.readableCategories.includes(category);
  const membershipAttempt = useClubDisplayAttempt(JSON.stringify([communitySlug, location.from, location.to]));
  const bucketQueries = useMemo(
    () =>
      Object.fromEntries(
        days.map((day) => [
          day.key,
          {
            query: api.clubAnalytics.getBucket,
            args: {
              communitySlug,
              startAt: day.startAt,
              endAt: day.endAt,
              freshnessNonce: membershipAttempt.attempt.nonce,
            },
          },
        ]),
      ),
    [communitySlug, days, membershipAttempt.attempt.nonce],
  );
  const bucketResults = useQueries(bucketQueries) as Record<string, Bucket | Error | undefined>;
  const buckets = days.map((day) => bucketResults[day.key]);
  const loading = buckets.some((bucket) => bucket === undefined);
  const failed = buckets.some((bucket) => bucket instanceof Error);
  const loaded = buckets.filter(
    (bucket): bucket is Bucket => bucket !== undefined && !(bucket instanceof Error),
  );
  const incomplete = loaded.some((bucket) => !bucket.complete);
  const widgets: readonly string[] =
    mode === "home"
      ? context.preferences.widgets
      : ["current", "activity", "movement", "membership_activity", "membership", "recaps"];
  const activityPoints = loaded.map((bucket) => ({
    at: bucket.startAt,
    value: bucket.population?.peak ?? null,
    label: new Date(bucket.startAt).toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
    }),
  }));
  const expiringMembership = loaded.find((bucket) => bucket.membership?.continuousUntil != null);
  // Reuse the server-calibrated monotonic timer. New reactive server evaluations
  // change the remaining duration, never the original absolute expiry.
  const membershipCoverageFresh = useClubDisplayFreshness(
    membershipAttempt,
    expiringMembership?.now ?? (loading ? undefined : null),
    expiringMembership?.now,
    (expiringMembership?.membership?.continuousUntil ?? 0) - (expiringMembership?.now ?? 0),
  );
  const memberPoints = markMembershipMilestones(membershipRangePoints(loaded, membershipCoverageFresh), {
    groupCreatedAt: context.groupCreatedAt,
    latestObservedAt: context.current.groupMemberObservedAt,
    ...bounds,
    now: clockNow,
  });
  const selectDay = (at: number) => update({ day: localDateKey(new Date(at)), instance: null });
  return {
    context,
    currentFresh,
    mode,
    workspace,
    communitySlug,
    location,
    update,
    bounds,
    days,
    customize,
    setCustomize,
    clockNow,
    can,
    loading,
    failed,
    loaded,
    incomplete,
    widgets,
    activityPoints,
    memberPoints,
    selectDay,
  };
}
type Dashboard = ReturnType<typeof useDashboard>;

function currentMetrics({ context, currentFresh, can, loading, incomplete, loaded }: Dashboard) {
  const widget = "current";
  return (
    <div key={widget} className="grid grid-cols-2 gap-3 xl:grid-cols-4">
      {can("current_population") ? (
        <>
          <Metric
            label="People now"
            value={currentFresh ? context.current.population : undefined}
            detail={
              context.current.observedAt ? `Observed ${metricTime(context.current.observedAt)}` : undefined
            }
          />
          <Metric label="Live instances" value={currentFresh ? context.current.activeInstances : undefined} />
        </>
      ) : null}
      {can("group_size") ? (
        <Metric
          label="Group members"
          value={context.current.groupMemberCount}
          detail={
            context.current.groupMemberObservedAt
              ? `Observed ${metricTime(context.current.groupMemberObservedAt)}`
              : undefined
          }
        />
      ) : null}
      {can("population_history") ? (
        <Metric
          label="Observed peak"
          value={
            loading || incomplete
              ? undefined
              : loaded.reduce<number | null>(
                  (peak, bucket) =>
                    bucket.population?.peak == null ? peak : Math.max(peak ?? 0, bucket.population.peak),
                  null,
                )
          }
        />
      ) : null}
    </div>
  );
}

function dailyActivity({
  location,
  communitySlug,
  bounds,
  context,
  loading,
  activityPoints,
  selectDay,
}: Dashboard) {
  const widget = "activity";
  return (
    <Card key={widget} padding="lg" className="min-w-0">
      <SectionTitle>{location.day ? "Activity on selected day" : "Daily activity"}</SectionTitle>
      <p className="mt-2 mb-5 text-xs text-muted">
        {location.day ? "Observed population" : "Peak observed people per day"}
      </p>
      {location.day ? (
        <DailyDetail communitySlug={communitySlug} {...bounds} kind="population" now={context.now} />
      ) : loading ? (
        <Notice role="status">Loading daily activity…</Notice>
      ) : (
        <ClubChart points={activityPoints} label="Peak people" kind="bar" onSelect={selectDay} />
      )}
    </Card>
  );
}

function membership({
  location,
  communitySlug,
  bounds,
  context,
  clockNow,
  loading,
  memberPoints,
  selectDay,
}: Dashboard) {
  const widget = "membership";
  return (
    <Card key={widget} padding="lg" className="min-w-0">
      <SectionTitle>Total group membership</SectionTitle>
      <div className="mt-5">
        {location.day ? (
          <DailyDetail
            communitySlug={communitySlug}
            {...bounds}
            kind="members"
            groupCreatedAt={context.groupCreatedAt}
            latestObservedAt={context.current.groupMemberObservedAt}
            now={clockNow}
          />
        ) : loading ? (
          <Notice role="status">Loading membership…</Notice>
        ) : (
          <ClubChart
            points={memberPoints}
            maxGapMs={membershipChartGapLimit}
            showIsolatedPoints
            label="Group members"
            onSelect={selectDay}
          />
        )}
      </div>
    </Card>
  );
}

function historyWidget(
  widget: string,
  { can, location, days, communitySlug, bounds, update, selectDay }: Dashboard,
) {
  if (widget === "movement" && can("membership_movement"))
    return (
      <ClubMembershipMovement
        key={widget}
        communitySlug={communitySlug}
        days={location.day ? days.filter((day) => day.key === location.day) : days}
        onSelect={selectDay}
      />
    );
  if (widget === "membership_activity" && can("individual_membership_history"))
    return (
      <ClubMembershipActivity
        key={widget}
        communitySlug={communitySlug}
        {...bounds}
        targetUserId={location.member ?? undefined}
        eventType={location.eventType ?? undefined}
        onFilterChange={(filters) =>
          update({ member: filters.targetUserId ?? null, eventType: filters.eventType ?? null })
        }
      />
    );
  if (widget === "instances" && can("instance_history"))
    return (
      <Card key={widget} padding="lg" className="min-w-0">
        <SectionTitle>Recent instances</SectionTitle>
        <ClubInstanceList
          communitySlug={communitySlug}
          kind="history"
          compact
          onSelect={(instance) => update({ instance })}
        />
      </Card>
    );
  if (widget === "recaps" && can("event_recaps"))
    return <EventRecaps key={widget} communitySlug={communitySlug} {...bounds} />;
  return null;
}

export function ClubAnalyticsContent(props: DashboardProps) {
  const dashboard = useDashboard(props);
  const {
    context,
    mode,
    workspace,
    communitySlug,
    location,
    update,
    customize,
    setCustomize,
    can,
    failed,
    incomplete,
    widgets,
  } = dashboard;
  return (
    <>
      {location.instance ? (
        <ClubInstanceDetail
          communitySlug={communitySlug}
          sessionId={location.instance}
          onBack={() => update({ instance: null })}
        />
      ) : null}
      <div hidden={Boolean(location.instance)}>
        <div className="grid gap-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h1 className="text-3xl font-semibold">{mode === "home" ? "Home" : "Analytics"}</h1>
            {mode === "home" ? (
              <Button onClick={() => setCustomize((value) => !value)}>Customize</Button>
            ) : null}
          </div>
          <ClubRangeControls location={location} update={update} />
          {customize ? (
            <PreferencesEditor
              communitySlug={communitySlug}
              owner={workspace.actor.kind === "owner"}
              context={context}
              onClose={() => setCustomize(false)}
            />
          ) : null}
          {context.epochStartedAt === null ? <Notice>No telemetry yet.</Notice> : null}
          {failed ? (
            <Notice variant="error" role="alert">
              Unable to load this range.
            </Notice>
          ) : null}
          {incomplete ? (
            <Notice variant="warning">
              Some days exceed the available summary size. Their values are omitted.
            </Notice>
          ) : null}
          {widgets.length === 0 ? <Notice variant="dashed">No widgets selected.</Notice> : null}
          {widgets.map((widget) => {
            if (widget === "current") return currentMetrics(dashboard);
            if (widget === "activity" && can("population_history")) return dailyActivity(dashboard);
            if (widget === "membership" && can("group_size")) return membership(dashboard);
            return historyWidget(widget, dashboard);
          })}
          {mode === "analytics" ? (
            <ClubAssociationSuggestions onSelectInstance={(instance) => update({ instance })} />
          ) : null}
        </div>
      </div>
    </>
  );
}

export function ClubAnalytics({ mode = "home" }: { mode?: "home" | "analytics" }) {
  const workspace = useClubWorkspace();
  const timing = useClubDisplayAttempt(workspace.community.slug);
  const context = useQuery(api.clubAnalytics.getContext, {
    communitySlug: workspace.community.slug,
    freshnessNonce: timing.attempt.nonce,
  });
  const currentFresh = useClubDisplayFreshness(timing, context?.now, context?.current.observedAt, 360_000);
  if (context === undefined) return <Notice role="status">Loading analytics…</Notice>;
  return <ClubAnalyticsContent context={context} currentFresh={currentFresh} mode={mode} />;
}
