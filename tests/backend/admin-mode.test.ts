import assert from "node:assert/strict";
import { test } from "node:test";
import { convexTest } from "convex-test";
import schemaModule from "../../convex/schema";
import { api } from "../../convex/_generated/api";
import { loadEventsWithFixtureCapacity } from "./_eventCapacityFixture";
import { newClerkUserId } from "./_clerkTestIdentity";

const schema = (schemaModule as unknown as { default?: typeof schemaModule }).default ?? schemaModule;
const modules = {
  "../../convex/_generated/server.ts": () => import("../../convex/_generated/server"),
  "../../convex/adminMode.ts": () => import("../../convex/adminMode"),
  "../../convex/clubStaff.ts": () => import("../../convex/clubStaff"),
  "../../convex/events.ts": loadEventsWithFixtureCapacity,
  "../../convex/eventCorrections.ts": () => import("../../convex/eventCorrections"),
  "../../convex/profiles.ts": () => import("../../convex/profiles"),
};

test("Admin mode is browser-session scoped across clubs, events, broadcasts and profiles", async context => {
  const now = Date.now();
  context.mock.timers.enable({ apis: ["Date", "setTimeout"], now });
  const t = convexTest({ schema, modules });
  const ownerSubject = newClerkUserId();
  const adminSubject = newClerkUserId();
  const ordinarySubject = newClerkUserId();
  const { grantId, contributorId, personId } = await t.run(async ({ db }) => {
    const ownerId = await db.insert("users", { clerkUserId: ownerSubject, email: "owner@example.test" });
    const userId = await db.insert("users", { clerkUserId: adminSubject, email: "admin@example.test" });
    const contributorId = await db.insert("users", { clerkUserId: ordinarySubject, email: "ordinary@example.test" });
    const common = {
      aliases: [], tags: [], claimState: "claimed_verified",
      publicationState: "published", publicSurfacingState: "public", creationSource: "self", updatedAt: now,
    } as const;
    for (const slug of ["first-club", "second-club"]) {
      const profileId = await db.insert("profiles", {
        ...common, aliases: [], tags: [], slug, displayName: slug, sortName: slug,
        profileType: "community", community: { categoryTags: [] },
      });
      await db.insert("profileOwners", {
        profileId, userId: ownerId, roleKey: "owner", state: "active", grantedAt: now, updatedAt: now,
      });
    }
    const personId = await db.insert("profiles", {
      ...common, aliases: [], tags: [], slug: "dj-name", displayName: "DJ Name", sortName: "dj name",
      profileType: "person", person: { roleTags: [] },
    });
    const grantId = await db.insert("accountFeatureGrants", {
      userId, feature: "super_admin", state: "active", grantedAt: now, updatedAt: now,
      grantedBy: { issuer: "test", subject: "operator", tokenIdentifier: "test|operator" },
    });
    return { grantId, contributorId, personId };
  });
  const identity = (subject: string, sid?: string, emailVerified = true) => ({
    subject, sid, emailVerified, issuer: "test", tokenIdentifier: "test|" + subject,
  });
  const owner = t.withIdentity(identity(ownerSubject));
  const ordinary = t.withIdentity(identity(ordinarySubject, "sess_ordinary"));
  const admin = t.withIdentity(identity(adminSubject, "sess_first"));
  const second = t.withIdentity(identity(adminSubject, "sess_second"));
  const legacy = t.withIdentity(identity(adminSubject));
  const impersonation = t.withIdentity({ ...identity(adminSubject, "sess_first"), act: { sub: "actor" } });
  const event = await owner.mutation(api.events.createCommunityEvent, {
    title: "Fixture event", communitySlug: "first-club", startAt: now + 600_000, timezone: "UTC",
  });
  const takeover = await owner.mutation(api.events.createCommunityEvent, {
    title: "Takeover event", communitySlug: "second-club", startAt: now + 600_000, timezone: "UTC",
  });
  const takeoverArgs = { eventId: takeover.eventId };
  await t.run(({ db }) => db.patch(takeover.eventId, {
    contributorUserId: contributorId, sourceType: "contributor", publicationState: "published",
  }));
  assert.equal((await admin.query(api.eventCorrections.getEventContributionAccess, takeoverArgs)).canTakeOver, false);
  await assert.rejects(admin.mutation(api.eventCorrections.takeOverContributedEvent, takeoverArgs), /EVENT_STAFF_REQUIRED/);
  const input = { kind: "vrcdn", streamId: "sabsabsab" } as const;
  const [slotKey, sourceId, participantId] = await t.run(async ({ db }) => {
    const eventId = event.eventId;
    const startAt = now + 600_000;
    await db.patch(eventId, { contributorUserId: contributorId, sourceType: "contributor", publicationState: "published" });
    const participantId = await db.insert("eventParticipants", {
      eventId, personProfileId: personId, eventStartAt: startAt, eventSortAt: startAt, eventEndAt: startAt,
      eventPublicationState: "published", eventStatus: "scheduled", roleLabel: "DJ",
      sourceType: "contributor", sourceLabel: "Fixture", confirmationState: "unconfirmed", updatedAt: now,
    });
    const slotId = await db.insert("eventSlots", {
      eventId, eventStartAt: startAt, eventSortAt: startAt, position: 0, startAt,
      displayLabel: "Sab Nyaps", roleLabel: "DJ", sourceType: "community", sourceLabel: "Fixture",
      broadcastInput: input, confidence: 1, reviewState: "confirmed", createdAt: now, updatedAt: now,
    });
    const programId = await db.insert("eventMediaPrograms", {
      eventId, state: "ready", publicLinks: [], directFallbackLinks: [], createdAt: now, updatedAt: now,
    });
    const sourceId = await db.insert("eventMediaSources", {
      programId, eventId, eventSlotId: slotId, key: `override-${slotId}`, position: 0,
      type: "vrcdn_link", purpose: "program", state: "ready", revision: 3,
      label: "Sab Nyaps", input, createdAt: now, updatedAt: now,
    });
    return [slotId, sourceId, participantId] as const;
  });
  const attach = { currentSlug: event.slug, slotKey, expectedLabel: "Sab Nyaps", personSlug: "dj-name" };
  await assert.rejects(admin.mutation(api.events.linkExistingSlotPerformer, attach), /permission/);
  const edit = { slug: event.slug };
  const operate = { currentSlug: event.slug };
  const club = { communitySlug: "second-club" };
  const profile = { slug: "dj-name" };

  async function linkPerformerAndCheckBroadcast() {
    await assert.rejects(
      admin.mutation(api.events.linkExistingSlotPerformer, { ...attach, expectedLabel: "Wrong set" }),
      /Set changed/,
    );
    await admin.mutation(api.events.linkExistingSlotPerformer, attach);
    const linkedSlot = (await admin.query(api.events.getEditableBySlug, edit))?.slots[0];
    assert.equal(linkedSlot?.performer?.slug, "dj-name");
    assert.equal(linkedSlot?.displayLabel, "Sab Nyaps");
    assert.deepEqual(linkedSlot?.broadcastInput, input);
    const participants = await t.run(({ db }) =>
      db
        .query("eventParticipants")
        .withIndex("by_eventId", (q) => q.eq("eventId", event.eventId))
        .collect(),
    );
    assert.equal(participants.length, 1);
    assert.equal(participants[0]?._id, participantId);
    assert.equal(participants[0]?.confirmationState, "confirmed");
    const takenOver = await t.run(({ db }) => db.get(event.eventId));
    assert.equal(takenOver?.contributorEditsClosedAt, now);
    assert.equal(takenOver?.contributorLockRevision, 1);
    const persistedSource = await t.run(({ db }) => db.get(sourceId));
    assert.equal(persistedSource?.eventSlotId, slotKey);
    assert.equal(persistedSource?.state, "ready");
    assert.equal(persistedSource?.revision, 3);
    assert.deepEqual(persistedSource?.input, input);
    await assert.rejects(admin.mutation(api.events.linkExistingSlotPerformer, attach), /Set changed/);
  }

  assert.equal(await ordinary.query(api.adminMode.status, {}), null);
  await assert.rejects(ordinary.mutation(api.adminMode.setEnabled, { enabled: true }), /ADMIN_MODE_GRANT_REQUIRED/);
  await assert.rejects(legacy.mutation(api.adminMode.setEnabled, { enabled: true }), /ADMIN_MODE_SESSION_REQUIRED/);
  await assert.rejects(impersonation.mutation(api.adminMode.setEnabled, { enabled: true }), /ADMIN_MODE_SESSION_REQUIRED/);
  await assert.rejects(t.withIdentity(identity(adminSubject, "sess_first", false))
    .mutation(api.adminMode.setEnabled, { enabled: true }), /EMAIL_NOT_VERIFIED/);

  assert.equal(await admin.query(api.events.getEditableBySlug, edit), null);
  assert.equal(await admin.query(api.clubStaff.getWorkspace, club), null);
  assert.equal(await admin.query(api.profiles.editableProfile, profile), null);
  await assert.rejects(admin.query(api.events.getEventMediaControlStatus, operate), /permission/);

  await admin.mutation(api.adminMode.setEnabled, { enabled: true });
  assert.equal((await admin.query(api.eventCorrections.getEventContributionAccess, takeoverArgs)).canTakeOver, true);
  assert.equal((await second.query(api.eventCorrections.getEventContributionAccess, takeoverArgs)).canTakeOver, false);
  assert.equal((await admin.mutation(api.eventCorrections.takeOverContributedEvent, takeoverArgs)).changed, true);
  assert.ok(await admin.query(api.events.getEditableBySlug, edit));
  assert.equal((await admin.query(api.events.getEventMediaControlStatus, operate)).canControl, true);
  await linkPerformerAndCheckBroadcast();

  const workspace = await admin.query(api.clubStaff.getWorkspace, club);
  assert.ok(workspace?.visibility);
  await admin.mutation(api.clubStaff.setCategoryVisibility, {
    ...club, category: "current_population", audience: "owner", staffRoleIds: null,
    expected: workspace.visibility.current_population,
  });
  assert.equal((await admin.query(api.profiles.editableProfile, profile))?.subject, "moderator");
  await admin.mutation(api.events.updateCommunityEvent, { ...operate, communitySlug: "first-club", title: "Updated by admin" });
  await admin.mutation(api.profiles.updateProfileFromBrowser, { ...profile, expectedUpdatedAt: now, headline: "Updated by admin" });
  assert.equal(await second.query(api.events.getEditableBySlug, edit), null);
  assert.equal(await legacy.query(api.events.getEditableBySlug, edit), null);
  assert.equal(await impersonation.query(api.events.getEditableBySlug, edit), null);

  await second.mutation(api.adminMode.setEnabled, { enabled: false });
  assert.ok(await admin.query(api.events.getEditableBySlug, edit));
  await admin.mutation(api.adminMode.setEnabled, { enabled: false });
  await assert.rejects(admin.mutation(api.eventCorrections.takeOverContributedEvent, takeoverArgs), /EVENT_STAFF_REQUIRED/);
  await assert.rejects(admin.mutation(api.events.updateCommunityEvent, { ...operate, title: "Denied" }), /permission/);
  assert.ok(await owner.query(api.events.getEditableBySlug, edit));

  await admin.mutation(api.adminMode.setEnabled, { enabled: true });
  context.mock.timers.setTime(now + 60 * 60_000);
  assert.equal(await admin.query(api.events.getEditableBySlug, edit), null);
  await admin.mutation(api.adminMode.setEnabled, { enabled: true });
  await t.run(({ db }) => db.patch(grantId, { state: "revoked" }));
  assert.equal(await admin.query(api.events.getEditableBySlug, edit), null);
  assert.equal(await admin.query(api.adminMode.status, {}), null);
  const audit = await t.run(({ db }) => db.query("profileAuditEvents").collect());
  assert.ok(audit.some(row => row.action === "admin_profile_updated" && row.actor?.subject === adminSubject));
  const clubAudit = await t.run(({ db }) => db.query("communityActionLog").collect());
  assert.ok(clubAudit.some(row => row.actorSubject.subject === adminSubject));
});
