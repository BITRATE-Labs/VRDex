import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Id } from "../../convex/_generated/dataModel";
import {
  FAKE_SEED_IMPORT_FIXTURE_KEY,
  FAKE_SEED_IMPORT_FIXTURES,
  candidatePublicationStateForReviewState,
  createSeedImportDocumentsFromFixture,
  getSeedImportPublicationBlockers,
  hasPublicationAuthorization,
  isSafePublicSeedImportField,
  normalizeSeedImportFixture,
  type SeedImportFixture,
} from "../../convex/_seedImports";
import { communitySeedMatch, unclaimedSeedMatch } from "./_seedAccessFixture";

function cloneFixture(fixture: SeedImportFixture): SeedImportFixture {
  return structuredClone(fixture);
}

describe("seed import fake fixture creation", () => {
  it("creates private unreviewed candidates and preserves field provenance", async () => {
    const inserts: Array<{ table: string; id: string; document: Record<string, unknown> }> = [];
    const db = {
      async insert(table: string, document: Record<string, unknown>) {
        const id = `${table}-${inserts.length + 1}`;
        inserts.push({ table, id, document });
        return id;
      },
    };
    const importedBy = {
      tokenIdentifier: "fixture:tester",
      issuer: "vrdex:test",
      subject: "tester",
      displayName: "Fixture Tester",
    };

    const result = await createSeedImportDocumentsFromFixture(
      db as never,
      FAKE_SEED_IMPORT_FIXTURES[FAKE_SEED_IMPORT_FIXTURE_KEY],
      { importedBy, now: 1_788_220_800_000 },
    );

    assert.equal(result.candidateIds.length, 2);
    assert.equal(result.fieldIds.length, 4);
    assert.equal(inserts[0]?.table, "seedImportBatches");
    assert.deepEqual(inserts[0]?.document, {
      externalBatchId: "seed_fake_2026_001",
      sourceName: "Example Partner Directory",
      sourceType: "partner",
      sourceContact: "example-fixture-owner@vrdex.invalid",
      receivedAt: Date.parse("2026-06-01T00:00:00.000Z"),
      publicationPolicy: "reviewed_publication_allowed",
      importedBy,
      reviewState: "draft",
      notes: "Fake fixture for reviewed seed-import workflow tests.",
      createdAt: 1_788_220_800_000,
      updatedAt: 1_788_220_800_000,
    });

    const candidateInsert = inserts.find((insert) => insert.table === "seedImportCandidateProfiles");
    assert.equal(candidateInsert?.document.reviewState, "unreviewed");
    assert.equal(candidateInsert?.document.publicationState, "draft_private");
    assert.equal(candidateInsert?.document.claimState, "unclaimed");

    const fieldInsert = inserts.find(
      (insert) =>
        insert.table === "seedImportCandidateFields" &&
        insert.document.fieldKey === "outboundLinks",
    );
    assert.equal(fieldInsert?.document.sourceLabel, "Example Partner Directory");
    assert.equal(fieldInsert?.document.sourceType, "partner");
    assert.equal(fieldInsert?.document.confidence, "medium");
    assert.equal(fieldInsert?.document.reviewState, "unreviewed");
    assert.equal(fieldInsert?.document.visibility, "public");
  });

  it("rejects fixture data that does not stay fake", () => {
    const fixture = cloneFixture(FAKE_SEED_IMPORT_FIXTURES[FAKE_SEED_IMPORT_FIXTURE_KEY]);

    fixture.batchId = "seed_real_partner_001";
    assert.throws(() => normalizeSeedImportFixture(fixture), /seed_fake_/);

    const realUrlFixture = cloneFixture(FAKE_SEED_IMPORT_FIXTURES[FAKE_SEED_IMPORT_FIXTURE_KEY]);
    realUrlFixture.candidates[0]!.fields[1]!.value = [
      { type: "website", label: "Real site", url: "https://real.example.com/dj" },
    ];
    assert.throws(() => normalizeSeedImportFixture(realUrlFixture), /\.invalid URLs/);

    const ownerConfirmedFixture = cloneFixture(FAKE_SEED_IMPORT_FIXTURES[FAKE_SEED_IMPORT_FIXTURE_KEY]);
    ownerConfirmedFixture.candidates[0]!.fields[0]!.confidence = "owner_confirmed";
    assert.throws(() => normalizeSeedImportFixture(ownerConfirmedFixture), /owner-confirmed/);
  });
});

describe("seed import review and publication guards", () => {
  const approvedBatch = {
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
  const acceptedCandidate = {
    reviewState: "accepted" as const,
    publicationState: "review_pending" as const,
    claimState: "unclaimed" as const,
    proposedSlug: "dj-example",
  };
  const acceptedPublicFields = [
    {
      fieldKey: "person.roleTags",
      value: ["DJ"],
      confidence: "medium" as const,
      reviewState: "accepted" as const,
      visibility: "public" as const,
    },
    {
      fieldKey: "outboundLinks",
      value: [{ type: "website", label: "Site", url: "https://example.invalid/dj" }],
      sourceUrl: "https://example.invalid/source",
      confidence: "medium" as const,
      reviewState: "accepted" as const,
      visibility: "public" as const,
    },
  ];

  it("maps accepted candidates into the review-pending publication boundary", () => {
    assert.equal(candidatePublicationStateForReviewState("accepted"), "review_pending");
    assert.equal(candidatePublicationStateForReviewState("rejected"), "rejected");
    assert.equal(candidatePublicationStateForReviewState("needs_correction"), "draft_private");
  });

  it("allows a fully reviewed fake candidate to be queued without public writes", () => {
    assert.deepEqual(
      getSeedImportPublicationBlockers({
        batch: approvedBatch,
        candidate: acceptedCandidate,
        fields: acceptedPublicFields,
      }),
      [],
    );
  });

  it("blocks batch, candidate, and field states that are not explicitly reviewed", () => {
    const blockers = getSeedImportPublicationBlockers({
      batch: { reviewState: "draft" },
      candidate: {
        reviewState: "unreviewed",
        publicationState: "draft_private",
        claimState: "unclaimed",
      },
      fields: [
        {
          fieldKey: "person.roleTags",
          value: ["DJ"],
          confidence: "medium",
          reviewState: "unreviewed",
          visibility: "public",
        },
        {
          fieldKey: "bio",
          value: "Needs work",
          confidence: "low",
          reviewState: "needs_correction",
          visibility: "public",
        },
      ],
    });

    // source_private_only too: a batch with no explicit policy fails closed.
    // no_publicly_visible_field as well: neither field is accepted, so nothing
    // here would reach the profile even once the review states were resolved.
    assert.deepEqual(new Set(blockers), new Set([
      "source_private_only",
      "publication_not_authorized",
      "batch_not_approved",
      "candidate_not_accepted",
      "candidate_not_pending_publication",
      "field_unreviewed",
      "field_needs_correction",
      "no_publicly_visible_field",
    ]));
  });

  it("blocks unsafe public fields and owner-confirmed claims without an owner flow", () => {
    const blockers = getSeedImportPublicationBlockers({
      batch: approvedBatch,
      candidate: acceptedCandidate,
      fields: [
        {
          fieldKey: "privateContactEmail",
          value: "person@example.invalid",
          confidence: "medium",
          reviewState: "accepted",
          visibility: "public",
        },
        {
          fieldKey: "outboundLinks",
          value: [{ type: "website", label: "Unsafe", url: "http://example.invalid/dj" }],
          confidence: "owner_confirmed",
          reviewState: "accepted",
          visibility: "public",
        },
      ],
    });

    assert.deepEqual(new Set(blockers), new Set([
      "owner_confirmed_field_without_claim",
      "unsafe_public_field",
    ]));
  });

  it("blocks matched claimed, opted-out, suppressed, and slug-collision profiles", () => {
    const matchedProfile = {
      _id: "profile_claimed" as Id<"profiles">,
      claimState: "claimed_verified" as const,
      publicSurfacingState: "suppressed" as const,
    };
    const slugCollisionProfile = {
      _id: "profile_collision" as Id<"profiles">,
      claimState: "unclaimed" as const,
      publicSurfacingState: "public" as const,
    };
    const blockers = getSeedImportPublicationBlockers({
      batch: approvedBatch,
      candidate: {
        ...acceptedCandidate,
        matchedProfileId: "profile_claimed" as Id<"profiles">,
      },
      fields: acceptedPublicFields,
      matchedProfile,
      slugCollisionProfile,
      hasAcceptedSuppressionRequest: true,
    });

    // No slug_collision blocker: a deliberate match merges into the matched
    // profile and keeps its slug, so the colliding slug is never written.
    assert.deepEqual(new Set(blockers), new Set([
      "matched_profile_claimed",
      "matched_profile_not_publicly_surfaceable",
      "suppression_request_blocks_publication",
    ]));
  });

  it("blocks a community candidate at the queue gate, not just at publish", () => {
    const blockers = getSeedImportPublicationBlockers({
      batch: approvedBatch,
      candidate: { ...acceptedCandidate, profileType: "community" as const },
      fields: acceptedPublicFields,
    });

    assert.ok(blockers.includes("candidate_profile_type_unsupported"));
  });

  it("blocks accepted fields the publication mapper cannot convert", () => {
    const blockers = getSeedImportPublicationBlockers({
      batch: approvedBatch,
      candidate: acceptedCandidate,
      fields: [
        {
          fieldKey: "aliases",
          // A string where the mapper requires an array; previously this passed both
          // gates and then threw mid-page.
          value: "Not An Array",
          confidence: "medium" as const,
          reviewState: "accepted" as const,
          visibility: "private" as const,
        },
      ],
    });

    assert.ok(blockers.includes("unsafe_public_field"));
  });

  it("publishes a VRCDN stream stored as an identifier rather than an address", () => {
    const outboundLinks = (url: string) => [
      {
        fieldKey: "outboundLinks" as const,
        value: [{ type: "vrcdn", url, label: "VRCDN" }],
        confidence: "medium" as const,
        reviewState: "accepted" as const,
        visibility: "public" as const,
      },
    ];

    // The writer stores this form, so a predicate that only knows HTTPS accepts
    // the field and then refuses to publish it forever.
    assert.ok(
      !getSeedImportPublicationBlockers({
        batch: approvedBatch,
        candidate: acceptedCandidate,
        fields: outboundLinks("vrcdn:basicbit"),
      }).includes("unsafe_public_field"),
    );

    // Exact references only, asserted against the predicate rather than the
    // blocker: the mapper refuses a malformed `vrcdn:` value first, so going
    // through the gate would pass whether or not the predicate is exact.
    assert.equal(isSafePublicSeedImportField(outboundLinks("vrcdn:basicbit")[0]!), true);
    assert.equal(isSafePublicSeedImportField(outboundLinks("vrcdn:not a stream id")[0]!), false);
    assert.equal(isSafePublicSeedImportField(outboundLinks("vrcdn:basicbit?x=1")[0]!), false);
  });

  it("applies display-name bounds only when creating a profile", () => {
    const shortName = { ...acceptedCandidate, proposedDisplayName: "x" };

    assert.ok(
      getSeedImportPublicationBlockers({
        batch: approvedBatch,
        candidate: shortName,
        fields: acceptedPublicFields,
      }).includes("display_name_outside_public_limits"),
    );

    assert.ok(
      !getSeedImportPublicationBlockers({
        batch: approvedBatch,
        candidate: { ...shortName, matchedProfileId: "profile_matched" as Id<"profiles"> },
        fields: acceptedPublicFields,
        matchedProfile: unclaimedSeedMatch(),
      }).includes("display_name_outside_public_limits"),
    );
  });

  it("ignores an invalid proposed slug for an explicit match", () => {
    assert.ok(
      getSeedImportPublicationBlockers({
        batch: approvedBatch,
        candidate: acceptedCandidate,
        fields: acceptedPublicFields,
        hasInvalidProposedSlug: true,
      }).includes("invalid_proposed_slug"),
    );

    assert.ok(
      !getSeedImportPublicationBlockers({
        batch: approvedBatch,
        candidate: {
          ...acceptedCandidate,
          matchedProfileId: "profile_matched" as Id<"profiles">,
        },
        fields: acceptedPublicFields,
        matchedProfile: unclaimedSeedMatch(),
        hasInvalidProposedSlug: true,
      }).includes("invalid_proposed_slug"),
    );
  });

  it("treats a revoked batch as unauthorized despite its history", () => {
    const blockers = getSeedImportPublicationBlockers({
      batch: {
        reviewState: "approved" as const,
        publicationPolicy: "reviewed_publication_allowed" as const,
        // Only a revocation on record: the list holds both directions, so a
        // non-empty history is not proof of authorization.
        publicationAuthorizations: [
          {
            policy: "private_only" as const,
            reason: "Source withdrew permission.",
            authorizedAt: 1_788_220_800_000,
          },
        ],
      },
      candidate: acceptedCandidate,
      fields: acceptedPublicFields,
    });

    assert.deepEqual(blockers, ["publication_not_authorized"]);
  });

  it("blocks a relaxed batch that carries no recorded authorization", () => {
    const blockers = getSeedImportPublicationBlockers({
      batch: {
        reviewState: "approved" as const,
        publicationPolicy: "reviewed_publication_allowed" as const,
      },
      candidate: acceptedCandidate,
      fields: acceptedPublicFields,
    });

    assert.deepEqual(blockers, ["publication_not_authorized"]);
  });

  // The predicate itself, because three gates ask it -- queue, publish, and the
  // `--set-visibility --rederive-values` migration -- and the third was written
  // with its own weaker copy that read policy and review state alone. A fixture
  // batch carrying the relaxed policy by accident could replay seed values onto
  // live profiles the publish gate would have refused.
  it("recognizes authorization only from a live authorizing entry", () => {
    assert.equal(hasPublicationAuthorization({}), false);
    assert.equal(hasPublicationAuthorization({ publicationAuthorizations: [] }), false);
    assert.equal(
      hasPublicationAuthorization({
        publicationAuthorizations: [
          { policy: "private_only" as const, reason: "Revoked.", authorizedAt: 1_788_220_800_000 },
        ],
      }),
      false,
    );
    assert.equal(
      hasPublicationAuthorization({
        publicationAuthorizations: [
          { policy: "private_only" as const, reason: "Revoked.", authorizedAt: 1_788_220_800_000 },
          {
            policy: "reviewed_publication_allowed" as const,
            reason: "Source re-confirmed permission.",
            authorizedAt: 1_788_307_200_000,
          },
        ],
      }),
      true,
    );
    // Written before revocations were recorded, so an entry with no policy is an
    // authorization by the only thing the list held then.
    assert.equal(
      hasPublicationAuthorization({
        publicationAuthorizations: [{ reason: "Legacy grant.", authorizedAt: 1_788_220_800_000 }],
      }),
      true,
    );
  });

  it("blocks a cross-type match at the queue gate", () => {
    const blockers = getSeedImportPublicationBlockers({
      batch: approvedBatch,
      candidate: {
        ...acceptedCandidate,
        profileType: "person" as const,
        matchedProfileId: "profile_community" as Id<"profiles">,
      },
      fields: acceptedPublicFields,
      matchedProfile: communitySeedMatch(),
    });

    assert.ok(blockers.includes("matched_profile_type_mismatch"));
  });

  it("blocks a slug collision only when creating a new profile", () => {
    const slugCollisionProfile = {
      _id: "profile_collision" as Id<"profiles">,
      claimState: "unclaimed" as const,
      publicSurfacingState: "public" as const,
    };

    assert.ok(
      getSeedImportPublicationBlockers({
        batch: approvedBatch,
        candidate: acceptedCandidate,
        fields: acceptedPublicFields,
        slugCollisionProfile,
      }).includes("slug_collision_blocks_publication"),
    );

    assert.ok(
      !getSeedImportPublicationBlockers({
        batch: approvedBatch,
        candidate: {
          ...acceptedCandidate,
          matchedProfileId: "profile_matched" as Id<"profiles">,
        },
        fields: acceptedPublicFields,
        matchedProfile: unclaimedSeedMatch(),
        slugCollisionProfile,
      }).includes("slug_collision_blocks_publication"),
    );
  });

  it("blocks a slug a world already holds", () => {
    // Worlds share the root namespace with profiles. Resolving collisions with
    // getProfileBySlug alone reported none, and publication then
    // allocated a suffixed slug -- so the operator approved one name and a
    // different one shipped. Not a merge target, so it arrives separately from
    // slugCollisionProfile, which doubles as one.
    assert.ok(
      getSeedImportPublicationBlockers({
        batch: approvedBatch,
        candidate: acceptedCandidate,
        fields: acceptedPublicFields,
        slugCollisionProfile: null,
        slugOwnedByOtherEntity: true,
      }).includes("slug_collision_blocks_publication"),
    );

    assert.ok(
      !getSeedImportPublicationBlockers({
        batch: approvedBatch,
        candidate: acceptedCandidate,
        fields: acceptedPublicFields,
        slugCollisionProfile: null,
        slugOwnedByOtherEntity: false,
      }).includes("slug_collision_blocks_publication"),
    );
  });
});
