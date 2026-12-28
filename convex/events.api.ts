import { apiWriteAuditActorKindValidator, recordApiWriteAuditEvent } from "./_apiWriteAuditEvents";
import { dateOnlyEventsEnabled, eventSortAt, publicEventSchedule } from "./_eventSchedule";
import { requireRepeatableDraft } from "./_eventSeries";
import { seriesRepeatValidator } from "./_eventSeriesModel";
import type { Doc } from "./_generated/dataModel";
import { internalMutation, internalQuery, type DatabaseWriter } from "./_generated/server";
import { activeOwnedProfiles } from "./_profileOwnership";
import {
  findMcpWriteReceipt,
  mcpWriteAttributionArgs,
  recordMcpWriteReceipt,
  requireMcpAttributionText,
  requireSha256Hex,
  type McpEventWriteResult,
  withCurrentEventWritePaths,
} from "./_mcpWriteReceipts";
import { normalizeOAuthClientId } from "./_oauth";
import { boundedLimit, eventDraftArgs, eventDraftUpdateArgs } from "./events.inputs";
import { createCommunityEventForApiOwnerRecord, updateCommunityEventForApiOwnerRecord } from "./events.owner";
import { ConvexError, v, type ObjectType } from "convex/values";

function toApiManagedEventSummary(event: Doc<"events">, community: Doc<"profiles"> | undefined) {
  return {
    id: event._id,
    slug: event.slug,
    title: event.title,
    ...publicEventSchedule(event),
    doorsOpenAt: event.doorsOpenAt,
    endAt: event.endAt,
    timezone: event.timezone,
    communityProfileId: event.communityProfileId,
    communitySlug: community?.slug,
    communityName: community?.displayName ?? event.communityName,
    summary: event.summary,
    sourceType: event.sourceType,
    sourceLabel: event.sourceLabel,
    publicationState: event.publicationState,
    status: event.eventStatus,
    watchMode: event.watchMode ?? "event_stream",
    watchSurfaceEnabled: event.watchSurfaceEnabled ?? false,
    createdAt: event.createdAt,
    publishedAt: event.publishedAt,
    updatedAt: event.updatedAt,
  };
}

export const listCommunityManagedEventsForApiOwner = internalQuery({
  args: {
    ownerUserId: v.id("users"),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const limit = boundedLimit(args.limit, 50, 100);
    const profiles = await activeOwnedProfiles(ctx.db, args.ownerUserId);
    const communities = profiles.filter(
      (profile): profile is Doc<"profiles"> => profile !== null && profile.profileType === "community",
    );
    const records: Array<{ event: Doc<"events">; community: Doc<"profiles"> }> = [];
    const seenEventIds = new Set<Doc<"events">["_id"]>();

    for (const community of communities) {
      const events = await ctx.db
        .query("events")
        .withIndex(
          dateOnlyEventsEnabled() ? "by_communityProfileId_sortAt" : "by_communityProfileId_startAt",
          (index) => index.eq("communityProfileId", community._id),
        )
        .order("desc")
        .take(limit);

      for (const event of events) {
        if (event.draftDiscardedAt !== undefined || seenEventIds.has(event._id)) {
          continue;
        }

        seenEventIds.add(event._id);
        records.push({ event, community });
      }
    }

    return records
      .sort(
        (first, second) =>
          eventSortAt(second.event) - eventSortAt(first.event) || second.event.updatedAt - first.event.updatedAt,
      )
      .slice(0, limit)
      .map(({ community, event }) => toApiManagedEventSummary(event, community));
  },
});

export const createCommunityEventForApiOwner = internalMutation({
  args: {
    actorKind: apiWriteAuditActorKindValidator,
    ownerUserId: v.id("users"),
    ...eventDraftArgs,
    repeat: v.optional(seriesRepeatValidator),
  },
  handler: async (ctx, args) => {
    if (args.repeat !== undefined) requireRepeatableDraft(args, args.repeat);
    const { community, result } = await createCommunityEventForApiOwnerRecord(ctx, args);
    await recordApiWriteAuditEvent(ctx.db, {
      action: "event_created",
      actorKind: args.actorKind,
      ownerUserId: args.ownerUserId,
      resourceType: "event",
      routeClass: "public_write",
      targetEventId: result.eventId,
      ...(community === undefined ? {} : { targetProfileId: community._id }),
      now: Date.now(),
    });

    return result;
  },
});

async function prepareEventWrite(
  db: DatabaseWriter,
  args: ObjectType<typeof mcpWriteAttributionArgs>,
  toolName: "vrdex_event_create" | "vrdex_event_update",
) {
  const oauthClientId = normalizeOAuthClientId(args.oauthClientId);
  const oauthTokenId = requireMcpAttributionText(args.oauthTokenId, "OAuth token id", 256);
  const requestId = requireMcpAttributionText(args.requestId, "Request id", 256);
  const idempotencyKeyHash = requireSha256Hex(args.idempotencyKeyHash, "Idempotency key hash");
  const requestFingerprint = requireSha256Hex(args.requestFingerprint, "Request fingerprint");
  const key = { ownerUserId: args.ownerUserId, oauthClientId, toolName, idempotencyKeyHash, requestFingerprint };
  const existing = await findMcpWriteReceipt(db, key);
  const previous =
    existing === null ? null : await withCurrentEventWritePaths(db, existing.result as McpEventWriteResult);
  return { key, oauthTokenId, requestId, previous };
}

async function completeEventWrite(
  db: DatabaseWriter,
  write: Awaited<ReturnType<typeof prepareEventWrite>>,
  targetProfileId: Doc<"profiles">["_id"],
  targetEventId: Doc<"events">["_id"],
  result: McpEventWriteResult,
) {
  const { key, oauthTokenId, requestId } = write;
  const { ownerUserId, oauthClientId, toolName, idempotencyKeyHash } = key;
  const now = Date.now();
  await recordApiWriteAuditEvent(db, {
    action: toolName === "vrdex_event_create" ? "event_created" : "event_updated",
    actorKind: "user_delegated_oauth",
    ownerUserId,
    resourceType: "event",
    routeClass: "authenticated_mcp_write",
    targetEventId,
    targetProfileId,
    oauthClientId,
    oauthTokenId,
    requestId,
    mcpToolName: toolName,
    idempotencyKeyHash,
    now,
  });
  await recordMcpWriteReceipt(db, { ...key, result, now });
  return result;
}

export const createCommunityEventForMcpOwner = internalMutation({
  args: {
    ...mcpWriteAttributionArgs,
    ...eventDraftArgs,
    repeat: v.optional(seriesRepeatValidator),
  },
  handler: async (ctx, args) => {
    const write = await prepareEventWrite(ctx.db, args, "vrdex_event_create");
    if (write.previous !== null) return write.previous;

    // Before the create, so a bad repeat is a definite denial that names its own error.
    if (args.repeat !== undefined) {
      try {
        requireRepeatableDraft(args, args.repeat);
      } catch (error) {
        throw new ConvexError({
          code: "MCP_WRITE_DENIED",
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
    let community: Doc<"profiles">;
    let result: McpEventWriteResult;

    try {
      ({ community, result } = await createCommunityEventForApiOwnerRecord(ctx, { ...args, actorSurface: "mcp" }));
    } catch {
      throw new ConvexError({ code: "MCP_WRITE_DENIED" });
    }
    return completeEventWrite(ctx.db, write, community._id, result.eventId, result);
  },
});

export const updateCommunityEventForApiOwner = internalMutation({
  args: {
    actorKind: apiWriteAuditActorKindValidator,
    ownerUserId: v.id("users"),
    currentSlug: v.string(),
    ...eventDraftUpdateArgs,
  },
  handler: async (ctx, args) => {
    const { community, event, result } = await updateCommunityEventForApiOwnerRecord(ctx, args);
    await recordApiWriteAuditEvent(ctx.db, {
      action: "event_updated",
      actorKind: args.actorKind,
      ownerUserId: args.ownerUserId,
      resourceType: "event",
      routeClass: "public_write",
      targetEventId: event._id,
      ...(community === undefined ? {} : { targetProfileId: community._id }),
      now: Date.now(),
    });

    return result;
  },
});

export const updateCommunityEventForMcpOwner = internalMutation({
  args: {
    ...mcpWriteAttributionArgs,
    currentSlug: v.string(),
    ...eventDraftUpdateArgs,
  },
  handler: async (ctx, args) => {
    const write = await prepareEventWrite(ctx.db, args, "vrdex_event_update");
    if (write.previous !== null) return write.previous;

    let community: Doc<"profiles">;
    let event: Doc<"events">;
    let result: McpEventWriteResult;

    try {
      ({ community, event, result } = await updateCommunityEventForApiOwnerRecord(ctx, {
        ...args,
        actorSurface: "mcp",
      }));
    } catch {
      throw new ConvexError({ code: "MCP_WRITE_DENIED" });
    }
    return completeEventWrite(ctx.db, write, community._id, event._id, result);
  },
});
