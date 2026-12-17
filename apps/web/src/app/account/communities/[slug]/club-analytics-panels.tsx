import { membershipChartGapLimit, populationChartGapLimit } from "@/lib/chart-gap-segments";
import { useEffect, useState } from "react";
import { useMutation, usePaginatedQuery, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "@convex-generated-api";
import { Card, SectionTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { CheckboxField, Field, Input, Select } from "@/components/ui/field";
import { Notice } from "@/components/ui/notice";
import { ClubChart, metricNumber, metricTime } from "./club-chart";
import { observedChartPoints } from "./club-instances";
import {
  membershipChartPoints,
  markMembershipMilestones,
  homeWidgetLabels,
  moveWidget,
  type RangeDays,
} from "./club-analytics-model";
import { formatZonedDateTimeInput } from "@/lib/calendar/zoned-date-time";

export type Context = FunctionReturnType<typeof api.clubAnalytics.getContext>;

export type Bucket = FunctionReturnType<typeof api.clubAnalytics.getBucket>;

export function PreferencesEditor({
  communitySlug,
  owner,
  context,
  onClose,
}: {
  communitySlug: string;
  owner: boolean;
  context: Context;
  onClose: () => void;
}) {
  const save = useMutation(api.clubAnalytics.savePreferences);
  const reset = useMutation(api.clubAnalytics.resetPersonalPreferences);
  const [scope, setScope] = useState<"personal" | "club">("personal");
  const [widgets, setWidgets] = useState(context.preferences.widgets);
  const [rangeDays, setRangeDays] = useState<RangeDays>(context.preferences.rangeDays);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const setScopeValues = (next: "personal" | "club") => {
    setScope(next);
    const preference = next === "club" ? context.clubDefaults : context.preferences;
    setWidgets(preference.widgets);
    setRangeDays(preference.rangeDays);
  };
  return (
    <Card padding="lg">
      <div className="flex items-center justify-between gap-3">
        <SectionTitle>Customize Home</SectionTitle>
        <Button size="sm" onClick={onClose}>
          Close
        </Button>
      </div>
      <div className="mt-5 grid gap-5 sm:grid-cols-2">
        {owner ? (
          <Field>
            Apply to
            <Select value={scope} onChange={(event) => setScopeValues(event.target.value as typeof scope)}>
              <option value="personal">My dashboard</option>
              <option value="club">Club default</option>
            </Select>
          </Field>
        ) : null}
        <Field>
          Preferred range
          <Select value={rangeDays} onChange={(event) => setRangeDays(Number(event.target.value) as RangeDays)}>
            <option value="7">Last 7 days</option>
            <option value="30">Last 30 days</option>
            <option value="90">Last 90 days</option>
          </Select>
        </Field>
      </div>
      <div className="mt-5 grid gap-2">
        {[...widgets, ...Object.keys(homeWidgetLabels).filter((key) => !widgets.includes(key))].map(
          (widget) => (
            <div
              key={widget}
              className="flex flex-wrap items-center justify-between gap-3 border-b border-border py-2"
            >
              <CheckboxField
                checked={widgets.includes(widget)}
                onChange={(event) =>
                  setWidgets((value) =>
                    event.target.checked ? [...value, widget] : value.filter((id) => id !== widget),
                  )
                }
              >
                {homeWidgetLabels[widget as keyof typeof homeWidgetLabels]}
              </CheckboxField>
              <div className="flex gap-1">
                <Button
                  size="sm"
                  aria-label={`Move ${homeWidgetLabels[widget as keyof typeof homeWidgetLabels]} up`}
                  disabled={!widgets.includes(widget) || widgets.indexOf(widget) === 0}
                  onClick={() => setWidgets((value) => moveWidget(value, widget, -1))}
                >
                  Up
                </Button>
                <Button
                  size="sm"
                  aria-label={`Move ${homeWidgetLabels[widget as keyof typeof homeWidgetLabels]} down`}
                  disabled={!widgets.includes(widget) || widgets.indexOf(widget) === widgets.length - 1}
                  onClick={() => setWidgets((value) => moveWidget(value, widget, 1))}
                >
                  Down
                </Button>
              </div>
            </div>
          ),
        )}
      </div>
      {error ? (
        <Notice className="mt-4" variant="error" role="alert">
          {error}
        </Notice>
      ) : null}
      <div className="mt-5 flex flex-wrap gap-3">
        <Button
          variant="primary"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setError(null);
            try {
              await save({ communitySlug, scope, widgets, rangeDays });
              onClose();
            } catch (cause) {
              setError(cause instanceof Error ? cause.message : "Unable to save dashboard.");
            } finally {
              setBusy(false);
            }
          }}
        >
          Save dashboard
        </Button>
        {scope === "personal" ? (
          <Button
            disabled={busy || !context.savedPersonal}
            onClick={async () => {
              setBusy(true);
              try {
                await reset({ communitySlug });
                onClose();
              } catch (cause) {
                setError(cause instanceof Error ? cause.message : "Unable to reset dashboard.");
              } finally {
                setBusy(false);
              }
            }}
          >
            Reset to club default
          </Button>
        ) : null}
      </div>
    </Card>
  );
}

export function DailyDetail({
  communitySlug,
  startAt,
  endAt,
  kind,
  groupCreatedAt,
  latestObservedAt,
  now,
}: {
  communitySlug: string;
  startAt: number;
  endAt: number;
  kind: "population" | "members";
  groupCreatedAt?: number;
  latestObservedAt?: number;
  now: number;
}) {
  const query = usePaginatedQuery(
    api.clubAnalytics.getSeries,
    { communitySlug, startAt, endAt, kind },
    { initialNumItems: 500 },
  );
  const memberCoverage = useQuery(
    api.clubAnalytics.getMembershipCoverage,
    kind === "members" ? { communitySlug, startAt, endAt } : "skip",
  );
  const { status, loadMore } = query;
  useEffect(() => {
    if (status === "CanLoadMore") loadMore(500);
  }, [status, loadMore]);
  if (query.status !== "Exhausted" || (kind === "members" && !memberCoverage))
    return <Notice role="status">Loading complete day…</Notice>;
  const points =
    kind === "population"
      ? observedChartPoints(query.results)
      : markMembershipMilestones(membershipChartPoints(query.results, memberCoverage?.intervals ?? []), {
          groupCreatedAt,
          latestObservedAt,
          startAt,
          endAt,
          now,
        });

  return (
    <ClubChart
      points={points}
      showIsolatedPoints
      maxGapMs={kind === "members" ? membershipChartGapLimit : populationChartGapLimit}
      label={kind === "population" ? "People" : "Group members"}
    />
  );
}

type Recap = FunctionReturnType<typeof api.clubAnalytics.listEventRecaps>["page"][number];

function RecapEndEditor({ communitySlug, recap }: { communitySlug: string; recap: Recap }) {
  const save = useMutation(api.communityTelemetry.setEventRecapEnd);
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  async function submit(endAt: number | null) {
    setBusy(true);
    setError(false);
    try {
      await save({ communitySlug, eventId: recap.eventId, endAt });
      setEditing(false);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  if (!editing)
    return (
      <Button
        className="mt-3"
        onClick={() => {
          const requestedEndAt = recap.recapEndAt ?? recap.effectiveEndAt ?? recap.endAt;
          const initialEndAt = Number.isFinite(new Date(requestedEndAt).getTime())
            ? requestedEndAt
            : recap.endAt;
          setValue(formatZonedDateTimeInput(initialEndAt, Intl.DateTimeFormat().resolvedOptions().timeZone));
          setError(false);
          setEditing(true);
        }}
      >
        Recap end
      </Button>
    );
  return (
    <form
      className="mt-3 flex flex-wrap items-end gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        void submit(new Date(value).getTime());
      }}
    >
      <Field>
        Recap end
        <Input
          type="datetime-local"
          required
          value={value}
          onChange={(event) => setValue(event.target.value)}
          disabled={busy}
        />
      </Field>
      <Button type="submit" disabled={busy}>
        Save
      </Button>
      <Button type="button" disabled={busy} onClick={() => void submit(null)}>
        Automatic
      </Button>
      <Button type="button" disabled={busy} onClick={() => setEditing(false)}>
        Cancel
      </Button>
      {error ? (
        <Notice role="alert" variant="error">
          Unable to save.
        </Notice>
      ) : null}
    </form>
  );
}

export function EventRecaps({
  communitySlug,
  startAt,
  endAt,
}: {
  communitySlug: string;
  startAt: number;
  endAt: number;
}) {
  const query = usePaginatedQuery(
    api.clubAnalytics.listEventRecaps,
    { communitySlug, startAt, endAt },
    { initialNumItems: 5 },
  );
  const { status, results, loadMore } = query;
  useEffect(() => {
    if (status === "CanLoadMore" && results.length === 0) loadMore(5);
  }, [status, results.length, loadMore]);
  return (
    <Card padding="lg" className="min-w-0">
      <SectionTitle>Event recaps</SectionTitle>
      {query.results.map((recap) => (
        <div key={recap.id} className="mt-4 border-t border-border pt-4">
          <h3 className="font-semibold">{recap.title}</h3>
          <p className="mt-1 text-xs text-muted">
            {metricTime(recap.startAt)} to {metricTime(recap.endAt)}
          </p>
          {recap.startAt !== recap.scheduledStartAt || recap.endAt !== recap.effectiveEndAt ? (
            <p role="status" className="mt-1 text-xs text-muted">
              {recap.effectiveEndAt === null ? "Invalid range" : "Updating"}
            </p>
          ) : null}
          {recap.canEdit ? <RecapEndEditor communitySlug={communitySlug} recap={recap} /> : null}
          <div className="mt-3 flex gap-6 text-sm">
            <span>
              <strong>{metricNumber(recap.peak)}</strong> peak
            </span>
            <span>
              <strong>{metricNumber(recap.playerHours, 1)}</strong> player-hours
            </span>
          </div>
        </div>
      ))}
      {query.status === "LoadingFirstPage" ? (
        <Notice className="mt-4">Loading recaps…</Notice>
      ) : query.results.length === 0 && query.status === "Exhausted" ? (
        <Notice className="mt-4" variant="dashed">
          No event recaps in this range.
        </Notice>
      ) : null}
      {query.status === "CanLoadMore" && query.results.length > 0 ? (
        <Button className="mt-4" onClick={() => query.loadMore(5)}>
          Load more recaps
        </Button>
      ) : null}
    </Card>
  );
}

export function Metric({
  label,
  value,
  detail,
}: {
  label: string;
  value: number | null | undefined;
  detail?: string;
}) {
  return (
    <Card padding="sm" surface="strong">
      <p className="text-xs text-muted">{label}</p>
      <p className="mt-2 text-3xl font-semibold tabular-nums">{metricNumber(value)}</p>
      {detail ? <p className="mt-2 text-xs text-muted">{detail}</p> : null}
    </Card>
  );
}
