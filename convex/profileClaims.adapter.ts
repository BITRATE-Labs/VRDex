import { analyticsChoice } from "./_analyticsPreference";
import { boundedFetch } from "./_boundedFetch";
import { claimError } from "./_claimErrors";
import { signDelegation } from "./_delegationCapability";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { action, internalMutation, type ActionCtx } from "./_generated/server";
import { requireSecureOutboundUrl } from "./_secureUrl";
import {
  ADAPTER_CHECK_COOLDOWN_MS,
  optionalEnv,
  proofEvidenceSourceForTarget,
  requiredEnv,
  type ProofAdapterResponse,
  type VerificationAttemptAdapterContext,
  type VerifyAdapterResult,
  type VrchatTargetType,
} from "./profileClaims.policy";
import { v, type ObjectType } from "convex/values";

/**
 * Adapter endpoint for a proof target, or null when none is configured.
 *
 * VRC Linking has no other reader, so a missing endpoint there is a
 * misconfiguration. VRChat targets are read by the collector fleet in
 * production, where `VRCHAT_PROOF_ADAPTER_URL` is deliberately unset — treating
 * that as an error is what made "Check proof now" fail in the first place, so
 * an absent VRChat adapter means "the collector has this", not "broken".
 */
function proofAdapterUrl(targetType: VrchatTargetType): string | null {
  const configured =
    targetType === "vrclinking"
      ? requiredEnv("VRCLINKING_PROOF_ADAPTER_URL")
      : (optionalEnv("VRCHAT_PROOF_ADAPTER_URL") ?? null);

  return configured === null ? null : requireSecureOutboundUrl(configured, "adapter_url");
}

/**
 * Both adapters require this bearer token, so treating it as optional here only
 * bought a silent failure: Convex would post with no `authorization`, the
 * adapter would answer 401, and `!response.ok` maps that to the non-terminal
 * `unavailable` — a claim that stalls forever with the misconfiguration
 * reported nowhere. If an adapter is configured, so must its token be.
 */
function proofAdapterHeaders(): Record<string, string> {
  return {
    "content-type": "application/json",
    authorization: `Bearer ${requiredEnv("VRCHAT_PROOF_ADAPTER_BEARER_TOKEN")}`,
  };
}

const adapterArgs = {
  attemptId: v.id("profileVerificationAttempts"),
  analyticsBrowserRestriction: v.optional(analyticsChoice),
};
type AdapterCheck = {
  ctx: ActionCtx;
  args: ObjectType<typeof adapterArgs>;
  attemptContext: VerificationAttemptAdapterContext;
};
type DelegationContext = Awaited<ReturnType<typeof reserveDelegations>>;
export const verifyVrchatProofViaAdapter = action({
  args: adapterArgs,
  handler: async (ctx, args): Promise<VerifyAdapterResult> => {
    const attemptContext = (await ctx.runQuery(internal.profileClaims.getVerificationAttemptForAdapter, {
      attemptId: args.attemptId,
    })) as VerificationAttemptAdapterContext | null;

    if (attemptContext === null) {
      throw claimError("PROOF_NOT_FOUND");
    }

    if (attemptContext.attempt.analyticsJourneyId)
      await ctx.runMutation(internal.claimAnalytics.restrictBrowserJourney, {
        journeyId: attemptContext.attempt.analyticsJourneyId,
        browserRestriction: args.analyticsBrowserRestriction,
      });

    const check = { ctx, args, attemptContext };
    const reservation = await reserveAdapter(check);
    if (!("adapterUrl" in reservation)) return reservation;
    const delegationContext = await reserveDelegations(check);
    // No linked Discord account, or no community has delegated a credential:
    // either way there is nothing to ask. Short-circuit rather than posting the
    // claimant's Discord id to an adapter that cannot answer.
    if (
      attemptContext.attempt.targetType === "vrclinking" &&
      (delegationContext === null || delegationContext.delegations.length === 0)
    ) {
      return { state: "unavailable" as const };
    }
    const adapterRequest = await buildAdapterRequest(attemptContext, delegationContext);
    return await fetchAdapterResult(check, reservation.adapterUrl, adapterRequest, delegationContext);
  },
});

/**
 * Claim the right to run one adapter-backed check of an attempt.
 *
 * Checking a timestamp in the action and stamping it after the fetch leaves a
 * window where concurrent callers all pass, and a fetch that throws never
 * stamps at all. Reserving inside a mutation makes the check and the stamp one
 * atomic step, so the cooldown holds under both.
 */
export const reserveAdapterCheck = internalMutation({
  args: { attemptId: v.id("profileVerificationAttempts"), cooldownMs: v.number() },
  handler: async (ctx, args) => {
    const attempt = await ctx.db.get(args.attemptId);

    // Reports the state it saw, not just the refusal. The collector can settle
    // the attempt between the action's first read and this reservation, and
    // answering a flat "pending" there told the claimant the code was not found
    // on a page the observer was already showing as complete.
    if (attempt === null || attempt.state !== "pending") {
      return { granted: false, state: attempt?.state ?? null };
    }

    const now = Date.now();

    if (attempt.lastCheckedAt !== undefined && attempt.lastCheckedAt > now - args.cooldownMs) {
      return { granted: false, state: attempt.state };
    }

    await ctx.db.patch(args.attemptId, { lastCheckedAt: now });

    return { granted: true, state: attempt.state };
  },
});

/**
 * The attempt's current state when the collector settled it mid-call,
 * otherwise the caller's own outcome.
 *
 * A configured `VRCHAT_PROOF_ADAPTER_URL` does not stop the collector fleet
 * polling the same attempts, so it can grant ownership while this request
 * is in flight. Reporting the adapter's answer from the pre-call snapshot
 * then told the claimant the check had failed for a claim that had already
 * succeeded — an error and a `claim_failed` event beside the completion the
 * observer was showing.
 */
async function settledOr(
  { ctx, args }: AdapterCheck,
  fallback: "pending" | "unavailable",
): Promise<VerifyAdapterResult> {
  const settled = (await ctx.runQuery(internal.profileClaims.getVerificationAttemptForAdapter, {
    attemptId: args.attemptId,
  })) as { attempt: Doc<"profileVerificationAttempts"> } | null;

  return {
    state: settled === null || settled.attempt.state === "pending" ? fallback : settled.attempt.state,
    ...(settled?.attempt.state === "verified"
      ? {
          completedTarget: {
            targetType: settled.attempt.targetType,
            targetExternalId: settled.attempt.targetExternalId,
            at: settled.attempt.verifiedAt,
          },
        }
      : {}),
  };
}
async function reserveAdapter(check: AdapterCheck): Promise<VerifyAdapterResult | { adapterUrl: string }> {
  const { ctx, args, attemptContext } = check;
  if (attemptContext.attempt.state !== "pending") {
    return {
      state: attemptContext.attempt.state,
      ...(attemptContext.attempt.state === "verified"
        ? {
            completedTarget: {
              targetType: attemptContext.attempt.targetType,
              targetExternalId: attemptContext.attempt.targetExternalId,
              at: attemptContext.attempt.verifiedAt,
            },
          }
        : {}),
    };
  }

  // An attempt that is already expired is expired regardless of whether the
  // adapter could be reached, so settle it before spending a provider call or
  // reading a delegated credential. Expiry *during* verification is still
  // handled after the fetch below.
  if (attemptContext.attempt.expiresAt <= Date.now()) {
    const failure = await ctx.runMutation(internal.profileClaims.recordVrchatProofFailure, {
      attemptId: args.attemptId,
      evidenceSource: proofEvidenceSourceForTarget(attemptContext.attempt.targetType),
      evidenceSummary: "The proof attempt expired before adapter verification started.",
    });

    return failure.state === "verified" ? await settledOr(check, "pending" as const) : { state: "expired" as const };
  }

  const adapterUrl = proofAdapterUrl(attemptContext.attempt.targetType);

  // No adapter for a VRChat target means the collector fleet reads it on its
  // own schedule. Report queued only after a worker has reached the proof
  // gate recently; a generic ECS/process heartbeat cannot prove the deployed
  // release implements this protocol. The attempt stays pending for recovery.
  if (adapterUrl === null) {
    const collectorAvailable = await ctx.runQuery(internal.communityTelemetry.collectorProofAvailable, {
      now: Date.now(),
    });
    return { state: collectorAvailable ? ("queued" as const) : ("unavailable" as const) };
  }

  // Every adapter-backed check spends somebody's provider quota, and a
  // negative leaves the attempt pending, so an unthrottled caller could drain
  // it by retrying. Reserved atomically, so concurrent callers and a throwing
  // fetch cannot both slip through.
  //
  // For every target type, not only VRCLinking: a configured
  // `VRCHAT_PROOF_ADAPTER_URL` was reachable on every click. And before the
  // delegation selection below, which patches `lastRotatedAt` across the
  // credential pool — a denied caller was still generating cross-tenant
  // writes and reordering other communities' delegations for free.
  const reservation = (await ctx.runMutation(internal.profileClaims.reserveAdapterCheck, {
    attemptId: args.attemptId,
    cooldownMs: ADAPTER_CHECK_COOLDOWN_MS,
  })) as { granted: boolean; state: Doc<"profileVerificationAttempts">["state"] | null };

  if (!reservation.granted) {
    // A denial can mean "too soon" or "already settled". Only the first is
    // pending; reporting the second as pending contradicts the completion the
    // observer is showing.
    if (reservation.state === "verified") return await settledOr(check, "pending" as const);
    return {
      state: reservation.state === null || reservation.state === "pending" ? ("pending" as const) : reservation.state,
    };
  }
  return { adapterUrl };
}
async function reserveDelegations({ ctx, attemptContext }: AdapterCheck) {
  // VRC Linking answers from a community's delegated credential rather than
  // from a proof code, so that path carries the claimant's Discord identity
  // and the delegations VRDex may consult. Only secret *references* travel.
  const delegationContext =
    attemptContext.attempt.targetType === "vrclinking"
      ? // Selecting and stamping are one transaction, so the rotation cursor
        // has already advanced for every row this pass considered, including
        // ones skipped as ineligible. Neither was sent anywhere, which is why
        // this is separate from the operator-visible "was queried" stamp.
        ((await ctx.runMutation(internal.vrclinkingCredentials.reserveAdapterDelegations, {
          userId: attemptContext.attempt.userId,
        })) as {
          discordUserId: string;
          delegations: {
            credentialId: Id<"communityVrclinkingCredentials">;
            guildId: string;
            secretRef: string;
            generation: number;
          }[];
        } | null)
      : null;
  return delegationContext;
}
async function buildAdapterRequest(
  attemptContext: VerificationAttemptAdapterContext,
  delegationContext: DelegationContext,
) {
  // Signed here rather than in the reservation mutation: the capability is
  // short-lived and bound to this request, and the cooldown above can still
  // deny a reservation that was already made.
  const signedDelegations =
    delegationContext === null
      ? []
      : await Promise.all(
          delegationContext.delegations.map(async ({ guildId, secretRef, generation }) => ({
            guildId,
            secretRef,
            // Cache-busting only — the capability below is what authorizes.
            generation,
            ...(await signDelegation(guildId, secretRef)),
          })),
        );

  const adapterRequest = {
    method: "POST",
    headers: proofAdapterHeaders(),
    body: JSON.stringify({
      targetType: attemptContext.attempt.targetType,
      targetExternalId: attemptContext.attempt.targetExternalId,
      // The VRC Linking adapter answers from the claimant's Discord identity
      // and a delegated key; it neither reads nor validates these. Sending a
      // live one-time proof code and the profile record to a service that has
      // no use for them is avoidable exposure.
      ...(delegationContext === null
        ? {
            proofCode: attemptContext.attempt.proofCode,
            profile: attemptContext.profile,
          }
        : {
            discordUserId: delegationContext.discordUserId,
            delegations: signedDelegations,
          }),
    }),
  };
  return adapterRequest;
}

function outcomeForAdapter(response: Awaited<ReturnType<typeof boundedFetch>>, result: ProofAdapterResponse) {
  if (response.ok && typeof result.verified === "boolean")
    return result.verified ? ("found" as const) : ("not_found" as const);
  if (response.status === 429) return "rate_limited" as const;
  if (response.status === 401) return "auth_required" as const;
  return "provider_unavailable" as const;
}

async function fetchAdapterResult(
  check: AdapterCheck,
  adapterUrl: string,
  adapterRequest: Awaited<ReturnType<typeof buildAdapterRequest>>,
  delegationContext: DelegationContext,
): Promise<VerifyAdapterResult> {
  const { ctx, args, attemptContext } = check;
  // A refused connection, a DNS failure, or a deadline that fires mid-request
  // is "we could not ask", which is exactly what `unavailable` reports. Left
  // to throw, the claimant saw a generic failure for a question the adapter
  // never answered.
  let response;

  try {
    response = await boundedFetch(adapterUrl, adapterRequest);
  } catch {
    await ctx.runMutation(internal.profileClaims.recordAdapterProofCheckOutcome, {
      attemptId: args.attemptId,
      outcome: "provider_unavailable",
    });
    return await settledOr(check, "unavailable" as const);
  }

  const result = (response.body ?? {}) as ProofAdapterResponse;
  await ctx.runMutation(internal.profileClaims.recordAdapterProofCheckOutcome, {
    attemptId: args.attemptId,
    outcome: outcomeForAdapter(response, result),
  });

  if (attemptContext.attempt.expiresAt <= Date.now()) {
    // `recordVrchatProofFailure` reports the state it found rather than
    // overwriting a settled one, so use its answer: the collector can verify
    // this attempt in the same window, and announcing `expired` over its
    // grant would tell the claimant they had run out of time for a claim that
    // had just succeeded.
    const failure = (await ctx.runMutation(internal.profileClaims.recordVrchatProofFailure, {
      attemptId: args.attemptId,
      evidenceSource: proofEvidenceSourceForTarget(attemptContext.attempt.targetType),
      evidenceSummary: "The proof attempt expired before adapter verification completed.",
    })) as { state: Doc<"profileVerificationAttempts">["state"] };

    return failure.state === "verified" ? await settledOr(check, "pending" as const) : { state: failure.state };
  }

  // A 200 with an empty, truncated, or non-JSON body is not a verdict.
  // Reading the missing field as a negative told the claimant the code was
  // not found when the adapter never actually said anything.
  if (response.ok && typeof result.verified !== "boolean") {
    return await settledOr(check, "unavailable" as const);
  }
  await recordConsultations(ctx, result, delegationContext);
  // Read after the stamping above, not before it. The adapter maps "could not
  // consult anything" to a 503 rather than a body flag — precisely so "we
  // could not ask anyone" never reaches the claimant as "we asked and the
  // code was not there" — but that response still names the delegations that
  // did answer, with a rejected key or a rate limit. Returning first left
  // exactly those reporting as never queried. Do not add a body-level
  // `unavailable` check here without also making the adapter emit one — it
  // does not.
  if (!response.ok) {
    return await settledOr(check, "unavailable" as const);
  }

  if (result.verified !== true) {
    return await settledOr(check, "pending" as const);
  }
  return await completeAdapterCheck(check, result, delegationContext);
}

async function recordConsultations(ctx: ActionCtx, result: ProofAdapterResponse, delegationContext: DelegationContext) {
  // Stamped from what the adapter says it asked, and only after it answers.
  // Stamping every selected delegation before the request wrote "last queried"
  // for keys a DNS failure meant were never sent, and for keys after the
  // first match, which the adapter never reaches — so the operator's audit
  // trail showed tested keys that had never been tested, and hid the ones
  // that genuinely never had.
  if (delegationContext !== null && Array.isArray(result.consultedDelegationIndexes)) {
    // Carrying the reference each was consulted through, so a delegation
    // replaced while the adapter was answering is not stamped as though the
    // new key had been the one asked.
    const consulted = result.consultedDelegationIndexes
      .map((index) => delegationContext.delegations[index])
      .filter((delegation) => delegation !== undefined)
      .map(({ credentialId, secretRef }) => ({ credentialId, secretRef }));

    if (consulted.length > 0) {
      await ctx.runMutation(internal.vrclinkingCredentials.recordCredentialConsultations, {
        consulted,
      });
    }
  }
}
async function completeAdapterCheck(
  check: AdapterCheck,
  result: ProofAdapterResponse,
  delegationContext: DelegationContext,
): Promise<VerifyAdapterResult> {
  const { ctx, args, attemptContext } = check;
  // Only the delegation the adapter says answered gets the operator-visible
  // audit stamp.
  // Index first: two communities may delegate for the same guild, and
  // matching on guild id alone would stamp whichever was listed first rather
  // than the delegation that actually answered.
  // Index only. The guild-id fallback picked the first delegation for that
  // guild, and one guild may back several community profiles — so with two
  // credential rows for it in the same batch, a response whose actual
  // credential was revoked mid-flight could validate the unrelated
  // still-active row and grant on the superseded answer. The contract in
  // `docs/backend/vrclinking-api.md` requires the index.
  const matched =
    typeof result.matchedDelegationIndex === "number"
      ? delegationContext?.delegations[result.matchedDelegationIndex]
      : undefined;

  // A `vrclinking` positive is only as good as the delegation it came from,
  // so it has to name one. Without this, an adapter that returned the bare
  // `{ verified, evidenceSource, evidenceSummary }` shape — or an index
  // outside the batch — skipped the re-check below entirely and granted the
  // claim on nothing. The contract in `docs/backend/vrclinking-api.md`
  // requires the match metadata; this enforces it.
  if (attemptContext.attempt.targetType === "vrclinking" && matched === undefined) {
    return await settledOr(check, "unavailable" as const);
  }

  if (matched !== undefined) {
    // Re-checked, not just stamped. The owner can revoke the delegation, or
    // repoint it at a different key, between the reservation and this
    // response — and the delegator's own control proof can lapse in the same
    // window. Accepting the verdict anyway would let a revoked credential
    // grant ownership.
    const use = (await ctx.runMutation(internal.vrclinkingCredentials.recordCredentialUse, {
      credentialId: matched.credentialId,
      secretRef: matched.secretRef,
      resultSummary: "Confirmed a VRC Linking identity attestation.",
    })) as { accepted: boolean };

    if (!use.accepted) {
      return await settledOr(check, "unavailable" as const);
    }
  }

  return await ctx.runMutation(internal.profileClaims.recordVrchatProofVerification, {
    attemptId: args.attemptId,
    evidenceSource: result.evidenceSource ?? proofEvidenceSourceForTarget(attemptContext.attempt.targetType),
    evidenceSummary: result.evidenceSummary ?? "Proof code was found by the configured adapter.",
    // Re-validated inside that mutation, atomically with the grant.
    ...(matched === undefined
      ? {}
      : {
          vrclinkingDelegation: {
            credentialId: matched.credentialId,
            secretRef: matched.secretRef,
          },
        }),
  });
}
