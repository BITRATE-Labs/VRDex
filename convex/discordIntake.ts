import { discordCommandReplies } from "../apps/discord-gateway/src/commandReplies";
import { getAccountFeatureAccess } from "./_accountFeatures";
import { requireActiveBrowserSessionSubject } from "./_browserSessionAuthority";
import {
  DISCORD_SNOWFLAKE,
  clampQuietWindowSeconds,
  connectDiscordAnnouncements,
  discordBotInviteUrl,
  discordIntakeEnabled,
  initializeAnnouncementHistory,
  TARGET_NAME_MAX,
  liveChannelConnectors,
  latestAnnouncementImport,
  pausedByDailyCap,
  readableTextChannels,
  resolveDiscordUserId,
  type DiscordChannel,
} from "./_discordIntake";
import { discordRequest } from "./_discordRest";
import {
  connectorDirection,
  connectorKind,
  connectorMode,
  connectorState,
  connectorsEnabled,
  requireConnectorAuthority,
  userAuthSubject,
  userHasCommunityPermission,
} from "./_eventConnectors";
import { removeConnector } from "./_eventSync";
import { getActiveProfileLinks, requireControlProof } from "./_externalControl";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  action,
  internalAction,
  internalMutation,
  internalQuery,
  query,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { getProfileBySlug } from "./_globalSlugs";
import { notifyOps, resolveOps } from "./_opsAlerts";
import { manageableDiscordGuilds } from "./discordVerification";
import { ConvexError, type ObjectType, v } from "convex/values";

export { recordMessage } from "./discordIntake.messages";
export { claimRun } from "./discordIntake.admission";
export { saveRunDraft, finishRun } from "./discordIntake.finish";
export { failRun, sweepStalledRuns, resumeConnector } from "./discordIntake.recovery";
export { listEventsForAgent, getEventForAgent } from "./discordIntake.agent";

const DISCORD_KINDS = ["discord_announcements", "discord_board", "discord_scheduled_events"] as const;

// Discord's "after" is exclusive. Include every post in the activation millisecond.
function historyCursor(row: Doc<"eventConnectors">) {
  const from = row.discordImportFrom;
  if (from === undefined) return undefined;
  return row.discordReadThrough ?? (((BigInt(from) - 1420070400000n) << 22n) - 1n).toString();
}

/** Only the authenticated full sweep bootstraps old imports. Recheck each binding after the lookup. */
export const initializeHistory = internalMutation({
  args: { connectorIds: v.array(v.id("eventConnectors")) },
  returns: v.null(),
  handler: async (ctx, { connectorIds }) => {
    if (!discordIntakeEnabled() || !connectorsEnabled()) return null;
    for (const id of connectorIds.slice(0, 50)) {
      const row = await ctx.db.get(id);
      if (row?.kind === "discord_announcements" && row.direction === "import" && row.state === "active")
        await initializeAnnouncementHistory(ctx, row);
    }
    return null;
  },
});

/** Advance only from the exact page we issued. Live deliveries never advance this cursor. */
export const checkpointHistory = internalMutation({
  args: { connectorId: v.string(), after: v.string(), through: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { connectorId, after, through }) => {
    const id = ctx.db.normalizeId("eventConnectors", connectorId);
    const row = id && await ctx.db.get(id);
    if (!row || row.kind !== "discord_announcements" || row.state !== "active" ||
      row.direction !== "import" || !discordIntakeEnabled() || !connectorsEnabled() ||
      historyCursor(row) !== after || BigInt(through) <= BigInt(after) ||
      (BigInt(through) >> 22n) + 1420070400000n > BigInt(Date.now() + 60_000)) return false;
    await ctx.db.patch(row._id, { discordReadThrough: through });
    return true;
  },
});

/** Live bindings, announcement recovery cursors, or the legacy list used during gateway rollout. */
export const listChannelConnectors = internalQuery({
  args: { guildId: v.optional(v.string()), channelId: v.optional(v.string()), historyOnly: v.optional(v.boolean()) },
  returns: v.array(
    v.object({
      connectorId: v.id("eventConnectors"),
      kind: connectorKind,
      direction: connectorDirection,
      mode: connectorMode,
      state: connectorState,
      revisionsOnly: v.optional(v.literal(true)),
      guildId: v.string(),
      channelId: v.optional(v.string()),
      lastMessageId: v.optional(v.string()),
      readAfter: v.optional(v.string()),
    }),
  ),
  handler: async (ctx, { guildId, channelId, historyOnly }) => {
    // ponytail: guild and unfiltered lookups scan each Discord kind's index prefix; add a guildId index if connector counts grow.
    const connectors = [];
    const kinds = historyOnly ? ["discord_announcements"] as const : DISCORD_KINDS;
    for (const kind of kinds) {
      const rows = await ctx.db
        .query("eventConnectors")
        .withIndex("by_kind_target_channelId", (q) =>
          channelId === undefined ? q.eq("kind", kind) : q.eq("kind", kind).eq("target.channelId", channelId),
        )
        .collect();
      connectors.push(
        ...rows.filter((row) =>
          guildId === undefined ? row.state === "active" : row.target.guildId === guildId && row.state !== "removed",
        ),
      );
    }
    return Promise.all(
      connectors
        .filter((row) => row.target.guildId !== undefined)
        .filter((row) => row.kind !== "discord_announcements" ||
          (discordIntakeEnabled() && connectorsEnabled() && row.direction === "import"))
        .map(async (row) => {
          // Only older gateways start recovery from a stored message instead of readAfter.
          const last = !historyOnly && guildId === undefined && row.kind === "discord_announcements"
            ? await ctx.db
              .query("discordIntakeMessages")
              .withIndex("by_connectorId_messageId", (q) => q.eq("connectorId", row._id))
              .order("desc")
              .first()
            : null;
          return {
            connectorId: row._id,
            kind: row.kind,
            direction: row.direction,
            mode: row.mode,
            state: row.state,
            revisionsOnly: pausedByDailyCap(row) ? true as const : undefined,
            guildId: row.target.guildId!,
            channelId: row.target.channelId,
            lastMessageId: last?.messageId,
            readAfter: guildId === undefined && row.kind === "discord_announcements" ? historyCursor(row) : undefined,
          };
        }),
    );
  },
});

/** One row per gateway instance, replaced on every beat. */
export const recordHeartbeat = internalMutation({
  args: { instanceId: v.string(), at: v.number() },
  returns: v.null(),
  handler: async (ctx, { instanceId, at }) => {
    const existing = await ctx.db
      .query("discordGatewayHeartbeats")
      .withIndex("by_instanceId", (q) => q.eq("instanceId", instanceId))
      .unique();
    if (existing) await ctx.db.patch(existing._id, { at, receivedAt: Date.now() });
    else await ctx.db.insert("discordGatewayHeartbeats", { instanceId, at, receivedAt: Date.now() });
    return null;
  },
});

/** How long the gateway can go without a received heartbeat before ops is alerted. */
export const DISCORD_GATEWAY_HEARTBEAT_STALE_MS = 300_000;

const HEARTBEAT_ALERT_KEY = "discord_gateway_heartbeat_stale";

/** Alerts ops while the newest heartbeat, by Convex receipt time, is stale or missing; a fresh one resolves the alert. */
export const checkHeartbeat = internalMutation({
  args: {},
  returns: v.union(
    v.object({ checked: v.literal(false) }),
    v.object({ checked: v.literal(true), stale: v.boolean(), newestAt: v.union(v.number(), v.null()) }),
  ),
  handler: async (ctx) => {
    if (!discordIntakeEnabled()) return { checked: false as const };
    const newest = await ctx.db.query("discordGatewayHeartbeats").withIndex("by_receivedAt").order("desc").first();
    const newestAt = newest?.receivedAt ?? null;
    const stale = newestAt === null || Date.now() - newestAt > DISCORD_GATEWAY_HEARTBEAT_STALE_MS;
    if (stale)
      await notifyOps(ctx, {
        key: HEARTBEAT_ALERT_KEY,
        subject: "Discord gateway heartbeat is stale",
        body: `Newest heartbeat: ${newestAt === null ? "never" : new Date(newestAt).toISOString()}. Threshold: ${DISCORD_GATEWAY_HEARTBEAT_STALE_MS / 1000} s. Check ECS service vrdex-discord-gateway and log group /aws/ecs/vrdex-discord-gateway.`,
      });
    else await resolveOps(ctx, HEARTBEAT_ALERT_KEY);
    return { checked: true as const, stale, newestAt };
  },
});

const COMMAND_CHOICE_LIMIT = 25;

const commandOptions = v.object({
  community: v.optional(v.string()),
  mode: v.optional(connectorMode),
  quiet_window: v.optional(v.number()),
  channelName: v.optional(v.string()),
  categoryName: v.optional(v.string()),
  guildName: v.optional(v.string()),
  query: v.optional(v.string()),
});

const channelCommand = v.union(v.literal("connect"), v.literal("disconnect"), v.literal("status"));

export const resolveDiscordInvoker = internalQuery({
  args: { discordUserId: v.string() },
  returns: v.union(v.null(), v.object({ userId: v.id("users") })),
  handler: async (ctx, { discordUserId }) => {
    const userId = await resolveDiscordUserId(ctx, discordUserId);
    return userId ? { userId } : null;
  },
});

export const invokerIsSuperAdmin = internalQuery({
  args: { userId: v.id("users") },
  returns: v.boolean(),
  handler: async (ctx, { userId }) => (await getAccountFeatureAccess(ctx.db, userId)).superAdmin,
});

/** Communities the user owns or staffs and may manage integrations for, matched on name or slug. */
export const manageableCommunities = internalQuery({
  args: { userId: v.id("users"), query: v.string() },
  returns: v.array(v.object({ slug: v.string(), displayName: v.string() })),
  handler: async (ctx, { userId, query }) => {
    const owned = await ctx.db
      .query("profileOwners")
      .withIndex("by_userId_state", (q) => q.eq("userId", userId).eq("state", "active"))
      .collect();
    const subject = await userAuthSubject(ctx.db, userId);
    const staffed = subject
      ? await ctx.db
          .query("communityAuthorities")
          .withIndex("by_subjectTokenIdentifier_state", (q) =>
            q.eq("subjectTokenIdentifier", subject.tokenIdentifier).eq("state", "active"),
          )
          .collect()
      : [];
    const needle = query.trim().toLowerCase();
    const communities = [];
    for (const profileId of new Set([
      ...owned.map((row) => row.profileId),
      ...staffed.map((row) => row.communityProfileId),
    ])) {
      if (communities.length === COMMAND_CHOICE_LIMIT) break;
      const profile = await ctx.db.get(profileId);
      if (
        profile?.profileType !== "community" ||
        !`${profile.displayName} ${profile.slug}`.toLowerCase().includes(needle)
      )
        continue;
      if (await userHasCommunityPermission(ctx.db, profileId, userId, ["manage_integrations"]))
        communities.push({ slug: profile.slug, displayName: profile.displayName });
    }
    return communities;
  },
});

const applyCommandArgs = {
  userId: v.id("users"),
  command: channelCommand,
  guildId: v.string(),
  channelId: v.string(),
  invokerHasManageGuild: v.boolean(),
  options: commandOptions,
};

async function connectCommand(
  ctx: MutationCtx,
  { options, userId, guildId, channelId }: ObjectType<typeof applyCommandArgs>,
  channel: string,
) {
  const { connected, noPermission } = discordCommandReplies;
  const community = options.community === undefined ? null : await getProfileBySlug(ctx.db, options.community);
  if (!community) return { reply: noPermission };
  const mode = options.mode ?? "hold";
  await connectDiscordAnnouncements(ctx, {
    userId,
    communityProfileId: community._id,
    guildId,
    guildName: options.guildName ?? guildId,
    channelId,
    channelName: channel,
    categoryName: options.categoryName,
    mode,
    quietWindowSeconds: options.quiet_window === undefined ? undefined : clampQuietWindowSeconds(options.quiet_window),
  });
  return { reply: connected(channel, community.displayName, mode) };
}

async function channelStatus(ctx: QueryCtx, connector: Doc<"eventConnectors">, channel: string, userId: Id<"users">) {
  const { connected, notConnected, off, pausedSuffix } = discordCommandReplies;
  const community = await ctx.db.get(connector.communityProfileId);
  if (!community) return { reply: notConnected };
  if (connector.direction === "off" || !connectorsEnabled()) {
    return { reply: off(channel, community.displayName) };
  }
  const latest = await userHasCommunityPermission(ctx.db, connector.communityProfileId, userId, ["manage_integrations"])
    ? await latestAnnouncementImport(ctx.db, connector, userId) : undefined;
  return {
    reply:
      connected(channel, community.displayName, connector.mode) +
      (connector.state === "paused" ? pausedSuffix : "") +
      (latest ? `\n${latest.label} · <t:${Math.floor(latest.at / 1000)}:R>` : ""),
  };
}

/** Runs a channel command for a resolved invoker. Every refusal, including a channel another community holds, reads the same. */
export const applyCommand = internalMutation({
  args: applyCommandArgs,
  returns: v.object({ reply: v.string() }),
  handler: async (ctx, args) => {
    const { userId, command, guildId, channelId, invokerHasManageGuild, options } = args;
    const { disconnected, noPermission, notConnected } = discordCommandReplies;
    if (!invokerHasManageGuild) return { reply: noPermission };
    const connector = (await liveChannelConnectors(ctx.db, channelId)).find((row) => row.target.guildId === guildId);
    const channel = options.channelName ?? connector?.target.channelName ?? channelId;
    try {
      if (command === "connect") return await connectCommand(ctx, args, channel);
      if (!connector) return { reply: notConnected };
      if (command === "status") return await channelStatus(ctx, connector, channel, userId);
      await requireConnectorAuthority(ctx, connector.communityProfileId, userId);
      await removeConnector(ctx, connector);
      return { reply: disconnected(channel) };
    } catch (error) {
      const code = error instanceof ConvexError ? (error.data as { code?: unknown } | null)?.code : undefined;
      if (code === "CONNECTOR_FORBIDDEN" || code === "CHANNEL_TAKEN") return { reply: noPermission };
      throw error;
    }
  },
});

/** The gateway's `/vrdex` entry point: resolves the invoker, then answers autocomplete or runs the channel command. */
export const handleCommand = internalAction({
  args: {
    command: v.union(channelCommand, v.literal("autocomplete")),
    guildId: v.string(),
    channelId: v.string(),
    invokerDiscordUserId: v.string(),
    invokerHasManageGuild: v.boolean(),
    options: commandOptions,
  },
  returns: v.union(
    v.object({ reply: v.string() }),
    v.object({ choices: v.array(v.object({ name: v.string(), value: v.string() })) }),
  ),
  handler: async (
    ctx,
    { command, invokerDiscordUserId, ...rest },
  ): Promise<{ reply: string } | { choices: Array<{ name: string; value: string }> }> => {
    const invoker: { userId: Id<"users"> } | null = await ctx.runQuery(internal.discordIntake.resolveDiscordInvoker, {
      discordUserId: invokerDiscordUserId,
    });
    if (command !== "autocomplete") {
      if (!invoker) return { reply: discordCommandReplies.notLinked(process.env.SITE_URL!) };
      return ctx.runMutation(internal.discordIntake.applyCommand, { ...invoker, command, ...rest });
    }
    if (!invoker) return { choices: [] };
    const query = rest.options.query ?? "";
    const communities: Array<{ slug: string; displayName: string }> = (await ctx.runQuery(
      internal.discordIntake.invokerIsSuperAdmin,
      invoker,
    ))
      ? (
          await ctx.runQuery(api.search.searchUniversal, {
            query,
            entityType: "profile",
            profileType: "community",
            limit: COMMAND_CHOICE_LIMIT,
          })
        ).map((row) => ({ slug: row.slug, displayName: row.title }))
      : await ctx.runQuery(internal.discordIntake.manageableCommunities, { ...invoker, query });
    return { choices: communities.map((row) => ({ name: row.displayName.slice(0, 100), value: row.slug })) };
  },
});

/** The site flow's gate: the flag, the signed-in staffer's `manage_integrations`, and their proved manager-level control of the guild. */
async function requireSiteConnect(ctx: QueryCtx | MutationCtx, communityProfileId: Id<"profiles">, guildId: string) {
  if (!discordIntakeEnabled()) throw new ConvexError({ code: "DISCORD_INTAKE_DISABLED" });
  if (!DISCORD_SNOWFLAKE.test(guildId)) throw new ConvexError({ code: "CONNECTOR_TARGET" });
  const { userId } = await requireActiveBrowserSessionSubject(ctx);
  await requireConnectorAuthority(ctx, communityProfileId, userId);
  await requireControlProof(ctx.db, userId, "discord_guild", guildId, "manager");
  return userId;
}

export const authorizeSiteConnect = internalQuery({
  args: { communityProfileId: v.id("profiles"), guildId: v.string() },
  returns: v.null(),
  handler: async (ctx, { communityProfileId, guildId }) => {
    await requireSiteConnect(ctx, communityProfileId, guildId);
    return null;
  },
});

async function discordJson<T>(path: string): Promise<T> {
  const response = await discordRequest({ method: "GET", path });
  if (!response.ok) throw new ConvexError({ code: `discord_${response.status}` });
  return (await response.json()) as T;
}

const botLacksAccess = (status: number) => status === 403 || status === 404;

/** What the Integrations page needs before it can list channels. Everything is empty while the flag is off. */
export const connectContext = query({
  args: { communityProfileId: v.id("profiles") },
  returns: v.object({
    enabled: v.boolean(),
    guilds: v.array(v.object({ guildId: v.string(), guildName: v.optional(v.string()) })),
    preselectedGuildId: v.union(v.string(), v.null()),
  }),
  handler: async (ctx, { communityProfileId }) => {
    if (!discordIntakeEnabled()) return { enabled: false, guilds: [], preselectedGuildId: null };
    const { userId } = await requireActiveBrowserSessionSubject(ctx);
    await requireConnectorAuthority(ctx, communityProfileId, userId);
    const guilds = (await manageableDiscordGuilds(ctx.db, userId, Date.now())).map(({ guildId, guildName }) => ({
      guildId,
      guildName,
    }));
    const links = (await getActiveProfileLinks(ctx.db, communityProfileId, "discord_guild"))
      .filter((link) => guilds.some((guild) => guild.guildId === link.assetExternalId))
      .sort((a, b) => Number(b.linkRole === "primary") - Number(a.linkRole === "primary"));
    return {
      enabled: true,
      guilds,
      preselectedGuildId: links[0]?.assetExternalId ?? (guilds.length === 1 ? guilds[0].guildId : null),
    };
  },
});

type ConnectableChannels =
  | { state: "bot_missing"; inviteUrl: string }
  | { state: "ready"; channels: ReturnType<typeof readableTextChannels> };

export const listConnectableChannels = action({
  args: { communityProfileId: v.id("profiles"), guildId: v.string() },
  handler: async (ctx, { communityProfileId, guildId }): Promise<ConnectableChannels> => {
    await ctx.runQuery(internal.discordIntake.authorizeSiteConnect, { communityProfileId, guildId });
    return await guildChannels(guildId);
  },
});

async function guildChannels(guildId: string): Promise<ConnectableChannels> {
    const { id: botUserId } = await discordJson<{ id: string }>("/users/@me");
    const member = await discordRequest({ method: "GET", path: `/guilds/${guildId}/members/${botUserId}` });
    if (botLacksAccess(member.status)) {
      const applicationId = process.env.DISCORD_APPLICATION_ID;
      if (!applicationId) throw new Error("DISCORD_APPLICATION_ID_MISSING");
      return { state: "bot_missing", inviteUrl: discordBotInviteUrl(applicationId, guildId) };
    }
    if (!member.ok) throw new ConvexError({ code: `discord_${member.status}` });
    const { roles: botRoleIds } = (await member.json()) as { roles: string[] };
    const [roles, channels] = await Promise.all([
      discordJson<Array<{ id: string; permissions: string }>>(`/guilds/${guildId}/roles`),
      discordJson<DiscordChannel[]>(`/guilds/${guildId}/channels`),
    ]);
    return { state: "ready", channels: readableTextChannels(channels, { guildId, botUserId, botRoleIds, roles }) };
}

const siteConnectArgs = {
  communityProfileId: v.id("profiles"),
  guildId: v.string(),
  guildName: v.string(),
  channelId: v.string(),
  channelName: v.string(),
  categoryName: v.optional(v.string()),
  mode: connectorMode,
};

export const connectProvenChannel = internalMutation({
  args: siteConnectArgs,
  returns: v.id("eventConnectors"),
  handler: async (ctx, args) => {
    const userId = await requireSiteConnect(ctx, args.communityProfileId, args.guildId);
    const guilds = await manageableDiscordGuilds(ctx.db, userId, Date.now());
    const guildName = guilds.find(row => row.guildId === args.guildId)?.guildName ?? args.guildId;
    return connectDiscordAnnouncements(ctx, { ...args, userId, guildName });
  },
});

/** Connects a channel after Discord itself places it in the proved guild, so a guild proof cannot claim another server's channel. */
export const connectChannel = action({
  args: siteConnectArgs,
  returns: v.id("eventConnectors"),
  handler: async (ctx, args): Promise<Id<"eventConnectors">> => {
    await ctx.runQuery(internal.discordIntake.authorizeSiteConnect, {
      communityProfileId: args.communityProfileId,
      guildId: args.guildId,
    });
    if (!DISCORD_SNOWFLAKE.test(args.channelId) ||
      args.guildName.length > TARGET_NAME_MAX || args.channelName.length > TARGET_NAME_MAX)
      throw new ConvexError({ code: "CONNECTOR_TARGET" });
    // Refresh Discord permissions and the channel path at save time. An open picker can be stale.
    const listing = await guildChannels(args.guildId);
    const channel = listing.state === "ready" && listing.channels.find(row => row.channelId === args.channelId);
    if (!channel || channel.name !== args.channelName || channel.categoryName !== args.categoryName)
      throw new ConvexError({ code: "CONNECTOR_TARGET" });
    return ctx.runMutation(internal.discordIntake.connectProvenChannel, {
      ...args, channelName: channel.name, categoryName: channel.categoryName,
    });
  },
});
