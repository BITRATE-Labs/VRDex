import { ConvexError, type Infer, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { DatabaseReader, MutationCtx, QueryCtx } from "./_generated/server";
import { candidatePatch } from "../apps/web/src/lib/event-intake-source";
import { evidenceKey } from "./_eventCandidateApply";
import { publicInventoryRoute } from "./_eventInventory";
import { eventPathForSlugs } from "./_eventPaths";
import { connectorsEnabled, DISCORD_ID, requireConnectorAuthority } from "./_eventConnectors";
import { DISCORD_BOT_PERMISSIONS } from "./_discordRest";
import { getActiveProfileLinks, linkProfileToAsset } from "./_externalControl";
import { getLinkedProviderAccount } from "./accounts";
import { EVENT_POSTER_MAX_BYTES, EventPosterDeclarationSchema, type EventIntakeCandidate } from "../packages/api-contracts/src/event-intake";

export { isDiscordCdnUrl } from "../packages/api-contracts/src/event-intake";

export const DISCORD_SNOWFLAKE = DISCORD_ID;

export function pausedByDailyCap(connector: Doc<"eventConnectors">) {
  return connector.kind === "discord_announcements" && connector.direction === "import" &&
    connector.state === "paused" && connector.lastError === "binding_cap";
}

// An old connection may have been disabled and resumed. Limit its first recovery
// to one day and never reach behind a possible change in consent.
const INITIAL_HISTORY_MS = 24 * 60 * 60_000;
export const importFrom = (connector: Doc<"eventConnectors">, now = Date.now()) =>
  connector.discordImportFrom ?? Math.max(connector.createdAt, connector.updatedAt, now - INITIAL_HISTORY_MS);

type AnnouncementChange = Partial<Pick<Doc<"eventConnectors">, "direction" | "state" | "authorityUserId" | "mode">>;

function restartsImport(connector: Doc<"eventConnectors">, change: AnnouncementChange) {
  if (connector.direction === "off" && change.direction === "import") return true;
  if (change.authorityUserId !== undefined && change.authorityUserId !== connector.authorityUserId) return true;
  return change.state === "active" && connector.state !== "active" && !pausedByDailyCap(connector);
}

/** Apply the same activation and review boundaries on the website and in Discord. */
export function announcementBoundaries(
  connector: Doc<"eventConnectors">,
  change: AnnouncementChange,
  now: number,
) {
  const restart = restartsImport(connector, change);
  const automatic = (change.mode ?? connector.mode) === "autopublish";
  const newWindow = restart || connector.discordImportFrom === undefined || connector.mode === "hold";
  return {
    discordImportFrom: restart ? now : importFrom(connector, now),
    ...(restart ? { discordReadThrough: undefined } : {}),
    ...(automatic && newWindow ? { discordAutopublishFrom: now } : {}),
  };
}

/** Freeze both boundaries before a history page, live relay or pending claim can use them. */
export async function initializeAnnouncementHistory(ctx: MutationCtx, connector: Doc<"eventConnectors">) {
  if (connector.discordImportFrom !== undefined) return connector;
  const boundaries = announcementBoundaries(connector, {}, Date.now());
  await ctx.db.patch(connector._id, boundaries);
  return { ...connector, ...boundaries };
}

export const messageUrl = (message: Doc<"discordIntakeMessages">) => `https://discord.com/channels/${message.guildId}/${message.channelId}/${message.messageId}`;
export const messageRow = (db: DatabaseReader, connectorId: Id<"eventConnectors">, messageId: string) =>
  db.query("discordIntakeMessages").withIndex("by_connectorId_messageId", q => q.eq("connectorId", connectorId).eq("messageId", messageId)).unique();

export const TARGET_NAME_MAX = 100;

/** Types a connector can read: text (0) and announcement (5). */
export const isConnectableChannelType = (type: number) => type === 0 || type === 5;

export const discordIntakeEnabled = () => process.env.VRDEX_DISCORD_INTAKE_ENABLED === "true";

export const discordAttachmentValidator = v.object({ url: v.string(), contentType: v.string(), byteLength: v.number() });

/** The gateway relay's message payload. A delete carries only what the gateway still has, so every field but `messageId` is optional; `recordMessage` requires the rest for create and update. */
export const discordMessagePayloadValidator = v.object({
  messageId: v.string(),
  authorId: v.optional(v.string()),
  authorDisplayName: v.optional(v.string()),
  isBot: v.optional(v.boolean()),
  content: v.optional(v.string()),
  createdAt: v.optional(v.number()),
  editedAt: v.optional(v.number()),
  attachments: v.optional(v.array(discordAttachmentValidator)),
});

export const clampQuietWindowSeconds = (seconds: number) => Math.min(600, Math.max(30, seconds));

/** Default 120 s, clamped to 30..600 s. */
export function quietWindowMs(connector: Doc<"eventConnectors">): number {
  return clampQuietWindowSeconds(connector.quietWindowSeconds ?? 120) * 1000;
}

export function retryAfterDailyCap(connector: Doc<"eventConnectors">, now: number) {
  const pausedAt = connector.state === "paused" ? connector.updatedAt : now;
  const reset = new Date(pausedAt).setUTCHours(24, 0, 0, 0);
  return Math.max(now, reset) + quietWindowMs(connector);
}

/** The VRDex user behind a Discord ID, only when exactly one user completed verification of it and it is still their current Discord identity. */
export async function resolveDiscordUserId(ctx: QueryCtx | MutationCtx, discordUserId: string): Promise<Id<"users"> | null> {
  const watermarks = await ctx.db.query("discordVerificationWatermarks").withIndex("by_discordUserId", q => q.eq("discordUserId", discordUserId)).collect();
  const users = [...new Set(watermarks.filter(row => row.appliedAt !== undefined || row.appliedGeneration > 0).map(row => row.userId))];
  if (users.length !== 1) return null;
  return (await getLinkedProviderAccount(ctx, users[0], "discord"))?.providerAccountId === discordUserId ? users[0] : null;
}

export const importStatus = v.object({
  label: v.string(),
  at: v.number(),
  href: v.optional(v.string()),
});

async function reviewStatus(
  db: DatabaseReader, connector: Doc<"eventConnectors">, viewer: Id<"users">,
  draftId: Id<"eventIntakeDrafts">, at: number,
) {
  const draft = await db.get(draftId);
  if (!draft || draft.connectorId !== connector._id || draft.expiresAt <= Date.now() ||
      draft.publishedReceiptId || draft.resolvedAt || draft.dismissedAt) return { label: "Closed", at };
  const href = draft.actorUserId === viewer && connector.authorityUserId === viewer
    ? `/events/new?draft=${draft._id}` : undefined;
  return { label: "In review", at, href };
}

async function publishedEventLink(db: DatabaseReader, connector: Doc<"eventConnectors">, eventId: Id<"events">) {
  const event = await db.get(eventId);
  const community = await db.get(connector.communityProfileId);
  return community && event?.communityProfileId === connector.communityProfileId &&
    publicInventoryRoute(event, community) ? eventPathForSlugs(community.slug, event.slug!) : undefined;
}

const runLabels = { pending: "Queued", running: "Reading", failed: "Failed" };

/** Only staff may receive this projection. Keep raw reasons, author IDs and source text out of it. */
export async function latestAnnouncementImport(
  db: DatabaseReader,
  connector: Doc<"eventConnectors">,
  viewer: Id<"users">,
): Promise<Infer<typeof importStatus> | undefined> {
  if (connector.kind !== "discord_announcements") return;
  const run = await db.query("discordIntakeRuns")
    .withIndex("by_connectorId_createdAt", q => q.eq("connectorId", connector._id).gte("createdAt", importFrom(connector)))
    .order("desc").first();
  if (!run) return;
  const at = run.finishedAt ?? run.startedAt ?? run.createdAt;
  if (run.state !== "done") return { label: runLabels[run.state], at };
  if (run.decision?.kind === "not_event") return { label: "No event", at };
  if ((run.reason === "draft" || run.reason === "conflict") && run.draftId) {
    return reviewStatus(db, connector, viewer, run.draftId, at);
  }
  if ((run.reason === "published" || run.reason === "updated") && run.eventId) {
    const href = await publishedEventLink(db, connector, run.eventId);
    return { label: run.reason === "published" ? "Published" : "Updated", at, href };
  }
  return { label: "Skipped", at };
}

/** Every announcements connector on a channel that is not removed. */
export async function liveChannelConnectors(db: DatabaseReader, channelId: string) {
  const rows = await db.query("eventConnectors").withIndex("by_kind_target_channelId", q => q.eq("kind", "discord_announcements").eq("target.channelId", channelId)).collect();
  return rows.filter(row => row.state !== "removed");
}

type AnnouncementConnection = {
  userId: Id<"users">; communityProfileId: Id<"profiles">; guildId: string; guildName: string; channelId: string; channelName: string;
  mode: "hold" | "autopublish"; quietWindowSeconds?: number; categoryName?: string;
};

async function availableAnnouncementChannel(ctx: MutationCtx, args: AnnouncementConnection) {
  const { userId, communityProfileId, guildId, guildName, channelId, channelName } = args;
  if (!connectorsEnabled()) throw new ConvexError({ code: "CONNECTORS_DISABLED" });
  if (!DISCORD_SNOWFLAKE.test(guildId) || !DISCORD_SNOWFLAKE.test(channelId) ||
      guildName.length > TARGET_NAME_MAX || channelName.length > TARGET_NAME_MAX ||
      (args.categoryName?.length ?? 0) > TARGET_NAME_MAX) throw new ConvexError({ code: "CONNECTOR_TARGET" });
  // An owner or super admin passes the authority check on any profile, so the type is checked separately.
  if ((await ctx.db.get(communityProfileId))?.profileType !== "community") throw new ConvexError({ code: "CONNECTOR_FORBIDDEN" });
  await requireConnectorAuthority(ctx, communityProfileId, userId);
  const existing = await liveChannelConnectors(ctx.db, channelId);
  if (existing.some(row => row.communityProfileId !== communityProfileId)) throw new ConvexError({ code: "CHANNEL_TAKEN" });
  return existing[0];
}

/** Connects a channel for the slash command and the site flow, which each prove guild control first. A channel belongs to one community. */
export async function connectDiscordAnnouncements(ctx: MutationCtx, args: AnnouncementConnection): Promise<Id<"eventConnectors">> {
  const { userId, communityProfileId, guildId, guildName, channelId, channelName, mode, quietWindowSeconds } = args;
  const prior = await availableAnnouncementChannel(ctx, args);
  const now = Date.now();
  const target = { guildId, guildName, channelId, channelName, categoryName: args.categoryName };
  const shared = { target, mode, direction: "import" as const, authorityUserId: userId, state: "active" as const, updatedAt: now };
  // Reconnecting resumes: the connector leaves any pause under the reconnecting user's authority.
  let connectorId: Id<"eventConnectors">;
  if (prior) {
    connectorId = prior._id;
    await ctx.db.patch(prior._id, {
      ...shared, lastError: undefined,
      ...announcementBoundaries(prior, shared, now),
      ...(quietWindowSeconds === undefined ? {} : { quietWindowSeconds }),
    });
  } else {
    connectorId = await ctx.db.insert("eventConnectors", {
      ...shared, communityProfileId, kind: "discord_announcements",
      quietWindowSeconds: quietWindowSeconds ?? 120, discordImportFrom: now, createdAt: now,
      discordAutopublishFrom: mode === "autopublish" ? now : undefined,
    });
  }
  const links = await getActiveProfileLinks(ctx.db, communityProfileId, "discord_guild");
  if (!links.some(link => link.assetExternalId === guildId)) {
    // A directory reference: connecting a channel says nothing about who runs the server, so ownership claims must not read it as corroboration.
    await linkProfileToAsset(ctx, { profileId: communityProfileId, assetType: "discord_guild", assetExternalId: guildId, linkRole: "secondary", linkedByUserId: userId, provenance: "directory_reference", now });
  }
  return connectorId;
}

export type DiscordChannel = {
  id: string; name: string; type: number; position?: number;
  parent_id?: string | null;
  guild_id?: string;
  permission_overwrites?: Array<{ id: string; type: number; allow: string; deny: string }>;
};

const ADMINISTRATOR = 8n;
const VIEW_AND_READ_HISTORY = 66_560n;

// Discord's documented order: base, then @everyone overwrite, then role overwrites together, then the member overwrite.
function botCanRead(channel: DiscordChannel, access: { guildId: string; botUserId: string; botRoleIds: string[]; roles: Array<{ id: string; permissions: string }> }) {
  const { guildId, botUserId, botRoleIds, roles } = access;
  let permissions = BigInt(roles.find(role => role.id === guildId)?.permissions ?? "0");
  for (const role of roles) if (botRoleIds.includes(role.id)) permissions |= BigInt(role.permissions);
  if (permissions & ADMINISTRATOR) return true;
  const overwrites = channel.permission_overwrites ?? [];
  const everyone = overwrites.find(row => row.id === guildId);
  if (everyone) permissions = (permissions & ~BigInt(everyone.deny)) | BigInt(everyone.allow);
  let allow = 0n, deny = 0n;
  for (const row of overwrites) if (row.type === 0 && botRoleIds.includes(row.id)) { allow |= BigInt(row.allow); deny |= BigInt(row.deny); }
  permissions = (permissions & ~deny) | allow;
  const member = overwrites.find(row => row.type === 1 && row.id === botUserId);
  if (member) permissions = (permissions & ~BigInt(member.deny)) | BigInt(member.allow);
  return (permissions & VIEW_AND_READ_HISTORY) === VIEW_AND_READ_HISTORY;
}

/** The text and announcement channels the bot can view and read history in, in Discord's order. */
export function readableTextChannels(channels: DiscordChannel[], access: Parameters<typeof botCanRead>[1]) {
  const inGuild = channels.filter(row => row.guild_id === undefined || row.guild_id === access.guildId);
  const categories = new Map(inGuild.filter(row => row.type === 4).map(row => [row.id, row.name]));
  return inGuild.filter(channel => isConnectableChannelType(channel.type) && botCanRead(channel, access))
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
    .map(({ id, name, parent_id }) => {
      const categoryName = parent_id && categories.get(parent_id);
      return { channelId: id, name, ...(categoryName ? { categoryName } : {}) };
    });
}

export function discordBotInviteUrl(applicationId: string, guildId: string): string {
  const query = new URLSearchParams({ client_id: applicationId, scope: "bot applications.commands", permissions: String(DISCORD_BOT_PERMISSIONS), guild_id: guildId, disable_guild_select: "true" });
  return `https://discord.com/oauth2/authorize?${query}`;
}

const SOURCE_TEXT_MAX = 12_000;
const POSTER_TYPES: readonly string[] = EventPosterDeclarationSchema.shape.contentType.options;
export const hasAnnouncementContent = (
  post: Pick<Doc<"discordIntakeMessages">, "content" | "attachments" | "deletedAt">,
) => post.deletedAt === undefined && (post.content.trim().length > 0 || post.attachments.length > 0);
const live = (messages: Doc<"discordIntakeMessages">[]) => messages.filter(message => message.deletedAt === undefined);

export function messageReferenceInstant(message: Pick<Doc<"discordIntakeMessages">, "createdAt" | "editedAt">) {
  return new Date(message.createdAt).toISOString();
}
const postLine = (message: Doc<"discordIntakeMessages">) => {
  const edited = new Date(message.editedAt ?? NaN);
  return `${message.authorDisplayName} (created ${messageReferenceInstant(message)}${Number.isFinite(edited.getTime()) ? `; edited ${edited.toISOString()} (change metadata only)` : ""}): ${message.content}`;
};

/** The draft keeps the newest posts. The model drops earlier context before any triggers.
 * Keep the IDs alongside the text so a post omitted from both can't invalidate the claim. */
export function buildSourceText(messages: Doc<"discordIntakeMessages">[], triggerMessageIds: string[]) {
  const draft = live(messages).sort((a, b) => a.createdAt - b.createdAt)
    .map(row => ({ id: row.messageId, text: postLine(row) }));
  const triggers = draft.filter(row => triggerMessageIds.includes(row.id)).map(row => `[message ${row.id}] ${row.text}`);
  const context = draft.filter(row => !triggerMessageIds.includes(row.id));
  const renderDraft = () => draft.map(row => row.text).join("\n\n");
  while (draft.length > 1 && renderDraft().length > SOURCE_TEXT_MAX) draft.shift();
  const render = () => [
    ...(triggers.length ? [["New or changed posts:", ...triggers].join("\n")] : []),
    ...(context.length ? [["Earlier posts, for context only:", ...context.map(row => row.text)].join("\n")] : []),
  ].join("\n\n");
  while (context.length && render().length > SOURCE_TEXT_MAX) context.shift();
  while (triggers.length > 1 && render().length > SOURCE_TEXT_MAX) triggers.shift();
  return {
    sourceText: renderDraft().slice(0, SOURCE_TEXT_MAX),
    modelText: render().slice(0, SOURCE_TEXT_MAX),
    sourceIds: new Set([...draft, ...context].map(row => row.id)),
  };
}

/** At most three poster-eligible attachments of live messages: the run's own posts first, then context, each largest first. */
export function pickPosterAttachments(triggers: Doc<"discordIntakeMessages">[], context: Doc<"discordIntakeMessages">[] = []): Array<{ url: string; contentType: string; byteLength: number }> {
  const eligible = (messages: Doc<"discordIntakeMessages">[]) => live(messages).flatMap(message => message.attachments)
    .filter(item => POSTER_TYPES.includes(item.contentType) && item.byteLength <= EVENT_POSTER_MAX_BYTES)
    .sort((a, b) => b.byteLength - a.byteLength);
  return [...eligible(triggers), ...eligible(context)].slice(0, 3);
}

const squash = (text: string) => text.toLowerCase().replace(/\s+/g, "");

/**
 * Downgrades explicit evidence a run must not act on: text whose excerpt is not in a live trigger post (a new post is the only
 * authority over a field), a field apply would write as empty (a patch would clear it), and any lineup entry when `guardLineup`
 * says the run never read the current lineup (a partial lineup would replace the whole one). An excerpt the model paraphrased
 * fails safe: the field stays out of the patch.
 */
export function sanitizeRunEvidence(candidate: EventIntakeCandidate, triggers: Doc<"discordIntakeMessages">[], guardLineup: boolean): EventIntakeCandidate {
  const posts = live(triggers).map(message => squash(message.content));
  const stated = ({ origin, excerpt }: EventIntakeCandidate["evidence"][number]) => {
    const needle = squash(excerpt ?? "");
    return origin !== "text" || (needle !== "" && posts.some(post => post.includes(needle)));
  };
  // Judged on what apply would write, which is not always the evidence path's own value. Time TBA is derived, so it always has one.
  const written: Record<string, unknown> = candidatePatch(candidate).tentative ?? {};
  const hasValue = (fieldPath: string) => {
    const key = evidenceKey(fieldPath), value = written[key];
    return key === "timeTba" || (value !== null && value !== undefined && !(Array.isArray(value) && value.length === 0));
  };
  return { ...candidate, evidence: candidate.evidence.map(entry =>
    entry.assessment === "explicit" && (!stated(entry) || !hasValue(entry.fieldPath) || (guardLineup && /^lineup(\.|$)/.test(entry.fieldPath)))
      ? { ...entry, assessment: "inferred" as const } : entry) };
}

/**
 * The sync link a run applies through. A Discord announcement's external ID is the first trigger message of the run that
 * created it; every source row stores the external ID it resolved to, so a run whose trigger messages already have source
 * rows reuses it however later runs regroup the posts.
 */
export async function findRunLink(db: DatabaseReader, connectorId: Id<"eventConnectors">, triggerMessageIds: string[]) {
  const sources = (await Promise.all(triggerMessageIds.map(messageId =>
    db.query("discordIntakeSources").withIndex("by_connectorId_messageId", q => q.eq("connectorId", connectorId).eq("messageId", messageId)).first())))
    .filter(row => row !== null);
  const externalId = sources[0]?.externalId ?? triggerMessageIds[0];
  const link = await db.query("eventSyncLinks").withIndex("by_connectorId_externalId", q => q.eq("connectorId", connectorId).eq("externalId", externalId)).unique();
  const priorEvents: Array<{ sourceMessageId: string; eventSlug: string }> = [];
  for (const row of sources) {
    const slug = row.eventId ? (await db.get(row.eventId))?.slug : undefined;
    if (slug) priorEvents.push({ sourceMessageId: row.messageId, eventSlug: slug });
  }
  const priorEventIds = [...new Set(sources.flatMap(row => row.eventId ? [row.eventId] : []))];
  return { externalId, link, priorEvents, priorEventIds, hasUnsourcedTrigger: sources.length < triggerMessageIds.length };
}
