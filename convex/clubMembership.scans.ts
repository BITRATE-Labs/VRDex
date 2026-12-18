import { DAY_MS, checkedMembershipRange, mergeCoverage } from "./_clubMembership";
import { validUserId } from "./_clubMembershipRecovery";
import { assertAutomaticOperationAllowed } from "./_communityTelemetry";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, type MutationCtx, type QueryCtx } from "./_generated/server";
import { readCollectionSubject } from "./_groupObservationPolicy";
import { admitVerifiedAudit } from "./clubPeople.admission";
import { type Infer, type ObjectType, v } from "convex/values";
import { collectorContext } from "./communityTelemetry.collectors";

export const event = v.object({
  auditId: v.string(),
  eventType: v.string(),
  occurredAt: v.number(),
  targetUserId: v.optional(v.string()),
  targetDisplayName: v.optional(v.string()),
  actorUserId: v.optional(v.string()),
  actorDisplayName: v.optional(v.string()),
  roleId: v.optional(v.string()),
  roleName: v.optional(v.string()),
});

export const scope = {
  integrationId: v.id("communityVrchatIntegrations"),
  epochStartedAt: v.number(),
  groupId: v.string(),
};

export const workerScope = {
  collectorAccountId: v.id("collectorAccounts"),
  workerKeyHash: v.string(),
  workerId: v.string(),
  fencingToken: v.number(),
};

type WorkerScope = ObjectType<typeof workerScope>;

export async function authorizeWorker(ctx: MutationCtx, args: WorkerScope & ObjectType<typeof scope>) {
  const integration = await active(ctx, args);
  const { account, fleet } = await collectorContext(ctx.db, args.collectorAccountId);
  const lease = await ctx.db
    .query("collectorAccountLeases")
    .withIndex("by_integrationId_state", (q) => q.eq("integrationId", args.integrationId).eq("state", "active"))
    .unique();
  if (
    !account ||
    account.state !== "ready" ||
    account.killSwitchEnabled ||
    fleet?.killSwitchEnabled ||
    account.workerKeyHash !== args.workerKeyHash ||
    integration.assignedCollectorAccountId !== account._id ||
    !lease ||
    lease.collectorAccountId !== account._id ||
    lease.workerId !== args.workerId ||
    lease.fencingToken !== args.fencingToken ||
    lease.expiresAt <= Date.now()
  )
    throw new Error("Unauthorized membership worker lease.");
}

const scanResult = v.object({
  scanId: v.id("communityMembershipScans"),
  startAt: v.number(),
  endAt: v.number(),
  nextPage: v.number(),
  nextOffset: v.number(),
  phase: v.union(v.literal("collect"), v.literal("verify"), v.literal("finalize")),
  complete: v.boolean(),
});

function projectScan(scan: {
  _id: Id<"communityMembershipScans">;
  startAt: number;
  endAt: number;
  nextPage: number;
  nextOffset?: number;
  phase?: "collect" | "verify" | "finalize";
  complete: boolean;
}) {
  return {
    scanId: scan._id,
    startAt: scan.startAt,
    endAt: scan.endAt,
    nextPage: scan.nextPage,
    nextOffset: scan.nextOffset ?? 0,
    phase: scan.phase ?? "collect",
    complete: scan.complete,
  };
}

export async function active(ctx: QueryCtx | MutationCtx, args: ObjectType<typeof scope>) {
  const integration = await ctx.db.get(args.integrationId);
  if (
    !integration ||
    integration.state !== "active" ||
    integration.killSwitchEnabled ||
    (integration.enabledFeatures && !integration.enabledFeatures.includes("analytics")) ||
    integration.vrchatGroupId !== args.groupId ||
    (integration.telemetryEpochStartedAt ?? integration.createdAt) !== args.epochStartedAt
  )
    throw new Error("Inactive membership collection scope.");
  assertAutomaticOperationAllowed({
    collectionMode: readCollectionSubject(integration).kind,
    operation: "membership_scan",
  });
  if (integration.namedMembershipCollectionEnabled === false)
    throw new Error("Named membership collection is disabled.");
  return integration;
}

export const beginScan = internalMutation({
  args: { ...scope, ...workerScope, startAt: v.number(), endAt: v.number() },
  returns: v.id("communityMembershipScans"),
  handler: async (ctx, args) => {
    await authorizeWorker(ctx, args);
    checkedMembershipRange(args.startAt, args.endAt, 31 * DAY_MS);
    if (args.startAt < args.epochStartedAt || args.endAt > Date.now())
      throw new Error("Scan outside collection epoch.");
    const existing = await ctx.db
      .query("communityMembershipScans")
      .withIndex("by_scope_window", (q) =>
        q
          .eq("integrationId", args.integrationId)
          .eq("epochStartedAt", args.epochStartedAt)
          .eq("startAt", args.startAt)
          .eq("endAt", args.endAt),
      )
      .unique();
    if (existing) return existing._id;
    const pending = await ctx.db
      .query("communityMembershipScans")
      .withIndex("by_scope_complete", (q) =>
        q.eq("integrationId", args.integrationId).eq("epochStartedAt", args.epochStartedAt).eq("complete", false),
      )
      .first();
    if (pending) return pending._id;
    return ctx.db.insert("communityMembershipScans", {
      integrationId: args.integrationId,
      epochStartedAt: args.epochStartedAt,
      groupId: args.groupId,
      startAt: args.startAt,
      endAt: args.endAt,
      workerId: args.workerId,
      fencingToken: args.fencingToken,
      nextOffset: 0,
      phase: "collect",
      passHash: 2166136261,
      nextPage: 0,
      complete: false,
      createdAt: Date.now(),
    });
  },
});

// Only the authenticated worker control plane may call these internal endpoints.
// A terminal verification pass certifies the fixed scan window, never a moving now boundary.
function hashAuditIds(seed: number, ids: string[]) {
  let hash = seed;
  for (const id of ids) {
    for (const char of `${id.length}:${id}|`) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0;
  }
  return hash;
}

type Scan = Doc<"communityMembershipScans">;

type EventItem = Infer<typeof event>;

const ingestArgs = {
  ...scope,
  ...workerScope,
  scanId: v.id("communityMembershipScans"),
  pageNumber: v.number(),
  events: v.array(event),
  exhausted: v.boolean(),
  sourceCount: v.optional(v.number()),
  rawAuditIds: v.array(v.string()),
  phase: v.union(v.literal("collect"), v.literal("verify")),
};

type Batch = ObjectType<typeof ingestArgs>;

type ScanPage = ObjectType<typeof scope> & WorkerScope & { scanId: Id<"communityMembershipScans">; pageNumber: number };

async function ownedScan(ctx: MutationCtx, args: ScanPage) {
  const scan = await ctx.db.get(args.scanId);
  if (!scan) throw new Error("Unknown membership scan.");
  await authorizeWorker(ctx, args);
  if (
    scan.integrationId !== args.integrationId ||
    scan.epochStartedAt !== args.epochStartedAt ||
    scan.groupId !== args.groupId ||
    scan.workerId !== args.workerId ||
    scan.fencingToken !== args.fencingToken
  )
    throw new Error("Foreign or stale membership scan.");
  return scan;
}

function checkedCount(args: Batch) {
  if (!Number.isSafeInteger(args.pageNumber) || args.pageNumber < 0 || args.events.length > 100)
    throw new Error("Invalid membership page.");
  const sourceCount = args.sourceCount ?? args.events.length;
  if (!Number.isInteger(sourceCount) || sourceCount < args.events.length || sourceCount > 100)
    throw new Error("Invalid source page count.");
  return sourceCount;
}

function checkAuditIds(args: Batch, sourceCount: number) {
  if (args.rawAuditIds.length !== sourceCount || args.rawAuditIds.some((id) => !id || id.length > 200))
    throw new Error("Invalid raw audit IDs.");
  const rawIds = new Set(args.rawAuditIds);
  if (rawIds.size !== args.rawAuditIds.length || args.events.some((item) => !rawIds.has(item.auditId)))
    throw new Error("Membership events must come from the raw audit page.");
}

function validateEvent(scan: Scan, item: EventItem) {
  if (
    !item.auditId ||
    item.auditId.length > 200 ||
    !item.eventType ||
    item.eventType.length > 200 ||
    (item.targetUserId?.length ?? 0) > 200 ||
    !Number.isSafeInteger(item.occurredAt) ||
    item.occurredAt < scan.startAt ||
    item.occurredAt >= scan.endAt
  )
    throw new Error("Invalid membership event.");
}

function cleanEvent(item: EventItem) {
  const cleanItem = { ...item };
  for (const field of ["targetDisplayName", "actorDisplayName", "roleName"] as const) {
    const name = item[field];
    if (name !== undefined && (!name.trim() || name.length > 200 || /[\u0000-\u001f\u007f]/u.test(name)))
      delete cleanItem[field];
  }
  if (
    item.actorUserId !== undefined &&
    !/^usr_[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i.test(item.actorUserId)
  )
    delete cleanItem.actorUserId;
  if (item.roleId !== undefined && !/^grol_[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i.test(item.roleId))
    delete cleanItem.roleId;
  if (!cleanItem.actorUserId) delete cleanItem.actorDisplayName;
  if (!["group.member.role.assign", "group.member.role.unassign"].includes(item.eventType)) {
    delete cleanItem.roleId;
    delete cleanItem.roleName;
  }
  return cleanItem;
}

function auditEvent(ctx: MutationCtx, scan: Scan, auditId: string) {
  return ctx.db
    .query("communityMembershipEvents")
    .withIndex("by_audit", (q) =>
      q.eq("integrationId", scan.integrationId).eq("epochStartedAt", scan.epochStartedAt).eq("auditId", auditId),
    )
    .unique();
}

async function insertEvents(ctx: MutationCtx, scan: Scan, args: Batch) {
  let inserted = 0;
  for (const item of args.events) {
    validateEvent(scan, item);
    const prior = await auditEvent(ctx, scan, item.auditId);
    if (prior) {
      if (
        prior.eventType !== item.eventType ||
        prior.occurredAt !== item.occurredAt ||
        prior.targetUserId !== item.targetUserId
      )
        throw new Error("Conflicting immutable audit event.");
      continue;
    }
    const cleanItem = cleanEvent(item);
    await ctx.db.insert("communityMembershipEvents", {
      ...cleanItem,
      canonicalTargetUserId: item.targetUserId && validUserId(item.targetUserId) ? item.targetUserId.toLowerCase() : "",
      integrationId: scan.integrationId,
      epochStartedAt: scan.epochStartedAt,
      groupId: scan.groupId,
      receivedAt: Date.now(),
      verified: false,
    });
    inserted++;
  }
  return inserted;
}

function verificationPage(ctx: MutationCtx, scan: Scan, args: ScanPage) {
  return ctx.db
    .query("communityMembershipVerificationPages")
    .withIndex("by_scan_page", (q) => q.eq("scanId", scan._id).eq("pageNumber", args.pageNumber))
    .unique();
}

async function saveVerificationPage(ctx: MutationCtx, scan: Scan, args: Batch) {
  const existingPage = await verificationPage(ctx, scan, args);
  const auditIds = args.events.map((item) => item.auditId);
  if (existingPage) await ctx.db.patch(existingPage._id, { auditIds });
  else
    await ctx.db.insert("communityMembershipVerificationPages", {
      scanId: scan._id,
      pageNumber: args.pageNumber,
      auditIds,
    });
}

async function advanceScan(ctx: MutationCtx, scan: Scan, args: Batch, sourceCount: number) {
  const passHash = hashAuditIds(scan.passHash ?? 2166136261, args.rawAuditIds);
  const verified =
    args.exhausted &&
    args.phase === "verify" &&
    scan.referenceHash === passHash &&
    scan.referenceCount === (scan.nextOffset ?? 0) + sourceCount;
  if (args.exhausted && args.phase === "collect") {
    await ctx.db.patch(scan._id, {
      phase: "verify",
      referenceHash: passHash,
      referenceCount: (scan.nextOffset ?? 0) + sourceCount,
      passHash: 2166136261,
      nextPage: 0,
      nextOffset: 0,
    });
  } else if (args.exhausted && verified) {
    await ctx.db.patch(scan._id, {
      phase: "finalize",
      finalPageCount: scan.nextPage + 1,
      nextPage: 0,
      nextOffset: 0,
    });
  } else if (args.exhausted) {
    // Changed provider pages are retried from the start. Never certify a shifted scan.
    await ctx.db.patch(scan._id, {
      phase: "collect",
      referenceHash: undefined,
      referenceCount: undefined,
      passHash: 2166136261,
      nextPage: 0,
      nextOffset: 0,
    });
  } else {
    await ctx.db.patch(scan._id, {
      passHash,
      nextPage: scan.nextPage + 1,
      nextOffset: (scan.nextOffset ?? 0) + sourceCount,
      complete: verified,
    });
  }
}

export const ingestBatch = internalMutation({
  args: ingestArgs,
  returns: v.object({ inserted: v.number(), complete: v.boolean() }),
  handler: async (ctx, args) => {
    const scan = await ownedScan(ctx, args);
    const sourceCount = checkedCount(args);
    checkAuditIds(args, sourceCount);
    if (args.phase !== (scan.phase ?? "collect")) throw new Error("Membership scan phase changed.");
    if (args.pageNumber < scan.nextPage) return { inserted: 0, complete: scan.complete };
    if (scan.complete || args.pageNumber !== scan.nextPage) throw new Error("Membership page out of sequence.");
    const inserted = await insertEvents(ctx, scan, args);
    if (args.phase === "verify") await saveVerificationPage(ctx, scan, args);
    await advanceScan(ctx, scan, args, sourceCount);
    return { inserted, complete: false };
  },
});

async function recordVerifiedEvents(ctx: MutationCtx, scan: Scan, page: Doc<"communityMembershipVerificationPages">) {
  for (const auditId of page.auditIds) {
    const item = await auditEvent(ctx, scan, auditId);
    if (!item) throw new Error("Missing verified membership event.");
    if (!item.verified) {
      await ctx.db.patch(item._id, { verified: true });
      const integration = await ctx.db.get(scan.integrationId);
      if (integration) await admitVerifiedAudit(ctx, integration, item._id);
    }
  }
  await ctx.db.delete(page._id);
}

async function mergeVerifiedCoverage(ctx: MutationCtx, scan: Scan) {
  for (let day = Math.floor(scan.startAt / DAY_MS) * DAY_MS; day < scan.endAt; day += DAY_MS) {
    const prior = await ctx.db
      .query("communityMembershipCoverage")
      .withIndex("by_day", (q) =>
        q.eq("integrationId", scan.integrationId).eq("epochStartedAt", scan.epochStartedAt).eq("day", day),
      )
      .unique();
    const intervals = mergeCoverage([
      ...(prior?.intervals ?? []),
      {
        startAt: Math.max(day, scan.startAt),
        endAt: Math.min(day + DAY_MS, scan.endAt),
      },
    ]);
    if (prior) await ctx.db.patch(prior._id, { intervals, updatedAt: Date.now() });
    else
      await ctx.db.insert("communityMembershipCoverage", {
        integrationId: scan.integrationId,
        epochStartedAt: scan.epochStartedAt,
        day,
        intervals,
        updatedAt: Date.now(),
      });
  }
}

export const finalizeScanPage = internalMutation({
  args: { ...scope, ...workerScope, scanId: v.id("communityMembershipScans"), pageNumber: v.number() },
  returns: v.object({ complete: v.boolean() }),
  handler: async (ctx, args) => {
    const scan = await ownedScan(ctx, args);
    if (
      scan.phase !== "finalize" ||
      !scan.finalPageCount ||
      !Number.isSafeInteger(args.pageNumber) ||
      args.pageNumber !== scan.nextPage
    )
      throw new Error("Membership finalization out of sequence.");
    const page = await verificationPage(ctx, scan, args);
    if (!page) throw new Error("Missing verified membership page.");
    await recordVerifiedEvents(ctx, scan, page);
    const complete = args.pageNumber + 1 === scan.finalPageCount;
    if (complete) await mergeVerifiedCoverage(ctx, scan);
    await ctx.db.patch(scan._id, { nextPage: scan.nextPage + 1, complete });
    return { complete };
  },
});

export const resumeScan = internalMutation({
  args: { ...scope, ...workerScope },
  returns: v.union(scanResult, v.null()),
  handler: async (ctx, args) => {
    await authorizeWorker(ctx, args);
    const scan = await ctx.db
      .query("communityMembershipScans")
      .withIndex("by_scope_complete", (q) =>
        q.eq("integrationId", args.integrationId).eq("epochStartedAt", args.epochStartedAt).eq("complete", false),
      )
      .first();
    if (!scan) {
      const latest = await ctx.db
        .query("communityMembershipScans")
        .withIndex("by_scope_window", (q) =>
          q.eq("integrationId", args.integrationId).eq("epochStartedAt", args.epochStartedAt),
        )
        .order("desc")
        .first();
      return latest ? projectScan(latest) : null;
    }
    await ctx.db.patch(scan._id, {
      workerId: args.workerId,
      fencingToken: args.fencingToken,
    });
    return projectScan(scan);
  },
});
