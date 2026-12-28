import { makeFunctionReference } from "convex/server";
import type { Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { activeGroups, groupRegistry, primaryGroupSelection } from "./_groupObservationPolicy.groups";
const reconcileRef = makeFunctionReference<"mutation">("groupObservations:reconcileProfile");

export async function scheduleGroupReconciliation(
  ctx: MutationCtx,
  profileId: Id<"profiles">,
  affectedGroupIds: string[] = [],
) {
  const links = await activeGroups(ctx.db, profileId);
  const groups = [...new Set([...affectedGroupIds, ...links.map((link) => link.assetExternalId)])];
  const profile = await ctx.db.get(profileId);
  if (!groups.length && (!profile || !primaryGroupSelection(profile))) return;
  for (const group of groups) {
    const policy = await groupRegistry(ctx.db, group);
    if (policy) await ctx.db.patch(policy._id, { referenceRevision: (policy.referenceRevision ?? 0) + 1 });
  }
  await ctx.scheduler.runAfter(0, reconcileRef, { profileId, affectedGroupIds: groups });
}
