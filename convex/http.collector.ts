import { internal } from "./_generated/api";
import { json, type CollectorRequest } from "./http.payload";
import { integrationOperation } from "./http.integrations";

const functions = internal.communityTelemetry;
export async function collectorOperation(request: CollectorRequest) {
  const { body } = request;
  if (body.operation === "claim" || body.operation === "heartbeat") return collectorStatus(request);
  if (body.operation.startsWith("people_")) return peopleOperation(request);
  if (body.operation.startsWith("destination_")) return destinationOperation(request);
  // Proof checks are not lease-scoped: they target verification attempts
  // rather than a community integration, so they are handled before the
  // lease validation below.
  if (body.operation.startsWith("proof_")) {
    const result = await proofOperation(request);
    if (result) return result;
  }
  if (
    body.operation === "group_member_authorize" ||
    body.operation === "group_member_claim" ||
    body.operation === "group_member_complete" ||
    body.operation === "group_member_release"
  ) {
    return groupMemberOperation(request);
  }
  return integrationOperation(request);
}

async function collectorStatus({ ctx, body, now, collectorAccountId, presentedHash }: CollectorRequest) {
  if (body.operation === "heartbeat") {
    if (
      typeof body.releaseSha !== "string" ||
      typeof body.collectorVersion !== "string" ||
      !Array.isArray(body.capabilities) ||
      typeof body.consecutiveControlFailures !== "number"
    ) {
      return json({ error: "invalid_request" }, 400);
    }
    const result = await ctx.runMutation(functions.recordCollectorHeartbeat, {
      collectorAccountId,
      workerId: body.workerId,
      releaseSha: body.releaseSha,
      collectorVersion: body.collectorVersion,
      capabilities: body.capabilities,
      consecutiveControlFailures: body.consecutiveControlFailures,
      workerKeyHash: presentedHash,
      now,
    } as never);
    return json(result);
  }
  if (body.operation === "claim") {
    const result = await ctx.runMutation(functions.claimDueAssignments, {
      collectorAccountId: collectorAccountId as never,
      workerId: body.workerId,
      capabilities: Array.isArray(body.capabilities) ? (body.capabilities as never) : undefined,
      limit: typeof body.limit === "number" ? body.limit : undefined,
      now,
    });
    return json(result);
  }
  return json({ error: "invalid_operation" }, 400);
}

async function peopleOperation({ ctx, body, collectorAccountId, presentedHash }: CollectorRequest) {
  const worker = {
    collectorAccountId: collectorAccountId as never,
    workerId: body.workerId,
    workerKeyHash: presentedHash,
  };
  if (body.operation === "people_claim")
    return json(await ctx.runMutation(internal.clubPeople.claim, { ...worker, limit: 1 }));
  if (typeof body.personId !== "string" || typeof body.leaseToken !== "string")
    return json({ error: "invalid_request" }, 400);
  const lease = { ...worker, personId: body.personId as never, leaseToken: body.leaseToken };
  if (body.operation === "people_release") return json(await ctx.runMutation(internal.clubPeople.release, lease));
  if (body.operation === "people_result")
    return json(await ctx.runMutation(internal.clubPeople.recordResult, { ...lease, result: body.result } as never));
  return json({ error: "invalid_operation" }, 400);
}
async function destinationOperation({ ctx, body, collectorAccountId, presentedHash }: CollectorRequest) {
  // Bind the collector identity and current credential generation inside
  // the cache transaction too, closing the key-rotation dispatch race.
  const worker = { collectorAccountId, workerId: body.workerId, workerKeyHash: presentedHash };
  const destinations = internal.profileLinkDestinations;
  if (body.operation === "destination_claim") {
    return json(
      await ctx.runMutation(destinations.claimPending, {
        provider: "vrchat",
        limit: 1,
        worker,
      }),
    );
  }
  if (typeof body.key !== "string" || typeof body.leaseToken !== "string") {
    return json({ error: "invalid_request" }, 400);
  }
  const lease = { key: body.key, leaseToken: body.leaseToken, worker };
  if (body.operation === "destination_release") {
    return json(await ctx.runMutation(destinations.release, lease));
  }
  if (body.operation === "destination_result") {
    return json(await ctx.runMutation(destinations.recordResult, { ...lease, result: body.result } as never));
  }
  return json({ error: "invalid_operation" }, 400);
}
async function proofOperation({ ctx, body, now, collectorAccountId, presentedHash }: CollectorRequest) {
  if (body.operation === "proof_claim") {
    const result = await ctx.runMutation(functions.claimPendingProofChecks, {
      collectorAccountId,
      workerId: body.workerId,
      releaseSha: typeof body.releaseSha === "string" ? body.releaseSha : undefined,
      limit: typeof body.limit === "number" ? body.limit : undefined,
      now,
    });
    return json(result);
  }
  if (body.operation === "proof_release") {
    const result = await ctx.runMutation(functions.releaseProofChecks, {
      collectorAccountId,
      attemptIds: Array.isArray(body.attemptIds) ? body.attemptIds : [],
    });
    return json(result);
  }
  if (body.operation === "proof_auth_failure") {
    const result = await ctx.runMutation(functions.recordProofAuthFailure, {
      collectorAccountId,
      // Same reason as `proof_result`: a request authenticated with the old
      // key could otherwise finish after a rotation and quarantine the
      // account an operator has just recovered.
      workerKeyHash: presentedHash,
      now,
    });
    return json(result);
  }
  if (body.operation === "proof_rate_limit") {
    const result = await ctx.runMutation(functions.recordProofRateLimit, {
      collectorAccountId,
      retryAfterMs: typeof body.retryAfterMs === "number" ? body.retryAfterMs : 60_000,
      workerKeyHash: presentedHash,
      now,
    });
    return json(result);
  }
  if (body.operation === "proof_budget") {
    const result = await ctx.runMutation(functions.reserveProofRequestBudget, {
      collectorAccountId,
      requestCount: typeof body.requestCount === "number" ? body.requestCount : 1,
      now,
    });
    return json(result);
  }
  return proofResult({ ctx, body, now, collectorAccountId, presentedHash });
}
async function proofResult({ ctx, body, now, collectorAccountId, presentedHash }: CollectorRequest) {
  if (body.operation === "proof_result") {
    if (typeof body.attemptId !== "string" || typeof body.found !== "boolean") {
      return json({ error: "invalid_request" }, 400);
    }
    const result = await ctx.runMutation(functions.recordProofCheckResult, {
      collectorAccountId,
      attemptId: body.attemptId as never,
      found: body.found,
      releaseSha: typeof body.releaseSha === "string" ? body.releaseSha : undefined,
      // Checked again inside the mutation: this was authenticated before the
      // body was read, and a rotation in that window must not still grant.
      workerKeyHash: presentedHash,
      now,
    });

    return json(result);
  }
  if (body.operation === "proof_outcome") {
    if (typeof body.attemptId !== "string" || typeof body.outcome !== "string") {
      return json({ error: "invalid_request" }, 400);
    }
    const result = await ctx.runMutation(functions.recordProofCheckOutcome, {
      collectorAccountId,
      attemptId: body.attemptId,
      outcome: body.outcome,
      releaseSha: typeof body.releaseSha === "string" ? body.releaseSha : undefined,
      workerKeyHash: presentedHash,
      now,
    } as never);
    return json(result);
  }
}
async function groupMemberOperation({ ctx, body, now, collectorAccountId, presentedHash }: CollectorRequest) {
  const worker = {
    collectorAccountId: collectorAccountId as never,
    workerId: body.workerId,
    workerKeyHash: presentedHash,
  };
  if (body.operation === "group_member_claim")
    return json(await ctx.runMutation(internal.groupMemberSnapshots.claim, { worker, now }));
  if (typeof body.linkId !== "string" || typeof body.leaseToken !== "string")
    return json({ error: "invalid_request" }, 400);
  if (body.operation === "group_member_authorize")
    return json(
      await ctx.runMutation(internal.groupMemberSnapshots.authorize, {
        worker,
        linkId: body.linkId as never,
        leaseToken: body.leaseToken,
        now,
      }),
    );
  if (body.operation === "group_member_release")
    return json(
      await ctx.runMutation(internal.groupMemberSnapshots.release, {
        worker,
        linkId: body.linkId as never,
        leaseToken: body.leaseToken,
      }),
    );
  return json(
    await ctx.runMutation(internal.groupMemberSnapshots.complete, {
      worker,
      linkId: body.linkId as never,
      leaseToken: body.leaseToken,
      memberCount: body.memberCount,
      groupCreatedAt: body.groupCreatedAt,
      observedAt: body.observedAt,
      now,
    } as never),
  );
}
