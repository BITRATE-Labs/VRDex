import type { Doc, Id } from "./_generated/dataModel";
import type { DatabaseReader, MutationCtx } from "./_generated/server";
import { readPublicGroupId } from "./_groupObservationPolicy";
import { canReadProfile } from "./_profilePermissions";

export const DAY = 86_400_000;

export type Integration = Doc<"communityVrchatIntegrations">;

export type Policy = Doc<"vrchatGroupObservationPolicies">;

export type Fleet = Doc<"collectorFleetSettings">;

export function canonicalIntegration(policy: Policy | null, rows: Integration[]) {
  return policy?.integrationId
    ? rows.find((row) => row._id === policy.integrationId)
    : rows.length === 1
      ? rows[0]
      : undefined;
}

export function accountHasAdmissionCapacity(account: Doc<"collectorAccounts">, now: number) {
  return (
    account.state === "ready" &&
    !account.killSwitchEnabled &&
    (account.cooldownUntil ?? 0) <= now &&
    account.assignedGroupCount < account.capacity - account.reservedHeadroom
  );
}

export async function eligibleReference(db: DatabaseReader, group: string, profileId: Id<"profiles"> | undefined) {
  const profile = profileId ? await db.get(profileId) : null;
  if (
    profile?.profileType !== "community" ||
    !canReadProfile("public", profile) ||
    (await readPublicGroupId(db, profile._id)) !== group
  )
    return null;
  const link = await db
    .query("profileExternalLinks")
    .withIndex("by_profileId_assetType_state", (q) =>
      q.eq("profileId", profile._id).eq("assetType", "vrchat_group").eq("state", "active"),
    )
    .filter((q) => q.eq(q.field("linkRole"), "primary"))
    .first();
  if (!link) return null;
  const selected = profile.primaryGroupReference;
  const destination = selected
    ? await db
        .query("profileLinkDestinations")
        .withIndex("by_key", (q) => q.eq("key", selected.key))
        .unique()
    : null;
  const contributorId =
    selected && destination?.status === "resolved" && destination.entityId === group
      ? selected.contributorUserId
      : link.provenance
        ? link.linkedByUserId
        : undefined;
  return { kind: "eligible", contributorId, profileId: profile._id } as const;
}

export async function readCandidateQuota(db: DatabaseReader, contributorId: Id<"users"> | undefined, now: number) {
  const key = contributorId ? `user:${contributorId}` : "system_backfill";
  const row = await db
    .query("groupObservationCandidateLimits")
    .withIndex("by_key", (q) => q.eq("key", key))
    .unique();
  const admittedAt = (row?.admittedAt ?? []).filter((at) => at > now - DAY);
  const limit = contributorId ? 5 : 50;
  return { key, row, admittedAt, limit };
}

export async function candidateQuota(ctx: MutationCtx, contributorId: Id<"users"> | undefined, now: number) {
  const { key, row, admittedAt, limit } = await readCandidateQuota(ctx.db, contributorId, now);
  if (admittedAt.length >= limit) return { allowed: false, dueAt: admittedAt[0]! + DAY };
  admittedAt.push(now);
  if (row) await ctx.db.patch(row._id, { admittedAt });
  else await ctx.db.insert("groupObservationCandidateLimits", { key, admittedAt });
  return { allowed: true, dueAt: now };
}
