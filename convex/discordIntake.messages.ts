import {
  DISCORD_SNOWFLAKE,
  discordMessagePayloadValidator,
  discordIntakeEnabled,
  importFrom,
  initializeAnnouncementHistory,
  isDiscordCdnUrl,
  liveChannelConnectors,
  pausedByDailyCap,
  quietWindowMs,
  resolveDiscordUserId,
  retryAfterDailyCap,
} from "./_discordIntake";
import { connectorsEnabled } from "./_eventConnectors";
import { cancelPendingSchedule } from "./_eventSync";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { internalMutation, type MutationCtx } from "./_generated/server";
import { ConvexError, type Infer, v } from "convex/values";

const MAX_CONTENT = 12_000;

type StoredAttachments = Doc<"discordIntakeMessages">["attachments"];

// Discord re-signs CDN links in the query string, so the link without it identifies an attachment.
const attachmentKey = ({ url, contentType, byteLength }: StoredAttachments[number]) =>
  `${url.split("?")[0]}|${contentType}|${byteLength}`;

const sameAttachments = (a: StoredAttachments, b: StoredAttachments) =>
  a.length === b.length && a.every((item, index) => attachmentKey(item) === attachmentKey(b[index]));

type MessagePayload = Infer<typeof discordMessagePayloadValidator>;

export type IntakeMessage = Doc<"discordIntakeMessages">;

export type AnnouncementConnector = Doc<"eventConnectors">;

// A trigger's updatedAt is its content revision. Two writes can land in one millisecond.
const nextRevision = (row: IntakeMessage | null) => (row ? Math.max(Date.now(), row.updatedAt + 1) : Date.now());

function requireMessageContent(payload: MessagePayload) {
  const { authorId: author, authorDisplayName, content, createdAt, attachments } = payload;
  if (
    author === undefined ||
    authorDisplayName === undefined ||
    content === undefined ||
    createdAt === undefined ||
    attachments === undefined
  )
    throw new ConvexError({ code: "DISCORD_INTAKE_INVALID" });
  if (
    !Number.isFinite(new Date(createdAt).getTime()) ||
    (payload.editedAt !== undefined && !Number.isFinite(new Date(payload.editedAt).getTime()))
  )
    throw new ConvexError({ code: "DISCORD_INTAKE_INVALID" });
  return { author, authorDisplayName, content, createdAt, attachments };
}

async function markDeleted(
  ctx: MutationCtx,
  connector: AnnouncementConnector,
  existing: IntakeMessage | null,
  guildId: string,
  channelId: string,
  messageId: string,
) {
  if (!existing) {
    // A live delete can beat a replayed create. The snowflake supplies the missing creation date.
    const createdAt = Number((BigInt(messageId) >> 22n) + 1420070400000n);
    if (createdAt >= importFrom(connector))
      await ctx.db.insert("discordIntakeMessages", {
        connectorId: connector._id,
        messageId,
        guildId,
        channelId,
        authorId: "",
        authorDisplayName: "",
        content: "",
        attachments: [],
        createdAt,
        deletedAt: Date.now(),
        updatedAt: Date.now(),
      });
    return null;
  }
  // Discord dropped the post, so VRDex keeps only the row its guards need.
  await ctx.db.patch(existing._id, {
    content: "",
    attachments: [],
    deletedAt: Date.now(),
    updatedAt: nextRevision(existing),
  });
  return existing.authorId;
}

function isNewRevision(existing: IntakeMessage, payload: MessagePayload, action: "create" | "update", from: number) {
  if (existing.authorId !== payload.authorId) return false;
  // Only a fresh edit can put a known post from an earlier activation back in scope.
  if (existing.createdAt < from && (payload.editedAt ?? 0) < from) return false;
  // Startup history arrives as creates. It can only supersede an existing post with a strictly later edit.
  if (action === "create" && payload.editedAt === undefined) return false;
  if (
    existing.editedAt !== undefined &&
    Number.isFinite(new Date(existing.editedAt).getTime()) &&
    (payload.editedAt === undefined || payload.editedAt <= existing.editedAt)
  )
    return false;
  return true;
}

type MessageAction = "create" | "update" | "delete";

function staleDelivery(existing: IntakeMessage | null, action: MessageAction, id: string, through?: string) {
  if (existing) return existing.deletedAt !== undefined;
  // Ignore both halves of an unseen create/delete race behind the last complete
  // page. A live edit can still add content to a previously empty post. Compare
  // full snowflakes because a page can end halfway through a millisecond.
  return action !== "update" && through !== undefined && BigInt(id) <= BigInt(through);
}

async function recordChannelMessage(
  ctx: MutationCtx,
  connector: AnnouncementConnector,
  guildId: string,
  channelId: string,
  payload: MessagePayload,
  action: MessageAction,
) {
  const existing = await ctx.db
    .query("discordIntakeMessages")
    .withIndex("by_connectorId_messageId", (q) => q.eq("connectorId", connector._id).eq("messageId", payload.messageId))
    .unique();
  if (staleDelivery(existing, action, payload.messageId, connector.discordReadThrough)) return null;
  if (action === "delete") return markDeleted(ctx, connector, existing, guildId, channelId, payload.messageId);
  const { author, authorDisplayName, content, createdAt, attachments } = requireMessageContent(payload);
  const from = importFrom(connector);
  if (!existing && (connector.state !== "active" || createdAt < from)) return null;
  if (existing && !isNewRevision(existing, payload, action, from)) return null;
  const stored = {
    content: content.slice(0, MAX_CONTENT),
    attachments: attachments.filter((item) => isDiscordCdnUrl(item.url)),
  };
  if (existing?.content === stored.content && sameAttachments(existing.attachments, stored.attachments)) {
    // An edit reverted to the same content still outranks intervening snapshots. Keep the quiet window intact.
    if (payload.editedAt !== undefined) await ctx.db.patch(existing._id, { editedAt: payload.editedAt });
    return null;
  }
  const fields = {
    authorId: author,
    authorDisplayName,
    ...stored,
    editedAt: payload.editedAt,
    authorUserId: (await resolveDiscordUserId(ctx, author)) ?? undefined,
    updatedAt: nextRevision(existing),
  };
  if (existing) await ctx.db.patch(existing._id, fields);
  else
    await ctx.db.insert("discordIntakeMessages", {
      connectorId: connector._id,
      messageId: payload.messageId,
      guildId,
      channelId,
      createdAt,
      ...fields,
    });
  return author;
}

// The gateway may have cached an earlier state. A daily pause keeps its queue,
// so edits and deletions must still reach those posts before the next claim.
function acceptsRelay(connector: AnnouncementConnector, guildId: string, action: MessageAction) {
  if (connector.target.guildId !== guildId || connector.direction !== "import") return false;
  return connector.state === "active" || (action !== "create" && pausedByDailyCap(connector));
}

/**
 * Records one relayed channel message and queues it for its author's next eligible run.
 * An identical post or a repeat delete never starts a run. A newer edit timestamp alone only advances replay protection.
 */
export const recordMessage = internalMutation({
  args: {
    guildId: v.string(),
    channelId: v.string(),
    action: v.union(v.literal("create"), v.literal("update"), v.literal("delete")),
    payload: discordMessagePayloadValidator,
  },
  returns: v.object({ recorded: v.number() }),
  handler: async (ctx, { guildId, channelId, action, payload }) => {
    const ids = [guildId, channelId, payload.messageId, ...(action === "delete" ? [] : [payload.authorId])];
    if (!ids.every((id) => id !== undefined && DISCORD_SNOWFLAKE.test(id)))
      throw new ConvexError({ code: "DISCORD_INTAKE_INVALID" });
    if (payload.isBot || !discordIntakeEnabled() || !connectorsEnabled()) return { recorded: 0 };
    const connectors = (await liveChannelConnectors(ctx.db, channelId))
      .filter(connector => acceptsRelay(connector, guildId, action));
    let recorded = 0;
    for (const row of connectors) {
      const connector = await initializeAnnouncementHistory(ctx, row);
      const authorId = await recordChannelMessage(ctx, connector, guildId, channelId, payload, action);
      if (authorId === null) continue;
      recorded++;
      await restartQuietWindow(ctx, connector, authorId, payload.messageId);
    }
    return { recorded };
  },
});

/** Active imports debounce by author. During a daily pause, keep the original reset job. */
export async function restartQuietWindow(
  ctx: MutationCtx,
  connector: Doc<"eventConnectors">,
  authorId: string,
  messageId: string,
) {
  const run = await ctx.db
    .query("discordIntakeRuns")
    .withIndex("by_connectorId_authorId_state", (q) =>
      q.eq("connectorId", connector._id).eq("authorId", authorId).eq("state", "pending"),
    )
    .first();
  const runId =
    run?._id ??
    (await ctx.db.insert("discordIntakeRuns", {
      connectorId: connector._id,
      authorId,
      triggerMessageIds: [],
      state: "pending",
      createdAt: Date.now(),
    }));
  const previous = run?.triggerMessageIds ?? [];
  const triggerMessageIds = previous.includes(messageId) ? previous : [...previous, messageId];
  const capped = pausedByDailyCap(connector);
  if (capped && run?.scheduledFunctionId) {
    if (triggerMessageIds !== previous) await ctx.db.patch(runId, { triggerMessageIds });
    return runId;
  }
  await cancelPendingSchedule(ctx.db, ctx.scheduler, run?.scheduledFunctionId);
  const now = Date.now();
  const scheduledFunctionId = await ctx.scheduler.runAt(
    capped ? retryAfterDailyCap(connector, now) : now + quietWindowMs(connector),
    internal.discordIntakeRun.runPending,
    { runId },
  );
  await ctx.db.patch(runId, { scheduledFunctionId, triggerMessageIds });
  return runId;
}
