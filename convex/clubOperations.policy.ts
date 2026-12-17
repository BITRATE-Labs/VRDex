import { activeLease, resolveWorker, type Worker } from "./clubOperations.binding";
import { requireClubPermission, type ClubActor } from "./_clubAccess";
import { recordClubOperationFailure } from "./_clubNotifications";
import { clubOperationRequirement } from "./_clubOperationPolicy";
import {
  LATE_GRACE_MS,
  operationResult,
  policyOperation,
  type OperationPayload,
  validatePayload,
} from "./_clubOperations";
import { assertAutomaticOperationAllowed } from "./_communityTelemetry";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { readCollectionSubject } from "./_groupObservationPolicy";
import { vrchatCalendarEnabled } from "./eventSyncKinds/vrchatCalendar";
import { type Infer, v } from "convex/values";

export async function patchOperation(
  ctx: MutationCtx,
  id: Id<"clubOperations">,
  patch: Partial<Doc<"clubOperations">>,
) {
  await ctx.db.patch(id, patch);
  await recordClubOperationFailure(ctx, id);
}

export const worker = {
  epochStartedAt: v.number(),
  collectorAccountId: v.id("collectorAccounts"),
  workerKeyHash: v.string(),
  workerId: v.string(),
  fencingToken: v.number(),
  integrationId: v.id("communityVrchatIntegrations"),
};

export async function binding(ctx: MutationCtx, args: Worker) {
  const now = Date.now();
  const resolved = await resolveWorker(ctx, args);
  if (!resolved) return null;
  const { integration } = resolved;
  assertAutomaticOperationAllowed({
    collectionMode: readCollectionSubject(integration).kind,
    operation: "club_operation",
  });
  const lease = await activeLease(ctx, args, resolved, now);
  return lease ? { ...resolved, lease } : null;
}

export function human(actor: ClubActor, payload: OperationPayload) {
  requireClubPermission(actor, clubOperationRequirement(policyOperation(payload, "unknown")).permission);
  if (!actor.subject) throw new Error("Sign in required.");
  return actor.subject;
}

export function editPermission(actor: ClubActor, job: Doc<"clubOperations">) {
  human(actor, job.payload);
  if (actor.kind !== "owner" && actor.subject?.tokenIdentifier !== job.actor.tokenIdentifier)
    requireClubPermission(actor, "manage_scheduled_actions");
}

export function canManageClubOperation(actor: ClubActor, job: Doc<"clubOperations">) {
  try {
    editPermission(actor, job);
    return true;
  } catch {
    return false;
  }
}

export async function effectiveDueAt(ctx: MutationCtx, job: Doc<"clubOperations">) {
  if (job.schedule.kind !== "event_relative" || (job.state !== "pending" && job.state !== "claimed")) return job.dueAt;
  const event = await ctx.db.get(job.schedule.eventId);
  return event?.startAt !== undefined && event.scheduleKind !== "date_only"
    ? event.startAt + job.schedule.offsetMs
    : job.dueAt;
}

export async function dependencyTimingChanged(ctx: MutationCtx, job: Doc<"clubOperations">) {
  if (job.payload.kind !== "invite_to_created_instance") return false;
  const dependency = await ctx.db.get(job.payload.creationOperationId);
  return !!dependency && (await effectiveDueAt(ctx, dependency)) > (await effectiveDueAt(ctx, job));
}

export async function scheduleTime(
  ctx: MutationCtx,
  actor: ClubActor,
  communityProfileId: Id<"profiles">,
  schedule: Doc<"clubOperations">["schedule"],
  now: number,
) {
  const event = await scheduledEvent(ctx, actor, communityProfileId, schedule);
  const dueAt =
    schedule.kind === "fixed"
      ? schedule.dueAt
      : schedule.kind === "immediate"
        ? now
        : event!.startAt! + schedule.offsetMs;
  if (!Number.isSafeInteger(dueAt) || dueAt < now - LATE_GRACE_MS || dueAt > now + 366 * 86400_000)
    throw new Error("Invalid execution time.");
  return dueAt;
}

export function batchPayloadKey(payload: OperationPayload) {
  return JSON.stringify(
    Object.entries(payload)
      .map(([key, value]) => [key, key === "targetUserId" || key === "roleId" ? String(value).toLowerCase() : value])
      .sort(([left], [right]) => String(left).localeCompare(String(right))),
  );
}

export async function checkedDependency(
  ctx: MutationCtx,
  integration: Doc<"communityVrchatIntegrations">,
  payload: OperationPayload,
  eventId?: Id<"events">,
) {
  if (payload.kind !== "invite_to_created_instance") return null;
  const dependency = await ctx.db.get(payload.creationOperationId);
  if (
    !dependency ||
    dependency.integrationId !== integration._id ||
    dependency.epochStartedAt !== (integration.telemetryEpochStartedAt ?? integration.createdAt) ||
    dependency.payload.kind !== "create_instance" ||
    payload.creationRevision === undefined ||
    payload.creationRevision !== dependency.revision ||
    ["rejected", "indeterminate", "cancelled", "missed"].includes(dependency.state)
  )
    throw new Error("Instance creation is unavailable.");
  if (eventId && dependency.eventId && eventId !== dependency.eventId)
    throw new Error("Instance creation belongs to another event.");
  return dependency;
}

export async function resolvedOperation(
  ctx: MutationCtx,
  job: Doc<"clubOperations">,
  integration: Doc<"communityVrchatIntegrations">,
): Promise<{ status: "ready"; payload: OperationPayload } | { status: "pending" | "rejected"; code: string }> {
  // Claim and authorize both pass here, so Disconnect, pause, Off, and the kind flag stop a queued connector write.
  if (job.connectorSync) {
    const connector = await ctx.db.get(job.connectorSync.connectorId);
    if (connector?.state !== "active" || connector.direction === "off" || !vrchatCalendarEnabled())
      return { status: "rejected", code: "connector_inactive" };
  }
  if (job.payload.kind !== "invite_to_created_instance") return { status: "ready", payload: job.payload };
  const dependency = await ctx.db.get(job.payload.creationOperationId);
  if (!dependency || dependency.payload.kind !== "create_instance" || !matchesCreation(job, job.payload, dependency))
    return { status: "rejected", code: "dependency_unavailable" };
  if (!(await dependencyEventAvailable(ctx, job, dependency))) return { status: "rejected", code: "event_cancelled" };
  if (["pending", "claimed", "submitted"].includes(dependency.state))
    return { status: "pending", code: "awaiting_instance_creation" };
  if (dependency.state !== "succeeded") return { status: "rejected", code: "instance_creation_failed" };
  return resolveDestination(job.payload, dependency.payload.worldId, dependency.result, integration);
}

const CALENDAR_EVENT_ID = /^cal_[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$/;

export function calendarResultValid(kind: OperationPayload["kind"], result: Infer<typeof operationResult>) {
  if (
    result.calendarEventId !== undefined &&
    ((kind !== "create_calendar_event" && kind !== "update_calendar_event") ||
      !CALENDAR_EVENT_ID.test(result.calendarEventId))
  )
    return false;
  if (
    result.calendarArtworkUploaded !== undefined &&
    kind !== "create_calendar_event" &&
    kind !== "update_calendar_event"
  )
    return false;
  if (
    (result.calendarEvents !== undefined || result.calendarEventsTruncated !== undefined) &&
    kind !== "list_calendar_events"
  )
    return false;
  const items = result.calendarEvents ?? [];
  return (
    items.length <= 200 &&
    items.every((item) => CALENDAR_EVENT_ID.test(item.id)) &&
    new TextEncoder().encode(JSON.stringify(result)).length <= 500_000
  );
}

type Job = Doc<"clubOperations">;
type Invite = Extract<OperationPayload, { kind: "invite_to_created_instance" }>;

async function scheduledEvent(
  ctx: MutationCtx,
  actor: ClubActor,
  communityProfileId: Id<"profiles">,
  schedule: Job["schedule"],
) {
  assertEventOffset(schedule);
  const event = schedule.eventId ? await ctx.db.get(schedule.eventId) : null;
  if (
    schedule.eventId &&
    (!event ||
      event.communityProfileId !== communityProfileId ||
      event.eventStatus === "cancelled" ||
      (event.publicationState !== "published" &&
        actor.kind !== "owner" &&
        !actor.permissions.includes("manage_events")))
  )
    throw new Error("Event unavailable for this club.");
  if (schedule.kind === "event_relative" && (event?.startAt === undefined || event.scheduleKind === "date_only"))
    throw new Error("Invalid execution time.");
  return event;
}
function matchesCreation(job: Job, payload: Invite, dependency: Job) {
  if (
    dependency.integrationId !== job.integrationId ||
    dependency.epochStartedAt !== job.epochStartedAt ||
    payload.creationRevision === undefined ||
    payload.creationRevision !== job.dependencyRevision ||
    job.dependencyRevision === undefined ||
    dependency.revision !== job.dependencyRevision
  )
    return false;
  // Event association is part of the reviewed dependency. A later creation edit
  // must not silently move invitations to another event or detach cancellation.
  if (dependency.eventId && dependency.eventId !== job.eventId) return false;
  if (job.eventId && !job.schedule.eventId && dependency.eventId !== job.eventId) return false;
  return true;
}
async function dependencyEventAvailable(ctx: MutationCtx, job: Job, dependency: Job) {
  if (!dependency.eventId) return true;
  const event = await ctx.db.get(dependency.eventId);
  return !!event && event.communityProfileId === job.communityProfileId && event.eventStatus !== "cancelled";
}
function resolveDestination(
  invite: Invite,
  worldId: string,
  result: Job["result"],
  integration: Doc<"communityVrchatIntegrations">,
): Awaited<ReturnType<typeof resolvedOperation>> {
  if (!result?.worldId || !result.instanceId || result.worldId !== worldId)
    return { status: "rejected", code: "dependency_destination_unavailable" };
  const payload: OperationPayload = {
    kind: "invite_to_instance",
    targetUserId: invite.targetUserId,
    worldId: result.worldId,
    instanceId: result.instanceId,
  };
  try {
    validatePayload(payload, integration.vrchatGroupId);
  } catch {
    return { status: "rejected", code: "dependency_destination_unavailable" };
  }
  return { status: "ready", payload };
}

export async function currentSchedule(ctx: MutationCtx, job: Job) {
  const event = job.eventId ? await ctx.db.get(job.eventId) : null;
  if (
    job.eventId &&
    (!event || event.communityProfileId !== job.communityProfileId || event.eventStatus === "cancelled")
  )
    return { cancelled: true as const, code: event ? ("event_cancelled" as const) : ("event_deleted" as const) };
  if (job.schedule.kind !== "event_relative" || !event) return { cancelled: false as const, dueAt: job.dueAt };
  if (event.startAt === undefined || event.scheduleKind === "date_only")
    return { cancelled: true as const, code: "event_time_tba" as const };
  return { cancelled: false as const, dueAt: event.startAt + job.schedule.offsetMs };
}

export function claimOwnedBy(
  job: Job,
  args: Worker & { nonce: string },
): job is Job & { claim: NonNullable<Job["claim"]> } {
  return (
    job.claim?.nonce === args.nonce &&
    job.claim.workerId === args.workerId &&
    job.claim.collectorAccountId === args.collectorAccountId &&
    job.claim.fencingToken === args.fencingToken
  );
}

function assertEventOffset(schedule: Job["schedule"]) {
  if (
    schedule.kind === "event_relative" &&
    (!Number.isSafeInteger(schedule.offsetMs) || Math.abs(schedule.offsetMs) > 365 * 86400_000)
  )
    throw new Error("Invalid event offset.");
}
