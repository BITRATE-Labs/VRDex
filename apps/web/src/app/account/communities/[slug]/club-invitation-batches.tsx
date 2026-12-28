"use client";

import { useEffect, useRef, useState } from "react";
import { useConvex, useMutation, usePaginatedQuery, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "@convex-generated-api";
import { Button } from "@/components/ui/button";
import { Card, SectionTitle } from "@/components/ui/card";
import { Notice } from "@/components/ui/notice";
import { ClubAccessNotice, useClubWorkspace } from "./club-workspace";
import { useClubProviderRead } from "./club-provider-read";
import { metricTime } from "./club-chart";
import {
  findPersonIdentity,
  ClubPerson,
  PeoplePending,
  useClubPeople,
  type PersonIdentity,
} from "./club-person";
import { operationReason } from "./club-operation-model";
import type { Id } from "../../../../../../../convex/_generated/dataModel";
import { RecipientSelection, ReviewedRecipients, InvitationComposer } from "./club-invitation-composer";
import { type Enqueue, type Review, type RecipientSelectionProps } from "./club-invitation-review";

export { InvitationComposer };

const MAX_AUTOMATIC_EMPTY_HISTORY_PAGES = 3;

const states = {
  pending: "Pending",
  claimed: "Preparing",
  submitted: "Submitted",
  succeeded: "Sent",
  rejected: "Failed",
  indeterminate: "Outcome unknown",
  cancelled: "Cancelled",
  missed: "Missed",
};
function BatchOutcomes({ batchId }: { batchId: Id<"clubInvitationBatches"> }) {
  const result = useQuery(api.clubInvitations.outcomes, { batchId });
  const people = useClubPeople(result ? { kind: "invitation_batch", batchId } : null);
  const cancel = useMutation(api.clubInvitations.cancel);
  return (
    <InvitationOutcomes
      people={people.people}
      pendingCount={people.pendingCount}
      result={result}
      onCancel={async () => {
        await cancel({ batchId });
      }}
    />
  );
}

function SelectionPeople(props: RecipientSelectionProps) {
  const people = useClubPeople(props.destination ? { kind: "invitation_review", targetUserIds: props.ids, destination: props.destination } : null);
  return <><PeoplePending count={people.pendingCount} /><RecipientSelection {...props} people={people.people} /></>;
}

function ReviewPeople({ review, communityProfileId }: { review: Review; communityProfileId: Id<"profiles"> }) {
  const people = useClubPeople({ kind: "invitation_review", targetUserIds: review.reviewedRecipients, destination: review.destination });
  return <><PeoplePending count={people.pendingCount} /><ReviewedRecipients review={review} people={people.people} recipientEligibility={(userId, destination) => <RecipientEligibility key={`${userId}:${JSON.stringify(destination)}`} communityProfileId={communityProfileId} userId={userId} destination={destination} />} /></>;
}

export function InvitationOutcomes({
  result,
  onCancel,
  people = [],
  pendingCount = 0,
}: {
  people?: PersonIdentity[];
  pendingCount?: number;
  result: FunctionReturnType<typeof api.clubInvitations.outcomes> | undefined;
  onCancel: () => Promise<void>;
}) {
  const [confirm, setConfirm] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<string | null>(null);
  if (!result) return <p>Loading outcomes…</p>;
  return (
    <div className="mt-4 grid gap-4">
      {error ? (
        <Notice variant="error" role="alert">
          {error}
        </Notice>
      ) : null}
      <PeoplePending count={pendingCount} />
      <ul className="divide-y divide-border">
        {result.recipients.map((item) => (
          <li
            key={item.operationId}
            className="grid gap-2 py-3 sm:grid-cols-[minmax(0,1fr)_10rem]"
          >
            <div>
              <ClubPerson userId={item.userId} identity={findPersonIdentity(people, item.userId)} visibleIds={result.recipients.map(person => person.userId)}>
                {item.reviewedUserId !== item.userId ? <div><dt>Originally reviewed</dt><dd className="break-all">{item.reviewedUserId}</dd></div> : null}
              </ClubPerson>
              <p className="mt-1 text-xs text-muted">
                {metricTime(item.dueAt)}
              </p>
            </div>
            <div>
              <p className="text-sm font-medium">{states[item.state]}</p>
              {item.code ? (
                <p className="text-xs text-muted">
                  {operationReason(item.code)}
                </p>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
      {result.canCancel &&
      result.recipients.some((item) =>
        ["pending", "claimed"].includes(item.state),
      ) ? (
        <Button
          className="w-fit"
          disabled={busy}
          onClick={() => setConfirm(true)}
        >
          Cancel unsent invitations
        </Button>
      ) : null}
      {confirm ? (
        <div
          role="dialog"
          aria-label="Cancel unsent invitations"
          className="rounded-control border border-border p-4"
        >
          <p>Cancel invitations that have not been submitted?</p>
          <ul className="mt-3 grid gap-3">{result.recipients.filter(item => ["pending", "claimed"].includes(item.state)).map(item => <li key={item.operationId}><ClubPerson userId={item.userId} identity={findPersonIdentity(people, item.userId)} visibleIds={result.recipients.filter(person => ["pending", "claimed"].includes(person.state)).map(person => person.userId)} exactId />{item.reviewedUserId !== item.userId ? <p className="break-all text-xs">Originally reviewed: {item.reviewedUserId}</p> : null}</li>)}</ul>
          <div className="mt-3 flex gap-2">
            <Button
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                setError(null);
                try {
                  await onCancel();
                  setConfirm(false);
                } catch (cause) {
                  setError(
                    cause instanceof Error
                      ? cause.message
                      : "Unable to cancel invitations.",
                  );
                } finally {
                  setBusy(false);
                }
              }}
            >
              Confirm cancellation
            </Button>
            <Button disabled={busy} onClick={() => setConfirm(false)}>
              Keep invitations
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function RecipientEligibility({
  communityProfileId,
  userId,
  destination,
}: {
  communityProfileId: Id<"profiles">;
  userId: string;
  destination: Enqueue["destination"];
}) {
  const [requested, setRequested] = useState(false);
  const check = useClubProviderRead(
    communityProfileId,
    requested && destination.kind !== "group"
      ? {
          kind: "invitation_eligibility",
          n: 1,
          offset: 0,
          userId,
          ...(destination.kind === "instance"
            ? {
                worldId: destination.worldId,
                instanceId: destination.instanceId,
              }
            : {}),
        }
      : null,
  );
  if (destination.kind === "group") return null;
  const result = check.data?.items[0];
  const labels = {
    eligible: "Invitation check passed",
    not_friend: "Not friends with bot",
    destination_closed: "Instance closed",
    destination_pending: "Awaiting instance creation",
  };
  return (
    <div className="mt-2 grid gap-2 text-sm">
      {result?.invitationEligibility ? (
        <p>
          {labels[result.invitationEligibility]}
          {!check.fresh ? " · Check expired" : ""}
        </p>
      ) : (
        <p className="text-muted">Eligibility not checked</p>
      )}
      {result?.friendship && result.invitationEligibility !== "not_friend" ? (
        <p className="text-xs text-muted">
          {result.friendship === "friend"
            ? "Friends with assigned bot"
            : "Not friends with assigned bot"}
        </p>
      ) : null}
      {check.error ? <Notice variant="error">{check.error}</Notice> : null}
      <Button
        className="w-fit"
        size="sm"
        disabled={check.loading}
        onClick={() => {
          if (requested) check.refresh();
          else setRequested(true);
        }}
      >
        {check.loading ? "Checking eligibility…" : "Check eligibility"}
      </Button>
    </div>
  );
}

function useBatchHistory(communityProfileId: Id<"profiles">) {
  const batches = usePaginatedQuery(
    api.clubInvitations.batches,
    { communityProfileId },
    { initialNumItems: 20 },
  );
  const batchResultCount = batches.results.length,
    batchStatus = batches.status,
    loadMoreBatches = batches.loadMore;
  const automaticEmptyHistoryPages = useRef(0);
  useEffect(() => {
    if (
      batchResultCount > 0 ||
      batchStatus !== "CanLoadMore" ||
      automaticEmptyHistoryPages.current >= MAX_AUTOMATIC_EMPTY_HISTORY_PAGES
    )
      return;
    automaticEmptyHistoryPages.current++;
    loadMoreBatches(20);
  }, [batchResultCount, batchStatus, loadMoreBatches]);
  return batches;
}

const more = (
  query: { status: string; loadMore: (count: number) => void },
  label: string,
  count = 50,
) =>
  query.status === "CanLoadMore" ? (
    <Button size="sm" className="w-fit" onClick={() => query.loadMore(count)}>
      {label}
    </Button>
  ) : null;

function InstanceControls({ instances, offset, setOffset }: {
  instances: ReturnType<typeof useClubProviderRead>;
  offset: number;
  setOffset: (value: number) => void;
}) {
  return (
    <div className="grid gap-2">
      {instances.error ? (
        <Notice variant="error">{instances.error}</Notice>
      ) : null}
      {instances.loading ? (
        <p className="text-sm text-muted">Loading instances…</p>
      ) : null}
      {instances.data && !instances.fresh ? (
        <Notice>Instance unavailable.</Notice>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          disabled={instances.loading}
          onClick={instances.refresh}
        >
          Refresh instances
        </Button>
        {offset > 0 ? (
          <Button
            size="sm"
            onClick={() => setOffset(Math.max(0, offset - 100))}
          >
            Previous instances
          </Button>
        ) : null}
        {instances.fresh && instances.data?.nextOffset != null ? (
          <Button
            size="sm"
            onClick={() => setOffset(instances.data!.nextOffset!)}
          >
            Next instances
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function InvitationHistory({ batches, selected, setSelected }: {
  batches: ReturnType<typeof useBatchHistory>;
  selected: Id<"clubInvitationBatches"> | null;
  setSelected: (id: Id<"clubInvitationBatches"> | null) => void;
}) {
  return (
    <Card padding="lg">
      <SectionTitle>Invitation history</SectionTitle>
      <div className="mt-4 divide-y divide-border">
        {batches.results.map((batch) => (
          <div key={batch.id} className="py-4">
            <Button
              className="max-w-full text-left"
              onClick={() =>
                setSelected(selected === batch.id ? null : batch.id)
              }
            >
              {batch.recipientCount} recipients ·{" "}
              {batch.destinationKind === "group"
                ? "Group"
                : batch.destinationKind === "instance"
                  ? "Instance"
                  : "Instance creation"}{" "}
              · {metricTime(batch.createdAt)}
            </Button>
            {selected === batch.id ? (
              <BatchOutcomes batchId={batch.id} />
            ) : null}
          </div>
        ))}
      </div>
      {(batches.status === "LoadingFirstPage" ||
        (batches.status === "LoadingMore" && !batches.results.length)) ? (
        <p>Loading history…</p>
      ) : null}
      {batches.status === "Exhausted" && !batches.results.length ? (
        <p className="mt-4 text-sm text-muted">No invitation batches.</p>
      ) : null}
      {more(batches, "Load more batches", 20)}
    </Card>
  );
}

function InvitationsContent() {
  const workspace = useClubWorkspace(),
    communityProfileId = workspace.community._id;
  const context = useQuery(api.clubProviderReads.context, {
    communityProfileId,
  });
  const owner = workspace.actor.kind === "owner";
  const canGroup =
    (owner || workspace.actor.permissions.includes("invite_group_members")) &&
    !!context?.enabledFeatures.includes("membership_management");
  const canInstance =
    (owner || workspace.actor.permissions.includes("manage_instances")) &&
    !!context?.enabledFeatures.includes("instances");
  const lists = usePaginatedQuery(
    api.clubInvitations.lists,
    { communityProfileId },
    { initialNumItems: 50 },
  );
  const batches = useBatchHistory(communityProfileId);
  const events = usePaginatedQuery(
    api.clubProviderReads.listEvents,
    { communityProfileId },
    { initialNumItems: 50 },
  );
  const creations = usePaginatedQuery(
    api.clubOperations.list,
    canInstance ? { communityProfileId } : "skip",
    { initialNumItems: 50 },
  );
  const [offset, setOffset] = useState(0),
    [selected, setSelected] = useState<Id<"clubInvitationBatches"> | null>(
      null,
    );
  const instances = useClubProviderRead(
    communityProfileId,
    canInstance ? { kind: "instances", n: 100, offset } : null,
  );
  const client = useConvex(),
    enqueue = useMutation(api.clubInvitations.enqueue),
    save = useMutation(api.clubInvitations.saveList),
    remove = useMutation(api.clubInvitations.removeList);
  return (
    <div className="grid gap-6">
      <h1 className="text-3xl font-semibold">Invitations</h1>
      {context === undefined ? (
        <p>Loading invitations…</p>
      ) : (
        <InvitationComposer
          lists={lists.results}
          getServerNow={() =>
            client.query(api.clubOperations.getScheduleClock, {
              freshnessNonce: crypto.randomUUID(),
            })
          }
          events={events.results}
          instances={instances.fresh ? instances.data?.items ?? [] : []}
          instancesFresh={instances.fresh}
          creations={creations.results}
          canGroup={canGroup}
          canInstance={canInstance}
          botUrl={context.assignedBot?.profileUrl}
          onPreview={(recipients) =>
            client.query(api.clubInvitations.preview, {
              communityProfileId,
              recipients,
            })
          }
          onEnqueue={async ({
            requestId,
            reviewedRecipients,
            destination,
            schedule,
            reviewedDueAt,
          }) => {
            const id = await enqueue({
              communityProfileId,
              requestId,
              reviewedRecipients,
              destination,
              schedule,
              reviewedDueAt: reviewedDueAt ?? undefined,
            });
            setSelected(id);
          }}
          onSaveList={async (args) => {
            await save({ communityProfileId, ...args });
          }}
          onRemoveList={async (listId, expectedRevision) => {
            await remove({ communityProfileId, listId, expectedRevision });
          }}
          renderRecipientSelection={(selection) => <SelectionPeople {...selection} />}
          renderReviewedRecipients={(review) => <ReviewPeople review={review} communityProfileId={communityProfileId} />}
          recipientEligibility={(userId, destination) => (
            <RecipientEligibility
              key={`${userId}:${JSON.stringify(destination)}`}
              communityProfileId={communityProfileId}
              userId={userId}
              destination={destination}
            />
          )}
          moreLists={more(lists, "Load more lists")}
          moreEvents={more(events, "Load more events")}
          moreCreations={more(creations, "Load more creations")}
          instanceControls={<InstanceControls instances={instances} offset={offset} setOffset={setOffset} />}
        />
      )}
      <InvitationHistory batches={batches} selected={selected} setSelected={setSelected} />
    </div>
  );
}

export function ClubInvitationBatches() {
  const workspace = useClubWorkspace();
  return workspace.actor.kind === "owner" ||
    workspace.actor.permissions.some((permission) =>
      ["invite_group_members", "manage_instances"].includes(permission),
    ) ? (
    <InvitationsContent />
  ) : (
    <ClubAccessNotice />
  );
}
