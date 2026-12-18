import { EVENT_BROADCAST_MAX_OUTPUTS, validateBroadcastPolicy } from "./_eventBroadcastInputs";
import { sanitizeVrcdnOperatorOwnedOutputSetup } from "./_eventMediaControl";
import { getTwitchOutputAccount, sanitizeTwitchOutput } from "./_eventOutputSetup";
import { eventPathForRecord } from "./_eventPaths";
import type { Id } from "./_generated/dataModel";
import { mutation, query, type MutationCtx } from "./_generated/server";
import { getVrcdnOutputAccount, listPublicVrcdnOutputAccounts } from "./_vrcdnOutputAccounts";
import { getMediaManageableEventBySlug, requireAuthenticatedSubject } from "./events.access";
import { vrcdnOutputSetupArgs } from "./events.inputs";
import {
  getLatestEventMediaProgram,
  getOrCreateEventMediaProgram,
  recordEventMediaAuditEvent,
  requireStoppedOutputSessions,
} from "./events.program";
import { v } from "convex/values";

export const listVrcdnOutputAccounts = query({
  // Legacy callers may omit the slug, but no longer receive a global account pool.
  args: { currentSlug: v.optional(v.string()) },
  handler: async (ctx, args) => {
    if (args.currentSlug === undefined) return [];
    const subject = await requireAuthenticatedSubject(ctx);
    const { event } = await getMediaManageableEventBySlug(ctx, args.currentSlug, subject);
    return listPublicVrcdnOutputAccounts(event.communityProfileId);
  },
});

export const configureVrcdnOutput = mutation({
  args: vrcdnOutputSetupArgs,
  handler: async (ctx, args) => {
    const subject = await requireAuthenticatedSubject(ctx);
    const { event, slug } = await getMediaManageableEventBySlug(ctx, args.currentSlug, subject);
    if (event.eventStatus !== "scheduled") {
      throw new Error("A cancelled event cannot configure a media output.");
    }

    const account =
      args.outputAccountKey === undefined && args.credentialRef === undefined
        ? undefined
        : getVrcdnOutputAccount({
            communityProfileId: event.communityProfileId,
            key: args.outputAccountKey,
            credentialRef: args.credentialRef,
          });

    const output = sanitizeVrcdnOperatorOwnedOutputSetup({
      ...args,
      credentialRef: account?.credentialRef,
      playbackLinks: args.playbackLinks ?? account?.playbackLinks,
    });
    const now = Date.now();
    const programId = await getOrCreateEventMediaProgram(ctx.db, event, now);
    await requireStoppedOutputSessions(ctx.db, programId);
    const existingOutput = await writableVrcdnOutput(ctx, programId, output.key);
    const credential =
      output.credential === undefined
        ? undefined
        : {
            ...output.credential,
            authorizedAt: now,
            authorizedBy: subject,
          };
    const outputRecord = {
      programId,
      eventId: event._id,
      key: output.key,
      type: output.type,
      accountModel: output.accountModel,
      state: output.state,
      label: output.label,
      managedConnection: undefined,
      ...(credential === undefined ? {} : { credential }),
      vrcdnSetup: output.vrcdnSetup,
      compliance: output.compliance,
      playbackLinks: output.playbackLinks,
      updatedAt: now,
    };
    const outputId =
      existingOutput === null
        ? await ctx.db.insert("eventMediaOutputs", { ...outputRecord, createdAt: now })
        : existingOutput._id;

    if (existingOutput !== null) {
      await ctx.db.patch(existingOutput._id, outputRecord);
    }

    await ctx.db.patch(programId, {
      state: output.state,
      currentOutputId: output.state === "ready" ? outputId : undefined,
      publicLinks: output.state === "ready" ? output.playbackLinks : [],
      updatedAt: now,
    });

    return {
      eventId: event._id,
      eventPath: await eventPathForRecord(ctx.db, event, slug),
      programId,
      outputId,
      state: output.state,
      publicLinkCount: output.state === "ready" ? output.playbackLinks.length : 0,
    };
  },
});

export const configureTwitchOutput = mutation({
  args: {
    currentSlug: v.string(),
    key: v.string(),
    label: v.string(),
    channel: v.string(),
    credentialRef: v.optional(v.string()),
    outputAccountKey: v.optional(v.string()),
    simulcastEnabled: v.optional(v.boolean()),
    sourceConsentAccepted: v.optional(v.boolean()),
    destinationAuthorityAccepted: v.optional(v.boolean()),
    providerRulesAccepted: v.optional(v.boolean()),
    rightsClearedMediaAccepted: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const subject = await requireAuthenticatedSubject(ctx);
    const { event } = await getMediaManageableEventBySlug(ctx, args.currentSlug, subject);
    if (event.eventStatus !== "scheduled") throw Error("A cancelled event cannot configure a media output.");
    const account = getTwitchOutputAccount({
      communityProfileId: event.communityProfileId,
      key: args.outputAccountKey,
      credentialRef: args.credentialRef,
      channel: args.channel,
    });
    const setup = sanitizeTwitchOutput({ ...args, ...account, key: args.key });
    const output = { ...setup, twitchSetup: { ...setup.twitchSetup, accountKey: account.key } };
    const now = Date.now(),
      programId = await getOrCreateEventMediaProgram(ctx.db, event, now);
    await requireStoppedOutputSessions(ctx.db, programId);
    const all = await ctx.db
      .query("eventMediaOutputs")
      .withIndex("by_programId_key", (q) => q.eq("programId", programId))
      .take(EVENT_BROADCAST_MAX_OUTPUTS + 1);
    const existing = all.find((o) => o.key === output.key);
    if (existing && (existing.type !== "external_rtmp" || !existing.twitchSetup))
      throw Error("Output key belongs to another destination.");
    if (!existing && all.length >= EVENT_BROADCAST_MAX_OUTPUTS) throw Error("Output limit reached.");
    if (
      output.simulcastEnabled &&
      all.some((o) => o.key !== output.key && o.type === "external_rtmp" && o.twitchSetup && o.simulcastEnabled)
    )
      throw Error("Only one optional Twitch output can be enabled.");
    const record = {
      ...output,
      programId,
      eventId: event._id,
      credential: output.credential ? { ...output.credential, authorizedAt: now, authorizedBy: subject } : undefined,
      updatedAt: now,
    };
    const outputId = existing ? existing._id : await ctx.db.insert("eventMediaOutputs", { ...record, createdAt: now });
    if (existing) await ctx.db.patch(existing._id, record);
    await ctx.db.insert("eventMediaAuditEvents", {
      programId,
      eventId: event._id,
      actor: subject,
      actorSurface: "web",
      action: "twitch_output_configured",
      privateSummary: output.simulcastEnabled ? "Optional output enabled." : "Optional output disabled.",
      createdAt: now,
    });
    return { eventId: event._id, programId, outputId, state: output.state, simulcastEnabled: output.simulcastEnabled };
  },
});

/** Worker policy uses the same event-media capability as commands. */
export const configureEventBroadcastPolicy = mutation({
  args: {
    currentSlug: v.string(),
    policy: v.object({
      maxOverrunMs: v.optional(v.number()),
      silence: v.optional(v.object({ thresholdDb: v.number(), durationMs: v.number() })),
    }),
  },
  handler: async (ctx, args) => {
    const subject = await requireAuthenticatedSubject(ctx);
    const { event } = await getMediaManageableEventBySlug(ctx, args.currentSlug, subject);
    const program = await getLatestEventMediaProgram(ctx.db, event._id);
    if (!program) throw new Error("Event media program was not found.");
    // Overrun authoring replaces that optional cutoff, while retaining any
    // independently calibrated advanced silence override.
    const policy = validateBroadcastPolicy({
      ...args.policy,
      silence: args.policy.silence ?? program.broadcastPolicy?.silence,
    });
    await ctx.db.patch(program._id, { broadcastPolicy: policy, updatedAt: Date.now() });
    await recordEventMediaAuditEvent(ctx.db, {
      programId: program._id,
      eventId: event._id,
      actor: subject,
      action: "broadcast_policy_configured",
      createdAt: Date.now(),
    });
    return { programId: program._id, policy };
  },
});

async function writableVrcdnOutput(ctx: MutationCtx, programId: Id<"eventMediaPrograms">, key: string) {
  const existingOutput = await ctx.db
    .query("eventMediaOutputs")
    .withIndex("by_programId_key", (query) => query.eq("programId", programId).eq("key", key))
    .unique();
  if (existingOutput && (existingOutput.type !== "vrcdn" || existingOutput.twitchSetup))
    throw Error("Output key belongs to another destination.");
  if (existingOutput === null) {
    const outputs = await ctx.db
      .query("eventMediaOutputs")
      .withIndex("by_programId_key", (query) => query.eq("programId", programId))
      .take(EVENT_BROADCAST_MAX_OUTPUTS);
    if (outputs.length >= EVENT_BROADCAST_MAX_OUTPUTS) throw new Error("Output limit reached.");
  }
  return existingOutput;
}
