import { CURRENT_FRESHNESS_MS } from "./_communityTelemetry";
import type { Doc } from "./_generated/dataModel";
import { internalMutation, type DatabaseReader, type MutationCtx } from "./_generated/server";
import {
  ADMISSION_MONITORING_FRESHNESS_MS,
  admissionDiagnosticsValidator,
  emptyAdmissionDiagnostics,
} from "./_groupObservationMonitoring";
import { automaticAdmissionEnabled } from "./_groupObservationPolicy";
import {
  DAY,
  eligibleReference,
  readCandidateQuota,
  type Fleet,
  type Integration,
  type Policy,
} from "./groupObservations.references";
import { makeFunctionReference } from "convex/server";
import { type ObjectType, v } from "convex/values";

export async function statisticsAdmissionDiagnostics(db: DatabaseReader, now: number) {
  const rows = await db
    .query("communityVrchatIntegrations")
    .withIndex("by_collectionScope_kind_account", (q) =>
      q.eq("collectionScope.kind", "automatic").gt("assignedCollectorAccountId", undefined),
    )
    .take(51);
  if (rows.length > 50) {
    const fleet = await db
      .query("collectorFleetSettings")
      .withIndex("by_key", (q) => q.eq("key", "global"))
      .unique();
    if (freshMonitoring(fleet, now)) return fleet!.admissionMonitoring!.diagnostics;
    return { ...emptyAdmissionDiagnostics(), monitoringIncomplete: true };
  }
  return diagnosticsForRows(db, rows, now);
}

function freshMonitoring(fleet: Doc<"collectorFleetSettings"> | null, now: number) {
  const snapshot = fleet?.admissionMonitoring;
  return (
    !!snapshot &&
    snapshot.configUpdatedAt === fleet?.updatedAt &&
    snapshot.observedAt <= now &&
    now - snapshot.observedAt <= ADMISSION_MONITORING_FRESHNESS_MS
  );
}

type Admission = NonNullable<Integration["statisticsAdmission"]>;

function isExternalWait(row: Integration, grant: Admission, now: number) {
  const inspectedAt = grant.lastCheckedAt;
  const age = Math.max(0, now - (inspectedAt ?? grant.authorizedAt));
  return (
    grant.phase === "pending" &&
    inspectedAt !== undefined &&
    age <= CURRENT_FRESHNESS_MS &&
    row.consecutiveFailures === 0 &&
    (grant.joinPolicy === "invite" ||
      grant.operation?.kind === "request" ||
      (row.statisticsAdmissionInspection?.admissionAt === grant.authorizedAt &&
        row.statisticsAdmissionInspection.membership === "requested" &&
        now - row.statisticsAdmissionInspection.observedAt <= CURRENT_FRESHNESS_MS))
  );
}

function recordBacklog(
  result: ReturnType<typeof emptyAdmissionDiagnostics>,
  row: Integration,
  grant: Admission,
  account: Doc<"collectorAccounts"> | null,
  now: number,
) {
  const dueAt = Math.max(row.nextPollAt ?? 0, row.backoffUntil ?? 0, account?.cooldownUntil ?? 0);
  const processingAge = Math.max(
    0,
    now -
      (grant.phase === "cleanup_pending"
        ? grant.revokedAt
        : grant.phase === "active"
          ? (row.lastSuccessfulObservationAt ?? grant.authorizedAt)
          : grant.authorizedAt),
  );
  if (
    row.consecutiveFailures >= 3 ||
    (processingAge >= 15 * 60_000 && (grant.phase === "cleanup_pending" || dueAt <= now))
  ) {
    result.processingBacklog++;
    result.oldestProcessingAgeMs = Math.max(result.oldestProcessingAgeMs, processingAge);
  }
}

async function diagnosticsForRows(db: DatabaseReader, rows: Doc<"communityVrchatIntegrations">[], now: number) {
  const result = emptyAdmissionDiagnostics();
  for (const row of rows) {
    const grant = row.statisticsAdmission;
    if (!grant) continue;
    result[grant.phase]++;
    const account = row.assignedCollectorAccountId ? await db.get(row.assignedCollectorAccountId) : null;
    if (isExternalWait(row, grant, now)) {
      result.externalWaiting++;
      continue;
    }
    if (grant.phase === "cancelled" || grant.phase === "ended" || grant.phase === "paused") continue;
    recordBacklog(result, row, grant, account, now);
  }
  return result;
}

export async function hasAutomaticEnrollmentBacklog(db: DatabaseReader, now: number) {
  const fleet = await db
    .query("collectorFleetSettings")
    .withIndex("by_key", (q) => q.eq("key", "global"))
    .unique();
  const scope = fleet?.automaticEnrollmentScope;
  if (!fleet || !scope || !automaticAdmissionEnabled(fleet, scope.kind === "pilot" ? scope.vrchatGroupId : ""))
    return false;
  const limit = fleet.automaticEnrollmentLimit ?? 0;
  const active = await db
    .query("communityVrchatIntegrations")
    .withIndex("by_collectionScope_kind_account", (q) =>
      q.eq("collectionScope.kind", "automatic").gt("assignedCollectorAccountId", undefined),
    )
    .take(limit);
  if (active.length >= limit) return false;
  const candidates =
    scope.kind === "pilot"
      ? [
          await db
            .query("vrchatGroupObservationPolicies")
            .withIndex("by_vrchatGroupId", (q) => q.eq("vrchatGroupId", scope.vrchatGroupId))
            .unique(),
        ]
      : await db
          .query("vrchatGroupObservationPolicies")
          .withIndex("by_queue_priority_dueAt", (q) => q.eq("queuedAdmission.priority", "automatic"))
          .take(51);
  if (candidates.length > 50) return freshMonitoring(fleet, now) ? fleet.admissionMonitoring!.automaticBacklog : true;
  return candidatesHaveBacklog(db, candidates, now);
}

async function contributorBlocked(db: DatabaseReader, policy: Policy, now: number) {
  if (policy.candidateCountedAt !== undefined) return false;
  const quota = await readCandidateQuota(db, policy.candidateContributorId, now);
  if (quota.admittedAt.length >= quota.limit) return true;
  const admissions = quota.row?.admittedAt ?? [];
  const lastBindingAdmissionAt = admissions[admissions.length - quota.limit];
  if (lastBindingAdmissionAt !== undefined && lastBindingAdmissionAt + DAY > now - 15 * 60_000) return true;
  return false;
}

async function candidatesHaveBacklog(
  db: DatabaseReader,
  candidates: (Doc<"vrchatGroupObservationPolicies"> | null)[],
  now: number,
) {
  for (const policy of candidates) {
    const queue = policy?.queuedAdmission;
    if (
      !policy ||
      !queue ||
      queue.priority !== "automatic" ||
      policy.decision.kind !== "enabled" ||
      policy.admissionRequired ||
      queue.queuedAt > now - 15 * 60_000 ||
      queue.reason === "managed_policy"
    )
      continue;
    if (await contributorBlocked(db, policy, now)) continue;
    if (await eligibleReference(db, policy.vrchatGroupId, policy.eligibleProfileId)) return true;
  }
  return false;
}

const monitoringArgs = {
  scan: v.optional(
    v.object({
      startedAt: v.number(),
      configUpdatedAt: v.number(),
      phase: v.union(v.literal("queue"), v.literal("integrations")),
      cursor: v.union(v.string(), v.null()),
      automaticBacklog: v.boolean(),
      diagnostics: admissionDiagnosticsValidator,
    }),
  ),
};

type MonitoringScan = NonNullable<ObjectType<typeof monitoringArgs>["scan"]>;

async function monitorQueue(
  ctx: MutationCtx,
  fleet: Fleet,
  scan: MonitoringScan,
  continueScan: (next: MonitoringScan) => Promise<unknown>,
) {
  const page = await ctx.db
    .query("vrchatGroupObservationPolicies")
    .withIndex("by_queue_priority_dueAt", (q) => q.eq("queuedAdmission.priority", "automatic"))
    .paginate({ cursor: scan.cursor, numItems: 50 });
  const scope = fleet.automaticEnrollmentScope;
  const inScope =
    scope?.kind === "pilot" ? page.page.filter((row) => row.vrchatGroupId === scope.vrchatGroupId) : page.page;
  const automaticBacklog = scan.automaticBacklog || (await candidatesHaveBacklog(ctx.db, inScope, scan.startedAt));
  await continueScan({
    ...scan,
    automaticBacklog,
    phase: page.isDone ? "integrations" : "queue",
    cursor: page.isDone ? null : page.continueCursor,
  });
  return null;
}

async function monitorIntegrations(
  ctx: MutationCtx,
  fleet: Fleet,
  scan: MonitoringScan,
  continueScan: (next: MonitoringScan) => Promise<unknown>,
) {
  const page = await ctx.db
    .query("communityVrchatIntegrations")
    .withIndex("by_collectionScope_kind_account", (q) =>
      q.eq("collectionScope.kind", "automatic").gt("assignedCollectorAccountId", undefined),
    )
    .paginate({ cursor: scan.cursor, numItems: 50 });
  const partial = await diagnosticsForRows(ctx.db, page.page, scan.startedAt);
  const diagnostics = { ...scan.diagnostics };
  for (const key of Object.keys(diagnostics) as (keyof typeof diagnostics)[])
    diagnostics[key] =
      key === "oldestProcessingAgeMs" ? Math.max(diagnostics[key], partial[key]) : diagnostics[key] + partial[key];
  if (!page.isDone) {
    await continueScan({ ...scan, diagnostics, cursor: page.continueCursor });
  } else {
    await ctx.db.patch(fleet._id, {
      admissionMonitoring: {
        observedAt: scan.startedAt,
        configUpdatedAt: scan.configUpdatedAt,
        automaticBacklog: scan.automaticBacklog,
        diagnostics,
      },
    });
  }
  return null;
}

/** One pagination query per transaction; stale summaries never report healthy. */
export const refreshAdmissionMonitoring = internalMutation({
  args: monitoringArgs,
  returns: v.null(),
  handler: async (ctx, args) => {
    const fleet = await ctx.db
      .query("collectorFleetSettings")
      .withIndex("by_key", (q) => q.eq("key", "global"))
      .unique();
    if (!fleet) return null;
    const now = Date.now();
    const scan = args.scan ?? {
      startedAt: now,
      configUpdatedAt: fleet.updatedAt,
      phase: "queue" as const,
      cursor: null,
      automaticBacklog: false,
      diagnostics: emptyAdmissionDiagnostics(),
    };
    if (
      args.scan &&
      (fleet.admissionMonitoringStartedAt !== scan.startedAt || fleet.updatedAt !== scan.configUpdatedAt)
    )
      return null;
    if (!args.scan) {
      if (
        fleet.admissionMonitoringStartedAt !== undefined &&
        fleet.admissionMonitoringStartedAt > (fleet.admissionMonitoring?.observedAt ?? 0) &&
        now - fleet.admissionMonitoringStartedAt < ADMISSION_MONITORING_FRESHNESS_MS
      )
        return null;
      await ctx.db.patch(fleet._id, { admissionMonitoringStartedAt: scan.startedAt });
    }
    const continueScan = (next: typeof scan) =>
      ctx.scheduler.runAfter(0, makeFunctionReference<"mutation">("groupObservations:refreshAdmissionMonitoring"), {
        scan: next,
      });
    return scan.phase === "queue"
      ? monitorQueue(ctx, fleet, scan, continueScan)
      : monitorIntegrations(ctx, fleet, scan, continueScan);
  },
});
