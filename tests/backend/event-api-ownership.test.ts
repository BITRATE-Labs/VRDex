import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { convexTest } from "convex-test";

import { api, internal } from "../../convex/_generated/api";

import { newClerkUserId } from "./_clerkTestIdentity";
import { NOW, modules, schema, seedOwnedCommunity } from "./_eventOwnershipFixture";
import { activeOwner, publishedCommunity } from "./_communityRecords";

async function seedUser(t: ReturnType<typeof convexTest>, name: string) {
  return t.run(async (ctx) => {
    const clerkUserId = newClerkUserId();
    const userId = await ctx.db.insert("users", {
      clerkUserId,
      name,
      email: `${name.toLowerCase().replace(/\s+/g, "-")}@example.com`,
      emailVerificationTime: NOW,
    });

    return {
      userId,
      identity: {
        subject: clerkUserId,
        emailVerified: true,
        issuer: "test",
        tokenIdentifier: `test|${userId}`,
      },
    };
  });
}

describe("API-created event ownership", () => {
  it("lets a current community owner create a private draft with an audit record", async () => {
    const t = convexTest({ schema, modules });
    const { identity } = await seedOwnedCommunity(t);

    const created = await t.withIdentity(identity).mutation(api.events.createCommunityEvent, {
      title: "Faceless Friday",
      communitySlug: "faceless",
      startAt: NOW + 86_400_000,
      summary: "Browser-authored draft.",
    });
    assert.match(created.slug, /^[23456789abcdefghjkmnpqrstuvwxyz]{7}$/);
    assert.equal(created.slug, created.shortLinkCode);
    assert.equal(created.eventPath, `/faceless/events/${created.slug}`);
    const managed = await t.withIdentity(identity).query(api.events.listManagedCommunities, {});
    assert.deepEqual(managed.map((community) => community.slug), ["faceless"]);
    const managedEvents = await t.withIdentity(identity).query(api.events.listManagedEvents, {});
    assert.equal(managedEvents[0]?.title, "Faceless Friday");
    assert.equal(managedEvents[0]?.publicationState, "draft_private");
    const result = await t.run(async (ctx) => ({
      event: await ctx.db.get(created.eventId),
      audits: await ctx.db
        .query("eventAuditEvents")
        .withIndex("by_eventId_createdAt", (query) => query.eq("eventId", created.eventId))
        .collect(),
    }));

    assert.equal(result.event?.publicationState, "draft_private");
    assert.equal(result.event?.eventStatus, "scheduled");
    assert.equal(result.event?.publishedAt, undefined);
    assert.equal(result.audits.length, 1);
    assert.equal(result.audits[0]?.action, "created");
    assert.equal(result.audits[0]?.actorSurface, "browser");
    const history = await t.withIdentity(identity).query(api.events.listEventAudit, {
      currentSlug: created.slug,
    });
    assert.equal(history[0]?.action, "created");
    assert.equal("tokenIdentifier" in (history[0] ?? {}), false);
  });

  it("does not add private draft fields to public discovery vocabulary", async () => {
    const t = convexTest({ schema, modules });
    const { identity } = await seedOwnedCommunity(t);
    const created = await t.withIdentity(identity).mutation(api.events.createCommunityEvent, {
      title: "Private vocabulary draft",
      communitySlug: "faceless",
      startAt: NOW + 86_400_000,
    });
    await t.withIdentity(identity).mutation(api.events.updateCommunityEvent, {
      currentSlug: created.slug,
      title: "Private vocabulary draft",
      communitySlug: "faceless",
      startAt: NOW + 86_400_000,
      timezone: "Pacific/Honolulu",
    });
    const privateTimezoneVocabulary = await t.run((ctx) =>
      ctx.db
        .query("vocabularyTerms")
        .withIndex("by_scope_key", (query) =>
          query.eq("scope", "event_tag").eq("key", "pacific_honolulu"),
        )
        .unique(),
    );
    assert.equal(privateTimezoneVocabulary, null);
  });

  it("creates a published browser event atomically", async () => {
    const t = convexTest({ schema, modules });
    const { identity } = await seedOwnedCommunity(t);

    const created = await t.withIdentity(identity).mutation(api.events.createCommunityEvent, {
      title: "Published at creation",
      communitySlug: "faceless",
      startAt: NOW + 86_400_000,
      timezone: "Europe/Berlin",
      published: true,
    });
    const stored = await t.run((ctx) => ctx.db.get(created.eventId));

    assert.equal(stored?.publicationState, "published");
    assert.equal((await t.query(api.events.getPublicBySlug, { slug: created.slug }))?.title, "Published at creation");
    const timezoneVocabulary = await t.run((ctx) =>
      ctx.db
        .query("vocabularyTerms")
        .withIndex("by_scope_key", (query) =>
          query.eq("scope", "event_tag").eq("key", "europe_berlin"),
        )
        .unique(),
    );
    assert.equal(timezoneVocabulary?.usageCount, 1);
  });

  it("publishes, cancels, and restores an authorized draft without leaking cancelled discovery", async () => {
    const t = convexTest({ schema, modules });
    const { identity, profileId } = await seedOwnedCommunity(t);
    const startAt = NOW + 86_400_000;
    const created = await t.withIdentity(identity).mutation(api.events.createCommunityEvent, {
      title: "Faceless Saturday",
      communitySlug: "faceless",
      startAt,
      endAt: startAt + 3_600_000,
      timezone: "UTC",
    });
    const managed = await t.withIdentity(identity).query(api.events.listManagedCommunities, {});
    assert.deepEqual(managed.map((community) => community.slug), ["faceless"]);

    assert.equal(
      await t.query(api.events.getPublicBySlug, { slug: created.slug }),
      null,
    );
    const editable = await t.withIdentity(identity).query(api.events.getEditableBySlug, {
      slug: created.slug,
    });
    assert.equal(editable?.publicationState, "draft_private");

    await t.withIdentity(identity).mutation(api.events.setCommunityEventPublished, {
      currentSlug: created.slug,
      published: true,
    });
    const published = await t.query(api.events.getPublicBySlug, { slug: created.slug });
    assert.equal(published?.status, "scheduled");
    const timezoneVocabulary = await t.run((ctx) =>
      ctx.db
        .query("vocabularyTerms")
        .withIndex("by_scope_key", (query) => query.eq("scope", "event_tag").eq("key", "utc"))
        .unique(),
    );
    assert.equal(timezoneVocabulary?.label, "UTC");

    await assert.rejects(
      t.withIdentity(identity).mutation(api.events.setCommunityEventCancelled, {
        currentSlug: created.slug,
        cancelled: true,
      }),
      /cancellation reason is required/i,
    );
    await t.withIdentity(identity).mutation(api.events.setCommunityEventCancelled, {
      currentSlug: created.slug,
      cancelled: true,
      reason: "The venue is unavailable.",
    });
    assert.equal(
      (await t.query(api.events.getPublicBySlug, { slug: created.slug }))?.status,
      "cancelled",
    );
    assert.deepEqual(
      await t.query(api.events.listPublicUpcoming, { now: NOW, limit: 8 }),
      [],
    );
    const cancelledSearchDocument = await t.run((ctx) =>
      ctx.db
        .query("searchDocuments")
        .withIndex("by_eventId", (query) => query.eq("eventId", created.eventId))
        .unique(),
    );
    assert.equal(cancelledSearchDocument?.publicState, "hidden");
    assert.equal((await t.run((ctx) =>
      ctx.db
        .query("vocabularyTerms")
        .withIndex("by_scope_key", (query) => query.eq("scope", "event_tag").eq("key", "utc"))
        .unique(),
    ))?.usageCount, 0);

    await t.run((ctx) => ctx.db.patch(profileId, { publicSurfacingState: "opted_out" }));
    await assert.rejects(
      t.withIdentity(identity).mutation(api.events.setCommunityEventCancelled, {
        currentSlug: created.slug,
        cancelled: false,
      }),
      /event community must be public/i,
    );
    assert.deepEqual(
      await t.query(api.events.listPublicUpcoming, { now: NOW, limit: 8 }),
      [],
    );
    await t.run((ctx) => ctx.db.patch(profileId, { publicSurfacingState: "public" }));

    await t.withIdentity(identity).mutation(api.events.setCommunityEventCancelled, {
      currentSlug: created.slug,
      cancelled: false,
    });
    const upcoming = await t.query(api.events.listPublicUpcoming, { now: NOW, limit: 8 });
    assert.equal(upcoming[0]?.slug, created.slug);
    assert.equal(upcoming[0]?.status, "scheduled");
    const restoredSearchDocument = await t.run((ctx) =>
      ctx.db
        .query("searchDocuments")
        .withIndex("by_eventId", (query) => query.eq("eventId", created.eventId))
        .unique(),
    );
    assert.equal(restoredSearchDocument?.publicState, "public");
    assert.equal((await t.run((ctx) =>
      ctx.db
        .query("vocabularyTerms")
        .withIndex("by_scope_key", (query) => query.eq("scope", "event_tag").eq("key", "utc"))
        .unique(),
    ))?.usageCount, 1);
  });

  it("looks up an exact managed community beyond the bounded inventory", async () => {
    const t = convexTest({ schema, modules });
    const { identity, userId } = await seedUser(t, "Large Community Owner");
    await t.run(async (ctx) => {
      for (let index = 0; index < 100; index += 1) {
        const profileId = await ctx.db.insert("profiles", publishedCommunity(`managed-community-${index}`, `Managed Community ${index}`, `managed community ${index}`, NOW));
        await ctx.db.insert("profileOwners", activeOwner(profileId, userId, NOW));
      }
      const profileId = await ctx.db.insert("profiles", publishedCommunity("managed-community-target", "Managed Community Target", "managed community target", NOW));
      await ctx.db.insert("profileOwners", activeOwner(profileId, userId, NOW));
    });

    await assert.rejects(
      t.withIdentity(identity).query(api.events.listManagedCommunities, {}),
      /Managed community inventory requires pagination/,
    );
    const target = await t.withIdentity(identity).query(api.events.getManagedCommunityBySlug, {
      slug: "managed-community-target",
    });
    assert.equal(target?.slug, "managed-community-target");
  });

  it("refuses an authenticated user without current community authority", async () => {
    const t = convexTest({ schema, modules });
    const { identity: ownerIdentity } = await seedOwnedCommunity(t);
    const { identity } = await seedUser(t, "Unrelated User");

    const owned = await t.withIdentity(ownerIdentity).mutation(api.events.createCommunityEvent, {
      title: "Owner Event",
      communitySlug: "faceless",
      startAt: NOW + 86_400_000,
    });

    await assert.rejects(
      t.withIdentity(identity).mutation(api.events.createCommunityEvent, {
        title: "Impersonated Event",
        communitySlug: "faceless",
        startAt: NOW + 86_400_000,
      }),
      /do not have permission to create events for this community/,
    );
    assert.equal(
      await t.withIdentity(identity).query(api.events.getEditableBySlug, {
        slug: owned.slug,
      }),
      null,
    );
    await assert.rejects(
      t.withIdentity(identity).query(api.events.listEventAudit, {
        currentSlug: owned.slug,
      }),
      /do not have permission/i,
    );
  });

  it("lets active manage_events staff create a draft and refuses them after revocation", async () => {
    const t = convexTest({ schema, modules });
    const { profileId } = await seedOwnedCommunity(t);
    const { identity } = await seedUser(t, "Event Staff");
    const authorityId = await t.run((ctx) =>
      ctx.db.insert("communityAuthorities", {
        communityProfileId: profileId,
        subjectTokenIdentifier: identity.tokenIdentifier,
        subject: {
          tokenIdentifier: identity.tokenIdentifier,
          issuer: identity.issuer,
          subject: identity.subject,
        },
        roleKey: "event_staff",
        roleLabel: "Event staff",
        capabilities: ["manage_events"],
        state: "active",
        grantedAt: NOW,
        updatedAt: NOW,
      }),
    );
    assert.deepEqual(
      (await t.withIdentity(identity).query(api.events.listManagedCommunities, {})).map(
        (community) => community.slug,
      ),
      ["faceless"],
    );
    const created = await t.withIdentity(identity).mutation(api.events.createCommunityEvent, {
      title: "Staff Programmed Night",
      communitySlug: "faceless",
      startAt: NOW + 86_400_000,
    });
    assert.equal(
      (await t.run((ctx) => ctx.db.get(created.eventId)))?.publicationState,
      "draft_private",
    );
    assert.equal(
      (await t.withIdentity(identity).query(api.events.listManagedEvents, {}))[0]?.eventId,
      created.eventId,
    );

    await t.run((ctx) =>
      ctx.db.patch(authorityId, { state: "revoked", revokedAt: NOW + 1, updatedAt: NOW + 1 }),
    );
    assert.deepEqual(
      await t.withIdentity(identity).query(api.events.listManagedCommunities, {}),
      [],
    );
    assert.deepEqual(
      await t.withIdentity(identity).query(api.events.listManagedEvents, {}),
      [],
    );
    await assert.rejects(
      t.withIdentity(identity).mutation(api.events.setCommunityEventPublished, {
        currentSlug: created.slug,
        published: true,
      }),
      /do not have permission/i,
    );
  });

  it("discovers later clubs after more than 100 role assignments and unions current role permissions", async () => {
    const t = convexTest({ schema, modules });
    const { profileId } = await seedOwnedCommunity(t);
    const { identity } = await seedUser(t, "Many Role Staff");
    await t.run(async ctx => {
      const original = (await ctx.db.get(profileId))!;
      const { _id, _creationTime, ...profile } = original;
      void _id; void _creationTime;
      const later = await ctx.db.insert("profiles", { ...profile, slug: "later-club", displayName: "Later club" });
      for (const communityProfileId of [profileId, later]) {
        for (let index = 0; index < 60; index++) {
          const roleId = await ctx.db.insert("communityRoles", {
            communityProfileId, key: `role-${index}`, label: `Role ${index}`,
            permissions: index === 59 ? ["manage_events"] : [], assignableRoleIds: [],
            state: "active", createdAt: NOW, updatedAt: NOW,
          });
          await ctx.db.insert("communityAuthorities", {
            communityProfileId, subjectTokenIdentifier: identity.tokenIdentifier,
            subject: { tokenIdentifier: identity.tokenIdentifier, issuer: identity.issuer, subject: identity.subject },
            roleId, state: "active", grantedAt: NOW, updatedAt: NOW,
          });
        }
      }
    });
    const clubs = await t.withIdentity(identity).query(api.events.listManagedCommunities, {});
    assert.deepEqual(clubs.map(club => club.slug).sort(), ["faceless", "later-club"]);
    assert.equal(clubs.every(club => club.roleLabel === "Role 59"), true);
  });

  it("does not preserve submitter authority on a community-linked event", async () => {
    const t = convexTest({ schema, modules });
    const { profileId } = await seedOwnedCommunity(t);
    const { identity, userId } = await seedUser(t, "Former Submitter");
    const eventId = await t.run((ctx) =>
      ctx.db.insert("events", {
        slug: "former-submitter-event",
        title: "Former Submitter Event",
        sortTitle: "former submitter event",
        startAt: NOW + 86_400_000,
        communityProfileId: profileId,
        communityName: "The Faceless",
        sourceType: "community",
        sourceLabel: "Community submitted",
        submitter: {
          tokenIdentifier: `test|${userId}`,
          issuer: "test",
          subject: identity.subject,
        },
        eventStatus: "scheduled",
        publicationState: "published",
        publishedAt: NOW,
        updatedAt: NOW,
      }),
    );

    await assert.rejects(
      t.withIdentity(identity).mutation(api.events.updateCommunityEvent, {
        currentSlug: "former-submitter-event",
        title: "Changed by Former Submitter",
        communitySlug: "faceless",
        startAt: NOW + 86_400_000,
      }),
      /do not have permission to update this event/,
    );
    const event = await t.run((ctx) => ctx.db.get(eventId));
    assert.equal(event?.title, "Former Submitter Event");
  });

  it("lets the durable community owner edit and manage media from a normal session", async () => {
    const t = convexTest({ schema, modules });
    const { identity, userId } = await seedOwnedCommunity(t);
    const created = await t.mutation(internal.events.createCommunityEventForApiOwner, {
      actorKind: "personal_api_token",
      ownerUserId: userId,
      title: "Faceless Friday",
      communitySlug: "faceless",
      startAt: NOW + 86_400_000,
      summary: "Created through the public API.",
      notes: "Private production note.",
    });

    await t.withIdentity(identity).mutation(api.events.updateCommunityEvent, {
      currentSlug: created.slug,
      title: "Faceless Friday",
      communitySlug: "faceless",
      startAt: NOW + 86_400_000,
      summary: "Edited through the normal web session.",
      notes: "Private production note.",
    });
    const media = await t.withIdentity(identity).mutation(api.events.configureVrcdnOutput, {
      currentSlug: created.slug,
      key: "main",
      label: "Main output",
    });

    assert.equal(media.state, "draft");
    const stored = await t.run(async (ctx) => ctx.db.get(created.eventId));
    assert.equal(stored?.summary, "Edited through the normal web session.");
    const publicEvent = await t.query(api.events.getPublicBySlug, { slug: created.slug });
    const editableEvent = await t.withIdentity(identity).query(api.events.getEditableBySlug, { slug: created.slug });
    assert.equal("notes" in publicEvent!, false);
    assert.equal(editableEvent?.notes, "Private production note.");
  });

  it("preserves omitted values and clears explicit nullable fields and the world relation", async () => {
    const t = convexTest({ schema, modules });
    const { userId } = await seedOwnedCommunity(t);
    await t.run((ctx) =>
      ctx.db.insert("worlds", {
        slug: "faceless-club",
        displayName: "Faceless Club",
        sortName: "faceless club",
        tags: [],
        visibilityStatus: "public",
        platformCompatibility: ["pc"],
        media: [],
        creatorAttributions: [],
        outboundLinks: [],
        publicationState: "published",
        creationSource: "community",
        updatedAt: NOW,
      }),
    );
    const created = await t.mutation(internal.events.createCommunityEventForApiOwner, {
      actorKind: "personal_api_token",
      ownerUserId: userId,
      title: "Faceless Friday",
      communitySlug: "faceless",
      worldSlug: "faceless-club",
      startAt: NOW + 86_400_000,
      timezone: "UTC",
      summary: "Keep me until explicitly cleared.",
      notes: "Preserved when omitted.",
    });

    await t.mutation(internal.events.updateCommunityEventForApiOwner, {
      actorKind: "personal_api_token",
      ownerUserId: userId,
      currentSlug: created.slug,
      summary: null,
      timezone: null,
      worldSlug: null,
    });

    const result = await t.run(async (ctx) => {
      const event = await ctx.db.get(created.eventId);
      const worldLinks = await ctx.db
        .query("eventWorlds")
        .withIndex("by_eventId", (query) => query.eq("eventId", created.eventId))
        .collect();
      return { event, worldLinks };
    });
    assert.equal(result.event?.summary, undefined);
    assert.equal(result.event?.timezone, undefined);
    assert.equal(result.event?.notes, "Preserved when omitted.");
    assert.deepEqual(result.worldLinks, []);
  });

  it("does not clear the timezone while preserving existing event slots", async () => {
    const t = convexTest({ schema, modules });
    const { userId } = await seedOwnedCommunity(t);
    const startAt = NOW + 86_400_000;
    const created = await t.mutation(internal.events.createCommunityEventForApiOwner, {
      actorKind: "personal_api_token",
      ownerUserId: userId,
      title: "Faceless Friday",
      communitySlug: "faceless",
      startAt,
      timezone: "UTC",
      participantLinks: [],
      slotLinks: [
        {
          displayLabel: "Opening set",
          startAt,
          endAt: startAt + 3_600_000,
        },
      ],
    });

    for (const timezone of [null, "", "   "]) {
      await assert.rejects(
        t.mutation(internal.events.updateCommunityEventForApiOwner, {
          actorKind: "personal_api_token",
          ownerUserId: userId,
          currentSlug: created.slug,
          timezone,
        }),
        /Time zone cannot be cleared while event slots are preserved/,
      );
    }

    const stored = await t.run(async (ctx) => ctx.db.get(created.eventId));
    assert.equal(stored?.timezone, "UTC");
  });
});
