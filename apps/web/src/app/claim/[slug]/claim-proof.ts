import type { FunctionReturnType } from "convex/server";
import { api } from "@convex-generated-api";
import type { PublicVerifiedConnection } from "@vrdex/api-contracts";
import { type CompletedTarget, type Status, type ClaimContext, type CollectorCompletion } from "./claim-options";

export function verifiedTargetMessage(target: CompletedTarget) {
  return target.targetType === "vrchat_group" ? "VRChat group verified." : "VRChat account verified.";
}

export function completedConnection(
  status: Status,
  activeCollectorCompletion: CollectorCompletion | null,
  verifiedConnections: PublicVerifiedConnection[],
): PublicVerifiedConnection | undefined {
  const completedTarget =
    status.kind === "complete" ? status.completedTarget : activeCollectorCompletion?.completedTarget;
  return completedTarget?.at === undefined
    ? undefined
    : {
        assetType: completedTarget.targetType === "vrchat_group" ? "vrchat_group" : "vrchat_user",
        assetExternalId: completedTarget.targetExternalId,
        url: `https://vrchat.com/home/${completedTarget.targetType === "vrchat_group" ? "group" : "user"}/${completedTarget.targetExternalId}`,
        displayName: verifiedConnections.find(
          (connection) => connection.assetExternalId === completedTarget.targetExternalId,
        )?.displayName,
        verifiedAt: completedTarget.at,
        linkRole: "secondary",
      };
}

type ProofCheckResult = FunctionReturnType<typeof api.profileClaims.verifyVrchatProofViaAdapter>;

type ProofFeedback = {
  status: Status;
  outcome?: "conflict" | "not_verified" | "expired" | "unavailable";
  finished?: boolean;
};

function failedProof(reason: unknown, viaVrclinking: boolean): ProofFeedback {
  // A lost ownership race and a listing that stopped being claimable both
  // settle as `failed`, and neither is a negative attestation — the match
  // may have been found and the listing simply moved underneath it.
  // Reporting them as "no server confirmed your account" blamed the
  // claimant's linkage for something it had nothing to do with.
  const raced = reason === "already_owned" || reason === "not_claimable";
  const message = raced
    ? reason === "already_owned"
      ? "This profile already has an active owner."
      : "This listing is no longer available to claim."
    : viaVrclinking
      ? "No server we asked has your Discord linked to that VRChat account. Start over to try another method."
      : "That check did not pass. Start over to get a new code.";
  return {
    status: { kind: "error", message },
    // A lost race is a conflict, not a failed attestation. Counting it as
    // `not_verified` would read as VRCLinking rejecting claimants it
    // never actually rejected.
    outcome: raced ? "conflict" : "not_verified",
    finished: true,
  };
}

function pendingProof(state: string, viaVrclinking: boolean): ProofFeedback {
  // `queued` means nothing was checked just now — VRDex reads VRChat on
  // its own schedule — so telling the user to go re-check where they put
  // the code would be wrong.
  if (state === "queued") {
    return {
      status: {
        kind: "notice",
        message:
          "We are checking VRChat for your code. This page updates on its own, so you can leave and come back.",
      },
    };
  }
  if (state === "expired") {
    return {
      status: { kind: "error", message: "That code expired. Start over to get a new one." },
      outcome: state,
      finished: true,
    };
  }
  if (state === "unavailable") {
    const message = viaVrclinking
      ? "We could not reach VRCLinking. Your attempt is still good. Try again in a minute."
      : "We could not reach VRChat. Your code is still good. Try again in a minute.";
    return { status: { kind: "error", message }, outcome: state };
  }
  const message = viaVrclinking
    ? "No server we asked has your Discord linked to that VRChat account yet. Try again shortly, or use another method."
    : "We have not found the code yet. Check that it is saved and visible to everyone, then check again.";
  return { status: { kind: "error", message } };
}

export function proofFeedback(
  result: ProofCheckResult,
  viaVrclinking: boolean,
  context: ClaimContext,
): ProofFeedback {
  // No `claim_completed` here. This same verification advances
  // `lastVerifiedProof`, so the collector observer emits it — from the
  // backend's own classification, and for background collector
  // resolutions too. Emitting in both places counted every
  // adapter-resolved claim twice, and PostHog has no dedupe key to
  // collapse them.
  if ("claimState" in result) {
    return {
      status: {
        kind: "complete",
        message: verifiedTargetMessage(result.completedTarget),
        verified: result.claimState === "claimed_verified",
        completedTarget: result.completedTarget,
      },
    };
  }
  if (result.state === "verified") {
    const { completedTarget } = result;
    if (!completedTarget) return { status: { kind: "idle" } };
    return {
      status: {
        kind: "complete",
        completedTarget,
        verified: context?.verified === true,
        message: verifiedTargetMessage(completedTarget),
      },
    };
  }
  if (result.state === "failed") {
    return failedProof("reason" in result ? result.reason : undefined, viaVrclinking);
  }
  return pendingProof(result.state, viaVrclinking);
}

export type SeenProof = {
  at: number | null;
  viewerContextKey: string | null;
};

function proofAdvanced(
  previous: SeenProof | null,
  viewerContextKey: string | null,
  verifiedProofAt: number | null,
) {
  // Only an advance counts, and only one observed on this page: arriving at a
  // profile whose proof completed earlier must not replay the announcement.
  return (
    previous !== null &&
    previous.viewerContextKey === viewerContextKey &&
    verifiedProofAt !== null &&
    (previous.at === null || verifiedProofAt > previous.at)
  );
}

export function proofUpdate(context: ClaimContext, seenVerifiedProof: SeenProof | null) {
  const observedContext = context ?? null;

  // The backend reports the verification as a fact; this only notices that it
  // is new. Inferring it from ownership, `verified`, and the pending row
  // disappearing was wrong four different ways — see `lastVerifiedProof` in
  // `getClaimJourneyContext`. Adjusting state during render is React's
  // supported way to react to a changed query value; an effect would mean a
  // synchronous setState and a cascading render.
  // A loading or skipped query is not a snapshot. Reading it as "no verified
  // proof" would make the first loaded value look like an advance and replay
  // the announcement for a proof that completed before this page opened.
  const verifiedProofAt = observedContext === null ? undefined : (observedContext.lastVerifiedProof?.at ?? null);
  const viewerContextKey = observedContext?.viewerContextKey ?? null;

  if (
    verifiedProofAt !== undefined &&
    (seenVerifiedProof === null ||
      seenVerifiedProof.at !== verifiedProofAt ||
      seenVerifiedProof.viewerContextKey !== viewerContextKey)
  ) {
    const advanced =
      observedContext?.lastVerifiedProof && proofAdvanced(seenVerifiedProof, viewerContextKey, verifiedProofAt);
    return {
      seen: { at: verifiedProofAt, viewerContextKey },
      proof: advanced ? observedContext.lastVerifiedProof : null,
    };
  }
}
