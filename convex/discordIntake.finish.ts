import { candidatePatch } from "../apps/web/src/lib/event-intake-source";
import {
  EventIntakeCandidateSchema,
  EventIntakePatchSchema,
  type EventIntakeCandidate,
  type EventIntakeFields,
  type EventIntakePatch,
} from "../packages/api-contracts/src/event-intake";
import { findRunLink, importFrom, sanitizeRunEvidence } from "./_discordIntake";
import { applyEventCandidate, evidenceKey } from "./_eventCandidateApply";
import { pendingLinkDraft } from "./_eventConnectors";
import { saveIntakeDraft } from "./_eventIntake";
import { dismissHeldDraft } from "./_eventIntakeHeld";
import { discordIntakeAlertKey } from "./_eventSync";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, type DatabaseReader, type MutationCtx } from "./_generated/server";
import { resolveOps } from "./_opsAlerts";
import {
  authorityLost,
  runBinding,
  sourceRow,
  triggerRevision,
  triggerRows,
  type AnnouncementRun,
} from "./discordIntake.admission";
import { restartQuietWindow, type AnnouncementConnector, type IntakeMessage } from "./discordIntake.messages";
import { ConvexError, type ObjectType, v } from "convex/values";

const EVIDENCE_LIMIT = 40;

// Reuse a pending edit's existing schedule and keep the rest of the batch with it.
async function retainBatch(ctx: MutationCtx, connector: AnnouncementConnector, run: AnnouncementRun) {
  const [first] = run.triggerMessageIds;
  if (!first) return;
  const pending = await ctx.db
    .query("discordIntakeRuns")
    .withIndex("by_connectorId_authorId_state", (q) =>
      q.eq("connectorId", run.connectorId).eq("authorId", run.authorId).eq("state", "pending"),
    )
    .first();
  const nextId = pending?._id ?? (await restartQuietWindow(ctx, connector, run.authorId, first));
  const queued = pending?.triggerMessageIds ?? [first];
  const ids = new Set([...run.triggerMessageIds, ...queued]);
  if (ids.size > queued.length) await ctx.db.patch(nextId, { triggerMessageIds: [...ids] });
}

/** A claim can go stale across either action boundary. Close just that run before it can write a draft or event. */
async function runningRun(ctx: MutationCtx, runId: Id<"discordIntakeRuns">) {
  const run = await ctx.db.get(runId);
  if (run?.state !== "running") throw new ConvexError({ code: "DISCORD_INTAKE_RUN_NOT_RUNNING" });
  const now = Date.now();
  const stop = async (outcome: "connector_inactive" | "authority_lost" | "superseded") => {
    if (run.draftId && (await ctx.db.get(run.draftId))) await ctx.db.patch(run.draftId, { expiresAt: now });
    await ctx.db.patch(runId, { state: "done", reason: outcome, finishedAt: now });
    return { outcome };
  };
  const binding = await runBinding(ctx, run);
  if (!binding) return stop("connector_inactive");
  if (binding.capped) {
    // Another author reached the cap during extraction. Keep the posts queued
    // for a fresh claim without writing a draft or publishing while paused.
    await retainBatch(ctx, binding.capped, run);
    return stop("connector_inactive");
  }
  const { connector } = binding;
  const { claim } = run;
  // A run already in flight at rollout has no revision snapshot. Re-read its posts under the same activation.
  if (!claim) {
    if (run.startedAt !== undefined && run.startedAt >= importFrom(connector)) await retainBatch(ctx, connector, run);
    return stop("superseded");
  }
  if (
    claim.authorityUserId !== connector.authorityUserId ||
    claim.communityProfileId !== connector.communityProfileId ||
    claim.importFrom !== importFrom(connector)
  )
    return stop("superseded");
  if (await authorityLost(ctx, connector, now)) return stop("authority_lost");
  const triggers = await triggerRows(ctx.db, connector._id, run.triggerMessageIds);
  const context = await Promise.all(claim.context.map(({ id }) => ctx.db.get(id)));
  if (
    context.some((row, index) => !row || triggerRevision(row) !== claim.context[index].revision) ||
    triggers.length !== claim.triggerRevisions.length ||
    triggers.some((row, index) => triggerRevision(row) !== claim.triggerRevisions[index])
  ) {
    await retainBatch(ctx, connector, run);
    return stop("superseded");
  }
  return { run, connector, triggers };
}

/** The run's working draft, owned by the connector's authority, created once. */
export const saveRunDraft = internalMutation({
  args: { runId: v.id("discordIntakeRuns"), sourceText: v.string(), sourceUrl: v.string() },
  returns: v.union(v.id("eventIntakeDrafts"), v.null()),
  handler: async (ctx, { runId, sourceText, sourceUrl }) => {
    const current = await runningRun(ctx, runId);
    if ("outcome" in current) return null;
    const { run, connector } = current;
    if (run.draftId) return run.draftId;
    const { draftId } = await saveIntakeDraft(
      ctx.db,
      connector.authorityUserId,
      { patch: { sourceText, sourceUrl } },
      Date.now(),
      { connectorDriven: true, connectorId: connector._id },
    );
    await ctx.db.patch(runId, { draftId });
    return draftId;
  },
});

/**
 * A run that did not re-read every post behind a draft adds to its import. Lineup replaces whole, with its evidence, because a partial
 * one must not pass on the held entries. Explicit entries go first so the cap cannot drop them. A held explicit field keeps its value
 * and evidence until a new explicit entry states it, or the held entry would carry a value it never vouched for onto the event.
 */
function mergeHeldImport(held: EventIntakePatch, patch: EventIntakePatch): EventIntakePatch {
  const explicit = (entries: EventIntakePatch["evidence"]) =>
    (entries ?? []).filter((entry) => entry.assessment === "explicit");
  const fresh = patch.evidence ?? [];
  const stated = explicit(fresh);
  const statedPaths = new Set(stated.map((entry) => entry.fieldPath)),
    statedKeys = new Set(stated.map((entry) => evidenceKey(entry.fieldPath)));
  const pinned = new Set(
    explicit(held.evidence)
      .map((entry) => evidenceKey(entry.fieldPath))
      .filter((key) => key !== "lineup" && !statedKeys.has(key)),
  );
  // candidatePatch writes a null timezone for a time with no zone, which must not erase the held one.
  const facts = Object.fromEntries(
    Object.entries(patch.tentative ?? {}).filter(([key, value]) => value !== null && !pinned.has(key)),
  ) as EventIntakeFields;
  const evidence = [
    ...fresh,
    ...(held.evidence ?? []).filter(
      (entry) => !statedPaths.has(entry.fieldPath) && !(facts.lineup && evidenceKey(entry.fieldPath) === "lineup"),
    ),
  ];
  return {
    ...patch,
    tentative: { ...held.tentative, ...facts },
    evidence: [...explicit(evidence), ...evidence.filter((entry) => entry.assessment !== "explicit")].slice(
      0,
      EVIDENCE_LIMIT,
    ),
  };
}

/**
 * An edit of a held post lands in the held draft: the candidate replaces its tentative block, or merges into it when another post also
 * fed the draft, top-level fields staff set stay, and posters the run stored move across, with its artwork when the held draft has none.
 */
async function refreshHeldDraft(
  ctx: MutationCtx,
  connector: Doc<"eventConnectors">,
  candidate: EventIntakeCandidate,
  triggerMessageIds: string[],
  workingDraftId: Id<"eventIntakeDrafts">,
  heldDraftId: Id<"eventIntakeDrafts">,
) {
  const held = (await ctx.db.get(heldDraftId))!;
  const working = await ctx.db.get(workingDraftId);
  if (working) {
    const sources = await ctx.db
      .query("eventPosterSources")
      .withIndex("by_draft_state", (q) => q.eq("draftId", workingDraftId).eq("state", "ready"))
      .take(21);
    for (const source of sources) await ctx.db.patch(source._id, { draftId: heldDraftId });
    if (
      working.artworkAssetId &&
      !held.artworkAssetId &&
      !held.artworkIntentSourceId &&
      held.fields.posterSourceId === undefined
    ) {
      await ctx.db.patch(working.artworkAssetId, { draftId: heldDraftId });
      await ctx.db.patch(heldDraftId, { artworkAssetId: working.artworkAssetId });
    }
  }
  const fed = await ctx.db
    .query("discordIntakeSources")
    .withIndex("by_draftId", (q) => q.eq("draftId", heldDraftId))
    .collect();
  const patch = fed.some((row) => !triggerMessageIds.includes(row.messageId))
    ? mergeHeldImport(EventIntakePatchSchema.parse(held.fields), candidatePatch(candidate))
    : candidatePatch(candidate);
  const communitySlug = (await ctx.db.get(connector.communityProfileId))!.slug;
  await saveIntakeDraft(
    ctx.db,
    held.actorUserId,
    {
      draftId: heldDraftId,
      expectedVersion: held.version,
      patch: { ...patch, tentative: { ...patch.tentative, communitySlug } },
    },
    Date.now(),
    { connectorDriven: true, connectorId: connector._id },
  );
}

// How list_events names a held draft so the agent can pick it. No event has such a slug, and finishRun stores decision new in its place.
export const DRAFT_SLUG = "draft:";

/** The still pending held draft a `draft:` slug names on this connector, with its link. */
export async function agentDraft(db: DatabaseReader, connectorId: Id<"eventConnectors">, slug: string, now: number) {
  const draftId = db.normalizeId("eventIntakeDrafts", slug.slice(DRAFT_SLUG.length));
  const link =
    draftId &&
    (await db
      .query("eventSyncLinks")
      .withIndex("by_draftId", (q) => q.eq("draftId", draftId))
      .first());
  const draft = link?.connectorId === connectorId ? await pendingLinkDraft(db, link, now) : null;
  return draft && link ? { draft, link } : null;
}

const finishArgs = {
  runId: v.id("discordIntakeRuns"),
  draftId: v.id("eventIntakeDrafts"),
  candidate: v.any(),
  expectedUpdatedAt: v.optional(v.number()),
};

type FinishArgs = ObjectType<typeof finishArgs>;

function needsStaffReview(candidate: EventIntakeCandidate, triggers: IntakeMessage[], connector: AnnouncementConnector) {
  const automaticFrom = connector.discordAutopublishFrom ?? connector.discordImportFrom ?? Infinity;
  if (triggers.some(post => post.createdAt < automaticFrom)) return true;
  return candidate.questions.some(
    (question) =>
      /^(event\.|lineup(?:\.|\[))/.test(question.fieldPath) &&
      /^(?:time_|relative_|clock_time_required|event_time_context_conflict|authored_date_conflict|source_timezone_required|source_reference_time_required|date_timezone_required|start_date_required|end_date_required|ambiguous_local_time|nonexistent_local_time|invalid_local_time|invalid_date|timezone_choice_required|invalid_time_arguments)/.test(
        question.reason,
      ),
  );
}

async function reviewCandidate(
  ctx: MutationCtx,
  args: FinishArgs,
  connector: AnnouncementConnector,
  run: AnnouncementRun,
  triggers: IntakeMessage[],
  now: number,
) {
  const parsed = EventIntakeCandidateSchema.parse(args.candidate);
  const runLink = await findRunLink(ctx.db, connector._id, run.triggerMessageIds);
  const draftSlug =
    parsed.decision.kind === "update" && parsed.decision.slug.startsWith(DRAFT_SLUG) ? parsed.decision.slug : null;
  const named = draftSlug ? await agentDraft(ctx.db, connector._id, draftSlug, now) : null;
  const { externalId, link } = named ? { externalId: named.link.externalId, link: named.link } : runLink;
  // Without get_event the model never saw the lineup, whichever way it reached the event.
  const guardLineup =
    args.expectedUpdatedAt === undefined && (parsed.decision.kind === "update" || link?.eventId !== undefined);
  const sanitized = sanitizeRunEvidence(parsed, triggers, guardLineup);
  // A draft slug goes no further as an update: as new, the named draft's link refreshes that draft, and nothing can read the slug as an event's.
  const candidate = draftSlug ? { ...sanitized, decision: { kind: "new" as const } } : sanitized;
  // Decision new can only be about a post other than the linked event, or follow an update slug that did not resolve; staff decide both.
  const forceHold =
    needsStaffReview(candidate, triggers, connector) ||
    (!named &&
      candidate.decision.kind === "new" &&
      (draftSlug !== null ||
        (runLink.hasUnsourcedTrigger && link !== null) ||
        candidate.questions.some((question) => question.fieldPath === "decision.slug")));
  return { candidate, externalId, link, forceHold };
}

async function saveRunSources(
  ctx: MutationCtx,
  run: AnnouncementRun,
  connector: AnnouncementConnector,
  externalId: string,
  result: Awaited<ReturnType<typeof applyEventCandidate>>,
  now: number,
) {
  if (result.eventId || result.draftId) {
    const values = {
      runId: run._id,
      ...(result.eventId ? { eventId: result.eventId } : {}),
      ...(result.draftId ? { draftId: result.draftId } : {}),
    };
    for (const messageId of run.triggerMessageIds) {
      const existing = await sourceRow(ctx.db, connector._id, messageId);
      if (existing) await ctx.db.patch(existing._id, values);
      else
        await ctx.db.insert("discordIntakeSources", {
          connectorId: connector._id,
          messageId,
          externalId,
          ...values,
          createdAt: now,
        });
    }
  }
}

async function restoreRunLinks(ctx: MutationCtx, connector: AnnouncementConnector, eventId: Id<"events">, now: number) {
  const links = await ctx.db
    .query("eventSyncLinks")
    .withIndex("by_eventId", (q) => q.eq("eventId", eventId))
    .collect();
  for (const row of links) {
    if (row.connectorId === connector._id && row.state === "external_deleted")
      await ctx.db.patch(row._id, { state: "linked", flagReviewedAt: undefined, updatedAt: now });
  }
}

/** A publish retry can have a fresh working draft, but never one owned by a different actor. */
async function requireRunDraft(db: DatabaseReader, draftId: Id<"eventIntakeDrafts">, connector: AnnouncementConnector) {
  const draft = await db.get(draftId);
  if (draft?.actorUserId !== connector.authorityUserId || (draft.connectorId && draft.connectorId !== connector._id))
    throw new ConvexError({ code: "DISCORD_INTAKE_DRAFT_MISMATCH" });
}

/** Applies the agent's candidate through the connector foundation, records which posts fed the result, and closes the run. */
export const finishRun = internalMutation({
  args: finishArgs,
  returns: v.object({
    outcome: v.string(),
    eventId: v.optional(v.id("events")),
    draftId: v.optional(v.id("eventIntakeDrafts")),
  }),
  handler: async (ctx, args) => {
    const now = Date.now();
    const current = await runningRun(ctx, args.runId);
    if ("outcome" in current) return current;
    const { run, connector, triggers } = current;
    await requireRunDraft(ctx.db, args.draftId, connector);
    const { candidate, externalId, link, forceHold } = await reviewCandidate(ctx, args, connector, run, triggers, now);
    let result = await applyEventCandidate(ctx, {
      connector,
      candidate,
      actorUserId: connector.authorityUserId,
      draftId: args.draftId,
      link: link ?? undefined,
      externalId,
      expectedUpdatedAt: args.expectedUpdatedAt,
      idempotencyKey: args.runId,
      forceHold,
    });
    if (result.outcome === "skipped_pending_draft" && result.draftId) {
      await refreshHeldDraft(ctx, connector, candidate, run.triggerMessageIds, args.draftId, result.draftId);
      result = { ...result, outcome: "draft" };
    }
    await saveRunSources(ctx, run, connector, externalId, result, now);
    // A live post now feeds the event, so its deletion flag no longer holds; a forced hold has not shown the post is about this event.
    if (result.eventId && !forceHold) await restoreRunLinks(ctx, connector, result.eventId, now);
    const decision = candidate.decision;
    if (decision.kind === "not_event") {
      const held = await pendingLinkDraft(ctx.db, link, now);
      if (held) await dismissHeldDraft(ctx, held, now);
    }
    if (result.draftId !== args.draftId && (await ctx.db.get(args.draftId)))
      await ctx.db.patch(args.draftId, { expiresAt: now });
    await ctx.db.patch(args.runId, {
      state: "done",
      decision,
      reason: decision.kind === "not_event" ? decision.reason || "not_event" : result.outcome,
      draftId: result.outcome === "draft" ? result.draftId : args.draftId,
      eventId: result.eventId,
      finishedAt: now,
    });
    await resolveOps(ctx, discordIntakeAlertKey(connector._id));
    return result;
  },
});
