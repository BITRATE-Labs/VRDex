import { expireVerification } from "./profileClaims.expiry";
import { enqueueAttemptResolution } from "./_claimAnalytics";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { internalMutation, type MutationCtx } from "./_generated/server";
import {
  PROOF_CHECK_COOLDOWN_MS,
  PROOF_CHECK_SCAN_LIMIT,
  PROOF_POLL_HEARTBEAT_WRITE_MS,
  boundedWorkerId,
  normalizedOptionalReleaseSha,
  recordProviderCheck,
} from "./communityTelemetry.policy";
import { ConvexError, v } from "convex/values";

/**
 * Hand the collector a batch of pending VRChat proof attempts to look for.
 *
 * Ordered by `lastCheckedAt` ascending so untouched attempts go first and the
 * rest rotate, and stamped on claim so a batch is not immediately re-served.
 * Only the target id and proof code leave the control plane.
 */
export const claimPendingProofChecks = internalMutation({
  args: {
    collectorAccountId: v.string(),
    workerId: v.string(),
    releaseSha: v.optional(v.string()),
    limit: v.optional(v.number()),
    now: v.number(),
  },
  handler: async (ctx, args) => {
    const accountId = ctx.db.normalizeId("collectorAccounts", args.collectorAccountId);
    if (!accountId) return { attempts: [] };
    const account = await ctx.db.get(accountId);
    // `cooldownUntil` too, matching `reserveRequestBudget` and
    // `reserveProofRequestBudget`. Provider backoff leaves `state: "ready"`, so
    // checking state alone kept serving proof work to an account that is
    // supposed to be standing down — and stamped those attempts into their own
    // cooldown on the way.
    if (!account || account.state !== "ready" || account.killSwitchEnabled || (account.cooldownUntil ?? 0) > args.now) {
      return { attempts: [] };
    }

    const fleet = await ctx.db
      .query("collectorFleetSettings")
      .withIndex("by_key", (q) => q.eq("key", "global"))
      .first();
    if (fleet?.killSwitchEnabled) return { attempts: [] };

    // This is the backward-compatible proof-path heartbeat. It is stamped only
    // after every account and fleet gate passes, even when the queue is empty.
    // A generic process heartbeat cannot prove that an obsolete release
    // reached this protocol.
    const workerReleaseSha = normalizedOptionalReleaseSha(args.releaseSha);
    if (
      (account.lastProofPollAt ?? 0) <= args.now - PROOF_POLL_HEARTBEAT_WRITE_MS ||
      (workerReleaseSha !== undefined && account.lastProofPollReleaseSha !== workerReleaseSha)
    ) {
      await ctx.db.patch(accountId, {
        lastProofPollAt: args.now,
        ...(workerReleaseSha === undefined ? {} : { lastProofPollReleaseSha: workerReleaseSha }),
        updatedAt: args.now,
      });
    }

    const limit = Math.max(1, Math.min(args.limit ?? 5, 25));
    const workerId = boundedWorkerId(args.workerId);
    // Select collector-eligible target types through the index. Scanning all
    // pending attempts and filtering afterwards let vrclinking rows, which are
    // never stamped, hold the head of the window permanently and starve the
    // queue once enough of them existed.
    const scanned = await Promise.all(
      (["vrchat_user", "vrchat_group"] as const).map((targetType) =>
        ctx.db
          .query("profileVerificationAttempts")
          .withIndex("by_state_targetType_lastCheckedAt", (q) => q.eq("state", "pending").eq("targetType", targetType))
          .take(PROOF_CHECK_SCAN_LIMIT),
      ),
    );
    // Expired rows sit in this index until the hourly sweeper clears them, and
    // never-checked ones sort to the head, so a backlog of them could fill the
    // scan window and starve live attempts. Settle the ones this scan trips
    // over so they leave the pending index immediately rather than accumulating.
    const scannedFlat = scanned.flat();
    await Promise.all(
      scannedFlat
        .filter((attempt) => attempt.expiresAt <= args.now)
        .map((attempt) => expireVerification(ctx, attempt, args.now)),
    );

    const due = scannedFlat
      .filter(
        (attempt) =>
          attempt.expiresAt > args.now &&
          (attempt.lastCheckedAt === undefined || attempt.lastCheckedAt <= args.now - PROOF_CHECK_COOLDOWN_MS),
      )
      // Creation order breaks the tie, and has to. Never-checked rows all carry
      // the same `?? 0`, and `scannedFlat` holds every `vrchat_user` row before
      // every `vrchat_group` one; a stable sort over equal keys therefore
      // handed each batch nothing but user proofs, and under sustained
      // user-proof traffic group proofs could sit unpolled until they expired.
      .sort(
        (left, right) =>
          (left.lastCheckedAt ?? 0) - (right.lastCheckedAt ?? 0) || left._creationTime - right._creationTime,
      )
      .slice(0, limit);

    await Promise.all(
      due.map(async (attempt) => {
        await ctx.db.patch(attempt._id, {
          lastCheckedAt: args.now,
          lastCheckedByCollectorAccountId: accountId,
          firstDispatchedAt: attempt.firstDispatchedAt ?? args.now,
          lastDispatchedAt: args.now,
          dispatchCount: (attempt.dispatchCount ?? 0) + 1,
          lastDispatchedByWorkerId: workerId,
          updatedAt: args.now,
        });
      }),
    );

    return {
      attempts: due.map((attempt) => ({
        attemptId: attempt._id,
        targetType: attempt.targetType,
        targetExternalId: attempt.targetExternalId,
        proofCode: attempt.proofCode,
      })),
    };
  },
});

/**
 * Record a collector proof check. A negative result is not a failure: the owner
 * may simply not have posted the code yet, so the attempt stays pending until
 * it expires.
 */
export const recordProofCheckResult = internalMutation({
  args: {
    collectorAccountId: v.string(),
    attemptId: v.id("profileVerificationAttempts"),
    found: v.boolean(),
    releaseSha: v.optional(v.string()),
    // The key digest this request authenticated with. `http.ts` checks it
    // before reading the body, so a caller holding the body open across a key
    // rotation could still land a verdict on a credential that no longer
    // exists. Re-checked at the point the verdict actually grants ownership.
    workerKeyHash: v.string(),
    now: v.number(),
  },
  handler: async (ctx, args) => {
    const accountId = ctx.db.normalizeId("collectorAccounts", args.collectorAccountId);
    if (!accountId) return { state: "unauthorized" as const };

    const attempt = await ctx.db.get(args.attemptId);
    if (attempt === null || attempt.state !== "pending") {
      return { state: "not_pending" as const };
    }

    // A verdict is only accepted from the collector this attempt was served to.
    // Without this, any authorized worker key could assert `found` for any
    // pending attempt and mint ownership without reading VRChat.
    //
    // What this does not do — and cannot: a single compromised worker key can
    // still call `claimProofBatch` to have an attempt served to itself and then
    // report `found` on it. The fleet is a trusted oracle by construction; the
    // control plane has no independent view of VRChat to check a verdict
    // against, so no check inside this mutation can make one credential's word
    // less than its word. The bounds that do exist are elsewhere:
    //
    //   - It cannot invent attempts. Only a signed-in account can start one,
    //     for a profile it is claiming, so a leaked key can forge the *reading*
    //     of a proof, never the claimant.
    //   - It cannot reach `claimed_verified`. That needs the target already
    //     linked to the profile by somebody other than the claimant
    //     (`assetBacksThisProfile` in `recordVrchatProofVerification`), which
    //     no worker key can produce.
    //   - Operators can revoke it: per-account and fleet kill switches are
    //     re-read below, account state is checked, and the key is stored only
    //     as a digest so rotation is a single re-registration.
    //
    // Closing the residual gap means multi-party attestation — a verdict from a
    // collector account other than the one served — which doubles provider load
    // for every proof. That is a product decision, not a fix to make here.
    if (attempt.lastCheckedByCollectorAccountId !== accountId) {
      return { state: "unauthorized" as const };
    }

    // Re-check the stop switches here rather than trusting the batch that was
    // issued earlier. A kill switch flipped mid-flight must prevent new
    // verified ownership, otherwise the emergency stop only stops reads while
    // in-flight verdicts keep granting.
    const [fleet, account] = await Promise.all([
      ctx.db
        .query("collectorFleetSettings")
        .withIndex("by_key", (q) => q.eq("key", "global"))
        .first(),
      ctx.db.get(accountId),
    ]);

    // `state` too, not just the kill switches: authorization and this mutation
    // are separate transactions, so a concurrent 401 report or an operator
    // moving the account to quarantined/retiring lands in that window and must
    // not still grant verified ownership.
    //
    // Deliberately not `cooldownUntil`, which the claim path does check. That
    // is provider backoff — a throughput signal, not a trust one. This verdict
    // was obtained from a read that was authorized when it happened, so
    // discarding it would throw away real work and send the attempt back to
    // pending for no safety gain.
    if (
      fleet?.killSwitchEnabled ||
      account === null ||
      account.killSwitchEnabled ||
      account.state !== "ready" ||
      // Rotation supersedes anything in flight. `http.ts` authenticated this
      // request before reading its body, so a caller holding that body open
      // across a re-registration could otherwise land a verdict — and grant
      // ownership — on a key an operator had already replaced.
      account.workerKeyHash !== args.workerKeyHash
    ) {
      return { state: "unauthorized" as const };
    }
    const workerReleaseSha = normalizedOptionalReleaseSha(args.releaseSha);

    await recordProviderCheck(ctx, {
      attempt,
      accountId,
      outcome: args.found ? "found" : "not_found",
      now: args.now,
      workerReleaseSha,
    });

    if (attempt.expiresAt <= args.now) {
      return expireVerification(ctx, attempt, args.now);
    }

    if (!args.found) {
      return { state: "pending" as const };
    }

    return settleFoundProof(ctx, attempt, args.now);
  },
});

/**
 * Record a provider request that returned no proof verdict. These outcomes are
 * operational only and never settle an attempt or grant ownership.
 */
export const recordProofCheckOutcome = internalMutation({
  args: {
    collectorAccountId: v.string(),
    attemptId: v.id("profileVerificationAttempts"),
    outcome: v.union(
      v.literal("rate_limited"),
      v.literal("auth_required"),
      v.literal("provider_unavailable"),
      v.literal("control_plane_error"),
    ),
    workerKeyHash: v.string(),
    releaseSha: v.optional(v.string()),
    now: v.number(),
  },
  handler: async (ctx, args) => {
    const accountId = ctx.db.normalizeId("collectorAccounts", args.collectorAccountId);
    if (!accountId) return { recorded: false };
    const [account, attempt] = await Promise.all([ctx.db.get(accountId), ctx.db.get(args.attemptId)]);
    if (!account || account.workerKeyHash !== args.workerKeyHash || !attempt || attempt.state !== "pending") {
      return { recorded: false };
    }
    const workerReleaseSha = normalizedOptionalReleaseSha(args.releaseSha);
    return {
      recorded: await recordProviderCheck(ctx, {
        attempt,
        accountId,
        outcome: args.outcome,
        now: args.now,
        workerReleaseSha,
      }),
    };
  },
});

async function settleFoundProof(ctx: MutationCtx, attempt: Doc<"profileVerificationAttempts">, now: number) {
  // Annotated rather than inferred: this mutation and `profileClaims` refer to
  // each other through the generated `internal` handle, and letting the
  // compiler chase that makes both `any`.
  let outcome: { claimState: string } | { state: string; reason?: string };

  try {
    outcome = (await ctx.runMutation(internal.profileClaims.recordVrchatProofVerification, {
      attemptId: attempt._id,
      evidenceSource: "vrchat_api",
      evidenceSummary: "Proof code was found on the VRChat target by the collector.",
      actorSurface: "collector",
    })) as { claimState: string } | { state: string; reason?: string };
  } catch (error) {
    // Only an ownership conflict is terminal. Another claimant won between
    // this attempt being issued and its code being found, and retrying cannot
    // change that, so settle it. Anything else — a transient failure while
    // writing ownership, audit, link, or search rows — must propagate, or a
    // valid proof would be marked failed for a condition that will clear.
    const code =
      error instanceof ConvexError && typeof error.data === "object" && error.data !== null
        ? (error.data as { code?: unknown }).code
        : undefined;

    if (code !== "PROFILE_ALREADY_OWNED") {
      throw error;
    }

    await ctx.db.patch(attempt._id, {
      state: "failed",
      resolvedAt: now,
      resolutionReason: "already_owned",
      evidenceSource: "vrchat_api",
      evidenceSummary: "This profile was claimed by someone else before the proof was found.",
      updatedAt: now,
    });

    const profile = await ctx.db.get(attempt.profileId);
    if (profile !== null) {
      await enqueueAttemptResolution(ctx, attempt, profile.profileType, "conflict", now);
    }

    return { state: "already_owned" as const };
  }

  // The races the verifier *settles* rather than throws — another claimant
  // winning, or the listing ceasing to be claimable while the proof was in
  // flight — never reach the catch above, so reporting `verified` regardless
  // told the collector a claim had been granted while the attempt row read
  // `failed`. Settling rather than throwing is deliberate there: a throw would
  // have the collector retry an attempt that can never succeed. Reading the
  // result is what makes that choice safe.
  if (!("claimState" in outcome)) {
    return {
      state: outcome.reason === "already_owned" ? ("already_owned" as const) : ("not_granted" as const),
    };
  }

  return { state: "verified" as const };
}
