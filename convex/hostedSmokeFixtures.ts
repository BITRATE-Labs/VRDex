import { v } from "convex/values";
import { rejectBrowserIdentityForDeploymentOperation } from "./_browserSessionAuthority";
import { getActiveProfileOwner, grantProfileOwner } from "./_profileOwnership";
import { queueProfileLinkDestinations } from "./_profileLinkDestinationCache";
import { internalMutation } from "./_generated/server";
import { findSlugOwner } from "./_globalSlugs";
import { createProfileSearchDocument, upsertSearchDocument } from "./_searchDocuments";
import { requireHostedSmokeFixture } from "./_previewPersistence";

const fixtureSlug = "vrdex-hosted-smoke-club";
const fixtureMarker = "vrdex-hosted-smoke-fixture";

export const ensurePublicSearchFixture = internalMutation({
  args: {},
  handler: async (ctx) => {
    requireHostedSmokeFixture();

    const now = Date.now();
    const existing = await ctx.db
      .query("profiles")
      .withIndex("by_slug", (index) => index.eq("slug", fixtureSlug))
      .unique();
    const profileFields = {
      slug: fixtureSlug,
      displayName: "VRDex Hosted Smoke Club",
      sortName: "vrdex hosted smoke club",
      aliases: ["VRDex CI Fixture Club"],
      tags: ["club", "vrdex-smoke-fixture"],
      headline: "Deterministic fake profile for hosted API and MCP readiness checks.",
      outboundLinks: [],
      claimState: "unclaimed" as const,
      publicationState: "published" as const,
      publicSurfacingState: "public" as const,
      publicSurfacingUpdatedAt: now,
      publicSurfacingReason: fixtureMarker,
      creationSource: "moderator" as const,
      publishedAt: now,
      updatedAt: now,
      profileType: "community" as const,
      community: {
        subtype: "test-fixture",
        categoryTags: ["club"],
      },
    };
    let profileId;
    let created = false;

    if (existing === null) {
      // The slug is not reserved, so nothing stops a world or event from holding
      // it, and the profile lookup above would not see one. Inserting anyway made
      // a cross-table duplicate that the root route resolves in the fixture's
      // favour, quietly replacing a real entity's page with a CI fixture. The
      // same refusal the non-fixture profile branch below already makes.
      const owner = await findSlugOwner(ctx.db, fixtureSlug);

      if (owner !== null) {
        throw new Error(`Hosted smoke fixture slug is owned by a ${owner.kind}.`);
      }

      profileId = await ctx.db.insert("profiles", profileFields);
      created = true;
    } else {
      if (existing.publicSurfacingReason !== fixtureMarker) {
        throw new Error("Hosted smoke fixture slug is owned by a non-fixture profile.");
      }

      profileId = existing._id;
      await ctx.db.patch(profileId, profileFields);
    }

    const profile = await ctx.db.get(profileId);

    if (profile === null) {
      throw new Error("Hosted smoke fixture profile could not be loaded.");
    }

    await queueProfileLinkDestinations(ctx, profile, now, { previousProfile: existing ?? undefined });
    await upsertSearchDocument(ctx.db, createProfileSearchDocument(profile));

    if (created) {
      await ctx.db.insert("profileAuditEvents", {
        profileId,
        action: "hosted_smoke_fixture_created",
        sourceType: "moderator",
        note: "Deterministic fake profile created by the CI-admin hosted readiness path.",
        createdAt: now,
      });
    }

    return {
      created,
      profileId,
      slug: fixtureSlug,
    };
  },
});

// Operator-only B2B for the shared preview. This never attaches to a supplied profile,
// changes an existing event, or writes recordings. The artists use the normal UI.
export const tracklistRehearsal = internalMutation({
  args: { run: v.string(), expectedDeploymentUrl: v.string(), action: v.union(v.literal("create"), v.literal("clean")) },
  handler: async (ctx, { run, expectedDeploymentUrl, action }) => {
    requireHostedSmokeFixture();
    await rejectBrowserIdentityForDeploymentOperation(ctx);
    if (process.env.VRDEX_DEPLOYMENT_ENV !== "preview" ||
      !/^https:\/\/[a-z0-9-]+\.convex\.cloud$/.test(expectedDeploymentUrl) ||
      process.env.CONVEX_CLOUD_URL !== expectedDeploymentUrl || !/^[0-9a-f]{16}$/.test(run)) {
      throw new Error("Expected the matching tracklist preview.");
    }
    const db = ctx.db;
    const marker = "tracklist-" + run;
    const clubSlug = marker + "-club";
    const people = ["Noa", "Ellis"];
    const actors = await Promise.all(people.map(async name => {
      const slug = marker + "-" + name.toLowerCase();
      const user = await db.query("users").withIndex("email", q => q.eq("email", slug + "+clerk_test@e2e.vrdex.net")).unique();
      if (!user?.clerkUserId || user.emailVerificationTime === undefined) throw new Error("Verified test users required.");
      const grants = await db.query("profileOwners").withIndex("by_userId_state", q => q.eq("userId", user._id)).take(2);
      return { name, slug, user, grants };
    }));
    const event = await db.query("events").withIndex("by_slug", q => q.eq("slug", marker)).unique();
    if (action === "create") {
      if (event || actors.some(a => a.grants.length || a.user._creationTime < Date.now() - 3_600_000) ||
          (await Promise.all([clubSlug, ...actors.map(a => a.slug)].map(slug => findSlugOwner(db, slug)))).some(Boolean)) {
        throw new Error("Use a fresh tracklist fixture.");
      }
      const now = Date.now();
      const common = {
        aliases: [], tags: [], publicationState: "published" as const,
        publicSurfacingState: "public" as const, publicSurfacingReason: marker,
        creationSource: "moderator" as const, updatedAt: now, publishedAt: now,
      };
      const clubId = await db.insert("profiles", {
        ...common, profileType: "community", displayName: "Tracklist test", sortName: "tracklist test",
        slug: clubSlug, community: { categoryTags: [] }, claimState: "unclaimed",
      });
      const performers = await Promise.all(actors.map(async ({ user, slug, name }) => {
        const profileId = await db.insert("profiles", {
          ...common, profileType: "person", slug, displayName: name, sortName: name.toLowerCase(),
          person: { roleTags: ["DJ"] }, claimState: "claimed_verified",
        });
        await grantProfileOwner(db, { profileId, userId: user._id, now });
        return { label: name, personProfileId: profileId };
      }));
      const startAt = now - 3_600_000;
      const endAt = now - 900_000;
      const times = { startAt, endAt, updatedAt: now, sourceType: "manual" as const, sourceLabel: marker };
      const eventId = await db.insert("events", {
        ...times, slug: marker, communityProfileId: clubId, communityName: "Tracklist test",
        title: "DJ Studio tracklist test", sortTitle: "dj studio tracklist test", eventStatus: "scheduled",
        publishedAt: now, publicationState: "published",
      });
      await db.insert("eventSlots", {
        ...times, eventId, position: 0, roleLabel: "DJ", confidence: 1, clientKey: marker,
        performers, personProfileId: performers[0].personProfileId, displayLabel: "Noa b2b Ellis", reviewState: "confirmed",
      });
      return { created: true, slug: marker, clubSlug };
    }

    // Refuse to sweep edits or recordings. The operator first withdraws each
    // recording as its actual artist, then closes the two browser sessions.
    if (!event?.communityProfileId || event.sourceLabel !== marker || event.publishedAt !== event.updatedAt) {
      throw new Error("Unrecognized tracklist event.");
    }
    const club = await db.get(event.communityProfileId);
    const slots = await db.query("eventSlots").withIndex("by_eventId", q => q.eq("eventId", event._id)).take(2);
    const [slot] = slots;
    if (club?.slug !== clubSlug || club.publicSurfacingReason !== marker || club.updatedAt !== event.updatedAt ||
        await getActiveProfileOwner(db, club._id) || slots.length !== 1 || slot.sourceLabel !== marker ||
        slot.updatedAt !== event.updatedAt || slot.performers?.length !== 2) throw new Error("Changed fixture.");
    const links = await db.query("eventSetRecordings").withIndex("by_event_slot_artist", q => q.eq("eventId", event._id)).take(3);
    if (links.length > 2 || links.some(l => l.slotId !== slot._id || l.url !== undefined || l.timelineId !== undefined ||
        !actors.some(a => a.grants[0]?._id === l.ownershipId && a.grants[0].profileId === l.artistId))) {
      throw new Error("Withdraw test recordings first.");
    }
    for (const [i, { slug, user, grants }] of actors.entries()) {
      const [grant] = grants;
      if (grants.length !== 1 || grant.profileId !== slot.performers[i].personProfileId ||
          grant.roleKey !== "owner" || grant.state !== "active") throw new Error("Changed owner.");
      const profile = await db.get(grant.profileId);
      if (profile?.publicSurfacingReason !== marker || profile.slug !== slug || profile.updatedAt !== event.updatedAt ||
          (await getActiveProfileOwner(db, profile._id))?._id !== grant._id) throw new Error("Changed artist.");
      await db.delete(grant._id);
      await db.delete(profile._id);
      await db.delete(user._id);
    }
    for (const link of links) await db.delete(link._id);
    await db.delete(slot._id);
    await db.delete(event._id);
    await db.delete(club._id);
    return { cleaned: true, withdrawn: links.length };
  },
});
