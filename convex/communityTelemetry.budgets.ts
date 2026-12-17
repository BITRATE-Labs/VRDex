import { CURRENT_FRESHNESS_MS } from "./_communityTelemetry";
import type { Doc } from "./_generated/dataModel";
import { internalMutation, type MutationCtx } from "./_generated/server";
import { admissionMatches, type StatisticsAdmission } from "./_groupAdmission";
import { automaticAdmissionEnabled, readCollectionSubject } from "./_groupObservationPolicy";
import { availableCollector, applyCollectorAccountState } from "./communityTelemetry.accounts";
import {
  assertLease,
  audit,
  cleanupAdmissionMatches,
  explicitWorkerCapable,
  inspectionOnlyAdmissionMatches,
  proofShareOf,
} from "./communityTelemetry.policy";
import { v, type ObjectType } from "convex/values";

const budgetArgs = {
  integrationId: v.id("communityVrchatIntegrations"),
  collectorAccountId: v.id("collectorAccounts"),
  workerId: v.string(),
  fencingToken: v.number(),
  requestCount: v.number(),
  automaticRequest: v.optional(
    v.union(
      v.literal("metadata"),
      v.literal("join"),
      v.literal("instances"),
      v.literal("leave"),
      v.literal("request_join"),
      v.literal("accept_invite"),
      v.literal("withdraw_request"),
    ),
  ),
  statisticsAdmissionAt: v.optional(v.number()),
  now: v.optional(v.number()),
};
type Request = ObjectType<typeof budgetArgs>;
type Integration = Doc<"communityVrchatIntegrations">;
type Admission = NonNullable<Integration["statisticsAdmission"]>;
type Operation = NonNullable<Request["automaticRequest"]>;
type Account = Doc<"collectorAccounts">;
type Fleet = Doc<"collectorFleetSettings"> | null;
type Reservation = {
  integration: Integration;
  account: Account;
  fleet: Fleet;
  args: Request;
  requestCount: number;
  now: number;
};

function collectorAvailable(
  integration: Integration,
  account: Account | null,
  fleet: Fleet,
  now: number,
): account is Account {
  if (
    !account ||
    account.state !== "ready" ||
    account.killSwitchEnabled ||
    integration.killSwitchEnabled ||
    fleet?.killSwitchEnabled ||
    (account.cooldownUntil ?? 0) > now ||
    (readCollectionSubject(integration).kind === "automatic" &&
      !integration.statisticsAdmission &&
      integration.state === "connecting" &&
      !automaticAdmissionEnabled(fleet, integration.vrchatGroupId))
  ) {
    return false;
  }
  return true;
}

async function enrollmentCapacity(ctx: MutationCtx, { account, fleet, now }: Reservation) {
  const managedDue = await ctx.db
    .query("vrchatGroupObservationPolicies")
    .withIndex("by_queue_priority_dueAt", (q) =>
      q.eq("queuedAdmission.priority", "managed").lte("queuedAdmission.dueAt", now),
    )
    .first();
  const limit = fleet?.automaticEnrollmentLimit;
  if (
    managedDue ||
    account.assignedGroupCount > account.capacity - account.reservedHeadroom ||
    limit === undefined ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 50
  )
    return false;
  const occupied = await ctx.db
    .query("communityVrchatIntegrations")
    .withIndex("by_collectionScope_kind_account", (q) =>
      q.eq("collectionScope.kind", "automatic").gt("assignedCollectorAccountId", undefined),
    )
    .take(51);
  if (occupied.length > limit) return false;
  return true;
}

function cleanupAllowed(integration: Integration, grant: Admission, operation: Operation) {
  const inspection = integration.statisticsAdmissionInspection;
  if (
    operation !== "leave" ||
    readCollectionSubject(integration).kind !== "automatic" ||
    grant.membershipOrigin !== "admission" ||
    inspection?.membership !== "member" ||
    grant.operation?.kind === "leave" ||
    grant.operation?.outcome !== "confirmed"
  )
    return false;
  return true;
}

async function admissionOperationAllowed(
  ctx: MutationCtx,
  request: Reservation,
  grant: Admission,
  operation: Operation,
) {
  const { integration } = request;
  const inspection = integration.statisticsAdmissionInspection;
  if (
    integration.groupVisibility !== "public" ||
    integration.joinPolicy !== grant.joinPolicy ||
    integration.state === "disconnecting"
  )
    return false;
  if (operation === "instances") return grant.phase === "active" && inspection?.membership === "member";
  if (!canEnroll(grant, inspection, operation)) return false;
  return enrollmentCapacity(ctx, request);
}

function canEnroll(grant: Admission, inspection: Integration["statisticsAdmissionInspection"], operation: Operation) {
  if (grant.operation || grant.phase !== "pending") return false;
  if (operation === "request_join") {
    if (grant.joinPolicy !== "request" || inspection?.membership !== "absent") return false;
  } else if (operation === "accept_invite") {
    if (grant.joinPolicy !== "invite" || inspection?.membership !== "invited") return false;
  } else return false;
  return true;
}

function currentInspection({ integration, args, now }: Reservation, grant: Admission) {
  const inspection = integration.statisticsAdmissionInspection;
  const fresh =
    inspection?.admissionAt === grant.authorizedAt &&
    inspection.fencingToken === args.fencingToken &&
    inspection.observedAt <= now &&
    inspection.observedAt >= now - CURRENT_FRESHNESS_MS;
  return fresh;
}

async function authorizedAdmissionWorker(ctx: MutationCtx, request: Reservation, grant: Admission) {
  const { args, account, integration, requestCount, now } = request;
  const operation = args.automaticRequest;
  if (
    args.statisticsAdmissionAt !== grant.authorizedAt ||
    requestCount !== 1 ||
    !operation ||
    !(await explicitWorkerCapable(ctx, account._id, args.workerId, now))
  )
    return false;
  const cleanup = cleanupAdmissionMatches(integration, grant.authorizedAt, account._id);
  const active = admissionMatches(integration, grant.authorizedAt, account._id);
  const inspectOnly = inspectionOnlyAdmissionMatches(integration, grant.authorizedAt, account._id);
  if (!cleanup && ((!active && !(inspectOnly && operation === "metadata")) || integration.state === "disconnecting"))
    return false;
  if (operation === "metadata") return true;
  if (!currentInspection(request, grant)) return false;
  if (cleanup) return cleanupAllowed(integration, grant, operation);
  return admissionOperationAllowed(ctx, request, grant, operation);
}

function implicitOperationAllowed({ args, integration, account, requestCount }: Reservation) {
  const operation = args.automaticRequest;
  if (
    requestCount !== 1 ||
    !operation ||
    (operation === "leave"
      ? integration.state !== "disconnecting"
      : !["connecting", "active", "degraded"].includes(integration.state)) ||
    (operation === "instances" && integration.state === "connecting") ||
    (operation === "join" && (integration.state !== "connecting" || integration.automaticAdmissionAttempt)) ||
    (integration.automaticAdmissionAttempt && integration.automaticAdmissionAttempt.collectorAccountId !== account._id)
  )
    return false;
  return true;
}

async function automaticPolicyAllows(
  ctx: MutationCtx,
  { args, integration }: Reservation,
  grant: Admission | undefined,
) {
  if (
    args.automaticRequest &&
    args.automaticRequest !== "leave" &&
    !(grant?.revokedAt !== undefined && args.automaticRequest === "metadata")
  ) {
    const policy = await ctx.db
      .query("vrchatGroupObservationPolicies")
      .withIndex("by_vrchatGroupId", (q) => q.eq("vrchatGroupId", integration.vrchatGroupId))
      .unique();
    if (
      !(integration.enabledFeatures ?? ["analytics"]).includes("analytics") ||
      (policy && (policy.integrationId !== integration._id || policy.decision.kind !== "enabled"))
    )
      return false;
  }
  return true;
}

async function reservationAllowed(ctx: MutationCtx, request: Reservation, grant: Admission | undefined) {
  const { args, integration } = request;
  if (grant) {
    if (!(await authorizedAdmissionWorker(ctx, request, grant))) return false;
  } else {
    if (
      args.statisticsAdmissionAt !== undefined ||
      ["request_join", "accept_invite", "withdraw_request"].includes(args.automaticRequest ?? "")
    )
      return false;
    if (readCollectionSubject(integration).kind === "automatic" && !implicitOperationAllowed(request)) return false;
  }
  return automaticPolicyAllows(ctx, request, grant);
}

async function reserveCounters(ctx: MutationCtx, { integration, account, fleet, requestCount, now }: Reservation) {
  const scopes = [
    { scopeKey: "global", limit: fleet?.globalRequestsPerMinute ?? 30 },
    { scopeKey: `account:${account._id}`, limit: account.requestsPerMinute },
    { scopeKey: `integration:${integration._id}`, limit: integration.requestsPerMinute },
  ];
  return chargeScopes(ctx, scopes, requestCount, now, integration);
}

async function chargeScopes(
  ctx: MutationCtx,
  scopes: { scopeKey: string; limit: number }[],
  requestCount: number,
  now: number,
  integration?: Integration,
) {
  const windowStartedAt = Math.floor(now / 60_000) * 60_000;
  const retryAt = windowStartedAt + 60_000;
  const counters = await Promise.all(
    scopes.map(async (scope) => ({
      ...scope,
      counter: await ctx.db
        .query("collectorRequestBudgetCounters")
        .withIndex("by_scopeKey", (q) => q.eq("scopeKey", scope.scopeKey))
        .first(),
    })),
  );
  const exhausted = counters.find(
    ({ counter, limit }) =>
      (counter?.windowStartedAt === windowStartedAt ? counter.requestCount : 0) + requestCount > limit,
  );
  if (exhausted) {
    if (integration) {
      readCollectionSubject(integration);
      await ctx.db.patch(integration._id, { nextPollAt: retryAt, updatedAt: now });
    }
    return { granted: false, retryAt, reason: "budget_exhausted" as const };
  }
  for (const { scopeKey, counter } of counters) {
    const nextCount = (counter?.windowStartedAt === windowStartedAt ? counter.requestCount : 0) + requestCount;
    if (counter) await ctx.db.patch(counter._id, { windowStartedAt, requestCount: nextCount, updatedAt: now });
    else
      await ctx.db.insert("collectorRequestBudgetCounters", {
        scopeKey,
        windowStartedAt,
        requestCount: nextCount,
        updatedAt: now,
      });
  }
  return null;
}

async function rememberAttempt(
  ctx: MutationCtx,
  { integration, args, account, now }: Reservation,
  grant: Admission | undefined,
) {
  if (readCollectionSubject(integration).kind === "automatic" && args.automaticRequest === "join") {
    // The request may succeed even if its response or the later confirmation is lost.
    await ctx.db.patch(integration._id, {
      automaticAdmissionAttempt: { collectorAccountId: account._id, attemptedAt: now },
    });
  }
  if (grant && ["request_join", "accept_invite", "leave"].includes(args.automaticRequest ?? "")) {
    const next: StatisticsAdmission =
      args.automaticRequest === "leave"
        ? { ...grant, operation: { kind: "leave", startedAt: now, outcome: "uncertain" } }
        : grant.joinPolicy === "request"
          ? {
              ...grant,
              membershipOrigin: "admission",
              operation: { kind: "request", startedAt: now, outcome: "uncertain" },
            }
          : {
              ...grant,
              membershipOrigin: "admission",
              operation: { kind: "accept_invite", startedAt: now, outcome: "uncertain" },
            };
    await ctx.db.patch(integration._id, { statisticsAdmission: next });
    await audit(ctx, {
      integrationId: integration._id,
      workerId: args.workerId,
      action: "statistics_admission.operation",
      result: args.automaticRequest!,
      now,
    });
  }
}

export const reserveRequestBudget = internalMutation({
  args: budgetArgs,
  handler: async (ctx, args) => {
    const now = args.now ?? Date.now();
    const requestCount = validatedRequestCount(args.requestCount);
    await assertLease(ctx, args.integrationId, args.collectorAccountId, args.workerId, args.fencingToken, now);
    const integration = await ctx.db.get(args.integrationId);
    if (!integration?.assignedCollectorAccountId) throw new Error("Telemetry integration is unavailable.");
    const account = await ctx.db.get(integration.assignedCollectorAccountId);
    const fleet = await ctx.db
      .query("collectorFleetSettings")
      .withIndex("by_key", (q) => q.eq("key", "global"))
      .first();

    if (!collectorAvailable(integration, account, fleet, now)) {
      return { granted: false, retryAt: now + 60_000, reason: "unavailable" as const };
    }
    const request = { integration, account, fleet, requestCount, now, args };
    const grant = readCollectionSubject(integration).kind === "automatic" ? integration.statisticsAdmission : undefined;
    if (!(await reservationAllowed(ctx, request, grant))) {
      return { granted: false, retryAt: now + 60_000, reason: "unavailable" as const };
    }
    const exhausted = await reserveCounters(ctx, request);
    if (exhausted) return exhausted;
    await rememberAttempt(ctx, request, grant);
    return { granted: true, retryAt: undefined, reason: undefined };
  },
});

const proofReporterArgs = {
  // The digest this request authenticated with, as for the proof-result and
  // auth-failure paths: a request holding its body open across a rotation
  // must not put the recovered account into cooldown.
  workerKeyHash: v.string(),
  now: v.optional(v.number()),
};

/**
 * Publish an account-wide cooldown after a provider throttled a proof read.
 *
 * The worker's own backoff is process-local, and the supported two-task
 * configuration shares one collector account. Without this, the throttled task
 * slept while its sibling immediately reclaimed the released attempts and kept
 * sending requests straight through the provider's `Retry-After` window.
 * `claimPendingProofChecks` only honours the shared `cooldownUntil`, which
 * nothing on this path was setting.
 *
 * The account stays `ready`: this is throughput backoff, not a trust event, so
 * work should move to another account rather than the fleet losing this one.
 */
export const recordProofRateLimit = internalMutation({
  args: {
    collectorAccountId: v.string(),
    retryAfterMs: v.number(),
    ...proofReporterArgs,
  },
  handler: async (ctx, args) => {
    const { now, account } = await readyProofCollector(ctx, args);
    if (!account) return { recorded: false };

    // Bounded the same way the worker bounds its own sleep, so a hostile or
    // mistaken `Retry-After` cannot park an account for an unbounded stretch.
    const cooldownUntil = now + Math.min(Math.max(args.retryAfterMs, 1_000), 5 * 60_000);

    await ctx.db.patch(account._id, {
      cooldownUntil: Math.max(cooldownUntil, account.cooldownUntil ?? 0),
      updatedAt: now,
    });

    return { recorded: true, cooldownUntil };
  },
});

/**
 * Mark a collector account as needing re-authentication after a proof read
 * returned an authenticated 401.
 *
 * The telemetry path routes 401s through `recordPollFailure`, which requires a
 * lease. Proof checks have none, so without this a worker that only had proof
 * work would exit silently and leave the account `ready` for every other
 * replica to rediscover the same dead session.
 */
export const recordProofAuthFailure = internalMutation({
  args: {
    collectorAccountId: v.string(),
    ...proofReporterArgs,
  },
  handler: async (ctx, args) => {
    // Only a `ready` account moves to `auth_required`. An operator may have
    // quarantined or retired it between the request being authorized and this
    // mutation running, and a 401 report must not overwrite that decision.
    //
    // A rotated key is the same case: the 401 this reports was against the
    // superseded credential, so applying it would quarantine an account the
    // operator has just recovered and drop every integration assigned to it.
    const { now, account } = await readyProofCollector(ctx, args);
    if (!account) return { recorded: false };

    await applyCollectorAccountState(ctx, account, "auth_required", now, "provider_401");

    return { recorded: true };
  },
});

/**
 * Hand back proof attempts that were claimed but never read.
 *
 * `claimPendingProofChecks` stamps the whole batch up front. If the shared
 * budget denies the very first read, every remaining attempt would otherwise
 * sit in cooldown having been looked at by nobody.
 */
export const releaseProofChecks = internalMutation({
  args: {
    collectorAccountId: v.string(),
    attemptIds: v.array(v.id("profileVerificationAttempts")),
  },
  handler: async (ctx, args) => {
    const accountId = ctx.db.normalizeId("collectorAccounts", args.collectorAccountId);

    if (!accountId) {
      return { released: 0 };
    }

    const attempts = await Promise.all(args.attemptIds.map((id) => ctx.db.get(id)));
    const releasable = attempts.filter(
      (attempt) =>
        attempt !== null &&
        attempt.state === "pending" &&
        // Only unwind this collector's own claim.
        attempt.lastCheckedByCollectorAccountId === accountId,
    );

    await Promise.all(
      releasable.map((attempt) =>
        ctx.db.patch(attempt!._id, {
          lastCheckedAt: undefined,
          lastCheckedByCollectorAccountId: undefined,
        }),
      ),
    );

    return { released: releasable.length };
  },
});

export const reserveProofRequestBudget = internalMutation({
  args: {
    collectorAccountId: v.string(),
    requestCount: v.number(),
    now: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const now = args.now ?? Date.now();
    const requestCount = validatedRequestCount(args.requestCount);

    const accountId = ctx.db.normalizeId("collectorAccounts", args.collectorAccountId);

    if (!accountId) {
      return { granted: false, retryAt: now + 60_000, reason: "unavailable" as const };
    }

    const available = await availableCollector(ctx, accountId, now);
    if (!available) return { granted: false, retryAt: now + 60_000, reason: "unavailable" as const };
    const { account, fleet } = available;

    const scopes = [
      { scopeKey: "global", limit: fleet?.globalRequestsPerMinute ?? 30 },
      { scopeKey: `account:${account._id}`, limit: account.requestsPerMinute },
      // Proofs get half the account's window, and the ceiling lives here rather
      // than in the worker: a process-local counter bounds one replica, and the
      // supported two-task setup — or a rolling restart — has two of them, each
      // entitled to half and collectively taking all of it. This scope is
      // shared, so the share holds however many workers are running.
      //
      // The share exists because proof reads run before telemetry: a proof
      // expires in 24 hours and a deferred telemetry batch does not, but a
      // backlog larger than one window would otherwise defer every integration
      // indefinitely.
      {
        scopeKey: `proof:account:${account._id}`,
        limit: proofShareOf(account.requestsPerMinute),
      },
      // And the same share of the fleet-wide window. Per-account halves do not
      // add up to a fleet-wide half: two accounts each spending their allowed
      // half exhaust a global limit that is not twice an account's, and
      // telemetry — which reserves against `global` too — is deferred again.
      { scopeKey: "proof:global", limit: proofShareOf(fleet?.globalRequestsPerMinute ?? 30) },
    ];
    const exhausted = await chargeScopes(ctx, scopes, requestCount, now);
    if (exhausted) return exhausted;

    return { granted: true, retryAt: undefined, reason: undefined };
  },
});

function validatedRequestCount(input: number) {
  const count = Math.floor(input);
  if (!Number.isFinite(input) || count < 1 || count > 10) {
    throw new Error("Provider request reservation is malformed.");
  }
  return count;
}

async function readyProofCollector(
  ctx: MutationCtx,
  args: { collectorAccountId: string; workerKeyHash: string; now?: number },
) {
  const now = args.now ?? Date.now();
  const accountId = ctx.db.normalizeId("collectorAccounts", args.collectorAccountId);
  const account = accountId ? await ctx.db.get(accountId) : null;
  return { now, account: account?.state === "ready" && account.workerKeyHash === args.workerKeyHash ? account : null };
}
