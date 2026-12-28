import { Button } from "@/components/ui/button";
import { Card, SectionTitle } from "@/components/ui/card";
import { CheckboxField, Field, Input } from "@/components/ui/field";
import { Notice } from "@/components/ui/notice";
import { type ProviderItem } from "./club-provider-read";
import { findPersonIdentity, ClubPerson, PeoplePending, accessiblePersonName, personName } from "./club-person";
import { type Payload, actionLabels, targetId, type MemberManagement } from "./use-member-management";
import { ReadStatus, RoleSelector, RolePaging } from "./club-member-roles";

type Directory = MemberManagement["directory"];

function DirectorySearch({
  tab,
  tabs,
  read,
  query,

  search,
  dispatch,
}: Directory["searchForm"]) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-4">
      {tab === "members" ? (
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(event) => {
            event.preventDefault();

            dispatch({ type: "submit", query: search.trim() });
          }}
        >
          <Field>
            Search members
            <Input
              value={search}
              minLength={3}
              maxLength={100}
              onChange={(event) => dispatch({ type: "search", search: event.target.value })}
            />
          </Field>
          <Button type="submit">Search</Button>
          {query ? (
            <Button type="button" onClick={() => dispatch({ type: "clearSearch" })}>
              Clear search
            </Button>
          ) : null}
        </form>
      ) : (
        <SectionTitle>{tabs.find((item) => item.key === tab)?.label}</SectionTitle>
      )}
      <Button
        onClick={() => {
          read.refresh();

          dispatch({ type: "refresh" });
        }}
        disabled={read.loading}
      >
        Refresh
      </Button>
    </div>
  );
}

function SelectedMembers({ selected, tab, can, read, prepare, roleControls }: Directory["selection"]) {
  const { roles, selectedRole } = roleControls;

  if (!selected.length) return null;

  const roleDisabled = !selectedRole || !roles.fresh || !read.fresh;

  return (
    <div className="my-5 flex flex-wrap items-end gap-3">
      <span className="text-sm">{selected.length} selected</span>
      {tab === "requests" ? (
        <>
          <Button disabled={!read.fresh} onClick={() => prepare("approve_request", selected)}>
            Approve selected
          </Button>
          <Button disabled={!read.fresh} onClick={() => prepare("reject_request", selected)}>
            Reject selected
          </Button>
        </>
      ) : null}
      {tab === "members" && can("assign_vrchat_roles") ? (
        <>
          <RoleSelector {...roleControls} />

          <Button disabled={roleDisabled} onClick={() => prepare("assign_role", selected)}>
            Assign selected
          </Button>
          <Button disabled={roleDisabled} onClick={() => prepare("remove_role", selected)}>
            Remove selected role
          </Button>

          <RolePaging {...roleControls} />

          <ReadStatus read={roles} />
        </>
      ) : null}
    </div>
  );
}

function MemberRow({ item, context }: { item: ProviderItem; context: Directory["rowActions"] }) {
  const { tab, can, protectedIds, selected, dispatch, people, visibleIds } = context;

  const identity = findPersonIdentity(people.people, targetId(item));

  const accessibleName = accessiblePersonName(
    personName(targetId(item), identity?.displayName || item.displayName, visibleIds),
  );

  return (
    <div className="flex flex-wrap items-center justify-between gap-4 py-4">
      <div className="flex min-w-0 items-center gap-3">
        {(tab === "requests" || (tab === "members" && can("assign_vrchat_roles"))) &&
        !protectedIds.includes(targetId(item)) ? (
          <CheckboxField
            aria-label={`Select ${accessibleName}`}
            checked={selected.some((row) => targetId(row) === targetId(item))}
            onChange={(event) => dispatch({ type: "choose", item, checked: event.target.checked })}
          >
            {""}
          </CheckboxField>
        ) : null}
        <div className="min-w-0">
          <ClubPerson
            userId={targetId(item)}
            identity={identity}
            recordedName={item.displayName}
            visibleIds={visibleIds}
          />
        </div>
      </div>

      <RowActions context={context} item={item} accessibleName={accessibleName} />
    </div>
  );
}

function RowActions({
  item,
  context,
  accessibleName,
}: {
  item: ProviderItem;
  context: Directory["rowActions"];
  accessibleName: string;
}) {
  const { can, enabled, read, protectedIds, prepare, setDetail, tab } = context;

  const action = (kind: Payload["kind"], permission: string, item: ProviderItem) =>
    can(permission) ? (
      <Button
        key={kind}
        size="sm"
        disabled={!enabled || !read.fresh || protectedIds.includes(targetId(item))}
        onClick={() => prepare(kind, [item])}
      >
        {actionLabels[kind]}
      </Button>
    ) : null;

  return (
    <div className="flex flex-wrap gap-2">
      {can("view_members") ? (
        <Button size="sm" onClick={() => setDetail(item)}>
          Manage member<span className="sr-only"> {accessibleName}</span>
        </Button>
      ) : null}
      {tab === "requests" ? (
        <>
          {action("approve_request", "approve_join_requests", item)}
          {action("reject_request", "approve_join_requests", item)}
        </>
      ) : null}
      {tab === "invites" ? action("cancel_member_invite", "invite_group_members", item) : null}
      {tab === "members" ? (
        <>
          {action("remove_member", "remove_group_members", item)}
          {action("ban_member", "manage_bans", item)}
        </>
      ) : null}
      {tab === "bans" ? action("unban_member", "manage_bans", item) : null}
    </div>
  );
}

function DirectoryPaging({ read, offset, history, dispatch }: Directory["paging"]) {
  return (
    <div className="mt-5 flex gap-3">
      <Button
        disabled={history.length === 0 || read.loading}
        onClick={() => dispatch({ type: "back", offset: history.at(-1)! })}
      >
        Previous page
      </Button>
      <Button
        disabled={read.data?.nextOffset == null || read.loading}
        onClick={() => dispatch({ type: "next", offset: read.data!.nextOffset!, previous: offset })}
      >
        Next page
      </Button>
    </div>
  );
}

export function MemberDirectory({
  can,
  tab,
  read,
  inviteId,
  setInviteId,
  prepare,
  people,
  rows,
  searchForm,
  selection,
  rowActions,
  paging,
}: Directory) {
  return (
    <Card padding="lg">
      <DirectorySearch {...searchForm} />

      <div className="mt-5">
        <ReadStatus read={read} />
      </div>
      {can("invite_group_members") && tab === "invites" ? (
        <form
          className="my-5 flex flex-wrap items-end gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            prepare("invite_member", [{ id: inviteId, userId: inviteId }]);
          }}
        >
          <Field>
            VRChat user ID
            <Input
              required
              pattern="usr_[0-9a-fA-F-]{36}"
              value={inviteId}
              onChange={(event) => setInviteId(event.target.value)}
            />
          </Field>
          <Button type="submit">Invite member</Button>
        </form>
      ) : null}

      <SelectedMembers {...selection} />

      <PeoplePending count={people.pendingCount} />
      <div className="mt-4 divide-y divide-border">
        {rows.map((item) => (
          <MemberRow key={targetId(item)} context={rowActions} item={item} />
        ))}
      </div>
      {!read.loading && !read.error && rows.length === 0 ? (
        <Notice variant="dashed" className="mt-4">
          No results.
        </Notice>
      ) : null}

      <DirectoryPaging {...paging} />
    </Card>
  );
}
