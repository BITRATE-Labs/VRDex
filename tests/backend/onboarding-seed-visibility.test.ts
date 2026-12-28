import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  canIncludePrivateSeedCandidate,
  projectSafePrivateSeedField,
  withheldProfileFields,
} from "../../convex/_seedAccess";
import { seedField } from "./_seedAccessFixture";

describe("private seed projection", () => {
  it("shows unreviewed candidates only to super-admins and allowlists fields", () => {
    const candidate = {
      claimState: "unclaimed" as const,
      profileType: "person" as const,
      publicationState: "draft_private" as const,
      reviewState: "unreviewed" as const,
    };
    assert.equal(canIncludePrivateSeedCandidate(candidate as never, undefined, undefined, true), true);
    assert.equal(canIncludePrivateSeedCandidate(candidate as never, "private_only", "approved", false), false);
    assert.equal(
      canIncludePrivateSeedCandidate(
        { ...candidate, claimState: "claimed_unverified", reviewState: "accepted" } as never,
        "private_only",
        "approved",
        false,
      ),
      false,
    );
    assert.equal(
      canIncludePrivateSeedCandidate(
        { ...candidate, reviewState: "accepted" } as never,
        "reviewed_publication_allowed",
        "approved",
        false,
      ),
      false,
    );
    assert.equal(
      canIncludePrivateSeedCandidate(
        { ...candidate, reviewState: "accepted" } as never,
        "private_only",
        "approved",
        false,
      ),
      true,
    );
    for (const batchReviewState of ["rejected", "superseded"] as const) {
      assert.equal(
        canIncludePrivateSeedCandidate(
          { ...candidate, reviewState: "accepted" } as never,
          "private_only",
          batchReviewState,
          false,
        ),
        false,
      );
    }
    assert.equal(projectSafePrivateSeedField(seedField())?.fieldKey, "aliases");
    assert.equal(
      projectSafePrivateSeedField(
        seedField({ fieldKey: "privateContactEmail", value: "private@example.invalid" }),
      ),
      null,
    );
  });

  it("keeps covering a candidate after it publishes", () => {
    // The lookup used to filter to draft_private and review_pending, so 405
    // people left the operator's own surface at the moment they went live --
    // it covered exactly the records that had not shipped, and stopped the
    // instant they had.
    const published = {
      claimState: "unclaimed" as const,
      profileType: "person" as const,
      publicationState: "published_unclaimed" as const,
      reviewState: "accepted" as const,
    };

    // Its batch is necessarily relaxed by then, so requiring private_only would
    // reintroduce the same hole through the policy check instead.
    assert.equal(
      canIncludePrivateSeedCandidate(
        published as never,
        "reviewed_publication_allowed",
        "approved",
        false,
        {
          claimState: "unclaimed",
          publicationState: "published",
          publicSurfacingState: "public",
        } as never,
      ),
      true,
    );

    // But "was relaxed once" is not "is still permitted". Written as one
    // disjunction, a published row satisfied the policy clause on its state
    // alone, so revoking a batch back to private_only after it published changed
    // nothing -- the narrower grant went on reading its accepted private fields
    // after the source withdrew permission.
    assert.equal(
      canIncludePrivateSeedCandidate(published as never, "private_only", "approved", false, {
        claimState: "unclaimed",
        publicationState: "published",
        publicSurfacingState: "public",
      } as never),
      false,
    );

    // Super-admins still see it. "Why is this person gone?" is exactly the
    // question they are there to answer.
    assert.equal(
      canIncludePrivateSeedCandidate(published as never, "private_only", "approved", true, {
        claimState: "unclaimed",
        publicationState: "published",
        publicSurfacingState: "public",
      } as never),
      true,
    );
  });

  it("reads the live profile, because the candidate row goes stale both ways", () => {
    // Claim flows patch `profiles.claimState` and suppression patches
    // `publicSurfacingState`; neither revisits the candidate. Reading the
    // candidate alone kept handing someone's imported private fields to a beta
    // grant after they claimed their profile, or after it was withdrawn.
    const published = {
      claimState: "unclaimed" as const,
      profileType: "person" as const,
      publicationState: "published_unclaimed" as const,
      reviewState: "accepted" as const,
    };
    const live = {
      claimState: "unclaimed" as const,
      publicationState: "published" as const,
      publicSurfacingState: "public" as const,
    };

    for (const withdrawn of [
      { ...live, claimState: "claimed_unverified" as const },
      { ...live, claimState: "claimed_verified" as const },
      { ...live, publicSurfacingState: "opted_out" as const },
      { ...live, publicSurfacingState: "suppressed" as const },
      { ...live, publicationState: "draft_private" as const },
    ]) {
      assert.equal(
        canIncludePrivateSeedCandidate(
          published as never,
          "reviewed_publication_allowed",
          "approved",
          false,
          withdrawn as never,
        ),
        false,
        JSON.stringify(withdrawn),
      );
    }

    // A profile that could not be loaded fails too: failing to load is not
    // evidence that nobody owns it.
    for (const missing of [undefined, null]) {
      assert.equal(
        canIncludePrivateSeedCandidate(
          published as never,
          "reviewed_publication_allowed",
          "approved",
          false,
          missing,
        ),
        false,
      );
    }
  });

  it("keeps a narrower grant away from decisions to stop handling someone", () => {
    for (const publicationState of ["rejected", "suppressed"] as const) {
      const candidate = {
        claimState: "unclaimed" as const,
        profileType: "person" as const,
        publicationState,
        reviewState: "accepted" as const,
      };

      assert.equal(
        canIncludePrivateSeedCandidate(candidate as never, "private_only", "approved", false),
        false,
        publicationState,
      );
      // A super-admin still sees them: "why is this person not here?" is the
      // question the operator surface exists to answer.
      assert.equal(
        canIncludePrivateSeedCandidate(candidate as never, "private_only", "approved", true),
        true,
        publicationState,
      );
    }
  });

  // A legacy batch imported before the policy column was backfilled carries no
  // policy at all. Both publish gates and the runbook read that as private_only;
  // comparing the literal here instead hid every accepted row of such a batch
  // from the narrower grant while super-admins went on seeing them.
  it("reads a missing policy as private-only, the way the gates do", () => {
    for (const publicationState of ["draft_private", "review_pending"] as const) {
      assert.equal(
        canIncludePrivateSeedCandidate(
          {
            claimState: "unclaimed",
            profileType: "person",
            publicationState,
            reviewState: "accepted",
          } as never,
          undefined,
          "approved",
          false,
        ),
        true,
        publicationState,
      );
    }
  });
});

describe("withheld profile fields", () => {
  const profile = {
    profileType: "person" as const,
    slug: "snek",
    displayName: "Snek",
    aliases: ["snekwtf"],
    tags: [],
    outboundLinks: [
      { type: "vrcdn", label: "VRCDN", url: "vrcdn:snekwtf", source: "reviewed" },
    ],
    person: { roleTags: ["DJ"] },
    fieldVisibility: { outboundLinks: "private", personRoleTags: "private", aliases: "unlisted" },
  };

  it("reports the fields a profile holds but does not show", () => {
    // The state 405 live profiles were in: everything stored, nothing visible.
    const withheld = withheldProfileFields(profile as never);

    assert.deepEqual(
      withheld.map((field) => [field.key, field.visibility, field.values]),
      [
        ["aliases", "unlisted", ["snekwtf"]],
        ["outboundLinks", "private", ["VRCDN: vrcdn:snekwtf"]],
        ["personRoleTags", "private", ["DJ"]],
      ],
    );
  });

  it("skips fields that are visible, and fields with nothing in them", () => {
    // Otherwise the panel reports a hidden field for every empty key on the
    // record and the real gap is lost in it.
    assert.deepEqual(
      withheldProfileFields({
        ...profile,
        fieldVisibility: { bio: "private", personRoleTags: "private" },
      } as never).map((field) => field.key),
      ["personRoleTags"],
    );
    assert.deepEqual(withheldProfileFields({ ...profile, fieldVisibility: {} } as never), []);
  });

  // "Is it shown" is the question, not "is it public". `about` reaches the
  // profile row and the public projection and no component reads it -- the page's
  // About section renders `bio`. Filtering on visibility alone left it invisible
  // from both directions at once: withheld from this panel for being public, and
  // absent from the page for never having been rendered.
  //
  // `genres` and `timezone` were treated the same way and should not have been.
  // The profile page skips them, but the public lookup renders them at `public`
  // visibility, so at `public` they are shown and are not part of the gap.
  it("reports a public field only when no surface shows it", () => {
    const stored = {
      ...profile,
      about: "Long-form profile text",
      timezone: "Europe/Berlin",
      genres: [{ slug: "house", displayName: "House", source: "import", explicit: false }],
    };
    const withheld = withheldProfileFields({ ...stored, fieldVisibility: {} } as never);

    assert.deepEqual(
      withheld.map((field) => [field.key, field.visibility, field.onProfilePage]),
      [["about", "public", false]],
    );

    // Unlisted, and the lookup excludes unlisted, so now they are on no surface
    // and the panel has to say so rather than "on this page, not in search".
    assert.deepEqual(
      withheldProfileFields({
        ...stored,
        fieldVisibility: { genres: "unlisted", timezone: "unlisted" },
      } as never)
        .filter((field) => field.key !== "about")
        .map((field) => [field.key, field.onProfilePage]),
      [
        ["genres", false],
        ["timezone", false],
      ],
    );

    // An unlisted alias *is* on the page, which is the case the middle group is
    // for.
    assert.deepEqual(
      withheldProfileFields({ ...profile, fieldVisibility: { aliases: "unlisted" } } as never)
        .map((field) => [field.key, field.onProfilePage]),
      [["aliases", true]],
    );

    // A focus item is not reliably on the page: a headline takes that row
    // entirely, and without one the line shows four values after deduplication.
    // Reported as not-on-page either way, rather than re-deriving the layout --
    // which errs toward showing an operator a value they may also find on the
    // page, the safe direction for this surface.
    for (const headline of ["Resident DJ at Afterglow", undefined]) {
      assert.deepEqual(
        withheldProfileFields({
          ...profile,
          ...(headline === undefined ? {} : { headline }),
          fieldVisibility: { tags: "unlisted" },
          tags: ["house"],
        } as never)
          .map((field) => [field.key, field.onProfilePage]),
        [["tags", false]],
        String(headline),
      );
    }
  });
});
