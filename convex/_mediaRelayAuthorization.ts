import { supportsNowPlayingArtwork } from "../packages/media-relay/src/artwork-policy";
import { getPublicProfileMediaKit } from "./_profileAssets";
import type { Doc } from "./_generated/dataModel";
import type { DatabaseReader } from "./_generated/server";
import { getPublicEventBySlug, type PublicEvent } from "./_eventPublic";
import { inferLineupEnds, joinLineupSlot } from "../packages/api-contracts/src/lineup-timing";
import { isInScheduledWatchWindow } from "./_eventRuntime";
import { canReadProfile } from "./_profilePermissions";
import { publicProfileOutboundLinks } from "./_profilePublic";
import { parseVrcdnStreamLinks } from "./_vrcdnLinks";
import type { DjMetadata, PublicContext } from "../packages/media-relay/src";

/** Source and publication policy only; live metadata and calendar continuation are independent. */
function revision(parts: unknown[]): number {
  let hash = 2166136261;
  for (const char of JSON.stringify(parts)) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0;
  return hash;
}
function metadata(displayName: string): DjMetadata {
  return { displayName, artworkAssetId: null, artworkRevision: null };
}
async function profileMetadata(
  db: DatabaseReader,
  profile: Doc<"profiles">,
  surface: "profile_page" | "discovery",
): Promise<DjMetadata> {
  const kit = await getPublicProfileMediaKit(db, profile, { surface });
  const image = kit.compactDisplay === "logo" ? kit.primaryLogo : kit.profileImage;
  // The derivative route always authorizes selection on profile_page. Never
  // substitute a less-public image when discovery selected something else.
  const routeKit =
    surface === "profile_page" ? kit : await getPublicProfileMediaKit(db, profile, { surface: "profile_page" });
  const routeImage = routeKit.compactDisplay === "logo" ? routeKit.primaryLogo : routeKit.profileImage;
  const candidate = image && image.assetId === routeImage?.assetId ? await db.get(image.assetId) : null;
  const asset = candidate && supportsNowPlayingArtwork(candidate) ? candidate : null;
  return {
    displayName: profile.displayName,
    artworkAssetId: asset?._id ?? null,
    artworkRevision: asset ? String(Math.floor(asset.updatedAt)) : null,
  };
}
type EventContext = Extract<PublicContext, { kind: "event" }>;
function matchesStream(url: string, streamId: string) {
  const parsed = parseVrcdnStreamLinks(url);
  return (
    parsed?.streamId === streamId &&
    (parsed.directVideoUrl === undefined ||
      parsed.directVideoUrl === `https://stream.vrcdn.live/live/${streamId}.live.mp4`)
  );
}
async function authorizeProfile(
  db: DatabaseReader,
  context: Extract<PublicContext, { kind: "profile" }>,
  streamId: string,
) {
  const id = db.normalizeId("profiles", context.profileId);
  const profile = id === null ? null : await db.get(id);
  if (!profile || !canReadProfile("public", profile) || context.linkId !== streamId) return null;
  const link = publicProfileOutboundLinks(profile, "profile_page").find((link) => matchesStream(link.url, streamId));
  if (!link) return null;
  return {
    contextRevision: revision([
      context.kind,
      context.profileId,
      context.linkId,
      streamId,
      profile.publicationState,
      profile.publicSurfacingState,
      profile.fieldVisibility?.outboundLinks ?? "public",
    ]),
    metadata: await profileMetadata(db, profile, "profile_page"),
  };
}
function isActiveSlot(projected: PublicEvent, playbackKey: string, now: number) {
  const joined = joinLineupSlot(projected.slots, now);
  const active = inferLineupEnds(projected.slots).filter(
    (row) =>
      Number.isFinite(row.startAt) &&
      row.startAt <= now &&
      (row.endAt === undefined || (Number.isFinite(row.endAt) && row.endAt > row.startAt && now < row.endAt)),
  );
  // An explicit source selection can recover an authored overlap, never a gap or future row.
  return joined
    ? joined.playbackKey === playbackKey
    : active.length >= 2 && active.some((row) => row.playbackKey === playbackKey);
}
async function authorizeSequence(
  db: DatabaseReader,
  projected: PublicEvent,
  context: EventContext,
  streamId: string,
  now: number,
  continuing: boolean,
) {
  const slot = projected.slots.find((slot) => slot.playbackKey === context.selectedSourceId);
  if (slot?.stream?.streamId !== streamId || !slot.performer) return null;
  if (!continuing && !isActiveSlot(projected, slot.playbackKey, now)) return null;
  const slotId = db.normalizeId("eventSlots", slot.playbackKey);
  const storedSlot = slotId ? await db.get(slotId) : null;
  const performer = storedSlot?.personProfileId ? await db.get(storedSlot.personProfileId) : null;
  if (!performer) return null;
  return {
    contextRevision: revision([
      context.kind,
      context.eventId,
      context.selectedSourceId,
      streamId,
      projected.watchMode,
      performer._id,
    ]),
    metadata: await profileMetadata(db, performer, "discovery"),
  };
}
function authorizeDirect(projected: PublicEvent, context: EventContext, streamId: string) {
  if (!projected.watchSurfaceEnabled) return null;
  if (
    context.selectedSourceId !== streamId ||
    !projected.mediaLinks.some((link) => {
      if (!["watch", "stream", "vrcdn"].includes(link.type)) return false;
      return matchesStream(link.url, streamId);
    })
  )
    return null;
  return {
    contextRevision: revision([context.kind, context.eventId, context.selectedSourceId, streamId, projected.watchMode]),
    metadata: metadata(projected.title),
  };
}
export async function authorizeRelayContext(
  db: DatabaseReader,
  context: PublicContext,
  streamId: string,
  now: number,
  continuing: boolean,
) {
  if (context.kind === "profile") return authorizeProfile(db, context, streamId);
  const id = db.normalizeId("events", context.eventId);
  const event = id === null ? null : await db.get(id);
  const projected = await getPublicEventBySlug(db, event);
  if (
    !projected ||
    projected.status === "cancelled" ||
    projected.scheduleKind === "date_only" ||
    projected.startAt === undefined
  )
    return null;
  if (!continuing && !isInScheduledWatchWindow({ ...projected, startAt: projected.startAt, now })) return null;
  if (isRelaySequence(projected)) return authorizeSequence(db, projected, context, streamId, now, continuing);
  return authorizeDirect(projected, context, streamId);
}

/** Same explicit-versus-automatic sequence choice as the public event viewer. */
export function isRelaySequence(event: PublicEvent) {
  return event.watchSurfaceEnabled
    ? event.watchMode === "performer_sequence"
    : event.slots.some((slot) => slot.stream && slot.playbackKey && Number.isFinite(slot.startAt));
}
