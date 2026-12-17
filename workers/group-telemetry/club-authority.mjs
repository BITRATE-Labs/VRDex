import { ClubProvider } from "./club-provider.mjs";
import { membershipRoleObservations } from "./membership-roles.mjs";

function deniedReadiness(reservation, clock) {
  return {
    refreshed: false,
    ...(reservation?.reason === "budget_exhausted" &&
    Number.isFinite(reservation.retryAt) &&
    reservation.retryAt > clock()
      ? { retryAt: reservation.retryAt }
      : {}),
  };
}

function eligibleForReadiness(assignment, accountBudget, integrationBudget) {
  return (
    assignment.state === "active" &&
    Number.isFinite(assignment.epochStartedAt) &&
    !(accountBudget.limit < 2 || integrationBudget.limit < 2)
  );
}

async function recordAuthority(snapshot, lease, assignment, control) {
  const { groupId, userId, ownerUserId, membershipStatus, permissions, observedAt } = snapshot;
  const recorded = await control.send("club_authority", {
    ...lease,
    epochStartedAt: assignment.epochStartedAt,
    authority: { groupId, userId, ownerUserId, membershipStatus, permissions, observedAt },
    roles: membershipRoleObservations(snapshot.roles),
  });
  if (recorded?.recorded !== true) return { refreshed: false };
  return {
    refreshed: true,
    authority: { groupId, userId, ownerUserId, membershipStatus, permissions, observedAt },
  };
}

/** Refresh connection readiness within the current integration lease and shared request budget. */
export async function refreshClubAuthority({
  assignment,
  provider,
  control,
  expectedUserId,
  accountBudget,
  integrationBudget,
  clock = Date.now,
  shouldStop = () => false,
  deadline = Infinity,
}) {
  const stopped = () => shouldStop() || clock() >= deadline;
  if (stopped() || !eligibleForReadiness(assignment, accountBudget, integrationBudget))
    return { refreshed: false };
  const now = clock();
  const retryAfterMs = Math.max(
    accountBudget.retryAfterMs(2, now),
    integrationBudget.retryAfterMs(2, now),
  );
  if (retryAfterMs > 0) return { refreshed: false, retryAt: now + retryAfterMs };
  const lease = { integrationId: assignment.integrationId, fencingToken: assignment.fencingToken };
  const reservation = await control.send("budget", { ...lease, requestCount: 2, now });
  if (reservation?.granted) {
    accountBudget.tryConsume(2, now);
    integrationBudget.tryConsume(2, now);
  }
  if (stopped()) return { refreshed: false };
  if (!reservation?.granted) return deniedReadiness(reservation, clock);
  const snapshot = await new ClubProvider({
    client: provider,
    groupId: assignment.vrchatGroupId,
    expectedUserId,
    clock,
  }).readAuthority({ shouldStop: stopped });
  if (!snapshot || stopped()) return { refreshed: false };
  return recordAuthority(snapshot, lease, assignment, control);
}
