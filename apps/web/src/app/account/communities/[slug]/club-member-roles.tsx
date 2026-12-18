import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Field, Input, Select } from "@/components/ui/field";
import { Notice } from "@/components/ui/notice";
import { useClubProviderRead } from "./club-provider-read";
import { type MemberManagement } from "./use-member-management";

export function ReadStatus({ read }: { read: ReturnType<typeof useClubProviderRead> }) {
  return (
    <>
      {read.loading ? <Notice role="status">Loading…</Notice> : null}
      {read.error ? (
        <Notice variant="error" role="alert">
          {read.error}
        </Notice>
      ) : null}
      {read.data && !read.fresh ? <Notice variant="warning">Refresh to continue.</Notice> : null}
    </>
  );
}

type RoleControls = MemberManagement["directActions"]["roleControls"];

export function RoleSelector({ roleId, setRoleId, allowedRoles }: RoleControls) {
  return (
    <Field>
      VRChat role
      <Select aria-label="VRChat role" value={roleId} onChange={(event) => setRoleId(event.target.value)}>
        <option value="">Select role</option>
        {allowedRoles.map((role) => (
          <option value={role.id} key={role.id}>
            {role.name ?? role.id}
          </option>
        ))}
      </Select>
    </Field>
  );
}

export function RolePaging({ roles, setRoleOffset, roleOffset, setRoleId }: RoleControls) {
  return (
    <>
      {roles.data?.nextOffset != null ? (
        <Button
          onClick={() => {
            setRoleOffset(roles.data!.nextOffset!);
            setRoleId("");
          }}
        >
          More roles
        </Button>
      ) : null}
      {roleOffset > 0 ? (
        <Button
          onClick={() => {
            setRoleOffset(0);
            setRoleId("");
          }}
        >
          First roles
        </Button>
      ) : null}
      <Button onClick={roles.refresh}>Refresh roles</Button>
    </>
  );
}

export function DirectMemberActions({
  actionTargetId,
  setActionTargetId,
  can,
  roleControls,
  canActOnDirectTarget,
  prepare,
  directTarget,
}: MemberManagement["directActions"]) {
  const { roles, selectedRole } = roleControls;

  const roleDisabled = !canActOnDirectTarget || !selectedRole || !roles.fresh;

  return (
    <Card padding="lg">
      <Field>
        VRChat user ID
        <Input
          value={actionTargetId}
          pattern="usr_[0-9a-fA-F-]{36}"
          onChange={(event) => setActionTargetId(event.target.value)}
        />
      </Field>
      {can("assign_vrchat_roles") ? (
        <div className="mt-4 grid gap-3">
          <RoleSelector {...roleControls} />

          <ReadStatus read={roles} />
          <div className="flex flex-wrap gap-2">
            <Button
              disabled={roleDisabled}
              onClick={() => prepare("assign_role", [{ id: directTarget, userId: directTarget }])}
            >
              Assign role
            </Button>
            <Button
              disabled={roleDisabled}
              onClick={() => prepare("remove_role", [{ id: directTarget, userId: directTarget }])}
            >
              Remove role
            </Button>

            <RolePaging {...roleControls} />
          </div>
        </div>
      ) : null}
      {can("remove_group_members") ? (
        <Button
          className="mt-4"
          disabled={!canActOnDirectTarget}
          onClick={() => prepare("remove_member", [{ id: directTarget, userId: directTarget }])}
        >
          Remove member
        </Button>
      ) : null}
      {can("manage_bans") ? (
        <Button
          className="mt-4"
          disabled={!canActOnDirectTarget}
          onClick={() => prepare("ban_member", [{ id: directTarget, userId: directTarget }])}
        >
          Ban member
        </Button>
      ) : null}
    </Card>
  );
}
