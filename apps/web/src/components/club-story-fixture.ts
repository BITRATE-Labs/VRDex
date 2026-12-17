import {
  ConvexReactClient,
  type Watch,
  type WatchQueryOptions,
  type MutationOptions,
} from "convex/react";
import {
  getFunctionName,
  type ArgsAndOptions,
  type FunctionReference,
  type FunctionArgs,
  type FunctionReturnType,
} from "convex/server";

import type { WorkspaceData } from "@/app/account/communities/[slug]/club-workspace";
import type { Id } from "../../../../convex/_generated/dataModel";
import { clubQueryWatch } from "./club-query-watch";

// Keep query identities stable until the story changes its simulated server state.
export abstract class ClubStoryClient extends ConvexReactClient {
  protected readonly fixtureListeners = new Set<() => void>();
  private readonly fixtureCache = new Map<string, unknown>();

  constructor() {
    super("https://fixture.invalid");
  }

  protected notify() {
    this.fixtureCache.clear();
    this.fixtureListeners.forEach((listener) => listener());
  }

  protected abstract readFixture(name: string, args: Record<string, unknown>): unknown;

  protected result(name: string, args: Record<string, unknown>) {
    const key = JSON.stringify([name, args]);
    if (this.fixtureCache.has(key)) return this.fixtureCache.get(key);
    const value = this.readFixture(name, args);
    // Undefined signals a pending query. The story may release it on the next read.
    if (value !== undefined) this.fixtureCache.set(key, value);
    return value;
  }

  override watchQuery<Query extends FunctionReference<"query">>(
    query: Query,
    ...args: ArgsAndOptions<Query, WatchQueryOptions>
  ): Watch<FunctionReturnType<Query>> {
    return clubQueryWatch(
      this.fixtureListeners,
      () => this.result(getFunctionName(query), args[0] ?? {}) as FunctionReturnType<Query>,
    );
  }

  protected abstract runFixtureMutation(
    mutation: FunctionReference<"mutation">,
    value: Record<string, unknown>,
  ): Promise<unknown>;

  override mutation<Mutation extends FunctionReference<"mutation">>(
    mutation: Mutation,
    ...args: ArgsAndOptions<Mutation, MutationOptions<FunctionArgs<Mutation>>>
  ): Promise<FunctionReturnType<Mutation>> {
    return this.runFixtureMutation(mutation, args[0] as Record<string, unknown>) as Promise<
      FunctionReturnType<Mutation>
    >;
  }
}

export function clubWorkspaceFixture(
  profileId: "club-one" | "fixture-club",
  options: Partial<Pick<WorkspaceData, "actor" | "readableCategories">> = {},
): WorkspaceData {
  return {
    community: {
      _id: profileId as Id<"profiles">,
      slug: "afterhours",
      displayName: "Afterhours",
    },
    actor: options.actor ?? { kind: "owner", roleIds: [], permissions: [] },
    roles: [],
    assignments: [],
    hasMoreAssignments: false,
    actionLog: [],
    visibility: null,
    integration: null,
    connectionState: "active",
    eventConnectorsEnabled: false,
    readableCategories: options.readableCategories ?? [],
  };
}
