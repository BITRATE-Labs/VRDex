import {
  DISCORD_SNOWFLAKE,
  discordMessagePayloadValidator,
  isDiscordCdnUrl,
  liveChannelConnectors,
  quietWindowMs,
  resolveDiscordUserId,
} from "./_discordIntake";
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

async function recordChannelMessage(
  ctx: MutationCtx,
  connector: AnnouncementConnector,
  guildId: string,
  channelId: string,
  payload: MessagePayload,
  deleted: boolean,
) {
  const existing = await ctx.db
    .query("discordIntakeMessages")
    .withIndex("by_connectorId_messageId", (q) => q.eq("connectorId", connector._id).eq("messageId", payload.messageId))
    .unique();
  if (deleted) {
    if (!existing || existing.deletedAt !== undefined) return null;
    // Discord dropped the post, so VRDex keeps only the row its guards need.
    await ctx.db.patch(existing._id, { content: "", attachments: [], deletedAt: Date.now(), updatedAt: Date.now() });
    return existing.authorId;
  }
  const { author, authorDisplayName, content, createdAt, attachments } = requireMessageContent(payload);
  if (!existing && createdAt < connector.createdAt) return null;
  if (existing?.deletedAt !== undefined) return null;
  const stored = {
    content: content.slice(0, MAX_CONTENT),
    attachments: attachments.filter((item) => isDiscordCdnUrl(item.url)),
  };
  if (existing?.content === stored.content && sameAttachments(existing.attachments, stored.attachments)) return null;
  const fields = {
    authorId: author,
    authorDisplayName,
    ...stored,
    editedAt: payload.editedAt,
    authorUserId: (await resolveDiscordUserId(ctx, author)) ?? undefined,
    updatedAt: Date.now(),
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

/**
 * Records one relayed channel message on every live connector for the channel, then restarts that author's quiet window.
 * A create or update matching the stored row, and a repeat delete, change nothing: unfurls, pins, and redelivery must not start a run.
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
    if (payload.isBot) return { recorded: 0 };
    const connectors = (await liveChannelConnectors(ctx.db, channelId)).filter(
      (connector) => connector.target.guildId === guildId,
    );
    let recorded = 0;
    for (const connector of connectors) {
      const authorId = await recordChannelMessage(ctx, connector, guildId, channelId, payload, action === "delete");
      if (authorId === null) continue;
      recorded++;
      if (connector.state === "active" && connector.direction !== "off")
        await restartQuietWindow(ctx, connector, authorId, payload.messageId);
    }
    return { recorded };
  },
});

/** One pending run per connector and author; each new message joins it and pushes its start back by the quiet window. */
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
  const triggerMessageIds = run?.triggerMessageIds ?? [];
  await cancelPendingSchedule(ctx.db, ctx.scheduler, run?.scheduledFunctionId);
  const scheduledFunctionId = await ctx.scheduler.runAfter(
    quietWindowMs(connector),
    internal.discordIntakeRun.runPending,
    { runId },
  );
  await ctx.db.patch(runId, {
    scheduledFunctionId,
    triggerMessageIds: triggerMessageIds.includes(messageId) ? triggerMessageIds : [...triggerMessageIds, messageId],
  });
  return runId;
}
