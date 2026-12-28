import { internal } from "./_generated/api";
import { activeNativeTrial, relayEnabled, relayOperationState } from "./_mediaRelayOperations";
import { currentUserOrNull } from "./_identity";
import { matchesTrialContext } from "../packages/media-relay/src/trial/policy";
import { v } from "convex/values";
import {
  mutation,
  query,
  internalQuery,
  internalMutation,
  type DatabaseReader,
  type MutationCtx,
} from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import { relayContextValidator } from "./_mediaRelayTables";
import { authorizeRelayContext, isRelaySequence } from "./_mediaRelayAuthorization";
import { getPublicEventBySlug } from "./_eventPublic";
import {
  AdmissionSchema,
  PlaybackGrantSchema,
  PublicContextSchema,
  StreamIdSchema,
  streamKeyFor,
  RELAY_POLICY,
  areRenditionsPlayable,
  type PublicContext,
  type Admission,
  type PlaybackRebind,
} from "../packages/media-relay/src";

function positiveBounded(value: string | undefined, max: number): number {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 && parsed <= max ? parsed : 0;
}
async function admissionConfig(db: DatabaseReader, now = Date.now()) {
  const trial = await activeNativeTrial(db, now);
  if (trial) return { enabled: true, sources: 1, grants: 2, perMinute: 4, trial };
  const sources = positiveBounded(process.env.MEDIA_RELAY_MAX_SOURCES, 1000);
  const grants = positiveBounded(process.env.MEDIA_RELAY_MAX_GRANTS, 10000);
  const perMinute = positiveBounded(process.env.MEDIA_RELAY_ADMISSIONS_PER_MINUTE, 10000);
  return {
    enabled: process.env.MEDIA_RELAY_ENABLED === "true" && sources > 0 && grants > 0 && perMinute > 0,
    sources,
    grants,
    perMinute,
    trial,
  };
}
async function admissionQuota(
  db: DatabaseReader,
  now: number,
  config: Awaited<ReturnType<typeof admissionConfig>>,
  continuing = false,
) {
  const recent = await db
    .query("mediaRelayGrants")
    .withIndex("by_issuedAt", (q) => q.gt("issuedAt", now - 60000))
    .take(config.perMinute);
  const rate = await db
    .query("mediaRelayRestartRate")
    .withIndex("by_key", (q) => q.eq("key", "global"))
    .unique();
  const attempts = (rate?.attempts ?? []).filter((at) => at > now - 60000);
  const active = config.trial
    ? []
    : await db
        .query("mediaRelayGrants")
        .withIndex("by_releasedAt_expiresAt", (q) => q.eq("releasedAt", undefined).gt("expiresAt", now))
        .take(config.grants + (continuing ? 1 : 0));
  return {
    rate,
    attempts,
    limited:
      recent.length + attempts.length >= config.perMinute ||
      (continuing ? active.length > config.grants : active.length >= config.grants),
  };
}
async function sourceCapacityAvailable(db: DatabaseReader, limit: number) {
  let count = 0;
  for (const state of ["queued", "starting", "ready", "recovering", "draining"] as const) {
    count += (
      await db
        .query("mediaRelaySources")
        .withIndex("by_state", (q) => q.eq("state", state))
        .take(limit)
    ).length;
  }
  return count < limit;
}
type AdmissionConfig = Awaited<ReturnType<typeof admissionConfig>>;
function allowedTrialGrant(config: AdmissionConfig, row: Doc<"mediaRelayGrants">, streamId: string) {
  if (
    (!config.trial && row.trialId !== undefined) ||
    !streamId ||
    (config.trial &&
      (row.trialId !== config.trial.trialId ||
        !matchesTrialContext(config.trial, row.context, streamId) ||
        row.issuedAt < config.trial.startsAt ||
        row.expiresAt > config.trial.expiresAt))
  )
    return false;
  return true;
}

export async function resolveRelayGrant(db: DatabaseReader, grantId: string, now: number) {
  const denied = { kind: "denied", reason: "unavailable" } as const;
  const config = await admissionConfig(db, now);
  if (!config.enabled || !(await relayEnabled(db)) || !Number.isFinite(now)) return denied;
  const row = await db
    .query("mediaRelayGrants")
    .withIndex("by_grantId", (q) => q.eq("grantId", grantId))
    .unique();
  if (!row || row.releasedAt !== undefined || now < row.issuedAt || now >= row.expiresAt) return denied;
  const streamId = row.streamKey.split("/")[1];
  if (!allowedTrialGrant(config, row, streamId)) return denied;
  const authorized = await authorizeRelayContext(db, row.context, streamId, now, true);
  if (!authorized || authorized.contextRevision !== row.contextRevision) return denied;
  const grant = PlaybackGrantSchema.parse({
    id: row.grantId,
    streamKey: row.streamKey,
    context: row.context,
    contextRevision: row.contextRevision,
    issuedAt: row.issuedAt,
    expiresAt: row.expiresAt,
    renditions: ["video", "audio"],
  });
  return { kind: "valid", grant, metadata: authorized.metadata } as const;
}
function playbackOrigin(origin: string) {
  let base: URL;
  try {
    base = new URL(origin);
  } catch {
    return null;
  }
  if (base.protocol !== "https:" || base.username || base.password || base.search || base.hash) return null;
  return base;
}
function readyToPlay(source: Doc<"mediaRelaySources">, trial: AdmissionConfig["trial"]) {
  const previousTrialOwner =
    trial &&
    (source.owner?.workerId !== trial.worker.workerId || source.owner.workerEpoch !== trial.worker.workerEpoch);
  return source.state === "ready" && !previousTrialOwner;
}
async function playback(db: DatabaseReader, grantId: string, now: number): Promise<Admission> {
  const resolved = await resolveRelayGrant(db, grantId, now);
  if (resolved.kind === "denied") return { kind: "unavailable", reason: resolved.reason };
  const source = await db
    .query("mediaRelaySources")
    .withIndex("by_streamKey", (q) => q.eq("streamKey", resolved.grant.streamKey))
    .unique();
  if (!source || ["stopped", "draining", "unavailable"].includes(source.state))
    return {
      kind: "unavailable",
      reason: source?.terminalReason ?? "unavailable",
    };
  // Delivery origin is server configuration, never caller-controlled.
  const origin = (await activeNativeTrial(db, now))?.origin ?? process.env.MEDIA_RELAY_PLAYBACK_ORIGIN;
  const trial = await activeNativeTrial(db, now);
  if (
    !readyToPlay(source, trial) ||
    !origin ||
    (source.leaseExpiresAt ?? 0) <= now ||
    !areRenditionsPlayable(source.snapshots ?? {}, now, source.epoch)
  )
    return { kind: "preparing", grantId, retryAfterMs: 1000 };
  const base = playbackOrigin(origin);
  if (!base) return { kind: "unavailable", reason: "unavailable" };
  const prefix = `${base.href.replace(/\/$/, "")}/p/${encodeURIComponent(grantId)}`;
  return AdmissionSchema.parse({
    kind: "ready",
    grant: resolved.grant,
    metadata: resolved.metadata,
    videoPlaylist: `${prefix}/video/index.m3u8`,
    audioPlaylist: `${prefix}/audio/index.m3u8`,
  });
}
async function mayContinue(db: DatabaseReader, context: PublicContext, grantId: string, now: number) {
  const proof = await resolveRelayGrant(db, grantId, now);
  if (
    proof.kind !== "valid" ||
    proof.grant.context.kind !== "event" ||
    context.kind !== "event" ||
    proof.grant.context.eventId !== context.eventId
  )
    return false;
  const eventId = db.normalizeId("events", context.eventId);
  const event = eventId ? await db.get(eventId) : null;
  const projected = await getPublicEventBySlug(db, event);
  if (!projected || !isRelaySequence(projected)) return false;
  return true;
}
function blockedTrialSource(config: AdmissionConfig, source: Doc<"mediaRelaySources"> | null, now: number) {
  if (
    config.trial &&
    source &&
    ["stopped", "unavailable", "draining"].includes(source.state) &&
    !(
      source.state !== "draining" &&
      source.trialRearmId === config.trial.trialId &&
      (source.leaseExpiresAt === undefined || source.leaseExpiresAt <= now)
    )
  )
    return true;
  return false;
}
async function admitSource(
  ctx: MutationCtx,
  config: AdmissionConfig,
  streamKey: string,
  streamId: string,
  now: number,
): Promise<Admission | null> {
  const source = await ctx.db
    .query("mediaRelaySources")
    .withIndex("by_streamKey", (q) => q.eq("streamKey", streamKey))
    .unique();
  if (blockedTrialSource(config, source, now)) return { kind: "unavailable", reason: "unavailable" };
  if (!source || source.state === "stopped" || source.state === "unavailable") {
    if (!(await sourceCapacityAvailable(ctx.db, config.sources)))
      return { kind: "capacityLimited", retryAfterMs: 1000 };
    if (source)
      await ctx.db.patch(source._id, {
        state: "queued",
        trialRearmId: undefined,
        updatedAt: now,
        progressAt: undefined,
        recoveryStartedAt: undefined,
        terminalReason: undefined,
        admissionRevision: (source.admissionRevision ?? 0) + 1,
      });
    else
      await ctx.db.insert("mediaRelaySources", {
        streamKey,
        streamId: streamId,
        inputFormat: "vrcdn_fmp4",
        packagingVersion: 1,
        state: "queued",
        createdAt: now,
        updatedAt: now,
      });
  }
  if (source?.state === "draining") return { kind: "capacityLimited", retryAfterMs: 1000 };
  return null;
}
async function chargeTrialGrant(ctx: MutationCtx, config: AdmissionConfig): Promise<Admission | null> {
  if (config.trial) {
    const operation = await relayOperationState(ctx.db);
    if (!operation || (operation.trialGrantsIssued ?? 0) >= 2) return { kind: "capacityLimited", retryAfterMs: 60000 };
    await ctx.db.patch(operation._id, { trialGrantsIssued: (operation.trialGrantsIssued ?? 0) + 1 });
  }
  return null;
}

async function issueGrant(
  ctx: MutationCtx,
  config: AdmissionConfig,
  streamId: string,
  context: PublicContext,
  contextRevision: number,
  now: number,
): Promise<Admission> {
  // Bounded indexed reads, matching existing quota conventions. OCC serializes concurrent admissions.
  if ((await admissionQuota(ctx.db, now, config)).limited) return { kind: "capacityLimited", retryAfterMs: 60000 };
  const streamKey = streamKeyFor(streamId);
  const refusal = (await admitSource(ctx, config, streamKey, streamId, now)) ?? (await chargeTrialGrant(ctx, config));
  if (refusal) return refusal;
  const grantId = crypto.randomUUID();
  await ctx.db.insert("mediaRelayGrants", {
    grantId,
    ...(config.trial ? { trialId: config.trial.trialId } : {}),
    streamKey,
    context: context,
    contextRevision: contextRevision,
    issuedAt: now,
    expiresAt: Math.min(now + RELAY_POLICY.grantLifetimeMs, config.trial?.expiresAt ?? Infinity),
  });
  return playback(ctx.db, grantId, now);
}

export const openPlayback = mutation({
  args: {
    context: relayContextValidator,
    streamId: v.string(),
    preferredMode: v.union(v.literal("audio"), v.literal("video")),
    continuationGrantId: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<Admission> => {
    const config = await admissionConfig(ctx.db);
    config.enabled = config.enabled && (await relayEnabled(ctx.db));
    if (!config.enabled) return { kind: "unavailable", reason: "disabled" };
    const context = PublicContextSchema.safeParse(args.context);
    const streamId = StreamIdSchema.safeParse(args.streamId);
    if (!context.success || !streamId.success) return { kind: "unavailable", reason: "unsupported" };
    const now = Date.now();
    if (config.trial) {
      const user = await currentUserOrNull(ctx);
      if (user?._id !== config.trial.operatorUserId || !matchesTrialContext(config.trial, context.data, streamId.data))
        return { kind: "unavailable", reason: "unavailable" };
    }
    const continuing = !!args.continuationGrantId;
    if (args.continuationGrantId && !(await mayContinue(ctx.db, context.data, args.continuationGrantId, now)))
      return { kind: "unavailable", reason: "unavailable" };
    const authorized = await authorizeRelayContext(ctx.db, context.data, streamId.data, now, continuing);
    if (!authorized) return { kind: "unavailable", reason: "unavailable" };
    return issueGrant(ctx, config, streamId.data, context.data, authorized.contextRevision, now);
  },
});
export const getPlayback = query({
  args: { grantId: v.string() },
  handler: (ctx, args): Promise<Admission> => playback(ctx.db, args.grantId, Date.now()),
});
export const releasePlayback = mutation({
  args: { grantId: v.string() },
  handler: async (ctx, args) => {
    const row = await ctx.db
      .query("mediaRelayGrants")
      .withIndex("by_grantId", (q) => q.eq("grantId", args.grantId))
      .unique();
    if (row && row.releasedAt === undefined) await ctx.db.patch(row._id, { releasedAt: Date.now() });
  },
});
export const resolveGrant = internalQuery({
  args: { grantId: v.string(), now: v.number() },
  handler: (ctx, args) => resolveRelayGrant(ctx.db, args.grantId, args.now),
});

/** Foreground renewal of an existing capability. Never admits or restarts a source. */
export const refreshPlayback = mutation({
  args: { grantId: v.string() },
  handler: async (ctx, args): Promise<Admission> => {
    const now = Date.now();
    const resolved = await resolveRelayGrant(ctx.db, args.grantId, now);
    if (resolved.kind === "denied") return { kind: "unavailable", reason: "unavailable" };
    // At most one effective extension per eleven hours. OCC serializes concurrent refreshes.
    if (resolved.grant.expiresAt - now <= 60 * 60 * 1000) {
      const row = await ctx.db
        .query("mediaRelayGrants")
        .withIndex("by_grantId", (q) => q.eq("grantId", args.grantId))
        .unique();
      const expiry = Math.min(
        now + RELAY_POLICY.grantLifetimeMs,
        (await activeNativeTrial(ctx.db, now))?.expiresAt ?? Infinity,
      );
      if (row && expiry > row.expiresAt) await ctx.db.patch(row._id, { expiresAt: expiry });
    }
    return playback(ctx.db, args.grantId, now);
  },
});

/** Deliberate retry only. Retains a current capability; reads/refresh never call this. */
export const restartPlayback = mutation({
  args: { grantId: v.string() },
  handler: async (ctx, args): Promise<Admission> => {
    const now = Date.now();
    const config = await admissionConfig(ctx.db);
    config.enabled = config.enabled && (await relayEnabled(ctx.db));
    const resolved = await resolveRelayGrant(ctx.db, args.grantId, now);
    if (resolved.kind === "denied") {
      const row = await ctx.db
        .query("mediaRelayGrants")
        .withIndex("by_grantId", (q) => q.eq("grantId", args.grantId))
        .unique();
      return {
        kind: "unavailable",
        reason: row && row.releasedAt === undefined && now >= row.expiresAt ? "expired" : "unavailable",
      };
    }
    if (config.trial) return playback(ctx.db, args.grantId, now);
    const source = await ctx.db
      .query("mediaRelaySources")
      .withIndex("by_streamKey", (q) => q.eq("streamKey", resolved.grant.streamKey))
      .unique();
    if (!source) return { kind: "unavailable", reason: "unavailable" };
    if (source.terminalReason === "unsupported") return { kind: "unavailable", reason: "unsupported" };
    if (source.state !== "stopped" && source.state !== "unavailable") return playback(ctx.db, args.grantId, now);
    const quota = await admissionQuota(ctx.db, now, config, true);
    if (quota.limited) return { kind: "capacityLimited", retryAfterMs: 60000 };
    if (!(await sourceCapacityAvailable(ctx.db, config.sources)))
      return { kind: "capacityLimited", retryAfterMs: 1000 };
    const attempts = [...quota.attempts, now];
    if (quota.rate) await ctx.db.patch(quota.rate._id, { attempts });
    else await ctx.db.insert("mediaRelayRestartRate", { key: "global", attempts });
    await ctx.db.patch(source._id, {
      state: "queued",
      updatedAt: now,
      progressAt: undefined,
      recoveryStartedAt: undefined,
      terminalReason: undefined,
      admissionRevision: (source.admissionRevision ?? 0) + 1,
    });
    return playback(ctx.db, args.grantId, now);
  },
});

/** Identity-only advancement for consecutive slots of the exact same native source. */
export const rebindPlayback = mutation({
  args: {
    grantId: v.string(),
    selectedSourceId: v.string(),
    expectedSelectedSourceId: v.string(),
    expectedContextRevision: v.number(),
  },
  handler: async (ctx, args): Promise<PlaybackRebind> => {
    const now = Date.now();
    const denied = { kind: "denied" } as const;
    const resolved = await resolveRelayGrant(ctx.db, args.grantId, now);
    if (
      resolved.kind !== "valid" ||
      resolved.grant.context.kind !== "event" ||
      resolved.grant.context.selectedSourceId !== args.expectedSelectedSourceId ||
      resolved.grant.contextRevision !== args.expectedContextRevision
    )
      return denied;
    const context = resolved.grant.context;
    const eventId = ctx.db.normalizeId("events", context.eventId);
    const event = eventId ? await ctx.db.get(eventId) : null;
    const projected = await getPublicEventBySlug(ctx.db, event);
    if (!projected || !isRelaySequence(projected)) return denied;
    const streamId = resolved.grant.streamKey.split("/")[1];
    const target = { ...context, selectedSourceId: args.selectedSourceId };
    const authorized = await authorizeRelayContext(ctx.db, target, streamId, now, true);
    if (!authorized || streamKeyFor(streamId) !== resolved.grant.streamKey) return denied;
    const row = await ctx.db
      .query("mediaRelayGrants")
      .withIndex("by_grantId", (q) => q.eq("grantId", args.grantId))
      .unique();
    if (!row) return denied;
    await ctx.db.patch(row._id, { context: target, contextRevision: authorized.contextRevision });
    return {
      kind: "rebound",
      grant: { ...resolved.grant, context: target, contextRevision: authorized.contextRevision },
      metadata: authorized.metadata,
    };
  },
});

/** Keep the rolling admission minute after authority ends; source epochs are never swept. */
export const cleanupGrants = internalMutation({
  args: {},
  handler: async (ctx) => {
    const cutoff = Date.now() - 60_000;
    const expired = await ctx.db
      .query("mediaRelayGrants")
      .withIndex("by_expiresAt", (q) => q.lt("expiresAt", cutoff))
      .take(200);
    for (const row of expired) await ctx.db.delete(row._id);
    if (expired.length === 200) {
      await ctx.scheduler.runAfter(0, internal.mediaRelayPlayback.cleanupGrants, {});
      return 200;
    }
    const released = await ctx.db
      .query("mediaRelayGrants")
      .withIndex("by_releasedAt_expiresAt", (q) => q.gt("releasedAt", 0).lt("releasedAt", cutoff))
      .take(200 - expired.length);
    for (const row of released) await ctx.db.delete(row._id);
    const removed = expired.length + released.length;
    if (removed === 200) await ctx.scheduler.runAfter(0, internal.mediaRelayPlayback.cleanupGrants, {});
    return removed;
  },
});

/** Account-only opt-in for the pinned trial; public playback remains on its normal path. */
export const getNativeTrialConfiguration = query({
  args: {},
  returns: v.union(
    v.null(),
    v.object({
      trialId: v.string(),
      context: relayContextValidator,
      streamId: v.string(),
      expiresAt: v.number(),
      href: v.string(),
    }),
  ),
  handler: async (ctx) => {
    const trial = await activeNativeTrial(ctx.db);
    if (!trial || (await currentUserOrNull(ctx))?._id !== trial.operatorUserId) return null;
    if (!(await authorizeRelayContext(ctx.db, trial.context, trial.source.streamId, Date.now(), false))) return null;
    if (trial.context.kind === "profile") {
      const id = ctx.db.normalizeId("profiles", trial.context.profileId),
        profile = id ? await ctx.db.get(id) : null;
      return profile
        ? {
            trialId: trial.trialId,
            context: trial.context,
            streamId: trial.source.streamId,
            expiresAt: trial.expiresAt,
            href: `/${profile.slug}`,
          }
        : null;
    }
    const id = ctx.db.normalizeId("events", trial.context.eventId),
      event = id ? await ctx.db.get(id) : null;
    const projected = await getPublicEventBySlug(ctx.db, event);
    return projected?.communitySlug
      ? {
          trialId: trial.trialId,
          context: trial.context,
          streamId: trial.source.streamId,
          expiresAt: trial.expiresAt,
          href: `/${projected.communitySlug}/events/${projected.slug}`,
        }
      : null;
  },
});
