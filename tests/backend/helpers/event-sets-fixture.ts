import { convexTest } from "convex-test";
import type { Doc, Id, TableNames } from "../../../convex/_generated/dataModel";
import * as generated from "../../../convex/_generated/api";
import * as profiles from "../../../convex/profiles";
import * as eventSets from "../../../convex/eventSets";
import * as eventSetRooms from "../../../convex/eventSetRooms";
import * as worldDisplays from "../../../convex/worldDisplays";
import * as eventCorrections from "../../../convex/eventCorrections";
import * as events from "../../../convex/events";
import schemaModule from "../../../convex/schema";
import { bindVrcdnTestAccount } from "../_eventOutputAccountFixture";
import { newClerkUserId, clerkTestIdentity } from "../_clerkTestIdentity";

const schema = (schemaModule as unknown as { default?: typeof schemaModule }).default ?? schemaModule;
const { api } = generated;
// Keep Convex imports under the same loader as the fixture in Playwright and Node.
const modules = {
  "../../../convex/_generated/api.ts": async () => generated,
  "../../../convex/profiles.ts": async () => profiles,
  "../../../convex/eventSets.ts": async () => eventSets,
  "../../../convex/eventSetRooms.ts": async () => eventSetRooms,
  "../../../convex/worldDisplays.ts": async () => worldDisplays,
  "../../../convex/eventCorrections.ts": async () => eventCorrections,
  "../../../convex/events.ts": async () => events,
};

export const slug = "night-shift";
export const nowPlaying = "https://example.test/public";
export const hiddenInput = "private_dj_feed";
export const ref = "event-media/vrcdn/test-output";

export async function fixture({ bindOutput = true, documentsRead }: { bindOutput?: boolean; documentsRead?: number } = {}) {
  const t = convexTest({ schema, modules, transactionLimits: documentsRead === undefined ? false : { documentsRead } });
  const now = Date.now();
  const keys = await t.run(async ({ db }) => {
    const artist = async (name: string, club = false) => {
      const subject = newClerkUserId();
      const userId = await db.insert("users", { clerkUserId: subject, name, email: name + "@example.test", emailVerificationTime: now });
      const id = await db.insert("profiles", {
        displayName: name, sortName: name, slug: name.toLowerCase(), aliases: [], tags: [],
        claimState: "claimed_verified", publicationState: "published", publicSurfacingState: "public",
        creationSource: "self", updatedAt: now,
        ...(club ? { profileType: "community" as const, community: { categoryTags: [] } } :
          { profileType: "person" as const, person: { roleTags: ["DJ"] } }),
      });
      const ownershipId = await db.insert("profileOwners", {
        profileId: id, userId, roleKey: "owner", state: "active", grantedAt: now, updatedAt: now,
      });
      return { id, userId, ownershipId, subject };
    };
    const club = await artist("Concert", true), noa = await artist("Noa"), ellis = await artist("Ellis"), solo = await artist("Solo");
    const eventId = await db.insert("events", {
      slug, title: "Night Shift", sortTitle: "night shift",
      startAt: now - 2_700_000, endAt: now + 2_700_000, communityProfileId: club.id, communityName: "Concert",
      sourceType: "manual", sourceLabel: "Fixture", eventStatus: "scheduled", publicationState: "published",
      updatedAt: now, publishedAt: now, watchSurfaceEnabled: true, watchMode: "event_stream",
    });
    const fields = { eventId, roleLabel: "DJ", sourceType: "manual" as const, sourceLabel: "Host",
      confidence: 1, reviewState: "confirmed" as const, updatedAt: now };
    const duoId = await db.insert("eventSlots", {
      ...fields, clientKey: "duo", position: 0, startAt: now - 2_700_000, displayLabel: "Noa b2b Ellis",
      personProfileId: noa.id, performers: [{ label: "Noa", personProfileId: noa.id }, { label: "Ellis", personProfileId: ellis.id }],
    });
    const soloId = await db.insert("eventSlots", {
      ...fields, clientKey: "solo", position: 1, startAt: now - 15_000, displayLabel: "Solo", personProfileId: solo.id,
    });
    await db.insert("eventSlots", { ...fields, position: 2, reviewState: "draft", startAt: now + 1_200_000, displayLabel: "Private" });
    await db.insert("eventLineupEntries", { eventId, clientKey: "untimed", position: 3, performerLabel: "Unscheduled", updatedAt: now });
    const shared = { eventId, createdAt: now, updatedAt: now };
    const programId = await db.insert("eventMediaPrograms", {
      ...shared, communityProfileId: club.id, state: "live", publicLinks: [], directFallbackLinks: [],
    });
    const sourceId = await db.insert("eventMediaSources", {
      ...shared, programId, key: "override-" + duoId, position: 0, type: "vrcdn_link", purpose: "program", state: "ready",
      label: "Internal feed", eventSlotId: duoId, revision: 1, input: { kind: "vrcdn", streamId: hiddenInput },
    });
    const outputId = await db.insert("eventMediaOutputs", {
      ...shared, programId, type: "vrcdn", label: "Program", key: "program", state: "active", accountModel: "operator_owned",
      credential: { storage: "operator_secret_store", secretRef: ref },
      playbackLinks: [{ platform: "browser", label: "Watch", url: nowPlaying }],
    });
    const health = { outputId, destination: "vrcdn" as const, status: "publishing" as const, publishing: true, outputMs: 42_000, queueBytes: 0, restarts: 0 };
    const sessionId = await db.insert("eventMediaSessions", {
      ...shared, programId, outputId, controlProtocolVersion: 2, status: "live", currentSourceId: sourceId,
      observedOutputMs: 42_000, observedSourceRevision: 1, observedSlotKey: duoId, leaseExpiresAt: now + 45_000,
      programObservedAt: now, outputHealthObservedAt: now - 1_000, outputHealth: [health],
    });
    await db.patch(programId, { currentSourceId: sourceId, currentOutputId: outputId, activeSessionId: sessionId });
    return { club, noa, ellis, solo, eventId, duoId, soloId, programId, sourceId, outputId, health, sessionId };
  });
  if (bindOutput) bindVrcdnTestAccount(keys.club.id, ref);
  const list = (eventSlug = slug) => t.query(api.eventSets.listPublic, { slug: eventSlug });
  return {
    ...keys, t, now, list,
    as: (who: { subject: string }, emailVerified = true) =>
      t.withIdentity({ ...clerkTestIdentity(who.subject), emailVerified }),
    patch: <T extends TableNames>(id: Id<T>, fields: Partial<Doc<T>>) => t.run(({ db }) => db.patch(id, fields)),
    current: (eventSlug = slug) => t.query(api.eventSets.publicOnAir, { slug: eventSlug }),
    onAir: async () => (await list())?.onAir,
    detail: (setId: string = keys.duoId, eventSlug = slug) =>
      t.query(api.eventSets.getPublic, { slug: eventSlug, setId }),
    timelines: () => t.run(({ db }) => db.query("eventSetTimelines").collect()),
    owner: { actorKind: "personal_api_token" as const, ownerUserId: keys.club.userId },
    duoCredit: (artist = keys.noa) => ({
      eventId: keys.eventId, setId: keys.duoId, artistId: artist.id, expectedSlotUpdatedAt: now, expectedVersion: 0,
    }),
  };
}
