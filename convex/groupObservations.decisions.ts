import { enabledClubFeatures } from "./_clubConnection";
import { transitionCoverage } from "./_collectionCoverage";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { groupRegistry, readCollectionSubject } from "./_groupObservationPolicy";
import { canonicalIntegration, type Integration, type Policy } from "./groupObservations.references";

export async function revokeStatisticsAdmission(
  ctx: MutationCtx,
  row: Doc<"communityVrchatIntegrations">,
  now: number,
) {
  const grant = row.statisticsAdmission;
  if (!grant || grant.revokedAt !== undefined) return;
  const leases = await ctx.db
    .query("collectorAccountLeases")
    .withIndex("by_integrationId_state", (q) => q.eq("integrationId", row._id).eq("state", "active"))
    .take(101);
  if (leases.length > 100) throw new Error("Integration leases require reconciliation.");
  for (const lease of leases) await ctx.db.patch(lease._id, { state: "released", releasedAt: now, updatedAt: now });
  await ctx.db.patch(row._id, {
    statisticsAdmission: {
      ...grant,
      revokedAt: now,
      phase: row.assignedCollectorAccountId ? "cleanup_pending" : "cancelled",
    },
    // A later verified managed publication choice may supersede cancellation.
    publicationPolicy: "automatic_aggregate",
    leaseGeneration: row.leaseGeneration + 1,
    state:
      readCollectionSubject(row).kind === "managed"
        ? row.state
        : row.assignedCollectorAccountId
          ? "disconnecting"
          : "disconnected",
    nextPollAt: row.assignedCollectorAccountId ? now : undefined,
    updatedAt: now,
  });
}

export async function reconcileStoppedIntegration(
  ctx: MutationCtx,
  integration: Doc<"communityVrchatIntegrations">,
  now: number,
) {
  const policy = await groupRegistry(ctx.db, integration.vrchatGroupId);
  if (policy?.decision.kind !== "stopped") return;
  if (integration.statisticsAdmission && readCollectionSubject(integration).kind === "automatic") {
    await revokeStatisticsAdmission(ctx, integration, now);
    return;
  }
  if (["disconnected", "disconnecting"].includes(integration.state)) return;
  if (
    readCollectionSubject(integration).kind === "managed" &&
    enabledClubFeatures(integration).some((feature) => feature !== "analytics")
  )
    return;
  await ctx.db.patch(integration._id, {
    state: integration.assignedCollectorAccountId ? "disconnecting" : "disconnected",
    nextPollAt: integration.assignedCollectorAccountId ? now : undefined,
    disconnectedAt: integration.assignedCollectorAccountId ? undefined : now,
    leaseGeneration: integration.leaseGeneration + 1,
    updatedAt: now,
  });
}

type DecisionInput = {
  vrchatGroupId: string;
  decision: "stop" | "resume";
  republishRetainedHistory?: boolean;
  actor: "verified_operator" | "moderation";
  subject: Doc<"communityTelemetryAuditEvents">["actor"];
  reason: string;
};

function observationDecision(input: DecisionInput, canonical: Integration | undefined, now: number) {
  const decision =
    input.decision === "stop"
      ? { kind: "stopped" as const, actor: input.actor, reason: input.reason, at: now }
      : canonical &&
          readCollectionSubject(canonical).kind === "managed" &&
          !enabledClubFeatures(canonical).includes("analytics")
        ? { kind: "admission_blocked" as const, reason: "analytics_disabled" as const, actor: input.actor, at: now }
        : { kind: "enabled" as const, at: now };
  const values = {
    decision,
    queuedAdmission: undefined,
    updatedAt: now,
    ...(input.decision === "resume" ? { publicHistoryStartAt: input.republishRetainedHistory === true ? 0 : now } : {}),
  };
  return values;
}

function ensureCanResume(rows: Integration[], canonical: Integration | undefined, input: DecisionInput) {
  if (
    input.decision === "resume" &&
    ((rows.length && !canonical) || rows.some((row) => row._id !== canonical?._id && row.state !== "disconnected"))
  )
    throw new Error("Group connections require reconciliation.");
}

async function resumeIntegration(
  ctx: MutationCtx,
  integration: Integration,
  policyId: Id<"vrchatGroupObservationPolicies">,
  decision: Policy["decision"],
  now: number,
) {
  if (integration.statisticsAdmission && readCollectionSubject(integration).kind === "automatic") return;
  const scope = readCollectionSubject(integration);
  if (["disconnected", "disconnecting"].includes(integration.state)) {
    await ctx.db.patch(integration._id, {
      state: integration.assignedCollectorAccountId ? "degraded" : "disconnected",
      disconnectedAt: undefined,
      nextPollAt: now,
    });
    if (!integration.assignedCollectorAccountId && decision.kind === "enabled")
      await ctx.db.patch(policyId, {
        queuedAdmission: { priority: scope.kind, queuedAt: now, dueAt: now },
      });
  }
}

async function recordDecision(ctx: MutationCtx, input: DecisionInput, canonical: Integration | undefined, now: number) {
  await ctx.db.insert("communityTelemetryAuditEvents", {
    integrationId: canonical?._id,
    actor: input.subject,
    action: `group_observation.${input.decision}`,
    result: input.actor,
    detail: `${input.vrchatGroupId}:${input.reason}:${input.republishRetainedHistory === true ? "republish_retained" : "new_history"}`,
    createdAt: now,
  });
}
export async function changeObservationDecision(ctx: MutationCtx, input: DecisionInput) {
  const now = Date.now();
  const registry = await groupRegistry(ctx.db, input.vrchatGroupId);
  const rows = await ctx.db
    .query("communityVrchatIntegrations")
    .withIndex("by_vrchatGroupId", (q) => q.eq("vrchatGroupId", input.vrchatGroupId))
    .take(101);
  if (rows.length > 100) throw new Error("Group connections require reconciliation.");
  const canonical = canonicalIntegration(registry, rows);
  ensureCanResume(rows, canonical, input);
  if (input.decision === "resume" && registry?.decision.kind === "enabled") return null;
  const values = observationDecision(input, canonical, now);
  const policyId =
    registry?._id ??
    (await ctx.db.insert("vrchatGroupObservationPolicies", {
      vrchatGroupId: input.vrchatGroupId,
      integrationId: canonical?._id,
      ...values,
      createdAt: now,
    }));
  if (registry) await ctx.db.patch(registry._id, values);
  // Invalidate the shared group lease, including a standalone request racing stop then resume.
  const metadata = await ctx.db
    .query("vrchatGroupMemberMetadata")
    .withIndex("by_vrchatGroupId", (q) => q.eq("vrchatGroupId", input.vrchatGroupId))
    .unique();
  if (metadata) await ctx.db.patch(metadata._id, { claimToken: undefined, claimExpiresAt: undefined });
  for (const integration of rows) {
    const lease = await ctx.db
      .query("collectorAccountLeases")
      .withIndex("by_integrationId_state", (q) => q.eq("integrationId", integration._id).eq("state", "active"))
      .first();
    if (lease) await ctx.db.patch(lease._id, { state: "released", releasedAt: now, updatedAt: now });
    await ctx.db.patch(integration._id, { leaseGeneration: integration.leaseGeneration + 1, updatedAt: now });
    if (input.decision === "stop") {
      await reconcileStoppedIntegration(ctx, { ...integration, leaseGeneration: integration.leaseGeneration + 1 }, now);
      await transitionCoverage(
        ctx,
        integration._id,
        "unknown",
        now,
        "first_party",
        "observation-decision",
        "observation_stopped",
      );
    } else if (integration._id === canonical?._id) {
      await resumeIntegration(ctx, integration, policyId, values.decision, now);
    }
  }
  await recordDecision(ctx, input, canonical, now);
  return null;
}
