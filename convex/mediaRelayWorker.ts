import { NativeTrialConfigSchema } from "../packages/media-relay/src/trial/policy";
import { activeNativeTrial, relayEnabled, relayOperationState } from "./_mediaRelayOperations";
import { resolveRelayGrant } from "./mediaRelayPlayback";
import { GatewayAuthorizationSchema } from "../packages/media-relay/src/contracts";
import { type ObjectType, v } from "convex/values";
import { type MutationCtx, mutation, query } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import {
  PublishedSnapshotSchema,
  continuityAfter,
  snapshotObjectKey,
  isSnapshotFresh,
  areRenditionsPlayable,
  SourceDescriptorSchema,
  SourceStateSchema,
  SourceTerminalReasonSchema,
  WorkerObservationSchema,
} from "../packages/media-relay/src";
import { authority, capacity, lease, owned, register, source } from "./_mediaRelayControl";
const identity = {
  credential: v.string(),
  workerId: v.string(),
  workerEpoch: v.number(),
  streamKey: v.string(),
};
const ownership = { ...identity, epoch: v.number() };
// Deployment-authenticated RPCs. A browser identity conveys no worker authority.
export const registerWorker = mutation({
  args: { credential: v.string(), observation: v.any() },
  handler: (ctx, args) => register(ctx, args.credential, WorkerObservationSchema.parse(args.observation)),
});
export const claimSource = mutation({
  args: identity,
  handler: async (ctx, args) => {
    const now = Date.now();
    const binding = await authority(ctx, args.credential, args);
    const row = await source(ctx, args.streamKey);
    if (row.leaseExpiresAt !== undefined && row.leaseExpiresAt > now) throw Error("Source already leased");
    if (row.state === "draining" || row.state === "stopped" || row.state === "unavailable")
      throw Error("Source is not runnable");
    await capacity(ctx, binding, now, false);
    const granted = lease(row.streamKey, args.workerId, (row.epoch ?? 0) + 1, now);
    await ctx.db.patch(row._id, {
      epoch: granted.epoch,
      owner: { workerId: args.workerId, workerEpoch: args.workerEpoch },
      leaseExpiresAt: granted.expiresAt,
      state: "starting",
      recoveryStartedAt: row.recoveryStartedAt ?? now,
      updatedAt: now,
    });
    return granted;
  },
});
export const renewSource = mutation({
  args: ownership,
  handler: async (ctx, args) => {
    const now = Date.now();
    const binding = await authority(ctx, args.credential, args);
    const row = await owned(ctx, args, now);
    await capacity(ctx, binding, now, true);
    if (row.state === "draining") throw Error("Source draining");
    const granted = lease(row.streamKey, args.workerId, args.epoch, now);
    await ctx.db.patch(row._id, {
      leaseExpiresAt: granted.expiresAt,
      updatedAt: now,
    });
    return granted;
  },
});
const observationArgs = {
  ...ownership,
  state: v.string(),
  progressAt: v.number(),
  terminalReason: v.optional(v.string()),
  trialId: v.optional(v.string()),
};
type ObservationArgs = ObjectType<typeof observationArgs>;
type RelaySource = Doc<"mediaRelaySources">;
type SourceState = ReturnType<typeof SourceStateSchema.parse>;
type TerminalReason = ReturnType<typeof SourceTerminalReasonSchema.parse>;
function observationState(args: ObservationArgs) {
  const state = SourceStateSchema.parse(args.state);
  const terminalReason =
    args.terminalReason === undefined ? undefined : SourceTerminalReasonSchema.parse(args.terminalReason);
  if (terminalReason !== undefined && state !== "unavailable") throw Error("Invalid terminal reason");
  const terminal = state === "stopped" || state === "unavailable";
  return { state, terminalReason, terminal };
}
async function checkTrialCleanup(ctx: MutationCtx, args: ObservationArgs, terminal: boolean) {
  const operation = await relayOperationState(ctx.db);
  const trial = NativeTrialConfigSchema.parse(JSON.parse(operation?.trialConfiguration ?? "null"));
  if (
    !terminal ||
    operation?.trialId !== args.trialId ||
    trial.source.streamKey !== args.streamKey ||
    trial.worker.workerId !== args.workerId ||
    trial.worker.workerEpoch !== args.workerEpoch
  )
    throw Error("Finite cleanup identity mismatch");
}
async function endOwnership(
  ctx: MutationCtx,
  args: ObservationArgs,
  candidate: RelaySource,
  state: SourceState,
  terminalReason: TerminalReason | undefined,
  now: number,
) {
  if (
    candidate.owner?.workerId !== args.workerId ||
    candidate.owner?.workerEpoch !== args.workerEpoch ||
    candidate.epoch !== args.epoch ||
    !Number.isFinite(args.progressAt) ||
    args.progressAt < 0 ||
    args.progressAt > (candidate.progressAt ?? 0)
  )
    throw Error("Source cleanup denied");
  await ctx.db.patch(candidate._id, {
    state,
    ...(terminalReason === undefined ? {} : { terminalReason }),
    owner: undefined,
    leaseExpiresAt: undefined,
    updatedAt: now,
  });
  return null;
}
async function recordObservation(
  ctx: MutationCtx,
  args: ObservationArgs,
  state: SourceState,
  terminalReason: TerminalReason | undefined,
  terminal: boolean,
  now: number,
) {
  const row = await owned(ctx, args, now, terminal);
  if (
    state === "queued" ||
    !Number.isFinite(args.progressAt) ||
    args.progressAt < 0 ||
    args.progressAt > now ||
    args.progressAt < (row.progressAt ?? 0) ||
    (row.state === "draining" && state !== "stopped" && state !== "unavailable" && state !== "draining")
  )
    throw Error("Invalid source observation");

  await ctx.db.patch(row._id, {
    state,
    progressAt: args.progressAt,
    updatedAt: now,
    ...(terminal ? { owner: undefined, leaseExpiresAt: undefined } : {}),
    ...(state === "unavailable"
      ? {
          terminalReason: terminalReason ?? row.terminalReason ?? "unavailable",
        }
      : {}),
  });
  return null;
}
export const observeSource = mutation({
  args: observationArgs,
  handler: async (ctx, args) => {
    const now = Date.now();
    await authority(ctx, args.credential, args);
    const { state, terminal, terminalReason } = observationState(args);
    const candidate = await source(ctx, args.streamKey, terminal);
    let trialCleanup = false;
    if (args.trialId !== undefined) {
      await checkTrialCleanup(ctx, args, terminal);
      trialCleanup = true;
      if (!candidate.owner && candidate.epoch === args.epoch && ["stopped", "unavailable"].includes(candidate.state))
        return null;
    }
    // Cleanup acknowledgment is not authority: it can only end this exact old
    // ownership and must preserve the last durable progress timestamp.
    if (terminal && candidate.leaseExpiresAt !== undefined && (candidate.leaseExpiresAt <= now || trialCleanup)) {
      return endOwnership(ctx, args, candidate, state, terminalReason, now);
    }
    return recordObservation(ctx, args, state, terminalReason, terminal, now);
  },
});
export const releaseSource = mutation({
  args: ownership,
  handler: async (ctx, args) => {
    const now = Date.now();
    await authority(ctx, args.credential, args);
    const row = await owned(ctx, args, now);
    await ctx.db.patch(row._id, {
      owner: undefined,
      leaseExpiresAt: undefined,
      progressAt: undefined,
      state: row.state === "draining" ? "stopped" : "queued",
      updatedAt: now,
    });
    return null;
  },
});

// Service-authenticated reads use mutations to share the registration/authority boundary.
export const listSources = mutation({
  args: {
    credential: v.string(),
    workerId: v.string(),
    workerEpoch: v.number(),
  },
  handler: async (ctx, args) => {
    const binding = await authority(ctx, args.credential, args);
    if (!(await relayEnabled(ctx.db))) throw Error("Relay disabled");
    const now = Date.now();
    const trial = await activeNativeTrial(ctx.db, now);
    if (trial) {
      const row = await ctx.db
        .query("mediaRelaySources")
        .withIndex("by_streamKey", (q) => q.eq("streamKey", trial.source.streamKey))
        .unique();
      return row ? [{ source: trial.source, state: row.state, admissionRevision: row.admissionRevision ?? 0 }] : [];
    }
    const own = await ctx.db
      .query("mediaRelaySources")
      .withIndex("by_owner", (q) => q.eq("owner.workerId", args.workerId))
      .take(binding.maxSources);
    const rows = [...own];
    if (!binding.draining)
      for (const state of ["queued", "starting", "ready", "recovering"] as const) {
        const candidates = await ctx.db
          .query("mediaRelaySources")
          .withIndex("by_state_lease", (q) => q.eq("state", state).lte("leaseExpiresAt", now))
          .take(binding.maxSources);
        for (const row of candidates)
          if (
            rows.length < binding.maxSources &&
            !rows.some((r) => r._id === row._id) &&
            (!row.leaseExpiresAt || row.leaseExpiresAt <= now)
          )
            rows.push(row);
      }
    return rows.map((row) => ({
      source: SourceDescriptorSchema.parse({
        streamKey: row.streamKey,
        streamId: row.streamId,
        inputFormat: row.inputFormat,
        packagingVersion: row.packagingVersion,
      }),
      state: row.state,
      admissionRevision: row.admissionRevision ?? 0,
    }));
  },
});
export const readSource = mutation({
  args: ownership,
  handler: async (ctx, args) => {
    await authority(ctx, args.credential, args);
    const row = await owned(ctx, args, Date.now());
    const video = row.snapshots?.video ? PublishedSnapshotSchema.parse(row.snapshots.video) : undefined;
    const audio = row.snapshots?.audio ? PublishedSnapshotSchema.parse(row.snapshots.audio) : undefined;
    return {
      recoveryStartedAt: row.recoveryStartedAt ?? row.createdAt,
      ...(row.progressAt === undefined ? {} : { progressAt: row.progressAt }),
      ...(!video && !audio
        ? {}
        : {
            continuity: {
              video: video ? continuityAfter(video) : { nextSequence: 0, discontinuitySequence: 0 },
              audio: audio ? continuityAfter(audio) : { nextSequence: 0, discontinuitySequence: 0 },
            },
          }),
    };
  },
});
type Snapshot = ReturnType<typeof PublishedSnapshotSchema.parse>;
function validateContinuity(row: RelaySource, snapshot: Snapshot) {
  const previous = row.snapshots?.[snapshot.rendition];
  if (previous) {
    const prior = PublishedSnapshotSchema.parse(previous);
    const next = continuityAfter(prior);
    if (
      continuityAfter(snapshot).nextSequence <= next.nextSequence ||
      snapshot.generatedAt < prior.generatedAt ||
      snapshot.discontinuitySequence < prior.discontinuitySequence
    )
      throw Error("Snapshot out of order");
    if (
      prior.epoch !== snapshot.epoch &&
      (snapshot.sequence < next.nextSequence ||
        snapshot.discontinuitySequence < next.discontinuitySequence ||
        (snapshot.sequence === next.nextSequence && !snapshot.segments[0]?.discontinuity))
    )
      throw Error("Invalid takeover continuity");
  }
}
async function publishSnapshot(ctx: MutationCtx, row: RelaySource, snapshot: Snapshot, epoch: number, now: number) {
  const snapshots = { ...row.snapshots, [snapshot.rendition]: snapshot };
  // Both advertised renditions must progress; one healthy track cannot mask a stalled sibling.
  const video = snapshots.video ? PublishedSnapshotSchema.parse(snapshots.video) : undefined;
  const audio = snapshots.audio ? PublishedSnapshotSchema.parse(snapshots.audio) : undefined;
  const playable = areRenditionsPlayable({ video, audio }, now, epoch);
  const progressAt = playable && video && audio ? Math.min(video.generatedAt, audio.generatedAt) : row.progressAt;
  await ctx.db.patch(row._id, {
    snapshots,
    ...(progressAt === undefined ? {} : { progressAt }),
    updatedAt: now,
    ...(playable ? { state: "ready" as const } : { state: "recovering" as const }),
  });
  return null;
}
export const commitSnapshot = mutation({
  args: { ...ownership, snapshot: v.any(), objectKey: v.string() },
  handler: async (ctx, args) => {
    await authority(ctx, args.credential, args);
    if (!(await relayEnabled(ctx.db))) throw Error("Relay disabled");
    const now = Date.now(),
      row = await owned(ctx, args, now);
    const snapshot = PublishedSnapshotSchema.parse(args.snapshot);
    if (
      snapshot.streamKey !== args.streamKey ||
      snapshot.epoch !== args.epoch ||
      snapshotObjectKey(snapshot) !== args.objectKey ||
      !isSnapshotFresh(snapshot, now) ||
      row.state === "draining" ||
      row.state === "unavailable" ||
      row.state === "stopped"
    )
      throw Error("Publication fenced");
    validateContinuity(row, snapshot);
    return publishSnapshot(ctx, row, snapshot, args.epoch, now);
  },
});

function authorizeGateway(credential: string) {
  const expected = process.env.MEDIA_RELAY_GATEWAY_TOKEN;
  if (!expected || expected === process.env.MEDIA_RELAY_WORKER_TOKEN || credential !== expected)
    throw Error("Gateway authentication denied");
}
function gatewayStatus(row: RelaySource, rendition: "video" | "audio") {
  return {
    state:
      row.state === "ready" && !areRenditionsPlayable(row.snapshots ?? {}, Date.now(), row.epoch)
        ? "recovering"
        : row.state,
    epoch: row.epoch ?? null,
    leaseExpiresAt: row.leaseExpiresAt ?? null,
    snapshot: (row.leaseExpiresAt ?? 0) > Date.now() ? (row.snapshots?.[rendition] ?? null) : null,
  };
}
// Gateway token has read-only playback scope and cannot be reused as worker authority.
export const readGateway = query({
  args: {
    credential: v.string(),
    grantId: v.string(),
    rendition: v.union(v.literal("video"), v.literal("audio")),
  },
  handler: async (ctx, args) => {
    authorizeGateway(args.credential);
    const resolved = await resolveRelayGrant(ctx.db, args.grantId, Date.now());
    if (resolved.kind === "denied") return GatewayAuthorizationSchema.parse({ kind: "denied" });
    const row = await ctx.db
      .query("mediaRelaySources")
      .withIndex("by_streamKey", (q) => q.eq("streamKey", resolved.grant.streamKey))
      .unique();
    if (!row || row.state === "stopped" || row.state === "unavailable" || row.state === "draining")
      return GatewayAuthorizationSchema.parse({
        kind: "unavailable",
        reason: row?.terminalReason ?? "unavailable",
      });
    const trial = await activeNativeTrial(ctx.db);
    if (trial && (row.owner?.workerId !== trial.worker.workerId || row.owner.workerEpoch !== trial.worker.workerEpoch))
      return GatewayAuthorizationSchema.parse({ kind: "unavailable", reason: "unavailable" });
    return GatewayAuthorizationSchema.parse({
      kind: "active",
      grant: resolved.grant,
      ...gatewayStatus(row, args.rendition),
    });
  },
});
