import { ClubPeopleFixture } from "./club-people-fixture";
import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { ConvexProvider } from "convex/react";
import {
  getFunctionName,
  type FunctionReference,
  type ArgsAndOptions,
  type FunctionArgs,
  type FunctionReturnType,
} from "convex/server";
import { ClubStoryClient, clubWorkspaceFixture } from "./club-story-fixture";
import { ClubInvitationBatches } from "@/app/account/communities/[slug]/club-invitation-batches";
import { ClubWorkspaceView } from "@/app/account/communities/[slug]/club-workspace";
import { alice, bob, normalizeInvitationRecipients } from "./club-invitation-fixture";
class InvitationFixtureClient extends ClubStoryClient {
  private readonly peopleFixture = new ClubPeopleFixture();
  private previewCount = 0;
  private peopleCount = 0;
  private reads = new Map<string, Record<string, unknown>>();
  private lists = [
    {
      _id: "list-one",
      name: "Friday guests",
      recipients: [alice, bob],
      revision: 1,
    },
  ];
  private batches: {
    id: string;
    createdAt: number;
    recipientCount: number;
    destinationKind: string;
  }[] = [];
  private outcomes = new Map<
    string,
    {
      userId: string;
      reviewedUserId: string;
      operationId: string;
      state: string;
      code: string | null;
      dueAt: number;
    }[]
  >();
  constructor(
    private emptyHistoryPages = 0,
    lateNames = false,
    private remappedRecipient = false,
    private mixedCaseUsers = false,
  ) {
    super();
    this.peopleFixture.resolved = !lateNames;
  }
  resolveNames() {
    this.peopleFixture.resolved = true;
    this.notify();
  }
  revokePeople() {
    this.peopleFixture.denied = true;
    this.notify();
  }
  private batchHistory(args: Record<string, unknown>) {
    const cursor = (args.paginationOpts as { cursor?: string | null })?.cursor;
    const pageIndex = cursor ? Number(cursor.slice("history-".length)) : 0;
    return this.emptyHistoryPages
      ? {
          page:
            pageIndex < this.emptyHistoryPages
              ? []
              : [
                  {
                    id: "older-group-batch",
                    createdAt: 1_790_000_000_000,
                    recipientCount: 1,
                    destinationKind: "group",
                  },
                ],
          isDone: pageIndex >= this.emptyHistoryPages,
          continueCursor: pageIndex >= this.emptyHistoryPages ? "" : `history-${pageIndex + 1}`,
        }
      : { page: this.batches, isDone: true, continueCursor: "" };
  }
  private providerRead(requestId: string) {
    const request = this.reads.get(requestId);
    if (request?.kind === "invitation_eligibility") {
      return {
        state: "succeeded",
        fresh: true,
        remainingFreshMs: 60_000,
        result: {
          items: [
            {
              id: request.userId,
              userId: request.userId,
              friendship: request.userId === alice ? "friend" : "not_friend",
              destinationState: request.worldId ? "open" : "pending",
              invitationEligibility:
                request.userId !== alice
                  ? "not_friend"
                  : request.worldId
                    ? "eligible"
                    : "destination_pending",
            },
          ],
          nextOffset: null,
          observedAt: Number(request.observedAt),
        },
        errorCode: null,
      };
    }
    return {
      state: "succeeded",
      fresh: true,
      remainingFreshMs: 60_000,
      result: {
        items: [
          {
            id: "instance-one",
            name: "Observatory",
            worldId: "wrld_33333333-3333-3333-3333-333333333333",
            instanceId: "123~group(grp_44444444-4444-4444-4444-444444444444)",
          },
        ],
        nextOffset: null,
        observedAt: Number(request?.observedAt),
      },
      errorCode: null,
    };
  }

  protected readFixture(name: string, args: Record<string, unknown>) {
    let result: unknown;
    if (name === "clubPeople:readView") result = this.peopleFixture.read(String(args.viewId));
    else if (name === "clubProviderReads:context")
      result = {
        enabledFeatures: ["membership_management", "instances"],
        permittedProviderRoleIds: [],
        protectedUserIds: [],
        assignedBot: {
          userId: alice,
          profileUrl: `https://vrchat.com/home/user/${alice}`,
        },
      };
    else if (name === "clubInvitations:lists")
      result = { page: this.lists, isDone: true, continueCursor: "" };
    else if (name === "clubInvitations:batches") {
      result = this.batchHistory(args);
    } else if (name === "clubInvitations:outcomes")
      result = {
        recipients: this.outcomes.get(String(args.batchId)) ?? [],
        canCancel: true,
      };
    else if (name === "clubOperations:list" || name === "clubProviderReads:listEvents")
      result = { page: [], isDone: true, continueCursor: "" };
    else if (name === "clubProviderReads:get") result = this.providerRead(String(args.requestId));
    else if (name === "clubInvitations:preview") {
      result = normalizeInvitationRecipients(args.recipients as string[]);
    } else throw new Error(`Unmocked invitation query: ${name}`);
    return result;
  }
  override async query<Query extends FunctionReference<"query">>(
    query: Query,
    ...args: ArgsAndOptions<Query, object>
  ): Promise<FunctionReturnType<Query>> {
    if (getFunctionName(query) === "clubInvitations:preview")
      document.documentElement.dataset.invitationPreviews = String(++this.previewCount);
    return this.result(getFunctionName(query), args[0] ?? {}) as FunctionReturnType<Query>;
  }
  private saveList(value: Record<string, unknown>) {
    const prior = this.lists.find((list) => list._id === value.listId);
    const list = {
      _id: prior?._id ?? `list-${this.lists.length + 1}`,
      name: String(value.name),
      recipients: value.recipients as string[],
      revision: (prior?.revision ?? 0) + 1,
    };
    this.lists = [...this.lists.filter((item) => item._id !== list._id), list];
    return list._id;
  }
  private removeList(value: Record<string, unknown>) {
    const prior = this.lists.find((list) => list._id === value.listId);
    if (prior && prior.revision !== value.expectedRevision)
      throw new Error("List changed. Reload before saving.");
    this.lists = this.lists.filter((list) => list._id !== value.listId);
  }
  private enqueue(value: Record<string, unknown>) {
    document.documentElement.dataset.invitationPayload = JSON.stringify(value);
    const recipients = value.reviewedRecipients as string[];
    const id = `batch-${this.batches.length + 1}`;
    this.batches = [
      {
        id,
        createdAt: Date.now(),
        recipientCount: recipients.length,
        destinationKind: (value.destination as { kind: string }).kind,
      },
      ...this.batches,
    ];
    this.outcomes.set(
      id,
      recipients.map((userId, index) => ({
        userId:
          this.remappedRecipient && index === 1
            ? "usr_33333333-3333-3333-3333-333333333333"
            : this.mixedCaseUsers
              ? userId.toUpperCase()
              : userId,
        reviewedUserId: userId,
        operationId: `op-${index}`,
        state: index === 0 ? "submitted" : "pending",
        code: null,
        dueAt: Date.now(),
      })),
    );
    return id;
  }
  private cancel(value: Record<string, unknown>) {
    document.documentElement.dataset.invitationCancel = JSON.stringify(value);
    const id = String(value.batchId);
    this.outcomes.set(
      id,
      (this.outcomes.get(id) ?? []).map((item) =>
        item.state === "pending" ? { ...item, state: "cancelled" } : item,
      ),
    );
  }
  protected async runFixtureMutation(
    mutation: FunctionReference<"mutation">,
    value: Record<string, unknown>,
  ) {
    const name = getFunctionName(mutation);
    let result: unknown = null;
    if (name === "clubPeople:requestView") {
      document.documentElement.dataset.invitationPeopleRequests = String(++this.peopleCount);
      const source = value.source as FunctionArgs<
        typeof import("@convex-generated-api").api.clubPeople.requestView
      >["source"];
      result = this.peopleFixture.request(
        source,
        source.kind === "invitation_review"
          ? source.targetUserIds
          : source.kind === "invitation_batch"
            ? (this.outcomes.get(source.batchId) ?? []).flatMap((item) => [
                item.userId,
                item.reviewedUserId,
              ])
            : [],
      );
    } else if (name === "clubProviderReads:request") {
      const params = value.params as Record<string, unknown>;
      const id = `read-${params.kind}-${params.userId ?? "instances"}`;
      this.reads.set(id, { ...params, observedAt: Date.now() });
      result = id;
    } else if (name === "clubInvitations:saveList") {
      result = this.saveList(value);
    } else if (name === "clubInvitations:removeList") {
      this.removeList(value);
    } else if (name === "clubInvitations:enqueue") {
      result = this.enqueue(value);
    } else if (name === "clubInvitations:cancel") {
      this.cancel(value);
    } else throw new Error(`Unmocked invitation mutation: ${name}`);
    this.notify();
    return result;
  }
}
function Workspace({
  emptyHistoryPages = 0,
  lateNames = false,
  remappedRecipient = false,
  mixedCaseUsers = false,
}: {
  emptyHistoryPages?: number;
  lateNames?: boolean;
  remappedRecipient?: boolean;
  mixedCaseUsers?: boolean;
}) {
  const [client] = useState(
    () =>
      new InvitationFixtureClient(emptyHistoryPages, lateNames, remappedRecipient, mixedCaseUsers),
  );
  const data = clubWorkspaceFixture("club-one");
  return (
    <ConvexProvider client={client}>
      {lateNames ? (
        <div className="flex gap-3 p-5">
          <button onClick={() => client.resolveNames()}>Resolve names</button>
          <button onClick={() => client.revokePeople()}>Revoke people access</button>
        </div>
      ) : null}
      <div className="mx-auto max-w-6xl p-5">
        <ClubWorkspaceView data={data} pathname="/account/communities/afterhours/invitations">
          <ClubInvitationBatches />
        </ClubWorkspaceView>
      </div>
    </ConvexProvider>
  );
}
const meta = {
  title: "Clubs/Invitations workspace",
  component: Workspace,
  parameters: { layout: "fullscreen", nextjs: { appDirectory: true } },
} satisfies Meta<typeof Workspace>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Owner: Story = {};
export const AutoHistory: Story = { args: { emptyHistoryPages: 1 } };
export const BoundedHistory: Story = { args: { emptyHistoryPages: 4 } };

export const LateNames: Story = { render: () => <Workspace lateNames /> };

export const RemappedRecipient: Story = { render: () => <Workspace remappedRecipient /> };

export const MixedCasePeople: Story = { render: () => <Workspace mixedCaseUsers /> };
