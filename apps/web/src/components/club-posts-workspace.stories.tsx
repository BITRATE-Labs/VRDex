import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { useState } from "react";
import { ConvexProvider } from "convex/react";
import { getFunctionName, type FunctionReference } from "convex/server";
import { ClubStoryClient, clubWorkspaceFixture } from "./club-story-fixture";
import { ClubPosts } from "@/app/account/communities/[slug]/club-posts";
import { ClubWorkspaceView } from "@/app/account/communities/[slug]/club-workspace";
type FixtureDraft = {
  id: string;
  content: Record<string, unknown>;
  revision: number;
  operationId: string | null;
  operationState: string | null;
  queuedRevision: number | null;
  updatedAt: number;
};
class PostsFixtureClient extends ClubStoryClient {
  private drafts: FixtureDraft[] = [];
  private lostQueueResponse = false;
  constructor(private readonly loseQueueResponse = false) {
    super();
  }
  protected readFixture(name: string) {
    let result: unknown;
    if (name === "clubProviderReads:context")
      result = {
        enabledFeatures: ["posts"],
        permittedProviderRoleIds: [],
        protectedUserIds: [],
      };
    else if (name === "clubProviderReads:listEvents")
      result = { page: [], isDone: true, continueCursor: "" };
    else if (name === "clubPosts:list")
      result = { page: this.drafts, isDone: true, continueCursor: "" };
    else if (name === "clubProviderReads:get")
      result = {
        state: "succeeded",
        fresh: true,
        remainingFreshMs: 60_000,
        errorCode: null,
        result: {
          items: [
            {
              id: "not_11111111-1111-1111-1111-111111111111",
              title: "Welcome to Afterhours",
              text: "Our next gathering is Friday.",
              visibility: "group",
              updatedAt: "2026-09-28T12:00:00Z",
            },
          ],
          nextOffset: null,
          observedAt: Date.now(),
        },
      };
    else throw new Error(`Unmocked Posts query ${name}`);
    return result;
  }
  private saveDraft(value: Record<string, unknown>) {
    const existing = this.drafts.find((d) => d.id === value.draftId);
    if (existing?.operationId)
      throw new Error("This draft has been queued. Manage its scheduled action instead.");
    const d: FixtureDraft = {
      id: existing?.id ?? `draft-${this.drafts.length}`,
      content: value.content as Record<string, unknown>,
      revision: (existing?.revision ?? 0) + 1,
      operationId: null,
      operationState: null,
      queuedRevision: null,
      updatedAt: Date.now(),
    };
    this.drafts = [d, ...this.drafts.filter((old) => old.id !== d.id)];
    return d;
  }
  private queueDraft(value: Record<string, unknown>) {
    if ((value.schedule as { kind: string }).kind !== "immediate")
      throw new Error("Expected immediate schedule");
    const draft = this.drafts.find((d) => d.id === value.draftId);
    if (draft?.revision !== value.expectedRevision) throw new Error("Draft revision changed");
    this.drafts = this.drafts.map((d) =>
      d.id === value.draftId
        ? {
            ...d,
            operationId: "operation-post",
            operationState: "pending",
            queuedRevision: d.revision,
          }
        : d,
    );
    if (this.loseQueueResponse && !this.lostQueueResponse) {
      this.lostQueueResponse = true;
      throw new Error("Queue response lost");
    }
    return "operation-post";
  }
  protected async runFixtureMutation(
    mutation: FunctionReference<"mutation">,
    value: Record<string, unknown>,
  ) {
    const name = getFunctionName(mutation);
    let result: unknown = null;
    if (name === "clubProviderReads:request") result = "read-posts";
    else if (name === "clubPosts:save") {
      result = this.saveDraft(value);
    } else if (name === "clubPosts:queue") {
      result = this.queueDraft(value);
    } else if (name === "clubPosts:remove")
      this.drafts = this.drafts.filter((d) => d.id !== value.draftId);
    else if (name === "clubOperations:enqueue") {
      if ((value.schedule as { kind: string }).kind !== "immediate")
        throw new Error("Expected immediate schedule");
      result = ["operation-delete"];
    } else throw new Error(`Unmocked Posts mutation ${name}`);
    this.notify();
    return result;
  }
}
function Workspace({ loseQueueResponse = false }: { loseQueueResponse?: boolean }) {
  const [client] = useState(() => new PostsFixtureClient(loseQueueResponse));
  const data = clubWorkspaceFixture("fixture-club");
  return (
    <ConvexProvider client={client}>
      <div className="mx-auto max-w-6xl p-5">
        <ClubWorkspaceView data={data} pathname="/account/communities/afterhours/posts">
          <ClubPosts />
        </ClubWorkspaceView>
      </div>
    </ConvexProvider>
  );
}
const meta = {
  title: "Clubs/Posts workspace",
  component: Workspace,
  parameters: { layout: "fullscreen", nextjs: { appDirectory: true } },
} satisfies Meta<typeof Workspace>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Owner: Story = {};

export const LostQueueResponse: Story = { args: { loseQueueResponse: true } };
