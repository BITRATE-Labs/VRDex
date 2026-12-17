"use client";

import { useQuery } from "convex/react";
import { api } from "@convex-generated-api";
import { Button } from "@/components/ui/button";
import { Card, SectionTitle } from "@/components/ui/card";
import { Notice } from "@/components/ui/notice";
import { ClubAccessNotice, useClubWorkspace } from "./club-workspace";
import { findPersonIdentity, ClubPerson, PeoplePending, personName } from "./club-person";
import { metricTime } from "./club-chart";
import {
  actionLabels,
  targetId,
  type MembershipOptions,
  useMemberManagement,
  type MemberManagement,
} from "./use-member-management";
import { ReadStatus, DirectMemberActions } from "./club-member-roles";
import { MemberDirectory } from "./club-member-directory";

const stateLabels: Record<string, string> = {
  pending: "Queued",
  claimed: "Preparing",
  submitted: "Submitted",
  succeeded: "Completed",
  rejected: "Failed",
  indeterminate: "Outcome unknown",
  cancelled: "Cancelled",
  missed: "Missed",
};

function ActionReview({
  review,
  people,
  busy,
  setBusy,
  setError,
  enqueue,
  setReview,
  dispatch,
}: MemberManagement["actionReview"]) {
  if (!review) return null;
  return (
    <Card padding="lg">
      <SectionTitle>Review action</SectionTitle>
      <p className="mt-3 font-semibold">{actionLabels[review.submission.payloads[0]!.kind]}</p>
      <ul className="mt-3 grid gap-1 text-sm">
        {review.targets.map((item) => (
          <li key={targetId(item)}>
            <ClubPerson
              userId={targetId(item)}
              identity={findPersonIdentity(people.people, targetId(item))}
              recordedName={item.displayName}
              visibleIds={review.targets.map(targetId)}
              exactId
            />
          </li>
        ))}
      </ul>
      {review.roleName ? <p className="mt-3 text-sm">{review.roleName}</p> : null}
      <div className="mt-5 flex gap-3">
        <Button
          variant="primary"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setError(null);
            try {
              await enqueue(review.submission);
              dispatch({ type: "queued" });
            } catch (cause) {
              setError(cause instanceof Error ? cause.message : "Unable to queue action.");
            } finally {
              setBusy(false);
            }
          }}
        >
          Confirm action
        </Button>
        <Button disabled={busy} onClick={() => setReview(null)}>
          Cancel
        </Button>
      </div>
    </Card>
  );
}

function MemberDetail({
  detail,
  member,
  memberPeople,
  currentMember,
  setDetail,
  roles,
}: MemberManagement["memberDetail"]) {
  if (!detail) return null;
  return (
    <Card padding="lg">
      <div className="flex items-center justify-between gap-3">
        <SectionTitle>
          <bdi>
            {personName(
              targetId(detail),
              findPersonIdentity(memberPeople.people, targetId(detail))?.displayName ||
                currentMember?.displayName,
            )}
          </bdi>
        </SectionTitle>
        <Button onClick={() => setDetail(null)}>Close detail</Button>
      </div>
      <p className="mt-2 break-all text-xs text-muted">{targetId(detail)}</p>
      <div className="mt-5">
        <ReadStatus read={member} />
      </div>
      {currentMember?.joinedAt ? (
        <p className="mt-3 text-sm">Joined {metricTime(Date.parse(currentMember.joinedAt))}</p>
      ) : null}
      <div className="mt-4 flex flex-wrap gap-2">
        {currentMember?.roleIds?.map((id) => (
          <span key={id} className="text-sm">
            {roles.data?.items.find((role) => role.id === id)?.name ?? id}
          </span>
        ))}
      </div>
      <Button className="mt-4" size="sm" onClick={member.refresh}>
        Refresh member
      </Button>
    </Card>
  );
}

function RecentActions({
  recentOperations,
  operations,
  operationPeople,
  owner,
  workspace,
  can,
  cancel,
  setError,
}: MemberManagement["recentActions"]) {
  const visibleIds = recentOperations.flatMap((item) =>
    "targetUserId" in item.payload ? [item.payload.targetUserId] : [],
  );

  return (
    <Card padding="lg">
      <SectionTitle>Recent actions</SectionTitle>
      <PeoplePending count={operationPeople.pendingCount} />
      <div className="mt-4 divide-y divide-border">
        {recentOperations.map((operation) => (
          <div key={operation.id} className="flex flex-wrap items-center justify-between gap-3 py-4">
            <div>
              <p className="text-sm font-semibold">{actionLabels[operation.payload.kind]}</p>
              {"targetUserId" in operation.payload ? (
                <div className="mt-2">
                  <ClubPerson
                    userId={operation.payload.targetUserId}
                    identity={findPersonIdentity(operationPeople.people, operation.payload.targetUserId)}
                    visibleIds={visibleIds}
                  />
                </div>
              ) : null}
            </div>
            <span className="text-sm">{stateLabels[operation.state]}</span>
            {(operation.state === "pending" || operation.state === "claimed") &&
            (owner ||
              operation.actor.tokenIdentifier === workspace.actor.subject?.tokenIdentifier ||
              can("manage_scheduled_actions")) ? (
              <Button
                size="sm"
                onClick={async () => {
                  try {
                    await cancel({ operationId: operation.id, expectedRevision: operation.revision });
                  } catch (cause) {
                    setError(cause instanceof Error ? cause.message : "Unable to cancel action.");
                  }
                }}
              >
                Cancel action
              </Button>
            ) : null}
          </div>
        ))}
      </div>
      {operations.status === "CanLoadMore" ? (
        <Button onClick={() => operations.loadMore(25)}>More actions</Button>
      ) : null}
    </Card>
  );
}

function MembersContent(options: MembershipOptions) {
  const { enabled, assignedBotId } = options;

  const management = useMemberManagement(options);

  const { can, tab, tabs, chooseTab, setDetail, error } = management;

  if (!enabled) return <Notice variant="warning">Member management is disabled.</Notice>;
  if (tabs.length === 0) return <ClubAccessNotice />;
  return (
    <div className="grid gap-6">
      <h1 className="text-3xl font-semibold">Members</h1>
      {assignedBotId && can("view_members") ? (
        <div>
          <Button size="sm" onClick={() => setDetail({ id: assignedBotId, userId: assignedBotId })}>
            View assigned bot
          </Button>
        </div>
      ) : null}
      {tabs.length > 1 ? (
        <div className="flex flex-wrap gap-2" role="tablist" aria-label="Member management">
          {tabs.map((item) => (
            <Button
              key={item.key}
              role="tab"
              aria-selected={tab === item.key}
              onClick={() => chooseTab(item.key)}
            >
              {item.label}
            </Button>
          ))}
        </div>
      ) : null}
      {error ? (
        <Notice variant="error" role="alert">
          {error}
        </Notice>
      ) : null}

      <ActionReview {...management.actionReview} />

      {management.memberDetail.detail && can("view_members") ? (
        <MemberDetail {...management.memberDetail} />
      ) : null}

      {tab === "actions" ? (
        <DirectMemberActions {...management.directActions} />
      ) : (
        <MemberDirectory {...management.directory} />
      )}

      {tab !== "actions" || management.recentActions.recentOperations.length > 0 ? (
        <RecentActions {...management.recentActions} />
      ) : null}
    </div>
  );
}

export function ClubMembers() {
  const workspace = useClubWorkspace();
  const canOpenMembers =
    workspace.actor.kind === "owner" ||
    (
      [
        "view_members",
        "approve_join_requests",
        "invite_group_members",
        "assign_vrchat_roles",
        "remove_group_members",
        "manage_bans",
      ] as const
    ).some((permission) => workspace.actor.permissions.includes(permission));
  const context = useQuery(
    api.clubProviderReads.context,
    canOpenMembers ? { communityProfileId: workspace.community._id } : "skip",
  );
  if (!canOpenMembers) return <ClubAccessNotice />;
  if (context === undefined) return <Notice role="status">Loading member management…</Notice>;
  return (
    <MembersContent
      enabled={context.enabledFeatures.includes("membership_management")}
      permittedRoles={context.permittedProviderRoleIds}
      protectedIds={context.protectedUserIds}
      assignedBotId={context.assignedBot?.userId}
    />
  );
}
