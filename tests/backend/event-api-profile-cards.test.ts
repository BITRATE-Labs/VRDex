import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { convexTest } from "convex-test";

import { api } from "../../convex/_generated/api";
import {
  getPublicCommunityHostedEvents,
  getPublicPersonUpcomingEvents,
} from "../../convex/_eventPublic";
import { getPublicActiveWorlds, getPublicWorldEventContext } from "../../convex/_worldEvents";
import { NOW, modules, publishedWorld, schema, seedOwnedCommunity } from "./_eventOwnershipFixture";

describe("API-created event ownership", () => {
  it("refills current world and person events after hidden communities consume old windows", async () => {
    const t = convexTest({ schema, modules });
    const { profileId: visibleCommunityId } = await seedOwnedCommunity(t);
    const { personProfileId, worldId } = await t.run(async (ctx) => {
      const hiddenCommunityId = await ctx.db.insert("profiles", {
        profileType: "community",
        slug: "hidden-associated-host",
        displayName: "Hidden Associated Host",
        sortName: "hidden associated host",
        aliases: [],
        tags: [],
        claimState: "unclaimed",
        publicationState: "published",
        publicSurfacingState: "opted_out",
        creationSource: "community",
        community: { categoryTags: [] },
        updatedAt: NOW,
      });
      const personProfileId = await ctx.db.insert("profiles", {
        profileType: "person",
        slug: "refill-dj",
        displayName: "Refill DJ",
        sortName: "refill dj",
        aliases: [],
        tags: [],
        claimState: "unclaimed",
        publicationState: "published",
        publicSurfacingState: "public",
        creationSource: "community",
        person: { roleTags: ["DJ"] },
        updatedAt: NOW,
      });
      const worldId = await ctx.db.insert("worlds", publishedWorld("refill-current-world", "Refill Current World"));
      const insertAssociatedEvent = async ({
        slug,
        startAt,
        endAt,
        communityProfileId,
        includeWorld,
      }: {
        slug: string;
        startAt: number;
        endAt: number;
        communityProfileId: typeof hiddenCommunityId;
        includeWorld: boolean;
      }) => {
        const eventId = await ctx.db.insert("events", {
          slug,
          title: slug,
          sortTitle: slug,
          startAt,
          endAt,
          communityProfileId,
          sourceType: "manual",
          sourceLabel: "Test",
          eventStatus: "scheduled",
          publicationState: "published",
          publishedAt: NOW,
          updatedAt: NOW,
        });
        await ctx.db.insert("eventParticipants", {
          eventId,
          personProfileId,
          eventStartAt: startAt,
          eventEndAt: endAt,
          eventPublicationState: "published",
          eventStatus: "scheduled",
          roleLabel: "DJ",
          sourceType: "manual",
          sourceLabel: "Test",
          confirmationState: "confirmed",
          confirmedAt: NOW,
          updatedAt: NOW,
        });
        if (includeWorld) {
          await ctx.db.insert("eventWorlds", {
            eventId,
            worldId,
            eventStartAt: startAt,
            eventEndAt: endAt,
            eventPublicationState: "published",
            eventStatus: "scheduled",
            sourceType: "manual",
            confidence: 1,
            confirmationState: "confirmed",
            confirmedAt: NOW,
            updatedAt: NOW,
          });
        }
      };

      for (let index = 0; index < 129; index += 1) {
        await insertAssociatedEvent({
          slug: `hidden-current-associated-${index}`,
          startAt: NOW - (index + 1) * 60_000,
          endAt: NOW + 60_000,
          communityProfileId: hiddenCommunityId,
          includeWorld: true,
        });
      }
      await insertAssociatedEvent({
        slug: "visible-current-associated",
        startAt: NOW - 200 * 60_000,
        endAt: NOW + 60_000,
        communityProfileId: visibleCommunityId,
        includeWorld: true,
      });
      for (let index = 0; index < 80; index += 1) {
        await insertAssociatedEvent({
          slug: `hidden-future-associated-${index}`,
          startAt: NOW + (index + 1) * 60_000,
          endAt: NOW + (index + 2) * 60_000,
          communityProfileId: hiddenCommunityId,
          includeWorld: false,
        });
      }
      await insertAssociatedEvent({
        slug: "visible-future-associated",
        startAt: NOW + 81 * 60_000,
        endAt: NOW + 82 * 60_000,
        communityProfileId: visibleCommunityId,
        includeWorld: false,
      });

      return { personProfileId, worldId };
    });

    assert.deepEqual(
      (await t.run((ctx) => getPublicPersonUpcomingEvents(ctx.db, personProfileId, NOW, 2)))
        .map((event) => event.slug),
      ["visible-current-associated", "visible-future-associated"],
    );
    assert.equal(
      (await t.run((ctx) => getPublicWorldEventContext(ctx.db, worldId, NOW)))
        .upcoming[0]?.slug,
      "visible-current-associated",
    );
    assert.deepEqual(
      (await t.run((ctx) => getPublicActiveWorlds(ctx.db, NOW, 1))).map((world) => world.slug),
      ["refill-current-world"],
    );
  });

  it("keeps eligible profile and world events bounded and current-first", async () => {
    const t = convexTest({ schema, modules });
    const { profileId: communityProfileId } = await seedOwnedCommunity(t);
    const { personProfileId, worldId } = await t.run(async (ctx) => {
      const personProfileId = await ctx.db.insert("profiles", {
        slug: "long-running-dj",
        displayName: "Long Running DJ",
        sortName: "long running dj",
        aliases: [],
        tags: [],
        claimState: "unclaimed",
        publicationState: "published",
        publicSurfacingState: "public",
        creationSource: "community",
        updatedAt: NOW,
        profileType: "person",
        person: { roleTags: ["DJ"] },
      });
      const worldId = await ctx.db.insert("worlds", publishedWorld("long-running-world", "Long Running World"));
      const insertEvent = async (
        slug: string,
        title: string,
        startAt: number,
        endAt: number,
        eventStatus: "scheduled" | "cancelled" = "scheduled",
      ) => {
        const eventId = await ctx.db.insert("events", {
          slug,
          title,
          sortTitle: title.toLowerCase(),
          communityProfileId,
          startAt,
          endAt,
          sourceType: "manual",
          sourceLabel: "Test",
          eventStatus,
          publicationState: "published",
          publishedAt: startAt,
          updatedAt: startAt,
        });
        await ctx.db.insert("eventParticipants", {
          eventId,
          personProfileId,
          eventStartAt: startAt,
          eventEndAt: endAt,
          eventPublicationState: "published",
          eventStatus,
          roleLabel: "DJ",
          sourceType: "manual",
          sourceLabel: "Test",
          confirmationState: "confirmed",
          confirmedAt: startAt,
          updatedAt: startAt,
        });
        await ctx.db.insert("eventWorlds", {
          eventId,
          worldId,
          eventStartAt: startAt,
          eventEndAt: endAt,
          eventPublicationState: "published",
          eventStatus,
          sourceType: "manual",
          confidence: 1,
          confirmationState: "confirmed",
          confirmedAt: startAt,
          updatedAt: startAt,
        });
      };

      await insertEvent(
        "profile-weeklong-festival",
        "Profile Weeklong Festival",
        NOW - 7 * 86_400_000,
        NOW + 3_600_000,
      );
      await insertEvent(
        "profile-short-ongoing-event",
        "Profile Short Ongoing Event",
        NOW - 3_600_000,
        NOW + 30 * 60_000,
      );
      for (let index = 0; index < 81; index += 1) {
        const startAt = NOW + (index + 1) * 1_000;
        await insertEvent(
          `profile-near-future-event-${index}`,
          `Profile Near Future Event ${index}`,
          startAt,
          startAt + 500,
        );
      }
      for (let index = 0; index < 81; index += 1) {
        const startAt = NOW - (index + 1) * 60_000;
        await insertEvent(
          `profile-ended-event-${index}`,
          `Profile Ended Event ${index}`,
          startAt,
          startAt + 30_000,
        );
      }
      await insertEvent(
        "profile-future-festival",
        "Profile Future Festival",
        NOW + 45 * 60_000,
        NOW + 50 * 60_000,
      );
      for (let index = 0; index < 81; index += 1) {
        const startAt = NOW + (index + 1) * 60_000;
        await insertEvent(
          `profile-cancelled-event-${index}`,
          `Profile Cancelled Event ${index}`,
          startAt,
          startAt + 30_000,
          "cancelled",
        );
      }

      return { personProfileId, worldId };
    });

    const associations = await t.run(async (ctx) => ({
      hosted: await getPublicCommunityHostedEvents(ctx.db, communityProfileId, NOW, 3),
      participant: await getPublicPersonUpcomingEvents(ctx.db, personProfileId, NOW, 3),
      world: await getPublicWorldEventContext(ctx.db, worldId, NOW),
      activeWorlds: await getPublicActiveWorlds(ctx.db, NOW, 3),
    }));
    assert.deepEqual(associations.hosted.map((event) => event.slug), [
      "profile-short-ongoing-event",
      "profile-weeklong-festival",
      "profile-near-future-event-0",
    ]);
    assert.deepEqual(associations.participant.map((event) => event.slug), [
      "profile-short-ongoing-event",
      "profile-weeklong-festival",
      "profile-near-future-event-0",
    ]);
    assert.deepEqual(associations.world.upcoming.map((event) => event.slug), [
      "profile-short-ongoing-event",
      "profile-weeklong-festival",
      "profile-near-future-event-0",
      "profile-near-future-event-1",
    ]);
    assert.deepEqual(associations.activeWorlds.map((world) => world.slug), [
      "long-running-world",
    ]);
  });

  it("uses a community primary logo on event cards", async () => {
    const t = convexTest({ schema, modules });
    const { identity, profileId } = await seedOwnedCommunity(t);
    const created = await t.withIdentity(identity).mutation(api.events.createCommunityEvent, {
      title: "Logo event",
      communitySlug: "faceless",
      startAt: NOW + 3_600_000,
      published: true,
    });
    await t.run(async (ctx) => {
      const assetId = await ctx.db.insert("profileAssets", {
        profileId,
        storageKey: "profile-assets/community-logo.webp",
        mimeType: "image/webp",
        byteSize: 512,
        visibility: "public",
        source: "community_submitted",
        uploadedBy: { tokenIdentifier: "test:contributor", issuer: "test", subject: "contributor" },
        uploadedAt: NOW,
        state: "active",
        updatedAt: NOW,
      });
      await ctx.db.insert("profileAssetPlacements", {
        profileId,
        assetId,
        placement: "primary_logo",
        position: 0,
        state: "active",
        updatedAt: NOW,
      });
    });

    const profile = await t.query(api.profileAssets.listPublicBySlug, { slug: "faceless" });
    const event = await t.query(api.events.getPublicBySlug, { slug: created.slug });
    assert.equal(event?.communityImageUrl, profile?.mediaKit.primaryLogo?.imageUrl);
  });

  it("keeps unlisted profile media off event host and lineup cards", async () => {
    const t = convexTest({ schema, modules });
    const { identity, profileId } = await seedOwnedCommunity(t);
    const startAt = NOW + 3_600_000;
    const created = await t.withIdentity(identity).mutation(api.events.createCommunityEvent, {
      title: "Unlisted media event",
      communitySlug: "faceless",
      startAt,
      endAt: startAt + 3_600_000,
      published: true,
    });
    const personId = await t.run(async (ctx) => {
      await ctx.db.patch(profileId, { fieldVisibility: { avatarImageUrl: "unlisted" } });
      const id = await ctx.db.insert("profiles", {
        profileType: "person",
        slug: "unlisted-dj",
        displayName: "Unlisted DJ",
        sortName: "unlisted dj",
        aliases: [],
        tags: [],
        claimState: "unclaimed",
        publicationState: "published",
        publicSurfacingState: "public",
        creationSource: "community",
        fieldVisibility: { avatarImageUrl: "unlisted" },
        person: { roleTags: ["DJ"] },
        updatedAt: NOW,
      });
      for (const [targetProfileId, key] of [[profileId, "host"], [id, "dj"]] as const) {
        const assetId = await ctx.db.insert("profileAssets", {
          profileId: targetProfileId,
          storageKey: `profile-assets/${key}.webp`,
          mimeType: "image/webp",
          byteSize: 512,
          visibility: "public",
          source: "owner_authored",
          uploadedBy: { tokenIdentifier: "test:owner", issuer: "test", subject: "owner" },
          uploadedAt: NOW,
          state: "active",
          updatedAt: NOW,
        });
        await ctx.db.insert("profileAssetPlacements", {
          profileId: targetProfileId,
          assetId,
          placement: "profile_image",
          position: 0,
          state: "active",
          updatedAt: NOW,
        });
      }
      await ctx.db.insert("eventParticipants", {
        eventId: created.eventId,
        personProfileId: id,
        eventStartAt: startAt,
        eventEndAt: startAt + 3_600_000,
        eventPublicationState: "published",
        eventStatus: "scheduled",
        roleLabel: "Performer",
        sourceType: "community",
        sourceLabel: "Test lineup",
        confirmationState: "confirmed",
        updatedAt: NOW,
      });
      await ctx.db.insert("eventSlots", {
        eventId: created.eventId,
        eventStartAt: startAt,
        position: 0,
        startAt,
        endAt: startAt + 3_600_000,
        personProfileId: id,
        displayLabel: "Unlisted DJ",
        roleLabel: "DJ",
        sourceType: "community",
        sourceLabel: "Test lineup",
        confidence: 1,
        reviewState: "confirmed",
        updatedAt: NOW,
      });
      return id;
    });

    assert.ok((await t.query(api.profileAssets.listPublicBySlug, { slug: "faceless" }))?.mediaKit.profileImage);
    assert.ok((await t.query(api.profileAssets.listPublicBySlug, { slug: "unlisted-dj" }))?.mediaKit.profileImage);
    const publicEvent = await t.query(api.events.getPublicBySlug, { slug: created.slug });
    assert.equal(publicEvent?.communityImageUrl, undefined);
    assert.equal(publicEvent?.participants.find((participant) => participant.profileId === personId)?.imageUrl, undefined);
    assert.equal(publicEvent?.slots[0]?.performer?.imageUrl, undefined);
  });
});
