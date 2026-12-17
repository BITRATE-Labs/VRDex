import { ClubProvider } from "./club-provider.mjs";
import { normalizeMembershipAuditPage } from "./membership-audit.mjs";
import { auditPageBudget, canReadMembershipAudit, membershipScope } from "./membership-access.mjs";

function validRecoveryPage(job) {
  return (
    Number.isSafeInteger(job.nextOffset) &&
    job.nextOffset >= 0 &&
    job.nextOffset < 10000 &&
    Number.isSafeInteger(job.pages) &&
    job.pages >= 0 &&
    job.pages < 100
  );
}

function recoveryEvents(result, scope, job) {
  const idCounts = new Map(),
    candidates = [];
  for (const item of result.items) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    if (typeof item.id === "string" && item.id && item.id.length <= 200)
      idCounts.set(item.id, (idCounts.get(item.id) ?? 0) + 1);
    try {
      candidates.push(
        ...normalizeMembershipAuditPage([item], {
          groupId: scope.groupId,
          startAt: job.startAt,
          endAt: job.endAt,
        }),
      );
    } catch (error) {
      if (error?.category !== "schema_drift") throw error;
    }
  }
  // Recovery skips ambiguous/invalid candidates but charges every returned raw entry.
  const events = candidates.filter((item) => idCounts.get(item.auditId) === 1);
  return { events, rawAuditIds: [...idCounts.keys()] };
}

async function submitRecoveryPage({ control, claim, scope, job, provider, expectedUserId, clock }) {
  try {
    const result = await new ClubProvider({
      client: provider,
      groupId: scope.groupId,
      expectedUserId,
      clock,
    }).readPage("audit_recovery", {
      n: Math.min(100, 10000 - job.nextOffset),
      offset: job.nextOffset,
      startDate: new Date(job.startAt).toISOString(),
      endDate: new Date(job.endAt).toISOString(),
    });
    const { events, rawAuditIds } = recoveryEvents(result, scope, job);
    const accepted = await control.send("membership_recovery_page", {
      ...claim,
      offset: job.nextOffset,
      events,
      rawAuditIds,
      sourceCount: result.items.length,
      exhausted: result.nextOffset === null,
    });
    return { recovered: accepted?.accepted === true };
  } catch (error) {
    await control
      .send("membership_recovery_failure", {
        ...claim,
        ...(error?.category === "rate_limit"
          ? {
              rateLimited: true,
              ...(Number.isFinite(error.retryAfterMs) ? { retryAfterMs: error.retryAfterMs } : {}),
            }
          : {}),
      })
      .catch(() => undefined);
    throw error;
  }
}

function deniedReservation(reservation, clock) {
  return {
    recovered: false,
    ...(reservation?.reason === "budget_exhausted" &&
    Number.isFinite(reservation.retryAt) &&
    reservation.retryAt > clock()
      ? { retryAt: reservation.retryAt }
      : {}),
  };
}

async function readClaimedRecoveryPage({
  assignment,
  scope,
  job,
  control,
  clock,
  stopped,
  accountBudget,
  integrationBudget,
  provider,
  expectedUserId,
}) {
  const claim = { ...scope, recoveryId: job.recoveryId, expectedRevision: job.revision };
  const budget = auditPageBudget(assignment, accountBudget, integrationBudget, clock);
  if (budget.retryAt !== undefined) return { recovered: false, retryAt: budget.retryAt };
  const reservation = await control.send("budget", budget.request);
  if (stopped()) return { recovered: false };
  if (!reservation?.granted) return deniedReservation(reservation, clock);
  if (!(await control.send("membership_recovery_check", claim))?.current || stopped())
    return { recovered: false };
  if (!budget.consume(clock())) return { recovered: false };
  return submitRecoveryPage({ control, claim, scope, job, provider, expectedUserId, clock });
}

/** One supplementary page, after normal collection, under its current lease. */
export async function recoverMembershipPage({
  assignment,
  authority,
  provider,
  control,
  expectedUserId,
  accountBudget,
  integrationBudget,
  clock = Date.now,
  shouldStop = () => false,
  deadline = clock() + 240_000,
}) {
  const stopped = () =>
    shouldStop() ||
    clock() >= deadline ||
    !authority ||
    clock() < authority.observedAt ||
    clock() - authority.observedAt > 60_000;
  if (stopped() || !canReadMembershipAudit(assignment, authority, expectedUserId))
    return { recovered: false };
  const scope = membershipScope(assignment);
  const job = await control.send("membership_recovery_claim", scope);
  if (!job || stopped() || !validRecoveryPage(job)) return { recovered: false };
  return readClaimedRecoveryPage({
    assignment,
    scope,
    job,
    control,
    clock,
    stopped,
    accountBudget,
    integrationBudget,
    provider,
    expectedUserId,
  });
}
