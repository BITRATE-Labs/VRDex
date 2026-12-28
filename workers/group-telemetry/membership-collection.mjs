import { ClubProvider } from "./club-provider.mjs";
import { normalizeMembershipAuditPage } from "./membership-audit.mjs";
import { auditPageBudget, canReadMembershipAudit, membershipScope } from "./membership-access.mjs";

async function resumeScan(control, scope, assignment, catchupEndAt, stopped) {
  let scan = await control.send("membership_scan_resume", scope);
  if (stopped()) return null;
  if (!scan || scan.complete) {
    const startAt = Math.max(
      assignment.epochStartedAt,
      scan ? scan.endAt - 5 * 60_000 : assignment.epochStartedAt,
    );
    const endAt = Math.min(catchupEndAt, startAt + 31 * 86400_000);
    if (endAt <= startAt || (scan && endAt <= scan.endAt)) return null;
    await control.send("membership_scan_begin", { ...scope, startAt, endAt });
    scan = await control.send("membership_scan_resume", scope);
  }
  return scan;
}

async function reservePage({ assignment, accountBudget, integrationBudget, control, clock, stopped }) {
  const budget = auditPageBudget(assignment, accountBudget, integrationBudget, clock);
  if (budget.retryAt !== undefined) return { collected: false, retryAt: budget.retryAt };
  const reservation = await control.send("budget", budget.request);
  if (!reservation?.granted)
    return {
      collected: false,
      ...(reservation?.reason !== "unavailable" && Number.isFinite(reservation?.retryAt)
        ? { retryAt: reservation.retryAt }
        : {}),
    };
  const sentAt = clock();
  if (stopped() || !budget.consume(sentAt)) return { collected: false };
  return null;
}

/** One durable audit page per leased poll, leaving other work a bounded request share. */
export async function collectMembershipPage({
  assignment,
  authority,
  provider,
  control,
  expectedUserId,
  accountBudget,
  integrationBudget,
  requestBudgeted = false,
  clock = Date.now,
  shouldStop = () => false,
  deadline = clock() + 240_000,
  catchupEndAt = clock() - 60_000,
}) {
  if (!canReadMembershipAudit(assignment, authority, expectedUserId, clock()))
    return { collected: false };
  const stopped = () =>
    shouldStop() ||
    clock() >= deadline ||
    clock() < authority.observedAt ||
    clock() - authority.observedAt > 60_000;
  if (stopped()) return { collected: false };
  const scope = membershipScope(assignment);
  const scan = await resumeScan(control, scope, assignment, catchupEndAt, stopped);
  if (!scan || scan.complete || stopped()) return { collected: false };
  if (scan.phase === "finalize") {
    await control.send("membership_scan_finalize", {
      ...scope,
      scanId: scan.scanId,
      pageNumber: scan.nextPage,
    });
    return { collected: true };
  }
  if (!requestBudgeted) {
    const rejection = await reservePage({
      assignment,
      accountBudget,
      integrationBudget,
      control,
      clock,
      stopped,
    });
    if (rejection) return rejection;
  }
  if (stopped()) return { collected: false };
  const result = await new ClubProvider({
    client: provider,
    groupId: assignment.vrchatGroupId,
    expectedUserId,
    clock,
  }).readPage("audit", {
    n: 100,
    offset: scan.nextOffset,
    startDate: new Date(scan.startAt).toISOString(),
    endDate: new Date(scan.endAt).toISOString(),
  });
  const events = normalizeMembershipAuditPage(result.items, {
    groupId: scope.groupId,
    startAt: scan.startAt,
    endAt: scan.endAt,
  });
  await control.send("membership_scan_page", {
    ...scope,
    scanId: scan.scanId,
    pageNumber: scan.nextPage,
    phase: scan.phase,
    events,
    rawAuditIds: result.items.map((item) => item.id),
    sourceCount: result.items.length,
    exhausted: result.nextOffset === null,
  });
  return { collected: true };
}
