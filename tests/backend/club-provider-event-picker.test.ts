import { publishedClubEvent } from "./_connectedClubFixture";
import assert from "node:assert/strict";
import { it } from "node:test";
import { ref, setup } from "./_clubProviderReadFixture";

it("event picker paginates only the current club and instance roles need no membership feature", async (test) => {
  test.mock.timers.enable({ apis: ["setTimeout"] });
  const s = await setup();
  await s.t.run(async (ctx) => {
    const profile = await ctx.db.get(s.communityProfileId);
    const { _id, _creationTime, ...values } = profile!;
    const other = await ctx.db.insert("profiles", { ...values, slug: "other" });
    for (let i = 0; i < 3; i++)
      await ctx.db.insert("events", {
        slug: `event-${i}`,
        title: `Event ${i}`,
        sortTitle: `event ${i}`,
        startAt: Date.now() + i * 60000,
        communityProfileId: i === 2 ? other : s.communityProfileId,
        sourceType: "manual",
        sourceLabel: "test",
        eventStatus: "scheduled",
        publicationState: "published",
        publishedAt: Date.now(),
        updatedAt: Date.now(),
      });
    await ctx.db.insert("events", {
      slug: "time-tba",
      title: "Time TBA",
      sortTitle: "time tba",
      scheduleKind: "date_only",
      eventDate: "2026-10-01",
      sortAt: Date.parse("2026-10-01T00:00:00Z"),
      ...publishedClubEvent(s.communityProfileId),
    });
    await ctx.db.patch(s.integrationId, { enabledFeatures: ["instances"] });
  });
  const first = await s.owner.query(ref("listEvents"), {
    communityProfileId: s.communityProfileId,
    paginationOpts: { numItems: 1, cursor: null },
  });
  assert.equal(first.page[0].title, "Event 1");
  assert.equal(first.isDone, false);
  const second = await s.owner.query(ref("listEvents"), {
    communityProfileId: s.communityProfileId,
    paginationOpts: { numItems: 1, cursor: first.continueCursor },
  });
  assert.equal(second.page[0].title, "Event 0");
  assert.equal(second.isDone, true);
  await assert.rejects(
    s.t.query(ref("listEvents"), {
      communityProfileId: s.communityProfileId,
      paginationOpts: { numItems: 1, cursor: null },
    }),
  );
  assert.ok(
    await s.owner.mutation(ref("request"), {
      communityProfileId: s.communityProfileId,
      params: { kind: "instance_roles", n: 100, offset: 0 },
    }),
  );
});

it("event picker hides drafts from instance staff while filling published pages", async test => {
  test.mock.timers.enable({ apis: ["setTimeout"] });
  const s = await setup();
  const now = Date.now();
  const subject = {
    subject: "instance-event-staff", issuer: "https://test.clerk.accounts.dev",
    tokenIdentifier: "https://test.clerk.accounts.dev|instance-event-staff",
  };
  await s.t.run(async ctx => {
    await ctx.db.insert("users", { clerkUserId: subject.subject });
    await ctx.db.patch(s.roleId, { permissions: ["manage_instances"] });
    await ctx.db.insert("communityAuthorities", {
      communityProfileId: s.communityProfileId, subject,
      subjectTokenIdentifier: subject.tokenIdentifier,
      roleId: s.roleId, roleKey: "staff", roleLabel: "Staff",
      state: "active", grantedAt: now, updatedAt: now,
    });
    for (const [title, offset, publicationState] of [
      ["Published older", 1, "published"],
      ["Private", 2, "draft_private"],
      ["Published newer", 3, "published"],
    ] as const) await ctx.db.insert("events", {
      title, sortTitle: title.toLowerCase(), startAt: now + offset * 60_000,
      communityProfileId: s.communityProfileId, sourceType: "manual",
      sourceLabel: "test", eventStatus: "scheduled", publicationState,
      updatedAt: now,
    });
  });
  const staff = s.t.withIdentity(subject);
  const args = { communityProfileId: s.communityProfileId, paginationOpts: { numItems: 1, cursor: null as string | null } };
  const first = await staff.query(ref("listEvents"), args);
  assert.deepEqual(first.page.map((event: { title: string }) => event.title), ["Published newer"]);
  const second = await staff.query(ref("listEvents"), { ...args, paginationOpts: { numItems: 1, cursor: first.continueCursor } });
  assert.deepEqual(second.page.map((event: { title: string }) => event.title), ["Published older"]);
  assert.equal(second.isDone, true);
  const owner = await s.owner.query(ref("listEvents"), { ...args, paginationOpts: { numItems: 3, cursor: null } });
  assert.deepEqual(owner.page.map((event: { title: string }) => event.title), ["Published newer", "Private", "Published older"]);
});

it("event picker projects only a single confirmed bounded VRChat world", async (test) => {
  test.mock.timers.enable({ apis: ["setTimeout"] });
  const s = await setup();
  await s.t.run(async (ctx) => {
    for (const [name, count, confirmed] of [
      ["known", 1, true],
      ["missing", 0, true],
      ["ambiguous", 2, true],
      ["unconfirmed", 1, false],
      ["overflow", 21, true],
    ] as const) {
      const eventId = await ctx.db.insert("events", {
        slug: name,
        title: name,
        sortTitle: name,
        startAt: Date.now(),
        communityProfileId: s.communityProfileId,
        sourceType: "manual",
        sourceLabel: "test",
        eventStatus: "scheduled",
        publicationState: "draft_private",
        updatedAt: Date.now(),
      });
      for (let i = 0; i < count; i++) {
        const worldId = await ctx.db.insert("worlds", {
          slug: `${name}-${i}`,
          displayName: name,
          sortName: name,
          tags: [],
          vrchatWorldId: `wrld_${String(i + 1).padStart(8, "0")}-1111-1111-1111-111111111111`,
          visibilityStatus: "public",
          platformCompatibility: [],
          media: [],
          creatorAttributions: [],
          outboundLinks: [],
          publicationState: "published",
          creationSource: "self",
          updatedAt: Date.now(),
        });
        await ctx.db.insert("eventWorlds", {
          eventId,
          worldId,
          eventStartAt: Date.now(),
          eventEndAt: Date.now() + 3600000,
          eventPublicationState: "draft_private",
          eventStatus: "scheduled",
          sourceType: "manual",
          confidence: 1,
          confirmationState: confirmed ? "confirmed" : "unconfirmed",
          updatedAt: Date.now(),
        });
      }
    }
  });
  const result = await s.owner.query(ref("listEvents"), {
    communityProfileId: s.communityProfileId,
    paginationOpts: { numItems: 25, cursor: null },
  });
  const values = Object.fromEntries(
    result.page.map(
      (event: { title: string; vrchatWorldId: string | null }) => [
        event.title,
        event.vrchatWorldId,
      ],
    ),
  );
  assert.deepEqual(values, {
    known: "wrld_00000001-1111-1111-1111-111111111111",
    missing: null,
    ambiguous: null,
    unconfirmed: null,
    overflow: null,
  });
});
