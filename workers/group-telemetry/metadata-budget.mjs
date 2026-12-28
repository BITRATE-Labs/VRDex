export function metadataAvailable(accountBudget, metadataBudget, isStopping, clock) {
  return (
    !isStopping() &&
    accountBudget.retryAfterMs(1, clock()) === 0 &&
    metadataBudget.retryAfterMs(1, clock()) === 0
  );
}

export async function recordMetadataCooldown(control, error, clock) {
  const retryAfterMs = Math.min(Math.max(error.retryAfterMs ?? 60_000, 1_000), 5 * 60_000);
  // Publish the account cooldown before ending this failed attempt.
  // Keep the lease for recovery if that shared cooldown cannot be recorded.
  const cooldown = await control
    .send("proof_rate_limit", { retryAfterMs, now: clock() })
    .catch(() => null);
  return { retryAfterMs, recorded: cooldown?.recorded === true };
}
