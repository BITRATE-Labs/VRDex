import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Id } from "../../convex/_generated/dataModel";
import { communitySeedMatch, unclaimedSeedMatch } from "./_seedAccessFixture";
import {
  canBulkAcceptSeedImportCandidate,
  canBulkAcceptSeedImportField,
  canBulkApproveSeedImportBatch,
  getSeedImportPublishBlockers,
  hasSeedFieldContent,
} from "../../convex/_seedImports";

describe("seed import publish guards", () => {
  const publishableBatch = {
    reviewState: "approved" as const,
    publicationPolicy: "reviewed_publication_allowed" as const,
    publicationAuthorizations: [
      {
        policy: "reviewed_publication_allowed" as const,
        reason: "Source confirmed public listing is permitted.",
        authorizedAt: 1_788_220_800_000,
      },
    ],
  };
  const queuedCandidate = {
    reviewState: "accepted" as const,
    publicationState: "published_unclaimed" as const,
    claimState: "unclaimed" as const,
    profileType: "person" as const,
    proposedSlug: "dj-example",
  };
  // A candidate with nothing publishable is refused by `no_publicly_visible_field`
  // regardless of every other gate, so the fixture for "this one can publish"
  // has to carry a field somebody could actually see.
  const publishableFields = [
    {
      fieldKey: "person.roleTags",
      value: ["DJ"],
      confidence: "medium" as const,
      reviewState: "accepted" as const,
      visibility: "public" as const,
    },
  ];

  it("allows publishing an approved, accepted, queued person candidate", () => {
    assert.deepEqual(
      getSeedImportPublishBlockers({
        batch: publishableBatch,
        candidate: queuedCandidate,
        fields: publishableFields,
      }),
      [],
    );
  });

  // Create-only, like the slug and display-name bounds beside it. A merge writes
  // into a profile that already exists and — because both gates refuse a match
  // that is not publicly surfaced — one that is already public with its own
  // content, so it cannot produce the display-name-only page this refuses.
  // Blocking it stranded the private-only merge `matchCandidateToProfile` exists
  // to record.
  // The import normalizers do not drop blank strings, so `tags: [""]` reached
  // this as a list of length one and counted as content, while the page filters
  // falsy metadata out and shows nothing. A list of nothing is nothing, the same
  // way an empty list already was.
  //
  // Publication was never actually open to it -- `unsafe_public_field` refuses
  // any public list carrying a blank entry, independently. What was wrong is the
  // answer, which `previewBatchPublication` reports as `publiclyVisibleFieldCount`
  // and which should not depend on a neighbouring gate to come out right.
  it("does not count a list of blank entries as visible content", () => {
    const field = (value: unknown) =>
      ({
        fieldKey: "tags",
        value,
        confidence: "medium" as const,
        reviewState: "accepted" as const,
        visibility: "public" as const,
      }) as never;

    assert.equal(hasSeedFieldContent(field([""])), false);
    assert.equal(hasSeedFieldContent(field(["", "   "])), false);
    assert.equal(hasSeedFieldContent(field([])), false);
    assert.equal(hasSeedFieldContent(field(["", "house"])), true);
    assert.equal(hasSeedFieldContent(field(["house"])), true);

    assert.ok(
      getSeedImportPublishBlockers({
        batch: publishableBatch,
        candidate: queuedCandidate,
        fields: [field(["", "   "])],
      }).includes("no_publicly_visible_field"),
    );
  });

  it("lets private-only fields merge into an existing profile", () => {
    const privateOnlyFields = [
      {
        fieldKey: "person.roleTags",
        value: ["DJ"],
        confidence: "medium" as const,
        reviewState: "accepted" as const,
        visibility: "private" as const,
      },
    ];

    assert.ok(
      getSeedImportPublishBlockers({
        batch: publishableBatch,
        candidate: queuedCandidate,
        fields: privateOnlyFields,
      }).includes("no_publicly_visible_field"),
    );

    assert.deepEqual(
      getSeedImportPublishBlockers({
        batch: publishableBatch,
        candidate: queuedCandidate,
        fields: privateOnlyFields,
        matchedProfile: {
          ...unclaimedSeedMatch("profile-merge-target"),
          publicationState: "published" as const,
        },
      }),
      [],
    );

    // Surfacing is not publication, and the exemption rests on the merge target
    // already being a page a reader can open. A legacy draft_private row carrying
    // publicSurfacingState: "public" is not one, so the candidate still has to
    // bring something visible of its own.
    assert.ok(
      getSeedImportPublishBlockers({
        batch: publishableBatch,
        candidate: queuedCandidate,
        fields: privateOnlyFields,
        matchedProfile: {
          ...unclaimedSeedMatch("profile-merge-target"),
          publicationState: "draft_private" as const,
        },
      }).includes("no_publicly_visible_field"),
    );
  });

  it("fails closed when the batch has no explicit publication policy", () => {
    const blockers = getSeedImportPublishBlockers({
      batch: { reviewState: "approved" as const },
      candidate: queuedCandidate,
    });

    assert.ok(blockers.includes("source_private_only"));
    assert.ok(blockers.includes("publication_not_authorized"));
  });

  it("blocks a private_only batch", () => {
    const blockers = getSeedImportPublishBlockers({
      batch: { reviewState: "approved" as const, publicationPolicy: "private_only" as const },
      candidate: queuedCandidate,
    });

    assert.ok(blockers.includes("source_private_only"));
  });

  it("requires the candidate to be queued for publication first", () => {
    const blockers = getSeedImportPublishBlockers({
      batch: publishableBatch,
      candidate: { ...queuedCandidate, publicationState: "review_pending" as const },
    });

    assert.ok(blockers.includes("candidate_not_queued_for_publication"));
  });

  it("honours an accepted suppression request", () => {
    const blockers = getSeedImportPublishBlockers({
      batch: publishableBatch,
      candidate: queuedCandidate,
      hasAcceptedSuppressionRequest: true,
    });

    assert.ok(blockers.includes("suppression_request_blocks_publication"));
  });

  it("skips community candidates instead of half-publishing them", () => {
    const blockers = getSeedImportPublishBlockers({
      batch: publishableBatch,
      candidate: { ...queuedCandidate, profileType: "community" as const },
    });

    assert.ok(blockers.includes("candidate_profile_type_unsupported"));
  });

  it("bulk-accepts only unreviewed fields, never undoing a review decision", () => {
    assert.equal(canBulkAcceptSeedImportField("unreviewed"), true);
    assert.equal(canBulkAcceptSeedImportField("rejected"), false);
    assert.equal(canBulkAcceptSeedImportField("needs_correction"), false);
    assert.equal(canBulkAcceptSeedImportField("accepted"), false);
  });

  it("bulk-accepts only unreviewed candidates, never undoing a review decision", () => {
    assert.equal(canBulkAcceptSeedImportCandidate("unreviewed"), true);
    assert.equal(canBulkAcceptSeedImportCandidate("rejected"), false);
    assert.equal(canBulkAcceptSeedImportCandidate("needs_correction"), false);
    assert.equal(canBulkAcceptSeedImportCandidate("accepted"), false);
  });

  it("bulk-approves only pre-decision batch states", () => {
    assert.equal(canBulkApproveSeedImportBatch("draft"), true);
    assert.equal(canBulkApproveSeedImportBatch("ready_for_review"), true);
    assert.equal(canBulkApproveSeedImportBatch("approved"), true);
    assert.equal(canBulkApproveSeedImportBatch("rejected"), false);
    assert.equal(canBulkApproveSeedImportBatch("superseded"), false);
  });

  it("rechecks matched-profile surfacing at publish time", () => {
    for (const publicSurfacingState of ["opted_out", "suppressed"] as const) {
      const blockers = getSeedImportPublishBlockers({
        batch: publishableBatch,
        candidate: { ...queuedCandidate, matchedProfileId: "profile_matched" as Id<"profiles"> },
        matchedProfile: {
          _id: "profile_matched" as Id<"profiles">,
          claimState: "unclaimed" as const,
          publicSurfacingState,
          profileType: "person" as const,
        },
      });

      assert.ok(
        blockers.includes("matched_profile_not_publicly_surfaceable"),
        `expected ${publicSurfacingState} to block publication`,
      );
    }
  });

  it("blocks accepted fields that exceed public profile limits", () => {
    const blockers = getSeedImportPublishBlockers({
      batch: publishableBatch,
      candidate: queuedCandidate,
      fields: [
        {
          fieldKey: "bio",
          // Valid in private staging, far past the 600-character public limit.
          value: "x".repeat(1_200),
          confidence: "medium" as const,
          reviewState: "accepted" as const,
          visibility: "public" as const,
        },
      ],
    });

    assert.ok(blockers.includes("field_exceeds_public_profile_limits"));

    const aliasBlockers = getSeedImportPublishBlockers({
      batch: publishableBatch,
      candidate: queuedCandidate,
      fields: [
        {
          fieldKey: "aliases",
          value: Array.from({ length: 20 }, (_, index) => `alias-${index}`),
          confidence: "medium" as const,
          reviewState: "accepted" as const,
          visibility: "public" as const,
        },
      ],
    });

    assert.ok(aliasBlockers.includes("field_exceeds_public_profile_limits"));

    // Within limits, so no blocker.
    assert.deepEqual(
      getSeedImportPublishBlockers({
        batch: publishableBatch,
        candidate: queuedCandidate,
        fields: [
          {
            fieldKey: "bio",
            value: "Short bio",
            confidence: "medium" as const,
            reviewState: "accepted" as const,
            visibility: "public" as const,
          },
        ],
      }),
      [],
    );
  });

  it("blocks a display name outside public profile bounds", () => {
    for (const proposedDisplayName of ["x", "y".repeat(120)]) {
      assert.ok(
        getSeedImportPublishBlockers({
          batch: publishableBatch,
          candidate: { ...queuedCandidate, proposedDisplayName },
        }).includes("display_name_outside_public_limits"),
        `expected "${proposedDisplayName.slice(0, 12)}" to be blocked`,
      );
    }

    assert.deepEqual(
      getSeedImportPublishBlockers({
        batch: publishableBatch,
        candidate: { ...queuedCandidate, proposedDisplayName: "DJ Example" },
        fields: publishableFields,
      }),
      [],
    );
  });

  it("blocks publication while a live handoff invitation exists", () => {
    assert.ok(
      getSeedImportPublishBlockers({
        batch: publishableBatch,
        candidate: queuedCandidate,
        hasLiveHandoffInvitation: true,
      }).includes("live_handoff_invitation_blocks_publication"),
    );
  });

  it("rechecks field review states at publish time", () => {
    const blockers = getSeedImportPublishBlockers({
      batch: publishableBatch,
      candidate: queuedCandidate,
      fields: [
        {
          fieldKey: "bio",
          value: "Reverted after queueing",
          confidence: "low" as const,
          reviewState: "needs_correction" as const,
          visibility: "public" as const,
        },
      ],
    });

    assert.ok(blockers.includes("field_needs_correction"));
  });

  it("blocks publishing a person candidate onto a community profile", () => {
    const blockers = getSeedImportPublishBlockers({
      batch: publishableBatch,
      candidate: { ...queuedCandidate, matchedProfileId: "profile_community" as Id<"profiles"> },
      matchedProfile: communitySeedMatch(),
    });

    assert.ok(blockers.includes("matched_profile_type_mismatch"));
  });

  it("blocks publishing over a claimed matched profile", () => {
    const blockers = getSeedImportPublishBlockers({
      batch: publishableBatch,
      candidate: { ...queuedCandidate, matchedProfileId: "profile_claimed" as Id<"profiles"> },
      matchedProfile: {
        _id: "profile_claimed" as Id<"profiles">,
        claimState: "claimed_verified" as const,
        publicSurfacingState: "public" as const,
      },
    });

    assert.ok(blockers.includes("matched_profile_claimed"));
  });
});
