import { useEffect, useReducer, useState } from "react";
import { useMutation, usePaginatedQuery } from "convex/react";
import type { FunctionArgs } from "convex/server";
import { api } from "@convex-generated-api";
import { useClubWorkspace } from "./club-workspace";
import { useClubProviderRead, type ProviderItem, type ProviderReadParams } from "./club-provider-read";
import { useOperationPeople, useClubPeople } from "./club-person";

export type Payload = FunctionArgs<typeof api.clubOperations.enqueue>["payloads"][number];
type Submission = FunctionArgs<typeof api.clubOperations.enqueue>;
type Tab = "members" | "requests" | "invites" | "bans" | "actions";
export const actionLabels: Record<string, string> = {
  approve_request: "Approve request",
  reject_request: "Reject request",
  invite_member: "Invite member",
  cancel_member_invite: "Cancel invitation",
  assign_role: "Assign role",
  remove_role: "Remove role",
  remove_member: "Remove member",
  ban_member: "Ban member",
  unban_member: "Unban member",
};

export const targetId = (item: ProviderItem) => item.userId ?? item.id;

type ActionReview = {
  submission: Submission;
  targets: ProviderItem[];
  roleName?: string;
};

type MemberNavigation = {
  tab: Tab;
  permissionAccess: string;
  search: string;
  query: string;
  offset: number;
  history: number[];
  selected: ProviderItem[];
  detail: ProviderItem | null;
  roleId: string;
  review: ActionReview | null;
};

type NavigationAction =
  | { type: "access"; tab: Tab; permissionAccess: string }
  | { type: "tab"; tab: Tab }
  | { type: "search"; search: string }
  | { type: "submit"; query: string }
  | { type: "clearSearch" }
  | { type: "back"; offset: number }
  | { type: "next"; offset: number; previous: number }
  | { type: "choose"; item: ProviderItem; checked: boolean }
  | { type: "refresh" }
  | { type: "detail"; item: ProviderItem | null }
  | { type: "role"; roleId: string }
  | { type: "review"; review: ActionReview | null }
  | { type: "queued" };

function initialNavigation(tab: Tab, permissionAccess: string): MemberNavigation {
  return {
    tab,
    permissionAccess,
    search: "",
    query: "",
    offset: 0,
    history: [],
    selected: [],
    detail: null,
    roleId: "",
    review: null,
  };
}

function navigate(state: MemberNavigation, action: NavigationAction): MemberNavigation {
  switch (action.type) {
    case "access":
      return initialNavigation(action.tab, action.permissionAccess);
    // A tab change retains the pending confirmation and role. A permission change clears both.
    case "tab":
      return {
        ...initialNavigation(action.tab, state.permissionAccess),
        roleId: state.roleId,
        review: state.review,
      };
    case "search":
      return { ...state, search: action.search };
    case "submit":
      return { ...state, query: action.query, offset: 0, history: [], selected: [] };
    case "clearSearch":
      return { ...state, search: "", query: "", offset: 0, history: [], selected: [] };
    case "back":
      return { ...state, offset: action.offset, history: state.history.slice(0, -1), selected: [] };
    case "next":
      return { ...state, offset: action.offset, history: [...state.history, action.previous], selected: [] };
    case "choose":
      return {
        ...state,
        selected: action.checked
          ? [...state.selected, action.item]
          : state.selected.filter((row) => targetId(row) !== targetId(action.item)),
      };
    case "refresh":
      return { ...state, selected: [] };
    case "detail":
      return { ...state, detail: action.item };
    case "role":
      return { ...state, roleId: action.roleId };
    case "review":
      return { ...state, review: action.review };
    case "queued":
      return { ...state, review: null, selected: [] };
  }
}

function useMemberTabs() {
  const workspace = useClubWorkspace();
  const communityProfileId = workspace.community._id;
  const owner = workspace.actor.kind === "owner";
  const can = (permission: string) =>
    owner || workspace.actor.permissions.some((value) => value === permission);
  const permittedTabs = (
    [
      { key: "members", label: "Directory", permission: "view_members" },
      {
        key: "requests",
        label: "Requests",
        permission: "approve_join_requests",
      },
      {
        key: "invites",
        label: "Invitations",
        permission: "invite_group_members",
      },
      { key: "bans", label: "Bans", permission: "manage_bans" },
    ] as const
  ).filter((tab) => can(tab.permission));
  const tabs =
    can("assign_vrchat_roles") || can("remove_group_members") || can("manage_bans")
      ? [...permittedTabs, { key: "actions", label: "Actions" } as const]
      : permittedTabs;
  const permissionAccess = `${owner}|${[...workspace.actor.permissions].sort().join("|")}`;

  return { workspace, communityProfileId, owner, can, tabs, permissionAccess };
}

function useMemberReads(
  access: ReturnType<typeof useMemberTabs>,
  tab: Tab,
  enabled: boolean,
  query: string,
  offset: number,
  detail: ProviderItem | null,
  roleOffset: number,
) {
  const { tabs, can, communityProfileId } = access;

  const params: ProviderReadParams | null =
    tab === "actions"
      ? null
      : {
          kind: tab === "members" && query ? "search" : tab,
          n: 25,
          offset,
          ...(tab === "members" && query ? { search: query } : {}),
        };
  const read = useClubProviderRead(
    communityProfileId,
    enabled && tabs.some((t) => t.key === tab) ? params : null,
  );
  const member = useClubProviderRead(
    communityProfileId,
    enabled && detail && can("view_members")
      ? { kind: "member", userId: targetId(detail), n: 1, offset: 0 }
      : null,
  );
  const roles = useClubProviderRead(
    communityProfileId,
    enabled && can("assign_vrchat_roles") ? { kind: "roles", n: 100, offset: roleOffset } : null,
  );

  return { read, member, roles };
}

function useReadPeople(read: ReturnType<typeof useClubProviderRead>) {
  return useClubPeople(
    read.requestId && read.data && !read.error ? { kind: "provider_read", requestId: read.requestId } : null,
  );
}

export type MembershipOptions = {
  enabled: boolean;
  permittedRoles: string[];
  protectedIds: string[];
  assignedBotId?: string;
};

export function useMemberManagement({ enabled, permittedRoles, protectedIds }: MembershipOptions) {
  const access = useMemberTabs();

  const { workspace, communityProfileId, owner, can, tabs, permissionAccess } = access;

  const [navigation, dispatch] = useReducer(
    navigate,
    initialNavigation(tabs[0]?.key ?? "members", permissionAccess),
  );

  const {
    tab: selectedTab,
    permissionAccess: previousPermissionAccess,
    search,
    query,
    offset,
    history,
    selected,
    detail,
    roleId,
    review,
  } = navigation;

  const tab = tabs.some((item) => item.key === selectedTab) ? selectedTab : (tabs[0]?.key ?? "members");

  const [roleOffset, setRoleOffset] = useState(0);
  const [inviteId, setInviteId] = useState("");
  const [actionTargetId, setActionTargetId] = useState("");

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (selectedTab === tab && previousPermissionAccess === permissionAccess) return;

    dispatch({ type: "access", tab, permissionAccess });
  }, [selectedTab, tab, previousPermissionAccess, permissionAccess]);
  const enqueue = useMutation(api.clubOperations.enqueue);
  const cancel = useMutation(api.clubOperations.cancel);

  const { read, member, roles } = useMemberReads(access, tab, enabled, query, offset, detail, roleOffset);

  const operations = usePaginatedQuery(
    api.clubOperations.list,
    { communityProfileId },
    { initialNumItems: 25 },
  );
  const recentOperations = operations.results.filter((operation) => operation.payload.kind in actionLabels);
  const operationPeople = useOperationPeople(recentOperations.map((operation) => operation.id));
  const allowedRoles =
    roles.data?.items.filter(
      (role) => owner || permittedRoles.some((id) => id.toLowerCase() === role.id.toLowerCase()),
    ) ?? [];
  const selectedRole = allowedRoles.find((role) => role.id === roleId);
  const currentMember = member.data?.items[0] ?? detail;
  const rows = read.data?.items ?? [];
  const visibleIds = rows.map(targetId);

  const people = useReadPeople(read);
  const memberPeople = useReadPeople(member);

  const directTarget = actionTargetId.trim().toLowerCase();
  const canActOnDirectTarget =
    /^usr_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(directTarget) &&
    !protectedIds.some((id) => id.toLowerCase() === directTarget);

  const chooseTab = (tab: Tab) => dispatch({ type: "tab", tab });
  const setDetail = (item: ProviderItem | null) => dispatch({ type: "detail", item });
  const setRoleId = (roleId: string) => dispatch({ type: "role", roleId });
  const setReview = (review: ActionReview | null) => dispatch({ type: "review", review });

  const prepare = (kind: Payload["kind"], targets: ProviderItem[]) => {
    if (targets.length === 0) return;
    const payloads = targets.map((item) =>
      kind === "assign_role" || kind === "remove_role"
        ? { kind, targetUserId: targetId(item), roleId }
        : { kind, targetUserId: targetId(item) },
    ) as Payload[];
    setError(null);
    setReview({
      submission: {
        communityProfileId,
        requestId: crypto.randomUUID(),
        payloads,
        schedule: { kind: "immediate" },
      },
      targets,
      ...((kind === "assign_role" || kind === "remove_role") && selectedRole
        ? { roleName: selectedRole.name ?? selectedRole.id }
        : {}),
    });
  };

  const roleControls = { allowedRoles, roleId, setRoleId, roles, roleOffset, setRoleOffset, selectedRole };

  return {
    can,
    tab,
    tabs,
    chooseTab,
    setDetail,
    error,

    actionReview: { review, people, busy, setBusy, setError, enqueue, setReview, dispatch },

    memberDetail: { detail, member, memberPeople, currentMember, setDetail, roles },

    directActions: {
      actionTargetId,
      setActionTargetId,
      can,
      roleControls,
      canActOnDirectTarget,
      prepare,
      directTarget,
    },

    directory: {
      can,
      tab,
      read,
      inviteId,
      setInviteId,
      prepare,
      people,
      rows,

      searchForm: { tab, tabs, read, query, search, dispatch },

      selection: { selected, tab, can, read, prepare, roleControls },

      rowActions: {
        tab,
        can,
        enabled,
        read,
        protectedIds,
        prepare,
        selected,
        dispatch,
        people,
        visibleIds,
        setDetail,
      },

      paging: { read, offset, history, dispatch },
    },

    recentActions: { recentOperations, operations, operationPeople, owner, workspace, can, cancel, setError },
  };
}

export type MemberManagement = ReturnType<typeof useMemberManagement>;
