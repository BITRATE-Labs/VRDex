import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { json, type CollectorRequest } from "./http.payload";

const functions = internal.communityTelemetry;
type IntegrationRequest = CollectorRequest & {
  common: {
    integrationId: Id<"communityVrchatIntegrations">;
    collectorAccountId: Id<"collectorAccounts">;
    workerId: string;
    fencingToken: number;
  };
};

export async function integrationOperation(request: CollectorRequest) {
  const { ctx, body, collectorAccountId } = request;
  if (typeof body.integrationId !== "string" || typeof body.fencingToken !== "number") {
    return json({ error: "invalid_lease" }, 400);
  }
  const common = {
    integrationId: body.integrationId as never,
    collectorAccountId: collectorAccountId as never,
    workerId: body.workerId,
    fencingToken: body.fencingToken,
  };
  await ctx.runQuery(functions.assertWorkerTargetOperation, {
    integrationId: common.integrationId,
    operation: body.operation,
  });
  const operation = { ...request, common };
  return (
    (await admissionOperation(operation)) ??
    (await clubRead(operation)) ??
    (await clubOperation(operation)) ??
    (await membershipOperation(operation)) ??
    (await membershipScan(operation)) ??
    pollOperation(operation)
  );
}

async function admissionOperation({ ctx, body, common, now, presentedHash }: IntegrationRequest) {
  if (body.operation === "admission_inspection" || body.operation === "admission_cleanup") {
    if (!Number.isSafeInteger(body.admissionAt) || Number(body.admissionAt) <= 0)
      return json({ error: "invalid_request" }, 400);
    if (body.operation === "admission_cleanup")
      return json(
        await ctx.runMutation(functions.recordStatisticsAdmissionCleanup, {
          ...common,
          admissionAt: body.admissionAt,
        } as never),
      );
    if (
      !["member", "requested", "invited", "absent", "banned"].includes(String(body.membership)) ||
      !["public", "private", "unknown"].includes(String(body.visibility)) ||
      !["free", "request", "invite", "unknown"].includes(String(body.joinPolicy))
    )
      return json({ error: "invalid_request" }, 400);
    return json(
      await ctx.runMutation(functions.recordStatisticsAdmissionInspection, {
        ...common,
        admissionAt: body.admissionAt,
        membership: body.membership,
        visibility: body.visibility,
        joinPolicy: body.joinPolicy,
      } as never),
    );
  }
  if (body.operation === "admission_required") {
    return json(
      await ctx.runMutation(functions.recordAutomaticAdmissionRequired, {
        ...common,
        workerKeyHash: presentedHash,
        epochStartedAt: body.epochStartedAt,
        reason: body.reason,
        now,
      } as never),
    );
  }
}
async function clubRead({ ctx, body, common, presentedHash }: IntegrationRequest) {
  if (body.operation === "club_authority") {
    return json(
      await ctx.runMutation(internal.clubConnection.recordAuthority, {
        ...common,
        workerKeyHash: presentedHash,
        epochStartedAt: body.epochStartedAt,
        authority: body.authority,
        ...(body.roles !== undefined ? { roles: body.roles } : {}),
      } as never),
    );
  }
  if (body.operation === "club_read_claim" || body.operation === "club_read_complete") {
    const worker = { ...common, workerKeyHash: presentedHash, epochStartedAt: body.epochStartedAt };
    if (body.operation === "club_read_claim")
      return json(await ctx.runMutation(internal.clubProviderReads.claim, worker as never));
    return json(
      await ctx.runMutation(internal.clubProviderReads.complete, {
        ...worker,
        requestId: body.requestId,
        claimToken: body.claimToken,
        authority: body.authority,
        result: body.result,
        errorCode: body.errorCode,
      } as never),
    );
  }
}

async function clubOperation({ ctx, body, common, presentedHash }: IntegrationRequest) {
  if (
    [
      "club_operation_claim",
      "club_operation_authorize",
      "club_operation_complete",
      "club_operation_reject",
      "club_operation_defer",
    ].includes(body.operation)
  ) {
    if (typeof body.epochStartedAt !== "number" || !Number.isSafeInteger(body.epochStartedAt))
      return json({ error: "invalid_epoch" }, 400);
    const worker = { ...common, workerKeyHash: presentedHash, epochStartedAt: body.epochStartedAt };
    if (body.operation === "club_operation_claim")
      return json(await ctx.runMutation(internal.clubOperations.claim, worker as never));
    if (body.operation === "club_operation_defer")
      return json(
        await ctx.runMutation(internal.clubOperations.deferClaim, {
          ...worker,
          operationId: body.operationId,
          nonce: body.nonce,
          code: body.code,
          retryAfterMs: body.retryAfterMs,
        } as never),
      );
    if (body.operation === "club_operation_reject")
      return json(
        await ctx.runMutation(internal.clubOperations.rejectClaim, {
          ...worker,
          operationId: body.operationId,
          nonce: body.nonce,
          code: body.code,
        } as never),
      );
    if (body.operation === "club_operation_authorize")
      return json(
        await ctx.runMutation(internal.clubOperations.authorizeSubmission, {
          ...worker,
          operationId: body.operationId,
          nonce: body.nonce,
          authority: body.authority,
          friendship: body.friendship,
        } as never),
      );
    return json(
      await ctx.runMutation(internal.clubOperations.complete, {
        ...worker,
        operationId: body.operationId,
        nonce: body.nonce,
        status: body.status,
        code: body.code,
        result: body.result,
      } as never),
    );
  }
}
async function membershipOperation({ ctx, body, common, now, presentedHash }: IntegrationRequest) {
  if (body.operation === "membership") {
    // Group join readiness is distinct from the audit scan operations below.
    await ctx.runMutation(functions.recordMembershipResult, {
      ...common,
      state: body.state,
      groupVisibility: body.groupVisibility,
      joinPolicy: body.joinPolicy,
      detail: typeof body.detail === "string" ? body.detail : undefined,
      now,
    } as never);
    return json({ ok: true });
  }
  if (body.operation.startsWith("membership_recovery_")) {
    const scope = {
      ...common,
      workerKeyHash: presentedHash,
      epochStartedAt: body.epochStartedAt,
      groupId: body.groupId,
    };
    if (body.operation === "membership_recovery_claim")
      return json(await ctx.runMutation(internal.clubMembershipRecovery.claim, scope as never));
    const lease = { ...scope, recoveryId: body.recoveryId, expectedRevision: body.expectedRevision };
    if (body.operation === "membership_recovery_check")
      return json(await ctx.runMutation(internal.clubMembershipRecovery.check, lease as never));
    if (body.operation === "membership_recovery_failure")
      return json(
        await ctx.runMutation(internal.clubMembershipRecovery.recordFailure, {
          ...lease,
          rateLimited: body.rateLimited,
          retryAfterMs: body.retryAfterMs,
        } as never),
      );
    if (body.operation === "membership_recovery_page")
      return json(
        await ctx.runMutation(internal.clubMembershipRecovery.recordPage, {
          ...lease,
          offset: body.offset,
          events: body.events,
          rawAuditIds: body.rawAuditIds,
          sourceCount: body.sourceCount,
          exhausted: body.exhausted,
        } as never),
      );
    return json({ error: "invalid_operation" }, 400);
  }
}
async function membershipScan({ ctx, body, common, presentedHash }: IntegrationRequest) {
  if (
    body.operation === "membership_scan_begin" ||
    body.operation === "membership_scan_page" ||
    body.operation === "membership_scan_resume" ||
    body.operation === "membership_scan_finalize"
  ) {
    const scope = {
      ...common,
      workerKeyHash: presentedHash,
      epochStartedAt: body.epochStartedAt,
      groupId: body.groupId,
    };
    if (body.operation === "membership_scan_begin")
      return json(
        await ctx.runMutation(internal.clubMembership.beginScan, {
          ...scope,
          startAt: body.startAt,
          endAt: body.endAt,
        } as never),
      );
    if (body.operation === "membership_scan_resume")
      return json(await ctx.runMutation(internal.clubMembership.resumeScan, scope as never));
    if (body.operation === "membership_scan_finalize")
      return json(
        await ctx.runMutation(internal.clubMembership.finalizeScanPage, {
          ...scope,
          scanId: body.scanId,
          pageNumber: body.pageNumber,
        } as never),
      );
    return json(
      await ctx.runMutation(internal.clubMembership.ingestBatch, {
        ...scope,
        scanId: body.scanId,
        pageNumber: body.pageNumber,
        events: body.events,
        exhausted: body.exhausted,
        sourceCount: body.sourceCount,
        rawAuditIds: body.rawAuditIds,
        phase: body.phase,
      } as never),
    );
  }
}
async function pollOperation({ ctx, body, common, now }: IntegrationRequest) {
  if (body.operation === "budget") {
    if (
      body.statisticsAdmissionAt !== undefined &&
      (!Number.isSafeInteger(body.statisticsAdmissionAt) || Number(body.statisticsAdmissionAt) <= 0)
    )
      return json({ error: "invalid_request" }, 400);
    if (
      body.automaticRequest !== undefined &&
      !["metadata", "join", "instances", "leave", "request_join", "accept_invite", "withdraw_request"].includes(
        String(body.automaticRequest),
      )
    )
      return json({ error: "invalid_request" }, 400);
    const result = await ctx.runMutation(functions.reserveRequestBudget, {
      ...common,
      requestCount: body.requestCount,
      automaticRequest: body.automaticRequest,
      statisticsAdmissionAt: body.statisticsAdmissionAt,
      now,
    } as never);
    return json(result);
  }
  if (body.operation === "defer") {
    await ctx.runMutation(functions.deferAssignment, {
      ...common,
      nextPollAt: body.nextPollAt,
      now,
    } as never);
    return json({ ok: true });
  }
  if (body.operation === "ingest") {
    const result = await ctx.runMutation(functions.ingestAggregatePoll, {
      ...common,
      pollId: body.pollId,
      observedAt: body.observedAt,
      collectorVersion: body.collectorVersion,
      source: "first_party",
      groupMemberCount: body.groupMemberCount,
      groupVisibility: body.groupVisibility,
      joinPolicy: body.joinPolicy,
      groupCreatedAt: body.groupCreatedAt,
      instances: body.instances,
      nextPollAt: body.nextPollAt,
      now,
    } as never);
    return json(result);
  }
  if (body.operation === "failure") {
    await ctx.runMutation(functions.recordPollFailure, {
      ...common,
      statusClass: body.statusClass,
      telemetryOnly: body.telemetryOnly,
      coverageState: body.coverageState,
      nextPollAt: body.nextPollAt,
      backoffUntil: body.backoffUntil,
      detail: typeof body.detail === "string" ? body.detail : undefined,
      collectorVersion: body.collectorVersion,
      now,
    } as never);
    return json({ ok: true });
  }
  if (body.operation === "release") {
    await ctx.runMutation(functions.releaseLease, { ...common, now } as never);
    return json({ ok: true });
  }
  return json({ error: "unknown_operation" }, 400);
}
