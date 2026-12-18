import { requireActiveBrowserSessionSubject } from "./_browserSessionAuthority";
import { readClubVisibility } from "./_clubAccess";
import type { ClubVisibility } from "./_clubModel";
import { requireControlProof } from "./_externalControl";
import type { Doc, Id } from "./_generated/dataModel";
import type { DatabaseReader, MutationCtx } from "./_generated/server";
import { admissionMatches } from "./_groupAdmission";
import { activeGroups, groupRegistry, primaryGroupSelection } from "./_groupObservationPolicy.groups";
import { readCollectionSubject, readManagedIntegration } from "./_groupObservationPolicy.integrations";
import { visibleProfileList } from "./_profileFieldVisibility";
import { parseProfileLinkDestination } from "./_profileLinkDestination";
import { canReadProfile } from "./_profilePermissions";

export { primaryGroupSelection, groupRegistry, activeGroups } from "./_groupObservationPolicy.groups";
export {
  type CollectionSubject,
  readCollectionSubject,
  readManagedIntegration,
  isManagedIntegrationSession,
  resolveManagedIntegrationSession,
} from "./_groupObservationPolicy.integrations";

export function automaticAdmissionEnabled(fleet: Doc<"collectorFleetSettings"> | null, groupId: string) {
  return (
    fleet?.automaticEnrollmentEnabled === true &&
    !fleet.killSwitchEnabled &&
    (fleet.automaticEnrollmentLimit ?? 0) > 0 &&
    fleet.automaticEnrollmentScope !== undefined &&
    (fleet.automaticEnrollmentScope.kind === "all_eligible" || fleet.automaticEnrollmentScope.vrchatGroupId === groupId)
  );
}

export async function saveManagedPublicationChoice(ctx: MutationCtx, communityProfileId: Id<"profiles">) {
  const integration = await readManagedIntegration(ctx.db, communityProfileId);
  if (!integration) return;
  if (integration.publicationPolicy === "automatic_aggregate") {
    const { userId } = await requireActiveBrowserSessionSubject(ctx);
    await requireControlProof(ctx.db, userId, "vrchat_group", integration.vrchatGroupId, "manager");
  }
  await ctx.db.patch(integration._id, { publicationPolicy: "managed_categories", updatedAt: Date.now() });
}

async function validDirectoryReference(
  db: DatabaseReader,
  profileId: Id<"profiles">,
  link: Doc<"profileExternalLinks">,
) {
  const profile = await db.get(profileId);
  const selected = profile && primaryGroupSelection(profile);
  if (
    !profile ||
    !selected ||
    !visibleProfileList(profile, "outboundLinks", profile.outboundLinks ?? [], "profile_page").some(
      (outbound) => parseProfileLinkDestination(outbound)?.key === selected.key,
    )
  )
    return false;
  const reference = await db
    .query("profileLinkDestinationReferences")
    .withIndex("by_key_profile", (q) => q.eq("key", selected.key).eq("profileId", profileId))
    .first();
  if (!reference) return false;
  const destination = await db
    .query("profileLinkDestinations")
    .withIndex("by_key", (q) => q.eq("key", selected.key))
    .unique();
  if (
    destination?.kind !== "vrchat_group" ||
    destination.status !== "resolved" ||
    destination.entityId !== link.assetExternalId
  )
    return false;
  return true;
}

export async function readPublicGroupId(db: DatabaseReader, profileId: Id<"profiles">) {
  const links = await activeGroups(db, profileId);
  if (links.length > 100) return null;
  const primary = links.filter((link) => link.linkRole === "primary");
  if (primary.length) {
    if (primary.length !== 1) return null;
    const link = primary[0]!;
    if (link.provenance === "directory_reference" && !(await validDirectoryReference(db, profileId, link))) return null;
    return link.assetExternalId;
  }
  const integration = await readManagedIntegration(db, profileId);
  if (!integration || integration.state === "disconnected" || integration.state === "disconnecting") return null;
  const priorLinks = await db
    .query("profileExternalLinks")
    .withIndex("by_profileId_assetType_assetExternalId", (q) =>
      q.eq("profileId", profileId).eq("assetType", "vrchat_group").eq("assetExternalId", integration.vrchatGroupId),
    )
    .take(101);
  return priorLinks.length > 100 || priorLinks.some((link) => link.state === "removed")
    ? null
    : integration.vrchatGroupId;
}

type Integration = Doc<"communityVrchatIntegrations">;

export type GroupObservationPolicy =
  | { kind: "hidden" }
  | { kind: "member_metadata"; integration: Integration | null; historyStartAt: number }
  | { kind: "automatic_aggregate"; integration: Integration; historyStartAt: number }
  | {
      kind: "managed";
      integration: Integration;
      communityProfileId: Id<"profiles">;
      categories: ClubVisibility;
      historyStartAt: number;
    };

type Registry = Doc<"vrchatGroupObservationPolicies"> | null;

type PolicyRequest = { vrchatGroupId: string; profileId: Id<"profiles">; now: number };

type PolicyContext = { db: DatabaseReader; input: PolicyRequest; registry: Registry; historyStartAt: number };

const hidden = { kind: "hidden" } as const;

async function observationAssignments(db: DatabaseReader, input: PolicyRequest, registry: Registry) {
  const rows = await db
    .query("communityVrchatIntegrations")
    .withIndex("by_vrchatGroupId", (q) => q.eq("vrchatGroupId", input.vrchatGroupId))
    .take(101);
  // shortcut: fail closed on oversized or conflicting group assignments until operator reconciliation.
  if (rows.length > 100) return null;
  const managed = rows.filter((row) => readCollectionSubject(row).kind === "managed");
  const liveManaged = managed.filter((row) => row.state !== "disconnected");
  if (liveManaged.length > 1) return null;
  const managing = liveManaged[0] ?? managed.sort((a, b) => b.createdAt - a.createdAt || b._id.localeCompare(a._id))[0];
  const canonical = registry?.integrationId ? await db.get(registry.integrationId) : null;
  if (
    canonical?.statisticsAdmission?.revokedAt !== undefined &&
    (readCollectionSubject(canonical).kind !== "managed" || canonical.publicationPolicy !== "managed_categories")
  )
    return null;
  if (registry?.integrationId && (!canonical || canonical.vrchatGroupId !== input.vrchatGroupId)) return null;
  return { canonical, managing };
}

async function managedVisibility(
  { db, registry, historyStartAt }: PolicyContext,
  managing: Integration,
  canonical: Integration | null,
): Promise<GroupObservationPolicy | undefined> {
  if (canonical && canonical._id !== managing._id) return { kind: "hidden" };
  if (["disconnected", "disconnecting", "blocked"].includes(managing.state)) return { kind: "hidden" };
  const subject = readCollectionSubject(managing);
  if (subject.kind !== "managed") return { kind: "hidden" };
  const categories = await readClubVisibility(db, subject.communityProfileId);
  if (
    (managing.enabledFeatures && !managing.enabledFeatures.includes("analytics")) ||
    registry?.decision.kind === "admission_blocked"
  ) {
    return categories.group_size.audience === "public"
      ? { kind: "member_metadata", integration: managing, historyStartAt }
      : { kind: "hidden" };
  }
  if (managing.publicationPolicy !== "automatic_aggregate")
    return {
      kind: "managed",
      integration: managing,
      communityProfileId: subject.communityProfileId,
      categories,
      historyStartAt,
    };
}

async function validAdmission(db: DatabaseReader, integration: Integration, profile: Doc<"profiles">) {
  const grant = integration.statisticsAdmission;
  if (grant) {
    if (
      grant.phase !== "active" ||
      !admissionMatches(integration, grant.authorizedAt, grant.collectorAccountId) ||
      integration.statisticsAdmissionInspection?.admissionAt !== grant.authorizedAt ||
      integration.statisticsAdmissionInspection.membership !== "member" ||
      integration.joinPolicy !== grant.joinPolicy
    )
      return false;
    const selected = profile.primaryGroupReference;
    const destination = selected
      ? await db
          .query("profileLinkDestinations")
          .withIndex("by_key", (q) => q.eq("key", selected.key))
          .unique()
      : null;
    if (
      selected &&
      (destination?.groupMetadata?.visibility !== "public" || destination.groupMetadata.joinPolicy !== grant.joinPolicy)
    )
      return false;
  }
  return true;
}

async function metadataVisibility(
  { db, input, historyStartAt }: PolicyContext,
  integration: Integration | null,
): Promise<GroupObservationPolicy> {
  return (await readClubVisibility(db, input.profileId)).group_size.audience === "public"
    ? { kind: "member_metadata", integration, historyStartAt }
    : { kind: "hidden" };
}

function aggregateEnabled(
  { registry, input }: PolicyContext,
  integration: Integration,
  links: Doc<"profileExternalLinks">[],
) {
  return !(
    !registry ||
    registry.decision.kind !== "enabled" ||
    !links.some((link) => link.linkRole === "primary" && link.assetExternalId === input.vrchatGroupId) ||
    integration.groupVisibility !== "public" ||
    (!integration.statisticsAdmission && integration.joinPolicy !== "free") ||
    !["active", "degraded"].includes(integration.state) ||
    integration.killSwitchEnabled
  );
}

async function automaticVisibility(
  context: PolicyContext,
  integration: Integration,
  profile: Doc<"profiles">,
): Promise<GroupObservationPolicy> {
  const { db, registry, input, historyStartAt } = context;
  if (!(await validAdmission(db, integration, profile))) return hidden;
  const links = await activeGroups(db, input.profileId);
  if (
    readCollectionSubject(integration).kind === "automatic" &&
    registry?.decision.kind === "enabled" &&
    !["active", "degraded"].includes(integration.state)
  ) {
    return metadataVisibility(context, integration);
  }
  if (!aggregateEnabled(context, integration, links)) return hidden;
  return { kind: "automatic_aggregate", integration, historyStartAt };
}

async function publicObservationTarget(db: DatabaseReader, input: PolicyRequest) {
  const profile = await db.get(input.profileId);
  if (
    !profile ||
    profile.profileType !== "community" ||
    !canReadProfile("public", profile) ||
    (await readPublicGroupId(db, input.profileId)) !== input.vrchatGroupId
  )
    return null;
  return profile;
}

export async function resolveGroupObservationPolicy(
  db: DatabaseReader,
  input: { vrchatGroupId: string; profileId: Id<"profiles">; now: number },
): Promise<GroupObservationPolicy> {
  const registry = await groupRegistry(db, input.vrchatGroupId);
  if (registry?.decision.kind === "stopped") return { kind: "hidden" };
  const historyStartAt = registry?.publicHistoryStartAt ?? 0;
  const profile = await publicObservationTarget(db, input);
  if (!profile) return hidden;
  const matched = await observationAssignments(db, input, registry);
  if (!matched) return hidden;
  const { canonical, managing } = matched;
  const context = { db, input, registry, historyStartAt };
  if (managing) {
    const managed = await managedVisibility(context, managing, canonical);
    if (managed) return managed;
  }
  const integration = managing ?? canonical;
  if (integration) return automaticVisibility(context, integration, profile);
  if (registry && registry.decision.kind !== "enabled") return { kind: "hidden" };
  return metadataVisibility(context, null);
}

export async function readLegacyRollupMapping(db: DatabaseReader, communityProfileId?: Id<"profiles">) {
  if (!communityProfileId) return { kind: "missing_mapping" } as const;
  const candidates = await db
    .query("communityVrchatIntegrations")
    .withIndex("by_communityProfileId", (q) => q.eq("communityProfileId", communityProfileId))
    .take(2);
  if (candidates.length > 1) return { kind: "ambiguous_mapping" } as const;
  const integration = candidates[0];
  if (!integration || readCollectionSubject(integration).kind !== "managed")
    return { kind: "missing_mapping" } as const;
  return { kind: "resolved", integration } as const;
}

export async function readIntegrationRollups(
  db: DatabaseReader,
  integration: Doc<"communityVrchatIntegrations">,
  input: {
    grain: Doc<"communityTelemetryRollups">["grain"];
    startAt: number;
    endAt?: number;
    limit: number;
    before?: { at: number; createdAt: number; id: Id<"communityTelemetryRollups"> } | null;
  },
) {
  const startAt = Math.max(input.startAt, integration.telemetryEpochStartedAt ?? integration.createdAt);
  const endAt = Math.min(input.endAt === undefined ? Infinity : input.endAt - 1, input.before?.at ?? Infinity);
  const queries = [
    db
      .query("communityTelemetryRollups")
      .withIndex("by_integrationId_grain_bucketStartAt", (q) =>
        q
          .eq("integrationId", integration._id)
          .eq("grain", input.grain)
          .gte("bucketStartAt", startAt)
          .lte("bucketStartAt", endAt),
      ),
  ];
  const subject = readCollectionSubject(integration);
  const mapping = subject.kind === "managed" ? await readLegacyRollupMapping(db, subject.communityProfileId) : null;
  if (subject.kind === "managed" && mapping?.kind === "resolved" && mapping.integration._id === integration._id) {
    queries.push(
      db
        .query("communityTelemetryRollups")
        .withIndex("by_communityProfileId_integrationId_grain_bucketStartAt", (q) =>
          q
            .eq("communityProfileId", subject.communityProfileId)
            .eq("integrationId", undefined)
            .eq("grain", input.grain)
            .gte("bucketStartAt", startAt)
            .lte("bucketStartAt", endAt),
        ),
    );
  }
  const boundary = input.before;
  const pages = await Promise.all(
    queries.map((query) =>
      (boundary
        ? query.filter((q) =>
            q.or(
              q.lt(q.field("bucketStartAt"), boundary.at),
              q.and(
                q.eq(q.field("bucketStartAt"), boundary.at),
                q.or(
                  q.lt(q.field("_creationTime"), boundary.createdAt),
                  q.and(q.eq(q.field("_creationTime"), boundary.createdAt), q.lt(q.field("_id"), boundary.id)),
                ),
              ),
            ),
          )
        : query
      )
        .order("desc")
        .take(input.limit),
    ),
  );
  return pages
    .flat()
    .sort(
      (a, b) =>
        b.bucketStartAt - a.bucketStartAt ||
        b._creationTime - a._creationTime ||
        (a._id < b._id ? 1 : a._id > b._id ? -1 : 0),
    )
    .slice(0, input.limit);
}
