import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { convexTest } from "convex-test";

import { api, internal } from "../../convex/_generated/api";
import { getPublicActiveWorlds, getPublicWorldEventContext } from "../../convex/_worldEvents";
import { NOW, modules, publishedWorld, schema, seedOwnedCommunity } from "./_eventOwnershipFixture";
import { privateMetrics, publishedCommunity } from "./_communityRecords";

function performerLinks(startAt: number) {
  return {
    startAt,
    timezone: "UTC",
    participantLinks: [{ personSlug: "hidden-dj", roleLabel: "Performer" }],
    slotLinks: [{
      personSlug: "hidden-dj",
      displayLabel: "Hidden DJ",
      roleLabel: "DJ",
      startAt,
      endAt: startAt + 3_600_000,
    }],
  };
}

describe("API-created event ownership", () => {
  it("recomputes an old confirmed recap after event start and end corrections", async () => {
    const t = convexTest({ schema, modules });
    const { identity, profileId, userId } = await seedOwnedCommunity(t);
    const originalStart = Date.now() - 20 * 24 * 60 * 60_000;
    const created = await t.withIdentity(identity).mutation(api.events.createCommunityEvent, {
      title: "Past club event",
      communitySlug: "faceless",
      startAt: originalStart,
      endAt: originalStart + 2 * 60 * 60_000,
      published: true,
    });
    await t.run(async (ctx) => {
      const integrationId = await ctx.db.insert("communityVrchatIntegrations", {
        communityProfileId: profileId,
        vrchatGroupId: "grp_00000000-0000-4000-8000-000000000001",
        groupVisibility: "public",
        joinPolicy: "free",
        state: "active",
        killSwitchEnabled: false,
        requestsPerMinute: 4,
        leaseGeneration: 0,
        publicMetrics: privateMetrics(),
        consecutiveFailures: 0,
        createdAt: originalStart - 60_000,
        updatedAt: originalStart - 60_000,
      });
      const sessionId = await ctx.db.insert("instanceSessions", {
        integrationId,
        communityProfileId: profileId,
        providerInstanceId: "old-event-instance",
        providerLocation: "wrld_example:old-event-instance",
        vrchatWorldId: "wrld_example",
        source: "first_party",
        state: "closed",
        openedAt: originalStart,
        lastObservedAt: originalStart + 150 * 60_000,
        closedAt: originalStart + 160 * 60_000,
        consecutiveMisses: 2,
        updatedAt: originalStart + 160 * 60_000,
      });
      for (const [minute, population] of [[30, 2], [90, 8], [150, 12]]) {
        await ctx.db.insert("instancePopulationObservations", {
          integrationId,
          sessionId,
          idempotencyKey: `old-event-${minute}`,
          providerInstanceId: "old-event-instance",
          vrchatWorldId: "wrld_example",
          population,
          observedAt: originalStart + minute * 60_000,
          source: "first_party",
          collectorVersion: "test-v1",
          coverageState: "observed",
          fencingToken: 1,
        });
      }
      await ctx.db.insert("eventInstanceAssociations", {
        eventId: created.eventId,
        sessionId,
        communityProfileId: profileId,
        source: "manual",
        confidence: 1,
        state: "confirmed",
        createdAt: originalStart,
        updatedAt: originalStart,
      });
    });
    const recomputeOriginalWindow = () => t.mutation(internal.communityTelemetry.recomputeRollup, {
      communityProfileId: profileId,
      eventId: created.eventId,
      grain: "event",
      bucketStartAt: originalStart,
      bucketEndAt: originalStart + 2 * 60 * 60_000,
    });
    const rollupId = await recomputeOriginalWindow();
    const automatic = await t.run((ctx) => ctx.db.get(rollupId));
    assert.ok(automatic);
    assert.equal(automatic.peakConcurrency, 12);
    assert.equal(automatic.bucketEndAt, originalStart + 150 * 60_000 + 1);
    assert.equal((await t.run(ctx => ctx.db.get(created.eventId)))?.endAt, originalStart + 2 * 60 * 60_000);
    await t.withIdentity(identity).mutation(api.communityTelemetry.setEventRecapEnd, {
      communitySlug: "faceless", eventId: created.eventId, endAt: originalStart + 2 * 60 * 60_000,
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    await t.finishInProgressScheduledFunctions();
    const canonical = await t.run(ctx => ctx.db.get(rollupId));
    assert.ok(canonical);
    assert.equal(canonical.peakConcurrency, 8);
    assert.equal(canonical.bucketEndAt, originalStart + 2 * 60 * 60_000);
    await t.withIdentity(identity).mutation(api.communityTelemetry.setEventRecapEnd, {
      communitySlug: "faceless", eventId: created.eventId, endAt: null,
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    await t.finishInProgressScheduledFunctions();
    assert.equal((await t.run(ctx => ctx.db.get(rollupId)))?.peakConcurrency, 12);
    assert.equal((await t.run(ctx => ctx.db.get(created.eventId)))?.recapEndAt, undefined);
    const secondCommunityId = await t.run(async (ctx) => {
      const id = await ctx.db.insert("profiles", publishedCommunity("second-owned-club", "Second Owned Club", "second owned club", Date.now()));
      await ctx.db.insert("profileOwners", {
        profileId: id, userId, roleKey: "owner", state: "active",
        grantedAt: Date.now(), updatedAt: Date.now(),
      });
      return id;
    });
    const movable = await t.mutation(internal.events.createCommunityEventForApiOwner, {
      actorKind: "personal_api_token",
      ownerUserId: userId,
      title: "Movable event",
      communitySlug: "faceless",
      startAt: originalStart,
    });
    await t.mutation(internal.events.updateCommunityEventForApiOwner, {
      actorKind: "personal_api_token",
      ownerUserId: userId,
      currentSlug: movable.slug,
      communitySlug: "second-owned-club",
    });
    assert.equal((await t.run((ctx) => ctx.db.get(movable.eventId)))?.communityProfileId, secondCommunityId);
    await assert.rejects(t.mutation(internal.events.updateCommunityEventForApiOwner, {
      actorKind: "personal_api_token",
      ownerUserId: userId,
      currentSlug: created.slug,
      communitySlug: "second-owned-club",
    }), /move this event to another community/);
    assert.equal((await t.run((ctx) => ctx.db.get(created.eventId)))?.communityProfileId, profileId);
    assert.notEqual(secondCommunityId, profileId);
    const sweep = await t.mutation(internal.communityTelemetry.scheduleTelemetryEventWorkForCommunity, {
      communityProfileId: profileId,
      now: Date.now(),
    });
    assert.equal(sweep.events, 0, "the ordinary sweep cannot revisit this 20-day-old event");

    await t.withIdentity(identity).mutation(api.events.updateCommunityEvent, {
      currentSlug: created.slug,
      title: "Past club event",
      communitySlug: "faceless",
      startAt: originalStart,
      endAt: originalStart + 3 * 60 * 60_000,
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    await t.finishInProgressScheduledFunctions();
    const afterEndEdit = await t.run((ctx) => ctx.db.get(rollupId));
    assert.ok(afterEndEdit);
    assert.equal(afterEndEdit.bucketEndAt, originalStart + 3 * 60 * 60_000);
    assert.equal(afterEndEdit.peakConcurrency, 12);

    await t.withIdentity(identity).mutation(api.events.updateCommunityEvent, {
      currentSlug: created.slug,
      title: "Past club event",
      communitySlug: "faceless",
      startAt: originalStart + 60 * 60_000,
      endAt: originalStart + 3 * 60 * 60_000,
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    await t.finishInProgressScheduledFunctions();
    const afterStartEdit = await t.run((ctx) => ctx.db.get(rollupId));
    assert.ok(afterStartEdit);
    assert.equal(afterStartEdit.bucketStartAt, originalStart + 60 * 60_000);
    assert.equal(afterStartEdit.peakConcurrency, 12);

    await recomputeOriginalWindow();
    const afterStaleJob = await t.run((ctx) => ctx.db.get(rollupId));
    assert.ok(afterStaleJob);
    assert.equal(afterStaleJob.bucketStartAt, originalStart + 60 * 60_000);
    assert.equal(afterStaleJob.bucketEndAt, originalStart + 3 * 60 * 60_000);
    assert.equal(afterStaleJob.peakConcurrency, 12);

    await t.run((ctx) => ctx.db.patch(created.eventId, { communityProfileId: secondCommunityId }));
    const movedEventJob = await recomputeOriginalWindow();
    assert.equal(movedEventJob, null);
    assert.equal(await t.run((ctx) => ctx.db.get(rollupId)), null);
  });

  it("keeps hidden associations private and preserves them across editor saves", async () => {
    const t = convexTest({ schema, modules });
    const { identity, profileId, userId } = await seedOwnedCommunity(t);
    const startAt = NOW + 3_600_000;
    const { personId, worldId } = await t.run(async (ctx) => ({
      personId: await ctx.db.insert("profiles", {
        profileType: "person",
        slug: "hidden-dj",
        displayName: "Hidden DJ",
        sortName: "hidden dj",
        aliases: [],
        tags: [],
        claimState: "unclaimed",
        publicationState: "published",
        publicSurfacingState: "public",
        creationSource: "community",
        person: { roleTags: ["DJ"] },
        updatedAt: NOW,
      }),
      worldId: await ctx.db.insert("worlds", publishedWorld("hidden-club", "Hidden Club")),
    }));
    const created = await t.mutation(internal.events.createCommunityEventForApiOwner, {
      actorKind: "personal_api_token",
      ownerUserId: userId,
      title: "Hidden association event",
      communitySlug: "faceless",
      startAt,
      timezone: "UTC",
    });

    const editableWhilePublic = await t.withIdentity(identity).query(api.events.getEditableBySlug, {
      slug: created.slug,
    });
    assert.ok(editableWhilePublic);
    assert.equal(editableWhilePublic.communitySlug, "faceless");
    assert.equal(editableWhilePublic.preservedCommunityProfileId, profileId);
    assert.equal(editableWhilePublic.preservedParticipantAssociationIds.length, 0);
    assert.equal(editableWhilePublic.preservedSlotAssociationIds.length, 0);
    assert.equal(editableWhilePublic.preservedWorldAssociationIds.length, 0);

    const savedWithAssociations = await t.withIdentity(identity).mutation(
      api.events.updateCommunityEvent,
      {
        currentSlug: created.slug,
        title: "Added associations in the open editor",
        communitySlug: editableWhilePublic.communitySlug,
        preservedCommunityProfileId: editableWhilePublic.preservedCommunityProfileId,
        preservedParticipantAssociationIds: editableWhilePublic.preservedParticipantAssociationIds,
        preservedSlotAssociationIds: editableWhilePublic.preservedSlotAssociationIds,
        preservedWorldAssociationIds: editableWhilePublic.preservedWorldAssociationIds,
        worldSlug: "hidden-club",
        ...performerLinks(startAt),
      },
    );
    assert.equal(savedWithAssociations.preservedParticipantAssociationIds.length, 1);
    assert.equal(savedWithAssociations.preservedSlotAssociationIds.length, 1);
    assert.equal(savedWithAssociations.preservedWorldAssociationIds.length, 1);

    await t.withIdentity(identity).mutation(api.events.updateCommunityEvent, {
      currentSlug: created.slug,
      title: "Saved without changing the world",
      communitySlug: editableWhilePublic.communitySlug,
      preservedCommunityProfileId: editableWhilePublic.preservedCommunityProfileId,
      preservedParticipantAssociationIds: savedWithAssociations.preservedParticipantAssociationIds,
      preservedSlotAssociationIds: savedWithAssociations.preservedSlotAssociationIds,
      preservedWorldAssociationIds: savedWithAssociations.preservedWorldAssociationIds,
      ...performerLinks(startAt),
    });
    assert.equal(
      (await t.run((ctx) => ctx.db
        .query("eventWorlds")
        .withIndex("by_eventId", (query) => query.eq("eventId", created.eventId))
        .collect())).length,
      1,
    );

    await t.run(async (ctx) => {
      await ctx.db.patch(profileId, {
        displayName: "Private Host Rename",
        sortName: "private host rename",
        publicSurfacingState: "opted_out",
      });
    });

    assert.equal(
      await t.query(api.events.getPublicBySlug, { slug: created.slug }),
      null,
    );
    const hiddenCommunityWorldContext = await t.run((ctx) =>
      getPublicWorldEventContext(ctx.db, worldId, NOW),
    );
    assert.equal(
      [...hiddenCommunityWorldContext.upcoming, ...hiddenCommunityWorldContext.recent]
        .some((event) => event.slug === created.slug),
      false,
    );
    assert.equal(
      (await t.run((ctx) => getPublicActiveWorlds(ctx.db, NOW, 3)))
        .some((world) => world.slug === "hidden-club"),
      false,
    );
    const hiddenCommunityDiscovery = await t.query(api.search.listDiscovery, { now: NOW });
    assert.equal(
      [...hiddenCommunityDiscovery.featured, ...hiddenCommunityDiscovery.upcomingEvents]
        .some((event) => event.slug === created.slug),
      false,
    );

    await t.run(async (ctx) => {
      await ctx.db.patch(personId, { publicSurfacingState: "opted_out" });
      await ctx.db.patch(worldId, { publicationState: "draft_private" });
    });

    await t.withIdentity(identity).mutation(api.events.updateCommunityEvent, {
      currentSlug: created.slug,
      title: "Saved after associations became hidden",
      communitySlug: editableWhilePublic.communitySlug,
      preservedCommunityProfileId: editableWhilePublic.preservedCommunityProfileId,
      preservedParticipantAssociationIds: savedWithAssociations.preservedParticipantAssociationIds,
      preservedSlotAssociationIds: savedWithAssociations.preservedSlotAssociationIds,
      preservedWorldAssociationIds: savedWithAssociations.preservedWorldAssociationIds,
      worldSlug: "hidden-club",
      ...performerLinks(startAt),
    });

    assert.equal(
      (await t.withIdentity(identity).query(api.events.listManagedEvents, {}))[0]?.eventId,
      created.eventId,
    );
    assert.deepEqual(
      await t.withIdentity(identity).query(api.events.listManagedCommunities, {}),
      [],
    );

    const editable = await t.withIdentity(identity).query(api.events.getEditableBySlug, {
      slug: created.slug,
    });
    assert.ok(editable);
    assert.deepEqual(editable.worlds, []);
    assert.deepEqual(editable.participants, []);
    assert.equal(editable.slots[0]?.performer, undefined);
    assert.equal(editable.communitySlug, "faceless");
    assert.equal(editable.communityName, "Private Host Rename");
    assert.equal(editable.preservedCommunityProfileId, profileId);
    assert.equal(editable.preservedParticipantAssociationIds.length, 1);
    assert.equal(editable.preservedSlotAssociationIds.length, 1);
    assert.equal(editable.preservedWorldAssociationIds.length, 1);

    const shiftedStartAt = startAt + 60_000;
    const hiddenAssociations = () => ({
      preservedParticipantAssociationIds: editable.preservedParticipantAssociationIds,
      preservedSlotAssociationIds: editable.preservedSlotAssociationIds,
      preservedWorldAssociationIds: editable.preservedWorldAssociationIds,
      startAt: shiftedStartAt,
      timezone: "UTC",
      participantLinks: [],
      slotLinks: [{
        displayLabel: "Hidden DJ",
        roleLabel: "DJ",
        startAt: shiftedStartAt,
        endAt: shiftedStartAt + 3_600_000,
      }],
    });
    await t.withIdentity(identity).mutation(api.events.updateCommunityEvent, {
      currentSlug: created.slug,
      title: "Updated hidden association event",
      published: false,
      communitySlug: editableWhilePublic.communitySlug,
      preservedCommunityProfileId: editableWhilePublic.preservedCommunityProfileId,
      ...hiddenAssociations(),
    });

    const stored = await t.run(async (ctx) => ({
      event: await ctx.db.get(created.eventId),
      worlds: await ctx.db
        .query("eventWorlds")
        .withIndex("by_eventId", (query) => query.eq("eventId", created.eventId))
        .collect(),
      participants: await ctx.db
        .query("eventParticipants")
        .withIndex("by_eventId", (query) => query.eq("eventId", created.eventId))
        .collect(),
      slots: await ctx.db
        .query("eventSlots")
        .withIndex("by_eventId", (query) => query.eq("eventId", created.eventId))
        .collect(),
    }));
    assert.ok(stored.event);
    assert.equal(stored.event.title, "Updated hidden association event");
    assert.equal(stored.event.publicationState, "draft_private");
    assert.equal(stored.event.communityProfileId, profileId);
    assert.equal(stored.event.communityName, "The Faceless");
    const savedWorld = stored.worlds[0];
    assert.ok(savedWorld);
    assert.equal(savedWorld.worldId, worldId);
    assert.equal(savedWorld.eventStartAt, shiftedStartAt);
    const savedParticipant = stored.participants[0];
    assert.ok(savedParticipant);
    assert.equal(savedParticipant.personProfileId, personId);
    assert.equal(savedParticipant.eventStartAt, shiftedStartAt);
    const savedSlot = stored.slots[0];
    assert.ok(savedSlot);
    assert.equal(savedSlot.personProfileId, personId);
    assert.equal(savedSlot.startAt, shiftedStartAt);
    assert.equal(savedSlot._id, editable.preservedSlotAssociationIds[0]);

    await t.withIdentity(identity).mutation(api.events.updateCommunityEvent, {
      currentSlug: created.slug,
      title: "Updated hidden association event twice",
      published: false,
      preservedCommunityProfileId: editable.preservedCommunityProfileId,
      ...hiddenAssociations(),
    });
    const repeatedSaveSlot = await t.run((ctx) => ctx.db
      .query("eventSlots")
      .withIndex("by_eventId", (query) => query.eq("eventId", created.eventId))
      .first());
    assert.ok(repeatedSaveSlot);
    assert.equal(repeatedSaveSlot._id, editable.preservedSlotAssociationIds[0]);
    assert.equal(repeatedSaveSlot.personProfileId, personId);

    await t.run((ctx) => ctx.db.patch(profileId, { publicSurfacingState: "opted_out" }));

    await assert.rejects(
      t.withIdentity(identity).mutation(api.events.updateCommunityEvent, {
        currentSlug: created.slug,
        title: "Updated hidden association event",
        published: true,
        startAt: shiftedStartAt,
        timezone: "UTC",
        participantLinks: [],
        slotLinks: [{
          displayLabel: "Hidden DJ",
          roleLabel: "DJ",
          startAt: shiftedStartAt,
          endAt: shiftedStartAt + 3_600_000,
        }],
      }),
      /event community must be public/i,
    );
  });

  it("rejects stale or unversioned shared lineup deletion from the browser", async () => {
    const t = convexTest({ schema, modules });
    const { identity, userId } = await seedOwnedCommunity(t);
    const owner = t.withIdentity(identity);
    const startAt = NOW + 3_600_000;
    const created = await owner.mutation(api.events.createCommunityEvent, {
      title: "Shared lineup revision", communitySlug: "faceless", startAt,
    });
    const currentSlug = created.slug;
    const original = (await owner.query(api.events.getEditableBySlug, { slug: currentSlug }))!;
    const shared = await owner.mutation(api.events.updateCommunityEvent, {
      currentSlug, communitySlug: "faceless", sharedLineup: true, expectedUpdatedAt: original.updatedAt,
      lineup: [{ clientKey: "new-set", position: 0, performerLabel: "Two DJs", startAt, performers: [{ label: "One" }, { label: "Two" }] }],
    });
    const [sharedKeys] = shared.savedCreditKeys ?? [];
    assert.ok(sharedKeys);
    assert.equal(sharedKeys.clientKey, "new-set");
    assert.equal(sharedKeys.creditKeys.length, 2);
    assert.equal((await owner.query(api.events.getEditableBySlug, { slug: currentSlug }))?.lineup[0]?.performers?.[0]?.previousCreditKey, sharedKeys.creditKeys[0]);
    assert.equal(created.updatedAt, original.updatedAt);
    await assert.rejects(owner.mutation(api.events.updateCommunityEvent, {
      currentSlug, communitySlug: "faceless", expectedUpdatedAt: original.updatedAt, title: "Stale metadata",
    }), /VERSION_CONFLICT/);
    for (const expectedUpdatedAt of [undefined, original.updatedAt]) {
      await assert.rejects(owner.mutation(api.events.updateCommunityEvent, {
        currentSlug, communitySlug: "faceless", sharedLineup: true, expectedUpdatedAt, lineup: [],
      }), /VERSION_CONFLICT/);
    }
    for (const legacyField of ["slotLinks", "participantLinks"] as const) {
      await assert.rejects(owner.mutation(api.events.updateCommunityEvent, {
        currentSlug, communitySlug: "faceless", expectedUpdatedAt: shared.updatedAt, [legacyField]: [],
      }), /use the lineup field/i);
    }
    assert.equal((await owner.query(api.events.getEditableBySlug, { slug: currentSlug }))?.lineup[0]?.performers?.length, 2);
    await owner.mutation(api.events.updateCommunityEvent, {
      currentSlug, communitySlug: "faceless", sharedLineup: true, expectedUpdatedAt: shared.updatedAt, lineup: [],
    });
    assert.equal((await owner.query(api.events.getEditableBySlug, { slug: currentSlug }))?.lineup.length, 0);
    const restApi = { actorKind: "personal_api_token" as const, ownerUserId: userId, currentSlug };
    await t.mutation(internal.events.updateCommunityEventForApiOwner, {
      ...restApi, lineup: [{ clientKey: "api-set", position: 0, performerLabel: "Two DJs", startAt, performers: [{ label: "One" }, { label: "Two" }] }],
    });
    await t.mutation(internal.events.updateCommunityEventForApiOwner, {
      ...restApi, lineup: [], sharedLineup: true,
    });
    assert.equal((await owner.query(api.events.getEditableBySlug, { slug: currentSlug }))?.lineup.length, 0);
  });

  it("counts preserved hidden participants against the event cap", async () => {
    const t = convexTest({ schema, modules });
    const { identity } = await seedOwnedCommunity(t);
    const startAt = NOW + 3_600_000;
    const profiles = await t.run(async (ctx) => Promise.all(
      Array.from({ length: 81 }, (_, index) => ctx.db.insert("profiles", {
        profileType: "person",
        slug: `cap-dj-${index}`,
        displayName: `Cap DJ ${index}`,
        sortName: `cap dj ${index}`,
        aliases: [],
        tags: [],
        claimState: "unclaimed",
        publicationState: "published",
        publicSurfacingState: "public",
        creationSource: "community",
        person: { roleTags: ["DJ"] },
        updatedAt: NOW,
      })),
    ));
    const participantLinks = profiles.slice(0, 80).map((_, index) => ({
      personSlug: `cap-dj-${index}`,
      roleLabel: "DJ",
    }));
    const created = await t.withIdentity(identity).mutation(api.events.createCommunityEvent, {
      title: "Participant cap event",
      communitySlug: "faceless",
      startAt,
      participantLinks,
    });

    await t.run((ctx) => ctx.db.patch(profiles[0]!, { publicSurfacingState: "opted_out" }));

    await assert.rejects(
      t.withIdentity(identity).mutation(api.events.updateCommunityEvent, {
        currentSlug: created.slug,
        title: "Participant cap event",
        communitySlug: "faceless",
        startAt,
        participantLinks: profiles.slice(1).map((_, index) => ({
          personSlug: `cap-dj-${index + 1}`,
          roleLabel: "DJ",
        })),
      }),
      /at most 80 unique profiles/i,
    );

    const stored = await t.run((ctx) => ctx.db
      .query("eventParticipants")
      .withIndex("by_eventId", (query) => query.eq("eventId", created.eventId))
      .collect());
    assert.equal(stored.length, 80);
    assert.equal(stored.some((row) => row.personProfileId === profiles[0]), true);
  });

  it("keeps a published event online when an atomic unpublish-and-save fails", async () => {
    const t = convexTest({ schema, modules });
    const { identity } = await seedOwnedCommunity(t);
    const startAt = NOW + 86_400_000;
    const created = await t.withIdentity(identity).mutation(api.events.createCommunityEvent, {
      title: "Atomic event",
      communitySlug: "faceless",
      startAt,
    });
    await t.withIdentity(identity).mutation(api.events.setCommunityEventPublished, {
      currentSlug: created.slug,
      published: true,
    });

    await assert.rejects(
      t.withIdentity(identity).mutation(api.events.updateCommunityEvent, {
        currentSlug: created.slug,
        published: false,
        title: "Broken draft edit",
        communitySlug: "faceless",
        startAt,
        participantLinks: [{ personSlug: "missing-performer" }],
      }),
      /person profile/i,
    );
    assert.equal(
      (await t.query(api.events.getPublicBySlug, { slug: created.slug }))?.title,
      "Atomic event",
    );

    await t.withIdentity(identity).mutation(api.events.updateCommunityEvent, {
      currentSlug: created.slug,
      published: false,
      title: "Saved private draft",
      communitySlug: "faceless",
      startAt,
    });
    assert.equal(await t.query(api.events.getPublicBySlug, { slug: created.slug }), null);
    assert.equal(
      (await t.withIdentity(identity).query(api.events.getEditableBySlug, { slug: created.slug }))
        ?.title,
      "Saved private draft",
    );
  });
});
