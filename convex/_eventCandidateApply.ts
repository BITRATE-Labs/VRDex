import { ConvexError } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { candidatePatch } from "../apps/web/src/lib/event-intake-source";
import type {
  EventIntakeCandidate,
  EventIntakeDecision,
  EventIntakeFields,
  EventIntakeLocalTime,
  EventIntakePatch,
} from "../packages/api-contracts/src/event-intake";
import {
  carriedFields,
  carriedFieldsHash,
  connectorsEnabled,
  EventIntakeUpdatePatchSchema,
  pendingLinkDraft,
  requireConnectorAuthority,
  type ConnectorKind,
} from "./_eventConnectors";
import { normalizeIntakePublication } from "./_eventContributionPreflight";
import {
  DISCORD_MESSAGE_URL,
  getActorIntakeDraft,
  publishIntakeDraft,
  sanitizeEventIntakePatch,
  saveIntakeDraft,
} from "./_eventIntake";
import { requireDateOnlyEventsEnabled } from "./_eventSchedule";
import { getEventBySlug } from "./_eventSlugs";
import { patchCommunityEventFieldsAsStaffRecord, validStaffPatch } from "./events.staff";
import { enqueueProductAnalytics } from "./_productAnalytics";

export type ApplyEventCandidateOutcome =
  | "draft"
  | "published"
  | "updated"
  | "not_event"
  | "conflict"
  | "skipped_pending_draft"
  | "skipped_stale"
  | "skipped_echo";
type ApplyResult = { outcome: ApplyEventCandidateOutcome; eventId?: Id<"events">; draftId?: Id<"eventIntakeDrafts"> };

const UPDATE_KEYS = Object.keys(EventIntakeUpdatePatchSchema.shape) as Array<keyof EventIntakeFields>;
const HELD_PUBLISH_CODES = new Set(["INVALID_EVENT_PATCH", "NEAR_DUPLICATE", "REPOST_BLOCKED", "TARGET_QUOTA"]);
const errorCode = (error: unknown) =>
  error instanceof ConvexError && typeof error.data === "object" && error.data !== null
    ? (error.data as { code?: unknown }).code
    : undefined;

// Evidence paths name candidate fields; map them to the intake field they set.
export function evidenceKey(fieldPath: string): string {
  if (fieldPath === "event.startDate") return "start";
  if (fieldPath === "event.endDate") return "end";
  if (fieldPath.startsWith("lineup.")) return "lineup";
  return fieldPath.startsWith("event.") ? fieldPath.slice("event.".length) : fieldPath;
}

/** Rule 8's keys: what explicit evidence names and the kind carries, plus values a staffer saved on a held draft. */
export function explicitUpdateKeys(
  evidence: NonNullable<EventIntakePatch["evidence"]>,
  kind: ConnectorKind,
  saved: Partial<EventIntakeFields> = {},
) {
  const explicit = new Set(
    evidence.filter((entry) => entry.assessment === "explicit").map((entry) => evidenceKey(entry.fieldPath)),
  );
  const carried = carriedFields(kind);
  // A top-level Discord message URL is the draft's private provenance, never a staff edit.
  const staffSet = (key: keyof EventIntakeFields) =>
    (saved[key] ?? null) !== null && !(key === "sourceUrl" && DISCORD_MESSAGE_URL.test(saved.sourceUrl ?? ""));
  const keys = UPDATE_KEYS.filter((key) => (explicit.has(key) && carried.includes(key)) || staffSet(key));
  // A start that appears or disappears also flips time TBA.
  if (keys.includes("start") && !keys.includes("timeTba") && carried.includes("timeTba")) keys.push("timeTba");
  return keys;
}

const CANDIDATE_KEYS = [
  "title",
  "communitySlug",
  "eventDate",
  "start",
  "end",
  "timezone",
  "venueLabel",
  "summary",
  "sourceUrl",
] as const;

/**
 * A connector's mapped fields as an intake candidate. Every carriable key present in `fields`, null included, is explicit
 * evidence, so a value removed at the source clears it here. Keys the candidate cannot carry (doors, lineup, ...) get no
 * evidence, so an update never nulls them; timeTba is evidence because applyEventCandidate derives it from start.
 */
export function candidateFromConnectorFields(
  _kind: ConnectorKind,
  fields: Partial<EventIntakeFields>,
  decision: EventIntakeDecision,
): EventIntakeCandidate {
  // candidatePatch turns a time plus its date back into { time, dayOffset } relative to eventDate.
  const date = (time: EventIntakeLocalTime | null | undefined) =>
    time && fields.eventDate
      ? new Date(Date.parse(`${fields.eventDate}T00:00:00Z`) + (time.dayOffset ?? 0) * 86_400_000)
          .toISOString()
          .slice(0, 10)
      : null;
  return {
    event: {
      title: fields.title ?? null,
      communitySlug: fields.communitySlug ?? null,
      eventDate: fields.eventDate ?? null,
      start: fields.start?.time ?? null,
      end: fields.end?.time ?? null,
      startDate: date(fields.start),
      endDate: date(fields.end),
      timezone: fields.timezone ?? null,
      venueLabel: fields.venueLabel ?? null,
      summary: fields.summary ?? null,
      sourceUrl: fields.sourceUrl ?? null,
    },
    lineup: [],
    evidence: [...CANDIDATE_KEYS, "timeTba" as const]
      .filter((key) => key in fields)
      .map((key) => ({
        fieldPath: `event.${key}`,
        origin: "connector" as const,
        excerpt: null,
        assessment: "explicit" as const,
      })),
    questions: [],
    decision,
  };
}

type ApplyArgs = {
  connector: Doc<"eventConnectors">;
  candidate: EventIntakeCandidate;
  actorUserId: Id<"users">;
  draftId?: Id<"eventIntakeDrafts">;
  link?: Doc<"eventSyncLinks">;
  externalId?: string;
  externalUpdatedAt?: number;
  idempotencyKey: string;
  expectedUpdatedAt?: number;
  /** Holds the candidate as a draft whatever the connector's mode. */
  forceHold?: boolean;
};
type Connector = Doc<"eventConnectors">;
type Link = Doc<"eventSyncLinks">;
type WorkingEvent = Doc<"events">;
type Finish = (result: ApplyResult) => Promise<ApplyResult>;
async function activeConnector(ctx: MutationCtx, args: ApplyArgs) {
  const { db } = ctx;
  const { actorUserId } = args;
  if (!connectorsEnabled()) throw new ConvexError({ code: "CONNECTORS_DISABLED" });
  const connector = await db.get(args.connector._id);
  if (connector?.state !== "active" || connector.direction === "off" || connector.authorityUserId !== actorUserId)
    throw new ConvexError({ code: "CONNECTOR_FORBIDDEN" });
  await requireConnectorAuthority(ctx, connector.communityProfileId, actorUserId);
  return connector;
}
async function extractCandidate(ctx: MutationCtx, connector: Connector, candidate: EventIntakeCandidate) {
  const { db } = ctx;
  // Rule 1: the connector's community, never the candidate's.
  const community = await db.get(connector.communityProfileId);
  if (!community?.slug) throw new Error("Connector community was not found.");
  const extracted = candidatePatch(candidate);
  const tentative = extracted.tentative ?? {};
  const fields: EventIntakeFields = { ...tentative, communitySlug: community.slug, timeTba: !tentative.start };
  const heldPatch = { ...extracted, tentative: { ...tentative, communitySlug: community.slug } };
  return { fields, heldPatch };
}
async function findCandidateLink(ctx: MutationCtx, args: ApplyArgs, connector: Connector) {
  const { db } = ctx;
  const link =
    args.link ??
    (args.externalId === undefined
      ? null
      : await db
          .query("eventSyncLinks")
          .withIndex("by_connectorId_externalId", (q) =>
            q.eq("connectorId", connector._id).eq("externalId", args.externalId!),
          )
          .unique());
  return link;
}
async function candidateTarget(
  ctx: MutationCtx,
  connector: Connector,
  link: Link | null,
  candidate: EventIntakeCandidate,
) {
  const { db } = ctx;
  let target = link?.eventId ? await db.get(link.eventId) : null;
  if (!target && candidate.decision.kind === "update") {
    const bySlug = await getEventBySlug(db, candidate.decision.slug);
    if (bySlug?.communityProfileId === connector.communityProfileId) target = bySlug;
  }
  return target;
}
function candidateWrites(ctx: MutationCtx, args: ApplyArgs, connector: Connector, link: Link | null, now: number) {
  const { db } = ctx;
  const { actorUserId } = args;
  const imported = {
    lastImportedAt: now,
    ...(args.externalUpdatedAt === undefined ? {} : { externalUpdatedAt: args.externalUpdatedAt }),
  };
  // Insert only when the item has an external id; otherwise there is nothing to key the link on.
  const upsertLink = async (values: { eventId?: Id<"events">; draftId?: Id<"eventIntakeDrafts"> }) => {
    if (link) {
      await db.patch(link._id, { ...values, ...imported, updatedAt: now });
      return;
    }
    if (args.externalId === undefined) return;
    await db.insert("eventSyncLinks", {
      connectorId: connector._id,
      externalId: args.externalId,
      state: "linked",
      ...values,
      ...imported,
      createdAt: now,
      updatedAt: now,
    });
  };
  // Saves into the caller's working draft when given; the patch never touches posterSourceId, so its poster survives.
  const saveWorkingDraft = async (patch: EventIntakePatch) => {
    const working = args.draftId ? await getActorIntakeDraft(db, actorUserId, args.draftId, now) : null;
    return saveIntakeDraft(
      db,
      actorUserId,
      working ? { draftId: working._id, expectedVersion: working.version, patch } : { patch },
      now,
      { connectorId: connector._id },
    );
  };
  const markImported = async (current: Link) => db.patch(current._id, { ...imported, updatedAt: now });
  return { upsertLink, saveWorkingDraft, markImported };
}
type CandidateRun = {
  ctx: MutationCtx;
  args: ApplyArgs;
  connector: Connector;
  link: Link | null;
  fields: EventIntakeFields;
  heldPatch: EventIntakePatch;
  now: number;
  writes: ReturnType<typeof candidateWrites>;
  finish: Finish;
};
async function refreshPending({
  ctx,
  args,
  connector,
  link,
  heldPatch,
  now,
  writes,
}: CandidateRun): Promise<ApplyResult | null> {
  const { db } = ctx;
  const pending = await pendingLinkDraft(db, link, now);
  if (link && pending) {
    // A timestamped source delivers an edit only once, so it lands here, under what staff saved. Discord announcements refresh the draft in finishRun.
    if (args.externalUpdatedAt !== undefined && args.externalUpdatedAt > (link.externalUpdatedAt ?? 0)) {
      await saveIntakeDraft(
        db,
        pending.actorUserId,
        { draftId: pending._id, expectedVersion: pending.version, patch: heldPatch },
        now,
        { connectorDriven: true, connectorId: connector._id },
      );
      await writes.markImported(link);
    }
    return { outcome: "skipped_pending_draft", eventId: link.eventId, draftId: link.draftId };
  }
  return null;
}
async function skippedUpdate(
  { connector, args, link, fields, writes }: CandidateRun,
  target: WorkingEvent,
): Promise<ApplyResult | null> {
  if (link?.lastExportedHash !== undefined && link.lastExportedHash === carriedFieldsHash(connector.kind, fields)) {
    await writes.markImported(link);
    return { outcome: "skipped_echo", eventId: target._id };
  }
  // VRDex wins on a bidirectional connector; the export its edit enqueued overwrites the copy.
  if (
    connector.direction === "bidirectional" &&
    args.externalUpdatedAt !== undefined &&
    args.externalUpdatedAt <= target.updatedAt
  ) {
    if (link) await writes.markImported(link);
    return { outcome: "skipped_stale", eventId: target._id };
  }
  return null;
}
async function updateCandidate(
  { ctx, args, connector, fields, writes, finish }: CandidateRun,
  target: WorkingEvent,
  hold: (outcome: "draft" | "conflict") => Promise<ApplyResult>,
) {
  const { candidate, actorUserId } = args;
  const { upsertLink } = writes;
  // timeTba is always a boolean here, never null.
  const patch = Object.fromEntries(
    explicitUpdateKeys(candidate.evidence, connector.kind).map((key) => [key, fields[key] ?? null]),
  );
  try {
    await patchCommunityEventFieldsAsStaffRecord(ctx, {
      actorUserId,
      slug: target.slug!,
      expectedUpdatedAt: args.expectedUpdatedAt ?? target.updatedAt,
      patch,
    });
  } catch (error) {
    // Both codes are thrown before the staff patch writes anything, so the mutation can continue.
    const code = errorCode(error);
    if (code === "VERSION_CONFLICT") return hold("conflict");
    if (code === "INVALID_EVENT_PATCH") return hold("draft");
    throw error;
  }
  await upsertLink({ eventId: target._id });
  return finish({ outcome: "updated", eventId: target._id });
}
async function publishCandidate({ ctx, args, connector, fields, heldPatch, now, writes, finish }: CandidateRun) {
  const { db } = ctx;
  const { candidate, actorUserId } = args;
  const { upsertLink, saveWorkingDraft } = writes;
  // A retried job replays its receipt instead of filing a second draft.
  const prior = await db
    .query("eventIntakePublishRequests")
    .withIndex("by_actor_key", (q) => q.eq("actorUserId", actorUserId).eq("idempotencyKey", args.idempotencyKey))
    .unique();
  if (prior) {
    const receipt = (await db.get(prior.receiptId))!;
    await upsertLink({ eventId: receipt.eventId, draftId: prior.draftId });
    return finish({ outcome: "published", eventId: receipt.eventId, draftId: prior.draftId });
  }
  const saved = await saveWorkingDraft({ ...fields, evidence: candidate.evidence });
  try {
    // Rule 9 validates the merged draft before publish: normalization and the date-only gate throw plain errors a retry cannot fix.
    const draft = (await db.get(saved.draftId))!;
    validStaffPatch(() => {
      if (normalizeIntakePublication(sanitizeEventIntakePatch(draft.fields)).schedule.scheduleKind === "date_only")
        requireDateOnlyEventsEnabled();
    });
    // Publishing the working draft carries its selected artwork through as the event poster.
    const published = await publishIntakeDraft(
      ctx,
      actorUserId,
      { draftId: saved.draftId, expectedVersion: saved.version, idempotencyKey: args.idempotencyKey },
      now,
      "system",
      { connectorId: connector._id },
    );
    await upsertLink({ eventId: published.eventId, draftId: saved.draftId });
    return finish({ outcome: "published", eventId: published.eventId, draftId: saved.draftId });
  } catch (error) {
    // These are thrown by the validation above or the read-only preflight, before publish writes; the saved draft stays as a hold.
    if (!HELD_PUBLISH_CODES.has(errorCode(error) as string)) throw error;
    // Rule 7's shape: top-level values read as staff edits, so a later refresh could not replace them.
    const cleared = Object.fromEntries(Object.keys(fields).map((key) => [key, null]));
    await saveIntakeDraft(
      db,
      actorUserId,
      { draftId: saved.draftId, expectedVersion: saved.version, patch: { ...cleared, ...heldPatch } },
      now,
      { connectorId: connector._id },
    );
    await upsertLink({ draftId: saved.draftId });
    return finish({ outcome: "draft", draftId: saved.draftId });
  }
}
/** The single entry point through which an inbound connector item becomes a held draft, an update, or a published event. */
export async function applyEventCandidate(ctx: MutationCtx, args: ApplyArgs): Promise<ApplyResult> {
  const { db } = ctx;
  const { candidate, actorUserId } = args;
  const connector = await activeConnector(ctx, args);
  const now = Date.now();
  const finish = async (result: ApplyResult) => {
    await enqueueProductAnalytics(db, {
      event: "event_sync_apply",
      distinctId: String(actorUserId),
      properties: {
        connectorId: connector._id,
        connectorKind: connector.kind,
        mode: connector.mode,
        outcome: result.outcome,
      },
    });
    return result;
  };
  const { fields, heldPatch } = await extractCandidate(ctx, connector, candidate);
  if (candidate.decision.kind === "not_event") return finish({ outcome: "not_event" });
  const link = await findCandidateLink(ctx, args, connector);
  const writes = candidateWrites(ctx, args, connector, link, now);
  const run = { ctx, args, connector, link, fields, heldPatch, now, writes, finish };
  const pending = await refreshPending(run);
  if (pending) return finish(pending);
  const target = await candidateTarget(ctx, connector, link, candidate);
  const { saveWorkingDraft, upsertLink } = writes;
  const hold = async (outcome: "draft" | "conflict") => {
    const { draftId } = await saveWorkingDraft(heldPatch);
    await upsertLink({ draftId, ...(target ? { eventId: target._id } : {}) });
    return finish({ outcome, draftId, ...(target ? { eventId: target._id } : {}) });
  };
  if (target) {
    const skipped = await skippedUpdate(run, target);
    if (skipped) return finish(skipped);
  }
  if (connector.mode === "hold" || args.forceHold) return hold("draft");
  if (target) return updateCandidate(run, target, hold);
  return publishCandidate(run);
}
