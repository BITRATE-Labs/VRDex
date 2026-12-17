import { resolveBrowserClubAuthority, resolveClubActor, type ClubActor } from "./_clubAccess";
import { enabledClubFeatures } from "./_clubConnection";
import { clubOperationRequirement } from "./_clubOperationPolicy";
import {
  operationSchedule,
  policyOperation,
  staffOperationPayload,
  type OperationPayload,
  validatePayload,
} from "./_clubOperations";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, type MutationCtx } from "./_generated/server";
import { readCollectionSubject, readManagedIntegration } from "./_groupObservationPolicy";
import {
  batchPayloadKey,
  checkedDependency,
  editPermission,
  effectiveDueAt,
  human,
  patchOperation,
  scheduleTime,
} from "./clubOperations.policy";
import { convexToJson, type ObjectType, v } from "convex/values";

export const enqueue = mutation({
  args: {
    communityProfileId: v.id("profiles"),
    requestId: v.string(),
    payloads: v.array(staffOperationPayload),
    schedule: operationSchedule,
    reviewedDueAt: v.optional(v.number()),
  },
  returns: v.array(v.id("clubOperations")),
  handler: enqueueClubOperations,
});

export async function enqueueClubOperations(ctx: MutationCtx, args: OperationBatch) {
  if (!/^[a-zA-Z0-9_-]{8,100}$/.test(args.requestId) || args.payloads.length < 1 || args.payloads.length > 100)
    throw new Error("Invalid operation batch.");
  const authority = await resolveBrowserClubAuthority(ctx, args.communityProfileId);
  const { actor } = authority;
  for (const payload of args.payloads) human(actor, payload);
  const reused = await previousRequest(ctx, args, actor);
  if (reused) return reused;
  const integration = await readManagedIntegration(ctx.db, args.communityProfileId);
  if (!integration || !["active", "degraded"].includes(integration.state))
    throw new Error("Group connection unavailable.");
  const dependencies = await checkedBatch(ctx, args, integration);
  const now = Date.now();
  const dueAt = await scheduleTime(ctx, actor, args.communityProfileId, args.schedule, now);
  if (args.schedule.kind === "event_relative" && (args.reviewedDueAt !== dueAt || dueAt <= now))
    throw new Error("Refresh to continue.");
  for (const dependency of dependencies.values())
    if (dueAt < (await effectiveDueAt(ctx, dependency)))
      throw new Error("Invitations cannot run before instance creation.");
  return persistBatch(ctx, args, authority, integration, dependencies, dueAt, now);
}

const editArgs = {
  operationId: v.id("clubOperations"),
  expectedRevision: v.number(),
  payload: staffOperationPayload,
  schedule: operationSchedule,
  reviewedDueAt: v.optional(v.number()),
};
export const edit = mutation({
  args: editArgs,
  returns: v.null(),
  handler: async (ctx, args) => {
    const { job, actor, adminModeActivationId } = await editableOperation(ctx, args);
    const integration = await ctx.db.get(job.integrationId);
    if (
      !integration ||
      !["active", "degraded"].includes(integration.state) ||
      job.epochStartedAt !== (integration.telemetryEpochStartedAt ?? integration.createdAt)
    )
      throw new Error("Connection unavailable.");
    validatePayload(args.payload, integration.vrchatGroupId);
    await assertUniqueTarget(ctx, job, args.payload);
    const dependency = await checkedDependency(ctx, integration, args.payload, args.schedule.eventId);
    assertUnchangedCreation(job, args.payload);
    const now = Date.now();
    const dueAt = await scheduleTime(ctx, actor, job.communityProfileId, args.schedule, now);
    if (args.schedule.kind === "event_relative" && args.reviewedDueAt !== dueAt)
      throw new Error("Refresh to continue.");
    if (args.schedule.kind === "event_relative" && dueAt <= now) throw new Error("Invalid execution time.");
    if (dependency && dueAt < (await effectiveDueAt(ctx, dependency)))
      throw new Error("Invitations cannot run before instance creation.");
    await ctx.db.insert("clubOperationRevisions", {
      operationId: job._id,
      revision: job.revision,
      actor: job.actor,
      payload: job.payload,
      schedule: job.schedule,
      dueAt: job.dueAt,
      createdAt: now,
    });
    await patchOperation(ctx, job._id, {
      payload: args.payload,
      schedule: args.schedule,
      eventId: args.schedule.eventId ?? dependency?.eventId,
      dependencyId: dependency?._id,
      dependencyRevision: job.dependencyRevision,
      dueAt,
      readyAt: dueAt,
      retryAt: undefined,
      preflightAttempts: undefined,
      actor: actor.subject!,
      adminModeActivationId,
      revision: job.revision + 1,
      updatedAt: now,
    });
    readCollectionSubject(integration);
    await ctx.db.patch(integration._id, {
      nextPollAt: Math.min(integration.nextPollAt ?? dueAt, dueAt),
    });
    return null;
  },
});

export const cancel = mutation({
  args: { operationId: v.id("clubOperations"), expectedRevision: v.number() },
  returns: v.null(),
  handler: cancelClubOperation,
});

export async function cancelClubOperation(
  ctx: MutationCtx,
  args: { operationId: Id<"clubOperations">; expectedRevision: number },
) {
  const job = await ctx.db.get(args.operationId);
  if (!job) throw new Error("Action not found.");
  const actor = await resolveClubActor(ctx, job.communityProfileId);
  return cancelLoadedClubOperation(ctx, job, actor, job.communityProfileId, args.expectedRevision);
}

export async function cancelLoadedClubOperation(
  ctx: MutationCtx,
  job: Doc<"clubOperations">,
  actor: ClubActor,
  expectedCommunityProfileId: Id<"profiles">,
  expectedRevision?: number,
) {
  if (job.communityProfileId !== expectedCommunityProfileId) throw new Error("Action not found.");
  editPermission(actor, job);
  if (expectedRevision !== undefined && expectedRevision !== job.revision) throw new Error("Refresh to continue.");
  if (job.state === "cancelled") return null;
  if (job.state !== "pending" && job.state !== "claimed") throw new Error("Action has already been submitted.");
  await patchOperation(ctx, job._id, {
    state: "cancelled",
    code: "cancelled_by_staff",
    completedAt: Date.now(),
    updatedAt: Date.now(),
  });
  return null;
}

type OperationBatch = {
  communityProfileId: Id<"profiles">;
  requestId: string;
  payloads: OperationPayload[];
  schedule: Doc<"clubOperations">["schedule"];
  reviewedDueAt?: number;
};
async function previousRequest(ctx: MutationCtx, args: OperationBatch, actor: ClubActor) {
  const prior = await ctx.db
    .query("clubOperations")
    .withIndex("by_community_requestId", (q) =>
      q.eq("communityProfileId", args.communityProfileId).eq("requestId", args.requestId),
    )
    .take(101);
  if (prior.length) {
    if (
      prior[0].createdBy.tokenIdentifier !== actor.subject!.tokenIdentifier ||
      JSON.stringify(convexToJson(prior.map((j) => j.payload))) !== JSON.stringify(convexToJson(args.payloads)) ||
      JSON.stringify(convexToJson(prior[0].schedule)) !== JSON.stringify(convexToJson(args.schedule))
    )
      throw new Error("Request ID already used.");
    return prior.map((j) => j._id);
  }
  return null;
}
async function checkedBatch(ctx: MutationCtx, args: OperationBatch, integration: Doc<"communityVrchatIntegrations">) {
  const bulk = new Set([
    "invite_member",
    "invite_to_instance",
    "invite_to_created_instance",
    "approve_request",
    "reject_request",
    "assign_role",
    "remove_role",
  ]);
  if (args.payloads.length > 1 && args.payloads.some((p) => !bulk.has(p.kind) || p.kind !== args.payloads[0].kind))
    throw new Error("These actions require individual confirmation.");
  const unique = new Set<string>();
  const dependencies = new Map<Id<"clubOperations">, Doc<"clubOperations">>();
  for (const payload of args.payloads) {
    validatePayload(payload, integration.vrchatGroupId);
    const dependency = await checkedDependency(ctx, integration, payload, args.schedule.eventId);
    if (dependency) dependencies.set(dependency._id, dependency);
    const key = batchPayloadKey(payload);
    if (unique.has(key)) throw new Error("Duplicate recipient.");
    unique.add(key);
    if (
      !enabledClubFeatures(integration).includes(clubOperationRequirement(policyOperation(payload, "unknown")).feature)
    )
      throw new Error("Feature disabled.");
  }
  return dependencies;
}
async function assertUniqueTarget(ctx: MutationCtx, job: Doc<"clubOperations">, payload: OperationPayload) {
  if ("targetUserId" in payload) {
    const payloadKey = batchPayloadKey(payload);
    const siblings = await ctx.db
      .query("clubOperations")
      .withIndex("by_community_requestId", (q) =>
        q.eq("communityProfileId", job.communityProfileId).eq("requestId", job.requestId),
      )
      .take(101);
    if (
      siblings.some(
        (sibling) =>
          sibling._id !== job._id && sibling.batchId === job.batchId && batchPayloadKey(sibling.payload) === payloadKey,
      )
    )
      throw new Error("Duplicate recipient.");
  }
}
function assertUnchangedCreation(job: Doc<"clubOperations">, payload: OperationPayload) {
  // Generic edits do not review a destination. Keep the original contract;
  // changed or legacy dependencies require cancellation and a fresh invitation.
  if (
    payload.kind === "invite_to_created_instance" &&
    job.payload.kind === "invite_to_created_instance" &&
    (payload.creationOperationId !== job.payload.creationOperationId ||
      payload.creationRevision !== job.payload.creationRevision ||
      job.payload.creationRevision === undefined ||
      job.dependencyRevision !== job.payload.creationRevision)
  )
    throw new Error("Instance creation is unavailable.");
}

async function editableOperation(ctx: MutationCtx, args: ObjectType<typeof editArgs>) {
  const job = await ctx.db.get(args.operationId);
  if (!job || job.state !== "pending") throw new Error("Action is no longer pending.");
  if (args.payload.kind !== job.payload.kind) throw new Error("Changing the action type requires a new action.");
  const { actor, adminModeActivationId } = await resolveBrowserClubAuthority(ctx, job.communityProfileId);
  editPermission(actor, job);
  if (args.expectedRevision !== job.revision) throw new Error("Refresh to continue.");
  human(actor, args.payload);
  return { job, actor, adminModeActivationId };
}
async function persistBatch(
  ctx: MutationCtx,
  args: OperationBatch,
  { actor, adminModeActivationId }: Awaited<ReturnType<typeof resolveBrowserClubAuthority>>,
  integration: Doc<"communityVrchatIntegrations">,
  dependencies: Awaited<ReturnType<typeof checkedBatch>>,
  dueAt: number,
  now: number,
) {
  const ids: Id<"clubOperations">[] = [];
  for (const payload of args.payloads) {
    const eventId =
      args.schedule.eventId ??
      (payload.kind === "invite_to_created_instance"
        ? dependencies.get(payload.creationOperationId)?.eventId
        : undefined);
    ids.push(
      await ctx.db.insert("clubOperations", {
        communityProfileId: args.communityProfileId,
        integrationId: integration._id,
        epochStartedAt: integration.telemetryEpochStartedAt ?? integration.createdAt,
        requestId: args.requestId,
        batchId: args.requestId,
        payload,
        ...(payload.kind === "invite_to_created_instance"
          ? {
              dependencyId: payload.creationOperationId,
              dependencyRevision: payload.creationRevision,
            }
          : {}),
        schedule: args.schedule,
        ...(eventId ? { eventId } : {}),
        dueAt,
        readyAt: dueAt,
        actor: actor.subject!,
        adminModeActivationId,
        createdBy: actor.subject!,
        revision: 1,
        state: "pending",
        createdAt: now,
        updatedAt: now,
      }),
    );
  }
  readCollectionSubject(integration);
  await ctx.db.patch(integration._id, {
    nextPollAt: Math.min(integration.nextPollAt ?? dueAt, dueAt),
  });
  return ids;
}
