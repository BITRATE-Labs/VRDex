import assert from "node:assert/strict";
import { matchingOwners } from "./_profileRecords";
import { describe, it } from "node:test";
import { isReservedSlug } from "../../convex/_globalSlugs";
import type { Doc, Id } from "../../convex/_generated/dataModel";
import {
  materializeProfileFieldVisibility,
  normalizeProfileFieldVisibility,
} from "../../convex/_profileFieldVisibility";
import {
  applyProfileFieldVisibilityUpdate,
  toOwnedProfilePrivacyResult,
} from "../../convex/_profilePrivacy";
import {
  createProfileSlugBase,
  createProfileSlugCandidate,
  normalizeProfileSlugInput,
  PROFILE_SLUG_MAX_LENGTH,
  toProfileSlug,
  validateProfileSlug,
} from "../../convex/_profileSlugs";
import { canEditProfileField, canReadProfile } from "../../convex/_profilePermissions";
import {
  createProfileSortName,
  sanitizeCommunitySubmissionProfileInput,
  sanitizeProfileTextList,
} from "../../convex/_profileSubmissions";
import {
  canTransitionProfileClaimState,
  getProfileTrustLabel,
  requireProfileClaimStateTransition,
} from "../../convex/_profileStates";

describe("profile slug helpers", () => {
  it("normalizes display text into strict ASCII slug candidates", () => {
    assert.equal(
      normalizeProfileSlugInput(" DJ Celine & Friends!! "),
      "dj-celine-and-friends",
    );
  });

  it("validates canonical slug rules", () => {
    assert.deepEqual(validateProfileSlug("dj-celine"), {
      ok: true,
      slug: "dj-celine",
    });
    assert.deepEqual(validateProfileSlug("DJ-Celine"), {
      ok: false,
      reason: "invalid_format",
    });
    assert.deepEqual(validateProfileSlug("dj--celine"), {
      ok: false,
      reason: "invalid_format",
    });
    // Reserved names pass shape validation. Rejecting them is the assignment path's
    // job, so a reserved name an operator has already granted still looks up.
    assert.deepEqual(validateProfileSlug("admin"), {
      ok: true,
      slug: "admin",
    });
    assert.equal(isReservedSlug("admin"), true);
  });

  it("turns freeform input into a valid custom slug result", () => {
    assert.deepEqual(toProfileSlug("DJ Celine"), {
      ok: true,
      slug: "dj-celine",
    });
  });

  it("generates safe bases for short, reserved, empty, and long inputs", () => {
    assert.equal(createProfileSlugBase("dj"), "dj-profile");
    assert.equal(createProfileSlugBase("admin"), "admin-profile");
    assert.equal(createProfileSlugBase("!!!"), "profile-page");

    const longBase = createProfileSlugBase("a".repeat(PROFILE_SLUG_MAX_LENGTH + 20));
    assert.equal(longBase.length, PROFILE_SLUG_MAX_LENGTH);
    assert.equal(validateProfileSlug(longBase).ok, true);
  });

  it("keeps numeric retry candidates inside the maximum length", () => {
    const base = "a".repeat(PROFILE_SLUG_MAX_LENGTH);
    const candidate = createProfileSlugCandidate(base, 12);

    assert.equal(candidate.length, PROFILE_SLUG_MAX_LENGTH);
    assert.equal(candidate.endsWith("-12"), true);
  });
});

describe("profile permission helpers", () => {
  const publishedUnclaimedPerson = {
    claimState: "unclaimed",
    profileType: "person",
    publicationState: "published",
    publicSurfacingState: "public",
  } as const;

  const privateUnclaimedPerson = {
    ...publishedUnclaimedPerson,
    publicationState: "draft_private",
  } as const;

  const privateClaimedPerson = {
    ...privateUnclaimedPerson,
    claimState: "claimed_unverified",
  } as const;

  it("gates public reads by publication state", () => {
    assert.equal(canReadProfile("public", publishedUnclaimedPerson), true);
    assert.equal(canReadProfile("public", privateUnclaimedPerson), false);
    assert.equal(canReadProfile("claimed_owner", privateClaimedPerson), true);
    assert.equal(canReadProfile("moderator", privateUnclaimedPerson), true);
  });

  it("requires read access before edit access", () => {
    assert.equal(
      canEditProfileField("community_submitter", privateUnclaimedPerson, "displayName"),
      false,
    );
    assert.equal(
      canEditProfileField("community_submitter", publishedUnclaimedPerson, "displayName"),
      true,
    );
  });

  it("blocks incompatible type-specific fields and custom slug submission", () => {
    assert.equal(
      canEditProfileField("community_submitter", publishedUnclaimedPerson, "community"),
      false,
    );
    assert.equal(canEditProfileField("community_submitter", publishedUnclaimedPerson, "slug"), false);
  });

  it("lets the community correct information about an unclaimed person", () => {
    // The rule is information about the person versus the record itself, not a
    // growing allowlist. outboundLinks is the case that proves it: a DJ's stream
    // links are why anyone visits the profile, and the old allowlist left them
    // out by omission rather than by any decision.
    for (const field of [
      "displayName",
      "aliases",
      "tags",
      "headline",
      "bio",
      "region",
      "outboundLinks",
      "person",
    ] as const) {
      assert.equal(
        canEditProfileField("community_submitter", publishedUnclaimedPerson, field),
        true,
        field,
      );
    }
  });

  // Editing a field means being shown its current value first, and no public
  // surface renders `timezone` -- only the operator lookup does, behind
  // `view_private_seed_lookup`. Visibility does not catch this on its own: the
  // field sits at `public` by default and is invisible anyway, because being
  // allowed to show something is not the same as showing it. The owner keeps it,
  // since it is their own record.
  // The page shows focus items -- role tags, category tags, free tags -- in one
  // metadata line, and whether a given value reaches it depends on the profile: a
  // headline takes the row, and without one the line renders four values after
  // deduplication. `timezone` has no place on the page at all; only the lookup
  // shows it.
  //
  // So the rule is "the page does not reliably show it" rather than a copy of the
  // component's layout. Three review rounds each found another way that copy was
  // inexact, and the conservative version cannot be wrong in the direction that
  // matters: it can cost a contributor an edit to an unlisted value that happened
  // to be on screen, never let them read one that was not.
  it("keeps the community out of focus fields the page may not show", () => {
    for (const [field, key] of [
      ["tags", "tags"],
      ["person", "personRoleTags"],
      ["timezone", "timezone"],
    ] as const) {
      assert.equal(
        canEditProfileField(
          "community_submitter",
          { ...publishedUnclaimedPerson, fieldVisibility: { [key]: "unlisted" } },
          field,
        ),
        false,
        key,
      );
      // Public is unaffected: discovery carries it whatever the page does.
      assert.equal(
        canEditProfileField(
          "community_submitter",
          { ...publishedUnclaimedPerson, fieldVisibility: {} },
          field,
        ),
        true,
        key,
      );
    }

    // Nothing else moves. `bio` has its own section on the page.
    assert.equal(
      canEditProfileField(
        "community_submitter",
        { ...publishedUnclaimedPerson, fieldVisibility: { bio: "unlisted" } },
        "bio",
      ),
      true,
    );
  });

  // `person` groups pronouns with role tags and only the role tags are focus
  // content: the page renders pronouns in that metadata row either way. Asking
  // the question of the whole group withheld the entire form group over an
  // unlisted pronoun that is on the page.
  it("hides a grouped field only for the keys the page may not show", () => {
    assert.equal(
      canEditProfileField(
        "community_submitter",
        { ...publishedUnclaimedPerson, fieldVisibility: { personPronouns: "unlisted" } },
        "person",
      ),
      true,
    );
    assert.equal(
      canEditProfileField(
        "community_submitter",
        { ...publishedUnclaimedPerson, fieldVisibility: { personRoleTags: "unlisted" } },
        "person",
      ),
      false,
    );
    // A private pronoun is still withheld: private is nowhere regardless.
    assert.equal(
      canEditProfileField(
        "community_submitter",
        { ...publishedUnclaimedPerson, fieldVisibility: { personPronouns: "private" } },
        "person",
      ),
      false,
    );
  });

  it("stops the community editing a profile once someone owns it", () => {
    const claimedPerson = { ...publishedUnclaimedPerson, claimState: "claimed_unverified" } as const;

    assert.equal(canEditProfileField("community_submitter", claimedPerson, "outboundLinks"), false);
    assert.equal(canEditProfileField("claimed_owner", claimedPerson, "outboundLinks"), true);
  });

  it("keeps the community out of fields the profile withholds", () => {
    // Editing a field means being shown its current value first, so the
    // community may not edit what it may not read -- otherwise the editor is a
    // way to read a private value by opening a form.
    const withPrivateBio = {
      ...publishedUnclaimedPerson,
      fieldVisibility: { bio: "private", personRoleTags: "private", aliases: "unlisted" },
    } as const;

    assert.equal(canEditProfileField("community_submitter", withPrivateBio, "bio"), false);
    // `person` covers pronouns and role tags, so a private half holds the whole
    // grouped field back rather than being revealed by an edit to the other.
    assert.equal(canEditProfileField("community_submitter", withPrivateBio, "person"), false);
    // unlisted is not private: it renders on the profile page, so a contributor
    // looking at that page has already seen it.
    assert.equal(canEditProfileField("community_submitter", withPrivateBio, "aliases"), true);
    assert.equal(canEditProfileField("community_submitter", withPrivateBio, "tags"), true);
    // The owner's own hidden fields stay theirs to edit.
    assert.equal(
      canEditProfileField(
        "claimed_owner",
        { ...withPrivateBio, claimState: "claimed_unverified" },
        "bio",
      ),
      true,
    );
  });
});

describe("profile claim-state helpers", () => {
  it("maps trust labels from claim state and creation source", () => {
    assert.equal(getProfileTrustLabel("unclaimed", "community"), "community_submitted");
    assert.equal(getProfileTrustLabel("unclaimed", "self"), "unclaimed");
    assert.equal(getProfileTrustLabel("claimed_unverified", "community"), "claimed_unverified");
    assert.equal(getProfileTrustLabel("claimed_verified", "community"), "claimed_verified");
  });

  it("allows only real forward claim-state transitions", () => {
    assert.equal(canTransitionProfileClaimState("unclaimed", "claimed_unverified"), true);
    assert.equal(canTransitionProfileClaimState("unclaimed", "claimed_verified"), true);
    assert.equal(canTransitionProfileClaimState("claimed_unverified", "claimed_verified"), true);
    assert.equal(canTransitionProfileClaimState("unclaimed", "unclaimed"), false);
    assert.equal(canTransitionProfileClaimState("claimed_verified", "claimed_unverified"), false);
  });

  it("throws for invalid claim-state transitions", () => {
    assert.throws(() => requireProfileClaimStateTransition("unclaimed", "unclaimed"));
    assert.throws(() => requireProfileClaimStateTransition("claimed_verified", "unclaimed"));
  });
});

describe("profile field visibility owner controls", () => {
  function createPrivacyDb(existingOwners: Array<Record<string, unknown>>) {
    const patched: Array<{ id: string; patch: Record<string, unknown> }> = [];

    return {
      patched,
      db: {
        query(table: string) {
          assert.equal(table, "profileOwners");

          return {
            withIndex(_index: string, builder: (query: unknown) => unknown) {
              const values: Record<string, unknown> = {};
              const query = {
                eq(field: string, value: unknown) {
                  values[field] = value;
                  return query;
                },
              };
              const chain = {
                filter(filterBuilder: (query: unknown) => unknown) {
                  const filterQuery = {
                    field(field: string) {
                      return field;
                    },
                    eq(field: string, value: unknown) {
                      values[field] = value;
                      return true;
                    },
                  };

                  filterBuilder(filterQuery);
                  return chain;
                },
                async take(limit: number) {
                  return matchingOwners(existingOwners, values, limit);
                },
              };

              builder(query);
              return chain;
            },
          };
        },
        async patch(id: string, patch: Record<string, unknown>) {
          patched.push({ id, patch });
        },
      },
    };
  }

  const profile = {
    _id: "profile123" as Id<"profiles">,
    profileType: "person",
    slug: "dj-celine",
    displayName: "DJ Celine",
    sortName: "dj celine",
    aliases: [],
    tags: [],
    claimState: "claimed_unverified",
    publicationState: "published",
    publicSurfacingState: "public",
    creationSource: "self",
    publishedAt: 1,
    updatedAt: 1,
    person: {
      roleTags: [],
    },
  } as Doc<"profiles">;

  it("normalizes supported visibility keys and rejects unsupported values", () => {
    assert.deepEqual(
      normalizeProfileFieldVisibility({
        aliases: "public",
        bio: "private",
        tags: "unlisted",
      }),
      {
        bio: "private",
        tags: "unlisted",
      },
    );
    assert.equal(materializeProfileFieldVisibility({ bio: "private" }).aliases, "public");
    assert.equal(materializeProfileFieldVisibility({ bio: "private" }).bio, "private");
    assert.throws(
      () => normalizeProfileFieldVisibility({ bookingEmail: "private" }),
      /Unsupported profile field visibility key/,
    );
    assert.throws(
      () => normalizeProfileFieldVisibility({ bio: "friends_only" }),
      /Unsupported profile field visibility state/,
    );
  });

  it("tells account navigation whether an owned profile has a public route", () => {
    assert.equal(toOwnedProfilePrivacyResult(profile).hasPublicProfile, true);
    assert.equal(
      toOwnedProfilePrivacyResult({
        ...profile,
        publicSurfacingState: "opted_out",
      }).hasPublicProfile,
      false,
    );
  });

  it("stores normalized owner visibility updates", async () => {
    const userId = "user123" as Id<"users">;
    const owner = {
      _id: "owner123" as Id<"profileOwners">,
      profileId: profile._id,
      userId,
      roleKey: "owner",
      state: "active",
      grantedAt: 1,
      updatedAt: 1,
    };
    const privacyDb = createPrivacyDb([owner]);

    const result = await applyProfileFieldVisibilityUpdate(privacyDb.db as never, {
      profile,
      userId,
      fieldVisibility: {
        aliases: "public",
        bio: "private",
        tags: "unlisted",
      },
      now: 12,
    });

    assert.deepEqual(privacyDb.patched, [
      {
        id: profile._id,
        patch: {
          fieldVisibility: {
            bio: "private",
            tags: "unlisted",
          },
          updatedAt: 12,
        },
      },
    ]);
    assert.equal(result.fieldVisibility.aliases, "public");
    assert.equal(result.fieldVisibility.bio, "private");
    assert.equal(result.fieldVisibility.tags, "unlisted");
  });

  it("rejects non-owners and unclaimed profiles", async () => {
    const userId = "user123" as Id<"users">;
    const otherUserId = "otherUser" as Id<"users">;
    const owner = {
      _id: "owner123" as Id<"profileOwners">,
      profileId: profile._id,
      userId: otherUserId,
      roleKey: "owner",
      state: "active",
      grantedAt: 1,
      updatedAt: 1,
    };
    const privacyDb = createPrivacyDb([owner]);

    await assert.rejects(
      () =>
        applyProfileFieldVisibilityUpdate(privacyDb.db as never, {
          profile,
          userId,
          fieldVisibility: { bio: "private" },
          now: 12,
        }),
      /Only a claimed profile owner can update profile privacy/,
    );
    await assert.rejects(
      () =>
        applyProfileFieldVisibilityUpdate(privacyDb.db as never, {
          profile: { ...profile, claimState: "unclaimed" } as Doc<"profiles">,
          userId: otherUserId,
          fieldVisibility: { bio: "private" },
          now: 12,
        }),
      /Only a claimed profile owner can update profile privacy/,
    );
    assert.equal(privacyDb.patched.length, 0);
  });
});

describe("profile submission helpers", () => {
  it("normalizes sort names and community submission lists", () => {
    assert.equal(createProfileSortName("  DJ Céline  "), "dj celine");
    assert.deepEqual(
      sanitizeProfileTextList([" House ", "house", "Trance", ""], "Tags", {
        maxItems: 4,
        maxLength: 16,
      }),
      ["House", "Trance"],
    );

    assert.throws(
      () => sanitizeProfileTextList(["x".repeat(17)], "Tags", { maxItems: 4, maxLength: 16 }),
      /Tags items must be 16 characters or fewer/,
    );
  });

  it("sanitizes person submissions to the narrow public field set", () => {
    assert.deepEqual(
      sanitizeCommunitySubmissionProfileInput(
        {
          profileType: "person",
          displayName: "  DJ Celine  ",
          aliases: ["Celine", "celine"],
          tags: ["House"],
          person: {
            roleTags: ["DJ", "VJ"],
          },
        },
        { linkSource: "community_submitted" },
      ),
      {
        profileType: "person",
        displayName: "DJ Celine",
        sortName: "dj celine",
        aliases: ["Celine"],
        tags: ["House"],
        outboundLinks: [],
        person: {
          roleTags: ["DJ", "VJ"],
        },
      },
    );
  });

  it("sanitizes community submissions and rejects mismatched type-specific fields", () => {
    assert.deepEqual(
      sanitizeCommunitySubmissionProfileInput(
        {
          profileType: "community",
          displayName: "Nocturne VR",
          tags: ["Events"],
          community: {
            subtype: " Club ",
            categoryTags: ["Music", "music"],
          },
        },
        { linkSource: "community_submitted" },
      ),
      {
        profileType: "community",
        displayName: "Nocturne VR",
        sortName: "nocturne vr",
        aliases: [],
        tags: ["Events"],
        outboundLinks: [],
        community: {
          subtype: "Club",
          categoryTags: ["Music"],
        },
      },
    );

    assert.throws(
      () =>
        sanitizeCommunitySubmissionProfileInput(
          {
            profileType: "person",
            displayName: "DJ Celine",
            community: {
              subtype: "x".repeat(50),
            },
          },
          { linkSource: "community_submitted" },
        ),
      /Community fields cannot be submitted for a person profile/,
    );
  });
});
