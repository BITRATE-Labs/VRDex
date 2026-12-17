import { ConvexError } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { DatabaseReader, DatabaseWriter, MutationCtx } from "./_generated/server";
import {
  EventIntakePatchSchema,
  PublishEventIntakeSchema,
  type EventIntakePatch,
} from "../packages/api-contracts/src/event-intake";
import { preflightEventContribution } from "./_eventContributionPreflight";
import { requireDateOnlyEventsEnabled } from "./_eventSchedule";
import { replaceEventLineup } from "./_eventLineup";
import { reindexEventSearchDocument } from "./_searchDocuments";
import { ensureShortLinkForTarget } from "./_shortLinks";
import { eventPathForRecord, eventPathForSlugs } from "./_eventPaths";
import { canManageCommunityEvents } from "./events.access";
import {
  eventSearchAssociations,
  refreshEventArtworkSearch,
  recordEventAuditEvent,
  replaceEventWorldLink,
} from "./events.associations";
import { canReadProfile } from "./_profilePermissions";
import { enqueueEventSync } from "./_eventSync";
import { userAuthSubject, userHasCommunityPermission } from "./_eventConnectors";

const submitterFor = async (db: DatabaseReader, userId: Id<"users">) => {
  const submitter = await userAuthSubject(db, userId);
  return submitter ? { submitter } : {};
};

export const EVENT_INTAKE_DRAFT_LIMIT = 20;
export const EVENT_INTAKE_DRAFT_TTL_MS = 30 * 86_400_000;
// The connector's source post: staff provenance on the draft, never public metadata.
export const DISCORD_MESSAGE_URL = /^https:\/\/discord\.com\/channels\//;
const omitEmpty = (value: unknown): unknown => {
  if (value === null || value === "") return undefined;
  if (Array.isArray(value)) return value.map(omitEmpty);
  if (typeof value === "object" && value !== null)
    return Object.fromEntries(
      Object.entries(value).flatMap(([key, item]) => {
        if (key === "posterSourceId" && item === null) return [[key, item]];
        if (key === "evidence" && Array.isArray(item)) return [[key, item]];
        const cleaned = omitEmpty(item);
        return cleaned === undefined ? [] : [[key, cleaned]];
      }),
    );
  return value;
};
function hasMeaningfulInput(value: unknown): boolean {
  if (typeof value === "string") return value.length > 0;
  if (Array.isArray(value)) return value.some(hasMeaningfulInput);
  if (typeof value !== "object" || value === null) return false;
  return Object.entries(value).some(
    ([key, item]) =>
      ![
        "clientKey",
        "position",
        "dayOffset",
        "occurrence",
        "timeTba",
        "questions",
        "evidence",
        "duplicateAcknowledgements",
      ].includes(key) && hasMeaningfulInput(item),
  );
}
export function sanitizeEventIntakePatch(raw: unknown): EventIntakePatch {
  const patch = EventIntakePatchSchema.parse(raw);
  for (const group of [patch, patch.tentative]) {
    if (!group?.sourceUrl) continue;
    let url: URL;
    try {
      url = new URL(group.sourceUrl);
    } catch {
      throw new Error("Source URL must be a safe HTTPS URL.");
    }
    if (url.protocol !== "https:" || url.username || url.password || url.port)
      throw new Error("Source URL must be a safe HTTPS URL.");
  }
  return patch;
}
// A held connector draft is the community's, whoever the connector's authority is. The connector's state does not matter: drafts outlive a paused or removed connector.
export async function getConnectorDraftForManager(
  db: DatabaseReader,
  userId: Id<"users">,
  draftId: Id<"eventIntakeDrafts">,
  now = Date.now(),
) {
  const draft = await db.get(draftId);
  const connector = draft?.connectorId ? await db.get(draft.connectorId) : null;
  const community = connector ? await db.get(connector.communityProfileId) : null;
  if (
    !draft ||
    !connector ||
    !community ||
    draft.expiresAt <= now ||
    draft.resolvedAt !== undefined ||
    draft.publishedReceiptId ||
    !(await userHasCommunityPermission(db, community._id, userId, ["manage_events"]))
  )
    throw new Error("Draft not found.");
  return { draft, connector, community };
}
export async function getActorIntakeDraft(
  db: DatabaseReader,
  actorUserId: Id<"users">,
  draftId: Id<"eventIntakeDrafts">,
  now = Date.now(),
) {
  if (!(await db.get(actorUserId))) throw new Error("A signed-in user is required.");
  const owned = await db.get(draftId);
  const draft =
    owned && owned.actorUserId !== actorUserId
      ? (await getConnectorDraftForManager(db, actorUserId, draftId, now)).draft
      : owned;
  if (!draft || draft.expiresAt <= now || (draft.personalSubmissionId && draft.resolvedAt !== undefined))
    throw new Error("Draft not found.");
  const artwork = draft.artworkAssetId ? await db.get(draft.artworkAssetId) : null;
  // Posters bind to the draft, not the actor: a manager works with what the connector's authority attached.
  const artworkSourceId =
    artwork?.draftId === draft._id && ["ready", "published"].includes(artwork.state) ? artwork.sourceId : undefined;
  return { ...draft, artworkSourceId, fields: sanitizeEventIntakePatch(draft.fields) };
}
export function openPersonalIntakeDrafts(db: DatabaseReader, actorUserId: Id<"users">, now: number) {
  return db
    .query("eventIntakeDrafts")
    .withIndex("by_actor_open_expiresAt", (q) =>
      q
        .eq("actorUserId", actorUserId)
        .eq("connectorId", undefined)
        .eq("publishedReceiptId", undefined)
        .eq("resolvedAt", undefined)
        .gt("expiresAt", now),
    );
}

export async function publicIntakeCommunityBySlug(db: DatabaseReader, slug: string | undefined) {
  if (!slug) return null;
  const profile = await db
    .query("profiles")
    .withIndex("by_slug", (q) => q.eq("slug", slug))
    .unique();
  return profile?.profileType === "community" && canReadProfile("public", profile) ? profile : null;
}

type IntakeDraft = Awaited<ReturnType<typeof getActorIntakeDraft>>;
type DraftOptions = {
  connectorDriven?: boolean;
  connectorId?: Id<"eventConnectors">;
  personalSubmissionId?: Id<"discordPersonalIntakeSubmissions">;
  preparationToken?: string;
};
type DraftInput = { draftId?: Id<"eventIntakeDrafts">; expectedVersion?: number; patch: unknown };

async function editableDraft(db: DatabaseReader, actorUserId: Id<"users">, args: DraftInput, now: number) {
  if (!(await db.get(actorUserId))) throw new Error("A signed-in user is required.");
  const patch = sanitizeEventIntakePatch(args.patch);
  const draft = args.draftId ? await getActorIntakeDraft(db, actorUserId, args.draftId, now) : undefined;
  if (draft ? draft.version !== args.expectedVersion : args.expectedVersion !== undefined)
    throw new ConvexError({ code: "VERSION_CONFLICT" });
  if (draft?.publishedReceiptId) throw new Error("Published drafts cannot be edited. Use the event correction flow.");
  if (draft?.resolvedAt !== undefined) throw new Error("Draft not found.");
  if (
    draft &&
    patch.lineup !== undefined &&
    patch.sharedLineup !== true &&
    (draft.fields.lineup ?? []).some(
      (row: NonNullable<EventIntakePatch["lineup"]>[number]) =>
        row.performers !== undefined &&
        !(patch.lineup ?? []).some((next) => next.clientKey === row.clientKey && next.performers !== undefined),
    )
  ) {
    throw new Error("Reload the lineup before editing a shared set.");
  }
  return { draft, patch };
}

async function checkPosters(db: DatabaseReader, draft: IntakeDraft | undefined, patch: EventIntakePatch, now: number) {
  for (const group of [patch, patch.tentative]) {
    const rawId = group?.posterSourceId;
    if (!rawId) continue;
    const id = db.normalizeId("eventPosterSources", rawId);
    const source = id ? await db.get(id) : null;
    if (!draft || !source || source.draftId !== draft._id) throw new Error("POSTER_DRAFT_MISMATCH");
    if (source.state !== "pending" && source.state !== "ready") throw new Error("POSTER_NOT_READY");
    if (
      (source.state === "pending"
        ? source.uploadExpiresAt
        : Math.min(source.uploadedAt + 180 * 86_400_000, draft.updatedAt + 30 * 86_400_000)) <= now
    )
      throw new Error("POSTER_NOT_FOUND");
  }
}

function mergeDraft(draft: IntakeDraft | undefined, patch: EventIntakePatch) {
  delete patch.sharedLineup;
  const posterChanged = Boolean(
    draft && patch.posterSourceId !== undefined && patch.posterSourceId !== draft.fields.posterSourceId,
  );
  const sourceChanged =
    posterChanged ||
    Boolean(draft && patch.sourceText !== undefined && (patch.sourceText ?? "") !== (draft.fields.sourceText ?? ""));
  const fields = omitEmpty({
    ...draft?.fields,
    ...patch,
    // On a connector draft, tentative is the only copy of the import.
    ...(sourceChanged && !draft?.connectorId ? { tentative: null, questions: null, evidence: null } : {}),
  }) as EventIntakePatch;
  return { fields, posterChanged };
}

async function checkDraftLimits(
  db: DatabaseReader,
  actorUserId: Id<"users">,
  draft: IntakeDraft | undefined,
  fields: EventIntakePatch,
  options: DraftOptions,
  now: number,
) {
  const personalSource = options.personalSubmissionId ? await db.get(options.personalSubmissionId) : null;
  if (options.personalSubmissionId && (!personalSource || personalSource.actorUserId !== actorUserId))
    throw new Error("DRAFT_ACCESS");
  if (!draft && !hasMeaningfulInput(fields) && !personalSource?.attachments.length)
    throw new Error("A draft needs at least one meaningful field.");
  if (JSON.stringify(fields).length > 48_000) throw new Error("Draft exceeds storage limit.");
  if (!draft && !options.connectorDriven && !options.connectorId) {
    const active = await openPersonalIntakeDrafts(db, actorUserId, now).take(EVENT_INTAKE_DRAFT_LIMIT);
    if (active.length >= EVENT_INTAKE_DRAFT_LIMIT) throw new ConvexError({ code: "DRAFT_QUOTA" });
  }
}

function draftChanges(
  draft: IntakeDraft | undefined,
  patch: EventIntakePatch,
  fields: EventIntakePatch,
  posterChanged: boolean,
  options: DraftOptions,
  now: number,
) {
  const version = (draft?.version ?? 0) + 1;
  const provenance = [
    ...(draft?.provenance ?? []).filter((item) => !Object.prototype.hasOwnProperty.call(patch, item.field)),
    ...Object.keys(patch)
      .filter((field) => Object.prototype.hasOwnProperty.call(fields, field))
      .map((field) => ({
        field,
        kind: field === "tentative" ? ("tentative" as const) : ("contributor" as const),
        version,
      })),
  ];
  const values = {
    fields,
    provenance,
    version,
    updatedAt: now,
    expiresAt: now + EVENT_INTAKE_DRAFT_TTL_MS,
    ...(options.personalSubmissionId ? { personalSubmissionId: options.personalSubmissionId } : {}),
    ...(options.connectorId ? { connectorId: options.connectorId } : {}),
    ...((posterChanged && patch.posterSourceId !== draft?.artworkSourceId) || patch.posterSourceId === null
      ? { artworkAssetId: undefined }
      : {}),
    ...(posterChanged || patch.posterSourceId === null ? { artworkIntentSourceId: undefined } : {}),
  };
  return values;
}

function preparationState(submission: Doc<"discordPersonalIntakeSubmissions">, options: DraftOptions, version: number) {
  if (submission.preparationStatus !== "processing") return {};
  if (options.preparationToken && submission.preparationToken === options.preparationToken)
    return { preparationVersion: version };
  return { preparationStatus: "failed" as const, preparationToken: undefined, preparationExpiresAt: undefined };
}

async function syncPersonalDraft(
  db: DatabaseWriter,
  actorUserId: Id<"users">,
  personalSubmissionId: Id<"discordPersonalIntakeSubmissions">,
  values: ReturnType<typeof draftChanges>,
  options: DraftOptions,
  now: number,
) {
  const { fields, version } = values;
  const submission = await db.get(personalSubmissionId);
  const community = await publicIntakeCommunityBySlug(db, fields.communitySlug ?? undefined);
  const subject = await userAuthSubject(db, actorUserId);
  const ownerCommunitySlug =
    community && subject && (await canManageCommunityEvents(db, community._id, subject, actorUserId))
      ? community.slug
      : submission && submission.ownerCommunitySlug === fields.communitySlug
        ? submission.ownerCommunitySlug
        : undefined;
  if (submission)
    await db.patch(submission._id, {
      expiresAt: values.expiresAt,
      updatedAt: now,
      ownerCommunitySlug,
      ...preparationState(submission, options, version),
    });
}

function readyPosters(db: DatabaseReader, draft: IntakeDraft) {
  return db
    .query("eventPosterSources")
    .withIndex("by_draft_state", (q) => q.eq("draftId", draft._id).eq("state", "ready"))
    .take(21);
}

export async function saveIntakeDraft(
  db: DatabaseWriter,
  actorUserId: Id<"users">,
  args: DraftInput,
  now = Date.now(),
  options: DraftOptions = {},
) {
  const { draft, patch } = await editableDraft(db, actorUserId, args, now);
  await checkPosters(db, draft, patch, now);
  const { fields, posterChanged } = mergeDraft(draft, patch);
  await checkDraftLimits(db, actorUserId, draft, fields, options, now);
  const values = draftChanges(draft, patch, fields, posterChanged, options, now);
  const { version } = values;
  if (draft?.personalSubmissionId)
    await syncPersonalDraft(db, actorUserId, draft.personalSubmissionId, values, options, now);
  if (draft) {
    const sources = await readyPosters(db, draft);
    for (const source of sources)
      if (source.state === "ready")
        await db.patch(source._id, {
          lastActivityAt: now,
          expiresAt: source.holdReportId
            ? Number.MAX_SAFE_INTEGER
            : Math.min(source.uploadedAt + 180 * 86_400_000, now + 86_400_000),
        });
  }
  if (draft) {
    await db.patch(draft._id, values);
    return { draftId: draft._id, version };
  }
  return { draftId: await db.insert("eventIntakeDrafts", { ...values, actorUserId, createdAt: now }), version };
}

export type PublishIntakeArgs = { draftId: Id<"eventIntakeDrafts">; expectedVersion: number; idempotencyKey: string };
export type PublishIntakeResult = {
  eventId: Id<"events">;
  receiptId: Id<"eventContributionReceipts">;
  eventPath: string;
};
const receiptResult = async (
  db: DatabaseReader,
  receipt: Doc<"eventContributionReceipts">,
): Promise<PublishIntakeResult> => {
  const event = await db.get(receipt.eventId);
  return {
    eventId: receipt.eventId,
    receiptId: receipt._id,
    eventPath: event?.slug ? await eventPathForRecord(db, event) : receipt.eventPath,
  };
};

export async function replayIntakePublication(
  db: DatabaseReader,
  actorUserId: Id<"users">,
  args: PublishIntakeArgs,
): Promise<PublishIntakeResult | null> {
  PublishEventIntakeSchema.parse(args);
  if (!(await db.get(actorUserId))) throw new Error("A signed-in user is required.");
  const prior = await db
    .query("eventIntakePublishRequests")
    .withIndex("by_actor_key", (q) => q.eq("actorUserId", actorUserId).eq("idempotencyKey", args.idempotencyKey))
    .unique();
  if (!prior) return null;
  if (prior.draftId !== args.draftId || prior.draftVersion !== args.expectedVersion)
    throw new ConvexError({ code: "IDEMPOTENCY_CONFLICT" });
  return receiptResult(db, (await db.get(prior.receiptId))!);
}

export { classifyEventIntakeForPublication } from "../apps/web/src/lib/server/event-intake-spam";

type PublishContext = Pick<MutationCtx, "db" | "scheduler">;
type Publication = {
  ctx: PublishContext;
  actorUserId: Id<"users">;
  actorSurface: "browser" | "api" | "mcp" | "system";
  draft: IntakeDraft;
  connectorId?: Id<"eventConnectors">;
  now: number;
};
type Checked = Awaited<ReturnType<typeof preflightEventContribution>>;

async function publicationDraft(
  db: DatabaseReader,
  actorUserId: Id<"users">,
  args: PublishIntakeArgs,
  connectorId: Publication["connectorId"],
  now: number,
) {
  if (!connectorId) {
    const recentRequests = await db
      .query("eventIntakePublishRequests")
      .withIndex("by_actor_connector_createdAt", (q) =>
        q
          .eq("actorUserId", actorUserId)
          .eq("connectorId", undefined)
          .gte("createdAt", now - 86_400_000),
      )
      .take(100);
    if (recentRequests.length >= 100) throw new ConvexError({ code: "REQUEST_QUOTA" });
  }
  const draft = await getActorIntakeDraft(db, actorUserId, args.draftId, now);
  if (draft.personalSubmissionId) {
    const submission = await db.get(draft.personalSubmissionId);
    if (
      submission?.reviewTarget ||
      (submission?.ownerCommunitySlug === draft.fields.communitySlug && submission?.ownerCommunitySlug)
    )
      throw new Error("OWNER_OPERATION_REQUIRED");
    if (draft.fields.sourceUrl && DISCORD_MESSAGE_URL.test(draft.fields.sourceUrl))
      throw new Error("PRIVATE_SOURCE_URL");
  }
  return draft;
}

async function checkPublication(
  { ctx: { db }, draft, connectorId, actorSurface }: Publication,
  expectedVersion: number,
) {
  // Connector drafts publish as the community's listing, only through the held path.
  if (!connectorId && draft.connectorId) throw new Error("DRAFT_ACCESS");
  const connector = connectorId ? await db.get(connectorId) : null;
  // A staffer's publish outlives the connector; only the connector's own runs need it active.
  if (
    connectorId &&
    (draft.connectorId !== connectorId || (actorSurface === "system" && connector?.state !== "active"))
  )
    throw new Error("CONNECTOR_DRAFT_MISMATCH");
  if (draft.version !== expectedVersion) throw new ConvexError({ code: "VERSION_CONFLICT" });
  if (draft.artworkIntentSourceId) throw new Error("ARTWORK_NOT_READY");
  if (draft.fields.posterSourceId && !draft.artworkAssetId) throw new Error("ARTWORK_NOT_READY");
  return connector;
}

async function createContributedEvent(
  { ctx: { db }, actorUserId, actorSurface, now, draft, connectorId }: Publication,
  checked: Checked,
) {
  const { fields, schedule, community, fingerprint } = checked;
  if (schedule.scheduleKind === "date_only") requireDateOnlyEventsEnabled();
  const eventId = await db.insert("events", {
    title: fields.title!,
    sortTitle: fields.title!.toLowerCase(),
    ...schedule,
    ...(schedule.scheduleKind === "timed"
      ? { timezone: fields.timezone!, endAt: checked.endAt, doorsOpenAt: checked.doorsOpenAt }
      : {}),
    communityProfileId: community._id,
    communityName: community.displayName,
    ...(fields.summary ? { summary: fields.summary } : {}),
    ...(fields.venueLabel ? { venueLabel: fields.venueLabel } : {}),
    ...(fields.sourceUrl && !(draft.connectorId && DISCORD_MESSAGE_URL.test(fields.sourceUrl))
      ? { sourceUrl: fields.sourceUrl }
      : {}),
    // A connector publishes the community's own listing, not a contribution by its authority user.
    ...(connectorId
      ? {
          sourceType: "community" as const,
          sourceLabel: "Community-submitted event",
          ...(await submitterFor(db, actorUserId)),
        }
      : { sourceType: "contributor" as const, sourceLabel: "Community-submitted", contributorUserId: actorUserId }),
    contributionVersion: 1,
    contributionFingerprint: fingerprint,
    eventStatus: "scheduled",
    publicationState: "published",
    publishedAt: now,
    createdAt: now,
    updatedAt: now,
  });
  const link = await ensureShortLinkForTarget(db, { targetType: "event", targetId: eventId }, now);
  await db.patch(eventId, { slug: link.code });
  const event = (await db.get(eventId))!;
  await replaceEventLineup(db, event, checked.lineup, now, { confirmPersonLinks: false });
  await replaceEventWorldLink(db, event, checked.world, now, { confirmationState: "unconfirmed" });
  await reindexEventSearchDocument(
    db,
    event,
    {
      community,
      world: checked.world,
      roleLabels: checked.lineup.flatMap((entry) => (entry.roleLabel ? [entry.roleLabel] : [])),
    },
    now,
  );
  await recordEventAuditEvent(db, {
    eventId,
    actorUserId,
    actorSurface,
    action: "created",
    changedFields: ["event", "lineup", "world"],
    now,
  });
  return event;
}

async function canonicalEvent(publication: Publication, checked: Checked) {
  const {
    ctx: { db },
    now,
  } = publication;
  const { community } = checked;
  let event = checked.existing;
  if (!event) return createContributedEvent(publication, checked);
  if (event.slug === undefined) {
    // Legacy matches may predate canonical routes. Repair the existing row,
    // retaining its content and associations rather than applying the draft.
    const link = await ensureShortLinkForTarget(db, { targetType: "event", targetId: event._id }, now);
    await db.patch(event._id, { slug: link.code });
    event = { ...event, slug: link.code };
    await reindexEventSearchDocument(db, event, { community, ...(await eventSearchAssociations(db, event)) }, now);
  }
  return event;
}

async function contributionReceipt(
  { ctx: { db }, actorUserId, draft, connectorId, now }: Publication,
  { community, fingerprint }: Checked,
  event: Doc<"events">,
) {
  if (event.slug === undefined) throw new Error("Published event requires a canonical route.");
  let receipt = await db
    .query("eventContributionReceipts")
    .withIndex("by_eventId", (q) => q.eq("eventId", event._id))
    .unique();
  if (!receipt) {
    const receiptId = await db.insert("eventContributionReceipts", {
      actorUserId,
      draftId: draft._id,
      draftVersion: draft.version,
      eventId: event._id,
      eventPath: eventPathForSlugs(community.slug, event.slug),
      communityProfileId: community._id,
      fingerprint,
      createdAt: now,
      ...(connectorId ? { connectorId } : {}),
    });
    receipt = (await db.get(receiptId))!;
  }
  return receipt;
}

async function retainPosters({ ctx: { db }, draft, now }: Publication, event: Doc<"events">) {
  const sources = await readyPosters(db, draft);
  const eventDate = event.eventDate ? Date.parse(`${event.eventDate}T23:59:59.999Z`) : event.startAt!;
  for (const source of sources)
    if (source.state === "ready")
      await db.patch(source._id, {
        eventId: event._id,
        expiresAt: source.holdReportId
          ? Number.MAX_SAFE_INTEGER
          : Math.min(source.uploadedAt + 180 * 86_400_000, eventDate + 30 * 86_400_000, now + 86_400_000),
      });
}

async function publishContribution(publication: Publication, connector: Doc<"eventConnectors"> | null) {
  const { ctx, draft, actorUserId, now, connectorId } = publication;
  const { db } = ctx;
  const checked = await preflightEventContribution(
    db,
    actorUserId,
    sanitizeEventIntakePatch(draft.fields),
    now,
    undefined,
    { skipAccountQuota: Boolean(connectorId) },
  );
  const { community } = checked;
  // A connector publishes only into its own community, whatever the held draft's community field was edited to.
  if (connector && community._id !== connector.communityProfileId) throw new Error("CONNECTOR_DRAFT_MISMATCH");
  const createdEvent = !checked.existing;
  const event = await canonicalEvent(publication, checked);
  const receipt = await contributionReceipt(publication, checked, event);
  if (createdEvent) await retainPosters(publication, event);
  // An explicit selection belongs to this contributor's (or connector's) newly created event only.
  if (
    draft.artworkAssetId &&
    receipt.draftId === draft._id &&
    (connectorId ? createdEvent : event.contributorUserId === actorUserId)
  ) {
    await attachIntakeArtwork(ctx, draft, event, now);
  }
  await db.patch(draft._id, { publishedReceiptId: receipt._id, ...(draft.connectorId ? { resolvedAt: now } : {}) });
  return { receipt, createdEvent };
}

export async function publishIntakeDraft(
  ctx: Pick<MutationCtx, "db" | "scheduler">,
  actorUserId: Id<"users">,
  args: PublishIntakeArgs,
  now = Date.now(),
  actorSurface: "browser" | "api" | "mcp" | "system" = "api",
  options: { connectorId?: Id<"eventConnectors"> } = {},
): Promise<PublishIntakeResult & { createdEvent: boolean }> {
  const { db } = ctx;
  const { connectorId } = options;
  const prior = await replayIntakePublication(db, actorUserId, args);
  if (prior) return { ...prior, createdEvent: false };
  const draft = await publicationDraft(db, actorUserId, args, connectorId, now);
  const publication = { ctx, draft, actorUserId, actorSurface, connectorId, now };
  const connector = await checkPublication(publication, args.expectedVersion);
  let receipt = draft.publishedReceiptId ? await db.get(draft.publishedReceiptId) : null;
  let createdEvent = false;
  if (!receipt) {
    ({ receipt, createdEvent } = await publishContribution(publication, connector));
  }
  await db.insert("eventIntakePublishRequests", {
    actorUserId,
    draftId: draft._id,
    draftVersion: draft.version,
    idempotencyKey: args.idempotencyKey,
    receiptId: receipt._id,
    createdAt: now,
    ...(connectorId ? { connectorId } : {}),
  });
  await enqueueEventSync(db, ctx.scheduler, receipt.eventId, "upsert");
  if (draft.personalSubmissionId)
    await resolvePersonalSubmission(ctx, draft._id, draft.personalSubmissionId, receipt.eventId);
  return { ...(await receiptResult(db, receipt)), createdEvent };
}

export async function attachIntakeArtwork(
  ctx: Pick<MutationCtx, "db">,
  draft: Doc<"eventIntakeDrafts">,
  event: Doc<"events">,
  now = Date.now(),
) {
  if (!draft.artworkAssetId) return;
  const { db } = ctx;
  const artwork = await db.get(draft.artworkAssetId);
  if (
    !artwork ||
    artwork.draftId !== draft._id ||
    artwork.state !== "ready" ||
    (draft.fields.posterSourceId !== undefined && draft.fields.posterSourceId !== artwork.sourceId)
  )
    throw new Error("ARTWORK_NOT_READY");
  await db.patch(artwork._id, { state: "published", eventId: event._id, expiresAt: now + 86_400_000 });
  const source = await db.get(artwork.sourceId);
  if (!source || source.draftId !== draft._id) throw new Error("POSTER_DRAFT_MISMATCH");
  await db.patch(source._id, { eventId: event._id });
  const posterImageUrl = `/api/v0/events/${event._id}/artwork/${artwork._id}`;
  await db.patch(event._id, { posterImageUrl });
  await refreshEventArtworkSearch(db, { ...event, posterImageUrl }, now);
}

export async function resolvePersonalSubmission(
  ctx: Pick<MutationCtx, "db">,
  draftId: Id<"eventIntakeDrafts">,
  submissionId: Id<"discordPersonalIntakeSubmissions">,
  eventId?: Id<"events">,
) {
  const now = Date.now();
  await ctx.db.patch(submissionId, {
    ...(eventId ? { eventId } : {}),
    expiresAt: eventId ? Number.MAX_SAFE_INTEGER : now,
    attachments: [],
    reviewTarget: undefined,
    preparationStatus: "resolved",
    preparationToken: undefined,
    preparationExpiresAt: undefined,
    updatedAt: Date.now(),
  });
  const draft = await ctx.db.get(draftId);
  if (draft) {
    const {
      sourceText: _text,
      tentative: _tentative,
      evidence: _evidence,
      questions: _questions,
      posterDeclaration: _declaration,
      ...fields
    } = draft.fields;
    await ctx.db.patch(draftId, { fields, resolvedAt: now, expiresAt: now });
  }
}
