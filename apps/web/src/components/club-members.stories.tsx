import { ClubPeopleFixture } from "./club-people-fixture";
import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { useLayoutEffect, useMemo, useState } from "react";
import { ConvexProvider } from "convex/react";
import {
  getFunctionName,
  type FunctionReference,
  type FunctionArgs,
  type FunctionReturnType,
} from "convex/server";
import { ClubStoryClient, clubWorkspaceFixture } from "./club-story-fixture";
import { recordOperationAdmission } from "./club-operation-admission";
import { ClubMembers } from "@/app/account/communities/[slug]/club-members";
import {
  ClubWorkspaceView,
  type WorkspaceData,
} from "@/app/account/communities/[slug]/club-workspace";
import { PageContainer, PageShell } from "@/components/ui/page-shell";
import { Button } from "@/components/ui/button";
import type { Id } from "../../../../convex/_generated/dataModel";
import type {
  ProviderReadParams,
  ProviderItem,
} from "@/app/account/communities/[slug]/club-provider-read";

type PeopleSource = FunctionArgs<
  typeof import("@convex-generated-api").api.clubPeople.requestView
>["source"];

const user = (index: number) => `usr_00000000-0000-0000-0000-${String(index).padStart(12, "0")}`;
const djRole = "grol_aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1";
const adminRole = "grol_00000000-0000-0000-0000-000000000002";
class MembersFixtureClient extends ClubStoryClient {
  private readonly peopleFixture = new ClubPeopleFixture();
  private readonly requests = new Map<string, ProviderReadParams>();
  private readonly jobs: Array<Record<string, unknown>> = [];
  constructor(
    private readonly staff: boolean,
    private readonly readFailure: boolean,
    private permissions: WorkspaceData["actor"]["permissions"],
    private readonly directoryReadFailure: boolean,
    private readonly mixedCaseRoles: boolean,
    private readonly collidingIds = false,
    private readonly mixedCaseUsers = false,
    private readonly pagedActions = 0,
  ) {
    super();
    if (pagedActions) {
      for (let index = 0; index < pagedActions + 7; index++)
        this.jobs.push({
          id: `Action-MiXeD-${index}`,
          revision: 7,
          payload:
            index >= pagedActions && index < pagedActions + 5
              ? {
                  kind: "publish_post",
                  title: "Hidden post",
                  text: "",
                  visibility: "group",
                  sendNotification: false,
                }
              : { kind: "invite_member", targetUserId: user(index + 1) },
          schedule: { kind: "immediate" },
          dueAt: Date.now(),
          state: "pending",
          actor: { tokenIdentifier: "fixture", subject: "fixture", issuer: "fixture" },
          batchId: "paging",
          code: null,
        });
    }
    if (collidingIds) {
      this.peopleFixture.resolved = false;
      this.peopleFixture.pendingAllowed = false;
    }
  }
  setPermissions(permissions: WorkspaceData["actor"]["permissions"]) {
    this.permissions = permissions;
  }
  private actionsPage(args: Record<string, unknown>) {
    if (!this.pagedActions) return { page: this.jobs, isDone: true, continueCursor: "" };
    const cursor = (args.paginationOpts as { cursor?: string }).cursor;
    const boundary = this.pagedActions + 5;
    return {
      page: cursor ? this.jobs.slice(boundary) : this.jobs.slice(0, boundary),
      isDone: Boolean(cursor),
      continueCursor: "next-actions",
    };
  }
  private providerItems(params: ProviderReadParams): ProviderItem[] {
    if (params.kind === "roles")
      return [
        { id: this.mixedCaseRoles ? `grol_${djRole.slice(5).toUpperCase()}` : djRole, name: "DJ" },
        { id: adminRole, name: "Group admin" },
      ];
    else if (params.kind === "member")
      return [
        {
          id: params.userId!,
          userId: params.userId,
          displayName: params.userId === user(99) ? "Club bot" : "Riley",
          roleIds: [djRole],
          joinedAt: "2026-08-01T18:00:00Z",
        },
      ];
    else
      return (params.offset > 0 ? [4, 5] : [1, 2, 3]).map((id, index) => ({
        id: user(id),
        userId: user(id),
        displayName: params.offset > 0 ? ["Morgan", "Eli"][index] : ["Riley", "Nova", "Ash"][index],
        roleIds: [djRole],
        joinedAt: "2026-08-01T18:00:00Z",
      }));
  }
  private providerRead(requestId: string) {
    const params = this.requests.get(requestId);
    if (!params) throw new Error("Missing fixture request");
    let items = this.providerItems(params);
    if (this.mixedCaseUsers && params.kind !== "roles")
      items = items.map((item) => ({
        ...item,
        id: item.id.toUpperCase(),
        userId: item.userId?.toUpperCase(),
        displayName: undefined,
      }));
    if (this.collidingIds && params.kind !== "roles")
      items = items.map((item, index) => ({
        ...item,
        ...(index === 1
          ? {
              id: "usr_11111111-1111-1111-1111-111100000001",
              userId: "usr_11111111-1111-1111-1111-111100000001",
            }
          : {}),
        displayName: undefined,
      }));
    if (params.kind === "search")
      items = items.filter((item) =>
        item.displayName?.toLowerCase().includes(params.search!.toLowerCase()),
      );
    return this.readFailure ||
      (this.directoryReadFailure && ["members", "search", "member"].includes(params.kind))
      ? {
          state: "failed",
          result: null,
          errorCode: "provider_read_failed",
          fresh: false,
          remainingFreshMs: 0,
        }
      : {
          state: "succeeded",
          result: {
            items,
            nextOffset: params.kind === "members" && params.offset === 0 ? 25 : null,
            observedAt: Date.now(),
          },
          errorCode: null,
          fresh: true,
          remainingFreshMs: 60_000,
        };
  }

  private memberContext() {
    if (this.staff && this.permissions.length === 0) throw new Error("Unauthorized context read");
    return {
      enabledFeatures: ["membership_management"],
      permittedProviderRoleIds: [djRole],
      protectedUserIds: [user(99)],
      assignedBot: {
        userId: user(99),
        profileUrl: `https://vrchat.com/home/user/${user(99)}`,
      },
    };
  }
  protected readFixture(name: string, args: Record<string, unknown>) {
    switch (name) {
      case "clubPeople:readView":
        return this.peopleFixture.read(String(args.viewId));
      case "clubProviderReads:context":
        return this.memberContext();
      case "clubOperations:list":
        return this.actionsPage(args);
      case "clubProviderReads:get":
        return this.providerRead(String(args.requestId));
      default:
        throw new Error(`Unmocked ${name}`);
    }
  }
  private requestPeople(
    source: PeopleSource,
    read: FunctionReturnType<
      typeof import("@convex-generated-api").api.clubProviderReads.get
    > | null,
  ) {
    const items = read?.result?.items;
    const ids =
      source.kind === "scheduled_operations"
        ? this.scheduledPeople(source.operationIds)
        : (items?.map((item) => item.userId ?? item.id) ?? []);
    const names = new Map(
      items?.flatMap((item) =>
        item.displayName ? [[item.userId ?? item.id, item.displayName] as const] : [],
      ),
    );
    return this.peopleFixture.request(source, ids, names);
  }
  private scheduledPeople(operationIds: readonly Id<"clubOperations">[]) {
    return this.jobs
      .filter((job) => operationIds.includes(job.id as Id<"clubOperations">))
      .flatMap((job) => {
        const payload = job.payload;
        return payload &&
          typeof payload === "object" &&
          "targetUserId" in payload &&
          typeof payload.targetUserId === "string"
          ? [payload.targetUserId]
          : [];
      });
  }
  private requestProviderRead(params: ProviderReadParams) {
    if (
      this.staff &&
      !this.permissions.includes("view_members") &&
      ["members", "search", "member"].includes(params.kind)
    )
      throw new Error("Unauthorized directory read");
    const id = `fixture-read-${this.requests.size}`;
    this.requests.set(id, params);
    return id;
  }
  private enqueue(value: Record<string, unknown>) {
    document.documentElement.dataset.memberPayload = JSON.stringify(value);
    if ((value.schedule as { kind: string }).kind !== "immediate")
      throw new Error("Expected immediate schedule");
    const ids: string[] = [];
    for (const payload of value.payloads as Array<Record<string, unknown>>) {
      const id = `fixture-operation-${this.jobs.length}`;
      ids.push(id);
      this.jobs.unshift({
        id,
        payload,
        schedule: value.schedule,
        dueAt: Date.now(),
        state: "pending",
        actor: {
          tokenIdentifier: "fixture",
          subject: "fixture",
          issuer: "fixture",
        },
        batchId: value.requestId,
        code: null,
      });
    }
    return ids;
  }

  protected async runFixtureMutation(
    mutation: FunctionReference<"mutation">,
    value: Record<string, unknown>,
  ) {
    const name = getFunctionName(mutation);
    let result: unknown = null;
    switch (name) {
      case "clubPeople:requestView": {
        const source = value.source as PeopleSource;
        const read =
          source.kind === "provider_read"
            ? (this.result("clubProviderReads:get", {
                requestId: source.requestId,
              }) as FunctionReturnType<
                typeof import("@convex-generated-api").api.clubProviderReads.get
              >)
            : null;
        if (
          source.kind === "scheduled_operations" &&
          recordOperationAdmission(source.operationIds)
        ) {
          await new Promise((resolve) => setTimeout(resolve, 500));
        }
        result = this.requestPeople(source, read);
        break;
      }
      case "clubProviderReads:request":
        result = this.requestProviderRead(value.params as ProviderReadParams);
        break;
      case "clubOperations:enqueue":
        result = this.enqueue(value);
        break;
      case "clubOperations:cancel": {
        const job = this.jobs.find((job) => job.id === value.operationId);
        if (job) job.state = "cancelled";
        break;
      }
      default:
        throw new Error(`Unmocked mutation ${name}`);
    }
    this.notify();
    return result;
  }
}
function MembersFixture({
  staff = false,
  readFailure = false,
  directoryReadFailure = false,
  permissions,
  permissionSwitch = false,
  mixedCaseRoles = false,
  collidingIds = false,
  mixedCaseUsers = false,
  pagedActions = 0,
}: {
  staff?: boolean;
  readFailure?: boolean;
  directoryReadFailure?: boolean;
  permissions?: WorkspaceData["actor"]["permissions"];
  permissionSwitch?: boolean;
  mixedCaseRoles?: boolean;
  collidingIds?: boolean;
  mixedCaseUsers?: boolean;
  pagedActions?: number;
}) {
  const [limited, setLimited] = useState(false);
  const actorPermissions = useMemo<WorkspaceData["actor"]["permissions"]>(
    () =>
      permissions ??
      (staff ? (limited ? ["assign_vrchat_roles"] : ["view_members", "assign_vrchat_roles"]) : []),
    [permissions, staff, limited],
  );
  const [client] = useState(
    () =>
      new MembersFixtureClient(
        staff,
        readFailure,
        actorPermissions,
        directoryReadFailure,
        mixedCaseRoles,
        collidingIds,
        mixedCaseUsers,
        pagedActions,
      ),
  );
  useLayoutEffect(() => client.setPermissions(actorPermissions), [client, actorPermissions]);
  const data = clubWorkspaceFixture("fixture-club", {
    actor: {
      kind: staff ? "staff" : "owner",
      roleIds: [],
      permissions: actorPermissions,
    },
  });
  return (
    <ConvexProvider client={client}>
      <PageShell>
        <PageContainer max="7xl">
          {permissionSwitch ? (
            <Button className="mb-4" onClick={() => setLimited((current) => !current)}>
              Switch permissions
            </Button>
          ) : null}
          <ClubWorkspaceView data={data} pathname="/account/communities/afterhours/members">
            <ClubMembers />
          </ClubWorkspaceView>
        </PageContainer>
      </PageShell>
    </ConvexProvider>
  );
}
const meta = {
  title: "Clubs/Members",
  parameters: { layout: "fullscreen", nextjs: { appDirectory: true } },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;
export const Owner: Story = { render: () => <MembersFixture /> };
export const Staff: Story = { render: () => <MembersFixture staff /> };
export const StaffMixedCaseRoles: Story = { render: () => <MembersFixture staff mixedCaseRoles /> };
export const RoleOnly: Story = {
  render: () => <MembersFixture staff permissions={["assign_vrchat_roles"]} />,
};
export const RemoveOnly: Story = {
  render: () => <MembersFixture staff permissions={["remove_group_members"]} />,
};
export const BanOnly: Story = {
  render: () => <MembersFixture staff permissions={["manage_bans"]} />,
};
export const NoAccess: Story = {
  render: () => <MembersFixture staff permissions={[]} />,
};
export const LivePermissions: Story = {
  render: () => <MembersFixture staff permissionSwitch />,
};
export const ReadFailure: Story = {
  render: () => <MembersFixture readFailure />,
};
export const OwnerDirectoryUnavailable: Story = {
  render: () => <MembersFixture directoryReadFailure />,
};
export const MixedRoleDirectoryUnavailable: Story = {
  render: () => (
    <MembersFixture
      staff
      directoryReadFailure
      permissions={["view_members", "assign_vrchat_roles", "remove_group_members"]}
    />
  ),
};

export const CollidingIds: Story = { render: () => <MembersFixture collidingIds /> };

export const MixedCasePeople: Story = { render: () => <MembersFixture mixedCaseUsers /> };
export const PagedPeople: Story = { render: () => <MembersFixture pagedActions={20} /> };
export const UnderfilledPeople: Story = { render: () => <MembersFixture pagedActions={17} /> };
