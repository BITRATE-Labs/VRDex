import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { ConvexProvider, type Watch, type WatchQueryOptions } from "convex/react";
import {
  getFunctionName,
  type FunctionReference,
  type ArgsAndOptions,
  type FunctionReturnType,
} from "convex/server";
import { ClubStoryClient, clubWorkspaceFixture } from "./club-story-fixture";
import { ClubInstances } from "@/app/account/communities/[slug]/club-instances";
import { ClubWorkspaceView } from "@/app/account/communities/[slug]/club-workspace";

type Mode =
  | "owner"
  | "staff"
  | "denied"
  | "disabled"
  | "read-error"
  | "stale"
  | "enqueue-error-once";
// Storybook-only transport. Unexpected calls fail instead of contacting a provider.
class InstanceFixtureClient extends ClubStoryClient {
  private reads = new Map<string, { offset: number }>();
  private requestCount = 0;
  private enqueueCount = 0;
  constructor(
    private mode: Mode,
    private record: (value: unknown) => void,
  ) {
    super();
  }
  private instanceRead(requestId: string) {
    const read = this.reads.get(requestId);
    if (!read) throw new Error("Missing live instance request");
    return {
      state: "succeeded",
      fresh: this.mode !== "stale" || this.requestCount > 1,
      remainingFreshMs: this.mode === "stale" && this.requestCount === 1 ? 0 : 60_000,
      errorCode: null,
      result: {
        items: [
          {
            id: `instance-${read.offset}`,
            name: read.offset === 0 ? "The Observatory" : "Midnight Atrium",
            worldId: "wrld_33333333-3333-3333-3333-333333333333",
            instanceId: `${123 + read.offset}~group(grp_44444444-4444-4444-4444-444444444444)~region(use)`,
          },
        ],
        nextOffset: read.offset === 0 ? 100 : null,
        observedAt: Date.now(),
      },
    };
  }
  protected readFixture(name: string, args: Record<string, unknown>) {
    let result: unknown;
    if (this.mode === "denied") throw new Error(`Denied staff queried ${name}`);
    if (name === "clubProviderReads:context")
      result = {
        enabledFeatures: this.mode === "disabled" ? [] : ["instances"],
        permittedProviderRoleIds: [],
        protectedUserIds: [],
      };
    else if (name === "clubAnalytics:getInstanceListClock" && this.mode === "owner")
      result = Date.now();
    else if (
      name === "clubOperations:list" ||
      name === "clubProviderReads:listEvents" ||
      (name === "clubAnalytics:listInstances" && this.mode === "owner")
    )
      result = { page: [], isDone: true, continueCursor: "" };
    else if (name === "clubProviderReads:get") {
      result = this.instanceRead(String(args.requestId));
    } else throw new Error(`Unmocked instance query: ${name}`);
    return result;
  }
  override watchQuery<Query extends FunctionReference<"query">>(
    query: Query,
    ...args: ArgsAndOptions<Query, WatchQueryOptions>
  ): Watch<FunctionReturnType<Query>> {
    return {
      onUpdate: () => () => {},
      localQueryResult: () =>
        this.result(getFunctionName(query), args[0] ?? {}) as FunctionReturnType<Query>,
      journal: () => undefined,
    };
  }
  protected async runFixtureMutation(
    mutation: FunctionReference<"mutation">,
    value: Record<string, unknown>,
  ) {
    const name = getFunctionName(mutation);
    if (this.mode === "denied" || this.mode === "disabled")
      throw new Error(`Unavailable management called ${name}`);
    if (name === "clubProviderReads:request") {
      const params = value.params as { kind: string; offset: number };
      if (params.kind !== "instances") throw new Error(`Unexpected read ${params.kind}`);
      this.requestCount++;
      if (this.mode === "read-error" && this.requestCount === 1)
        throw new Error("Unable to load data. Try refreshing.");
      const id = `read-${this.requestCount}`;
      this.reads.set(id, params);
      return id;
    }
    if (name === "clubOperations:enqueue") {
      this.record(value);
      this.enqueueCount++;
      if (this.mode === "enqueue-error-once" && this.enqueueCount === 1)
        throw new Error("Ambiguous enqueue failure");
      return ["operation-one"];
    }
    throw new Error(`Unmocked instance mutation: ${name}`);
  }
}
function Workspace({ mode }: { mode: Mode }) {
  const [submissions, setSubmissions] = useState<unknown[]>([]);
  const [client] = useState(
    () =>
      new InstanceFixtureClient(mode, (value) =>
        setSubmissions((previous) => [...previous, value]),
      ),
  );
  const data = clubWorkspaceFixture("club-one", {
    actor: {
      kind: mode === "owner" ? "owner" : "staff",
      roleIds: [],
      permissions: mode === "denied" ? [] : ["manage_instances"],
    },
    readableCategories: mode === "owner" ? ["instance_history"] : [],
  });
  return (
    <ConvexProvider client={client}>
      <div className="mx-auto max-w-6xl p-5">
        <ClubWorkspaceView data={data} pathname="/account/communities/afterhours/instances">
          <ClubInstances />
          <output hidden data-testid="submitted-close">
            {JSON.stringify(submissions.at(-1) ?? null)}
          </output>
          <output hidden data-testid="submitted-close-attempts">
            {JSON.stringify(submissions)}
          </output>
        </ClubWorkspaceView>
      </div>
    </ConvexProvider>
  );
}
const meta = {
  title: "Clubs/Live instance management",
  parameters: { layout: "fullscreen", nextjs: { appDirectory: true } },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;
export const OwnerAnalyticsOff: Story = {
  render: () => <Workspace mode="owner" />,
};
export const ManagementOnlyStaff: Story = {
  render: () => <Workspace mode="staff" />,
};
export const DeniedStaff: Story = { render: () => <Workspace mode="denied" /> };
export const InstancesDisabled: Story = {
  render: () => <Workspace mode="disabled" />,
};
export const ReadError: Story = {
  render: () => <Workspace mode="read-error" />,
};
export const Stale: Story = { render: () => <Workspace mode="stale" /> };
export const EnqueueErrorOnce: Story = {
  render: () => <Workspace mode="enqueue-error-once" />,
};
