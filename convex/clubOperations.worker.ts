import { activeClubRoles, resolveStoredClubAuthority } from "./_clubAccess";
import { enabledClubFeatures, ownMemberAuthority } from "./_clubConnection";
import { assessClubOperation } from "./_clubOperationPolicy";
import { CLAIM_MS, LATE_GRACE_MS, clubOperationPayload, policyOperation } from "./_clubOperations";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import type { Worker } from "./clubOperations.binding";
import { internalMutation, type MutationCtx } from "./_generated/server";
import { readCollectionSubject } from "./_groupObservationPolicy";
import {
  binding,
  claimOwnedBy,
  currentSchedule,
  dependencyTimingChanged,
  patchOperation,
  resolvedOperation,
  worker,
} from "./clubOperations.policy";
import { v } from "convex/values";

export const claim = internalMutation({
  args: worker,
  returns: v.union(
    v.null(),
    v.object({
      operationId: v.id("clubOperations"),
      nonce: v.string(),
      payload: clubOperationPayload,
      epochStartedAt: v.number(),
      executeBefore: v.number(),
    }),
  ),
  handler: async (ctx, args) => {
    const bound = await binding(ctx, args);
    if (!bound) return null;
    const now = Date.now();
    // Expired submissions are deliberately never requeued. Their provider outcome is unknown.
    await recoverExpiredClaims(ctx, args, now);
    const jobs = await ctx.db
      .query("clubOperations")
      .withIndex("by_integration_state_readyAt", (q) =>
        q.eq("integrationId", args.integrationId).eq("state", "pending").lte("readyAt", now),
      )
      .take(100);
    for (const job of jobs) {
      if (!(await readyForClaim(ctx, job, bound, now))) continue;
      const nonce = crypto.randomUUID();
      const resolved = await resolvedOperation(ctx, job, bound.integration);
      if (resolved.status !== "ready") {
        if (resolved.status === "pending")
          await patchOperation(ctx, job._id, {
            readyAt: Math.min(now + 5000, job.dueAt + LATE_GRACE_MS + 1),
            code: resolved.code,
            updatedAt: now,
          });
        else
          await patchOperation(ctx, job._id, {
            state: "rejected",
            code: resolved.code,
            completedAt: now,
            updatedAt: now,
          });
        continue;
      }
      await patchOperation(ctx, job._id, {
        state: "claimed",
        claim: {
          nonce,
          collectorAccountId: bound.account._id,
          credentialGeneration: bound.account.credentialGeneration,
          workerId: args.workerId,
          fencingToken: args.fencingToken,
          expiresAt: Math.min(now + CLAIM_MS, bound.lease.expiresAt),
        },
        updatedAt: now,
      });
      return {
        operationId: job._id,
        nonce,
        payload: resolved.payload,
        epochStartedAt: job.epochStartedAt,
        executeBefore: job.dueAt + LATE_GRACE_MS,
      };
    }
    return null;
  },
});

export const authorizeSubmission = internalMutation({
  args: {
    ...worker,
    operationId: v.id("clubOperations"),
    nonce: v.string(),
    authority: ownMemberAuthority,
    friendship: v.optional(v.union(v.literal("friend"), v.literal("not_friend"), v.literal("unknown"))),
  },
  returns: v.object({
    authorized: v.boolean(),
    code: v.union(v.null(), v.string()),
  }),
  handler: async (ctx, args) => {
    const current = await activeClaim(ctx, args);
    if (!current) return { authorized: false, code: "claim_unavailable" };
    const { bound, job, now } = current;
    const reject = async (code: string) => {
      await patchOperation(ctx, job._id, {
        state: "rejected",
        code,
        completedAt: now,
        updatedAt: now,
      });
      return { authorized: false, code };
    };
    const stopped = await recheckBeforeSubmission(ctx, job, bound, now, reject);
    if (stopped) return stopped;
    if (
      args.authority.permissions.length > 100 ||
      args.authority.permissions.some((x) => x.length > 100) ||
      !args.authority.ownerUserId
    )
      return reject("provider_authority");
    const resolved = await resolvedOperation(ctx, job, bound.integration);
    if (resolved.status !== "ready") return reject(resolved.code);
    const actor = await resolveStoredClubAuthority(
      ctx.db,
      job.communityProfileId,
      job.actor,
      job.adminModeActivationId,
    );
    const roles = await activeClubRoles(ctx.db, job.communityProfileId);
    const allowedRoles = roles
      .filter((r) => actor.roleIds.includes(r._id))
      .flatMap((r) => r.permittedProviderRoleIds ?? []);
    const decision = assessClubOperation(
      {
        actorKind: actor.kind,
        permissions: actor.permissions,
        enabledFeatures: enabledClubFeatures(bound.integration),
        integrationActive: true,
        expectedGroupId: bound.integration.vrchatGroupId,
        expectedBotUserId: bound.account.vrchatUserId,
        provider: args.authority,
        permittedProviderRoleIds: allowedRoles,
        now,
      },
      policyOperation(resolved.payload, bound.integration.groupVisibility, args.friendship),
    );
    if (!decision.allowed) return reject(decision.reason!);
    const expiresAt = now + 120_000;
    await patchOperation(ctx, job._id, {
      state: "submitted",
      submittedAt: now,
      claim: { ...job.claim, expiresAt },
      updatedAt: now,
    });
    await ctx.scheduler.runAt(expiresAt, internal.clubOperations.expireSubmission, {
      operationId: job._id,
      nonce: job.claim.nonce,
      expiresAt,
    });
    return { authorized: true, code: null };
  },
});

export const deferClaim = internalMutation({
  args: {
    ...worker,
    operationId: v.id("clubOperations"),
    nonce: v.string(),
    code: v.union(
      v.literal("timeout"),
      v.literal("network"),
      v.literal("rate_limit"),
      v.literal("transient"),
      v.literal("provider_unavailable"),
    ),
    retryAfterMs: v.number(),
  },
  returns: v.object({
    recorded: v.boolean(),
    retryAt: v.union(v.null(), v.number()),
  }),
  handler: async (ctx, args) => {
    const current = await activeClaim(ctx, args);
    if (!current) return { recorded: false, retryAt: null };
    const { bound, job, now } = current;
    if (!Number.isFinite(args.retryAfterMs) || args.retryAfterMs < 0) throw new Error("Invalid preflight retry delay.");
    const attempts = (job.preflightAttempts ?? 0) + 1;
    const delay = Math.max(1000, args.retryAfterMs);
    // Compare before adding: extreme finite provider delays must settle missed
    // work without deriving an invalid retry timestamp or shortening backoff.
    const late = delay > job.dueAt + LATE_GRACE_MS - now;
    if (late || attempts >= 3) {
      await patchOperation(ctx, job._id, {
        state: late ? "missed" : "rejected",
        code: late ? "late_window_elapsed" : "preflight_retries_exhausted",
        preflightAttempts: attempts,
        claim: undefined,
        completedAt: now,
        updatedAt: now,
      });
      return { recorded: true, retryAt: null };
    }
    const retryAt = now + delay;
    await patchOperation(ctx, job._id, {
      state: "pending",
      claim: undefined,
      preflightAttempts: attempts,
      retryAt,
      readyAt: Math.max(job.dueAt, retryAt),
      code: args.code,
      updatedAt: now,
    });
    readCollectionSubject(bound.integration);
    await ctx.db.patch(bound.integration._id, {
      nextPollAt: Math.min(bound.integration.nextPollAt ?? retryAt, retryAt),
    });
    return { recorded: true, retryAt };
  },
});

export const rejectClaim = internalMutation({
  args: {
    ...worker,
    operationId: v.id("clubOperations"),
    nonce: v.string(),
    code: v.string(),
  },
  returns: v.object({ recorded: v.boolean() }),
  handler: async (ctx, args) => {
    const current = await activeClaim(ctx, args);
    if (!current) return { recorded: false };
    const { job } = current;
    if (!/^[a-z0-9_]{1,100}$/.test(args.code)) throw new Error("Invalid outcome code.");
    await patchOperation(ctx, job._id, {
      state: "rejected",
      code: args.code,
      completedAt: Date.now(),
      updatedAt: Date.now(),
    });
    return { recorded: true };
  },
});

type Binding = NonNullable<Awaited<ReturnType<typeof binding>>>;
type Job = Doc<"clubOperations">;
async function activeClaim(ctx: MutationCtx, args: Worker & { nonce: string; operationId: Job["_id"] }) {
  const bound = await binding(ctx, args);
  const job = await ctx.db.get(args.operationId);
  const now = Date.now();
  if (
    !bound ||
    !job ||
    job.integrationId !== args.integrationId ||
    job.state !== "claimed" ||
    !claimOwnedBy(job, args) ||
    job.claim.credentialGeneration !== bound.account.credentialGeneration ||
    job.claim.expiresAt <= now
  )
    return null;
  return { bound, job, now };
}

async function recoverExpiredClaims(ctx: MutationCtx, args: Worker, now: number) {
  // Expired submissions are deliberately never requeued. Their provider outcome is unknown.
  for (const state of ["claimed", "submitted"] as const) {
    const rows = await ctx.db
      .query("clubOperations")
      .withIndex("by_integration_state_dueAt", (q) => q.eq("integrationId", args.integrationId).eq("state", state))
      .take(100);
    for (const row of rows) if (row.claim && row.claim.expiresAt <= now) await recoverClaim(ctx, row, state, now);
  }
}

async function readyForClaim(ctx: MutationCtx, job: Job, bound: Binding, now: number) {
  if (job.epochStartedAt !== (bound.integration.telemetryEpochStartedAt ?? bound.integration.createdAt)) {
    await patchOperation(ctx, job._id, {
      state: "rejected",
      code: "connection_changed",
      completedAt: now,
      updatedAt: now,
    });
    return false;
  }
  const schedule = await currentSchedule(ctx, job);
  if (schedule.cancelled) {
    await patchOperation(ctx, job._id, {
      state: "cancelled",
      code: schedule.code === "event_deleted" ? "event_cancelled" : schedule.code,
      completedAt: now,
      updatedAt: now,
    });
    return false;
  }
  if (job.dueAt !== schedule.dueAt) {
    await patchOperation(ctx, job._id, {
      dueAt: schedule.dueAt,
      readyAt: Math.max(schedule.dueAt, job.retryAt ?? 0),
      updatedAt: now,
    });
    return false;
  }
  if (await dependencyTimingChanged(ctx, job)) {
    await patchOperation(ctx, job._id, {
      state: "rejected",
      code: "instance_creation_rescheduled",
      completedAt: now,
      updatedAt: now,
    });
    return false;
  }
  if (now - job.dueAt > LATE_GRACE_MS) {
    await patchOperation(ctx, job._id, {
      state: "missed",
      code: "late_window_elapsed",
      completedAt: now,
      updatedAt: now,
    });
    return false;
  }
  return true;
}

async function recheckBeforeSubmission(
  ctx: MutationCtx,
  job: Job,
  bound: Binding,
  now: number,
  reject: (code: string) => Promise<{ authorized: boolean; code: string }>,
) {
  if (job.epochStartedAt !== (bound.integration.telemetryEpochStartedAt ?? bound.integration.createdAt))
    return reject("connection_changed");
  const schedule = await currentSchedule(ctx, job);
  if (schedule.cancelled) return reject(schedule.code === "event_deleted" ? "event_cancelled" : schedule.code);
  if (job.dueAt !== schedule.dueAt) {
    await patchOperation(ctx, job._id, {
      state: "pending",
      claim: undefined,
      dueAt: schedule.dueAt,
      readyAt: Math.max(schedule.dueAt, job.retryAt ?? 0),
      updatedAt: now,
    });
    return { authorized: false, code: "event_rescheduled" };
  }
  if (await dependencyTimingChanged(ctx, job)) return reject("instance_creation_rescheduled");
  if (now - job.dueAt > LATE_GRACE_MS) {
    await patchOperation(ctx, job._id, {
      state: "missed",
      code: "late_window_elapsed",
      completedAt: now,
      updatedAt: now,
    });
    return { authorized: false, code: "late_window_elapsed" };
  }
  return null;
}

async function recoverClaim(ctx: MutationCtx, row: Job, state: "submitted" | "claimed", now: number) {
  await patchOperation(ctx, row._id, {
    state: state === "submitted" ? "indeterminate" : "pending",
    ...(state === "submitted" ? { code: "submission_outcome_unknown", completedAt: now } : {}),
    claim: state === "submitted" ? row.claim : undefined,
    updatedAt: now,
  });
}
