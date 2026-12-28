import type { MutationCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
export type Worker = {
  epochStartedAt: number;
  collectorAccountId: Id<"collectorAccounts">;
  workerKeyHash: string;
  workerId: string;
  fencingToken: number;
  integrationId: Id<"communityVrchatIntegrations">;
};
export async function workerRecords(ctx: MutationCtx, args: Worker) {
  const [account, integration, fleet] = await Promise.all([
    ctx.db.get(args.collectorAccountId),
    ctx.db.get(args.integrationId),
    ctx.db
      .query("collectorFleetSettings")
      .withIndex("by_key", (q) => q.eq("key", "global"))
      .unique(),
  ]);
  return { account, integration, fleet };
}

export async function resolveWorker(ctx: MutationCtx, args: Worker) {
  const { account, integration, fleet } = await workerRecords(ctx, args);
  if (
    !account ||
    !integration ||
    args.epochStartedAt !== (integration.telemetryEpochStartedAt ?? integration.createdAt) ||
    account.workerKeyHash !== args.workerKeyHash ||
    account.killSwitchEnabled ||
    integration.killSwitchEnabled ||
    fleet?.killSwitchEnabled ||
    !["ready", "degraded"].includes(account.state) ||
    !["active", "degraded"].includes(integration.state) ||
    integration.assignedCollectorAccountId !== account._id
  )
    return null;
  return { account, integration };
}
export async function activeLease(
  ctx: MutationCtx,
  args: Worker,
  { account, integration }: NonNullable<Awaited<ReturnType<typeof resolveWorker>>>,
  now?: number,
) {
  const lease = await ctx.db
    .query("collectorAccountLeases")
    .withIndex("by_integrationId_state", (q) => q.eq("integrationId", integration._id).eq("state", "active"))
    .unique();
  if (
    !lease ||
    lease.collectorAccountId !== account._id ||
    lease.workerId !== args.workerId ||
    lease.fencingToken !== args.fencingToken ||
    lease.expiresAt <= (now ?? Date.now())
  )
    return null;
  return lease;
}
