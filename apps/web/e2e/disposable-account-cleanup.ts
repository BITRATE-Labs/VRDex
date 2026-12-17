import type { ClerkTestAccount, drainClerkTestAccountData } from "./clerk-auth";

export function disposableTarget(
  account: ClerkTestAccount | undefined,
  reservedEmail: string | undefined,
) {
  return account ?? (reservedEmail ? { email: reservedEmail } : undefined);
}

type AccountDrain = Awaited<ReturnType<typeof drainClerkTestAccountData>>;

// A signed-in browser can still provision the row. Once the browser is
// closed, require a deletion and a clean follow-up pass for those accounts.
// For accounts that never signed in, a clean pass is enough.
export function accountDataSettled(
  browserStopped: boolean,
  authenticated: boolean,
  { cleaned, drained }: Pick<AccountDrain, "cleaned" | "drained">,
) {
  return browserStopped && (authenticated ? cleaned && drained : drained);
}
