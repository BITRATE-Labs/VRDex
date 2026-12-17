import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { getRouter, usePathname, useSearchParams } from "@storybook/nextjs-vite/navigation.mock";
import { useLayoutEffect, useState } from "react";
import { ConvexProvider, type Watch, type WatchQueryOptions } from "convex/react";
import {
  getFunctionName,
  type ArgsAndOptions,
  type FunctionReference,
  type FunctionReturnType,
} from "convex/server";
import { ClubConnection } from "@/app/account/communities/[slug]/club-connection";
import {
  ClubAnalytics,
  ClubAnalyticsContent,
} from "@/app/account/communities/[slug]/club-analytics";
import { ClubInstances } from "@/app/account/communities/[slug]/club-instances";
import { ClubChart } from "@/app/account/communities/[slug]/club-chart";
import { observedChartPoints } from "@/app/account/communities/[slug]/club-analytics-model";
import {
  ClubWorkspaceView,
  type WorkspaceData,
} from "@/app/account/communities/[slug]/club-workspace";
import { PageContainer, PageShell } from "@/components/ui/page-shell";
import type { Id } from "../../../../convex/_generated/dataModel";

import { clubQueryWatch } from "./club-query-watch";
import { AnalyticsFixtureClient, type ChartScenario, workspace } from "./club-analytics-fixture";

function AnalyticsFixture({
  mode = "home",
  initialInstance,
  canManageEvents = true,
  canReadInstances = true,
  repaired = false,
  invalidRecapRange = false,
  chartScenario,
}: {
  mode?: "home" | "analytics" | "instances";
  initialInstance?: string;
  canManageEvents?: boolean;
  canReadInstances?: boolean;
  repaired?: boolean;
  invalidRecapRange?: boolean;
  chartScenario?: ChartScenario;
}) {
  const [client] = useState(
    () => new AnalyticsFixtureClient(repaired, canManageEvents, invalidRecapRange, chartScenario),
  );
  const [href, setHref] = useState(
    `/account/communities/afterhours${mode === "home" ? "" : `/${mode}`}${initialInstance ? `?instance=${initialInstance}` : ""}`,
  );
  const url = new URL(href, "https://fixture.invalid");
  usePathname.mockReturnValue(url.pathname);
  useSearchParams.mockReturnValue(url.searchParams as ReturnType<typeof useSearchParams>);
  getRouter().push.mockImplementation((next) => setHref(next));
  const fixtureWorkspace: WorkspaceData = {
    ...workspace,
    actor: canManageEvents
      ? canReadInstances
        ? workspace.actor
        : { kind: "staff", roleIds: [], permissions: ["manage_events"] }
      : { kind: "staff", roleIds: [], permissions: ["manage_integrations"] },
    readableCategories: canReadInstances
      ? workspace.readableCategories
      : workspace.readableCategories.filter((category) => category !== "instance_history"),
  };
  return (
    <ConvexProvider client={client}>
      <PageShell>
        <PageContainer max="7xl">
          <ClubWorkspaceView data={fixtureWorkspace} pathname={url.pathname}>
            {mode === "instances" ? <ClubInstances /> : <ClubAnalytics mode={mode} />}
          </ClubWorkspaceView>
        </PageContainer>
      </PageShell>
    </ConvexProvider>
  );
}
const meta = {
  title: "Clubs/Analytics",
  parameters: { layout: "fullscreen", nextjs: { appDirectory: true } },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;
export const Home: Story = { render: () => <AnalyticsFixture /> };
export const Analytics: Story = {
  render: () => <AnalyticsFixture mode="analytics" />,
};
export const AnalyticsWithoutEventManagement: Story = {
  render: () => <AnalyticsFixture mode="analytics" canManageEvents={false} />,
};
export const AnalyticsWithoutInstanceHistory: Story = {
  render: () => <AnalyticsFixture mode="analytics" canReadInstances={false} />,
};
export const Instances: Story = {
  render: () => <AnalyticsFixture mode="instances" />,
};
export const RepairedInstance: Story = {
  render: () => <AnalyticsFixture mode="instances" initialInstance="merged-fragment" repaired />,
};
export const RepairedHome: Story = { render: () => <AnalyticsFixture repaired /> };
export const PopulationOutage: Story = {
  render: () => (
    <PageShell>
      <PageContainer>
        <ClubChart
          label="Population"
          points={observedChartPoints([
            { at: 0, value: 10, coverage: "observed" },
            { at: 120_000, value: 12, coverage: "observed" },
            { at: 240_000, value: 14, coverage: "observed", breakBefore: true },
            { at: 360_000, value: 11, coverage: "observed" },
          ])}
        />
      </PageContainer>
    </PageShell>
  ),
};
export const InvalidInstance: Story = {
  render: () => <AnalyticsFixture mode="instances" initialInstance="foo" />,
};
export const UnreadableInstance: Story = {
  render: () => <AnalyticsFixture mode="instances" initialInstance="unreadable" />,
};

// Real query owners with an argument-keyed cache; no server is contacted.
class DisplayFixtureClient extends AnalyticsFixtureClient {
  private values = new Map<string, unknown>();
  private displayListeners = new Set<() => void>();
  readonly attempts = new Set<string>();
  private readonly origin = performance.now();
  private observedAt = 1_800_000_000_000;
  mode = "fresh";
  holdNew = false;
  serverNow() {
    return 1_800_000_000_000 + performance.now() - this.origin;
  }
  change(mode: string) {
    this.mode = mode;
    if (mode === "replace") this.observedAt = this.serverNow();
    if (mode === "aged")
      this.observedAt = this.serverNow() - (this.kind === "analytics" ? 345_000 : 45_000);
    if (mode === "near-expiry")
      this.observedAt = this.serverNow() - (this.kind === "analytics" ? 360_000 : 60_000) + 1;
    if (mode === "future") this.observedAt = this.serverNow() + 1;
    this.values.clear();
    this.displayListeners.forEach((callback) => callback());
  }
  constructor(
    readonly kind: "analytics" | "connection",
    initial: string,
  ) {
    super();
    this.change(initial === "delayed" ? "aged" : initial);
    this.holdNew = initial === "delayed";
  }
  private displaySnapshot() {
    const now = this.serverNow();
    const authority =
      this.mode === "revoked"
        ? null
        : {
            groupId: "grp_fixture",
            userId: "usr_fixture",
            membershipStatus: "member",
            permissions: ["*"],
            observedAt: this.mode === "invalid" ? NaN : this.observedAt,
          };
    if (this.mode === "loading") return undefined;
    if (this.kind === "analytics")
      return {
        now,
        epochStartedAt: 0,
        current: ["absent", "revoked", "disabled"].includes(this.mode)
          ? {}
          : {
              population: 112,
              observedAt: this.mode === "invalid" ? NaN : this.observedAt,
            },
        readableCategories: ["current_population"],
        preferences: { widgets: ["current"], rangeDays: 7 },
        clubDefaults: { widgets: ["current"], rangeDays: 7 },
        savedPersonal: false,
      };
    if (this.mode === "absent") return null;
    return {
      now,
      integrationId: "fixture-integration",
      authority,
      enabledFeatures: this.mode === "disabled" ? [] : ["analytics"],
      features: [
        {
          feature: "analytics",
          enabled: this.mode !== "disabled",
          ready: this.mode !== "not-ready",
          missingPermissions: [],
        },
      ],
      roles: [],
    };
  }
  override watchQuery<Query extends FunctionReference<"query">>(
    query: Query,
    ...args: ArgsAndOptions<Query, WatchQueryOptions>
  ): Watch<FunctionReturnType<Query>> {
    const name = getFunctionName(query);
    if (name !== "clubAnalytics:getContext" && name !== "clubConnection:get")
      return super.watchQuery(query, ...args);
    const key = JSON.stringify([name, args[0]]);
    return clubQueryWatch<FunctionReturnType<Query>>(this.displayListeners, () => {
      if (this.holdNew && !this.attempts.has(key)) return undefined;
      this.attempts.add(key);
      if (!this.values.has(key)) this.values.set(key, this.displaySnapshot());
      return this.values.get(key) as FunctionReturnType<Query>;
    });
  }
}
function DisplayFreshnessFixture({
  kind,
  initial = "fresh",
}: {
  kind: "analytics" | "connection";
  initial?: string;
}) {
  const [client] = useState(() => new DisplayFixtureClient(kind, initial));
  const [ownerKey, remount] = useState(0);
  const [scope, setScope] = useState(false);
  const [allowed, setAllowed] = useState(true);
  const [attempts, inspect] = useState(0);
  const [, rerender] = useState(0);
  const [delayEffect, setDelayEffect] = useState(false);
  useLayoutEffect(() => {
    if (!delayEffect) return;
    // Simulate a main-thread delay after the fresh DOM commit but before the
    // query owner's passive timer effect, without causing another render.
    const label = kind === "analytics" ? "112" : "Connected";
    const wasFresh = Array.from(document.querySelectorAll("p, span")).some(
      (node) => node.textContent === label,
    );
    document.documentElement.dataset.freshBeforeEffect = String(wasFresh);
    const originalNow = performance.now;
    const now = originalNow.bind(performance);
    performance.now = () => now() + 2;
    return () => {
      performance.now = originalNow;
      delete document.documentElement.dataset.freshBeforeEffect;
    };
  }, [delayEffect, kind]);
  usePathname.mockReturnValue("/account/communities/afterhours");
  useSearchParams.mockReturnValue(new URLSearchParams() as ReturnType<typeof useSearchParams>);
  const data: WorkspaceData = {
    ...workspace,
    community: {
      ...workspace.community,
      _id: (scope ? "other-club" : "fixture-club") as Id<"profiles">,
      slug: scope ? "other" : "afterhours",
    },
    actor: allowed ? workspace.actor : { kind: "staff", roleIds: [], permissions: [] },
  };
  return (
    <ConvexProvider client={client}>
      <div>
        {[
          "fresh",
          "aged",
          "replace",
          "future",
          "absent",
          "revoked",
          "loading",
          "disabled",
          "not-ready",
          "invalid",
        ].map((mode) => (
          <button key={mode} onClick={() => client.change(mode)}>
            {mode}
          </button>
        ))}
        <button onClick={() => rerender((value) => value + 1)}>Rerender</button>
        <button onClick={() => remount((value) => value + 1)}>Remount owner</button>
        <button
          onClick={() => {
            client.holdNew = true;
          }}
        >
          Hold new evaluations
        </button>
        <button
          onClick={() => {
            client.holdNew = false;
            client.change(client.mode);
          }}
        >
          Release evaluations
        </button>
        <button onClick={() => setScope((value) => !value)}>Change scope</button>
        <button onClick={() => setAllowed((value) => !value)}>Toggle access</button>
        <button onClick={() => inspect(client.attempts.size)}>Inspect attempts</button>
        <button
          onClick={() => {
            client.change("near-expiry");
            setDelayEffect(true);
          }}
        >
          Expire during effects
        </button>
        <output aria-label="Attempt count">{attempts}</output>
      </div>
      <ClubWorkspaceView data={data} pathname="/account/communities/afterhours">
        {kind === "analytics" ? (
          <ClubAnalytics key={ownerKey} />
        ) : (
          <ClubConnection key={ownerKey} />
        )}
      </ClubWorkspaceView>
    </ConvexProvider>
  );
}
export const PopulationFreshness: Story = {
  render: () => <DisplayFreshnessFixture kind="analytics" />,
};
export const AuthorityFreshness: Story = {
  render: () => <DisplayFreshnessFixture kind="connection" />,
};
export const PopulationAged: Story = {
  render: () => <DisplayFreshnessFixture kind="analytics" initial="aged" />,
};
export const AuthorityAged: Story = {
  render: () => <DisplayFreshnessFixture kind="connection" initial="aged" />,
};
export const PopulationAbsent: Story = {
  render: () => <DisplayFreshnessFixture kind="analytics" initial="absent" />,
};
export const AuthorityAbsent: Story = {
  render: () => <DisplayFreshnessFixture kind="connection" initial="absent" />,
};
export const PopulationDelayed: Story = {
  render: () => <DisplayFreshnessFixture kind="analytics" initial="delayed" />,
};
export const AuthorityDelayed: Story = {
  render: () => <DisplayFreshnessFixture kind="connection" initial="delayed" />,
};

// Static collector evidence with an independent simulated server clock. Cached
// results survive owner remounts; only a new query nonce forces new evaluation.
class MembershipClockClient extends AnalyticsFixtureClient {
  readonly serverStart = Date.UTC(2026, 8, 23, 12);
  private readonly started = performance.now();
  private readonly membershipClockResults = new Map<string, unknown>();
  private readonly membershipClockListeners = new Set<() => void>();
  holdNew = false;
  refresh() {
    this.membershipClockResults.clear();
    this.membershipClockListeners.forEach((listener) => listener());
  }
  override watchQuery<Query extends FunctionReference<"query">>(
    query: Query,
    ...args: ArgsAndOptions<Query, WatchQueryOptions>
  ): Watch<FunctionReturnType<Query>> {
    if (getFunctionName(query) !== "clubAnalytics:getBucket")
      return super.watchQuery(query, ...args);
    const input = args[0] as {
      startAt: number;
      endAt: number;
      freshnessNonce?: string;
    };
    const key = JSON.stringify(input);
    return clubQueryWatch<FunctionReturnType<Query>>(this.membershipClockListeners, () => {
      if (!this.membershipClockResults.has(key)) {
        if (this.holdNew) return undefined;
        const now = this.serverStart + performance.now() - this.started;
        const historical = input.endAt <= this.serverStart;
        this.membershipClockResults.set(key, {
          startAt: input.startAt,
          endAt: input.endAt,
          now,
          complete: true,
          population: null,
          membership: {
            lastValue: historical ? 2400 : 2430,
            observedAt: historical ? input.endAt - 60_000 : this.serverStart,
            netChange: null,
            continuous: historical || now <= this.serverStart + 600_000,
            continuousUntil: historical ? null : this.serverStart + 600_000,
          },
        });
      }
      return this.membershipClockResults.get(key) as FunctionReturnType<Query>;
    });
  }
}
function MembershipClockFixture() {
  const [client] = useState(() => new MembershipClockClient());
  const [ownerKey, remount] = useState(0);
  usePathname.mockReturnValue("/account/communities/afterhours");
  useSearchParams.mockReturnValue(
    new URLSearchParams("from=2026-09-22&to=2026-09-23") as ReturnType<typeof useSearchParams>,
  );
  return (
    <ConvexProvider client={client}>
      <button onClick={() => client.refresh()}>Reactive refresh</button>
      <button
        onClick={() => {
          client.holdNew = true;
        }}
      >
        Hold new evaluations
      </button>
      <button
        onClick={() => {
          client.holdNew = false;
          client.refresh();
        }}
      >
        Release evaluations
      </button>
      <button onClick={() => remount((value) => value + 1)}>Remount range</button>
      <ClubWorkspaceView data={workspace} pathname="/account/communities/afterhours">
        <ClubAnalyticsContent
          key={ownerKey}
          currentFresh={false}
          context={{
            now: client.serverStart,
            epochStartedAt: client.serverStart - 86400_000,
            current: {},
            readableCategories: ["group_size"],
            preferences: { widgets: ["membership"], rangeDays: 7 },
            clubDefaults: { widgets: ["membership"], rangeDays: 7 },
            savedPersonal: false,
          }}
        />
      </ClubWorkspaceView>
    </ConvexProvider>
  );
}
export const MembershipClock: Story = {
  render: () => <MembershipClockFixture />,
};

export const InvalidRecapRange: Story = {
  render: () => <AnalyticsFixture mode="analytics" invalidRecapRange />,
};

export const InstanceChartPaired: Story = {
  render: () => (
    <AnalyticsFixture mode="instances" initialInstance="fixture-session-2" chartScenario="paired" />
  ),
};
export const InstanceChartPaged: Story = {
  render: () => (
    <AnalyticsFixture mode="instances" initialInstance="fixture-session-2" chartScenario="paged" />
  ),
};
export const InstanceChartLegacy: Story = {
  render: () => (
    <AnalyticsFixture mode="instances" initialInstance="fixture-session-2" chartScenario="legacy" />
  ),
};
export const InstanceChartNoQueue: Story = {
  render: () => (
    <AnalyticsFixture
      mode="instances"
      initialInstance="fixture-session-2"
      chartScenario="noQueue"
    />
  ),
};
export const InstanceChartPartial: Story = {
  render: () => (
    <AnalyticsFixture
      mode="instances"
      initialInstance="fixture-session-2"
      chartScenario="partial"
    />
  ),
};
export const InstanceChartMultiDay: Story = {
  render: () => (
    <AnalyticsFixture
      mode="instances"
      initialInstance="fixture-session-2"
      chartScenario="multiDay"
    />
  ),
};
