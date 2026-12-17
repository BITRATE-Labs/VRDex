import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import type { DatabaseReader } from "./_generated/server";

export const automaticEnrollmentFields = {
  automaticEnrollmentEnabled: v.optional(v.boolean()),
  automaticEnrollmentLimit: v.optional(v.number()),
  automaticEnrollmentScope: v.optional(
    v.union(
      v.object({ kind: v.literal("pilot"), vrchatGroupId: v.string() }),
      v.object({ kind: v.literal("all_eligible") }),
    ),
  ),
};

export async function collectorContext(db: DatabaseReader, collectorAccountId: Id<"collectorAccounts">) {
  const account = await db.get(collectorAccountId);
  const fleet = await db
    .query("collectorFleetSettings")
    .withIndex("by_key", (q) => q.eq("key", "global"))
    .unique();
  return { account, fleet };
}
export async function authorizedCollector(
  db: DatabaseReader,
  args: { collectorAccountId: Id<"collectorAccounts">; workerKeyHash: string },
) {
  const { account, fleet } = await collectorContext(db, args.collectorAccountId);
  // Cooldown blocks new work, but authenticated in-flight results can extend it.
  if (
    !account ||
    account.workerKeyHash !== args.workerKeyHash ||
    account.state !== "ready" ||
    account.killSwitchEnabled ||
    fleet?.killSwitchEnabled
  )
    return null;
  return { account, fleet };
}
