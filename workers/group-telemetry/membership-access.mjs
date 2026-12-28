export function canReadMembershipAudit(assignment, authority, expectedUserId, now) {
  if (
    assignment.namedMembershipCollectionEnabled === false ||
    !assignment.enabledFeatures?.includes("analytics")
  )
    return false;
  if (
    !authority ||
    authority.groupId !== assignment.vrchatGroupId ||
    authority.userId !== expectedUserId ||
    authority.membershipStatus !== "member"
  )
    return false;
  if (now !== undefined && (now < authority.observedAt || now - authority.observedAt > 60_000))
    return false;
  return authority.permissions.some((value) => value === "*" || value === "group-audit-view");
}

export function membershipScope(assignment) {
  return {
    integrationId: assignment.integrationId,
    fencingToken: assignment.fencingToken,
    epochStartedAt: assignment.epochStartedAt,
    groupId: assignment.vrchatGroupId,
  };
}

export function auditPageBudget(assignment, accountBudget, integrationBudget, clock) {
  const now = clock();
  const delay = Math.max(accountBudget.retryAfterMs(1, now), integrationBudget.retryAfterMs(1, now));
  return {
    retryAt: delay > 0 ? now + delay : undefined,
    request: {
      integrationId: assignment.integrationId,
      fencingToken: assignment.fencingToken,
      requestCount: 1,
      now,
    },
    consume(sentAt) {
      return (
        Math.floor(sentAt / 60_000) === Math.floor(now / 60_000) &&
        accountBudget.tryConsume(1, sentAt) &&
        integrationBudget.tryConsume(1, sentAt)
      );
    },
  };
}
