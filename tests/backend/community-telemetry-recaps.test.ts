import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { convexTest } from "convex-test";

import { api, internal } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import {
  connectPublicGroup,
  finishImmediateSchedules,
  grantVisibilityOwner,
  identity,
  modules,
  registerAccount,
  schema,
  seedCommunity,
} from "./_communityTelemetryFixture";

describe("community telemetry control plane", () => {
  it("pages large event recaps across a shared observation timestamp", async () => {
    const t = convexTest({ schema, modules });
    const communityProfileId = await seedCommunity(t);
    await registerAccount(t);
    const integrationId = await connectPublicGroup(t);
    const startAt = Date.now() + 60_000;
    const eventId = await t.run(async ctx => {
      const eventId = await ctx.db.insert("events", {
        slug: "paged-recap", title: "Paged recap", sortTitle: "paged recap",
        startAt, endAt: startAt + 3 * 60_000,
        communityProfileId, sourceType: "manual", sourceLabel: "test",
        eventStatus: "scheduled", publicationState: "published", publishedAt: Date.now(), updatedAt: Date.now(),
      });
      const sessionIds: Id<"instanceSessions">[] = [];
      for (let index = 0; index < 200; index += 1) {
        const sessionId = await ctx.db.insert("instanceSessions", {
          integrationId, communityProfileId, providerInstanceId: `paged-session-${index}`,
          providerLocation: `wrld_paged:paged-session-${index}`, vrchatWorldId: "wrld_paged",
          source: "first_party", state: "closed", openedAt: startAt,
          lastObservedAt: startAt + 2 * 60_000, closedAt: startAt + 3 * 60_000,
          consecutiveMisses: 2, updatedAt: startAt + 3 * 60_000,
        });
        sessionIds.push(sessionId);
        await ctx.db.insert("eventInstanceAssociations", {
          eventId, sessionId, communityProfileId, source: "manual", confidence: 1,
          state: "confirmed", createdAt: startAt, updatedAt: startAt,
        });
      }
      for (let index = 0; index < 205; index += 1) {
        await ctx.db.insert("instancePopulationObservations", {
          integrationId, sessionId: sessionIds[index % 200]!, idempotencyKey: `paged-recap-${index}`,
          providerInstanceId: `paged-session-${index % 200}`, vrchatWorldId: "wrld_paged",
          population: index < 200 ? 1 : 1000, observedAt: startAt + 60_000,
          source: "first_party", collectorVersion: "test-v1", coverageState: "observed", fencingToken: 1,
        });
      }
      await ctx.db.insert("instancePopulationObservations", {
        integrationId, sessionId: sessionIds[0]!, idempotencyKey: "paged-recap-later",
        providerInstanceId: "paged-session-0", vrchatWorldId: "wrld_paged",
        population: 5, observedAt: startAt + 2 * 60_000,
        source: "first_party", collectorVersion: "test-v1", coverageState: "observed", fencingToken: 1,
      });
      return eventId;
    });
    const initial = await t.mutation(internal.communityTelemetry.recomputeRollup, {
      communityProfileId, eventId, grain: "event", bucketStartAt: startAt, bucketEndAt: startAt + 3 * 60_000,
    });
    assert.equal(initial, null, "a recap beyond one page should continue outside the first mutation");
    await t.run(ctx => ctx.db.patch(eventId, { endAt: startAt + 4 * 60_000 }));
    await finishImmediateSchedules(t);
    assert.equal(await t.run(ctx => ctx.db.query("communityTelemetryRollups")
      .withIndex("by_eventId_rollupVersion", q => q.eq("eventId", eventId).eq("rollupVersion", "community-telemetry-v2"))
      .first()), null, "a job queued before a boundary edit must not publish its partial state");
    const replacement = await t.mutation(internal.communityTelemetry.recomputeRollup, {
      communityProfileId, eventId, grain: "event", bucketStartAt: startAt, bucketEndAt: startAt + 3 * 60_000,
    });
    assert.equal(replacement, null);
    await t.run(ctx => ctx.db.patch(eventId, { recapEndAt: startAt + 5 * 60_000 }));
    await finishImmediateSchedules(t);
    assert.equal(await t.run(ctx => ctx.db.query("communityTelemetryRollups").withIndex("by_eventId_rollupVersion", q => q.eq("eventId", eventId)).first()), null, "an old continuation cannot publish after an override edit");
    await t.mutation(internal.communityTelemetry.recomputeRollup, { communityProfileId, eventId, grain: "event", bucketStartAt: startAt, bucketEndAt: startAt + 3 * 60_000 });
    await finishImmediateSchedules(t);
    const rollup = await t.run(ctx => ctx.db.query("communityTelemetryRollups")
      .withIndex("by_eventId_rollupVersion", q => q.eq("eventId", eventId).eq("rollupVersion", "community-telemetry-v2"))
      .first());
    assert.equal(rollup?.peakConcurrency, 200);
    assert.equal(rollup?.currentPopulation, 5);
    assert.equal(rollup?.playerMinutes, 102.5);
    assert.equal(rollup?.activeInstanceCount, 200);
    assert.equal(rollup?.worldDistribution[0]?.samples, 201);

    const additionalSessionId = await t.run(async ctx => {
      const sessionId = await ctx.db.insert("instanceSessions", {
        integrationId, communityProfileId, providerInstanceId: "later-associated",
        providerLocation: "wrld_paged:later-associated", vrchatWorldId: "wrld_paged",
        source: "first_party", state: "closed", openedAt: startAt,
        lastObservedAt: startAt + 2 * 60_000, closedAt: startAt + 3 * 60_000,
        consecutiveMisses: 2, updatedAt: startAt + 3 * 60_000,
      });
      await ctx.db.insert("instancePopulationObservations", {
        integrationId, sessionId, idempotencyKey: "later-associated-observation",
        providerInstanceId: "later-associated", vrchatWorldId: "wrld_paged",
        population: 7, observedAt: startAt + 2 * 60_000,
        source: "first_party", collectorVersion: "test-v1", coverageState: "observed", fencingToken: 1,
      });
      const authority = await ctx.db.query("communityAuthorities")
        .withIndex("by_communityProfileId_state", q => q.eq("communityProfileId", communityProfileId).eq("state", "active"))
        .first();
      await ctx.db.patch(authority!._id, { capabilities: ["manage_events"] });
      return sessionId;
    });
    await t.mutation(internal.communityTelemetry.recomputeRollup, {
      communityProfileId, eventId, grain: "event", bucketStartAt: startAt, bucketEndAt: startAt + 4 * 60_000,
    });
    await t.withIdentity(identity).mutation(api.communityTelemetry.associateEventInstance, {
      communitySlug: "faceless", eventId, sessionId: additionalSessionId,
    });
    await finishImmediateSchedules(t);
    const afterAssociation = await t.run(ctx => ctx.db.query("communityTelemetryRollups")
      .withIndex("by_eventId_rollupVersion", q => q.eq("eventId", eventId).eq("rollupVersion", "community-telemetry-v2"))
      .first());
    assert.equal(afterAssociation?.currentPopulation, 12);
    assert.equal(afterAssociation?.playerMinutes, 106);
    assert.equal(afterAssociation?.activeInstanceCount, 200);
    assert.equal(afterAssociation?.worldDistribution[0]?.samples, 202);
  });

  it("pages recent event work to refresh confirmed rollups and create suggestions", async () => {
    const t = convexTest({ schema, modules });
    const communityProfileId = await seedCommunity(t);
    await registerAccount(t);
    const integrationId = await connectPublicGroup(t);
    const eventNow = await t.run(async (ctx) => {
      const integration = await ctx.db.get(integrationId);
      assert.ok(integration);
      return (integration.telemetryEpochStartedAt ?? integration.createdAt) + 3 * 60 * 60_000;
    });
    const seeded = await t.run(async (ctx) => {
      const worldId = await ctx.db.insert("worlds", {
        slug: "event-work-world",
        displayName: "Event Work World",
        sortName: "event work world",
        tags: [],
        vrchatWorldId: "wrld_00000000-0000-4000-8000-000000000001",
        visibilityStatus: "public",
        platformCompatibility: [],
        media: [],
        creatorAttributions: [],
        outboundLinks: [],
        publicationState: "published",
        creationSource: "self",
        updatedAt: eventNow,
      });
      const createEvent = (slug: string, startAt: number) => ctx.db.insert("events", {
        slug,
        title: slug,
        sortTitle: slug,
        startAt,
        endAt: startAt + 30 * 60_000,
        communityProfileId,
        sourceType: "manual" as const,
        sourceLabel: "test",
        eventStatus: "scheduled" as const,
        publicationState: "published" as const,
        publishedAt: eventNow,
        updatedAt: eventNow,
      });
      await createEvent("first-unassociated", eventNow - 2 * 60 * 60_000);
      const confirmedEventId = await createEvent("second-confirmed", eventNow - 60 * 60_000);
      const suggestionEventId = await createEvent("third-suggestion", eventNow - 30 * 60_000);
      await ctx.db.insert("eventWorlds", {
        eventId: suggestionEventId,
        worldId,
        eventStartAt: eventNow - 30 * 60_000,
        eventEndAt: eventNow,
        eventPublicationState: "published",
        eventStatus: "scheduled",
        sourceType: "manual",
        confidence: 1,
        confirmationState: "confirmed",
        confirmedAt: eventNow,
        updatedAt: eventNow,
      });
      const confirmedSessionId = await ctx.db.insert("instanceSessions", {
        integrationId,
        communityProfileId,
        providerInstanceId: "confirmed~group(grp_example)",
        providerLocation: "wrld_00000000-0000-4000-8000-000000000001:confirmed~group(grp_example)",
        vrchatWorldId: "wrld_00000000-0000-4000-8000-000000000001",
        worldId,
        source: "first_party",
        state: "closed",
        openedAt: eventNow - 60 * 60_000,
        lastObservedAt: eventNow - 45 * 60_000,
        closedAt: eventNow - 30 * 60_000,
        consecutiveMisses: 2,
        updatedAt: eventNow - 30 * 60_000,
      });
      const suggestionSessionId = await ctx.db.insert("instanceSessions", {
        integrationId,
        communityProfileId,
        providerInstanceId: "suggestion~group(grp_example)",
        providerLocation: "wrld_00000000-0000-4000-8000-000000000001:suggestion~group(grp_example)",
        vrchatWorldId: "wrld_00000000-0000-4000-8000-000000000001",
        worldId,
        source: "first_party",
        state: "closed",
        openedAt: eventNow - 40 * 60_000,
        lastObservedAt: eventNow - 10 * 60_000,
        closedAt: eventNow - 10 * 60_000,
        consecutiveMisses: 2,
        updatedAt: eventNow - 10 * 60_000,
      });
      await ctx.db.insert("instancePopulationObservations", {
        integrationId,
        sessionId: confirmedSessionId,
        idempotencyKey: "confirmed-event-point",
        providerInstanceId: "confirmed~group(grp_example)",
        vrchatWorldId: "wrld_00000000-0000-4000-8000-000000000001",
        population: 8,
        observedAt: eventNow - 45 * 60_000,
        source: "first_party",
        collectorVersion: "test-v1",
        coverageState: "observed",
        fencingToken: 1,
      });
      await ctx.db.insert("eventInstanceAssociations", {
        eventId: confirmedEventId,
        sessionId: confirmedSessionId,
        communityProfileId,
        source: "manual",
        confidence: 1,
        state: "confirmed",
        createdAt: eventNow,
        updatedAt: eventNow,
      });
      return { confirmedEventId, suggestionEventId, suggestionSessionId };
    });

    const firstPage = await t.mutation(
      internal.communityTelemetry.scheduleTelemetryEventWorkForCommunity,
      { communityProfileId, now: eventNow, limit: 1 },
    );
    assert.equal(firstPage.events, 1);
    assert.equal(firstPage.isDone, false);
    await finishImmediateSchedules(t);
    const result = await t.run(async (ctx) => ({
      confirmedRollup: await ctx.db.query("communityTelemetryRollups")
        .withIndex("by_eventId_rollupVersion", (query) =>
          query.eq("eventId", seeded.confirmedEventId).eq("rollupVersion", "community-telemetry-v2"),
        )
        .first(),
      suggestion: await ctx.db.query("eventInstanceAssociations")
        .withIndex("by_eventId_state", (query) =>
          query.eq("eventId", seeded.suggestionEventId).eq("state", "suggested"),
        )
        .first(),
    }));
    assert.equal(result.confirmedRollup?.peakConcurrency, 8);
    assert.equal(result.suggestion?.sessionId, seeded.suggestionSessionId);
  });
});


it("automatic recap tails, canonical overrides and current-session deduplication", async () => {
  const t = convexTest({ schema, modules });
  const communityProfileId = await seedCommunity(t);
  await grantVisibilityOwner(t);
  await registerAccount(t);
  const integrationId = await connectPublicGroup(t);
  const startAt = Date.now() + 60_000;
  const { eventId, sessionId } = await t.run(async ctx => {
    const eventId = await ctx.db.insert("events", { slug: "tail-event", title: "Tail", sortTitle: "tail", startAt, endAt: startAt + 60_000,
      communityProfileId, sourceType: "manual", sourceLabel: "test", eventStatus: "scheduled", publicationState: "published", updatedAt: startAt });
    const sessionId = await ctx.db.insert("instanceSessions", { integrationId, communityProfileId, providerInstanceId: "tail", providerLocation: "wrld_tail:tail", vrchatWorldId: "wrld_tail", source: "first_party", state: "closed", openedAt: startAt, lastObservedAt: startAt + 180_000, closedAt: startAt + 60_000, consecutiveMisses: 0, updatedAt: startAt });
    await ctx.db.insert("eventInstanceAssociations", { eventId, sessionId, communityProfileId, source: "manual", confidence: 1, state: "confirmed", createdAt: startAt, updatedAt: startAt });
    for (const offset of [0, 60_000, 120_000, 180_000]) await ctx.db.insert("instancePopulationObservations", { integrationId, sessionId, idempotencyKey: `tail-${offset}`, providerInstanceId: "tail", vrchatWorldId: "wrld_tail", population: offset === 180_000 ? 20 : 10, observedAt: startAt + offset, source: "first_party", collectorVersion: "test", coverageState: "observed", fencingToken: 1 });
    return { eventId, sessionId };
  });
  const args = { communityProfileId, eventId, grain: "event" as const, bucketStartAt: startAt, bucketEndAt: startAt + 60_000 };
  const id = await t.mutation(internal.communityTelemetry.recomputeRollup, args);
  assert.ok(id);
  assert.equal((await t.run(ctx => ctx.db.get(id)))?.bucketEndAt, startAt + 180_001);
  assert.equal((await t.run(ctx => ctx.db.get(id)))?.peakConcurrency, 20);
  await t.withIdentity(identity).mutation(api.communityTelemetry.setPublicMetric, { communitySlug: "faceless", metric: "eventRecaps", enabled: true });
  const publicRecap = await t.query(api.communityTelemetry.getPublicForCommunity, { communitySlug: "faceless", now: startAt + 240000 });
  const publishedRecap = publicRecap?.eventRecaps?.[0];
  assert.ok(publishedRecap);
  assert.equal(publishedRecap.endAt, startAt + 180001);
  assert.equal(publishedRecap.peakConcurrency, 20);
  assert.equal("instanceHistory" in publicRecap!, false);
  assert.equal((await t.query(api.events.getPublicBySlug, { slug: "tail-event" }))?.endAt, startAt + 60000);
  await t.withIdentity(identity).mutation(api.communityTelemetry.setPublicMetric, { communitySlug: "faceless", metric: "eventRecaps", enabled: false });
  assert.equal((await t.query(api.communityTelemetry.getPublicForCommunity, { communitySlug: "faceless", now: startAt + 240000 }))?.eventRecaps, undefined);
  await assert.rejects(t.mutation(api.communityTelemetry.setEventRecapEnd, { communitySlug: "faceless", eventId, endAt: startAt + 120_000 }), /access|signed/i);
  for (const endAt of [startAt, startAt - 1, startAt + 94 * 86400_000, Infinity])
    await assert.rejects(t.withIdentity(identity).mutation(api.communityTelemetry.setEventRecapEnd, { communitySlug: "faceless", eventId, endAt }), /range|window|finite/i);
  await t.withIdentity(identity).mutation(api.communityTelemetry.setEventRecapEnd, { communitySlug: "faceless", eventId, endAt: startAt + 120_000 });
  await t.mutation(internal.communityTelemetry.recomputeRollup, args);
  assert.equal((await t.run(ctx => ctx.db.get(id)))?.bucketEndAt, startAt + 120_000);
  assert.equal((await t.run(ctx => ctx.db.get(eventId)))?.endAt, startAt + 60_000);
  await t.withIdentity(identity).mutation(api.communityTelemetry.setEventRecapEnd, { communitySlug: "faceless", eventId, endAt: null });
  assert.equal(await t.mutation(internal.communityTelemetry.recomputeRollup, args), id);
  assert.equal((await t.run(ctx => ctx.db.get(id)))?.bucketEndAt, startAt + 180_001);
  // Alias confirmations refer to the same canonical session and never duplicate its samples.
  await t.run(async ctx => {
    const { _id, _creationTime, ...session } = (await ctx.db.get(sessionId))!;
    const alias = await ctx.db.insert("instanceSessions", { ...session, mergedIntoSessionId: sessionId });
    await ctx.db.insert("eventInstanceAssociations", { eventId, sessionId: alias, communityProfileId, source: "manual", confidence: 1, state: "confirmed", createdAt: startAt, updatedAt: startAt });
  });
  await t.mutation(internal.communityTelemetry.recomputeRollup, args);
  assert.equal((await t.run(ctx => ctx.db.get(id)))?.peakConcurrency, 20);
  await t.withIdentity(identity).mutation(api.communityTelemetry.setEventRecapEnd, { communitySlug: "faceless", eventId, endAt: startAt + 300_000 });
  await t.mutation(internal.communityTelemetry.recomputeRollup, args);
  const extended = await t.run(ctx => ctx.db.get(id));
  assert.ok(extended);
  assert.equal(extended.playerMinutes, 35);
  assert.equal(extended.coverageRatio, 0.6, "the unobserved manual extension remains unknown");
  await t.withIdentity(identity).mutation(api.communityTelemetry.setEventRecapEnd, { communitySlug: "faceless", eventId, endAt: null });
  await t.run(ctx => ctx.db.patch(eventId, { endAt: undefined }));
  await t.mutation(internal.communityTelemetry.recomputeRollup, args);
  assert.equal((await t.run(ctx => ctx.db.get(id)))?.bucketEndAt, startAt + 6 * 3600_000);
  const owner = t.withIdentity(identity);
  const recaps = await owner.query(api.clubAnalytics.listEventRecaps, { communitySlug: "faceless", startAt: startAt - 1000, endAt: startAt + 86400_000, paginationOpts: { numItems: 5, cursor: null } });
  const editableRecap = recaps.page[0];
  assert.ok(editableRecap);
  assert.equal(editableRecap.canEdit, true);
  assert.equal(editableRecap.recapEndAt, null);
  assert.equal(editableRecap.scheduledEndAt, null);
  assert.equal(editableRecap.effectiveEndAt, startAt + 6 * 3600_000);
  await t.run(async ctx => {
    const owners = await ctx.db.query("profileOwners").withIndex("by_profileId_state", q => q.eq("profileId", communityProfileId).eq("state", "active")).collect();
    for (const row of owners) await ctx.db.delete(row._id);
  });
  const viewer = await owner.query(api.clubAnalytics.listEventRecaps, { communitySlug: "faceless", startAt: startAt - 1000, endAt: startAt + 86400_000, paginationOpts: { numItems: 5, cursor: null } });
  assert.equal(viewer.page[0]?.canEdit, false);
  await assert.rejects(owner.mutation(api.communityTelemetry.setEventRecapEnd, { communitySlug: "faceless", eventId, endAt: null }), /access/i);
  await t.run(ctx => ctx.db.patch(sessionId, { openedAt: 0 }));
  await t.mutation(internal.communityTelemetry.recomputeRollup, args);
  assert.equal(await t.run(ctx => ctx.db.get(id)), null);
});


it("paged recaps publish pinned prefixes under incoming polls and coalesced scheduler refreshes", async test => {
  let now = Date.now();
  test.mock.method(Date, "now", () => now);
  test.mock.timers.enable({ apis: ["setTimeout"] });
  const t = convexTest({ schema, modules });
  const communityProfileId = await seedCommunity(t);
  const collectorAccountId = await registerAccount(t);
  const integrationId = await connectPublicGroup(t);
  const startAt = now + 1000;
  const { eventId, sessionId } = await t.run(async ctx => {
    const eventId = await ctx.db.insert("events", { title: "Continuous tail", sortTitle: "continuous tail", startAt, endAt: startAt + 60_000, communityProfileId, sourceType: "manual", sourceLabel: "test", eventStatus: "scheduled", publicationState: "published", updatedAt: now });
    const sessionId = await ctx.db.insert("instanceSessions", { integrationId, communityProfileId, providerInstanceId: "continuous", providerLocation: "wrld_continuous:continuous", vrchatWorldId: "wrld_continuous", source: "first_party", state: "open", openedAt: startAt, lastObservedAt: startAt + 249_000, consecutiveMisses: 0, updatedAt: now });
    await ctx.db.insert("eventInstanceAssociations", { eventId, sessionId, communityProfileId, source: "manual", confidence: 1, state: "confirmed", createdAt: now, updatedAt: now });
    for (let index = 0; index < 250; index++) await ctx.db.insert("instancePopulationObservations", { integrationId, sessionId, idempotencyKey: `continuous-${index}`, providerInstanceId: "continuous", vrchatWorldId: "wrld_continuous", population: 10, observedAt: startAt + index * 1000, source: "first_party", collectorVersion: "test", coverageState: "observed", fencingToken: 1 });
    return { eventId, sessionId };
  });
  now = startAt + 300_000;
  const [claim] = (await t.mutation(internal.communityTelemetry.claimDueAssignments, { collectorAccountId, workerId: "continuous", now, leaseMs: 2_000_000 })).assignments;
  assert.ok(claim);
  const args = { integrationId, communityProfileId, eventId, grain: "event" as const, bucketStartAt: startAt, bucketEndAt: startAt + 60_000 };
  await t.mutation(internal.communityTelemetry.recomputeRollup, args);
  const job = await t.run(ctx => ctx.db.query("communityTelemetryEventRecapJobs").first());
  assert.ok(job?.cursor);
  for (let round = 0; round < 2; round++) {
    now += 1000;
    await t.mutation(internal.communityTelemetry.ingestAggregatePoll, { integrationId, collectorAccountId, workerId: "continuous", fencingToken: claim.fencingToken, collectorVersion: "test", source: "first_party", groupMemberCount: 50, nextPollAt: now + 60_000, now, pollId: `continuous-poll-${round}`, observedAt: now, instances: [{ providerInstanceId: "continuous", providerLocation: "wrld_continuous:continuous", vrchatWorldId: "wrld_continuous", population: 20 }] });
    assert.ok(await t.run(ctx => ctx.db.get(job._id)), "ingest must not delete active progress");
    const before = await t.run(ctx => ctx.db.get(job._id));
    await t.mutation(internal.communityTelemetry.recomputeRollup, args);
    assert.equal((await t.run(ctx => ctx.db.get(job._id)))?.cursor, before?.cursor, "periodic refresh must preserve the cursor");
    await t.mutation(internal.communityTelemetry.advanceEventRecapPage, { jobId: job._id });
  }
  const published = await t.run(ctx => ctx.db.query("communityTelemetryRollups").first());
  assert.equal(published?.bucketEndAt, startAt + 249_001);
  assert.equal(published?.peakConcurrency, 10);
  const catchup = await t.run(async ctx => (await ctx.db.system.query("_scheduled_functions").collect()).filter(fn => fn.name.includes("recomputeRollup")));
  assert.ok(catchup.length >= 3, "completion queues catch-up after refreshes arrived");
  await t.mutation(internal.communityTelemetry.recomputeRollup, args);
  let latest = await t.run(ctx => ctx.db.query("communityTelemetryEventRecapJobs").first());
  assert.ok(latest);
  for (let page = 0; latest && page < 5; page++) {
    await t.mutation(internal.communityTelemetry.advanceEventRecapPage, { jobId: latest._id });
    latest = await t.run(ctx => ctx.db.query("communityTelemetryEventRecapJobs").first());
  }
  assert.equal((await t.run(ctx => ctx.db.get(published!._id)))?.bucketEndAt, now + 1);
  // A genuinely late in-window row needs a complete catch-up even when the end stays fixed.
  await t.run(ctx => ctx.db.patch(eventId, { recapEndAt: startAt + 249_000 }));
  await t.mutation(internal.communityTelemetry.recomputeRollup, args);
  const fixed = await t.run(ctx => ctx.db.query("communityTelemetryEventRecapJobs").first());
  assert.ok(fixed);
  const beforeOutside = await t.run(async ctx => (await ctx.db.system.query("_scheduled_functions").collect()).filter(fn => fn.name.includes("recomputeRollup")).length);
  now = startAt + 700_000;
  await t.mutation(internal.communityTelemetry.ingestAggregatePoll, { integrationId, collectorAccountId, workerId: "continuous", fencingToken: claim.fencingToken, collectorVersion: "test", source: "first_party", groupMemberCount: 50, nextPollAt: now + 60_000, now, pollId: "outside-fixed", observedAt: startAt + 700_000, instances: [{ providerInstanceId: "continuous", providerLocation: "wrld_continuous:continuous", vrchatWorldId: "wrld_continuous", population: 25 }] });
  assert.equal((await t.run(ctx => ctx.db.get(fixed._id)))?.cursor, fixed.cursor);
  const beforeLate = await t.run(async ctx => (await ctx.db.system.query("_scheduled_functions").collect()).filter(fn => fn.name.includes("recomputeRollup")).length);
  assert.equal(beforeLate, beforeOutside, "out-of-range fixed-cutoff observations do not schedule recalculation");
  // An explicit historical insertion/recompute models a late retained row; live ingest keeps its existing out-of-order policy.
  await t.run(ctx => ctx.db.insert("instancePopulationObservations", { integrationId, sessionId, idempotencyKey: "late-in-window", providerInstanceId: "continuous", vrchatWorldId: "wrld_continuous", population: 50, observedAt: startAt + 500, source: "first_party", collectorVersion: "test", coverageState: "observed", fencingToken: 1 }));
  await t.mutation(internal.communityTelemetry.recomputeRollup, args);
  assert.equal((await t.run(ctx => ctx.db.get(fixed._id)))?.refreshRequested, true, "same-window requests retain a catch-up for late source rows");
  await t.mutation(internal.communityTelemetry.advanceEventRecapPage, { jobId: fixed._id });
  await t.mutation(internal.communityTelemetry.advanceEventRecapPage, { jobId: fixed._id });
  await t.mutation(internal.communityTelemetry.recomputeRollup, args);
  const catchupFixed = await t.run(ctx => ctx.db.query("communityTelemetryEventRecapJobs").first());
  assert.ok(catchupFixed);
  await t.mutation(internal.communityTelemetry.advanceEventRecapPage, { jobId: catchupFixed._id });
  await t.mutation(internal.communityTelemetry.advanceEventRecapPage, { jobId: catchupFixed._id });
  assert.equal((await t.run(ctx => ctx.db.get(published!._id)))?.peakConcurrency, 50);
  await t.mutation(internal.communityTelemetry.recomputeRollup, args);
  const edited = await t.run(ctx => ctx.db.query("communityTelemetryEventRecapJobs").first());
  assert.ok(edited);
  await t.mutation(internal.communityTelemetry.recomputeRollup, args);
  await t.run(ctx => ctx.db.patch(eventId, { recapEndAt: startAt + 200_000 }));
  await t.mutation(internal.communityTelemetry.advanceEventRecapPage, { jobId: edited._id });
  assert.equal(await t.run(ctx => ctx.db.get(edited._id)), null, "cutoff edits still reject coalesced obsolete jobs");
  assert.equal((await t.run(ctx => ctx.db.get(published!._id)))?.bucketEndAt, startAt + 249_000);
});


it("invalid desired recap windows preserve independent schedule edits and explicit cutoff recovery", async test => {
  test.mock.timers.enable({ apis: ["setTimeout"] });
  const t = convexTest({ schema, modules });
  const communityProfileId = await seedCommunity(t);
  await grantVisibilityOwner(t);
  await registerAccount(t);
  const integrationId = await connectPublicGroup(t);
  const startAt = Date.now() + 1000;
  const ids = await t.run(async ctx => {
    const ids: Id<"events">[] = [];
    for (const slug of ["cutoff-recovery", "healthy-recap"]) {
      const eventId = await ctx.db.insert("events", { slug, title: slug, sortTitle: slug, startAt, endAt: startAt + 180_000, communityProfileId, sourceType: "community", sourceLabel: "test", eventStatus: "scheduled", publicationState: "published", updatedAt: startAt });
      const sessionId = await ctx.db.insert("instanceSessions", { integrationId, communityProfileId, providerInstanceId: slug, providerLocation: `wrld_recovery:${slug}`, vrchatWorldId: "wrld_recovery", source: "first_party", state: "open", openedAt: startAt, lastObservedAt: startAt + 120_000, consecutiveMisses: 0, updatedAt: startAt });
      await ctx.db.insert("eventInstanceAssociations", { eventId, sessionId, communityProfileId, source: "manual", confidence: 1, state: "confirmed", createdAt: startAt, updatedAt: startAt });
      for (const offset of [0, 60_000, 120_000]) await ctx.db.insert("instancePopulationObservations", { integrationId, sessionId, idempotencyKey: `${slug}-${offset}`, providerInstanceId: slug, vrchatWorldId: "wrld_recovery", population: 10, observedAt: startAt + offset, source: "first_party", collectorVersion: "test", coverageState: "observed", fencingToken: 1 });
      ids.push(eventId);
    }
    return ids;
  });
  const owner = t.withIdentity(identity);
  const recapArgs = (eventId: Id<"events">) => ({ integrationId, eventId, grain: "event" as const, bucketStartAt: startAt, bucketEndAt: startAt + 180_000 });
  await owner.mutation(api.communityTelemetry.setEventRecapEnd, { communitySlug: "faceless", eventId: ids[0]!, endAt: startAt + 60_000 });
  for (const eventId of ids) await t.mutation(internal.communityTelemetry.recomputeRollup, recapArgs(eventId));
  await owner.mutation(api.events.updateCommunityEvent, { currentSlug: "cutoff-recovery", communitySlug: "faceless", startAt: startAt + 120_000, endAt: startAt + 180_000, timezone: "UTC" });
  assert.equal((await t.run(ctx => ctx.db.get(ids[0]!)))?.recapEndAt, startAt + 60_000, "schedule edits preserve the explicit cutoff");
  const read = () => owner.query(api.clubAnalytics.listEventRecaps, { communitySlug: "faceless", startAt: startAt - 1000, endAt: startAt + 86400_000, paginationOpts: { numItems: 10, cursor: null } });
  let page = await read();
  assert.equal(page.page.length, 2);
  const invalid = page.page.find(row => row.eventId === ids[0]);
  assert.equal(invalid?.canEdit, true);
  assert.equal(invalid?.effectiveEndAt, null);
  assert.equal(invalid?.endAt, startAt + 60_000, "persisted metrics retain their original range");
  await assert.rejects(t.mutation(internal.communityTelemetry.recomputeRollup, recapArgs(ids[0]!)), /supported range/);
  await owner.mutation(api.communityTelemetry.setEventRecapEnd, { communitySlug: "faceless", eventId: ids[0]!, endAt: null });
  assert.equal((await read()).page.find(row => row.eventId === ids[0])?.effectiveEndAt, startAt + 180_000);
  await t.run(ctx => ctx.db.patch(ids[0]!, { recapEndAt: Infinity }));
  page = await read();
  assert.equal(page.page.length, 2, "an invalid imported cutoff cannot hide the healthy row or recovery editor");
  assert.equal(page.page.find(row => row.eventId === ids[0])?.effectiveEndAt, null);
  await owner.mutation(api.communityTelemetry.setEventRecapEnd, { communitySlug: "faceless", eventId: ids[0]!, endAt: startAt + 150_000 });
  assert.equal((await read()).page.find(row => row.eventId === ids[0])?.effectiveEndAt, startAt + 150_000);
  await owner.mutation(api.communityTelemetry.setEventRecapEnd, { communitySlug: "faceless", eventId: ids[0]!, endAt: null });
  await owner.mutation(api.events.updateCommunityEvent, { currentSlug: "cutoff-recovery", communitySlug: "faceless", startAt, endAt: startAt + 94 * 86400_000, timezone: "UTC" });
  assert.equal((await read()).page.find(row => row.eventId === ids[0])?.effectiveEndAt, null, "oversized automatic ranges preserve correction access");
  await assert.rejects(t.mutation(internal.communityTelemetry.recomputeRollup, recapArgs(ids[0]!)), /supported range/);
  await owner.mutation(api.communityTelemetry.setEventRecapEnd, { communitySlug: "faceless", eventId: ids[0]!, endAt: startAt + 180_000 });
  assert.equal((await read()).page.find(row => row.eventId === ids[0])?.effectiveEndAt, startAt + 180_000);
  await assert.rejects(owner.mutation(api.communityTelemetry.setEventRecapEnd, { communitySlug: "faceless", eventId: ids[0]!, endAt: null }), /supported range/);
  assert.equal((await t.run(ctx => ctx.db.get(ids[0]!)))?.recapEndAt, startAt + 180_000, "failed Automatic restoration preserves the explicit cutoff");
});


it("recap alias overflow preserves raw ingestion and records the skipped refresh", async test => {
  let now = Date.now();
  test.mock.method(Date, "now", () => now);
  test.mock.timers.enable({ apis: ["setTimeout"] });
  const t = convexTest({ schema, modules });
  await seedCommunity(t);
  const collectorAccountId = await registerAccount(t);
  const integrationId = await connectPublicGroup(t);
  const claim = (await t.mutation(internal.communityTelemetry.claimDueAssignments, { collectorAccountId, workerId: "alias-overflow", limit: 1, now })).assignments[0]!;
  const poll = () => ({ integrationId, collectorAccountId, workerId: "alias-overflow", fencingToken: claim.fencingToken, collectorVersion: "test", source: "first_party" as const,
    groupMemberCount: 50, now, observedAt: now, nextPollAt: now + 60000, pollId: String(now),
    instances: [{ providerInstanceId: "overflow", providerLocation: "wrld_overflow:overflow", vrchatWorldId: "wrld_overflow", population: 11, userCount: 11, queueSize: 0, platforms: { standalonewindows: 11 } }] });
  await t.mutation(internal.communityTelemetry.ingestAggregatePoll, poll());
  const sessionId = await t.run(async ctx => {
    const session = (await ctx.db.query("instanceSessions").first())!;
    const { _id, _creationTime, ...fields } = session;
    for (let index = 0; index < 1001; index++) await ctx.db.insert("instanceSessions", { ...fields, state: "closed", mergedIntoSessionId: _id });
    return _id;
  });
  now += 60000;
  await assert.doesNotReject(t.mutation(internal.communityTelemetry.ingestAggregatePoll, poll()));
  const rows = await t.run(ctx => ctx.db.query("instancePopulationObservations").withIndex("by_sessionId_observedAt", q => q.eq("sessionId", sessionId)).collect());
  assert.equal(rows.length, 2);
  assert.equal(rows[1]?.userCount, 11);
  assert.equal(rows[1]?.queueSize, 0);
  assert.equal((await t.run(ctx => ctx.db.get(integrationId)))?.lastSuccessfulObservationAt, now);
  assert.ok((await t.run(ctx => ctx.db.query("communityTelemetryAuditEvents").collect())).some(row => row.action === "recap.refresh" && row.result === "alias_limit"));
});
