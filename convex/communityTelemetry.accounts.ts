import { transitionCoverage } from "./_collectionCoverage";
import {
  collectorAccountStateValidator,
  assertAutomaticOperationAllowed,
  redactProviderText,
} from "./_communityTelemetry";
import type { Doc } from "./_generated/dataModel";
import { internalMutation, type MutationCtx } from "./_generated/server";
import { readCollectionSubject } from "./_groupObservationPolicy";
import { automaticEnrollmentFields } from "./communityTelemetry.collectors";
import {
  activeLeaseForIntegration,
  audit,
  chooseCollectorAccount,
  validateExternalId,
} from "./communityTelemetry.policy";
import { v } from "convex/values";

export async function availableCollector(ctx: MutationCtx, accountId: Doc<"collectorAccounts">["_id"], now: number) {
  const account = await ctx.db.get(accountId);
  const fleet = await ctx.db
    .query("collectorFleetSettings")
    .withIndex("by_key", (q) => q.eq("key", "global"))
    .first();

  if (
    !account ||
    account.state !== "ready" ||
    account.killSwitchEnabled ||
    fleet?.killSwitchEnabled ||
    (account.cooldownUntil ?? 0) > now
  )
    return null;
  return { account, fleet };
}

export async function applyCollectorAccountState(
  ctx: MutationCtx,
  account: Doc<"collectorAccounts">,
  state: Doc<"collectorAccounts">["state"],
  now: number,
  result?: string,
  cooldownUntil?: number,
) {
  await ctx.db.patch(account._id, {
    state,
    updatedAt: now,
    lastHealthAt: now,
    ...(state === "ready" ? { cooldownUntil: undefined } : cooldownUntil === undefined ? {} : { cooldownUntil }),
    ...(result === undefined ? {} : { lastHealthResult: redactProviderText(result) }),
  });
  const integrations = await ctx.db
    .query("communityVrchatIntegrations")
    .withIndex("by_assignedCollectorAccountId_state", (query) => query.eq("assignedCollectorAccountId", account._id))
    .collect();
  for (const integration of integrations) {
    if (integration.state === "disconnected") continue;
    await propagateAccountState(ctx, integration, state, now, cooldownUntil);
  }
  if (state !== "ready") {
    const leases = await ctx.db
      .query("collectorAccountLeases")
      .withIndex("by_collectorAccountId_state_expiresAt", (query) =>
        query.eq("collectorAccountId", account._id).eq("state", "active"),
      )
      .collect();
    for (const lease of leases) await ctx.db.patch(lease._id, { state: "released", releasedAt: now, updatedAt: now });
  }
}

export const registerCollectorAccount = internalMutation({
  args: {
    vrchatUserId: v.string(),
    accountAlias: v.string(),
    secretRef: v.string(),
    workerKeyHash: v.string(),
    capacity: v.optional(v.number()),
    reservedHeadroom: v.optional(v.number()),
    requestsPerMinute: v.optional(v.number()),
    now: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const now = args.now ?? Date.now();
    const vrchatUserId = validateExternalId(args.vrchatUserId, "usr_", "VRChat service account ID");
    const existing = await ctx.db
      .query("collectorAccounts")
      .withIndex("by_vrchatUserId", (q) => q.eq("vrchatUserId", vrchatUserId))
      .first();
    const { capacity, reservedHeadroom } = registrationLimits(args, existing);
    const values = {
      vrchatUserId,
      accountAlias: args.accountAlias.trim().slice(0, 80),
      secretRef: args.secretRef.trim().slice(0, 500),
      workerKeyHash: args.workerKeyHash.trim().toLowerCase(),
      capacity,
      reservedHeadroom,
      requestsPerMinute: Math.max(1, Math.floor(args.requestsPerMinute ?? existing?.requestsPerMinute ?? 30)),
      state: "ready" as const,
      killSwitchEnabled: false,
      updatedAt: now,
    };
    if (existing) {
      const credentialGeneration = existing.credentialGeneration + 1;
      const state =
        existing.state === "quarantined" || existing.state === "retiring" || existing.state === "retired"
          ? existing.state
          : ("ready" as const);
      await ctx.db.patch(existing._id, {
        ...values,
        state,
        credentialGeneration,
      });
      await applyCollectorAccountState(
        ctx,
        { ...existing, ...values, state, credentialGeneration },
        state,
        now,
        "credentials_registered",
      );
      await audit(ctx, { collectorAccountId: existing._id, action: "account.rotate", result: "success", now });
      return existing._id;
    }
    const id = await ctx.db.insert("collectorAccounts", {
      ...values,
      assignedGroupCount: 0,
      credentialGeneration: 1,
      createdAt: now,
    });
    await audit(ctx, { collectorAccountId: id, action: "account.register", result: "success", now });
    return id;
  },
});

export const configureFleet = internalMutation({
  args: {
    killSwitchEnabled: v.boolean(),
    globalRequestsPerMinute: v.number(),
    ...automaticEnrollmentFields,
    now: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const now = args.now ?? Date.now();
    const existing = await ctx.db
      .query("collectorFleetSettings")
      .withIndex("by_key", (q) => q.eq("key", "global"))
      .first();
    if (
      args.automaticEnrollmentLimit !== undefined &&
      (!Number.isSafeInteger(args.automaticEnrollmentLimit) ||
        args.automaticEnrollmentLimit < 0 ||
        args.automaticEnrollmentLimit > 1000)
    )
      throw new Error("Automatic enrollment limit is invalid.");
    const values = {
      killSwitchEnabled: args.killSwitchEnabled,
      globalRequestsPerMinute: Math.max(1, Math.floor(args.globalRequestsPerMinute)),
      automaticEnrollmentEnabled: args.automaticEnrollmentEnabled ?? existing?.automaticEnrollmentEnabled ?? false,
      automaticEnrollmentLimit: args.automaticEnrollmentLimit ?? existing?.automaticEnrollmentLimit ?? 0,
      automaticEnrollmentScope: args.automaticEnrollmentScope ?? existing?.automaticEnrollmentScope,
      admissionMonitoringStartedAt: undefined,
      updatedAt: now,
    };
    if (existing) await ctx.db.patch(existing._id, values);
    else await ctx.db.insert("collectorFleetSettings", { key: "global", ...values });
  },
});

export const setCollectorAccountState = internalMutation({
  args: {
    collectorAccountId: v.id("collectorAccounts"),
    state: collectorAccountStateValidator,
    killSwitchEnabled: v.optional(v.boolean()),
    cooldownUntil: v.optional(v.number()),
    result: v.optional(v.string()),
    now: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const now = args.now ?? Date.now();
    const account = await ctx.db.get(args.collectorAccountId);
    if (!account) throw new Error("Collector account was not found.");
    await applyCollectorAccountState(ctx, account, args.state, now, args.result, args.cooldownUntil);
    if (args.killSwitchEnabled !== undefined) {
      await ctx.db.patch(account._id, { killSwitchEnabled: args.killSwitchEnabled, updatedAt: now });
    }
    await audit(ctx, {
      collectorAccountId: account._id,
      action: "account.state",
      result: args.state,
      detail: args.result,
      now,
    });
  },
});

export const setIntegrationKillSwitch = internalMutation({
  args: {
    integrationId: v.id("communityVrchatIntegrations"),
    enabled: v.boolean(),
    reason: v.optional(v.string()),
    now: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const now = args.now ?? Date.now();
    const integration = await ctx.db.get(args.integrationId);
    if (!integration) throw new Error("Integration was not found.");
    if (args.enabled) {
      const lease = await activeLeaseForIntegration(ctx, integration._id);
      if (lease) await ctx.db.patch(lease._id, { state: "released", releasedAt: now, updatedAt: now });
      await transitionCoverage(
        ctx,
        integration._id,
        "unknown",
        now,
        "first_party",
        "kill-switch",
        args.reason ?? "integration_kill_switch",
      );
    }
    const subject = readCollectionSubject(integration);
    await ctx.db.patch(integration._id, {
      killSwitchEnabled: args.enabled,
      ...(!args.enabled && integration.state !== "disconnected" ? { nextPollAt: now } : {}),
      updatedAt: now,
    });
    await audit(ctx, {
      ...(subject.kind === "managed" ? { communityProfileId: subject.communityProfileId } : {}),
      integrationId: integration._id,
      action: "integration.kill_switch",
      result: args.enabled ? "enabled" : "disabled",
      detail: args.reason,
      now,
    });
  },
});

export const reassignIntegration = internalMutation({
  args: {
    integrationId: v.id("communityVrchatIntegrations"),
    targetCollectorAccountId: v.optional(v.id("collectorAccounts")),
    reason: v.string(),
    now: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const now = args.now ?? Date.now();
    const integration = await ctx.db.get(args.integrationId);
    if (!integration || integration.state === "disconnected" || integration.state === "disconnecting") {
      throw new Error("Only a connected telemetry integration can be reassigned.");
    }
    assertAutomaticOperationAllowed({ collectionMode: readCollectionSubject(integration).kind, operation: "reassign" });
    const currentAccount = integration.assignedCollectorAccountId
      ? await ctx.db.get(integration.assignedCollectorAccountId)
      : null;
    if (!currentAccount || !["quarantined", "retiring", "retired"].includes(currentAccount.state)) {
      throw new Error("Quarantine or retire the unavailable collector account before reassignment.");
    }
    const targetAccount = args.targetCollectorAccountId
      ? await ctx.db.get(args.targetCollectorAccountId)
      : await chooseCollectorAccount(ctx, currentAccount._id);
    requireTargetCapacity(targetAccount, currentAccount, now);
    const lease = await activeLeaseForIntegration(ctx, integration._id);
    if (lease) await ctx.db.patch(lease._id, { state: "released", releasedAt: now, updatedAt: now });
    await ctx.db.patch(currentAccount._id, {
      assignedGroupCount: Math.max(0, currentAccount.assignedGroupCount - 1),
      updatedAt: now,
    });
    await ctx.db.patch(targetAccount._id, {
      assignedGroupCount: targetAccount.assignedGroupCount + 1,
      updatedAt: now,
    });
    const subject = readCollectionSubject(integration);
    await ctx.db.patch(integration._id, {
      assignedCollectorAccountId: targetAccount._id,
      state: "connecting",
      backoffUntil: undefined,
      consecutiveFailures: 0,
      nextPollAt: now,
      updatedAt: now,
    });
    await transitionCoverage(
      ctx,
      integration._id,
      "unknown",
      now,
      "first_party",
      "account-reassignment",
      "collector_account_reassigned",
    );
    await audit(ctx, {
      ...(subject.kind === "managed" ? { communityProfileId: subject.communityProfileId } : {}),
      integrationId: integration._id,
      collectorAccountId: targetAccount._id,
      action: "assignment.reassign",
      result: "success",
      detail: args.reason,
      now,
    });
    return targetAccount._id;
  },
});

type Account = Doc<"collectorAccounts">;

async function propagateAccountState(
  ctx: MutationCtx,
  integration: Doc<"communityVrchatIntegrations">,
  state: Account["state"],
  now: number,
  cooldownUntil: number | undefined,
) {
  const subject = readCollectionSubject(integration);
  const integrationState =
    integration.state === "disconnecting"
      ? "disconnecting"
      : state === "ready"
        ? subject.kind === "automatic"
          ? "degraded"
          : "connecting"
        : state === "auth_required"
          ? "auth_required"
          : "degraded";
  await ctx.db.patch(integration._id, {
    state: integrationState,
    nextPollAt: state === "ready" ? now : undefined,
    ...(state === "ready"
      ? { backoffUntil: undefined }
      : cooldownUntil === undefined
        ? {}
        : { backoffUntil: cooldownUntil }),
    updatedAt: now,
  });
  await transitionCoverage(
    ctx,
    integration._id,
    state === "ready" ? "unknown" : "degraded",
    now,
    "first_party",
    "account-state",
    state === "ready" ? "account_recovery_pending" : `account_${state}`,
  );
}

function registrationLimits(
  args: { capacity?: number; reservedHeadroom?: number; secretRef: string; workerKeyHash: string },
  existing: Account | null,
) {
  // A credential rotation re-registers with only the credential fields;
  // omitted limits keep the account's current values, not the defaults.
  const capacity = Math.max(1, Math.floor(args.capacity ?? existing?.capacity ?? 100));
  const reservedHeadroom = Math.max(1, Math.floor(args.reservedHeadroom ?? existing?.reservedHeadroom ?? 15));
  if (reservedHeadroom >= capacity) {
    throw new Error("Collector account headroom must be below capacity.");
  }
  if (!/^(arn:aws:secretsmanager:|secret:\/\/)[^\s]+$/i.test(args.secretRef.trim())) {
    throw new Error("Collector credentials must be stored behind an external secret reference.");
  }
  if (!/^[a-f0-9]{64}$/i.test(args.workerKeyHash.trim())) {
    throw new Error("Collector worker key hash must be a SHA-256 hex digest.");
  }
  if (existing && existing.assignedGroupCount > capacity - reservedHeadroom) {
    throw new Error("Collector capacity cannot be reduced below its current assignments and reserved headroom.");
  }
  return { capacity, reservedHeadroom };
}

function requireTargetCapacity(
  targetAccount: Account | null,
  currentAccount: Account,
  now: number,
): asserts targetAccount is Account {
  if (
    !targetAccount ||
    targetAccount._id === currentAccount._id ||
    targetAccount.state !== "ready" ||
    targetAccount.killSwitchEnabled ||
    (targetAccount.cooldownUntil ?? 0) > now ||
    targetAccount.assignedGroupCount >= targetAccount.capacity - targetAccount.reservedHeadroom
  ) {
    throw new Error("No healthy target collector account has reserved capacity.");
  }
}
