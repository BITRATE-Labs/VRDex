import { paginationOptsValidator } from "convex/server";
import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, mutation, query, type DatabaseReader, type QueryCtx } from "./_generated/server";
import { requireClubPermission, resolveBrowserClubAuthority } from "./_clubAccess";
import { getPublishedCommunity } from "./_eventPublic";
import { dateOnlyEventsEnabled } from "./_eventSchedule";

type Channel = Doc<"worldDisplayConnections">;
type Poster = Doc<"worldDisplayPosters">;
const writeWindow = 5 * 60_000;
export const reservationWindow = 3_600_000;
const draftWindow = 24 * 60 * 60_000;

export async function manager(ctx: QueryCtx, communityProfileId: Id<"profiles">) {
  const { actor, adminModeActivationId } = await resolveBrowserClubAuthority(ctx, communityProfileId);
  try {
    requireClubPermission(actor, "manage_integrations");
  } catch {
    throw new ConvexError("Display access denied");
  }
  if (!actor.subject) throw new ConvexError("Display access denied");
  return { subject: actor.subject, adminModeActivationId };
}

async function editable(ctx: QueryCtx, id: Channel["_id"]) {
  const channel = await ctx.db.get(id);
  if (!channel?.enabled) throw new ConvexError("Display access denied");
  const actor = await manager(ctx, channel.communityProfileId);
  if (!(await getPublishedCommunity(ctx.db, channel))) throw new ConvexError("Display access denied");
  return { channel, actor };
}

function eligibleRemotePoster(url: string) {
  try {
    const remote = new URL(url);
    if (!remote.username && !remote.password && !remote.pathname.includes("/api/")) return true;
  } catch {
    /* Ineligible remote poster. */
  }
  return false;
}
async function nativeArtwork(db: DatabaseReader, event: Doc<"events">, url: string) {
  const prefix = `/api/v0/events/${event._id}/artwork/`;
  const id = url.startsWith(prefix) && db.normalizeId("eventPosterArtwork", url.slice(prefix.length));
  const art = id && (await db.get(id));
  return art && art.eventId === event._id && art.state === "published" && art.sha256 && art.storageKey
    ? { artworkId: art._id, hash: art.sha256 }
    : null;
}
// Only eligible, currently displayed sources can be selected. A cloud object,
// draft, historical revision or URL suggested by a client isn't an authority.
async function source(db: DatabaseReader, channel: Channel, event: Doc<"events"> | null) {
  if (
    !event?.slug ||
    event.communityProfileId !== channel.communityProfileId ||
    event.publicationState !== "published" ||
    event.eventStatus !== "scheduled" ||
    event.moderationRemovedAt !== undefined ||
    !event.posterImageUrl ||
    (event.scheduleKind === "date_only" ? !dateOnlyEventsEnabled() || !event.eventDate : event.startAt === undefined)
  )
    return null;
  const url = event.posterImageUrl;
  const common = { eventId: event._id, title: event.title, url };
  if (/^https:\/\//i.test(url)) {
    return eligibleRemotePoster(url) ? { ...common, artworkId: null, hash: null } : null;
  }
  const artwork = await nativeArtwork(db, event, url);
  return artwork ? { ...common, ...artwork } : null;
}

export const events = query({
  args: { channelId: v.id("worldDisplayConnections"), paginationOpts: paginationOptsValidator },
  handler: async (ctx, { channelId, paginationOpts }) => {
    const { channel } = await editable(ctx, channelId);
    const index = dateOnlyEventsEnabled()
      ? "by_communityProfileId_publicationState_eventStatus_sortAt"
      : "by_communityProfileId_publicationState_eventStatus_startAt";
    const result = await ctx.db
      .query("events")
      .withIndex(index, (q) =>
        q
          .eq("communityProfileId", channel.communityProfileId)
          .eq("publicationState", "published")
          .eq("eventStatus", "scheduled"),
      )
      .order("desc")
      .paginate({ ...paginationOpts, numItems: Math.min(paginationOpts.numItems, 24) });
    const choices = await Promise.all(result.page.map((event) => source(ctx.db, channel, event)));
    return { ...result, page: choices.flatMap((p) => (p ? [{ id: p.eventId, title: p.title, url: p.url }] : [])) };
  },
});

async function currentSource(db: DatabaseReader, channel: Channel, poster: Poster) {
  if (!poster.eventId) return { title: "Upload" };
  const current = await source(db, channel, await db.get(poster.eventId));
  return current && current.url === poster.sourceUrl && current.hash === (poster.nativeHash ?? null)
    ? { title: current.title }
    : null;
}

// A saved print can be rearranged by any current manager. Unpublished
// selections are private to their creator and never enter a channel read.
export async function selectedPoster(db: DatabaseReader, channel: Channel, id: Poster["_id"], subject?: string) {
  const poster = await db.get(id);
  if (!poster?.image || poster.channelId !== channel._id) return null;
  if (
    poster.state === "selected"
      ? !channel.prints.includes(id)
      : poster.state !== "ready" || poster.subject !== subject || (poster.cleanupAt ?? 0) <= Date.now()
  )
    return null;
  const origin = await currentSource(db, channel, poster);
  return origin ? { ...poster.image, ...origin, artworkId: id, eventId: null } : null;
}

export const reserve = mutation({
  args: {
    channelId: v.id("worldDisplayConnections"),
    expectedVersion: v.number(),
    event: v.optional(v.object({ id: v.id("events"), url: v.string() })),
  },
  handler: async (ctx, { channelId, expectedVersion, event }) => {
    const { channel, actor } = await editable(ctx, channelId);
    if (channel.version !== expectedVersion) throw new ConvexError("Display changed");
    const recent = await ctx.db
      .query("worldDisplayPosters")
      .withIndex("by_channel", (q) => q.eq("channelId", channelId).gte("_creationTime", Date.now() - reservationWindow))
      .take(52);
    if (recent.length >= 52) throw new ConvexError("Poster upload limit");
    const selected = event && (await source(ctx.db, channel, await ctx.db.get(event.id)));
    if (event && (!selected || selected.url !== event.url)) throw new ConvexError("Unavailable poster");
    const writeUntil = Date.now() + writeWindow;
    const posterId = await ctx.db.insert("worldDisplayPosters", {
      channelId,
      subject: actor.subject.tokenIdentifier,
      state: "pending",
      cleanupAt: Date.now() + reservationWindow,
      ...(selected
        ? { eventId: selected.eventId, sourceUrl: selected.url, nativeHash: selected.hash ?? undefined }
        : {}),
    });
    return { posterId, source: selected ?? null, writeUntil };
  },
});

// Only the website's image processor can attest to the bytes in private storage.
export const complete = internalMutation({
  args: { posterId: v.id("worldDisplayPosters"), sha256: v.string(), width: v.number(), height: v.number() },
  handler: async ({ db }, { posterId, ...image }) => {
    const poster = await db.get(posterId);
    if (
      !poster ||
      poster.state !== "pending" ||
      poster._creationTime + writeWindow <= Date.now() ||
      !/^[a-f0-9]{64}$/.test(image.sha256) ||
      ![image.width, image.height].every((n) => Number.isInteger(n) && n >= 1 && n <= 1536)
    )
      throw new Error("Invalid poster");
    const channel = await db.get(poster.channelId);
    if (!channel?.enabled || !(await getPublishedCommunity(db, channel)) || !(await currentSource(db, channel, poster)))
      return false;
    await db.patch(posterId, { state: "ready", image, cleanupAt: Date.now() + draftWindow });
    return true;
  },
});

export const preview = query({
  args: { posterId: v.id("worldDisplayPosters") },
  handler: async (ctx, { posterId }) => {
    const poster = await ctx.db.get(posterId);
    if (!poster) return null;
    const { channel, actor } = await editable(ctx, poster.channelId);
    const asset = await selectedPoster(ctx.db, channel, posterId, actor.subject.tokenIdentifier);
    return asset ? { sha256: asset.sha256 } : null;
  },
});

// Retired IDs are never reused. A retry can only delete that same derivative.
export const claimExpired = internalMutation({
  args: {},
  handler: async ({ db }) => {
    const now = Date.now();
    const rows = await db
      .query("worldDisplayPosters")
      .withIndex("by_cleanup", (q) => q.gt("cleanupAt", 0).lte("cleanupAt", now))
      .take(24);
    const expired = rows.filter((row) => row.state !== "selected");
    for (const row of expired) await db.patch(row._id, { state: "retired", cleanupAt: now + writeWindow });
    return expired.map((row) => row._id);
  },
});

export const confirmDeletion = internalMutation({
  args: { posterIds: v.array(v.id("worldDisplayPosters")) },
  handler: async ({ db }, { posterIds }) => {
    for (const id of posterIds) if ((await db.get(id))?.state === "retired") await db.delete(id);
  },
});
