import { api, internal } from "../../convex/_generated/api";
import { connectorFixture } from "./_eventConnectorFixture";
import type { Id } from "../../convex/_generated/dataModel";

export async function displayFixture() {
  const f = await connectorFixture({ flag: false });
  const { t, communityProfileId } = f;
  const { eventId, slotId, laterId } = await t.run(async ({ db }) => {
    const now = Date.now();
    const base = {
      communityProfileId, sourceType: "community" as const, sourceLabel: "Local schedule",
      publicationState: "published" as const, eventStatus: "scheduled" as const,
      timezone: "UTC", createdAt: now, updatedAt: now,
    };
    const eventId = await db.insert("events", { ...base, slug: "firstnight", title: "First Night",
      sortTitle: "first night", startAt: now - 60000, sortAt: now - 60000, endAt: now + 7200000 });
    const laterId = await db.insert("events", { ...base, slug: "dawn", title: "Dawn", sortTitle: "dawn",
      startAt: now + 86400000, sortAt: now + 86400000, endAt: now + 90000000 });
    const set = { eventId, roleLabel: "DJ", sourceType: "community" as const, sourceLabel: "Private source",
      confidence: 1, startAt: now, updatedAt: now, notes: "Internal cue" };
    const slotId = await db.insert("eventSlots", { ...set, reviewState: "confirmed", position: 0,
      displayLabel: "Violet b2b Cyan", performers: [{ label: "Violet" }, { label: "Cyan" }] });
    await db.insert("eventSlots", { ...set, reviewState: "draft", displayLabel: "Hidden", position: 1 });
    await db.insert("eventSlots", { ...set, reviewState: "confirmed", position: 2,
      displayLabel: "Amber", startAt: now + 3600000 });
    return { eventId, slotId, laterId };
  });
  const binding = { display: "orbit-spawn", name: "Orbit", code: "CLUB1", slot: 1, communityProfileId, expectedCommunitySlug: "club",
    enabled: true, mirrorApproved: true, initialLineups: true, initialPages: true };
  const approve = (expectedVersion = 0, grants: {artworkId: Id<"eventPosterArtwork">; width: number; height: number; sha256: string}[] = []) =>
    t.mutation(internal.worldDisplays.configure, { ...binding, grants, expectedVersion });
  const addPoster = (id: Id<"events">, sha256: string, width: number, height: number) => t.run(async ({ db }) => {
    const actorUserId = f.users.owner;
    const now = Date.now();
    const draftId = await db.insert("eventIntakeDrafts", {actorUserId,version:1,fields:{title:"Night"},provenance:[],createdAt:now,updatedAt:now,expiresAt:now+86400000});
    const sourceId = await db.insert("eventPosterSources", {
      actorUserId, draftId, purpose: "event_poster", contentType: "image/webp", byteLength: 1024, sha256, reservedBytes: 0,
      state: "ready", uploadedAt: now, expiresAt: now+86400000, uploadExpiresAt: now+300000, lastActivityAt: now,
    });
    const artworkId = await db.insert("eventPosterArtwork", {
      actorUserId, draftId, sourceId, storageKey: "fixture-only", state: "published", createdAt: now,
      expiresAt: now+86400000, eventId: id, sha256, byteLength: 1024,
    });
    await db.patch(id, { posterImageUrl: `/api/v0/events/${id}/artwork/${artworkId}` });
    return { artworkId, sha256, width, height };
  });
  const read = (mirror = false) => t.query(api.worldDisplays.publicChannel, { display: binding.display, slot: 1, mirror });
  const edit = (user = "owner") => f.as(user).query(api.worldDisplays.forCommunity, { communityProfileId });
  return { ...f, eventId, laterId, slotId, binding, approve, addPoster, read, edit };
}
