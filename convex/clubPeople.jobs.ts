import { currentClubAuthority } from "./_clubConnection";
import { PEOPLE_DAY_MS, validPersonName } from "./_clubPeople";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, type MutationCtx } from "./_generated/server";
import { normalizeVrchatTargetId } from "./_vrchatIdentity";
import type { Person } from "./clubPeople.admission";
import { validReferences } from "./clubPeople.references";
import { epoch, type Ctx } from "./clubPeople.sources";
import { authorizedCollector } from "./communityTelemetry.collectors";
import { type ObjectType, v } from "convex/values";

const worker = { collectorAccountId: v.id("collectorAccounts"), workerId: v.string(), workerKeyHash: v.string() };

type Worker = { collectorAccountId: Id<"collectorAccounts">; workerId: string; workerKeyHash: string };

function workerAccount(ctx: Ctx, args: Worker) {
  return authorizedCollector(ctx.db, args);
}

async function workerScope(ctx: Ctx, person: Doc<"clubPeople">, account: Doc<"collectorAccounts">) {
  const integration = await ctx.db.get(person.integrationId);
  if (
    !integration ||
    integration.assignedCollectorAccountId !== account._id ||
    person.collectorAccountId !== account._id ||
    person.epochStartedAt !== epoch(integration) ||
    (integration.backoffUntil ?? 0) > Date.now()
  )
    return false;
  const authority = currentClubAuthority(integration, account, Date.now());
  return (
    authority?.membershipStatus === "member" &&
    (await validReferences(ctx, person, true, authority.permissions)) === true
  );
}

type Authorized = NonNullable<Awaited<ReturnType<typeof workerAccount>>>;

async function operationalWorkDue(ctx: MutationCtx, args: Worker, now: number) {
  // A due operational or collection assignment on any group has priority.
  for (const state of ["active", "degraded", "connecting", "disconnecting"] as const) {
    const due = await ctx.db
      .query("communityVrchatIntegrations")
      .withIndex("by_account_state_nextPollAt", (q) =>
        q
          .eq("assignedCollectorAccountId", args.collectorAccountId)
          .eq("state", state)
          .gt("nextPollAt", 0)
          .lte("nextPollAt", now),
      )
      .take(101);
    if (
      due.length > 100 ||
      due.some((integration) => !integration.killSwitchEnabled && (integration.backoffUntil ?? 0) <= now)
    )
      return true;
  }
  return false;
}

async function refreshScope(ctx: MutationCtx, person: Person, authorized: Authorized, now: number) {
  const integration = await ctx.db.get(person.integrationId);
  if (
    integration &&
    integration.assignedCollectorAccountId === authorized.account._id &&
    epoch(integration) === person.epochStartedAt
  ) {
    await ctx.db.patch(integration._id, { nextPollAt: Math.min(integration.nextPollAt ?? now, now) });
    await ctx.db.patch(person._id, { dueAt: now + 60_000, lease: undefined });
  } else await ctx.db.patch(person._id, { dueAt: undefined, lease: undefined });
}

async function availablePerson(ctx: MutationCtx, person: Person, authorized: Authorized, now: number) {
  if (person.priority === 0 && person.interestUntil <= now) {
    await ctx.db.patch(person._id, { priority: 1 });
    return false;
  }
  if (person.lease && person.lease.expiresAt > now) return false;
  const referenceAuthority = await validReferences(ctx, person, true);
  if (referenceAuthority === null) return false;
  if (!referenceAuthority) {
    await ctx.db.patch(person._id, { dueAt: undefined, lease: undefined });
    return false;
  }
  if (!(await workerScope(ctx, person, authorized.account))) {
    await refreshScope(ctx, person, authorized, now);
    return false;
  }
  const [operation, read, lease] = await Promise.all([
    ctx.db
      .query("clubOperations")
      .withIndex("by_integration_state_readyAt", (q) =>
        q.eq("integrationId", person.integrationId).eq("state", "pending").lte("readyAt", now),
      )
      .first(),
    ctx.db
      .query("clubProviderReadRequests")
      .withIndex("by_integration_state_createdAt", (q) =>
        q.eq("integrationId", person.integrationId).eq("state", "pending"),
      )
      .first(),
    ctx.db
      .query("collectorAccountLeases")
      .withIndex("by_integrationId_state", (q) => q.eq("integrationId", person.integrationId).eq("state", "active"))
      .first(),
  ]);
  if (operation || read || (lease && lease.expiresAt > now)) return false;
  return true;
}

async function reservePeopleBudget(ctx: MutationCtx, args: Worker, authorized: Authorized, now: number) {
  const windowStartedAt = Math.floor(now / 60_000) * 60_000;
  const budgets = [
    { scopeKey: "global", limit: authorized.fleet?.globalRequestsPerMinute ?? 30 },
    { scopeKey: `account:${args.collectorAccountId}`, limit: authorized.account.requestsPerMinute },
    { scopeKey: `people:account:${args.collectorAccountId}`, limit: 2 },
  ];
  const counters = await Promise.all(
    budgets.map(async (budget) => ({
      ...budget,
      row: await ctx.db
        .query("collectorRequestBudgetCounters")
        .withIndex("by_scopeKey", (q) => q.eq("scopeKey", budget.scopeKey))
        .unique(),
    })),
  );
  if (counters.some(({ row, limit }) => (row?.windowStartedAt === windowStartedAt ? row.requestCount : 0) >= limit))
    return null;
  for (const { scopeKey, row } of counters) {
    const data = {
      windowStartedAt,
      requestCount: (row?.windowStartedAt === windowStartedAt ? row.requestCount : 0) + 1,
      updatedAt: now,
    };
    if (row) await ctx.db.patch(row._id, data);
    else await ctx.db.insert("collectorRequestBudgetCounters", { scopeKey, ...data });
  }
  return windowStartedAt;
}

async function leaseCandidate(ctx: MutationCtx, args: Worker, authorized: Authorized, person: Person, now: number) {
  const windowStartedAt = await reservePeopleBudget(ctx, args, authorized, now);
  if (windowStartedAt === null) return { jobs: [] };
  const leaseToken = crypto.randomUUID();
  const integration = (await ctx.db.get(person.integrationId))!;
  await ctx.db.patch(person._id, {
    dueAt: now + 60_000,
    lease: {
      token: leaseToken,
      workerId: args.workerId,
      workerKeyHash: args.workerKeyHash,
      credentialGeneration: authorized.account.credentialGeneration,
      integrationGeneration: integration.leaseGeneration,
      expiresAt: now + 60_000,
    },
  });
  return {
    jobs: [{ personId: person._id, userId: person.userId, leaseToken, reservationWindowStartedAt: windowStartedAt }],
  };
}

export const claim = internalMutation({
  args: { ...worker, limit: v.optional(v.number()) },
  returns: v.object({
    jobs: v.array(
      v.object({
        personId: v.id("clubPeople"),
        userId: v.string(),
        leaseToken: v.string(),
        reservationWindowStartedAt: v.number(),
      }),
    ),
  }),
  handler: async (ctx, args) => {
    if (args.limit !== undefined && (!Number.isInteger(args.limit) || args.limit < 1 || args.limit > 10))
      throw new Error("Invalid people claim limit.");
    // Live provider acceptance is a release gate, independent of queue admission.
    if (process.env.VRDEX_PEOPLE_RESOLUTION_ENABLED !== "true") return { jobs: [] };
    const authorized = await workerAccount(ctx, args);
    if (!authorized || (authorized.account.cooldownUntil ?? 0) > Date.now()) return { jobs: [] };
    const now = Date.now();
    if (await operationalWorkDue(ctx, args, now)) return { jobs: [] };
    const candidates = (
      await Promise.all(
        [0, 1].map((priority) =>
          ctx.db
            .query("clubPeople")
            .withIndex("by_account_priority_due", (q) =>
              q
                .eq("collectorAccountId", args.collectorAccountId)
                .eq("priority", priority)
                .gt("dueAt", 0)
                .lte("dueAt", now),
            )
            .take(10),
        ),
      )
    ).flat();
    for (const person of candidates) {
      if (await availablePerson(ctx, person, authorized, now))
        return leaseCandidate(ctx, args, authorized, person, now);
    }
    return { jobs: [] };
  },
});

const leased = { ...worker, personId: v.id("clubPeople"), leaseToken: v.string() };

type Lease = ObjectType<typeof leased>;

function activeLease(
  person: Person | null,
  args: Lease,
  authorized: Authorized,
): person is Person & { lease: NonNullable<Person["lease"]> } {
  if (
    !person?.lease ||
    person.collectorAccountId !== args.collectorAccountId ||
    person.lease.token !== args.leaseToken ||
    person.lease.workerId !== args.workerId ||
    person.lease.workerKeyHash !== args.workerKeyHash ||
    person.lease.credentialGeneration !== authorized.account.credentialGeneration ||
    person.lease.expiresAt <= Date.now()
  )
    return false;
  return true;
}

async function leasedPerson(ctx: Ctx, args: Lease, requireSource = true) {
  const authorized = await workerAccount(ctx, args);
  const person = await ctx.db.get(args.personId);
  if (!authorized || !activeLease(person, args, authorized)) return null;
  if (requireSource && !(await workerScope(ctx, person, authorized.account))) return null;
  if (requireSource && (await ctx.db.get(person.integrationId))?.leaseGeneration !== person.lease.integrationGeneration)
    return null;
  return person;
}

const resultArgs = {
  ...leased,
  result: v.union(
    v.object({ status: v.literal("resolved"), userId: v.string(), displayName: v.string() }),
    v.object({ status: v.literal("unavailable") }),
    v.object({
      status: v.literal("transient"),
      retryAfterMs: v.optional(v.number()),
      rateLimited: v.optional(v.boolean()),
    }),
  ),
};

type ResultArgs = ObjectType<typeof resultArgs>;

async function accountCooldown(ctx: MutationCtx, args: ResultArgs, now: number) {
  let cooldownRecorded: boolean | undefined;
  if (args.result.status === "transient" && args.result.rateLimited) {
    const retryAfterMs = args.result.retryAfterMs ?? 60_000;
    if (!Number.isFinite(retryAfterMs) || retryAfterMs < 0 || !Number.isSafeInteger(Math.ceil(now + retryAfterMs)))
      throw new Error("Invalid retry interval.");
    // An attempted request still throttles its account if its source was revoked in flight.
    const leased = await leasedPerson(ctx, args, false);
    const account = leased && (await ctx.db.get(args.collectorAccountId));
    cooldownRecorded = !!account;
    if (account)
      await ctx.db.patch(account._id, {
        cooldownUntil: Math.max(account.cooldownUntil ?? 0, now + Math.max(retryAfterMs, 1000)),
        updatedAt: now,
      });
  }
  return cooldownRecorded;
}

async function scheduleRetry(
  ctx: MutationCtx,
  person: Person,
  result: Exclude<ResultArgs["result"], { status: "resolved" }>,
  now: number,
) {
  const transient = result.status === "transient";
  const retryAfterMs = result.status === "transient" ? (result.retryAfterMs ?? 0) : 0;
  if (!Number.isFinite(retryAfterMs) || retryAfterMs < 0) throw new Error("Invalid retry interval.");
  const retryAt =
    now +
    (transient
      ? Math.max(Math.min(60_000 * 2 ** Math.min(person.failures, 10), PEOPLE_DAY_MS), retryAfterMs)
      : PEOPLE_DAY_MS);
  await ctx.db.patch(person._id, {
    status: transient ? "retry" : "unavailable",
    retryAt,
    dueAt: transient ? retryAt : undefined,
    lease: undefined,
    failures: person.failures + 1,
  });
}
export const recordResult = internalMutation({
  args: resultArgs,
  returns: v.object({ accepted: v.boolean(), cooldownRecorded: v.optional(v.boolean()) }),
  handler: async (ctx, args) => {
    const person = await leasedPerson(ctx, args);
    const now = Date.now();
    const cooldownRecorded = await accountCooldown(ctx, args, now);
    if (!person) return { accepted: false, ...(cooldownRecorded !== undefined ? { cooldownRecorded } : {}) };
    if (args.result.status === "resolved") {
      if (
        normalizeVrchatTargetId(args.result.userId, "vrchat_user") !== person.userId ||
        !validPersonName(args.result.displayName)
      )
        return { accepted: false };
      await ctx.db.patch(person._id, {
        status: "resolved",
        displayName: args.result.displayName.trim(),
        observedAt: now,
        retryAt: now + PEOPLE_DAY_MS,
        dueAt: undefined,
        lease: undefined,
        failures: 0,
      });
    } else await scheduleRetry(ctx, person, args.result, now);
    return { accepted: true, ...(cooldownRecorded !== undefined ? { cooldownRecorded } : {}) };
  },
});

export const release = internalMutation({
  args: leased,
  returns: v.object({ released: v.boolean() }),
  handler: async (ctx, args) => {
    const person = await leasedPerson(ctx, args);
    if (person) await ctx.db.patch(person._id, { lease: undefined, dueAt: Math.max(Date.now(), person.retryAt) });
    return { released: !!person };
  },
});
