import { boundedFetch } from "./_boundedFetch";
import type { Doc, Id } from "./_generated/dataModel";
import { internalAction, internalMutation, type MutationCtx } from "./_generated/server";
import { requireSecureOutboundUrl } from "./_secureUrl";
import { vrclinkingSecretNameForRow } from "./_vrclinkingSecretRef";
import {
  ABANDONED_RESERVATION_REASON,
  OVERDUE_CLEANUP_MAX_EXAMINED,
  OVERDUE_CLEANUP_SCAN_LIMIT,
  PENDING_DELEGATION_TTL_MS,
  optionalEnv,
  retirableSecretNames,
  writerMayStillBeRunning,
} from "./vrclinkingCredentials.policy";
import { v } from "convex/values";

/**
 * The same discard, authorized by the server rather than the browser session.
 *
 * `abandonCredential` needs a live session, and the case it most needs to cover
 * is the one where that session has just died: an expiry between storing the key
 * and activating it makes activation fail, and then makes cleanup fail for the
 * same reason. The key stays with nothing pointing at it, and after a revocation
 * there may never be another reservation for that guild to sweep it.
 *
 * Internal, so only the route can call it, and it takes the credential id the
 * route already holds from its own reservation — it cannot be pointed at a row
 * the caller did not create in this request.
 */
export const abandonCredentialAsServer = internalMutation({
  args: { credentialId: v.id("communityVrclinkingCredentials") },
  handler: async (ctx, args) => {
    const eligibility = await inspectReservation(ctx, args.credentialId);

    // Gone entirely, which a revoke racing this request can do: it cancels the
    // reservation, the DELETE route retires the name — successfully, because the
    // write had not landed yet — and confirmation deletes the row. The caller
    // still holds the name and has to finish the job.
    if (!eligibility.pending) return eligibility.result;
    return abandonReservation(ctx, eligibility.pending);
  },
});

/**
 * Confirm retirement without a browser session, for the same reason.
 */
export const confirmSecretsRetiredAsServer = internalMutation({
  args: { credentialIds: v.array(v.id("communityVrclinkingCredentials")) },
  handler: async (ctx, args) => {
    return confirmRetirements(ctx, args.credentialIds);
  },
});

/**
 * Claim and report every cleanup obligation nobody is coming back for.
 *
 * A mutation, not a query, because claiming and selecting have to be one
 * transaction: an expired reservation is moved out of `pending` before its name
 * is handed out, exactly as `reserveCredential` does, so a writer that surfaces
 * afterwards cannot activate the row whose key is being deleted.
 *
 * Covers three populations, which earlier versions each missed one of:
 *
 * - expired reservations whose POST died after writing the key;
 * - cancelled reservations past their writer window;
 * - genuine revocations and replacements whose `DeleteSecret` failed transiently,
 *   which are otherwise retried only if the owner touches that guild again.
 *
 * Selected through `by_secretRetiredAt_createdAt`, so the scan cap applies to
 * rows that are actually obligations. Capping a broader scan first let retired
 * history at the head of the index starve the sweep indefinitely.
 *
 * Two caps, not one, and they count different things.
 * `OVERDUE_CLEANUP_SCAN_LIMIT` bounds the batch and is applied to obligations —
 * rows that survived the liveness guard and will actually have a key deleted.
 * `OVERDUE_CLEANUP_MAX_EXAMINED` bounds the read. Neither is a wall, because
 * every row a pass looks at and does not hand out is stamped and sorts behind
 * the rows it has not reached, so consecutive sweeps advance instead of
 * restarting into the same head.
 */
export const claimOverdueSecretCleanups = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    const { examined, overdue } = await scanOverdueCredentials(ctx, now);

    // Grouped by guild so the legacy-name liveness guard sees every row that
    // could still be resolving through a shared guild-scoped name.
    const byGuild = new Map<string, Doc<"communityVrclinkingCredentials">[]>();

    for (const row of overdue) {
      byGuild.set(row.guildId, [...(byGuild.get(row.guildId) ?? []), row]);
    }

    const obligations: {
      row: Doc<"communityVrclinkingCredentials">;
      credentialId: Id<"communityVrclinkingCredentials">;
      secretName: string;
    }[] = [];

    for (const [guildId, rows] of byGuild) {
      const retirable = new Set(await retirableSecretNames(ctx, guildId, rows));

      for (const row of rows) {
        const secretName = vrclinkingSecretNameForRow(row);

        if (retirable.has(secretName)) {
          obligations.push({ row, credentialId: row._id, secretName });
        }
      }
    }

    // Capped here rather than on the scan, because the two populations are not
    // the same one. A legacy row whose guild-scoped name another profile still
    // resolves through is due, is selected, and is then withheld by the guard
    // above — and it never settles, so it is due again tomorrow. Counting those
    // against the batch let fifty of them at the head of the index fill every
    // sweep with rows that produce no work, while per-credential obligations
    // behind them kept their keys forever.
    const batch = obligations.slice(0, OVERDUE_CLEANUP_SCAN_LIMIT);
    const handedOut = new Set(batch.map(({ credentialId }) => credentialId));

    // Claimed before their names go anywhere — and only the names actually going
    // anywhere. A candidate that was withheld is not being handed out, so there
    // is nothing to claim it against, and leaving it pending keeps the write
    // bounded by the batch rather than by how far the scan had to reach.
    await Promise.all(
      batch
        .filter(({ row }) => row.state === "pending")
        .map(({ credentialId }) =>
          ctx.db.patch(credentialId, {
            state: "revoked",
            revokedAt: now,
            revokedReason: ABANDONED_RESERVATION_REASON,
            updatedAt: now,
          }),
        ),
    );

    // Everything this pass looked at and did not hand out moves behind the rows
    // it has not reached yet. That is the whole reason the scan orders by this
    // stamp: a row the guard withholds is due forever, and without being moved
    // it would lead the index again tomorrow and every day after.
    //
    // The batch is deliberately not stamped. Those rows leave the index when the
    // route confirms their retirement, and if that confirmation never lands they
    // *should* lead the next scan — that is the retry, and the only one they get.
    await Promise.all(
      examined.filter((row) => !handedOut.has(row._id)).map((row) => ctx.db.patch(row._id, { lastCleanupScanAt: now })),
    );

    return batch.map(({ credentialId, secretName }) => ({ credentialId, secretName }));
  },
});

/**
 * Hand those obligations to the one party that can act on them.
 *
 * Convex cannot reach the secret store, so the web app does the deleting and the
 * confirming. Inert without both variables, which is the state every deployment
 * that has never delegated a key is in — including, today, all of them.
 */
export const sweepAbandonedDelegationKeys = internalAction({
  args: {},
  handler: async () => {
    const url = optionalEnv("VRCLINKING_CLEANUP_URL");
    const token = optionalEnv("VRCLINKING_CLEANUP_TOKEN");

    if (url === undefined || token === undefined) {
      return { swept: 0, configured: false };
    }

    // A trigger, not a payload. Claiming here and posting the names meant the
    // route deleted whatever the body said, so the bearer alone was authority to
    // schedule `DeleteSecret` on any delegated-credential name a caller could
    // spell. The route claims them itself now, through the admin credential it
    // already needs to confirm them — this only decides when.
    const response = await boundedFetch(requireSecureOutboundUrl(url, "cleanup_url"), {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
    });

    const retired: unknown =
      response.ok && typeof response.body === "object" && response.body !== null
        ? (response.body as { retired?: unknown }).retired
        : undefined;

    // Left for the next run rather than reported: a sweep has no caller waiting
    // on it, and the rows stay unretired, which is the durable retry handle this
    // exists to preserve.
    return { swept: typeof retired === "number" ? retired : 0, configured: true };
  },
});

async function scanOverdueCredentials(ctx: MutationCtx, now: number) {
  // Per non-active state, because `secretRetiredAt` is also unset on every
  // *active* delegation — a deployment with fifty live keys would otherwise
  // fill the batch with rows that are not obligations and hand the sweep
  // nothing, forever.
  //
  // Scanned past, because a row can be an obligation by state and still be
  // withheld by the legacy-name liveness guard: another profile is still
  // resolving through the shared guild-scoped name. Those rows never settle —
  // nothing retires them, so nothing stamps `secretRetiredAt` and they stay in
  // this index forever.
  //
  // Which is why the scan orders by its own stamp and not by `createdAt`.
  // Ordered by age, every sweep restarted into the same head: a scan cap moved
  // the wall from one batch to `OVERDUE_CLEANUP_MAX_EXAMINED`, but that many
  // permanently withheld rows still meant every daily run examined the same
  // ones and reached nothing behind them. Stamping every row a pass considers
  // — eligible or not — is what `lastRotatedAt` already does one field over,
  // and for exactly this reason.
  //
  // Streaming rather than paging is the other half. A `.gt()` cursor on
  // `createdAt` was not unique, so advancing past the last row of a page
  // skipped every row sharing its millisecond; iterating the index has no
  // cursor to collide.
  const overdue: Doc<"communityVrclinkingCredentials">[] = [];
  const examined: Doc<"communityVrclinkingCredentials">[] = [];

  for (const state of ["pending", "revoked"] as const) {
    let seen = 0;

    for await (const row of ctx.db
      .query("communityVrclinkingCredentials")
      .withIndex("by_state_secretRetiredAt_lastCleanupScanAt", (q) =>
        q.eq("state", state).eq("secretRetiredAt", undefined),
      )) {
      seen += 1;
      examined.push(row);

      if (row.createdAt + PENDING_DELEGATION_TTL_MS <= now && !writerMayStillBeRunning(row, now)) {
        overdue.push(row);
      }

      if (seen >= OVERDUE_CLEANUP_MAX_EXAMINED) {
        break;
      }
    }
  }
  return { examined, overdue };
}

type Credential = Doc<"communityVrclinkingCredentials">;
export async function inspectReservation(ctx: MutationCtx, credentialId: Credential["_id"]) {
  const pending = await ctx.db.get(credentialId);
  if (!pending || !canAbandonReservation(pending))
    return { pending: null, result: { abandoned: false, missing: pending === null, secretName: null } };
  return { pending };
}

function canAbandonReservation(pending: Credential) {
  return (
    pending.state === "pending" ||
    (pending.state === "revoked" && pending.revokedReason === ABANDONED_RESERVATION_REASON)
  );
}
export async function abandonReservation(ctx: MutationCtx, pending: Credential) {
  const now = Date.now();
  // Claimed, not merely reported. A response lost before the mutation
  // committed leaves the row readable as `pending`, so answering read-only let
  // the route schedule its key for deletion while the delayed activation could
  // still promote that same row and revoke its predecessor. Moving it out of
  // `pending` — the only state activation accepts — closes that, exactly as
  // the stale sweep does.
  if (pending.state === "pending") {
    await ctx.db.patch(pending._id, {
      state: "revoked",
      revokedAt: now,
      revokedReason: ABANDONED_RESERVATION_REASON,
      updatedAt: now,
    });
  }

  const [retirable] = await retirableSecretNames(ctx, pending.guildId, [pending]);

  return { abandoned: true, missing: false, secretName: retirable ?? null };
}
export async function confirmRetirements(
  ctx: MutationCtx,
  credentialIds: Id<"communityVrclinkingCredentials">[],
  profileId?: Id<"profiles">,
) {
  const rows = (await Promise.all(credentialIds.map((id) => ctx.db.get(id)))).filter(
    (row): row is Credential =>
      row !== null && (profileId === undefined || row.communityProfileId === profileId) && row.state !== "active",
  );
  const now = Date.now();

  // Stamped, never deleted. The row is the only thing its key's name can be
  // derived from, so deleting it on confirmation destroyed the retry handle at
  // exactly the moment a concurrent write might still be creating that key —
  // and a later reservation could then neither find nor reconstruct it.
  //
  // A reservation that never delegated anything is moved out of `pending` at
  // the same time, so the stale sweep stops offering it. Both end up inert:
  // `listCredentials` shows active rows only, and the unretired sweep skips
  // anything already stamped.
  //
  // Except while its writer might still be running. Deleting a key that does
  // not exist yet succeeds — idempotently, and correctly — so a revoke racing
  // a reservation can retire a name moments before the POST creates it. The
  // stamp would then suppress the only durable handle to a live provider key.
  // A cancelled reservation stays unretired until its writer is presumed gone,
  // which is what the TTL means, and the unretired sweep keeps offering it
  // until then.
  await Promise.all(
    rows.map((row) => {
      const pendingWriter = writerMayStillBeRunning(row, now);

      // Settled and never a delegation: delete rather than stamp. Keeping
      // every aborted write forever is not audit history — nobody delegated
      // anything — and `reserveCredential` reads all of a profile's revoked
      // rows before filtering, so enough of them would eventually put that
      // query past Convex's read limits and block delegation changes outright.
      //
      // A genuine revocation is history and stays. The window where a writer
      // might still be running is the one time an abandoned row must survive,
      // because it is the only handle on a key that may be arriving.
      if (!pendingWriter && (row.state === "pending" || row.revokedReason === ABANDONED_RESERVATION_REASON)) {
        return ctx.db.delete(row._id);
      }

      return ctx.db.patch(row._id, {
        ...(pendingWriter ? {} : { secretRetiredAt: now }),
        updatedAt: now,
        ...(row.state === "pending"
          ? {
              state: "revoked" as const,
              revokedAt: now,
              revokedReason: ABANDONED_RESERVATION_REASON,
            }
          : {}),
      });
    }),
  );

  return { confirmed: rows.length };
}
