import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { borderedAvatar } from "./_profileRecords";

import type { Doc } from "../../convex/_generated/dataModel";
import type { DatabaseReader } from "../../convex/_generated/server";
import {
  getPublicEventPreviews,
  toPublicEvent,
  toPublicEventPreviewFromRecord,
} from "../../convex/_eventPublic";
import { activeOwner, primaryLogo } from "./_communityRecords";

function harborSession(now: number) {
  return {
    slug: "afterglow-harbor-sessions-2026-06-14",
    title: "Afterglow Harbor Sessions",
    sortTitle: "afterglow harbor sessions",
    startAt: Date.UTC(2026, 5, 14, 22, 0, 0),
    sourceType: "community",
    sourceLabel: "Fixture event listing",
    eventStatus: "scheduled",
    publicationState: "published",
    updatedAt: now,
  };
}

function lineupPerformer(event: Doc<"events">, now: number) {
  const person = {
    slug: "dj-aurora",
    displayName: "DJ Aurora",
    sortName: "dj aurora",
    aliases: [],
    tags: [],
    claimState: "unclaimed",
    publicationState: "published",
    publicSurfacingState: "public",
    creationSource: "community",
    updatedAt: now,
    profileType: "person",
    person: { roleTags: ["DJ"] },
  };
  const participant = {
    eventId: "event123",
    personProfileId: "profile123",
    eventStartAt: event.startAt,
    roleLabel: "Performer",
    sourceType: "community",
    sourceLabel: "Fixture lineup",
    confirmationState: "confirmed",
    updatedAt: now,
  } as unknown as Doc<"eventParticipants">;
  return { person, participant };
}

function broadcastMedia(state: "ready" | "draft", now: number) {
  const browserLink = {
    platform: "browser",
    label: "Browser watch link",
    url: "https://panel.vrcdn.live/preview/basicbit",
  };
  const mediaProgram = {
    _id: "program123",
    eventId: "event123",
    state,
    publicLinks: [{ ...browserLink, label: state === "ready" ? browserLink.label : "Draft stream" }],
    directFallbackLinks: [],
    createdAt: now,
    updatedAt: now,
  } as unknown as Doc<"eventMediaPrograms">;
  const mediaOutput = {
    _id: "output123",
    programId: "program123",
    eventId: "event123",
    key: "main-vrcdn",
    type: "vrcdn",
    accountModel: "operator_owned",
    state,
    label: state === "ready" ? "Event stream" : "Draft stream",
    playbackLinks: state === "ready"
      ? [browserLink, { platform: "standalone", label: "Quest stream", url: "https://stream.vrcdn.live/live/basicbit.live.ts" }]
      : [browserLink],
    createdAt: now,
    updatedAt: now,
  } as unknown as Doc<"eventMediaOutputs">;
  return { mediaProgram, mediaOutput };
}

describe("public event projection", () => {
  function createEmptyEventAssociationDb(onQuery: (table: string) => void = () => {}) {
    const indexedQuery = {
      take: async () => [],
      filter: () => indexedQuery,
    };
    const query = {
      withIndex: () => indexedQuery,
    };

    return {
      get: async () => null,
      query: (table: string) => {
        onQuery(table);
        return query;
      },
    } as unknown as DatabaseReader;
  }

  it("projects event details with safe URLs and public participant links", () => {
    const now = Date.UTC(2026, 4, 24, 12, 0, 0);
    const event = {
      _id: "event123",
      slug: "afterglow-harbor-sessions-2026-06-14",
      title: "Afterglow Harbor Sessions",
      sortTitle: "afterglow harbor sessions",
      startAt: now + 86_400_000,
      doorsOpenAt: now + 84_600_000,
      endAt: now + 90_000_000,
      timezone: "UTC",
      communityName: "Afterglow Social",
      summary: "A confirmed fixture event.",
      notes: "Bring water.",
      posterImageUrl: "https://example.invalid/poster.png",
      bannerImageUrl: "https://example.invalid/banner.png",
      thumbnailImageUrl: "https://example.invalid/card.png",
      watchSurfaceEnabled: true,
      mediaLinks: [
        {
          type: "watch",
          label: "Watch",
          url: "https://example.invalid/watch",
          presentation: "open",
        },
        {
          type: "other",
          label: "Unsafe",
          url: "http://example.invalid/unsafe",
          presentation: "open",
        },
      ],
      sourceType: "community",
      sourceLabel: "Community listing",
      sourceUrl: "http://example.invalid/source",
      eventStatus: "scheduled",
      publicationState: "published",
      updatedAt: now,
    } as unknown as Doc<"events">;
    const community = {
      slug: "afterglow-social",
      displayName: "Afterglow Social",
      aliases: [],
      tags: [],
      claimState: "unclaimed",
      publicationState: "published",
      publicSurfacingState: "public",
      creationSource: "community",
      updatedAt: now,
      profileType: "community",
      avatarImageUrl: "https://example.invalid/community-avatar.png",
      community: {
        categoryTags: [],
      },
    } as unknown as Doc<"profiles">;
    const world = {
      slug: "neon-harbor",
      displayName: "Neon Harbor",
      tags: ["Club world"],
      summary: "A venue world.",
      heroImageUrl: "https://example.invalid/world-hero.png",
      visibilityStatus: "public",
      platformCompatibility: ["pc"],
      media: [],
      creatorAttributions: [],
      outboundLinks: [],
      publicationState: "published",
      creationSource: "self",
      updatedAt: now,
    } as unknown as Doc<"worlds">;
    const worldAssociation = {
      eventId: "event123",
      worldId: "world123",
      eventStartAt: event.startAt,
      sourceType: "manual",
      confidence: 1,
      confirmationState: "confirmed",
      updatedAt: now,
    } as unknown as Doc<"eventWorlds">;
    const { person: performer, participant } = lineupPerformer(event, now);
    const person = {
      ...performer,
      avatarImageUrl: "https://example.invalid/dj-aurora.png",
      fieldVisibility: {
        avatarImageUrl: "public",
      },
    } as unknown as Doc<"profiles">;

    const slot = {
      eventId: "event123",
      eventStartAt: event.startAt,
      position: 0,
      startAt: event.startAt,
      endAt: event.startAt + 2_700_000,
      personProfileId: "profile123",
      displayLabel: "DJ Aurora",
      roleLabel: "House",
      sourceType: "community",
      sourceLabel: "Fixture lineup",
      confidence: 1,
      reviewState: "confirmed",
      updatedAt: now,
    } as unknown as Doc<"eventSlots">;

    const avatarAppearance = borderedAvatar();
    const publicEvent = toPublicEvent({
      event,
      community,
      communityImageUrl: "https://example.invalid/community-media-kit.png",
      communityAvatarAppearance: avatarAppearance,
      worlds: [{ association: worldAssociation, world }],
      participants: [{
        association: participant,
        profile: person,
        imageUrl: "https://example.invalid/dj-aurora-media-kit.png",
        avatarAppearance,
      }],
      slots: [{
        slot,
        profile: person,
        imageUrl: "https://example.invalid/dj-aurora-media-kit.png",
        avatarAppearance,
      }],
    });

    assert.notEqual(publicEvent, null);
    assert.ok(publicEvent?.mediaLinks);
    assert.equal(publicEvent.slug, "afterglow-harbor-sessions-2026-06-14");
    assert.equal(publicEvent.doorsOpenAt, now + 84_600_000);
    assert.equal(publicEvent.bannerImageUrl, "https://example.invalid/banner.png");
    assert.equal(publicEvent.thumbnailImageUrl, "https://example.invalid/card.png");
    assert.equal(publicEvent.authoredBannerImageUrl, "https://example.invalid/banner.png");
    assert.equal(publicEvent.authoredThumbnailImageUrl, "https://example.invalid/card.png");
    assert.equal(publicEvent.communityImageUrl, "https://example.invalid/community-media-kit.png");
    assert.deepEqual(publicEvent.communityAvatarAppearance, avatarAppearance);
    assert.equal(publicEvent.watchSurfaceEnabled, true);
    assert.equal("notes" in publicEvent!, false);
    assert.equal(publicEvent.mediaLinks.length, 1);
    const publicWorld = publicEvent.worlds[0];
    assert.ok(publicWorld);
    assert.equal(publicWorld.heroImageUrl, "https://example.invalid/world-hero.png");
    assert.equal(publicWorld.displayName, "Neon Harbor");
    const publicParticipant = publicEvent.participants[0];
    assert.ok(publicParticipant);
    assert.equal(publicParticipant.displayName, "DJ Aurora");
    assert.equal(publicParticipant.imageUrl, "https://example.invalid/dj-aurora-media-kit.png");
    assert.deepEqual(publicParticipant.avatarAppearance, avatarAppearance);
    const publicSlot = publicEvent.slots[0];
    assert.ok(publicSlot);
    assert.equal(publicSlot.displayLabel, "DJ Aurora");
    assert.equal(publicSlot.performer?.imageUrl, "https://example.invalid/dj-aurora-media-kit.png");
    assert.deepEqual(publicSlot.performer?.avatarAppearance, avatarAppearance);
    assert.equal(publicSlot.discord.shortTime, "<t:1779710400:t>");
    assert.equal("url" in publicEvent.source, false);
  });

  it("does not project unlisted profile images onto event cards", () => {
    const now = Date.UTC(2026, 4, 24, 12, 0, 0);
    const event = harborSession(now) as unknown as Doc<"events">;
    const { person: performer, participant } = lineupPerformer(event, now);
    const person = {
      ...performer,
      avatarImageUrl: "https://example.invalid/unlisted-avatar.png",
      bannerImageUrl: "https://example.invalid/private-banner.png",
      fieldVisibility: {
        avatarImageUrl: "unlisted",
        bannerImageUrl: "private",
      },
    } as unknown as Doc<"profiles">;

    const publicEvent = toPublicEvent({
      event,
      worlds: [],
      participants: [{ association: participant, profile: person }],
      slots: [],
    });

    assert.equal(publicEvent?.participants[0]?.imageUrl, undefined);
  });

  it("defaults public watch-surface promotion off without hiding links", () => {
    const now = Date.UTC(2026, 4, 24, 12, 0, 0);
    const event = {
      _id: "event123",
      ...harborSession(now),
      posterImageUrl: "https://example.invalid/poster.png",
      mediaLinks: [
        {
          type: "watch",
          label: "Event stream",
          url: "https://example.invalid/watch",
          presentation: "open",
        },
      ],
    } as unknown as Doc<"events">;

    const publicEvent = toPublicEvent({ event, worlds: [], participants: [], slots: [] });

    assert.equal(publicEvent?.watchSurfaceEnabled, false);
    assert.equal(publicEvent?.bannerImageUrl, "https://example.invalid/poster.png");
    assert.equal(publicEvent?.thumbnailImageUrl, "https://example.invalid/poster.png");
    assert.equal(publicEvent?.authoredBannerImageUrl, undefined);
    assert.equal(publicEvent?.authoredThumbnailImageUrl, undefined);
    assert.deepEqual(publicEvent?.mediaLinks, [
      {
        type: "watch",
        label: "Event stream",
        url: "https://example.invalid/watch",
        presentation: "open",
      },
    ]);
  });

  it("keeps public slot labels when performer profiles are not projected", () => {
    const now = Date.UTC(2026, 4, 24, 12, 0, 0);
    const event = {
      ...harborSession(now),
      doorsOpenAt: Date.UTC(2026, 5, 14, 21, 30, 0),
      watchSurfaceEnabled: true,
    } as unknown as Doc<"events">;
    const slot = {
      eventId: "event123",
      eventStartAt: event.startAt,
      position: 0,
      startAt: event.startAt,
      personProfileId: "profile123",
      displayLabel: "DJ Aurora",
      roleLabel: "House",
      sourceType: "community",
      sourceLabel: "Fixture lineup",
      confidence: 1,
      reviewState: "confirmed",
      updatedAt: now,
    } as unknown as Doc<"eventSlots">;

    const publicEvent = toPublicEvent({ event, worlds: [], participants: [], slots: [{ slot }] });

    assert.equal(publicEvent?.slots.length, 1);
    assert.equal(publicEvent?.slots[0]?.displayLabel, "DJ Aurora");
    assert.equal(publicEvent?.slots[0]?.performer, undefined);
  });

  it("projects ready event media outputs into public watch links", () => {
    const now = Date.UTC(2026, 4, 24, 12, 0, 0);
    const event = {
      _id: "event123",
      ...harborSession(now),
      watchSurfaceEnabled: true,
    } as unknown as Doc<"events">;
    const { mediaProgram, mediaOutput } = broadcastMedia("ready", now);

    const publicEvent = toPublicEvent({ event, worlds: [], participants: [], slots: [], mediaProgram, mediaOutputs: [mediaOutput] });

    assert.deepEqual(publicEvent?.authoredMediaLinks, []);
    assert.deepEqual(publicEvent?.mediaLinks, [
      {
        type: "watch",
        label: "Event stream",
        // Every VRCDN input shape resolves to the transport stream, which is
        // what actually plays. The panel preview URL passed through untouched
        // only because the parser did not recognize that host, which put a link
        // to VRCDN's operator console on a public event page.
        //
        // This pinned the `.m3u8` until it turned out VRCDN publishes no HLS
        // and that URL answers `404` even mid-broadcast, so what was being
        // asserted here was a dead link.
        url: "https://stream.vrcdn.live/live/basicbit.live.ts",
        presentation: "open",
      },
      {
        type: "vrcdn",
        label: "Quest stream",
        url: "https://stream.vrcdn.live/live/basicbit.live.ts",
        presentation: "copy",
      },
    ]);
  });

  it("does not project draft event media outputs", () => {
    const now = Date.UTC(2026, 4, 24, 12, 0, 0);
    const event = {
      _id: "event123",
      ...harborSession(now),
    } as unknown as Doc<"events">;
    const { mediaProgram, mediaOutput } = broadcastMedia("draft", now);

    const publicEvent = toPublicEvent({ event, worlds: [], participants: [], slots: [], mediaProgram, mediaOutputs: [mediaOutput] });

    assert.deepEqual(publicEvent?.mediaLinks, []);
  });

  it("creates compact previews for profile and community event sections", () => {
    const event = {
      ...harborSession(1),
      doorsOpenAt: Date.UTC(2026, 5, 14, 21, 30, 0),
      sourceLabel: "Community listing",
    } as unknown as Doc<"events">;
    const preview = toPublicEventPreviewFromRecord({ event, worlds: [], participants: [], slots: [] });

    assert.equal(preview.slug, "afterglow-harbor-sessions-2026-06-14");
    assert.equal(preview.scheduleKind, "timed");
    assert.equal(preview.eventDate, "2026-06-14");
    assert.equal(preview.startAt, Date.UTC(2026, 5, 14, 22, 0, 0));
    assert.equal(preview.doorsOpenAt, Date.UTC(2026, 5, 14, 21, 30, 0));
    assert.equal(preview.participantCount, 0);
    assert.deepEqual(preview.worlds, []);
  });

  it("allows explicit preview limits above the compact section default", async () => {
    const now = Date.UTC(2026, 4, 24, 12, 0, 0);
    const events = Array.from(
      { length: 8 },
      (_, index) =>
        ({
          slug: `afterglow-harbor-${index + 1}`,
          title: `Afterglow Harbor ${index + 1}`,
          sortTitle: `afterglow harbor ${index + 1}`,
          startAt: now + index * 3_600_000,
          sourceType: "community",
          sourceLabel: "Community listing",
          eventStatus: "scheduled",
          publicationState: "published",
          updatedAt: now,
        }) as unknown as Doc<"events">,
    );
    let mediaProgramQueries = 0;
    const db = createEmptyEventAssociationDb((table) => {
      if (table === "eventMediaPrograms") {
        mediaProgramQueries += 1;
      }
    });

    const defaultPreviews = await getPublicEventPreviews(db, events, { now });
    const expandedPreviews = await getPublicEventPreviews(db, events, { now, limit: 8 });

    assert.equal(defaultPreviews.length, 6);
    assert.equal(expandedPreviews.length, 8);
    assert.equal(expandedPreviews[7]?.title, "Afterglow Harbor 8");
    assert.equal(mediaProgramQueries, 14);
  });

  it("does not hydrate participant media kits for compact previews", async () => {
    const now = Date.UTC(2026, 4, 24, 12, 0, 0);
    const event = {
      _id: "event123",
      slug: "afterglow-harbor",
      title: "Afterglow Harbor",
      sortTitle: "afterglow harbor",
      startAt: now + 3_600_000,
      sourceType: "community",
      sourceLabel: "Community listing",
      eventStatus: "scheduled",
      publicationState: "published",
      updatedAt: now,
    } as unknown as Doc<"events">;
    const participant = {
      _id: "participant123",
      eventId: event._id,
      personProfileId: "profile123",
      roleLabel: "DJ",
      sourceType: "community",
      sourceLabel: "Fixture lineup",
      confirmationState: "confirmed",
      updatedAt: now,
    } as unknown as Doc<"eventParticipants">;
    const profile = {
      _id: participant.personProfileId,
      profileType: "person",
      slug: "dj-aurora",
      displayName: "DJ Aurora",
      sortName: "dj aurora",
      aliases: [],
      tags: [],
      claimState: "claimed_verified",
      publicationState: "published",
      publicSurfacingState: "public",
      creationSource: "self",
      avatarImageUrl: "https://example.invalid/dj-aurora.png",
      person: { roleTags: [] },
      updatedAt: now,
    } as unknown as Doc<"profiles">;
    const queriedTables: string[] = [];
    const db = {
      get: async (id: string) => id === profile._id ? profile : null,
      query: (table: string) => {
        queriedTables.push(table);
        const records = table === "eventParticipants" ? [participant] : [];
        const indexedQuery = {
          filter: () => indexedQuery,
          take: async () => records,
        };

        return {
          withIndex: () => indexedQuery,
        };
      },
    } as unknown as DatabaseReader;

    const previews = await getPublicEventPreviews(db, [event], { now });

    assert.equal(previews[0]?.participantCount, 1);
    assert.equal(queriedTables.includes("profileAssets"), false);
    assert.equal(queriedTables.includes("profileAssetPlacements"), false);
    assert.equal(queriedTables.includes("profileAssetDisplayPreferences"), false);
  });
});


describe("managed community identity images", () => {
  it("retains owner and staff scope while using only public discovery images", async () => {
    const { convexTest } = await import("convex-test");
    const { api } = await import("../../convex/_generated/api");
    const { schema } = await import("./_convexTestSchema");
    const { clerkTestIdentity } = await import("./_clerkTestIdentity");
    const t = convexTest({
      schema,
      modules: {
        "../../convex/_generated/api.ts": () =>
          import("../../convex/_generated/api"),
        "../../convex/events.ts": () => import("../../convex/events"),
      },
    });
    const owner = clerkTestIdentity("identity-owner");
    const staff = clerkTestIdentity("identity-staff");
    const outsider = clerkTestIdentity("identity-outsider");
    await t.run(async (ctx) => {
      const ownerId = await ctx.db.insert("users", {
        clerkUserId: owner.subject,
        name: "Owner",
      });
      await ctx.db.insert("users", {
        clerkUserId: staff.subject,
        name: "Staff",
      });
      await ctx.db.insert("users", {
        clerkUserId: outsider.subject,
        name: "Outsider",
      });
      for (const [slug, visibility] of [
        ["visible-club", "public"],
        ["hidden-image-club", "private"],
        ["unlisted-image-club", "unlisted"],
        ["visible-logo-club", "public"],
      ] as const) {
        const profileId = await ctx.db.insert("profiles", {
          profileType: "community",
          slug,
          displayName: slug,
          sortName: slug,
          aliases: [],
          tags: [],
          claimState: "claimed_verified",
          publicationState: "published",
          publicSurfacingState: "public",
          creationSource: "self",
          updatedAt: 1,
          community: { categoryTags: [] },
          avatarImageUrl: `https://example.test/${slug}.png`,
          fieldVisibility: {
            avatarImageUrl: visibility,
            bannerImageUrl: visibility,
            mediaKit: visibility,
          },
        });
        if (slug !== "visible-club") {
          const assetId = await ctx.db.insert("profileAssets", {
            profileId,
            storageKey: `${slug}/logo.png`,
            mimeType: "image/png",
            byteSize: 100,
            visibility: "public",
            source: "owner_authored",
            uploadedBy: {
              issuer: owner.issuer,
              subject: owner.subject,
              tokenIdentifier: owner.tokenIdentifier,
            },
            uploadedAt: 1,
            state: "active",
            updatedAt: 1,
          });
          await ctx.db.insert("profileAssetPlacements", primaryLogo(profileId, assetId, 1));
        }
        await ctx.db.insert("profileOwners", activeOwner(profileId, ownerId, 1));
        await ctx.db.insert("communityAuthorities", {
          communityProfileId: profileId,
          subjectTokenIdentifier: staff.tokenIdentifier,
          subject: {
            issuer: staff.issuer,
            subject: staff.subject,
            tokenIdentifier: staff.tokenIdentifier,
          },
          capabilities: ["manage_events"],
          roleLabel: "Event staff",
          state: "active",
          grantedAt: 1,
          updatedAt: 1,
        });
      }
    });
    const owned = await t
      .withIdentity(owner)
      .query(api.events.listManagedCommunities, {});
    const staffed = await t
      .withIdentity(staff)
      .query(api.events.listManagedCommunities, {});
    assert.deepEqual(
      owned.map((row) => row.slug),
      [
        "hidden-image-club",
        "unlisted-image-club",
        "visible-club",
        "visible-logo-club",
      ],
    );
    assert.deepEqual(
      staffed.map((row) => row.slug),
      owned.map((row) => row.slug),
    );
    assert.equal(
      owned.find((row) => row.slug === "visible-club")?.imageUrl,
      "https://example.test/visible-club.png",
    );
    assert.equal(
      staffed.find((row) => row.slug === "visible-club")?.imageUrl,
      "https://example.test/visible-club.png",
    );
    const logoUrl = owned.find(
      (row) => row.slug === "visible-logo-club",
    )?.imageUrl;
    assert.match(
      logoUrl ?? "",
      /^\/api\/v0\/profiles\/visible-logo-club\/assets\/[^/]+\/file$/,
    );
    assert.equal(
      staffed.find((row) => row.slug === "visible-logo-club")?.imageUrl,
      logoUrl,
    );
    for (const row of [...owned, ...staffed].filter(
      (row) =>
        row.slug === "hidden-image-club" || row.slug === "unlisted-image-club",
    ))
      assert.equal(row.imageUrl, undefined);
    assert.deepEqual(
      await t
        .withIdentity(outsider)
        .query(api.events.listManagedCommunities, {}),
      [],
    );
  });
});
