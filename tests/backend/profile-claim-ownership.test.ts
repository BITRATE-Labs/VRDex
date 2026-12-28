import assert from "node:assert/strict";
import { matchingOwners } from "./_profileRecords";
import { describe, it } from "node:test";
import type { Doc, Id } from "../../convex/_generated/dataModel";
import { approveProfileClaimForUser, grantProfileOwner } from "../../convex/_profileOwnership";
import { createClaimedDiscordProfileForUser } from "../../convex/_profileClaimCreation";
import { activeOwner } from "./_communityRecords";

type ProfileClaimTestTable =
  | "profiles"
  | "profileOwners"
  | "profileClaimRequests"
  | "profileAuditEvents"
  | "searchDocuments"
  | "shortLinks"
  | "vocabularyTerms"
  | "profileSuppressionRequests"
  // Slug uniqueness is global across the three root-routed entity types, so
  // assigning a profile slug reads these too.
  | "worlds"
  | "events";
type ProfileClaimTestRow = Record<string, unknown> & {
  _id: string;
  _creationTime: number;
};

type IndexPredicate = { field: string; value: unknown };
type IndexBuilder = (query: { eq: (field: string, value: unknown) => unknown }) => unknown;

function equalityPredicates(build: IndexBuilder): IndexPredicate[] {
  const predicates: IndexPredicate[] = [];
  const query = {
    eq(field: string, value: unknown) {
      predicates.push({ field, value });
      return query;
    },
  };
  build(query);
  return predicates;
}

function valueAtPath(row: ProfileClaimTestRow, path: string): unknown {
  return path.split(".").reduce<unknown>((value, segment) => {
    if (value === null || typeof value !== "object") {
      return undefined;
    }

    return (value as Record<string, unknown>)[segment];
  }, row);
}

function createProfileClaimTestDb(
  initial: Partial<Record<ProfileClaimTestTable, Array<Partial<ProfileClaimTestRow>>>> = {},
) {
  const tableNames: ProfileClaimTestTable[] = [
    "profiles",
    "profileOwners",
    "profileClaimRequests",
    "profileAuditEvents",
    "searchDocuments",
    "shortLinks",
    "vocabularyTerms",
    "profileSuppressionRequests",
    "worlds",
    "events",
  ];
  const tables = Object.fromEntries(
    tableNames.map((tableName) => [
      tableName,
      (initial[tableName] ?? []).map((row, index) => ({
        _id: `${tableName}-seed-${index}`,
        _creationTime: index,
        ...row,
      })) as ProfileClaimTestRow[],
    ]),
  ) as Record<ProfileClaimTestTable, ProfileClaimTestRow[]>;
  let sequence = 0;

  function allRows() {
    return tableNames.flatMap((tableName) => tables[tableName]);
  }

  const db = {
    async get(id: string) {
      return allRows().find((row) => row._id === id) ?? null;
    },
    query(tableName: ProfileClaimTestTable) {
      return {
        withIndex(_indexName: string, builder: IndexBuilder) {
          const filters = equalityPredicates(builder);

          function matchingRows() {
            return tables[tableName].filter((row) =>
              filters.every((filter) => valueAtPath(row, filter.field) === filter.value),
            );
          }

          return {
            async unique() {
              const rows = matchingRows();

              if (rows.length > 1) {
                throw new Error("Expected unique query result.");
              }

              return rows[0] ?? null;
            },
            async take(limit: number) {
              return matchingRows().slice(0, limit);
            },
            async collect() {
              return matchingRows();
            },
          };
        },
      };
    },
    async insert(tableName: ProfileClaimTestTable, document: Record<string, unknown>) {
      sequence += 1;
      const row = {
        _id: `${tableName}-${sequence}`,
        _creationTime: sequence,
        ...document,
      };

      tables[tableName].push(row);

      return row._id;
    },
    async patch(id: string, patch: Record<string, unknown>) {
      const row = allRows().find((entry) => entry._id === id);

      if (row === undefined) {
        throw new Error(`Missing row ${id}.`);
      }

      Object.assign(row, patch);
    },
  };

  return { db, tables };
}

describe("profile ownership helpers", () => {
  function createOwnerDb(existingOwners: Array<Record<string, unknown>>) {
    const inserted: Array<{ table: string; document: Record<string, unknown> }> = [];

    return {
      inserted,
      db: {
        query(table: string) {
          assert.equal(table, "profileOwners");

          return {
            withIndex(_index: string, builder: (query: unknown) => unknown) {
              const values = Object.fromEntries(
                equalityPredicates(builder).map(({ field, value }) => [field, value]),
              );

              return {
                async take(limit: number) {
                  return matchingOwners(existingOwners, values, limit);
                },
              };
            },
          };
        },
        async insert(table: string, document: Record<string, unknown>) {
          inserted.push({ table, document });
          return "owner-new" as Id<"profileOwners">;
        },
      },
    };
  }

  it("keeps profile owner authority as a singleton", async () => {
    const profileId = "profile123" as Id<"profiles">;
    const userId = "user123" as Id<"users">;
    const existingOwner = {
      _id: "owner-existing" as Id<"profileOwners">,
      profileId,
      userId,
      roleKey: "owner",
      state: "active",
      grantedAt: 1,
      updatedAt: 1,
    };
    const sameOwnerDb = createOwnerDb([existingOwner]);

    assert.equal(
      await grantProfileOwner(sameOwnerDb.db as never, { profileId, userId, now: 2 }),
      existingOwner._id,
    );
    assert.equal(sameOwnerDb.inserted.length, 0);

    const newOwnerDb = createOwnerDb([]);
    assert.equal(await grantProfileOwner(newOwnerDb.db as never, { profileId, userId, now: 2 }), "owner-new");
    assert.deepEqual(newOwnerDb.inserted[0], {
      table: "profileOwners",
      document: activeOwner(profileId, userId, 2),
    });

    const conflictingOwnerDb = createOwnerDb([{ ...existingOwner, userId: "otherUser" }]);
    await assert.rejects(
      () => grantProfileOwner(conflictingOwnerDb.db as never, { profileId, userId, now: 2 }),
      /PROFILE_ALREADY_OWNED/,
    );
  });
  for (const { title, blockedName, displayName, aliases, userId, discordProviderAccountId } of [
    {
      title: "refuses Discord claim creation for a suppressed identity",
      blockedName: "DJ No Match",
      displayName: " DJ No Match ",
      aliases: [],
      userId: "user-suppressed",
      discordProviderAccountId: "discord-suppressed-1",
    },
    {
      title: "refuses Discord claim creation when an alias carries the suppressed identity",
      blockedName: "DJ Hidden",
      displayName: "Totally Different Name",
      aliases: ["DJ Hidden"],
      userId: "user-alias",
      discordProviderAccountId: "discord-alias-1",
    },
  ]) {
    it(title, async () => {
      const { db } = createProfileClaimTestDb({
        profileSuppressionRequests: [
          { displayName: blockedName, profileType: "person", requestType: "pre_claim_safety", state: "accepted" },
        ],
      });

      // Claim creation publishes directly. Both names and aliases become searchable.
      await assert.rejects(
        createClaimedDiscordProfileForUser(db as never, {
          userId: userId as Id<"users">,
          discordProviderAccountId,
          input: { profileType: "person", displayName, aliases, tags: [], person: { roleTags: [] } },
          now: 1_790_000_000_000,
        }),
        (error: unknown) => {
          // Convex redacts ordinary messages in production. The client needs the structured code.
          const data = (error as { data?: { code?: string } }).data;
          assert.equal(data?.code, "IDENTITY_SUPPRESSED");
          return true;
        },
      );
    });
  }

  it("creates a new claimed Discord person profile when no match is selected", async () => {
    const now = 1_790_000_000_000;
    const userId = "user-person" as Id<"users">;
    const { db, tables } = createProfileClaimTestDb();

    const result = await createClaimedDiscordProfileForUser(db as never, {
      userId,
      discordProviderAccountId: "discord-person-123",
      input: {
        profileType: "person",
        displayName: " DJ No Match ",
        aliases: ["No Match", "no match"],
        tags: ["House"],
        person: {
          roleTags: ["DJ"],
        },
      },
      now,
      actor: {
        tokenIdentifier: "issuer|person",
        issuer: "issuer",
        subject: "person",
        displayName: "DJ No Match",
      },
    });

    const profile = tables.profiles[0];

    assert.equal(result.profilePath, "/dj-no-match");
    assert.equal(result.claimState, "claimed_unverified");
    assert.ok(profile);
    assert.equal(profile.slug, "dj-no-match");
    assert.equal(profile.claimState, "claimed_unverified");
    assert.equal(profile.creationSource, "self");
    assert.equal(profile.publicationState, "published");
    assert.equal(profile.publicSurfacingState, "public");
    assert.equal(profile.claimedAt, now);
    assert.equal(tables.profileOwners.length, 1);
    const owner = tables.profileOwners[0];
    assert.ok(owner);
    assert.equal(owner.profileId, result.profileId);
    assert.equal(owner.userId, userId);
    assert.equal(owner.roleKey, "owner");
    assert.equal(owner.state, "active");
    assert.equal(owner.grantedByClaimRequestId, result.claimRequestId);
    const claim = tables.profileClaimRequests[0];
    assert.ok(claim);
    assert.equal(claim.method, "discord_person");
    assert.equal(claim.state, "approved");
    assert.equal(tables.profileAuditEvents[0]?.action, "profile_claim_approved_unverified");
    assert.equal(tables.shortLinks[0]?.targetProfileId, result.profileId);
    assert.equal(tables.searchDocuments[0]?.profileId, result.profileId);
    assert.equal(tables.searchDocuments[0]?.trustRank, 28);
  });

  it("creates a new claimed Discord community profile without admin verification", async () => {
    const now = 1_790_000_000_000;
    const userId = "user-community" as Id<"users">;
    const { db, tables } = createProfileClaimTestDb();

    const result = await createClaimedDiscordProfileForUser(db as never, {
      userId,
      discordProviderAccountId: "discord-community-123",
      input: {
        profileType: "community",
        displayName: "Afterglow Social",
        aliases: ["Afterglow"],
        tags: ["Events"],
        community: {
          subtype: "Club",
          categoryTags: ["Music"],
        },
      },
      now,
    });

    const profile = tables.profiles[0];

    assert.equal(result.profilePath, "/afterglow-social");
    assert.equal(result.claimState, "claimed_unverified");
    assert.equal(profile?.profileType, "community");
    assert.equal(profile?.claimState, "claimed_unverified");
    assert.equal(profile?.creationSource, "self");
    assert.equal(tables.profileOwners.length, 1);
    assert.equal(tables.profileClaimRequests[0]?.method, "discord_community");
    assert.equal(tables.profileClaimRequests[0]?.evidenceSource, "discord_api");
    assert.equal(tables.searchDocuments[0]?.routePath, "/afterglow-social");
    assert.equal(
      tables.vocabularyTerms.some((term) => term.scope === "community_subtype" && term.key === "club"),
      true,
    );
  });

  it("keeps existing-profile claim approval on the same profile and rejects a second owner", async () => {
    const profileId = "profile-existing" as Id<"profiles">;
    const firstUserId = "user-first" as Id<"users">;
    const secondUserId = "user-second" as Id<"users">;
    const existingProfile = {
      _id: profileId,
      _creationTime: 1,
      profileType: "person",
      slug: "existing-dj",
      displayName: "Existing DJ",
      sortName: "existing dj",
      aliases: [],
      tags: [],
      outboundLinks: [],
      claimState: "unclaimed",
      publicationState: "published",
      publicSurfacingState: "public",
      publicSurfacingUpdatedAt: 1,
      creationSource: "community",
      publishedAt: 1,
      updatedAt: 1,
      person: {
        roleTags: [],
      },
    } as unknown as Doc<"profiles">;
    const { db, tables } = createProfileClaimTestDb({
      profiles: [existingProfile],
    });

    await approveProfileClaimForUser(db as never, {
      profile: existingProfile,
      profileId,
      userId: firstUserId,
      grantedByClaimRequestId: "claim-existing" as Id<"profileClaimRequests">,
      verified: false,
      now: 2,
    });

    assert.equal(tables.profiles[0]?._id, profileId);
    assert.equal(tables.profiles[0]?.claimState, "claimed_unverified");
    assert.equal(tables.profiles[0]?.claimedAt, 2);
    assert.equal(tables.profileOwners.length, 1);
    assert.equal(tables.profileOwners[0]?.profileId, profileId);
    assert.equal(tables.profileOwners[0]?.userId, firstUserId);

    await assert.rejects(
      () =>
        approveProfileClaimForUser(db as never, {
          profile: tables.profiles[0] as unknown as Doc<"profiles">,
          profileId,
          userId: secondUserId,
          grantedByClaimRequestId: "claim-second" as Id<"profileClaimRequests">,
          verified: false,
          now: 3,
        }),
      /PROFILE_ALREADY_OWNED/,
    );
    assert.equal(tables.profileOwners.length, 1);
    assert.equal(tables.profiles[0]?._id, profileId);
  });
});
