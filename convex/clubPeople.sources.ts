import { canReadCategory, readClubVisibility, requireClubPermission, type ClubActor } from "./_clubAccess";
import { enabledClubFeatures } from "./_clubConnection";
import { normalizeRecipients } from "./_clubInvitations";
import { clubOperationRequirement } from "./_clubOperationPolicy";
import { policyOperation } from "./_clubOperations";
import { PEOPLE_DAY_MS, type PeopleReferenceSource, type PeopleSource, validPersonName } from "./_clubPeople";
import { readRequirement } from "./_clubProviderReads";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { readManagedIntegration } from "./_groupObservationPolicy";
import { normalizeVrchatTargetId } from "./_vrchatIdentity";

export type Ctx = QueryCtx | MutationCtx;

export type Integration = Doc<"communityVrchatIntegrations">;

export type Subject = NonNullable<ClubActor["subject"]>;

export type Target = {
  userId: string;
  source: PeopleReferenceSource;
  expiresAt: number;
  canLookup: boolean;
  displayName?: string;
  observedAt?: number;
};

export const epoch = (integration: Integration) => integration.telemetryEpochStartedAt ?? integration.createdAt;

const pendingOperation = (operation: Doc<"clubOperations">) =>
  ["pending", "claimed", "submitted"].includes(operation.state);

// Leave room for hourly person checks, truncated-reference pruning and the ten-minute cron within one day.
export const referenceCheckAt = (source: PeopleReferenceSource, expiresAt: number, now: number) =>
  Math.min(expiresAt, now + (source.kind === "audit" ? 12 : 1) * 60 * 60_000);

// Legacy viewer references have no last-view timestamp; conservatively bound them from creation.
export const referenceExpiresAt = (ref: Doc<"clubPeopleReferences">) =>
  ref.source.kind === "audit" && ref.subject && ref.expiresAt === Number.MAX_SAFE_INTEGER
    ? ref._creationTime + 30 * PEOPLE_DAY_MS
    : ref.expiresAt;

export async function scope(
  ctx: Ctx,
  communityProfileId: Id<"profiles">,
  integrationId?: Id<"communityVrchatIntegrations">,
  epochStartedAt?: number,
) {
  const integration = await readManagedIntegration(ctx.db, communityProfileId);
  if (
    !integration ||
    !["active", "degraded"].includes(integration.state) ||
    integration.killSwitchEnabled ||
    (integrationId !== undefined && integration._id !== integrationId) ||
    (epochStartedAt !== undefined && epoch(integration) !== epochStartedAt) ||
    !integration.assignedCollectorAccountId
  )
    throw new Error("People view unavailable.");
  return integration;
}

async function historyAccess(ctx: Ctx, actor: ClubActor, integration: Integration) {
  if (
    actor.kind === "none" ||
    !canReadCategory(
      actor,
      await readClubVisibility(ctx.db, integration.communityProfileId!),
      "individual_membership_history",
    ) ||
    !enabledClubFeatures(integration).includes("analytics") ||
    integration.namedMembershipCollectionEnabled === false
  )
    throw new Error("History unavailable.");
}

function requireFeature(
  integration: Integration,
  feature: "instances" | "membership_management" | "analytics" | "posts" | "calendar",
) {
  if (!enabledClubFeatures(integration).includes(feature)) throw new Error("Feature unavailable.");
}

type ReviewSource = Extract<PeopleSource, { kind: "invitation_review" }>;

function requireInvitationDestination(
  integration: Integration,
  destination: Extract<ReviewSource["destination"], { kind: "instance" }>,
) {
  const { worldId, instanceId } = destination;
  const groups = [...instanceId.matchAll(/~group\(([^)]+)\)/g)];
  if (
    !/^wrld_[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i.test(worldId) ||
    instanceId.length > 1000 ||
    /[\s:/?#\\%]/u.test(instanceId) ||
    groups.length !== 1 ||
    groups[0][1] !== integration.vrchatGroupId
  )
    throw new Error("Invitation destination unavailable.");
}

async function reviewAccess(
  ctx: Ctx,
  actor: ClubActor,
  integration: Integration,
  source: Extract<PeopleSource, { kind: "invitation_review" }>,
) {
  requireClubPermission(actor, source.destination.kind === "group" ? "invite_group_members" : "manage_instances");
  requireFeature(integration, source.destination.kind === "group" ? "membership_management" : "instances");
  if (source.destination.kind === "instance") {
    requireInvitationDestination(integration, source.destination);
  } else if (source.destination.kind === "scheduled_instance") {
    const operation = await ctx.db.get(source.destination.creationOperationId);
    if (
      !operation ||
      operation.integrationId !== integration._id ||
      operation.epochStartedAt !== epoch(integration) ||
      operation.communityProfileId !== integration.communityProfileId ||
      operation.payload.kind !== "create_instance" ||
      operation.revision !== source.destination.creationRevision ||
      !["pending", "claimed", "submitted", "succeeded"].includes(operation.state)
    )
      throw new Error("Invitation destination unavailable.");
  }
}

function targets(
  ids: { id?: string; name?: string }[],
  source: PeopleReferenceSource,
  expiresAt: number,
  canLookup = true,
  observedAt?: number,
): Target[] {
  return ids.flatMap(({ id, name }) => {
    const userId = id && normalizeVrchatTargetId(id, "vrchat_user");
    return userId
      ? [
          {
            userId,
            source,
            expiresAt,
            canLookup,
            ...(validPersonName(name) ? { displayName: name } : {}),
            ...(observedAt !== undefined ? { observedAt } : {}),
          },
        ]
      : [];
  });
}

type Reference<K extends PeopleReferenceSource["kind"]> = Extract<PeopleReferenceSource, { kind: K }>;

async function auditTargets(ctx: Ctx, integration: Integration, actor: ClubActor | null, source: Reference<"audit">) {
  if (actor) await historyAccess(ctx, actor, integration);
  requireFeature(integration, "analytics");
  if (integration.namedMembershipCollectionEnabled === false) throw new Error("History unavailable.");
  const event = await ctx.db.get(source.eventId);
  if (!event?.verified || event.integrationId !== integration._id || event.epochStartedAt !== epoch(integration))
    throw new Error("Event unavailable.");
  const supplemental = await ctx.db
    .query("communityMembershipEvidence")
    .withIndex("by_audit", (q) =>
      q.eq("integrationId", integration._id).eq("epochStartedAt", epoch(integration)).eq("auditId", event.auditId),
    )
    .unique();
  return targets(
    [
      { id: event.targetUserId, name: event.targetDisplayName },
      {
        id: event.actorUserId ?? supplemental?.actorUserId,
        name: event.actorDisplayName ?? supplemental?.actorDisplayName,
      },
    ],
    source,
    Number.MAX_SAFE_INTEGER,
    true,
    event.occurredAt,
  );
}

async function reviewTargets(
  ctx: Ctx,
  integration: Integration,
  actor: ClubActor | null,
  source: Reference<"review">,
  now: number,
) {
  const view = await ctx.db.get(source.viewId);
  if (
    !actor ||
    !view ||
    view.expiresAt <= now ||
    view.integrationId !== integration._id ||
    view.epochStartedAt !== epoch(integration) ||
    view.subject.tokenIdentifier !== actor.subject?.tokenIdentifier ||
    view.source.kind !== "invitation_review"
  )
    throw new Error("Review expired.");
  await reviewAccess(ctx, actor, integration, view.source);
  return targets(
    view.source.targetUserIds.map((id) => ({ id })),
    source,
    view.expiresAt,
  );
}

async function requireReviewedRecipient(
  ctx: Ctx,
  integration: Integration,
  operation: Doc<"clubOperations">,
  source: Reference<"operation">,
) {
  if (source.batchId) {
    const batch = await ctx.db.get(source.batchId);
    const index = batch?.operationIds.indexOf(operation._id) ?? -1;
    if (
      !batch ||
      batch.communityProfileId !== integration.communityProfileId ||
      index < 0 ||
      batch.recipients[index] !== source.reviewedUserId
    )
      throw new Error("Batch unavailable.");
  } else if (source.reviewedUserId !== undefined) throw new Error("Invalid reviewed recipient.");
}

async function operationTargets(
  ctx: Ctx,
  integration: Integration,
  actor: ClubActor | null,
  source: Reference<"operation">,
  now: number,
) {
  const operation = await ctx.db.get(source.operationId);
  if (
    !actor ||
    !operation ||
    operation.communityProfileId !== integration.communityProfileId ||
    operation.integrationId !== integration._id ||
    operation.epochStartedAt !== epoch(integration)
  )
    throw new Error("Operation unavailable.");
  const requirement = clubOperationRequirement(policyOperation(operation.payload, "unknown"));
  requireClubPermission(actor, requirement.permission);
  requireFeature(integration, requirement.feature);
  const expiresAt = pendingOperation(operation)
    ? Number.MAX_SAFE_INTEGER
    : (operation.completedAt ?? operation.updatedAt) + 30 * PEOPLE_DAY_MS;
  if (expiresAt <= now) throw new Error("Operation reference expired.");
  await requireReviewedRecipient(ctx, integration, operation, source);
  return targets(
    [
      { id: "targetUserId" in operation.payload ? operation.payload.targetUserId : undefined },
      { id: source.reviewedUserId },
    ],
    source,
    expiresAt,
    operation.state !== "cancelled",
  );
}

async function memberRead(
  ctx: Ctx,
  integration: Integration,
  actor: ClubActor | null,
  source: Reference<"read">,
  now: number,
) {
  const read = await ctx.db.get(source.requestId);
  if (
    !actor ||
    !read ||
    read.communityProfileId !== integration.communityProfileId ||
    read.subject.tokenIdentifier !== actor.subject?.tokenIdentifier ||
    read.integrationId !== integration._id ||
    read.epochStartedAt !== epoch(integration) ||
    read.expiresAt <= now ||
    read.state !== "succeeded" ||
    !read.result ||
    !["members", "search", "member", "requests", "invites", "bans"].includes(read.params.kind) ||
    read.result.items.length > 100 ||
    read.result.observedAt > now
  )
    throw new Error("Member read unavailable.");
  return { read, actor, result: read.result };
}

async function readTargets(
  ctx: Ctx,
  integration: Integration,
  actor: ClubActor | null,
  source: Reference<"read">,
  now: number,
) {
  const { read, actor: reader, result } = await memberRead(ctx, integration, actor, source, now);
  const requirement = readRequirement(read.params.kind);
  requireClubPermission(reader, requirement.permission);
  requireFeature(integration, requirement.feature);
  const account = await ctx.db.get(integration.assignedCollectorAccountId!);
  if (!account || account._id !== read.collectorAccountId || account.credentialGeneration !== read.credentialGeneration)
    throw new Error("Member read expired.");
  return targets(
    result.items.map((item) => ({ id: item.userId ?? item.id, name: item.displayName })),
    source,
    Math.min(read.expiresAt, result.observedAt + PEOPLE_DAY_MS),
    true,
    result.observedAt,
  );
}

export async function sourceTargets(
  ctx: Ctx,
  integration: Integration,
  actor: ClubActor | null,
  source: PeopleReferenceSource,
  now: number,
): Promise<Target[]> {
  switch (source.kind) {
    case "audit":
      return auditTargets(ctx, integration, actor, source);
    case "review":
      return reviewTargets(ctx, integration, actor, source, now);
    case "operation":
      return operationTargets(ctx, integration, actor, source, now);
    case "read":
      return readTargets(ctx, integration, actor, source, now);
  }
}

async function activityReferences(
  ctx: Ctx,
  integration: Integration,
  source: Extract<PeopleSource, { kind: "activity" }>,
) {
  const refs: PeopleReferenceSource[] = [];
  if (!source.auditIds.length || source.auditIds.length > 25 || source.auditIds.some((id) => !id || id.length > 200))
    throw new Error("Invalid activity page.");
  for (const auditId of new Set(source.auditIds)) {
    const event = await ctx.db
      .query("communityMembershipEvents")
      .withIndex("by_audit", (q) =>
        q.eq("integrationId", integration._id).eq("epochStartedAt", epoch(integration)).eq("auditId", auditId),
      )
      .unique();
    if (!event) throw new Error("Event unavailable.");
    refs.push({ kind: "audit", eventId: event._id });
  }
  return refs;
}

export async function viewTargets(
  ctx: Ctx,
  integration: Integration,
  actor: ClubActor,
  source: PeopleSource,
  viewId?: Id<"clubPeopleViews">,
): Promise<Target[]> {
  const now = Date.now();
  const refs: PeopleReferenceSource[] = [];
  switch (source.kind) {
    case "activity":
      refs.push(...(await activityReferences(ctx, integration, source)));
      break;
    case "invitation_review":
      await reviewAccess(ctx, actor, integration, source);
      normalizeRecipients(source.targetUserIds);
      if (!viewId) return [];
      refs.push({ kind: "review", viewId });
      break;
    case "invitation_batch": {
      const batch = await ctx.db.get(source.batchId);
      if (
        !batch ||
        batch.communityProfileId !== integration.communityProfileId ||
        batch.operationIds.length > 100 ||
        batch.operationIds.length !== batch.recipients.length
      )
        throw new Error("Batch unavailable.");
      for (let i = 0; i < batch.operationIds.length; i++)
        refs.push({
          kind: "operation",
          operationId: batch.operationIds[i],
          batchId: batch._id,
          reviewedUserId: batch.recipients[i],
        });
      break;
    }
    case "scheduled_operations":
      if (!source.operationIds.length || source.operationIds.length > 25) throw new Error("Invalid operation page.");
      refs.push(...source.operationIds.map((operationId) => ({ kind: "operation" as const, operationId })));
      break;
    case "provider_read":
      refs.push({ kind: "read", requestId: source.requestId });
      break;
  }
  return (
    await Promise.all(
      refs.map(async (ref) => {
        if (ref.kind !== "operation") return sourceTargets(ctx, integration, actor, ref, now);
        try {
          return await sourceTargets(ctx, integration, actor, ref, now);
        } catch {
          return [];
        } // A denied stored operation cannot authorize names or hide allowed neighbors.
      }),
    )
  ).flat();
}
