import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { ConvexProvider } from "convex/react";
import { getFunctionName, type FunctionReference } from "convex/server";
import { ClubStoryClient, clubWorkspaceFixture } from "./club-story-fixture";
import {
  ClubInstanceList,
  ClubInstanceDetail,
} from "@/app/account/communities/[slug]/club-instances";
import { ClubWorkspaceView } from "@/app/account/communities/[slug]/club-workspace";
import { Card, SectionTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";

const SERVER_START = 1_800_000_000_000;
const page = (values: unknown[]) => ({
  page: values,
  isDone: true,
  continueCursor: "",
  before: null,
  after: null,
});
// Only synthetic Convex transport. The real list, detail, metrics and action
// components consume these responses, including nonce-keyed held evaluations.
class SessionFixtureClient extends ClubStoryClient {
  private startedAt = performance.now();
  private observation = SERVER_START;
  private clocks = new Map<string, number>();
  private listNonces = { live: new Set<string>(), history: new Set<string>() };
  private held = false;
  private eligible = true;
  private empty: boolean;
  private instanceClosed = false;
  private addedObservation: number | null = null;
  constructor(
    private record: (value: unknown) => void,
    private variant = "normal",
  ) {
    super();
    this.empty = variant === "empty";
  }
  update(mode: string) {
    if (mode === "Hold evaluations") {
      this.held = true;
      return;
    }
    if (mode === "Release evaluations") {
      this.held = false;
      if (this.variant === "delayed-clock") this.variant = "normal";
    }
    if (mode === "Disconnect") this.eligible = false;
    if (mode === "Close observed instance") this.instanceClosed = true;
    if (mode === "Add fresh row") {
      this.empty = false;
      this.addedObservation = this.now();
    }
    if (mode === "Replace observation") {
      this.observation = this.now();
      this.eligible = true;
    }
    this.notify();
  }
  private now() {
    return SERVER_START + performance.now() - this.startedAt;
  }
  attempts() {
    return {
      live: this.listNonces.live.size,
      history: this.listNonces.history.size,
      clocks: this.clocks.size,
    };
  }
  private listClock(args: Record<string, unknown>) {
    const nonce = String(args.freshnessNonce);
    if (this.clocks.has(nonce)) return this.clocks.get(nonce);
    if (this.held || this.variant === "delayed-clock") return undefined;
    this.clocks.set(nonce, this.now());
    return this.clocks.get(nonce);
  }
  private sessionRow() {
    const now = this.now();
    return {
      id: "session-one",
      worldId: "wrld_33333333-3333-3333-3333-333333333333",
      worldName: "The Observatory",
      providerInstanceId: "123~group(grp_fixture)",
      openedAt: SERVER_START - 240_000,
      lastObservedAt: this.observation,
      closedAt: this.instanceClosed ? SERVER_START - 120_000 : null,
      state: this.instanceClosed ? "closed" : "open",
      now,
      liveObservedAt:
        !this.instanceClosed && this.eligible && now - this.observation <= 360_000
          ? this.observation
          : null,
    };
  }
  private listInstances(
    args: Record<string, unknown>,
    row: ReturnType<SessionFixtureClient["sessionRow"]>,
  ) {
    this.listNonces[args.kind as "live" | "history"].add(String(args.freshnessNonce));
    const cursor = (args.paginationOpts as { cursor: string | null }).cursor;
    const observation = this.addedObservation ?? row.now;
    const added = {
      ...row,
      id: "session-two",
      worldName: "New arrival",
      openedAt: observation - 60_000,
      lastObservedAt: observation,
      liveObservedAt: observation,
    };
    if (this.variant === "paginated" || this.variant === "filtered-pages")
      return cursor
        ? page([added])
        : {
            ...page(this.variant === "filtered-pages" ? [] : [row]),
            isDone: false,
            continueCursor: "next",
          };
    return page(
      this.empty
        ? []
        : [
            ...(args.kind === "live" && row.liveObservedAt === null ? [] : [row]),
            ...(this.addedObservation !== null ? [added] : []),
          ],
    );
  }

  protected override result(name: string, args: Record<string, unknown>) {
    if (name === "clubAnalytics:getInstanceListClock") return this.listClock(args);
    return super.result(name, args);
  }
  protected readFixture(name: string, args: Record<string, unknown>) {
    const temporal = name === "clubAnalytics:listInstances" || name === "clubAnalytics:getInstance";
    if (temporal && this.held) return undefined;
    const row = this.sessionRow();
    let result: unknown;
    if (name === "clubAnalytics:listInstances") result = this.listInstances(args, row);
    else if (name === "clubAnalytics:getInstance") result = row;
    else if (name === "clubAnalytics:getInstanceSeries")
      result = page([
        { at: row.openedAt, value: 50, coverage: "observed" },
        { at: SERVER_START, value: 100, coverage: "observed" },
      ]);
    else if (name === "clubAnalytics:getInstanceSummaryPage") {
      if (this.instanceClosed && Number(args.endAt) <= this.observation)
        throw new Error("Occupied history was truncated at closure");
      const duration = Number(args.endAt) - Number(args.startAt);
      result = page([
        { peak: 100, area: 75 * duration, observedDuration: duration, first: null, last: null },
      ]);
    } else if (name === "clubProviderReads:context")
      result = {
        enabledFeatures: ["instances"],
        permittedProviderRoleIds: [],
        protectedUserIds: [],
      };
    else if (name === "clubProviderReads:listEvents") result = page([]);
    else if (name === "communityTelemetry:getInstanceEventAssociation") result = null;
    else throw new Error(`Unmocked session query ${name}`);
    return result;
  }
  protected async runFixtureMutation(
    mutation: FunctionReference<"mutation">,
    value: Record<string, unknown>,
  ) {
    if (getFunctionName(mutation) !== "clubOperations:enqueue")
      throw new Error("Unexpected session mutation");
    this.record(value);
    return ["queued"];
  }
}
function SessionFixture({
  mode = "owner",
  variant = "normal",
}: {
  mode?: "owner" | "staff" | "history";
  variant?: string;
}) {
  const [submissions, setSubmissions] = useState<unknown[]>([]);
  const [client] = useState(
    () =>
      new SessionFixtureClient(
        (value) => setSubmissions((previous) => [...previous, value]),
        variant,
      ),
  );
  const [mount, setMount] = useState(0);
  const [detail, setDetail] = useState(false);
  const [revoked, setRevoked] = useState(false);
  const [attempts, setAttempts] = useState<ReturnType<SessionFixtureClient["attempts"]> | null>(
    null,
  );
  const data = clubWorkspaceFixture("club-one", {
    actor: {
      kind: mode === "owner" && !revoked ? "owner" : "staff",
      roleIds: [],
      permissions: mode !== "history" && !revoked ? ["manage_instances"] : [],
    },
    readableCategories: ["instance_history"],
  });
  return (
    <ConvexProvider client={client}>
      <div className="mx-auto max-w-6xl p-5">
        <div className="mb-4 flex flex-wrap gap-2">
          {[
            "Reactive evaluation",
            "Replace observation",
            "Disconnect",
            "Hold evaluations",
            "Release evaluations",
            "Add fresh row",
            "Close observed instance",
          ].map((mode) => (
            <Button key={mode} onClick={() => client.update(mode)}>
              {mode}
            </Button>
          ))}
          <Button onClick={() => setMount((value) => value + 1)}>Remount owner</Button>
          <Button onClick={() => setDetail(true)}>Open detail</Button>
          <Button onClick={() => setRevoked(true)}>Revoke management</Button>
          <Button onClick={() => setAttempts(client.attempts())}>Inspect attempts</Button>
        </div>
        <ClubWorkspaceView data={data} pathname="/account/communities/afterhours/instances">
          <div key={mount} className="grid gap-6">
            {detail ? (
              <ClubInstanceDetail
                communitySlug="afterhours"
                sessionId="session-one"
                onBack={() => setDetail(false)}
              />
            ) : (
              <>
                <Card padding="lg" aria-label="Telemetry live">
                  <SectionTitle>Live instances</SectionTitle>
                  <ClubInstanceList
                    communitySlug="afterhours"
                    kind="live"
                    onSelect={() => setDetail(true)}
                  />
                </Card>
                <Card padding="lg" aria-label="Complete history">
                  <SectionTitle>Instance history</SectionTitle>
                  <ClubInstanceList
                    communitySlug="afterhours"
                    kind="history"
                    onSelect={() => setDetail(true)}
                  />
                </Card>
              </>
            )}
          </div>
        </ClubWorkspaceView>
        <output data-testid="session-submissions">{JSON.stringify(submissions)}</output>
        <output data-testid="session-attempts">{JSON.stringify(attempts)}</output>
      </div>
    </ConvexProvider>
  );
}
const meta = {
  title: "Clubs/Instance freshness",
  parameters: { layout: "fullscreen", nextjs: { appDirectory: true } },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;
export const Owner: Story = { render: () => <SessionFixture /> };
export const Staff: Story = { render: () => <SessionFixture mode="staff" /> };
export const HistoryOnly: Story = { render: () => <SessionFixture mode="history" /> };
export const Empty: Story = { render: () => <SessionFixture variant="empty" /> };
export const Paginated: Story = { render: () => <SessionFixture variant="paginated" /> };
export const FilteredPages: Story = { render: () => <SessionFixture variant="filtered-pages" /> };
export const DelayedClock: Story = { render: () => <SessionFixture variant="delayed-clock" /> };
