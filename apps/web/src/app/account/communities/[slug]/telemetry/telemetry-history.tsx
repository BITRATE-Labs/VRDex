import { Card, SectionHeading } from "@/components/ui/card";
import { Field, Select } from "@/components/ui/field";
import { Notice } from "@/components/ui/notice";
import { cn } from "@/lib/cn";
import { type TelemetryDashboardData, formatNumber, formatTime } from "./telemetry-data";
import { type TelemetryState } from "./use-telemetry-dashboard";
import { LineChart } from "./telemetry-charts";

function RecentInstances({
  data,
  inspection,
}: {
  data: TelemetryDashboardData;
  inspection: TelemetryState["inspection"];
}) {
  const { cutoff, inspectedSessionId, setInspectedSessionId } = inspection;

  const recentSessions = data.sessions.slice(0, 8);
  const inspectedSession =
    recentSessions.find((session) => session._id === inspectedSessionId) ?? recentSessions[0];
  const inspectedInstancePoints = inspectedSession
    ? data.instancePopulation
        .filter((point) => point.sessionId === inspectedSession._id && point.observedAt >= cutoff)
        .map((point) => ({
          at: point.observedAt,
          value: point.population,
          state: point.coverageState,
        }))
    : [];

  return (
    <Card padding="lg">
      <SectionHeading description="A session closes after consecutive missed observations. Reopened provider instances become a new session.">
        Recent instances
      </SectionHeading>
      <div className="mt-6 grid gap-2">
        {recentSessions.length === 0 ? (
          <Notice variant="dashed">No instance sessions observed yet.</Notice>
        ) : (
          recentSessions.map((session) => {
            const endedAt = session.closedAt ?? session.lastObservedAt;
            const durationMinutes = Math.max(0, Math.round((endedAt - session.openedAt) / 60_000));
            return (
              <div
                className="grid gap-1 border-b border-border py-3 text-sm sm:grid-cols-[1fr_auto_auto] sm:gap-5"
                key={session._id}
              >
                <div>
                  <span className="font-medium">{session.vrchatWorldId}</span>
                  <span className="mt-1 block text-xs text-muted">Opened {formatTime(session.openedAt)}</span>
                </div>
                <span>{formatNumber(durationMinutes)} min</span>
                <span className={session.state === "open" ? "text-success" : "text-muted"}>
                  {session.state}
                </span>
              </div>
            );
          })
        )}
      </div>
      {inspectedSession ? (
        <div className="mt-7 border-t border-border pt-6">
          <Field>
            Instance history
            <Select
              onChange={(event) => setInspectedSessionId(event.target.value)}
              value={inspectedSession._id}
            >
              {recentSessions.map((session) => (
                <option key={session._id} value={session._id}>
                  {session.vrchatWorldId} · {formatTime(session.openedAt)}
                </option>
              ))}
            </Select>
          </Field>
          <div className="mt-5">
            <LineChart
              label={`${inspectedSession.vrchatWorldId} instance population`}
              points={inspectedInstancePoints}
            />
          </div>
        </div>
      ) : null}
    </Card>
  );
}

function WorldsAndRecaps({
  data,
  canRead,
}: {
  data: TelemetryDashboardData;
  canRead: (category: string) => boolean;
}) {
  const eventNames = new Map(data.events.map((event) => [event._id, event.title]));
  const eventRecaps = data.rollups
    .filter((rollup) => rollup.grain === "event")
    .slice(-6)
    .reverse();

  return (
    <Card padding="lg">
      {canRead("current_population") ? (
        <>
          <SectionHeading description="Current observed distribution, aggregated without user identities.">
            Active worlds
          </SectionHeading>
          <div className="mt-6 grid gap-2">
            {(data.summary.worlds ?? []).length === 0 ? (
              <Notice variant="dashed">No active worlds observed.</Notice>
            ) : (
              (data.summary.worlds ?? []).map((world) => (
                <div
                  className="grid grid-cols-[1fr_auto] gap-4 border-b border-border py-3 text-sm"
                  key={world.worldId}
                >
                  <div>
                    <span className="font-medium">{world.worldId}</span>
                    <span className="mt-1 block text-xs text-muted">
                      {formatNumber(world.samples)} active {world.samples === 1 ? "instance" : "instances"}
                    </span>
                  </div>
                  <span>{formatNumber(world.population)} people</span>
                </div>
              ))
            )}
          </div>
        </>
      ) : null}
      {canRead("event_recaps") && eventRecaps.length > 0 ? (
        <div className="mt-8">
          <h3 className="text-xl font-semibold tracking-tight">Recent event recaps</h3>
          <div className="mt-4 grid gap-3">
            {eventRecaps.map((recap) => (
              <div
                className="border-t border-border pt-4 text-sm"
                key={`${recap.eventId ?? "event"}-${recap.bucketStartAt}`}
              >
                <p className="font-medium">
                  {recap.eventId ? (eventNames.get(recap.eventId) ?? "Event") : "Event"}
                </p>
                <p className="mt-1 text-muted">
                  Peak {formatNumber(recap.peakConcurrency)} ·{" "}
                  {formatNumber(recap.playerMinutes === undefined ? undefined : recap.playerMinutes / 60, 1)}{" "}
                  player hours · {formatNumber((recap.bucketEndAt - recap.bucketStartAt) / 60_000)} min ·{" "}
                  {formatNumber(recap.coverageRatio === undefined ? undefined : recap.coverageRatio * 100, 1)}%
                  coverage
                </p>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </Card>
  );
}

export function TelemetryHistory({
  data,
  inspection,
  canRead,
}: {
  data: TelemetryDashboardData;
  inspection: TelemetryState["inspection"];
  canRead: (category: string) => boolean;
}) {
  return (
    <>
      <div className="grid gap-6 xl:grid-cols-2">
        {canRead("instance_history") ? <RecentInstances data={data} inspection={inspection} /> : null}
        {canRead("current_population") || canRead("event_recaps") ? (
          <WorldsAndRecaps data={data} canRead={canRead} />
        ) : null}
      </div>

      {canRead("population_history") ? (
        <div>
          <Card padding="lg">
            <SectionHeading description="Unknown and degraded windows remain visible instead of becoming zeroes.">
              Coverage
            </SectionHeading>
            <div className="mt-6 grid gap-2">
              {data.coverage.slice(-12).map((window) => (
                <div
                  className="grid gap-2 border-b border-border py-3 text-sm sm:grid-cols-[8rem_1fr_auto]"
                  key={`${window.startedAt}-${window.state}`}
                >
                  <span
                    className={cn(
                      "font-medium",
                      window.state === "observed" ? "text-success" : "text-warning-strong",
                    )}
                  >
                    {window.state}
                  </span>
                  <span>
                    {formatTime(window.startedAt)} – {window.endedAt ? formatTime(window.endedAt) : "now"}
                  </span>
                  <span className="text-muted">{window.reason ?? "Provider observation"}</span>
                </div>
              ))}
            </div>
          </Card>
        </div>
      ) : null}
    </>
  );
}
