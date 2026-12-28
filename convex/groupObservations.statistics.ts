import { CURRENT_FRESHNESS_MS } from "./_communityTelemetry";
import type { Id } from "./_generated/dataModel";
import type { DatabaseReader } from "./_generated/server";
import { admissionMatches, type StatisticsAdmissionView } from "./_groupAdmission";
import { readCollectionSubject, readPublicGroupId } from "./_groupObservationPolicy";
import { canReadProfile } from "./_profilePermissions";
import {
  accountHasAdmissionCapacity,
  canonicalIntegration,
  eligibleReference,
  type Integration,
} from "./groupObservations.references";

async function previewReference(db: DatabaseReader, profileId: Id<"profiles">) {
  const profile = await db.get(profileId);
  const group = await readPublicGroupId(db, profileId);
  const selected = profile?.primaryGroupReference;
  const destination = selected
    ? await db
        .query("profileLinkDestinations")
        .withIndex("by_key", (q) => q.eq("key", selected.key))
        .unique()
    : null;
  const metadata = destination?.groupMetadata;
  const observedAt = destination?.observedAt;
  const rows = group
    ? await db
        .query("communityVrchatIntegrations")
        .withIndex("by_vrchatGroupId", (q) => q.eq("vrchatGroupId", group))
        .take(101)
    : [];
  const policy = group
    ? await db
        .query("vrchatGroupObservationPolicies")
        .withIndex("by_vrchatGroupId", (q) => q.eq("vrchatGroupId", group))
        .unique()
    : null;
  const canonical = canonicalIntegration(policy, rows);
  return { profile, group, selected, destination, metadata, observedAt, rows, policy, canonical };
}

type PreviewReference = Awaited<ReturnType<typeof previewReference>>;

function blockedBeforeMembership({ canonical, policy }: PreviewReference) {
  return (
    canonical?.state === "blocked" &&
    policy?.admissionRequired === true &&
    !canonical.assignedCollectorAccountId &&
    !canonical.statisticsAdmission &&
    !canonical.statisticsAdmissionInspection &&
    !canonical.automaticAdmissionAttempt &&
    canonical.lastSuccessfulObservationAt === undefined
  );
}

async function previewCapacity(db: DatabaseReader, canonical: Integration | undefined, now: number) {
  const fleet = await db
    .query("collectorFleetSettings")
    .withIndex("by_key", (q) => q.eq("key", "global"))
    .unique();
  const accounts = await db
    .query("collectorAccounts")
    .withIndex("by_state_assignedGroupCount", (q) => q.eq("state", "ready"))
    .take(100);
  const assigned = canonical?.assignedCollectorAccountId ? await db.get(canonical.assignedCollectorAccountId) : null;
  const account = assigned ?? accounts.find((row) => accountHasAdmissionCapacity(row, now));
  const live =
    canonical?.statisticsAdmission &&
    admissionMatches(
      canonical,
      canonical.statisticsAdmission.authorizedAt,
      canonical.statisticsAdmission.collectorAccountId,
    );
  const limit = fleet?.automaticEnrollmentLimit;
  const reserved = await db
    .query("communityVrchatIntegrations")
    .withIndex("by_collectionScope_kind_account", (q) =>
      q.eq("collectionScope.kind", "automatic").gt("assignedCollectorAccountId", undefined),
    )
    .take(50);
  const managedDue = await db
    .query("vrchatGroupObservationPolicies")
    .withIndex("by_queue_priority_dueAt", (q) =>
      q.eq("queuedAdmission.priority", "managed").lte("queuedAdmission.dueAt", now),
    )
    .first();
  return { fleet, account, live, limit, reserved, managedDue };
}

type PreviewCapacity = Awaited<ReturnType<typeof previewCapacity>>;

async function referenceBlock(
  db: DatabaseReader,
  profileId: Id<"profiles">,
  { group, selected, profile, destination }: PreviewReference,
) {
  if (
    !group ||
    !selected ||
    profile?.profileType !== "community" ||
    !canReadProfile("public", profile) ||
    !(await eligibleReference(db, group, profileId)) ||
    destination?.kind !== "vrchat_group" ||
    destination.status !== "resolved" ||
    destination.entityId !== group
  )
    return "public_primary_reference_required";
}

function metadataBlock({ metadata, observedAt }: PreviewReference, now: number) {
  if (!metadata || metadata.visibility !== "public" || !["request", "invite"].includes(metadata.joinPolicy))
    return "public_request_or_invite_required";
  if (
    observedAt === undefined ||
    !Number.isFinite(observedAt) ||
    observedAt > now ||
    now - observedAt > CURRENT_FRESHNESS_MS
  )
    return "metadata_refresh_required";
}

function integrationBlock({ rows, policy, canonical }: PreviewReference) {
  if (
    rows.length > 100 ||
    (policy?.integrationId && !canonical) ||
    rows.some(
      (row) =>
        readCollectionSubject(row).kind !== "automatic" || (row._id !== canonical?._id && row.state !== "disconnected"),
    )
  )
    return "conflicting_integration";
  if ((policy && policy.decision.kind !== "enabled") || canonical?.killSwitchEnabled) return "observation_stopped";
}

function cleanupRequired(reference: PreviewReference, { live }: PreviewCapacity) {
  const { canonical } = reference;
  if (
    !live &&
    canonical &&
    !blockedBeforeMembership(reference) &&
    (canonical.assignedCollectorAccountId ||
      canonical.state !== "disconnected" ||
      (canonical.statisticsAdmission &&
        (canonical.statisticsAdmission.phase !== "cancelled" ||
          canonical.statisticsAdmission.operation?.outcome === "uncertain")))
  )
    return "cleanup_required";
}

function fleetBlock({ fleet, limit, reserved, live, managedDue }: PreviewCapacity) {
  if (
    !fleet ||
    fleet.killSwitchEnabled ||
    !Number.isInteger(limit) ||
    !limit ||
    limit < 1 ||
    limit > 50 ||
    fleet.globalRequestsPerMinute <= 0
  )
    return "fleet_unavailable";
  if (!live && reserved.length >= limit) return "automatic_limit";
  if (!live && managedDue) return "managed_priority";
}

function accountBlock({ account, live }: PreviewCapacity, now: number) {
  if (!account || (!live && !accountHasAdmissionCapacity(account, now))) return "account_capacity";
}
export async function statisticsAdmissionPreview(
  db: DatabaseReader,
  profileId: Id<"profiles">,
  now: number,
): Promise<StatisticsAdmissionView> {
  const reference = await previewReference(db, profileId);
  const { group, destination, metadata, observedAt, canonical } = reference;
  const capacity = await previewCapacity(db, canonical, now);
  const { account } = capacity;
  const blockReason =
    (await referenceBlock(db, profileId, reference)) ??
    metadataBlock(reference, now) ??
    integrationBlock(reference) ??
    cleanupRequired(reference, capacity) ??
    fleetBlock(capacity) ??
    accountBlock(capacity, now);
  return {
    eligible: blockReason === undefined,
    blockReason,
    vrchatGroupId: group ?? undefined,
    groupName: destination?.name,
    groupMetadata: metadata,
    metadataObservedAt: observedAt,
    bot: account
      ? {
          collectorAccountId: account._id,
          accountAlias: account.accountAlias,
          vrchatUserId: account.vrchatUserId,
          profileUrl: `https://vrchat.com/home/user/${account.vrchatUserId}`,
        }
      : undefined,
    integrationId: canonical?._id,
    state: canonical?.state,
    statisticsAdmission: canonical?.statisticsAdmission,
    nextPollAt: canonical?.nextPollAt,
  };
}
