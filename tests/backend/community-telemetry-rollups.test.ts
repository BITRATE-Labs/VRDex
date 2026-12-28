import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { convexTest } from "convex-test";

import { api, internal } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import {
  NOW,
  finishImmediateSchedules,
  connectPrivateGroup,
  grantVisibilityOwner,
  identity,
  modules,
  registerAccount,
  schema,
  seedCommunity,
} from "./_communityTelemetryFixture";
import { privateMetrics, publishedCommunity } from "./_communityRecords";

it('rollups preserve observed boundary time, reject outages and update the same bucket', async () => {
  const t = convexTest({ schema, modules });
  const communityProfileId = await seedCommunity(t);
  const integrationId = await t.run(async ctx => {
    const id = await ctx.db.insert('communityVrchatIntegrations', {
      communityProfileId, vrchatGroupId:'grp_example', groupVisibility:'public', joinPolicy:'free', state:'active',
      killSwitchEnabled:false, requestsPerMinute:30, leaseGeneration:0, publicMetrics:privateMetrics(),
      consecutiveFailures:0, telemetryEpochStartedAt:NOW-3600000, createdAt:NOW-3600000,updatedAt:NOW,
    });
    for(let n=-1;n<=61;n+=2) await ctx.db.insert('communityPopulationObservations', {
      integrationId:id,idempotencyKey:`boundary-${n}`,totalPopulation:10,activeInstanceCount:1,worldDistribution:[],
      observedAt:NOW+n*60000,source:'first_party',collectorVersion:'test',coverageState:'observed',fencingToken:1,
    });
    return id;
  });
  const args = {integrationId,grain:'hour' as const,bucketStartAt:NOW,bucketEndAt:NOW+3600000};
  const id = await t.mutation(internal.communityTelemetry.recomputeRollup,args);
  assert.equal((await t.run(ctx=>ctx.db.get(id)))?.playerMinutes,600);
  await t.run(ctx=>ctx.db.insert('collectionCoverageWindows',{integrationId,state:'degraded',startedAt:NOW+600000,endedAt:NOW+620000,updatedAt:NOW+620000,source:'first_party',collectorVersion:'test'}));
  assert.equal(await t.mutation(internal.communityTelemetry.recomputeRollup,args),id);
  const corrected = await t.run(ctx=>ctx.db.get(id));
  assert.equal(corrected?.playerMinutes,580);
  assert.equal(corrected?.rollupVersion,'community-telemetry-v2');
});

async function seedRollupWindow() {
  const t = convexTest({ schema, modules });
  const communityProfileId = await seedCommunity(t);
  await registerAccount(t);
  const integrationId = await connectPrivateGroup(t);
  const dayStart = Date.UTC(2030, 0, 2);
  const seeded = await t.run(async (ctx) => {
    const worldId = await ctx.db.insert("worlds", {
      slug: "telemetry-world",
      displayName: "Telemetry World",
      sortName: "telemetry world",
      tags: [],
      vrchatWorldId: "wrld_00000000-0000-4000-8000-000000000001",
      visibilityStatus: "public",
      platformCompatibility: [],
      media: [],
      creatorAttributions: [],
      outboundLinks: [],
      publicationState: "published",
      creationSource: "self",
      updatedAt: dayStart,
    });
    const eventWindow = {
      startAt: dayStart + 60_000, endAt: dayStart + 4 * 60_000, communityProfileId,
      sourceType: "manual", sourceLabel: "test", eventStatus: "scheduled", updatedAt: dayStart,
    } as const;
    const eventId = await ctx.db.insert("events", {
      ...eventWindow, slug: "telemetry-event", title: "Telemetry Event", sortTitle: "telemetry event",
      publicationState: "published", publishedAt: dayStart,
    });
    const conflictingEventId = await ctx.db.insert("events", {
      ...eventWindow, slug: "other-event", title: "Other Event", sortTitle: "other event",
      publicationState: "published", publishedAt: dayStart,
    });
    const draftEventId = await ctx.db.insert("events", {
      ...eventWindow, slug: "draft-telemetry-event", title: "Private Draft Event", sortTitle: "private draft event",
      publicationState: "draft_private",
    });
    await ctx.db.insert("eventWorlds", {
      eventId,
      worldId,
      eventStartAt: dayStart + 60_000,
      eventEndAt: dayStart + 4 * 60_000,
      eventPublicationState: "published",
      eventStatus: "scheduled",
      sourceType: "manual",
      confidence: 1,
      confirmationState: "confirmed",
      confirmedAt: dayStart,
      updatedAt: dayStart,
    });
    const sessions = [];
    for (const [index, providerInstanceId] of ["one", "two", "three"].entries()) {
      sessions.push(await ctx.db.insert("instanceSessions", {
        integrationId,
        communityProfileId,
        providerInstanceId: `${providerInstanceId}~group(grp_example)`,
        providerLocation: `wrld_00000000-0000-4000-8000-000000000001:${providerInstanceId}~group(grp_example)`,
        vrchatWorldId: "wrld_00000000-0000-4000-8000-000000000001",
        worldId,
        source: "first_party",
        state: "closed",
        openedAt: dayStart + 60_000 + index,
        lastObservedAt: dayStart + 3 * 60_000,
        closedAt: dayStart + 4 * 60_000,
        consecutiveMisses: 2,
        updatedAt: dayStart + 4 * 60_000,
      }));
    }
    await ctx.db.insert("communityPopulationObservations", {
      integrationId, idempotencyKey: "inside-day", totalPopulation: 5, activeInstanceCount: 1,
      worldDistribution: [], observedAt: dayStart + 1_000, source: "first_party",
      collectorVersion: "test-v1", coverageState: "observed", fencingToken: 1,
    });
    await ctx.db.insert("communityPopulationObservations", {
      integrationId, idempotencyKey: "next-day", totalPopulation: 99, activeInstanceCount: 1,
      worldDistribution: [], observedAt: dayStart + 24 * 60 * 60_000, source: "first_party",
      collectorVersion: "test-v1", coverageState: "observed", fencingToken: 1,
    });
    await ctx.db.insert("communityMemberCountObservations", {
      integrationId, communityProfileId, idempotencyKey: "member-inside", vrchatGroupId: "grp_00000000-0000-4000-8000-000000000001",
      memberCount: 100, observedAt: dayStart + 1_000, source: "first_party", collectorVersion: "test-v1", coverageState: "observed", fencingToken: 1,
    });
    await ctx.db.insert("communityMemberCountObservations", {
      integrationId, communityProfileId, idempotencyKey: "member-next-day", vrchatGroupId: "grp_00000000-0000-4000-8000-000000000001",
      memberCount: 999, observedAt: dayStart + 24 * 60 * 60_000, source: "first_party", collectorVersion: "test-v1", coverageState: "observed", fencingToken: 1,
    });
    for (const [sessionIndex, sessionId] of sessions.slice(0, 2).entries()) {
      for (const [pointIndex, population] of [6 + sessionIndex * 4, 8 + sessionIndex * 5].entries()) {
        await ctx.db.insert("instancePopulationObservations", {
          integrationId, sessionId, idempotencyKey: `session-${sessionIndex}-${pointIndex}`,
          providerInstanceId: `${sessionIndex}~group(grp_example)`, vrchatWorldId: "wrld_00000000-0000-4000-8000-000000000001",
          population, observedAt: dayStart + (pointIndex + 1) * 60_000, source: "first_party",
          collectorVersion: "test-v1", coverageState: "observed", fencingToken: 1,
        });
      }
    }
    return { eventId, conflictingEventId, draftEventId, sessions };
  });
  return { t, communityProfileId, integrationId, dayStart, seeded };
}

type RollupScenario = Awaited<ReturnType<typeof seedRollupWindow>>;

async function setTelemetryAuthority(
  { t, communityProfileId }: RollupScenario,
  capability: "manage_integrations" | "manage_events",
) {
  await t.run(async (ctx) => {
    const authority = await ctx.db.query("communityAuthorities")
      .withIndex("by_communityProfileId_state", q => q.eq("communityProfileId", communityProfileId).eq("state", "active"))
      .first();
    assert.ok(authority);
    await ctx.db.patch(authority._id, { capabilities: [capability] });
  });
}

async function confirmEventInstances(scenario: RollupScenario) {
  const { t, communityProfileId, dayStart, seeded } = scenario;
  await assert.rejects(t.mutation(api.communityTelemetry.associateEventInstance, {
    communitySlug: "faceless", eventId: seeded.eventId, sessionId: seeded.sessions[0]!,
  }), /signed-in user/);
  const confirmedAssociations: Id<"eventInstanceAssociations">[] = [];
  await assert.rejects(t.withIdentity(identity).mutation(api.communityTelemetry.associateEventInstance, {
    communitySlug: "faceless", eventId: seeded.eventId, sessionId: seeded.sessions[0]!,
  }), /access to this action/);
  await setTelemetryAuthority(scenario, "manage_events");
  const originalOpenedAt = await t.run(async (ctx) => {
    const session = await ctx.db.get(seeded.sessions[0]!);
    await ctx.db.patch(session!._id, { openedAt: 0 });
    return session!.openedAt;
  });
  await assert.rejects(t.withIdentity(identity).mutation(api.communityTelemetry.associateEventInstance, {
    communitySlug: "faceless", eventId: seeded.eventId, sessionId: seeded.sessions[0]!,
  }), /earlier group connection/);
  await t.run(ctx => ctx.db.patch(seeded.sessions[0]!, { openedAt: originalOpenedAt }));
  for (const sessionId of seeded.sessions.slice(0, 2)) {
    confirmedAssociations.push(await t.withIdentity(identity).mutation(api.communityTelemetry.associateEventInstance, {
      communitySlug: "faceless", eventId: seeded.eventId, sessionId,
    }));
  }
  await t.run(async ctx => {
    for (const [position, offset, displayLabel, reviewState] of [
      [0, 180_000, "Neon Harbor", "confirmed"],
      [1, 60_000, "Aurora", "confirmed"],
      [2, 120_000, "Unreviewed DJ", "draft"],
      [3, 150_000, "Disputed DJ", "disputed"],
    ] as const) {
      await ctx.db.insert("eventSlots", {
        eventId: seeded.eventId, position, startAt: dayStart + offset,
        displayLabel, roleLabel: "DJ", sourceType: "manual", sourceLabel: "test",
        confidence: 1, reviewState, updatedAt: dayStart,
      });
    }
    await ctx.db.insert("eventSlots", {
      eventId: seeded.conflictingEventId, position: 0, startAt: dayStart,
      displayLabel: "Other event DJ", roleLabel: "DJ", sourceType: "manual", sourceLabel: "test",
      confidence: 1, reviewState: "confirmed", updatedAt: dayStart,
    });
  });
  const associationView = await t.withIdentity(identity).query(api.communityTelemetry.getInstanceEventAssociation, {
    communitySlug: "faceless", sessionId: seeded.sessions[0]!,
  });
  assert.equal(associationView?.eventId, seeded.eventId);
  assert.deepEqual(associationView?.performerChanges, [
    { at: dayStart + 60_000, performerLabel: "Aurora" },
    { at: dayStart + 180_000, performerLabel: "Neon Harbor" },
  ]);
  assert.equal(await t.withIdentity(identity).query(api.communityTelemetry.getInstanceEventAssociation, {
    communitySlug: "faceless", sessionId: seeded.sessions[2]!,
  }), null);
  await assert.rejects(t.query(api.communityTelemetry.getInstanceEventAssociation, {
    communitySlug: "faceless", sessionId: seeded.sessions[0]!,
  }), /access to this action/);
  const otherCommunity = await seedCommunity(t, "other-association-club");
  const staleSuggestionId = await t.run(async ctx => {
    const confirmed = (await ctx.db.get(confirmedAssociations[0]!))!;
    const { _id, _creationTime, ...fields } = confirmed;
    return ctx.db.insert("eventInstanceAssociations", { ...fields, state: "suggested" });
  });
  await t.run(ctx => ctx.db.patch(seeded.eventId, { communityProfileId: otherCommunity }));
  await assert.rejects(t.withIdentity(identity).mutation(api.communityTelemetry.associateEventInstance, {
    communitySlug: "faceless", eventId: seeded.eventId, sessionId: seeded.sessions[0]!,
  }), /must belong to this community/);
  await assert.rejects(t.withIdentity(identity).mutation(api.communityTelemetry.reviewAssociationSuggestion, {
    communitySlug: "faceless", associationId: staleSuggestionId, state: "confirmed",
  }), /another group connection/);
  await t.run(ctx => ctx.db.patch(seeded.eventId, { communityProfileId }));
  await t.run(ctx => ctx.db.patch(seeded.sessions[0]!, { openedAt: 0 }));
  await t.withIdentity(identity).mutation(api.communityTelemetry.reviewAssociationSuggestion, {
    communitySlug: "faceless", associationId: staleSuggestionId, state: "rejected",
  });
  assert.equal((await t.run(ctx => ctx.db.get(staleSuggestionId)))?.state, "rejected");
  await t.run(ctx => ctx.db.patch(seeded.sessions[0]!, { openedAt: originalOpenedAt }));
  assert.equal((await t.run((ctx) => ctx.db.query("eventInstanceAssociations")
    .withIndex("by_sessionId_state", (q) => q.eq("sessionId", seeded.sessions[0]!).eq("state", "confirmed"))
    .collect())).length, 1);
  return { confirmedAssociations, otherCommunity };
}

async function reviewAssociationSuggestions(
  scenario: RollupScenario,
  { confirmedAssociations, otherCommunity }: Awaited<ReturnType<typeof confirmEventInstances>>,
) {
  const { t, communityProfileId, integrationId, dayStart, seeded } = scenario;
  const staleSessions = await t.run(async ctx => {
    const {_id, _creationTime, ...session} = (await ctx.db.get(seeded.sessions[0]!))!;
    const {_id: integrationId, _creationTime: integrationCreation, ...integration} = (await ctx.db.get(session.integrationId))!;
    const oldIntegration = await ctx.db.insert("communityVrchatIntegrations", {...integration, communityProfileId:otherCommunity,
      collectionScope: { kind: "managed", communityProfileId: otherCommunity }, state: "disconnected" });
    const previousConnection = await ctx.db.insert("instanceSessions", {...session,integrationId:oldIntegration});
    const previousEpoch = await ctx.db.insert("instanceSessions", {...session,openedAt:(integration.telemetryEpochStartedAt??integration.createdAt)-1});
    return [previousConnection,previousEpoch];
  });
  await t.mutation(internal.communityTelemetry.suggestEventAssociations, {
    eventId: seeded.eventId,
    now: dayStart + 5 * 60_000,
    limit: 1,
  });
  await finishImmediateSchedules(t);
  for(const sessionId of staleSessions)assert.equal(await t.run(ctx=>ctx.db.query("eventInstanceAssociations").withIndex("by_sessionId_state",q=>q.eq("sessionId",sessionId).eq("state","suggested")).first()),null);
  const [suggestion] = await t.run((ctx) => ctx.db.query("eventInstanceAssociations")
    .withIndex("by_eventId_state", (query) => query.eq("eventId", seeded.eventId).eq("state", "suggested"))
    .collect());
  assert.ok(suggestion);
  const suggestionPage = { communitySlug: "faceless", paginationOpts: { numItems: 10, cursor: null } };
  await assert.rejects(t.query(api.clubAnalytics.listAssociationSuggestions, suggestionPage), /access/);
  const visibleSuggestions = await t.withIdentity(identity).query(api.clubAnalytics.listAssociationSuggestions, suggestionPage);
  assert.equal(visibleSuggestions.page.some((row) => row.id === suggestion._id), true);
  assert.equal(visibleSuggestions.page.find((row) => row.id === suggestion._id)?.canConfirm, true);
  const timedEvent = (await t.run(ctx => ctx.db.get(seeded.eventId)))!;
  await t.run(ctx => ctx.db.patch(seeded.eventId, { scheduleKind: "date_only", startAt: undefined, endAt: undefined }));
  const untimedSuggestion = (await t.withIdentity(identity).query(api.clubAnalytics.listAssociationSuggestions, suggestionPage))
    .page.find((row) => row.id === suggestion._id);
  assert.equal(untimedSuggestion?.eventTitle, timedEvent.title);
  assert.equal(untimedSuggestion?.canConfirm, false);
  await assert.rejects(t.withIdentity(identity).mutation(api.communityTelemetry.reviewAssociationSuggestion, {
    communitySlug: "faceless", associationId: suggestion._id, state: "confirmed",
  }), /Set an event time/);
  assert.equal((await t.run(ctx => ctx.db.get(suggestion._id)))?.state, "suggested");
  await t.run(ctx => ctx.db.patch(seeded.eventId, {
    scheduleKind: timedEvent.scheduleKind, startAt: timedEvent.startAt, endAt: timedEvent.endAt,
  }));
  const competingConfirmation = await t.run(async (ctx) => {
    const { _id, _creationTime, ...fields } = suggestion;
    return ctx.db.insert("eventInstanceAssociations", { ...fields, state: "confirmed" });
  });
  assert.equal((await t.withIdentity(identity).query(api.clubAnalytics.listAssociationSuggestions, suggestionPage))
    .page.find((row) => row.id === suggestion._id)?.canConfirm, false);
  await assert.rejects(t.withIdentity(identity).mutation(api.communityTelemetry.reviewAssociationSuggestion, {
    communitySlug: "faceless", associationId: suggestion._id, state: "confirmed",
  }), /already confirmed/);
  assert.equal((await t.run((ctx) => ctx.db.get(suggestion._id)))?.state, "suggested");
  await t.run((ctx) => ctx.db.delete(competingConfirmation));
  await t.run(ctx => ctx.db.patch(integrationId, { enabledFeatures: ["instances"] }));
  assert.deepEqual((await t.withIdentity(identity).query(api.clubAnalytics.listAssociationSuggestions, suggestionPage)).page, []);
  await t.run(ctx => ctx.db.patch(integrationId, { enabledFeatures: ["analytics", "instances"] }));
  const visibilityId = await t.run(async (ctx) => ctx.db.insert("communityDataVisibility", {
    communityProfileId,
    categories: { current_population: { audience: "staff", staffRoleIds: null }, population_history: { audience: "staff", staffRoleIds: null }, group_size: { audience: "staff", staffRoleIds: null }, instance_history: { audience: "staff", staffRoleIds: null }, membership_movement: { audience: "staff", staffRoleIds: null }, individual_membership_history: { audience: "owner", staffRoleIds: null }, event_recaps: { audience: "owner", staffRoleIds: null } },
    updatedAt: Date.now(),
  }));
  await assert.rejects(t.withIdentity(identity).query(api.clubAnalytics.listAssociationSuggestions, suggestionPage), /access to this category/);
  const readReviewSnapshot = () => t.run(async ctx => ({
    association: await ctx.db.get(suggestion._id),
    rollups: await ctx.db.query("communityAnalyticsRollups").collect(),
    audit: await ctx.db.query("communityTelemetryAuditEvents").collect(),
    scheduled: await ctx.db.system.query("_scheduled_functions").collect(),
  }));
  const reviewSnapshot = await readReviewSnapshot();
  for (const state of ["confirmed", "rejected"] as const) {
    await assert.rejects(t.withIdentity(identity).mutation(api.communityTelemetry.reviewAssociationSuggestion, {
      communitySlug: "faceless", associationId: suggestion._id, state,
    }), /access to this category/);
    assert.deepEqual(await readReviewSnapshot(), reviewSnapshot);
  }
  const reviewOwner = { subject: "review-owner", issuer: "test", tokenIdentifier: "test|review-owner" };
  const reviewOwnerGrant = await t.run(async ctx => {
    const userId = await ctx.db.insert("users", { clerkUserId: reviewOwner.subject });
    return ctx.db.insert("profileOwners", { profileId: communityProfileId, userId, roleKey: "owner", state: "active", grantedAt: Date.now(), updatedAt: Date.now() });
  });
  const reviewAsOwner = (state: "confirmed" | "rejected") =>
    t.withIdentity(reviewOwner).mutation(api.communityTelemetry.reviewAssociationSuggestion, {
      communitySlug: "faceless", associationId: suggestion._id, state,
    });
  for (const [decision, reversal] of [["confirmed", "rejected"], ["rejected", "confirmed"]] as const) {
    await reviewAsOwner(decision);
    await assert.rejects(reviewAsOwner(reversal), /Association was not found/);
    assert.equal((await t.run(ctx => ctx.db.get(suggestion._id)))?.state, decision);
    await t.run(ctx => ctx.db.patch(suggestion._id, { state: "suggested" }));
  }
  await reviewAsOwner("rejected");
  assert.equal((await t.run(ctx => ctx.db.get(suggestion._id)))?.state, "rejected");
  await t.run(ctx => ctx.db.delete(reviewOwnerGrant));
  await t.run(ctx => ctx.db.delete(visibilityId));
  await t.run(ctx => ctx.db.patch(suggestion._id, { state: "suggested" }));
  await t.withIdentity(identity).mutation(api.communityTelemetry.reviewAssociationSuggestion, {
    communitySlug: "faceless", associationId: suggestion._id, state: "rejected",
  });
  assert.equal((await t.run((ctx) => ctx.db.get(suggestion._id)))?.state, "rejected");
  assert.equal((await t.withIdentity(identity).query(api.clubAnalytics.listAssociationSuggestions, suggestionPage)).page.some((row) => row.id === suggestion._id), false);
  assert.deepEqual(await t.mutation(internal.communityTelemetry.suggestEventAssociations, {
    eventId: seeded.eventId,
    now: dayStart + 6 * 60_000,
  }), []);
  await assert.rejects(t.withIdentity(identity).mutation(api.communityTelemetry.associateEventInstance, {
    communitySlug: "faceless", eventId: seeded.conflictingEventId, sessionId: seeded.sessions[0]!,
  }), /already confirmed/);
  await setTelemetryAuthority(scenario, "manage_integrations");
  for (const state of ["confirmed", "rejected"] as const) {
    await assert.rejects(t.withIdentity(identity).mutation(api.communityTelemetry.reviewAssociationSuggestion, {
      communitySlug: "faceless", associationId: confirmedAssociations[0]!, state,
    }), /access to this action/);
  }
  await assert.rejects(t.withIdentity(identity).query(api.clubAnalytics.listAssociationSuggestions, suggestionPage), /access to this action/);
  await setTelemetryAuthority(scenario, "manage_events");
}

describe("community telemetry control plane", () => {
  it("uses half-open rollup windows and keeps event suggestions private until review", async () => {
    const scenario = await seedRollupWindow();
    const { t, communityProfileId, integrationId, dayStart, seeded } = scenario;
    const dayRollupId = await t.mutation(internal.communityTelemetry.recomputeRollup, {
      communityProfileId, grain: "day", bucketStartAt: dayStart, bucketEndAt: dayStart + 24 * 60 * 60_000, now: dayStart + 1,
    });
    const dayRollup = await t.run((ctx) => ctx.db.get(dayRollupId));
    assert.ok(dayRollup);
    assert.equal(dayRollup.peakConcurrency, 5);
    assert.equal(dayRollup.groupMemberCount, 100);

    const associations = await confirmEventInstances(scenario);
    const { confirmedAssociations } = associations;
    const eventRollupId = await t.mutation(internal.communityTelemetry.recomputeRollup, {
      communityProfileId, eventId: seeded.eventId, grain: "event",
      bucketStartAt: dayStart + 60_000, bucketEndAt: dayStart + 4 * 60_000, now: dayStart + 5 * 60_000,
    });
    const eventRollup = await t.run((ctx) => ctx.db.get(eventRollupId));
    assert.ok(eventRollup);
    assert.equal(eventRollup.peakConcurrency, 21);
    assert.equal(eventRollup.activeInstanceCount, 2);
    assert.equal(eventRollup.worldDistribution[0]?.samples, 4);
    await t.run(ctx => ctx.db.patch(eventRollupId, { rollupVersion: "community-telemetry-v1" }));
    const upgraded = await t.mutation(internal.communityTelemetry.recomputeRollup, {
      communityProfileId, eventId: seeded.eventId, grain: "event", bucketStartAt: dayStart + 60_000,
      bucketEndAt: dayStart + 4 * 60_000,
    });
    assert.equal(upgraded, eventRollupId, "calculation upgrades must retain the recap identity");
    await t.run(ctx => ctx.db.insert("collectionCoverageWindows", { integrationId,
      state:"degraded", startedAt:dayStart+70_000, endedAt:dayStart+80_000, updatedAt:dayStart+80_000,
      source:"first_party", collectorVersion:"test" }));
    await t.mutation(internal.communityTelemetry.recomputeRollup, {
      communityProfileId, eventId: seeded.eventId, grain:"event", bucketStartAt:dayStart+60_000,
      bucketEndAt:dayStart+4*60_000,
    });
    assert.equal((await t.run(ctx=>ctx.db.get(eventRollupId)))?.playerMinutes, 0);

    await t.mutation(internal.communityTelemetry.recomputeRollup, {
      communityProfileId, eventId: seeded.draftEventId, grain: "event",
      bucketStartAt: dayStart + 60_000, bucketEndAt: dayStart + 4 * 60_000, now: dayStart + 5 * 60_000,
    });

    await reviewAssociationSuggestions(scenario, associations);
    await t.run(ctx => ctx.db.patch(confirmedAssociations[0]!, { state: "rejected" }));
    await t.mutation(internal.communityTelemetry.recomputeRollup, {
      communityProfileId, eventId: seeded.eventId, grain: "event",
      bucketStartAt: dayStart + 60_000, bucketEndAt: dayStart + 4 * 60_000,
    });
    await finishImmediateSchedules(t);
    const recomputedEventRollup = await t.run((ctx) => ctx.db.get(eventRollupId));
    assert.equal(recomputedEventRollup?.peakConcurrency, 13);
    assert.equal(recomputedEventRollup?.activeInstanceCount, 1);

    await grantVisibilityOwner(t);
    await t.withIdentity(identity).mutation(api.communityTelemetry.setPublicMetric, {
      communitySlug: "faceless", metric: "eventRecaps", enabled: true,
    });
    const publicTelemetry = await t.query(api.communityTelemetry.getPublicForCommunity, { communitySlug: "faceless", now: dayStart + 5 * 60_000 });
    assert.ok(publicTelemetry?.eventRecaps);
    assert.equal(publicTelemetry.eventRecaps.length, 1);
    const [recap] = publicTelemetry.eventRecaps;
    assert.ok(recap);
    assert.equal(recap.event?.title, "Telemetry Event");
    assert.equal(recap.durationMinutes, 3);
    assert.equal("groupMemberCount" in recap, false);
    assert.equal("groupMemberGrowth" in recap, false);
    assert.equal("currentPopulation" in publicTelemetry, false);
    await t.run(ctx => ctx.db.patch(confirmedAssociations[1]!, { state: "rejected" }));
    await t.mutation(internal.communityTelemetry.recomputeRollup, {
      communityProfileId, eventId: seeded.eventId, grain: "event",
      bucketStartAt: dayStart + 60_000, bucketEndAt: dayStart + 4 * 60_000,
    });
    await finishImmediateSchedules(t);
    assert.equal(await t.run((ctx) => ctx.db.get(eventRollupId)), null);
    assert.deepEqual((await t.query(api.communityTelemetry.getPublicForCommunity, {
      communitySlug: "faceless", now: dayStart + 5 * 60_000,
    }))?.eventRecaps, []);
    await t.run((ctx) => ctx.db.patch(communityProfileId, { publicSurfacingState: "opted_out" }));
    assert.equal(await t.query(api.communityTelemetry.getPublicForCommunity, {
      communitySlug: "faceless", now: dayStart + 5 * 60_000,
    }), null);
  });

  it("pages rollup scheduling across every connected integration", async () => {
    const t = convexTest({ schema, modules });
    const lastCommunityProfileId = await t.run(async (ctx) => {
      let lastProfileId: Id<"profiles"> | undefined;
      for (let index = 0; index < 201; index += 1) {
        const suffix = String(index).padStart(3, "0");
        const communityProfileId = await ctx.db.insert("profiles", publishedCommunity(`telemetry-${suffix}`, `Telemetry ${suffix}`, `telemetry ${suffix}`, NOW));
        await ctx.db.insert("communityVrchatIntegrations", {
          communityProfileId,
          vrchatGroupId: `grp_schedule_${suffix}`,
          groupVisibility: "public",
          joinPolicy: "free",
          state: "active",
          killSwitchEnabled: false,
          requestsPerMinute: 4,
          leaseGeneration: 0,
          publicMetrics: privateMetrics(),
          consecutiveFailures: 0,
          createdAt: NOW,
          updatedAt: NOW,
        });
        lastProfileId = communityProfileId;
      }
      return lastProfileId!;
    });

    const firstPage = await t.mutation(internal.communityTelemetry.scheduleTelemetryRollups, { now: NOW });
    assert.equal(firstPage.integrations, 200);
    assert.equal(firstPage.isDone, false);
    await finishImmediateSchedules(t);
    const lastRollups = await t.run((ctx) => ctx.db.query("communityTelemetryRollups")
      .withIndex("by_communityProfileId_grain_bucketStartAt", (query) => query.eq("communityProfileId", lastCommunityProfileId))
      .collect());
    assert.deepEqual(new Set(lastRollups.map((rollup) => rollup.grain)), new Set(["hour", "day"]));
  });
});
