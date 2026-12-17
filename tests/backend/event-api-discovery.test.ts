import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { convexTest } from "convex-test";

import { api, internal } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { getPublicActiveWorlds, getPublicWorldEventContext } from "../../convex/_worldEvents";
import { NOW, modules, publishedWorld, schema, seedOwnedCommunity } from "./_eventOwnershipFixture";

const publishedEvent = {
  sourceType: "manual",
  sourceLabel: "Test",
  eventStatus: "scheduled",
  publicationState: "published",
  publishedAt: NOW,
  updatedAt: NOW,
} as const;

function confirmedEventWorld(
  eventId: Id<"events">,
  worldId: Id<"worlds">,
  eventStartAt: number,
  eventEndAt: number,
) {
  return {
    eventId,
    worldId,
    eventStartAt,
    eventEndAt,
    eventPublicationState: "published",
    eventStatus: "scheduled",
    sourceType: "manual",
    confidence: 1,
    confirmationState: "confirmed",
    confirmedAt: NOW,
    updatedAt: NOW,
  } as const;
}

describe("API-created event ownership", () => {
  it("fills the requested discovery limit after excluding cancelled events", async () => {
    const t = convexTest({ schema, modules });
    const { identity } = await seedOwnedCommunity(t);
    const first = await t.withIdentity(identity).mutation(api.events.createCommunityEvent, {
      title: "Cancelled opener",
      communitySlug: "faceless",
      startAt: NOW + 3_600_000,
    });
    const second = await t.withIdentity(identity).mutation(api.events.createCommunityEvent, {
      title: "Scheduled headliner",
      communitySlug: "faceless",
      startAt: NOW + 7_200_000,
    });
    await t.withIdentity(identity).mutation(api.events.setCommunityEventPublished, {
      currentSlug: first.slug,
      published: true,
    });
    await t.withIdentity(identity).mutation(api.events.setCommunityEventPublished, {
      currentSlug: second.slug,
      published: true,
    });
    await t.withIdentity(identity).mutation(api.events.setCommunityEventCancelled, {
      currentSlug: first.slug,
      cancelled: true,
      reason: "Cancelled for test coverage.",
    });

    const upcoming = await t.query(api.events.listPublicUpcoming, { now: NOW, limit: 1 });
    assert.deepEqual(upcoming.map((event) => event.slug), [second.slug]);
  });

  it("refills public event surfaces after hidden communities consume the leading rows", async () => {
    const t = convexTest({ schema, modules });
    const { profileId: visibleCommunityId } = await seedOwnedCommunity(t);
    const { worldId, visibleEventSlug } = await t.run(async (ctx) => {
      const hiddenCommunityId = await ctx.db.insert("profiles", {
        profileType: "community",
        slug: "hidden-leading-host",
        displayName: "Hidden Leading Host",
        sortName: "hidden leading host",
        aliases: [],
        tags: [],
        claimState: "unclaimed",
        publicationState: "published",
        publicSurfacingState: "opted_out",
        creationSource: "community",
        community: { categoryTags: [] },
        updatedAt: NOW,
      });
      const worldId = await ctx.db.insert("worlds", publishedWorld("refilled-world", "Refilled World"));

      for (let index = 0; index < 41; index += 1) {
        const startAt = NOW + (index + 1) * 60_000;
        const eventId = await ctx.db.insert("events", {
          slug: `hidden-leading-event-${index}`,
          title: `Hidden Leading Event ${index}`,
          sortTitle: `hidden leading event ${index}`,
          startAt,
          endAt: startAt + 30_000,
          communityProfileId: hiddenCommunityId,
          communityName: "Hidden Leading Host",
          ...publishedEvent,
        });
        await ctx.db.insert("eventWorlds", confirmedEventWorld(eventId, worldId, startAt, startAt + 30_000));

        await ctx.db.insert("searchDocuments", {
          entityType: "event",
          publicState: "public",
          eventId,
          slug: `hidden-leading-event-${index}`,
          routePath: `/hidden-leading-host/events/hidden-leading-event-${index}`,
          title: `Hidden Leading Event ${index}`,
          searchText: "Hidden Leading Host",
          exactTokens: ["hidden leading host"],
          vocabularyKeys: ["event_tag:hidden_leading_host"],
          trustRank: 10,
          featuredRank: 200 - index,
          startsAt: startAt,
          updatedAt: NOW,
        });
      }

      await ctx.db.insert("vocabularyTerms", {
        scope: "event_tag",
        key: "hidden_leading_host",
        label: "Hidden Leading Host",
        aliases: [],
        source: "user_created",
        usageCount: 1,
        rank: 100,
        createdAt: NOW,
        updatedAt: NOW,
      });

      for (let index = 0; index < 60; index += 1) {
        await ctx.db.insert("vocabularyTerms", {
          scope: "event_tag",
          key: `hidden_leading_term_${index}`,
          label: `Hidden Leading Term ${index}`,
          aliases: [],
          source: "user_created",
          usageCount: 1,
          rank: 90 - index,
          createdAt: NOW,
          updatedAt: NOW,
        });
      }
      await ctx.db.insert("vocabularyTerms", {
        scope: "profile_tag",
        key: "visible_after_hidden_terms",
        label: "Visible After Hidden Terms",
        aliases: [],
        source: "user_created",
        usageCount: 1,
        rank: 80,
        createdAt: NOW,
        updatedAt: NOW,
      });

      const visibleStartAt = NOW + 42 * 60_000;
      const visibleEventSlug = "visible-after-hidden-leading-events";
      const visibleEventId = await ctx.db.insert("events", {
        slug: visibleEventSlug,
        title: "Visible After Hidden Leading Events",
        sortTitle: "visible after hidden leading events",
        startAt: visibleStartAt,
        endAt: visibleStartAt + 30_000,
        communityProfileId: visibleCommunityId,
        communityName: "The Faceless",
        ...publishedEvent,
      });
      await ctx.db.insert(
        "eventWorlds",
        confirmedEventWorld(visibleEventId, worldId, visibleStartAt, visibleStartAt + 30_000),
      );
      await ctx.db.insert("searchDocuments", {
        entityType: "event",
        publicState: "public",
        eventId: visibleEventId,
        slug: visibleEventSlug,
        routePath: `/faceless/events/${visibleEventSlug}`,
        title: "Visible After Hidden Leading Events",
        searchText: "Visible After Hidden Leading Events The Faceless",
        exactTokens: ["visible after hidden leading events"],
        vocabularyKeys: [],
        trustRank: 10,
        featuredRank: 100,
        startsAt: visibleStartAt,
        updatedAt: NOW,
      });

      return { worldId, visibleEventSlug };
    });

    assert.deepEqual(
      (await t.query(api.events.listPublicUpcoming, { now: NOW, limit: 1 }))
        .map((event) => event.slug),
      [visibleEventSlug],
    );
    assert.deepEqual(
      (await t.run((ctx) => getPublicWorldEventContext(ctx.db, worldId, NOW))).upcoming
        .map((event) => event.slug),
      [visibleEventSlug],
    );
    const discovery = await t.query(api.search.listDiscovery, { now: NOW });
    assert.equal(discovery.featured.some((event) => event.slug === visibleEventSlug), true);
    assert.equal(discovery.upcomingEvents.some((event) => event.slug === visibleEventSlug), true);
    assert.equal(discovery.terms.some((term) => term.key === "hidden_leading_host"), false);
    assert.equal(discovery.terms.some((term) => term.key === "visible_after_hidden_terms"), true);
  });

  it("keeps a long-running event after more than 80 newer events have ended", async () => {
    const t = convexTest({ schema, modules });
    await t.run(async (ctx) => {
      await ctx.db.insert("events", {
        slug: "weeklong-festival",
        title: "Weeklong Festival",
        sortTitle: "weeklong festival",
        startAt: NOW - 7 * 86_400_000,
        endAt: NOW + 3_600_000,
        ...publishedEvent,
        publishedAt: NOW - 7 * 86_400_000,
      });
      for (let index = 0; index < 81; index += 1) {
        const startAt = NOW - (index + 1) * 60_000;
        await ctx.db.insert("events", {
          slug: `ended-event-${index}`,
          title: `Ended Event ${index}`,
          sortTitle: `ended event ${index}`,
          startAt,
          endAt: startAt + 30_000,
          ...publishedEvent,
          publishedAt: startAt,
          updatedAt: startAt,
        });
      }
      for (let index = 0; index < 3; index += 1) {
        await ctx.db.insert("events", {
          slug: `future-short-event-${index}`,
          title: `Future Short Event ${index}`,
          sortTitle: `future short event ${index}`,
          startAt: NOW + (index + 1) * 60_000,
          endAt: NOW + (index + 4) * 60_000,
          ...publishedEvent,
        });
      }
    });

    const upcoming = await t.query(api.events.listPublicUpcoming, { now: NOW, limit: 1 });
    assert.deepEqual(upcoming.map((event) => event.slug), ["weeklong-festival"]);
  });

  it("refills ongoing events after hidden communities consume the old candidate window", async () => {
    const t = convexTest({ schema, modules });
    const { profileId: visibleCommunityId } = await seedOwnedCommunity(t);
    await t.run(async (ctx) => {
      const hiddenCommunityId = await ctx.db.insert("profiles", {
        profileType: "community",
        slug: "hidden-ongoing-host",
        displayName: "Hidden Ongoing Host",
        sortName: "hidden ongoing host",
        aliases: [],
        tags: [],
        claimState: "unclaimed",
        publicationState: "published",
        publicSurfacingState: "opted_out",
        creationSource: "community",
        community: { categoryTags: [] },
        updatedAt: NOW,
      });
      await ctx.db.insert("events", {
        slug: "visible-long-running-event",
        title: "Visible Long Running Event",
        sortTitle: "visible long running event",
        startAt: NOW - 200 * 60_000,
        endAt: NOW + 60_000,
        communityProfileId: visibleCommunityId,
        communityName: "The Faceless",
        ...publishedEvent,
      });
      for (let index = 0; index < 129; index += 1) {
        await ctx.db.insert("events", {
          slug: `hidden-ongoing-event-${index}`,
          title: `Hidden Ongoing Event ${index}`,
          sortTitle: `hidden ongoing event ${index}`,
          startAt: NOW - (index + 1) * 60_000,
          endAt: NOW + 60_000,
          communityProfileId: hiddenCommunityId,
          communityName: "Hidden Ongoing Host",
          ...publishedEvent,
        });
      }
    });

    const upcoming = await t.query(api.events.listPublicUpcoming, { now: NOW, limit: 1 });
    assert.deepEqual(upcoming.map((event) => event.slug), ["visible-long-running-event"]);
  });

  it("orders current events by effective end before future events", async () => {
    const t = convexTest({ schema, modules });
    await t.run(async (ctx) => {
      for (const event of [
        { slug: "long-current", startAt: NOW - 7_200_000, endAt: NOW + 7_200_000 },
        { slug: "short-current", startAt: NOW - 3_600_000, endAt: NOW + 3_600_000 },
        { slug: "future-event", startAt: NOW + 1_800_000, endAt: NOW + 10_800_000 },
      ]) {
        await ctx.db.insert("events", {
          ...event,
          title: event.slug,
          sortTitle: event.slug,
          ...publishedEvent,
        });
      }
    });

    const upcoming = await t.query(api.events.listPublicUpcoming, { now: NOW, limit: 3 });
    assert.deepEqual(upcoming.map((event) => event.slug), [
      "short-current",
      "long-current",
      "future-event",
    ]);
  });

  it("refills active-world candidates after hidden communities consume the first page", async () => {
    const t = convexTest({ schema, modules });
    const { profileId: visibleCommunityId } = await seedOwnedCommunity(t);
    await t.run(async (ctx) => {
      const hiddenCommunityId = await ctx.db.insert("profiles", {
        profileType: "community",
        slug: "hidden-event-host",
        displayName: "Hidden Event Host",
        sortName: "hidden event host",
        aliases: [],
        tags: [],
        claimState: "unclaimed",
        publicationState: "published",
        publicSurfacingState: "opted_out",
        creationSource: "community",
        community: { categoryTags: [] },
        updatedAt: NOW,
      });
      for (let index = 0; index < 51; index += 1) {
        await ctx.db.insert("events", {
          slug: `hidden-future-event-${index}`,
          title: `Hidden Future Event ${index}`,
          sortTitle: `hidden future event ${index}`,
          startAt: NOW + (index + 1) * 60_000,
          communityProfileId: hiddenCommunityId,
          communityName: "Hidden Event Host",
          ...publishedEvent,
        });
      }
      const visibleWorldId = await ctx.db.insert("worlds", publishedWorld("visible-after-hidden-events", "Visible After Hidden Events"));
      const startAt = NOW + 52 * 60_000;
      const visibleEventId = await ctx.db.insert("events", {
        slug: "visible-future-event",
        title: "Visible Future Event",
        sortTitle: "visible future event",
        startAt,
        endAt: startAt + 3_600_000,
        communityProfileId: visibleCommunityId,
        communityName: "The Faceless",
        ...publishedEvent,
      });
      await ctx.db.insert(
        "eventWorlds",
        confirmedEventWorld(visibleEventId, visibleWorldId, startAt, startAt + 3_600_000),
      );
    });

    assert.deepEqual(
      (await t.run((ctx) => getPublicActiveWorlds(ctx.db, NOW, 1))).map((world) => world.slug),
      ["visible-after-hidden-events"],
    );
  });

  it("deduplicates future events with end times before applying the limit", async () => {
    const t = convexTest({ schema, modules });
    const { identity } = await seedOwnedCommunity(t);
    const first = await t.withIdentity(identity).mutation(api.events.createCommunityEvent, {
      title: "Future opener",
      communitySlug: "faceless",
      startAt: NOW + 3_600_000,
      endAt: NOW + 7_200_000,
      published: true,
    });
    const second = await t.withIdentity(identity).mutation(api.events.createCommunityEvent, {
      title: "Future closer",
      communitySlug: "faceless",
      startAt: NOW + 10_800_000,
      endAt: NOW + 14_400_000,
      published: true,
    });

    const upcoming = await t.query(api.events.listPublicUpcoming, { now: NOW, limit: 2 });
    assert.deepEqual(upcoming.map((event) => event.slug), [first.slug, second.slug]);
  });

  it("keeps an in-progress event in the public upcoming query", async () => {
    const t = convexTest({ schema, modules });
    const { userId } = await seedOwnedCommunity(t);
    const created = await t.mutation(internal.events.createCommunityEventForApiOwner, {
      actorKind: "personal_api_token",
      ownerUserId: userId,
      title: "Faceless In Progress",
      communitySlug: "faceless",
      startAt: NOW - 3_600_000,
      endAt: NOW + 3_600_000,
      timezone: "UTC",
      slotLinks: [
        {
          displayLabel: "Finished DJ",
          startAt: NOW - 3_600_000,
          endAt: NOW - 60_000,
        },
        {
          displayLabel: "Current DJ",
          startAt: NOW,
          endAt: NOW + 3_600_000,
        },
      ],
    });

    const upcoming = await t.query(api.events.listPublicUpcoming, { now: NOW, limit: 8 });
    assert.equal(upcoming[0]?.slug, created.slug);
    assert.deepEqual(upcoming[0]?.nextSlots.map((slot) => slot.displayLabel), ["Current DJ"]);
  });
});
